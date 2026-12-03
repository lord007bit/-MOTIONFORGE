/**
 * Structural validation for the project document. Returns issues rather than
 * throwing, so the caller can present every problem at once.
 */
import type { DomainIssue } from '@mf/core';
import { COMPOSITION_LIMITS } from '@mf/ir';
import {
  CURRENT_SCHEMA_VERSION,
  DOCUMENT_KIND,
  MAX_TIMELINE_FRAMES,
  type ProjectDocument,
  type Composition,
  type Layer,
  LAYER_KINDS,
  isLayerKind,
} from './schema.js';
import {
  compositionDepth,
  findCompositionCycles,
  validateColorConfig,
  validateCompositionGraph,
} from './validate-composition.js';
import { validateGraphCollection } from './validate-graph.js';
import { SIM_LIMITS } from './sim-schema.js';
import { MAX_SOLID_SIZE } from './solid.js';
import { validateProjectAudio } from './audio-schema.js';
import { validateExportPresets } from './export-preset-schema.js';
import { MODEL_ANIMATION_LIMITS } from './scene3d-schema.js';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

const isNonEmptyString = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0;

const isIsoDate = (v: unknown): v is string =>
  typeof v === 'string' && !Number.isNaN(Date.parse(v)) && /\d{4}-\d{2}-\d{2}T/.test(v);

/** A document colour: four finite channels within 0..1. */
function validateRgba(raw: unknown, path: string, issues: DomainIssue[]): void {
  if (!isRecord(raw)) {
    issues.push({ path, message: 'a colour is required' });
    return;
  }
  for (const key of ['r', 'g', 'b', 'a'] as const) {
    const v = raw[key];
    if (!isFiniteNumber(v) || v < 0 || v > 1) issues.push({ path: `${path}.${key}`, message: 'channel must be within 0..1' });
  }
}

/** A model asset's measured metadata (v8). Required on model assets, so a model is never undescribed. */
function validateModelMeta(raw: unknown, path: string, issues: DomainIssue[]): void {
  if (!isRecord(raw)) {
    issues.push({ path, message: 'model assets require model metadata' });
    return;
  }
  if (raw['container'] !== 'glb' && raw['container'] !== 'gltf') issues.push({ path: `${path}.container`, message: "must be 'glb' or 'gltf'" });
  for (const key of ['meshes', 'triangles', 'materials', 'textures'] as const) {
    const v = raw[key];
    if (!isFiniteNumber(v) || v < 0 || !Number.isInteger(v)) issues.push({ path: `${path}.${key}`, message: 'must be a non-negative integer' });
  }
  for (const key of ['boundsMin', 'boundsMax'] as const) {
    const v = raw[key];
    if (!Array.isArray(v) || v.length !== 3 || !v.every((n) => isFiniteNumber(n))) issues.push({ path: `${path}.${key}`, message: 'must be three finite numbers' });
  }
}

