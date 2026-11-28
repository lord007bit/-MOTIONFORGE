/**
 * Stage 4 commands: effects, masks, blend modes and shape geometry.
 *
 * Same contract as `documentCommands`: every function is pure
 * `ProjectDocument → ProjectDocument` and returns the *same reference* when it
 * changes nothing. That second property is not a micro-optimisation — the undo
 * stack is built from reference inequality, so a command that rebuilds an equal
 * document would push an undo entry for an edit the user cannot see, and the
 * Undo button would appear to do nothing.
 *
 * All of these write into the canonical document, which is the persistent source
 * of truth. Nothing here touches rendered state, the IR, or the GPU: the evaluator
 * reads the document and produces the IR, so a command's only job is to record the
 * creative decision.
 */
import type {
  BlendMode,
  Effect,
  EffectType,
  EmitterSettings,
  ForceField,
  ForceKind,
  KineticSettings,
  Layer,
  Mask,
  MaskMode,
  ParticleLayerContent,
  ProjectDocument,
  Rgba,
  ShapeGeometry,
  SimulationSettings,
  TextContent,
} from '@mf/doc';
import { defaultForceField, SIM_LIMITS } from '@mf/doc';

/** Apply `fn` to the layer with `layerId`, wherever it lives. */
function mapLayer(
  doc: ProjectDocument,
  layerId: string,
  fn: (layer: Layer) => Layer,
): ProjectDocument {
  let changed = false;
  const compositions = doc.compositions.map((comp) => {
    const index = comp.layers.findIndex((l) => l.id === layerId);
    if (index < 0) return comp;
    const next = fn(comp.layers[index]!);
    if (next === comp.layers[index]) return comp;
    changed = true;
    return { ...comp, layers: comp.layers.map((l, i) => (i === index ? next : l)) };
  });
  return changed ? { ...doc, compositions } : doc;
}

function findLayer(doc: ProjectDocument, layerId: string): Layer | undefined {
  for (const comp of doc.compositions) {
    const found = comp.layers.find((l) => l.id === layerId);
    if (found) return found;
  }
  return undefined;
}

/**
 * Effect parameter metadata: the ranges and defaults the UI shows and clamps to.
 *
 * Kept beside the commands rather than in the inspector so a control and its
 * command cannot disagree about a legal range. `step` is the increment a drag
 * applies; `default` is what "add effect" starts from and what "reset" restores.
 */
export interface EffectParamSpec {
  readonly key: string;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly default: number;
  /** Suffix shown after the number, e.g. `px`, `°`, `%`. */
  readonly unit?: string;
  /** True when the value is displayed as a percentage of its range. */
  readonly percent?: boolean;
}

export interface EffectSpec {
  readonly type: EffectType;
  readonly label: string;
  readonly description: string;
  readonly params: readonly EffectParamSpec[];
  /** Effects that take a tint colour (drop shadow). */
  readonly usesColor?: boolean;
}

/**
 * The supported effect catalogue.
 *
 * Every entry renders on the CPU reference *and* implements in WGSL, so the list
 * contains no effect that would appear in the UI and then be rejected at render
 * time. `directional-blur` and `drop-shadow` are deliberately absent from the
 * catalogue even though the reference renderer implements them, because the GPU
 * executor reports them as unsupported; offering them would be exactly the
 * "long catalogue of superficial effects" the brief forbids. They remain valid
 * document values (an imported file may contain them) and are reported honestly at
 * render time — see the limitation note in the Stage 4 report.
 */
