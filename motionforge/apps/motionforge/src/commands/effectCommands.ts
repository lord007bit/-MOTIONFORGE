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
import { clampEffectParam, effectSpec } from '@mf/anim';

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
 * Effect parameter metadata and the effect catalogue.
 *
 * Moved to the property registry in `@mf/anim` (R4.1), so the timeline, the Inspector and the
 * evaluator read one description of every animatable parameter. Re-exported here so existing
 * callers keep their imports.
 */
export { EFFECT_CATALOGUE, effectSpec, type EffectParamSpec, type EffectSpec } from '@mf/anim';

/** Defaults for a freshly added effect, taken from the catalogue. */
export function defaultEffect(type: EffectType, id: string): Effect {
  const spec = effectSpec(type);
  const params: Record<string, number> = {};
  for (const p of spec?.params ?? []) params[p.key] = p.default;
  const colours: { color?: Rgba; secondaryColor?: Rgba } = {};
  for (const c of spec?.colors ?? []) colours[c.key] = { ...c.default };
  return { id, type, enabled: true, opacity: 1, params, ...colours };
}

/**
 * Built-in effect presets (R5 UX track): a named stack appended to the layer in one undoable
 * step. Every entry is an ordinary effect with ordinary parameters, so a preset is a starting point
 * the author edits, not a separate kind of thing. Ramp points are fractions of the composition
 * (resolved when added), because a preset does not know the composition's size.
 */
export interface EffectPreset {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly effects: readonly {
    readonly type: EffectType;
    readonly params?: Readonly<Record<string, number>>;
    readonly color?: Rgba;
    readonly secondaryColor?: Rgba;
    readonly opacity?: number;
  }[];
}

export const EFFECT_PRESETS: readonly EffectPreset[] = Object.freeze([
  {
    id: 'soft-glow',
    label: 'Soft glow',
    description: 'A wide, gentle glow from the brightest parts.',
    effects: [{ type: 'glow', params: { radius: 24, threshold: 0.6, intensity: 0.8 } }],
  },
  {
    id: 'neon',
    label: 'Neon',
    description: 'Fill with a saturated colour, then a tight, strong glow.',
    effects: [
      { type: 'fill', color: { r: 0.1, g: 1, b: 0.85, a: 1 } },
      { type: 'glow', params: { radius: 10, threshold: 0, intensity: 1.6 } },
    ],
  },
  {
    id: 'duotone',
    label: 'Duotone',
    description: 'Shadows to deep blue, highlights to warm orange.',
    effects: [{ type: 'tint', color: { r: 0.08, g: 0.06, b: 0.35, a: 1 }, secondaryColor: { r: 1, g: 0.62, b: 0.25, a: 1 } }],
  },
  {
    id: 'sunset-ramp',
    label: 'Sunset ramp',
    description: 'A top-to-bottom ramp from orange to violet.',
    effects: [
      {
        type: 'gradient-ramp',
        // Fractions of the composition: (0.5, 0) → (0.5, 1).
        params: { startX: 0.5, startY: 0, endX: 0.5, endY: 1, shape: 0 },
        color: { r: 1, g: 0.55, b: 0.15, a: 1 },
        secondaryColor: { r: 0.35, g: 0.1, b: 0.55, a: 1 },
      },
    ],
  },
  {
    id: 'soft-shadow',
    label: 'Soft shadow',
    description: 'A diffuse drop shadow below and to the right.',
    effects: [{ type: 'drop-shadow', params: { offsetX: 10, offsetY: 14, blur: 18, shadowOpacity: 0.45 } }],
  },
] satisfies readonly EffectPreset[]);

/**
 * Presets **per effect** (R5 UX track: "presets per effect"): named looks for one effect already
 * in the stack, applied from that effect's body. A preset is a complete look, so every parameter it
 * does not name returns to its default. It never touches the effect's identity, its place in the
 * stack, its mix or whether it is enabled. Ramp points are fractions of the composition, resolved
 * when applied. An animated parameter is keyed at the playhead by the caller's usual
 * `keyAnimatedChanges` step, exactly as a slider edit would be (R4.2).
 *
 * Every catalogue effect has at least two, and a unit test fails if a new effect type has none.
 */