function validateLayer(raw: unknown, path: string, issues: DomainIssue[]): void {
  if (!isRecord(raw)) {
    issues.push({ path, message: 'layer must be an object' });
    return;
  }
  if (!isNonEmptyString(raw['id'])) issues.push({ path: `${path}.id`, message: 'required id' });
  if (!isNonEmptyString(raw['name'])) issues.push({ path: `${path}.name`, message: 'required name' });
  const kind = raw['kind'];
  const placement = raw['depthPlacement'];
  if (placement !== undefined) {
    if (!isRecord(placement) || !isNonEmptyString(placement['targetSceneLayerId']) ||
        !isFiniteNumber(placement['cameraDistance']) || placement['cameraDistance'] <= 0) {
      issues.push({ path: `${path}.depthPlacement`, message: 'requires a targetSceneLayerId and finite positive cameraDistance' });
    }
    if (!['shape', 'solid', 'image', 'text', 'particle'].includes(String(kind)) || raw['parentId']) {
      issues.push({ path: `${path}.depthPlacement`, message: 'only ungrouped drawable 2D layers support depth placement' });
    }
  }

  /**
   * The whitelist is written as a `Set` over a typed list rather than a chain of `&&`
   * comparisons, because the chain form silently omits the next kind anyone adds: `particle`
   * existed in `LayerKind` and in the schema, the editor could create one and the renderer
   * could draw one, and yet every project containing one failed validation on load and showed
   * up as *"Unreadable — the stored data is damaged"*. A list typed as
   * `readonly LayerKind[]` cannot be missing a kind the type system knows about.
   */
  if (!isLayerKind(kind)) {
    issues.push({ path: `${path}.kind`, message: `kind must be one of ${LAYER_KINDS.join(' | ')}` });
  }
  /**
   * A graph in the effect position replaces the effect stack (Stage 6).
   *
   * Applying both would require the document to state an order of operations it
   * does not state, and "effects then graph" versus "graph then effects" produce
   * different pixels. Refusing the combination keeps one meaning per document.
   */
  if (raw['graphId'] !== undefined) {
    if (!isNonEmptyString(raw['graphId'])) {
      issues.push({ path: `${path}.graphId`, message: 'graphId must be a non-empty string when present' });
    }
    const effects = raw['effects'];
    if (Array.isArray(effects) && effects.length > 0) {
      issues.push({
        path: `${path}.graphId`,
        message: 'a layer cannot have both a graph and an effect stack; move the effects into the graph',
      });
    }
  }
  /**
   * An image layer without an asset has nothing to draw and nothing to report:
   * the evaluator would skip it silently, which reads as "my layer disappeared".
   * Rejecting it at the document boundary makes the failure the author's to see
   * once, at save, rather than never.
   */
  /**
   * v5 (R3.3). A solid owns its colour and size; before v5 both came from the layer's index
   * (BUG-11), and the migration writes them into every older solid, so a solid without them is
   * damaged data rather than an old document.
   */
  if (kind === 'solid') {
    const solid = raw['solid'];
    if (!isRecord(solid)) {
      issues.push({ path: `${path}.solid`, message: 'solid layers require a solid object with a colour and a size' });
    } else {
      validateRgba(solid['color'], `${path}.solid.color`, issues);
      for (const key of ['width', 'height'] as const) {
        const v = solid[key];
        if (!isFiniteNumber(v) || v <= 0 || v > MAX_SOLID_SIZE) {
          issues.push({ path: `${path}.solid.${key}`, message: `must be a number in (0, ${String(MAX_SOLID_SIZE)}]` });
        }
      }
    }
  } else if (raw['solid'] !== undefined) {
    issues.push({ path: `${path}.solid`, message: 'solid is only valid on solid layers' });
  }
  for (const key of ['inPoint', 'outPoint'] as const) {
    const v = raw[key];
    if (v !== undefined && (!Number.isInteger(v) || (v as number) < 0)) {
      issues.push({ path: `${path}.${key}`, message: 'must be a non-negative whole frame when present' });
    }
  }
  if (Number.isInteger(raw['inPoint']) && Number.isInteger(raw['outPoint']) && (raw['outPoint'] as number) <= (raw['inPoint'] as number)) {
    issues.push({ path: `${path}.outPoint`, message: 'must be after inPoint (the out point is the first frame the layer is gone)' });
  }
  const anchor = raw['anchor'];
  if (anchor !== undefined && (!isRecord(anchor) || !isFiniteNumber(anchor['x']) || !isFiniteNumber(anchor['y']))) {
    issues.push({ path: `${path}.anchor`, message: 'anchor must have finite x and y when present' });
  }
  const startFrame = raw['startFrame'];
  if (startFrame !== undefined && (!Number.isInteger(startFrame) || Math.abs(startFrame as number) > MAX_TIMELINE_FRAMES)) {
    issues.push({ path: `${path}.startFrame`, message: `must be a whole frame within ±${String(MAX_TIMELINE_FRAMES)} when present` });
  }

  if (kind === 'image') {
    if (typeof raw['assetId'] !== 'string' || raw['assetId'].length === 0) {
      issues.push({ path: `${path}.assetId`, message: 'image layers require an assetId' });
    }
    for (const key of ['imageWidth', 'imageHeight'] as const) {
      if (raw[key] !== undefined && (!isFiniteNumber(raw[key]) || raw[key] <= 0)) {
        issues.push({ path: `${path}.${key}`, message: 'must be a positive number when present' });
      }
    }
  } else if (raw['assetId'] !== undefined) {
    // Only image layers reference assets today. Accepting it elsewhere would let a
    // typo create a dangling reference that no importer checks.
    issues.push({ path: `${path}.assetId`, message: 'assetId is only valid on image layers' });
  }
  /**
   * A text layer without content is the same class of bug as an image without an asset:
   * it can never draw anything, and the evaluator would report it as "text, nothing to
   * say" every frame. Rejecting it at the boundary makes it an authoring error with a
   * message rather than a permanent silent skip.
   */
  if (kind === 'text') {
    if (!isRecord(raw['text'])) {
      issues.push({ path: `${path}.text`, message: 'text layers require a text object' });
    } else {
      validateTextContent(raw['text'], `${path}.text`, issues);
    }
  } else if (raw['text'] !== undefined) {
    issues.push({ path: `${path}.text`, message: 'text is only valid on text layers' });
  }
  /**
   * A particle layer must carry an emitter. Without one there is nothing to simulate, and the
   * failure mode of accepting it is the same as an image layer with no asset: a layer that
   * silently draws nothing, forever, with no message.
   *
   * The check is structural (does the object have the fields the simulator reads) rather than
   * exhaustive: `SIM_LIMITS` bounds are enforced where they matter — at the panel's input
   * handlers and in the simulator's own clamps — so a hand-edited file with an absurd rate
   * degrades predictably instead of being rejected wholesale.
   */
  if (kind === 'scene3d') {
    /**
     * A 3D layer must carry a scene.
     *
     * Same rule particle layers follow, and for the same reason: a `scene3d` layer with no scene
     * renders nothing, and an empty render is indistinguishable from a broken asset at the point
     * where the author is looking at a black rectangle. Saying so at validation time turns a
     * mystery into a message.
     *
     * (Wording note: a quoted phrase following the import keyword is matched by the boundary
     * test in `tests/integration/boundaries.test.ts` across this package's source *including
     * comments*, so an innocent quotation in prose reads to it exactly like a module import.
     * The same trap was documented in `@mf/ir` during Stage 8.)
     */
    const scene = raw['scene'];
    if (!isRecord(scene)) {
      issues.push({ path: `${path}.scene`, message: 'scene3d layers require a scene object' });
    }
  } else if (raw['scene'] !== undefined) {
    // A scene on a 2D layer would never be evaluated; refusing it prevents a silent no-op.
    issues.push({ path: `${path}.scene`, message: 'only scene3d layers may carry a scene' });
  }

  if (kind === 'particle') {
    const p = raw['particle'];
    if (!isRecord(p)) {
      issues.push({ path: `${path}.particle`, message: 'particle layers require a particle object' });
    } else {
      if (!isRecord(p['emitter'])) issues.push({ path: `${path}.particle.emitter`, message: 'emitter object required' });
      if (!isRecord(p['simulation'])) issues.push({ path: `${path}.particle.simulation`, message: 'simulation object required' });
      const emitter = p['emitter'];
      if (isRecord(emitter)) {
        for (const key of ['rate', 'capacity', 'seed', 'speed', 'lifetimeMin', 'lifetimeMax'] as const) {
          if (!isFiniteNumber(emitter[key])) {
            issues.push({ path: `${path}.particle.emitter.${key}`, message: 'finite number required' });
          }
        }
        if (isFiniteNumber(emitter['capacity']) && (emitter['capacity'] < 0 || emitter['capacity'] > SIM_LIMITS.maxCapacity)) {
          issues.push({
            path: `${path}.particle.emitter.capacity`,
            message: `must be within 0..${SIM_LIMITS.maxCapacity}`,
          });
        }
        if (
          isFiniteNumber(emitter['lifetimeMin']) &&
          isFiniteNumber(emitter['lifetimeMax']) &&
          emitter['lifetimeMin'] > emitter['lifetimeMax']
        ) {
          issues.push({
            path: `${path}.particle.emitter.lifetimeMin`,
            message: 'lifetimeMin must not exceed lifetimeMax',
          });
        }
        const model = emitter['model'];
        if (model !== 'numerical' && model !== 'procedural' && model !== 'stylised') {
          issues.push({
            path: `${path}.particle.emitter.model`,
            message: 'must be numerical, procedural or stylised',
          });
        }
      }
      const simulation = p['simulation'];
      if (isRecord(simulation) && Array.isArray(simulation['forces']) && simulation['forces'].length > SIM_LIMITS.maxForces) {
        issues.push({
          path: `${path}.particle.simulation.forces`,
          message: `at most ${SIM_LIMITS.maxForces} force fields per layer`,
        });
      }
    }
  } else if (raw['particle'] !== undefined) {
    issues.push({ path: `${path}.particle`, message: 'particle is only valid on particle layers' });
  }
  // Optional v3 fields are type-checked only when present; absence means "none".
  if (raw['parentId'] !== undefined && raw['parentId'] !== null && typeof raw['parentId'] !== 'string') {
    issues.push({ path: `${path}.parentId`, message: 'parentId must be a string or null when present' });
  }
  if (typeof raw['visible'] !== 'boolean') issues.push({ path: `${path}.visible`, message: 'boolean required' });
  if (typeof raw['locked'] !== 'boolean') issues.push({ path: `${path}.locked`, message: 'boolean required' });

  const t = raw['transform'];
  if (!isRecord(t)) {
    issues.push({ path: `${path}.transform`, message: 'transform object required' });
    return;
  }
  for (const key of ['x', 'y', 'scaleX', 'scaleY', 'rotationDeg', 'opacity'] as const) {
    if (!isFiniteNumber(t[key])) {
      issues.push({ path: `${path}.transform.${key}`, message: 'finite number required' });
    }
  }
  if (isFiniteNumber(t['opacity']) && (t['opacity'] < 0 || t['opacity'] > 1)) {
    issues.push({ path: `${path}.transform.opacity`, message: 'opacity must be within 0..1' });
  }
}