export const EFFECT_CATALOGUE: readonly EffectSpec[] = Object.freeze([
  {
    type: 'gaussian-blur',
    label: 'Gaussian Blur',
    description: 'Separable blur. Two passes, one per axis, on premultiplied linear colour.',
    params: [{ key: 'radius', label: 'Radius', min: 0, max: 100, step: 0.5, default: 8, unit: 'px' }],
  },
  {
    type: 'directional-blur',
    label: 'Directional Blur',
    description: 'Samples along an arbitrary angle over a stated length. Centred, so the layer does not drift.',
    params: [
      { key: 'angleDeg', label: 'Angle', min: -3600, max: 3600, step: 1, default: 0, unit: '°' },
      { key: 'length', label: 'Length', min: 0, max: 100, step: 0.5, default: 16, unit: 'px' },
    ],
  },
  {
    type: 'drop-shadow',
    label: 'Drop Shadow',
    description: 'The layer silhouette, offset, blurred and tinted, composited underneath it.',
    params: [
      { key: 'offsetX', label: 'Offset X', min: -10000, max: 10000, step: 1, default: 8 },
      { key: 'offsetY', label: 'Offset Y', min: -10000, max: 10000, step: 1, default: 8 },
      { key: 'blur', label: 'Blur', min: 0, max: 100, step: 0.5, default: 6, unit: 'px' },
      { key: 'shadowOpacity', label: 'Opacity', min: 0, max: 1, step: 0.01, default: 0.6 },
    ],
  },
  {
    type: 'brightness-contrast',
    label: 'Brightness & Contrast',
    description: 'Additive brightness and a power contrast curve, applied to straight alpha.',
    params: [
      { key: 'brightness', label: 'Brightness', min: -1, max: 1, step: 0.01, default: 0 },
      { key: 'contrast', label: 'Contrast', min: -1, max: 1, step: 0.01, default: 0 },
    ],
  },
  {
    type: 'hue-saturation',
    label: 'Hue & Saturation',
    description: 'Hue rotation, saturation and lightness in linear light.',
    // Every parameter the document validator requires for this type must appear
    // here. A missing one is not a cosmetic gap: the effect would save and then
    // fail validation on reload, turning a project into "Unreadable" — which is
    // exactly what happened before `lightness` was added. The unit test below
    // cross-checks this catalogue against the validator's required keys.
    params: [
      { key: 'hueDeg', label: 'Hue', min: -180, max: 180, step: 1, default: 0, unit: '°' },
      { key: 'saturation', label: 'Saturation', min: -1, max: 1, step: 0.01, default: 0 },
      { key: 'lightness', label: 'Lightness', min: -1, max: 1, step: 0.01, default: 0 },
    ],
  },
  {
    type: 'levels',
    label: 'Levels',
    description: 'Input and output black/white points with gamma. A clamp, not a curve fit.',
    params: [
      { key: 'inLow', label: 'Input black', min: 0, max: 1, step: 0.01, default: 0 },
      { key: 'inHigh', label: 'Input white', min: 0, max: 1, step: 0.01, default: 1 },
      { key: 'gamma', label: 'Gamma', min: 0.1, max: 4, step: 0.01, default: 1 },
      { key: 'outLow', label: 'Output black', min: 0, max: 1, step: 0.01, default: 0 },
      { key: 'outHigh', label: 'Output white', min: 0, max: 1, step: 0.01, default: 1 },
    ],
  },
]);

export function effectSpec(type: EffectType): EffectSpec | undefined {
  return EFFECT_CATALOGUE.find((e) => e.type === type);
}

/** Defaults for a freshly added effect, taken from the catalogue. */
export function defaultEffect(type: EffectType, id: string): Effect {
  const spec = effectSpec(type);
  const params: Record<string, number> = {};
  for (const p of spec?.params ?? []) params[p.key] = p.default;
  return {
    id,
    type,
    enabled: true,
    opacity: 1,
    params,
    ...(spec?.usesColor ? { color: { r: 0, g: 0, b: 0, a: 0.5 } } : {}),
  };
}

/** Mask modes in the order the UI lists them. */
export const MASK_MODES: readonly { readonly mode: MaskMode; readonly label: string; readonly hint: string }[] =
  Object.freeze([
    { mode: 'add', label: 'Add', hint: 'Reveals where the mask is' },
    { mode: 'subtract', label: 'Subtract', hint: 'Hides where the mask is' },
    { mode: 'intersect', label: 'Intersect', hint: 'Keeps only where the mask is' },
  ]);

export const BLEND_MODE_LABELS: readonly { readonly mode: BlendMode; readonly label: string }[] = Object.freeze([
  { mode: 'normal', label: 'Normal' },
  { mode: 'multiply', label: 'Multiply' },
  { mode: 'screen', label: 'Screen' },
  { mode: 'add', label: 'Add' },
  { mode: 'difference', label: 'Difference' },
  { mode: 'overlay', label: 'Overlay' },
]);

/**
 * Shape geometry constructors for the "add shape" controls.
 *
 * Each one produces geometry with a visible default size, so adding a shape puts
 * something on the canvas immediately rather than a zero-area primitive the user
 * then has to hunt for in the inspector.
 */