export interface EffectParamPreset {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly params?: Readonly<Record<string, number>>;
  readonly color?: Rgba;
  readonly secondaryColor?: Rgba;
}

const rgb = (r: number, g: number, b: number): Rgba => ({ r, g, b, a: 1 });

export const EFFECT_PARAM_PRESETS: Readonly<Record<EffectType, readonly EffectParamPreset[]>> = Object.freeze({
  'gaussian-blur': [
    { id: 'subtle', label: 'Subtle', description: 'Takes the edge off.', params: { radius: 2 } },
    { id: 'soft-focus', label: 'Soft focus', description: 'A clearly soft image.', params: { radius: 8 } },
    { id: 'defocus', label: 'Defocus', description: 'Out of focus: shapes only.', params: { radius: 30 } },
  ],
  'directional-blur': [
    { id: 'horizontal-streak', label: 'Horizontal streak', description: 'Fast sideways motion.', params: { angleDeg: 0, length: 32 } },
    { id: 'vertical-drop', label: 'Vertical drop', description: 'Falling or rising motion.', params: { angleDeg: 90, length: 24 } },
    { id: 'diagonal-swipe', label: 'Diagonal swipe', description: 'A short diagonal smear.', params: { angleDeg: 45, length: 12 } },
  ],
  'drop-shadow': [
    { id: 'soft', label: 'Soft', description: 'A diffuse shadow below and to the right.', params: { offsetX: 10, offsetY: 14, blur: 18, shadowOpacity: 0.45 }, color: rgb(0, 0, 0) },
    { id: 'hard', label: 'Hard', description: 'A crisp, close, dark shadow.', params: { offsetX: 4, offsetY: 4, blur: 0, shadowOpacity: 0.8 }, color: rgb(0, 0, 0) },
    { id: 'long', label: 'Long', description: 'A long, faint, slightly blurred shadow.', params: { offsetX: 24, offsetY: 24, blur: 6, shadowOpacity: 0.3 }, color: rgb(0, 0, 0) },
  ],
  glow: [
    { id: 'soft', label: 'Soft', description: 'A wide, gentle glow from the brightest parts.', params: { radius: 24, threshold: 0.6, intensity: 0.8 } },
    { id: 'tight', label: 'Tight', description: 'A close, strong halo around everything.', params: { radius: 6, threshold: 0.2, intensity: 1.5 } },
    { id: 'bloom', label: 'Bloom', description: 'Only highlights bloom, widely.', params: { radius: 40, threshold: 0.8, intensity: 1.2 } },
  ],
  'gradient-ramp': [
    { id: 'top-down-fade', label: 'Top-down fade', description: 'Black at the top to white at the bottom.', params: { startX: 0.5, startY: 0, endX: 0.5, endY: 1, shape: 0 }, color: rgb(0, 0, 0), secondaryColor: rgb(1, 1, 1) },
    { id: 'sunset', label: 'Sunset', description: 'Orange at the top to violet at the bottom.', params: { startX: 0.5, startY: 0, endX: 0.5, endY: 1, shape: 0 }, color: rgb(1, 0.55, 0.15), secondaryColor: rgb(0.35, 0.1, 0.55) },
    { id: 'spotlight', label: 'Spotlight', description: 'White at the centre falling off to black.', params: { startX: 0.5, startY: 0.5, endX: 1, endY: 0.5, shape: 1 }, color: rgb(1, 1, 1), secondaryColor: rgb(0, 0, 0) },
  ],
  fill: [
    { id: 'white', label: 'White', description: 'Solid white, keeping the shape.', color: rgb(1, 1, 1) },
    { id: 'black', label: 'Black', description: 'Solid black, keeping the shape.', color: rgb(0, 0, 0) },
    { id: 'neon-cyan', label: 'Neon cyan', description: 'A saturated cyan for neon looks.', color: rgb(0.1, 1, 0.85) },
  ],
  tint: [
    { id: 'greyscale', label: 'Greyscale', description: 'Black to black, white to white.', color: rgb(0, 0, 0), secondaryColor: rgb(1, 1, 1) },
    { id: 'duotone', label: 'Duotone', description: 'Shadows to deep blue, highlights to warm orange.', color: rgb(0.08, 0.06, 0.35), secondaryColor: rgb(1, 0.62, 0.25) },
    { id: 'sepia', label: 'Sepia', description: 'Dark brown to cream.', color: rgb(0.16, 0.09, 0.03), secondaryColor: rgb(1, 0.94, 0.8) },
  ],
  'brightness-contrast': [
    { id: 'brighten', label: 'Brighten', description: 'Lift everything a little.', params: { brightness: 0.2, contrast: 0 } },
    { id: 'punchy', label: 'Punchy', description: 'More contrast, same brightness.', params: { brightness: 0, contrast: 0.35 } },
    { id: 'faded', label: 'Faded', description: 'Low contrast, slightly lifted.', params: { brightness: 0.1, contrast: -0.35 } },
  ],
  'hue-saturation': [
    { id: 'desaturate', label: 'Desaturate', description: 'Remove all colour.', params: { saturation: -1 } },
    { id: 'vivid', label: 'Vivid', description: 'Stronger colour.', params: { saturation: 0.4 } },
    { id: 'invert-hue', label: 'Opposite hue', description: 'Every hue turned half way round.', params: { hueDeg: 180 } },
  ],
  levels: [
    { id: 'crush-blacks', label: 'Crush blacks', description: 'Darkest tenth goes to black.', params: { inLow: 0.1 } },
    { id: 'lift-shadows', label: 'Lift shadows', description: 'Black becomes dark grey.', params: { outLow: 0.12 } },
    { id: 'high-contrast', label: 'High contrast', description: 'Stretch the middle of the range.', params: { inLow: 0.15, inHigh: 0.85 } },
  ],
});