/**
 * Limits for text, named rather than inline.
 *
 * A 10 000-character headline is legitimate; a 10-million-character one is a paste
 * accident that would make shaping take seconds per frame. The bound is here so the
 * failure is a validation message the author can act on rather than a frozen tab.
 */
export const TEXT_LIMITS = {
  maxLength: 10_000,
  maxFontSize: 4096,
  minFontSize: 0.5,
  maxLineHeight: 20,
  minLineHeight: 0.1,
  maxStagger: 600,
  maxDuration: 3600,
  maxOffset: 4096,
} as const;

const KINETIC_PRESETS = [
  'fade-in',
  'rise',
  'drop',
  'scale-in',
  'slide-left',
  'slide-right',
  'blur-in',
  'wave',
] as const;
const KINETIC_ORDERS = ['sequential', 'reverse', 'center-out', 'edges-in'] as const;

function validateTextContent(raw: Record<string, unknown>, path: string, issues: DomainIssue[]): void {
  if (typeof raw['text'] !== 'string') {
    issues.push({ path: `${path}.text`, message: 'text must be a string' });
  } else if (raw['text'].length > TEXT_LIMITS.maxLength) {
    issues.push({
      path: `${path}.text`,
      message: `text is ${String(raw['text'].length)} characters; the limit is ${String(TEXT_LIMITS.maxLength)}`,
    });
  }
  if (!isNonEmptyString(raw['fontId'])) {
    issues.push({ path: `${path}.fontId`, message: 'a font id is required so the layer can shape the text' });
  }
  const fontSize = raw['fontSize'];
  if (!isFiniteNumber(fontSize) || fontSize < TEXT_LIMITS.minFontSize || fontSize > TEXT_LIMITS.maxFontSize) {
    issues.push({
      path: `${path}.fontSize`,
      message: `fontSize must be a number within ${String(TEXT_LIMITS.minFontSize)}..${String(TEXT_LIMITS.maxFontSize)}`,
    });
  }
  const lineHeight = raw['lineHeight'];
  if (!isFiniteNumber(lineHeight) || lineHeight < TEXT_LIMITS.minLineHeight || lineHeight > TEXT_LIMITS.maxLineHeight) {
    issues.push({
      path: `${path}.lineHeight`,
      message: `lineHeight must be within ${String(TEXT_LIMITS.minLineHeight)}..${String(TEXT_LIMITS.maxLineHeight)}`,
    });
  }
  const align = raw['align'];
  if (align !== 'left' && align !== 'center' && align !== 'right') {
    issues.push({ path: `${path}.align`, message: 'align must be left | center | right' });
  }
  if (!isRecord(raw['color'])) {
    issues.push({ path: `${path}.color`, message: 'a colour is required' });
  } else {
    for (const key of ['r', 'g', 'b', 'a'] as const) {
      if (!isFiniteNumber(raw['color'][key])) issues.push({ path: `${path}.color.${key}`, message: 'finite number required' });
    }
  }
  for (const key of ['letterSpacing', 'wordSpacing'] as const) {
    if (raw[key] !== undefined && !isFiniteNumber(raw[key])) {
      issues.push({ path: `${path}.${key}`, message: 'must be a finite number when present' });
    }
  }
  if (raw['fallbackFontIds'] !== undefined) {
    const list = raw['fallbackFontIds'];
    if (!Array.isArray(list) || list.some((id) => !isNonEmptyString(id))) {
      issues.push({ path: `${path}.fallbackFontIds`, message: 'must be an array of font ids' });
    }
  }
  if (raw['kinetic'] !== undefined) validateKinetic(raw['kinetic'], `${path}.kinetic`, issues);
}