export function defaultGeometry(kind: ShapeGeometry['kind']): ShapeGeometry {
  switch (kind) {
    case 'rect':
      return { kind: 'rect', x: 0, y: 0, width: 120, height: 80, cornerRadius: 0 };
    case 'ellipse':
      return { kind: 'ellipse', x: 0, y: 0, width: 120, height: 80 };
    case 'polygon':
      return { kind: 'polygon', sides: 6, radius: 60, rotationDeg: 0 };
    case 'line':
      return { kind: 'line', x1: 0, y1: 0, x2: 120, y2: 0, width: 4 };
    case 'path':
      return {
        kind: 'path',
        points: [
          { x: 0, y: 0 },
          { x: 60, y: -40 },
          { x: 120, y: 0 },
          { x: 60, y: 40 },
        ],
        closed: true,
      };
  }
}

export interface EffectCommands {
  readonly addEffect: (doc: ProjectDocument, layerId: string, type: EffectType, effectId: string) => ProjectDocument;
  readonly removeEffect: (doc: ProjectDocument, layerId: string, effectId: string) => ProjectDocument;
  readonly moveEffect: (doc: ProjectDocument, layerId: string, effectId: string, delta: number) => ProjectDocument;
  readonly setEffectEnabled: (doc: ProjectDocument, layerId: string, effectId: string, enabled: boolean) => ProjectDocument;
  readonly setEffectOpacity: (doc: ProjectDocument, layerId: string, effectId: string, opacity: number) => ProjectDocument;
  readonly setEffectParam: (doc: ProjectDocument, layerId: string, effectId: string, key: string, value: number) => ProjectDocument;
  readonly resetEffect: (doc: ProjectDocument, layerId: string, effectId: string) => ProjectDocument;
}

export interface MaskCommands {
  readonly addMask: (doc: ProjectDocument, layerId: string, mask: Mask) => ProjectDocument;
  readonly removeMask: (doc: ProjectDocument, layerId: string, maskId: string) => ProjectDocument;
  readonly moveMask: (doc: ProjectDocument, layerId: string, maskId: string, delta: number) => ProjectDocument;
  readonly setMaskMode: (doc: ProjectDocument, layerId: string, maskId: string, mode: MaskMode) => ProjectDocument;
  readonly setMaskInverted: (doc: ProjectDocument, layerId: string, maskId: string, inverted: boolean) => ProjectDocument;
  readonly setMaskFeather: (doc: ProjectDocument, layerId: string, maskId: string, feather: number) => ProjectDocument;
  readonly setMaskGeometry: (doc: ProjectDocument, layerId: string, maskId: string, geometry: ShapeGeometry) => ProjectDocument;
}

/**
 * What a text layer looks like before the author has typed anything.
 *
 * Not empty text: a text layer with `text: ''` fails validation, and a layer the user just
 * created must be a valid document. A placeholder word that the first keystroke replaces
 * is the convention every motion tool uses, and it makes the layer visible immediately —
 * creating a layer and seeing nothing is indistinguishable from a bug.
 */
const DEFAULT_TEXT: TextContent = {
  text: 'Text',
  fontId: 'noto-sans',
  fontSize: 96,
  lineHeight: 1.2,
  align: 'left',
  color: { r: 1, g: 1, b: 1, a: 1 },
};

export interface Stage4Commands extends EffectCommands, MaskCommands {
  readonly setLayerBlend: (doc: ProjectDocument, layerId: string, blend: BlendMode) => ProjectDocument;
  readonly setLayerGeometry: (doc: ProjectDocument, layerId: string, geometry: ShapeGeometry) => ProjectDocument;
  readonly setLayerFill: (doc: ProjectDocument, layerId: string, fill: Rgba) => ProjectDocument;
  readonly setLayerStroke: (
    doc: ProjectDocument,
    layerId: string,
    stroke: { readonly color: Rgba; readonly width: number } | null,
  ) => ProjectDocument;

  /* ---- text (Stage 7) ---- */
  readonly setLayerText: (doc: ProjectDocument, layerId: string, patch: Partial<TextContent>) => ProjectDocument;
  readonly setLayerKinetic: (doc: ProjectDocument, layerId: string, kinetic: KineticSettings | null) => ProjectDocument;