/** The composition that holds `layerId`. */
function compositionOfLayer(doc: ProjectDocument, layerId: string): ProjectDocument['compositions'][number] | undefined {
  return doc.compositions.find((c) => c.layers.some((l) => l.id === layerId));
}

/**
 * A ramp spanning its composition: a new gradient ramp runs from the top-left corner to the
 * bottom-right one, so it is visible on any layer as soon as it is added. The catalogue's 1920×1080
 * default is only the fallback for a layer in no composition.
 */
function rampForComposition(effect: Effect, doc: ProjectDocument, layerId: string, fractions?: Readonly<Record<string, number>>): Effect {
  if (effect.type !== 'gradient-ramp') return effect;
  const comp = compositionOfLayer(doc, layerId);
  if (!comp) return effect;
  const { width, height } = comp.settings;
  const f = fractions ?? { startX: 0, startY: 0, endX: 1, endY: 1 };
  return {
    ...effect,
    params: {
      ...effect.params,
      startX: Math.round((f['startX'] ?? 0) * width),
      startY: Math.round((f['startY'] ?? 0) * height),
      endX: Math.round((f['endX'] ?? 1) * width),
      endY: Math.round((f['endY'] ?? 1) * height),
    },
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
  /** Set one of an effect's colours (R5.4). Ignores a key the effect's type does not offer. */
  readonly setEffectColor: (doc: ProjectDocument, layerId: string, effectId: string, key: 'color' | 'secondaryColor', color: Rgba) => ProjectDocument;
  /** Append a preset's effects, with fresh ids, in one step (R5 UX track). */
  readonly applyEffectPreset: (doc: ProjectDocument, layerId: string, presetId: string) => ProjectDocument;
  /** Apply one of `EFFECT_PARAM_PRESETS[effect.type]` to an effect in the stack (one edit). */
  readonly applyEffectParamPreset: (doc: ProjectDocument, layerId: string, effectId: string, presetId: string) => ProjectDocument;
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

export interface EffectMaskCommands extends EffectCommands, MaskCommands {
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

export const effectCommands: EffectMaskCommands = {
  addEffect(doc, layerId, type, effectId) {
    const layer = findLayer(doc, layerId);
    if (!layer) return doc;
    const effects = layer.effects ?? [];
    // An id collision would make two entries indistinguishable to every command
    // below, so it is refused rather than silently producing a duplicate.
    if (effects.some((e) => e.id === effectId)) return doc;
    const fresh = rampForComposition(defaultEffect(type, effectId), doc, layerId);
    return mapLayer(doc, layerId, (l) => ({
      ...l,
      effects: [...(l.effects ?? []), fresh],
    }));
  },

  setEffectColor(doc, layerId, effectId, key, color) {
    const ok = [color.r, color.g, color.b, color.a].every((v) => Number.isFinite(v));
    if (!ok) return doc;
    const value: Rgba = { r: clamp01(color.r), g: clamp01(color.g), b: clamp01(color.b), a: clamp01(color.a) };
    return mapEffect(doc, layerId, effectId, (e) => {
      if (!effectSpec(e.type)?.colors?.some((c) => c.key === key)) return e;
      const current = e[key];
      if (current && current.r === value.r && current.g === value.g && current.b === value.b && current.a === value.a) return e;
      return { ...e, [key]: value };
    });
  },

  applyEffectPreset(doc, layerId, presetId) {
    const preset = EFFECT_PRESETS.find((p) => p.id === presetId);
    const layer = findLayer(doc, layerId);
    if (!preset || !layer) return doc;
    let existing: readonly { readonly id: string }[] = layer.effects ?? [];
    const added: Effect[] = [];
    for (const item of preset.effects) {
      const id = nextSubId('fx', existing);
      existing = [...existing, { id }];
      const base = defaultEffect(item.type, id);
      const params = item.type === 'gradient-ramp' ? base.params : { ...base.params, ...(item.params ?? {}) };
      let effect: Effect = {
        ...base,
        params,
        ...(item.opacity === undefined ? {} : { opacity: clamp01(item.opacity) }),
        ...(item.color ? { color: { ...item.color } } : {}),
        ...(item.secondaryColor ? { secondaryColor: { ...item.secondaryColor } } : {}),
      };
      if (item.type === 'gradient-ramp') {
        effect = rampForComposition({ ...effect, params: { ...effect.params, shape: item.params?.['shape'] ?? 0 } }, doc, layerId, item.params);
      }
      added.push(effect);
    }
    return mapLayer(doc, layerId, (l) => ({ ...l, effects: [...(l.effects ?? []), ...added] }));
  },

  applyEffectParamPreset(doc, layerId, effectId, presetId) {
    const effect = findLayer(doc, layerId)?.effects?.find((e) => e.id === effectId);
    const preset = effect ? EFFECT_PARAM_PRESETS[effect.type]?.find((p) => p.id === presetId) : undefined;
    if (!effect || !preset) return doc;
    const fresh = defaultEffect(effect.type, effect.id);
    let params: Record<string, number> = { ...fresh.params, ...(preset.params ?? {}) };
    // Clamp against the merged values, so a pair like Levels' input black / white stays ordered.
    for (const spec of effectSpec(effect.type)?.params ?? []) {
      const v = params[spec.key];
      if (v !== undefined) params = { ...params, [spec.key]: clampEffectParam(spec, params, v) };
    }
    let next: Effect = {
      ...fresh,
      enabled: effect.enabled,
      opacity: effect.opacity,
      params,
      ...(preset.color ? { color: { ...preset.color } } : {}),
      ...(preset.secondaryColor ? { secondaryColor: { ...preset.secondaryColor } } : {}),
    };
    if (effect.type === 'gradient-ramp') next = rampForComposition(next, doc, layerId, preset.params);
    return mapEffect(doc, layerId, effectId, () => next);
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

  setEffectParam(doc, layerId, effectId, key, raw) {
    if (!Number.isFinite(raw)) return doc;
    return mapEffect(doc, layerId, effectId, (e) => {
      // BUG-28: hold cross-parameter rules (levels black < white) so the edit cannot save a
      // project the validator rejects on the next load.
      const param = effectSpec(e.type)?.params.find((p) => p.key === key);
      const value = param ? clampEffectParam(param, e.params, raw) : raw;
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