function validateKinetic(raw: unknown, path: string, issues: DomainIssue[]): void {
  if (!isRecord(raw)) {
    issues.push({ path, message: 'kinetic settings must be an object' });
    return;
  }
  if (!(KINETIC_PRESETS as readonly unknown[]).includes(raw['preset'])) {
    issues.push({ path: `${path}.preset`, message: `preset must be one of ${KINETIC_PRESETS.join(', ')}` });
  }
  for (const key of ['stagger', 'duration'] as const) {
    const value = raw[key];
    if (!isFiniteNumber(value) || value < 0) {
      issues.push({ path: `${path}.${key}`, message: 'must be a non-negative number of frames' });
      continue;
    }
    const max = key === 'stagger' ? TEXT_LIMITS.maxStagger : TEXT_LIMITS.maxDuration;
    if (value > max) issues.push({ path: `${path}.${key}`, message: `must not exceed ${String(max)} frames` });
  }
  if (raw['delay'] !== undefined && (!isFiniteNumber(raw['delay']) || raw['delay'] < 0)) {
    issues.push({ path: `${path}.delay`, message: 'must be a non-negative number of frames' });
  }
  if (raw['order'] !== undefined && !(KINETIC_ORDERS as readonly unknown[]).includes(raw['order'])) {
    issues.push({ path: `${path}.order`, message: `order must be one of ${KINETIC_ORDERS.join(', ')}` });
  }
  if (raw['excluded'] !== undefined) {
    const excluded = raw['excluded'];
    if (!Array.isArray(excluded) || excluded.some((i) => !Number.isInteger(i) || (i as number) < 0)) {
      issues.push({ path: `${path}.excluded`, message: 'must be an array of non-negative integer cluster indices' });
    }
  }
  for (const key of ['offsetX', 'offsetY'] as const) {
    if (raw[key] !== undefined && (!isFiniteNumber(raw[key]) || Math.abs(raw[key]) > TEXT_LIMITS.maxOffset)) {
      issues.push({ path: `${path}.${key}`, message: `must be a finite number within ±${String(TEXT_LIMITS.maxOffset)}` });
    }
  }
}

function validateComposition(raw: unknown, path: string, issues: DomainIssue[]): void {
  if (!isRecord(raw)) {
    issues.push({ path, message: 'composition must be an object' });
    return;
  }
  if (!isNonEmptyString(raw['id'])) issues.push({ path: `${path}.id`, message: 'required id' });
  if (!isNonEmptyString(raw['name'])) issues.push({ path: `${path}.name`, message: 'required name' });

  const s = raw['settings'];
  if (!isRecord(s)) {
    issues.push({ path: `${path}.settings`, message: 'settings object required' });
    return;
  }
  if (!isFiniteNumber(s['width']) || s['width'] < 1 || s['width'] > 16384) {
    issues.push({ path: `${path}.settings.width`, message: 'width must be 1..16384' });
  }
  if (!isFiniteNumber(s['height']) || s['height'] < 1 || s['height'] > 16384) {
    issues.push({ path: `${path}.settings.height`, message: 'height must be 1..16384' });
  }
  if (!isFiniteNumber(s['fpsNumerator']) || s['fpsNumerator'] <= 0) {
    issues.push({ path: `${path}.settings.fpsNumerator`, message: 'fps numerator must be > 0' });
  }
  if (!isFiniteNumber(s['fpsDenominator']) || s['fpsDenominator'] <= 0) {
    issues.push({ path: `${path}.settings.fpsDenominator`, message: 'fps denominator must be > 0' });
  }
  if (!isFiniteNumber(s['durationFrames']) || s['durationFrames'] < 1) {
    issues.push({ path: `${path}.settings.durationFrames`, message: 'duration must be >= 1 frame' });
  }
  const bg = s['background'];
  if (!isRecord(bg)) {
    issues.push({ path: `${path}.settings.background`, message: 'background object required' });
  } else {
    for (const key of ['r', 'g', 'b', 'a'] as const) {
      if (!isFiniteNumber(bg[key]) || bg[key] < 0 || bg[key] > 1) {
        issues.push({ path: `${path}.settings.background.${key}`, message: 'channel must be within 0..1' });
      }
    }
  }

  const layers = raw['layers'];
  if (!Array.isArray(layers)) {
    issues.push({ path: `${path}.layers`, message: 'layers array required' });
    return;
  }
  layers.forEach((layer, i) => { validateLayer(layer, `${path}.layers[${String(i)}]`, issues); });
  const depthTargets = new Set<string>();
  layers.forEach((layer, i) => {
    if (!isRecord(layer) || !isRecord(layer['depthPlacement'])) return;
    const targetId = layer['depthPlacement']['targetSceneLayerId'];
    const target = layers.find(l => isRecord(l) && l['id'] === targetId);
    if (!isRecord(target) || target['kind'] !== 'scene3d' || target['parentId']) issues.push({ path: `${path}.layers[${i}].depthPlacement`, message: 'target must be an ungrouped 3D scene in the same composition' });
    if (typeof targetId === 'string') {
      if (depthTargets.has(targetId)) issues.push({ path: `${path}.layers[${i}].depthPlacement`, message: 'only one inserted layer per scene is supported' });
      depthTargets.add(targetId);
    }
  });


  // Animation tracks (schema v2). A missing array is tolerated so a v1 document
  // reaches the migration runner instead of being rejected as malformed.
  const tracks = raw['tracks'];
  if (tracks !== undefined) {
    if (!Array.isArray(tracks)) {
      issues.push({ path: `${path}.tracks`, message: 'tracks must be an array when present' });
      return;
    }
    tracks.forEach((track, i) => { validateTrack(track, `${path}.tracks[${String(i)}]`, issues); });
  }

  // v6 (R4): typed tracks, markers, work area. All optional.
  const typed = raw['typedTracks'];
  if (typed !== undefined) {
    if (!Array.isArray(typed)) {
      issues.push({ path: `${path}.typedTracks`, message: 'typedTracks must be an array when present' });
    } else {
      const seen = new Set<string>();
      typed.forEach((track, i) => {
        const tp = `${path}.typedTracks[${String(i)}]`;
        validateTypedTrack(track, tp, issues);
        if (isRecord(track)) {
          const key = `${String(track['layerId'])}::${String(track['property'])}`;
          if (seen.has(key)) issues.push({ path: tp, message: 'a property has at most one typed track' });
          seen.add(key);
        }
      });
    }
  }
  const markers = raw['markers'];
  if (markers !== undefined) {
    if (!Array.isArray(markers)) {
      issues.push({ path: `${path}.markers`, message: 'markers must be an array when present' });
    } else {
      const ids = new Set<string>();
      let previous = -Infinity;
      markers.forEach((m, i) => {
        const mp = `${path}.markers[${String(i)}]`;
        if (!isRecord(m)) { issues.push({ path: mp, message: 'marker must be an object' }); return; }
        if (!isNonEmptyString(m['id'])) issues.push({ path: `${mp}.id`, message: 'required id' });
        else if (ids.has(m['id'])) issues.push({ path: `${mp}.id`, message: 'marker ids must be unique' });
        else ids.add(m['id']);
        if (typeof m['name'] !== 'string' || m['name'].length > 120) issues.push({ path: `${mp}.name`, message: 'name must be a string of at most 120 characters' });
        const frame = m['frame'];
        if (!Number.isInteger(frame) || (frame as number) < 0) issues.push({ path: `${mp}.frame`, message: 'frame must be a non-negative whole frame' });
        else {
          if ((frame as number) < previous) issues.push({ path: `${mp}.frame`, message: 'markers must be sorted by frame' });
          previous = frame as number;
        }
      });
    }
  }
  const workArea = raw['workArea'];
  if (workArea !== undefined) {
    const duration = isFiniteNumber(s['durationFrames']) ? s['durationFrames'] : Infinity;
    if (!isRecord(workArea) || !Number.isInteger(workArea['start']) || !Number.isInteger(workArea['end'])) {
      issues.push({ path: `${path}.workArea`, message: 'workArea must have whole-frame start and end when present' });
    } else if ((workArea['start'] as number) < 0 || (workArea['end'] as number) <= (workArea['start'] as number) || (workArea['end'] as number) > duration) {
      issues.push({ path: `${path}.workArea`, message: 'workArea must satisfy 0 ≤ start < end ≤ duration' });
    }
  }
}