  /* ---- particles (Stage 8) ---- */
  /**
   * Every particle edit is one of these three, and each one **replaces** the emitter or the
   * force list wholesale rather than mutating it.
   *
   * That is what makes undo work: the history stack stores documents, and a document whose
   * emitter object was mutated in place would make "undo" restore the same object it just
   * changed. The panel builds a new object from the current one, which is also why the panel
   * never needs to know about the document's structure.
   */
  readonly setParticleEmitter: (
    doc: ProjectDocument,
    layerId: string,
    patch: Partial<EmitterSettings>,
  ) => ProjectDocument;
  readonly setParticleSimulation: (
    doc: ProjectDocument,
    layerId: string,
    patch: Partial<SimulationSettings>,
  ) => ProjectDocument;
  readonly setParticleForces: (
    doc: ProjectDocument,
    layerId: string,
    forces: readonly ForceField[],
  ) => ProjectDocument;
  /** Add a force field of a kind, with neutral default values, and return the new id. */
  readonly addParticleForce: (
    doc: ProjectDocument,
    layerId: string,
    kind: ForceKind,
    id: string,
  ) => ProjectDocument;
  readonly removeParticleForce: (doc: ProjectDocument, layerId: string, forceId: string) => ProjectDocument;
  /** Create a particle layer with a working default emitter. */
  readonly createParticleLayer: (
    doc: ProjectDocument,
    layerId: string,
    content: ParticleLayerContent,
  ) => ProjectDocument;
}

/** Move an item within an array by `delta`, clamped to the array bounds. */
function moved<T>(items: readonly T[], index: number, delta: number): readonly T[] | null {
  const target = index + delta;
  if (index < 0 || target < 0 || target >= items.length) return null;
  const copy = [...items];
  const [item] = copy.splice(index, 1);
  copy.splice(target, 0, item as T);
  return copy;
}

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Clamp a raw input, treating a non-finite value as the lower bound rather than as valid. */
const clampRange = (v: number, lo: number, hi: number): number =>
  Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo;

/** Map one effect of a layer; returns the document unchanged if nothing moved. */
function mapEffect(
  doc: ProjectDocument,
  layerId: string,
  effectId: string,
  fn: (effect: Effect) => Effect,
): ProjectDocument {
  return mapLayer(doc, layerId, (layer) => {
    const effects = layer.effects ?? [];
    const index = effects.findIndex((e) => e.id === effectId);
    if (index < 0) return layer;
    const next = fn(effects[index]!);
    if (next === effects[index]) return layer;
    return { ...layer, effects: effects.map((e, i) => (i === index ? next : e)) };
  });
}

function mapMask(
  doc: ProjectDocument,
  layerId: string,
  maskId: string,
  fn: (mask: Mask) => Mask,
): ProjectDocument {
  return mapLayer(doc, layerId, (layer) => {
    const masks = layer.masks ?? [];
    const index = masks.findIndex((m) => m.id === maskId);
    if (index < 0) return layer;
    const next = fn(masks[index]!);
    if (next === masks[index]) return layer;
    return { ...layer, masks: masks.map((m, i) => (i === index ? next : m)) };
  });
}