/** A colour or vec2 track (v6). */
function validateTypedTrack(raw: unknown, path: string, issues: DomainIssue[]): void {
  if (!isRecord(raw)) {
    issues.push({ path, message: 'typed track must be an object' });
    return;
  }
  if (!isNonEmptyString(raw['layerId'])) issues.push({ path: `${path}.layerId`, message: 'required layerId' });
  const property = raw['property'];
  if (!isNonEmptyString(property) || !/^[a-zA-Z]+(\.[A-Za-z0-9_-]+)*$/.test(property)) {
    issues.push({ path: `${path}.property`, message: 'property must be a path such as solid.color or anchor' });
  }
  const valueType = raw['valueType'];
  if (valueType !== 'color' && valueType !== 'vec2') {
    issues.push({ path: `${path}.valueType`, message: 'valueType must be color | vec2' });
    return;
  }
  const keys = raw['keys'];
  if (!Array.isArray(keys) || keys.length === 0) {
    issues.push({ path: `${path}.keys`, message: 'a non-empty keys array is required' });
    return;
  }
  const size = valueType === 'color' ? 4 : 2;
  let previous = -Infinity;
  keys.forEach((key, i) => {
    const kp = `${path}.keys[${String(i)}]`;
    if (!isRecord(key)) { issues.push({ path: kp, message: 'key must be an object' }); return; }
    const frame = key['frame'];
    if (!Number.isInteger(frame)) issues.push({ path: `${kp}.frame`, message: 'frame must be an integer' });
    else {
      if ((frame as number) <= previous) issues.push({ path: `${kp}.frame`, message: `frame ${String(frame)} must be after ${String(previous)}` });
      previous = frame as number;
    }
    const value = key['value'];
    if (!Array.isArray(value) || value.length !== size || !value.every(isFiniteNumber)) {
      issues.push({ path: `${kp}.value`, message: `value must be ${String(size)} finite numbers` });
    } else if (valueType === 'color' && !value.every((c) => c >= 0 && c <= 1)) {
      issues.push({ path: `${kp}.value`, message: 'colour channels must be within 0..1' });
    }
    const interp = key['interpolation'];
    if (interp !== 'linear' && interp !== 'hold' && interp !== 'bezier') {
      issues.push({ path: `${kp}.interpolation`, message: 'must be linear | hold | bezier' });
    }
    const ease = key['ease'];
    if (ease !== undefined || interp === 'bezier') {
      if (!isRecord(ease) || !(['x1', 'y1', 'x2', 'y2'] as const).every((k) => isFiniteNumber(ease[k]))) {
        issues.push({ path: `${kp}.ease`, message: 'ease needs finite x1, y1, x2, y2 (required for bezier)' });
      } else if ((ease['x1'] as number) < 0 || (ease['x1'] as number) > 1 || (ease['x2'] as number) < 0 || (ease['x2'] as number) > 1) {
        issues.push({ path: `${kp}.ease`, message: 'ease x1 and x2 must be within 0..1' });
      }
    }
  });
}

function validateTrack(raw: unknown, path: string, issues: DomainIssue[]): void {
  if (!isRecord(raw)) {
    issues.push({ path, message: 'track must be an object' });
    return;
  }
  if (!isNonEmptyString(raw['layerId'])) issues.push({ path: `${path}.layerId`, message: 'required layerId' });
  const property = raw['property'];
  if (!isNonEmptyString(property)) {
    issues.push({ path: `${path}.property`, message: 'required property path' });
  } else if (!/^[a-zA-Z]+(\.[A-Za-z0-9_-]+)+$/.test(property)) {
    // BUG-27 (R4.1): segments after the first were letters only, but effect and mask ids are
    // generated as `fx-1` / `mask-1`, so a track on `effect.fx-1.radius` made the whole project
    // fail validation on its next load. The first segment names the family and stays letters.
    issues.push({ path: `${path}.property`, message: 'property must be a dotted path such as transform.x' });
  }
  const keys = raw['keys'];
  if (!Array.isArray(keys)) {
    issues.push({ path: `${path}.keys`, message: 'keys array required' });
    return;
  }
  let previous = -Infinity;
  keys.forEach((key, i) => {
    const kp = `${path}.keys[${String(i)}]`;
    if (!isRecord(key)) {
      issues.push({ path: kp, message: 'key must be an object' });
      return;
    }
    const frame = key['frame'];
    if (!isFiniteNumber(frame) || !Number.isInteger(frame)) {
      issues.push({ path: `${kp}.frame`, message: 'frame must be an integer' });
    } else {
      // Strictly increasing: duplicate frames have no defined interpolation.
      if (frame <= previous) {
        issues.push({ path: `${kp}.frame`, message: `frame ${String(frame)} must be after ${String(previous)}` });
      }
      previous = frame;
    }
    if (!isFiniteNumber(key['value'])) issues.push({ path: `${kp}.value`, message: 'value must be finite' });
    if (key['restore'] !== undefined && !isFiniteNumber(key['restore'])) {
      issues.push({ path: `${kp}.restore`, message: 'restore must be finite when present' });
    }
    const interp = key['interpolation'];
    if (interp !== 'linear' && interp !== 'hold' && interp !== 'bezier' && interp !== 'stepped') {
      issues.push({ path: `${kp}.interpolation`, message: 'must be linear | hold | bezier | stepped' });
    }
    for (const handle of ['inHandle', 'outHandle'] as const) {
      const h = key[handle];
      if (h === undefined) continue;
      if (!isRecord(h)) {
        issues.push({ path: `${kp}.${handle}`, message: 'handle must be an object when present' });
        continue;
      }
      if (!isFiniteNumber(h['frame'])) issues.push({ path: `${kp}.${handle}.frame`, message: 'handle frame must be finite' });
      if (!isFiniteNumber(h['value'])) issues.push({ path: `${kp}.${handle}.value`, message: 'handle value must be finite' });
    }
  });
}

/**
 * Validate an unknown value as a ProjectDocument.
 * A structurally valid document with a different schemaVersion is reported as
 * `ok: false` with a dedicated reason so the caller can route it to migration
 * rather than to the repair UI.
 */
export type ValidationResult =
  | { readonly ok: true; readonly document: ProjectDocument }
  | { readonly ok: false; readonly issues: readonly DomainIssue[]; readonly reason: 'malformed' | 'unsupported_version' | 'wrong_kind'; readonly foundVersion?: number };