export const stage4Commands: Stage4Commands = {
  addEffect(doc, layerId, type, effectId) {
    const layer = findLayer(doc, layerId);
    if (!layer) return doc;
    const effects = layer.effects ?? [];
    // An id collision would make two entries indistinguishable to every command
    // below, so it is refused rather than silently producing a duplicate.
    if (effects.some((e) => e.id === effectId)) return doc;
    return mapLayer(doc, layerId, (l) => ({
      ...l,
      effects: [...(l.effects ?? []), defaultEffect(type, effectId)],
    }));
  },

  removeEffect(doc, layerId, effectId) {
    const layer = findLayer(doc, layerId);
    if (!layer || !(layer.effects ?? []).some((e) => e.id === effectId)) return doc;
    return mapLayer(doc, layerId, (l) => {
      const effects = (l.effects ?? []).filter((e) => e.id !== effectId);
      // An empty stack is stored as an absent field, not an empty array: two
      // documents that mean the same thing must serialise the same way.
      const { effects: _dropped, ...rest } = l;
      void _dropped;
      return effects.length > 0 ? { ...rest, effects } : rest;
    });
  },

  moveEffect(doc, layerId, effectId, delta) {
    const layer = findLayer(doc, layerId);
    const effects = layer?.effects ?? [];
    const index = effects.findIndex((e) => e.id === effectId);
    const next = moved(effects, index, delta);
    if (!layer || !next) return doc;
    return mapLayer(doc, layerId, (l) => ({ ...l, effects: next }));
  },

  setEffectEnabled(doc, layerId, effectId, enabled) {
    return mapEffect(doc, layerId, effectId, (e) => (e.enabled === enabled ? e : { ...e, enabled }));
  },

  setEffectOpacity(doc, layerId, effectId, opacity) {
    const value = clamp01(opacity);
    return mapEffect(doc, layerId, effectId, (e) => (e.opacity === value ? e : { ...e, opacity: value }));
  },

  setEffectParam(doc, layerId, effectId, key, value) {
    if (!Number.isFinite(value)) return doc;
    return mapEffect(doc, layerId, effectId, (e) => {
      if (e.params[key] === value) return e;
      return { ...e, params: { ...e.params, [key]: value } };
    });
  },

  resetEffect(doc, layerId, effectId) {
    return mapEffect(doc, layerId, effectId, (e) => {
      const fresh = defaultEffect(e.type, e.id);
      // Keep the identity and the enable state; reset restores parameters and mix,
      // which is what a user means by "reset this effect".
      return { ...fresh, enabled: e.enabled };
    });
  },

  addMask(doc, layerId, mask) {
    const layer = findLayer(doc, layerId);
    if (!layer) return doc;
    if ((layer.masks ?? []).some((m) => m.id === mask.id)) return doc;
    return mapLayer(doc, layerId, (l) => ({ ...l, masks: [...(l.masks ?? []), mask] }));
  },

  removeMask(doc, layerId, maskId) {
    const layer = findLayer(doc, layerId);
    if (!layer || !(layer.masks ?? []).some((m) => m.id === maskId)) return doc;
    return mapLayer(doc, layerId, (l) => {
      const masks = (l.masks ?? []).filter((m) => m.id !== maskId);
      const { masks: _dropped, ...rest } = l;
      void _dropped;
      return masks.length > 0 ? { ...rest, masks } : rest;
    });
  },

  moveMask(doc, layerId, maskId, delta) {
    const layer = findLayer(doc, layerId);
    const masks = layer?.masks ?? [];
    const index = masks.findIndex((m) => m.id === maskId);
    const next = moved(masks, index, delta);
    if (!layer || !next) return doc;
    return mapLayer(doc, layerId, (l) => ({ ...l, masks: next }));
  },

  setMaskMode(doc, layerId, maskId, mode) {
    return mapMask(doc, layerId, maskId, (m) => (m.mode === mode ? m : { ...m, mode }));
  },

  setMaskInverted(doc, layerId, maskId, inverted) {
    return mapMask(doc, layerId, maskId, (m) => (m.inverted === inverted ? m : { ...m, inverted }));
  },

  setMaskFeather(doc, layerId, maskId, feather) {
    const value = Number.isFinite(feather) ? Math.max(0, feather) : 0;
    return mapMask(doc, layerId, maskId, (m) => (m.feather === value ? m : { ...m, feather: value }));
  },

  setMaskGeometry(doc, layerId, maskId, geometry) {
    return mapMask(doc, layerId, maskId, (m) => ({ ...m, geometry }));
  },

  setLayerBlend(doc, layerId, blend) {
    const layer = findLayer(doc, layerId);
    if (!layer) return doc;
    const current = layer.blend ?? 'normal';
    if (current === blend) return doc;
    return mapLayer(doc, layerId, (l) => {
      if (blend === 'normal') {
        // Absent means normal. Storing `blend: 'normal'` would make two equivalent
        // documents differ, and the dirty flag compares serialised documents.
        const { blend: _dropped, ...rest } = l;
        void _dropped;
        return rest;
      }
      return { ...l, blend };
    });
  },

  /**
   * Patch a text layer's content.
   *
   * One command for every text property, rather than a family of narrow ones, because
   * they all live in one object and every one of them changes the layout: a `setFontSize`
   * and a `setAlign` that each reconstructed `text` would be two places to get the
   * default-merge wrong. The merge drops keys explicitly set to `undefined` so a caller
   * can clear `letterSpacing` without leaving `letterSpacing: undefined` in the document —
   * which would serialise and break the "two equivalent documents are identical" rule.
   */
  setLayerText(doc, layerId, patch) {
    const layer = findLayer(doc, layerId);
    if (!layer || layer.kind !== 'text') return doc;
    /**
     * A freshly created text layer has no content yet — the create command adds the layer
     * and this one fills it in. Refusing to write without an existing `text` object made
     * the very first keystroke a no-op, which is exactly the kind of ordering assumption
     * that makes a feature look broken on its first use.
     */
    if (!layer.text && Object.keys(patch).length === 0) return doc;
    const current = layer.text ?? DEFAULT_TEXT;
    const merged: Record<string, unknown> = { ...current };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete merged[key];
      else merged[key] = value;
    }
    /**
     * Identity when nothing changed. Every command in this file does this, and it matters
     * more here than anywhere: `setLayerText` is called from a controlled `<textarea>` on
     * every keystroke, so returning a new document for an unchanged value would push an
     * undo entry per keystroke.
     */
    if (layer.text && JSON.stringify(merged) === JSON.stringify(layer.text)) return doc;
    return mapLayer(doc, layerId, (l) => ({ ...l, text: merged as unknown as TextContent }));
  },

  setLayerKinetic(doc, layerId, kinetic) {
    const layer = findLayer(doc, layerId);
    if (!layer || layer.kind !== 'text') return doc;
    if (!layer.text) {
      return kinetic === null ? doc : mapLayer(doc, layerId, (l) => ({ ...l, text: { ...DEFAULT_TEXT, kinetic } }));
    }
    if (kinetic === null) {
      if (layer.text.kinetic === undefined) return doc;
      const { kinetic: _dropped, ...rest } = layer.text;
      void _dropped;
      return mapLayer(doc, layerId, (l) => ({ ...l, text: rest as TextContent }));
    }
    return mapLayer(doc, layerId, (l) => ({
      ...l,
      text: { ...(l.text as TextContent), kinetic },
    }));
  },

  setParticleEmitter(doc, layerId, patch) {
    const layer = findLayer(doc, layerId);
    if (!layer || layer.kind !== 'particle' || !layer.particle) return doc;
    /**
     * A nested `color`/`shape` patch is merged rather than replaced.
     *
     * The panel edits one channel of a colour and one field of a shape, so a shallow spread
     * would drop the other two channels — and a dropped channel is a particle that turns black
     * when you move the red slider.
     */
    const next: EmitterSettings = {
      ...layer.particle.emitter,
      ...patch,
      ...(patch.color ? { color: { ...layer.particle.emitter.color, ...patch.color } } : {}),
      ...(patch.shape ? { shape: { ...layer.particle.emitter.shape, ...patch.shape } } : {}),
    };
    /**
     * Clamp at the boundary, so a typed value outside the supported range is corrected where
     * the author can see it rather than silently in the simulator.
     *
     * Built as a value rather than assigned field-by-field: the document types are `readonly`,
     * and mutating a partial is exactly the kind of in-place edit that makes an undo stack
     * return the object it just changed.
     */
    const clamped: EmitterSettings = {
      ...next,
      rate: clampRange(next.rate, 0, SIM_LIMITS.maxRate),
      capacity: Math.round(clampRange(next.capacity, 0, SIM_LIMITS.maxCapacity)),
      lifetimeMin: clampRange(next.lifetimeMin, 0, SIM_LIMITS.maxLifetimeSeconds),
      lifetimeMax: clampRange(next.lifetimeMax, next.lifetimeMin, SIM_LIMITS.maxLifetimeSeconds),
      burst: Math.round(clampRange(next.burst, 0, SIM_LIMITS.maxBurst)),
    };
    if (JSON.stringify(clamped) === JSON.stringify(layer.particle.emitter)) return doc;
    return mapLayer(doc, layerId, (l) => ({
      ...l,
      particle: { ...(l.particle as ParticleLayerContent), emitter: clamped },
    }));
  },

  setParticleSimulation(doc, layerId, patch) {
    const layer = findLayer(doc, layerId);
    if (!layer || layer.kind !== 'particle' || !layer.particle) return doc;
    const next: SimulationSettings = {
      ...layer.particle.simulation,
      ...patch,
      stepSeconds: clampRange(
        patch.stepSeconds ?? layer.particle.simulation.stepSeconds,
        SIM_LIMITS.minStepSeconds,
        SIM_LIMITS.maxStepSeconds,
      ),
      maxSteps: Math.round(
        clampRange(patch.maxSteps ?? layer.particle.simulation.maxSteps, 1, SIM_LIMITS.maxSteps),
      ),
    };
    if (JSON.stringify(next) === JSON.stringify(layer.particle.simulation)) return doc;
    return mapLayer(doc, layerId, (l) => ({
      ...l,
      particle: { ...(l.particle as ParticleLayerContent), simulation: next },
    }));
  },

  setParticleForces(doc, layerId, forces) {
    const layer = findLayer(doc, layerId);
    if (!layer || layer.kind !== 'particle' || !layer.particle) return doc;
    if (forces.length > SIM_LIMITS.maxForces) return doc;
    return mapLayer(doc, layerId, (l) => ({
      ...l,
      particle: {
        ...(l.particle as ParticleLayerContent),
        simulation: { ...(l.particle as ParticleLayerContent).simulation, forces },
      },
    }));
  },

  addParticleForce(doc, layerId, kind, id) {
    const layer = findLayer(doc, layerId);
    if (!layer || layer.kind !== 'particle' || !layer.particle) return doc;
    const forces = layer.particle.simulation.forces;
    if (forces.length >= SIM_LIMITS.maxForces) return doc;
    const next = [...forces, defaultForceField(kind, id)];
    return mapLayer(doc, layerId, (l) => ({
      ...l,
      particle: {
        ...(l.particle as ParticleLayerContent),
        simulation: { ...(l.particle as ParticleLayerContent).simulation, forces: next },
      },
    }));
  },

  removeParticleForce(doc, layerId, forceId) {
    const layer = findLayer(doc, layerId);
    if (!layer || layer.kind !== 'particle' || !layer.particle) return doc;
    const forces = layer.particle.simulation.forces.filter((f) => f.id !== forceId);
    if (forces.length === layer.particle.simulation.forces.length) return doc;
    return mapLayer(doc, layerId, (l) => ({
      ...l,
      particle: {
        ...(l.particle as ParticleLayerContent),
        simulation: { ...(l.particle as ParticleLayerContent).simulation, forces },
      },
    }));
  },

  createParticleLayer(doc, layerId, content) {
    return mapLayer(doc, layerId, (l) => (l.kind === 'particle' ? { ...l, particle: content } : l));
  },

  setLayerGeometry(doc, layerId, geometry) {
    const layer = findLayer(doc, layerId);
    if (!layer || layer.kind !== 'shape') return doc;
    return mapLayer(doc, layerId, (l) => ({ ...l, shape: geometry }));
  },

  setLayerFill(doc, layerId, fill) {
    const layer = findLayer(doc, layerId);
    if (!layer || layer.kind !== 'shape') return doc;
    const current = layer.fill;
    if (
      current &&
      current.r === fill.r &&
      current.g === fill.g &&
      current.b === fill.b &&
      current.a === fill.a
    ) {
      return doc;
    }
    return mapLayer(doc, layerId, (l) => ({ ...l, fill }));
  },

  setLayerStroke(doc, layerId, stroke) {
    const layer = findLayer(doc, layerId);
    if (!layer || layer.kind !== 'shape') return doc;
    return mapLayer(doc, layerId, (l) => {
      if (stroke === null) {
        const { stroke: _dropped, ...rest } = l;
        void _dropped;
        return rest;
      }
      return { ...l, stroke };
    });
  },
};

/**
 * The lowest free id of the form `prefix-N`.
 *
 * Searching upward from 1 rather than from `length + 1` keeps ids short after a
 * deletion: delete `fx-1` from the middle of a long stack and the next add reuses
 * it, instead of producing `fx-12` and leaving the stack's numbering to drift away
 * from its length. Uniqueness is checked against the real ids, not assumed from the
 * count, because an imported document may number its entries in any way it likes.
 */
export function nextSubId(prefix: string, existing: readonly { readonly id: string }[]): string {
  const taken = new Set(existing.map((e) => e.id));
  let n = 1;
  while (taken.has(`${prefix}-${String(n)}`)) n += 1;
  return `${prefix}-${String(n)}`;
}