export function validateProjectDocument(raw: unknown): ValidationResult {
  const issues: DomainIssue[] = [];

  if (!isRecord(raw)) {
    return { ok: false, reason: 'malformed', issues: [{ path: '$', message: 'document must be an object' }] };
  }
  if (raw['kind'] !== DOCUMENT_KIND) {
    issues.push({ path: '$.kind', message: `kind must be "${DOCUMENT_KIND}"` });
    return { ok: false, reason: 'wrong_kind', issues };
  }
  if (!isFiniteNumber(raw['schemaVersion'])) {
    issues.push({ path: '$.schemaVersion', message: 'numeric schemaVersion required' });
    return { ok: false, reason: 'malformed', issues };
  }
  const version = raw['schemaVersion'];
  if (version !== CURRENT_SCHEMA_VERSION) {
    return {
      ok: false,
      reason: 'unsupported_version',
      foundVersion: version,
      issues: [{ path: '$.schemaVersion', message: `expected ${String(CURRENT_SCHEMA_VERSION)}, found ${String(version)}` }],
    };
  }

  if (!isNonEmptyString(raw['id'])) issues.push({ path: '$.id', message: 'required id' });
  if (!isNonEmptyString(raw['name'])) issues.push({ path: '$.name', message: 'required name' });
  if (!isIsoDate(raw['createdAt'])) issues.push({ path: '$.createdAt', message: 'ISO-8601 timestamp required' });
  if (!isIsoDate(raw['updatedAt'])) issues.push({ path: '$.updatedAt', message: 'ISO-8601 timestamp required' });

  const comps = raw['compositions'];
  if (!Array.isArray(comps)) {
    issues.push({ path: '$.compositions', message: 'compositions array required' });
  } else {
    if (comps.length === 0) {
      issues.push({ path: '$.compositions', message: 'at least one composition required' });
    }
    const seen = new Set<string>();
    comps.forEach((c, i) => {
      validateComposition(c, `$.compositions[${String(i)}]`, issues);
      if (isRecord(c) && typeof c['id'] === 'string') {
        if (seen.has(c['id'])) {
          issues.push({ path: `$.compositions[${String(i)}].id`, message: 'duplicate composition id' });
        }
        seen.add(c['id']);
      }
    });
  }

  // --- Stage 6: node graphs (additive, optional) ----------------------------
  const graphIds = validateGraphCollection(raw['graphs'], '$.graphs', issues);

  // Layer `graphId` references are checked after the collection is known, so the
  // message can name the graph that is missing rather than guessing its shape.
  if (Array.isArray(comps)) {
    comps.forEach((composition, ci) => {
      if (!isRecord(composition) || !Array.isArray(composition['layers'])) return;
      composition['layers'].forEach((layer, li) => {
        if (!isRecord(layer) || typeof layer['graphId'] !== 'string') return;
        if (!graphIds.has(layer['graphId'])) {
          issues.push({
            path: `$.compositions[${String(ci)}].layers[${String(li)}].graphId`,
            message: `references graph "${layer['graphId']}", which is not in this project`,
          });
        }
      });
    });
  }

  // --- Stage 5: the project's asset manifest (additive, optional) -----------
  const assets = raw['assets'];
  if (assets !== undefined) {
    if (!Array.isArray(assets)) {
      issues.push({ path: '$.assets', message: 'assets must be an array when present' });
    } else {
      const seenAssets = new Set<string>();
      assets.forEach((asset, i) => {
        const ap = `$.assets[${String(i)}]`;
        if (!isRecord(asset)) {
          issues.push({ path: ap, message: 'asset must be an object' });
          return;
        }
        if (!isNonEmptyString(asset['id'])) issues.push({ path: `${ap}.id`, message: 'required id' });
        else if (seenAssets.has(asset['id'])) issues.push({ path: `${ap}.id`, message: 'duplicate asset id' });
        else seenAssets.add(asset['id']);
        if (!isNonEmptyString(asset['name'])) issues.push({ path: `${ap}.name`, message: 'required name' });
        if (!isNonEmptyString(asset['mimeType'])) issues.push({ path: `${ap}.mimeType`, message: 'required mimeType' });
        /**
         * `bytes` is positive for every asset. `width`/`height` are positive only for visual
         * media: an audio asset has no pixels, and the document records `0` rather than
         * inventing a sentinel. Requiring them positive would have made every audio asset
         * unloadable — the same class of defect as the missing `particle` kind in Stage 8.
         */
        if (!isFiniteNumber(asset['bytes']) || asset['bytes'] <= 0) {
          issues.push({ path: `${ap}.bytes`, message: 'must be a positive number' });
        }
        // Audio and models (v8) have no pixel size; both record 0.
        const isSizeless = asset['kind'] === 'audio' || asset['kind'] === 'model';
        for (const key of ['width', 'height'] as const) {
          const value = asset[key];
          if (!isFiniteNumber(value)) {
            issues.push({ path: `${ap}.${key}`, message: 'finite number required' });
          } else if (!isSizeless && value <= 0) {
            issues.push({ path: `${ap}.${key}`, message: 'must be a positive number for visual media' });
          } else if (isSizeless && value !== 0) {
            issues.push({ path: `${ap}.${key}`, message: `${asset['kind'] === 'model' ? 'model' : 'audio'} assets have no pixel dimensions; must be 0` });
          }
        }
        if (!isNonEmptyString(asset['hash'])) issues.push({ path: `${ap}.hash`, message: 'required content hash' });
        if (asset['colourSpace'] !== 'srgb' && asset['colourSpace'] !== 'unknown-profile') {
          issues.push({ path: `${ap}.colourSpace`, message: "must be 'srgb' or 'unknown-profile'" });
        }
        if (asset['kind'] !== 'image' && asset['kind'] !== 'video' && asset['kind'] !== 'audio' && asset['kind'] !== 'model' && asset['kind'] !== 'environment') {
          issues.push({ path: `${ap}.kind`, message: "must be 'image', 'video', 'audio', 'model' or 'environment'" });
        }
        if (asset['kind'] === 'model') validateModelMeta(asset['model'], `${ap}.model`, issues);
        else if (asset['model'] !== undefined) issues.push({ path: `${ap}.model`, message: 'only model assets carry model metadata' });
        if (asset['durationSeconds'] !== undefined && (!isFiniteNumber(asset['durationSeconds']) || asset['durationSeconds'] <= 0)) {
          issues.push({ path: `${ap}.durationSeconds`, message: 'must be a positive number when present' });
        }
      });
    }
  }

  // --- Stage 9: audio clips and bindings (additive, optional) ---------------
  if (raw['audio'] !== undefined) {
    const layerIds = new Set<string>();
    if (Array.isArray(comps)) {
      for (const composition of comps) {
        if (!isRecord(composition) || !Array.isArray(composition['layers'])) continue;
        for (const layer of composition['layers']) {
          if (isRecord(layer) && typeof layer['id'] === 'string') layerIds.add(layer['id']);
        }
      }
    }
    const assetIds = new Set<string>();
    if (Array.isArray(assets)) {
      for (const asset of assets) {
        if (isRecord(asset) && typeof asset['id'] === 'string') assetIds.add(asset['id']);
      }
    }
    const compositionIds = new Set<string>();
    if (Array.isArray(comps)) {
      for (const composition of comps) if (isRecord(composition) && typeof composition['id'] === 'string') compositionIds.add(composition['id']);
    }
    validateProjectAudio(raw['audio'], { layerIds, assetIds, compositionIds }, issues);
  }

  // --- schema v10: export presets (R7.5, additive, optional) ----------------
  validateExportPresets(raw['exportPresets'], issues);

  // --- schema v3: project settings and colour configuration -----------------
  const settings = raw['settings'];
  if (settings === undefined) {
    // A v2 document has no project settings. That is not malformed — it is a
    // document for the migration runner, exactly like a missing `tracks` array.
    // Only reject it when the version claims to be v3 or later, where the field
    // is required.
    if (version >= 3) issues.push({ path: '$.settings', message: 'project settings object required (schema v3)' });
  } else if (!isRecord(settings)) {
    issues.push({ path: '$.settings', message: 'project settings must be an object' });
  } else {
    validateColorConfig(settings['colorConfig'], '$.settings.colorConfig', issues);
  }

  if (issues.length > 0) return { ok: false, reason: 'malformed', issues };

  const document = raw as unknown as ProjectDocument;

  /**
   * Graph validation runs only once the document is structurally sound: it walks
   * parent links and composition references, which requires well-formed ids and
   * arrays. Running it on a malformed document would produce a cascade of
   * derived errors that bury the actual problem.
   */
  document.compositions.forEach((comp, i) => {
    validateCompositionGraph(comp, document, `$.compositions[${String(i)}]`, issues);
  });

  /**
   * Every `assetId` on a layer must be declared in the project's manifest.
   *
   * This is the document-level half of the missing-asset check; the package reader
   * does the other half (declared but not present in the archive). Splitting them
   * means a document opened from the database — where files are separate records —
   * catches a dangling reference exactly as a package does.
   */
  const declared = new Set((document.assets ?? []).map((asset) => asset.id));
  document.compositions.forEach((comp, ci) => {
    comp.layers.forEach((layer, li) => {
      const assetId = (layer as { assetId?: unknown }).assetId;
      if (typeof assetId === 'string' && !declared.has(assetId)) {
        issues.push({
          path: `$.compositions[${String(ci)}].layers[${String(li)}].assetId`,
          message: `references asset "${assetId}", which is not in the project's assets manifest`,
        });
      }
      /**
       * The same rule for a 3D model object (BUG-46): it must name a declared asset of kind
       * `model`. Without this, a model object with no asset, or one naming an image, loaded
       * without complaint and drew nothing; the evaluator's "not loaded" note was the only trace,
       * and it reads as "still loading" rather than "this file is damaged".
       */
      /**
       * And for a scene's environment (R6.7): it must name a declared `environment` asset. A scene
       * naming a missing or wrong-kind asset would otherwise render unlit by it with no trace beyond
       * a "not loaded" note.
       */
      const environment = (layer as { scene?: { environment?: unknown } }).scene?.environment;
      if (isRecord(environment)) {
        const path = `$.compositions[${String(ci)}].layers[${String(li)}].scene.environment.assetId`;
        const environmentId = environment['assetId'];
        const asset = typeof environmentId === 'string' ? (document.assets ?? []).find((a) => a.id === environmentId) : undefined;
        if (typeof environmentId !== 'string' || environmentId.length === 0) {
          issues.push({ path, message: 'an environment must name its environment asset' });
        } else if (!asset) {
          issues.push({ path, message: `references environment "${environmentId}", which is not in the project's assets manifest` });
        } else if (asset.kind !== 'environment') {
          issues.push({ path, message: `references "${environmentId}", which is a ${asset.kind} asset, not an environment map` });
        }
      }
      const objects = (layer as { scene?: { objects?: unknown } }).scene?.objects;
      if (!Array.isArray(objects)) return;
      objects.forEach((object: unknown, oi) => {
        if (!isRecord(object) || object['primitive'] !== 'model') return;
        const path = `$.compositions[${String(ci)}].layers[${String(li)}].scene.objects[${String(oi)}].modelAssetId`;
        const modelAssetId = object['modelAssetId'];
        if (typeof modelAssetId !== 'string' || modelAssetId.length === 0) {
          issues.push({ path, message: 'a model object must name its model asset' });
          return;
        }
        // The clip to play (v11, R8.8): strict here, where the scene reader would repair.
        if (object['animation'] !== undefined) {
          const at = `$.compositions[${String(ci)}].layers[${String(li)}].scene.objects[${String(oi)}].animation`;
          const animation = object['animation'];
          if (!isRecord(animation)) {
            issues.push({ path: at, message: 'must be an object (schema v11)' });
          } else {
            const { maxClip, maxSpeed, maxOffsetFrames } = MODEL_ANIMATION_LIMITS;
            const clip = animation['clip'];
            if (typeof clip !== 'number' || !Number.isInteger(clip) || clip < 0 || clip > maxClip) issues.push({ path: `${at}.clip`, message: `must be a clip index from 0 to ${String(maxClip)}` });
            const speed = animation['speed'];
            if (typeof speed !== 'number' || !Number.isFinite(speed) || Math.abs(speed) > maxSpeed) issues.push({ path: `${at}.speed`, message: `must be a number from −${String(maxSpeed)} to ${String(maxSpeed)}` });
            const offset = animation['offsetFrames'];
            if (typeof offset !== 'number' || !Number.isFinite(offset) || Math.abs(offset) > maxOffsetFrames) issues.push({ path: `${at}.offsetFrames`, message: `must be a number of frames within ±${String(maxOffsetFrames)}` });
            if (typeof animation['loop'] !== 'boolean') issues.push({ path: `${at}.loop`, message: 'must be true or false' });
          }
        }
        const asset = (document.assets ?? []).find((a) => a.id === modelAssetId);
        if (!asset) {
          issues.push({ path, message: `references model "${modelAssetId}", which is not in the project's assets manifest` });
        } else if (asset.kind !== 'model') {
          issues.push({ path, message: `references "${modelAssetId}", which is a ${asset.kind} asset, not a model` });
        }
      });
    });
  });

  const cycles = findCompositionCycles(document);
  for (const cycle of cycles) {
    issues.push({
      path: '$.compositions',
      message: `composition reference cycle detected: ${cycle}. Nested compositions must not reference each other in a loop.`,
    });
  }

  if (cycles.length === 0) {
    const depth = compositionDepth(document);
    if (depth > COMPOSITION_LIMITS.maxNestingDepth) {
      issues.push({
        path: '$.compositions',
        message: `nesting depth ${String(depth)} exceeds the limit of ${String(COMPOSITION_LIMITS.maxNestingDepth)}`,
      });
    }
  }

  if (issues.length > 0) return { ok: false, reason: 'malformed', issues };
  return { ok: true, document };
}

/** Convenience for tests and internal callers that hold a typed document. */
export function assertValidDocument(doc: ProjectDocument): readonly DomainIssue[] {
  const r = validateProjectDocument(doc);
  return r.ok ? [] : r.issues;
}

export type { Composition, Layer };
