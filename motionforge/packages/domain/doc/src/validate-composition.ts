/**
 * Composition-level validation: colour config, shapes, masks, effects, hierarchy
 * and composition nesting.
 *
 * Separated from `validate.ts` because that module validates *shape of data*
 * (is this a number, is this an array) while this module validates *meaning*
 * across the document (does this parent exist, is this reference a cycle, is
 * this mask a shape with an interior). Mixing the two makes a single 400-line
 * function that is impossible to read and easy to extend wrongly.
 *
 * Every issue carries a `path` in the same `$.compositions[0].layers[2]…` form
 * the rest of validation uses, so the UI can point at the offending field.
 */
import type { DomainIssue } from '@mf/core';
import { COMPOSITION_LIMITS, isRegisteredColorSpace, REGISTERED_COLOR_SPACES } from '@mf/ir';
import type { Composition, Layer, Mask, Effect, ProjectDocument, ShapeGeometry } from './schema.js';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const SHAPE_KINDS = ['rect', 'ellipse', 'line', 'polygon', 'path'] as const;
const MASK_MODES = ['add', 'subtract', 'intersect'] as const;
const BLEND_MODES = ['normal', 'multiply', 'screen', 'add', 'difference', 'overlay'] as const;
const EFFECT_TYPES = [
  'gaussian-blur',
  'directional-blur',
  'brightness-contrast',
  'hue-saturation',
  'levels',
  'drop-shadow',
  'glow',
  'gradient-ramp',
  'fill',
  'tint',
] as const;
const MATTE_MODES = ['alpha', 'alpha-inverted', 'luma', 'luma-inverted'] as const;

/** An optional effect colour: four finite channels within 0..1. */
function validateEffectColor(raw: unknown, path: string, issues: DomainIssue[]): void {
  if (raw === undefined) return;
  if (!isRecord(raw)) {
    issues.push({ path, message: 'colour must be an object { r, g, b, a }' });
    return;
  }
  for (const k of ['r', 'g', 'b', 'a'] as const) {
    const v = raw[k];
    if (!isFiniteNumber(v) || v < 0 || v > 1) issues.push({ path: `${path}.${k}`, message: 'must be within 0..1' });
  }
}

/* ------------------------------------------------------------------ *
 * Colour configuration
 * ------------------------------------------------------------------ */

/**
 * Validate `project.settings.colorConfig`.
 *
 * Rejections are deliberate and specific: an unregistered space name is an
 * error rather than a silent fallback to sRGB (spec §9), a non-`none` view
 * transform or tone map is rejected because v1 does not implement them and
 * accepting-and-ignoring would be a capability lie (spec §6.1, §7).
 */
export function validateColorConfig(raw: unknown, path: string, issues: DomainIssue[]): void {
  if (!isRecord(raw)) {
    issues.push({ path, message: 'colorConfig object required' });
    return;
  }
  for (const key of ['inputSpace', 'workingSpace', 'outputSpace'] as const) {
    const value = raw[key];
    if (typeof value !== 'string') {
      issues.push({ path: `${path}.${key}`, message: `colour space name required (one of ${REGISTERED_COLOR_SPACES.join(', ')})` });
      continue;
    }
    if (!isRegisteredColorSpace(value)) {
      issues.push({
        path: `${path}.${key}`,
        message: `"${value}" is not a registered colour space; this build supports ${REGISTERED_COLOR_SPACES.join(', ')}`,
      });
    }
  }
  if (raw['workingSpace'] !== undefined && raw['workingSpace'] !== 'linear') {
    issues.push({
      path: `${path}.workingSpace`,
      message: 'compositing must happen in linear light; a non-linear working space is not supported in v1',
    });
  }
  if (raw['viewTransform'] !== 'none') {
    issues.push({
      path: `${path}.viewTransform`,
      message: 'only "none" is supported in v1; a display transform is declared in the schema but not implemented',
    });
  }
  if (raw['toneMapping'] !== 'none') {
    issues.push({
      path: `${path}.toneMapping`,
      message: 'tone mapping is not implemented in v1; only "none" is accepted',
    });
  }
  if (raw['bitDepth'] !== 8) {
    issues.push({ path: `${path}.bitDepth`, message: 'only 8-bit output is supported in v1' });
  }
}

/* ------------------------------------------------------------------ *
 * Shapes
 * ------------------------------------------------------------------ */

export function validateShapeGeometry(raw: unknown, path: string, issues: DomainIssue[]): void {
  if (!isRecord(raw)) {
    issues.push({ path, message: 'shape geometry object required' });
    return;
  }
  const kind = raw['kind'];
  if (typeof kind !== 'string' || !(SHAPE_KINDS as readonly string[]).includes(kind)) {
    issues.push({ path: `${path}.kind`, message: `kind must be one of ${SHAPE_KINDS.join(', ')}` });
    return;
  }

  const requireFinite = (key: string, opts: { min?: number; positive?: boolean } = {}): number | null => {
    const v = raw[key];
    if (!isFiniteNumber(v)) {
      issues.push({ path: `${path}.${key}`, message: 'finite number required' });
      return null;
    }
    if (opts.positive && v <= 0) {
      issues.push({ path: `${path}.${key}`, message: 'must be greater than 0' });
      return null;
    }
    if (opts.min !== undefined && v < opts.min) {
      issues.push({ path: `${path}.${key}`, message: `must be at least ${String(opts.min)}` });
      return null;
    }
    return v;
  };

  switch (kind) {
    case 'rect': {
      requireFinite('x');
      requireFinite('y');
      const w = requireFinite('width');
      const h = requireFinite('height');
      if (w === 0 || h === 0) issues.push({ path: `${path}`, message: 'a rect with zero width or height covers nothing' });
      requireFinite('cornerRadius', { min: 0 });
      break;
    }
    case 'ellipse': {
      requireFinite('x');
      requireFinite('y');
      const w = requireFinite('width');
      const h = requireFinite('height');
      if (w === 0 || h === 0) issues.push({ path: `${path}`, message: 'an ellipse with zero width or height covers nothing' });
      break;
    }
    case 'line': {
      requireFinite('x1');
      requireFinite('y1');
      requireFinite('x2');
      requireFinite('y2');
      requireFinite('width', { positive: true });
      break;
    }
    case 'polygon': {
      const sides = requireFinite('sides');
      if (sides !== null && (!Number.isInteger(sides) || sides < 3)) {
        issues.push({ path: `${path}.sides`, message: 'a polygon needs at least 3 sides' });
      }
      requireFinite('radius', { positive: true });
      requireFinite('rotationDeg');
      break;
    }
    case 'path': {
      const points = raw['points'];
      if (!Array.isArray(points) || points.length < 2) {
        issues.push({ path: `${path}.points`, message: 'a path needs at least 2 points' });
        break;
      }
      points.forEach((p, i) => {
        if (!isRecord(p) || !isFiniteNumber(p['x']) || !isFiniteNumber(p['y'])) {
          issues.push({ path: `${path}.points[${String(i)}]`, message: 'point needs finite x and y' });
        }
      });
      if (typeof raw['closed'] !== 'boolean') issues.push({ path: `${path}.closed`, message: 'boolean required' });
      break;
    }
  }
}

/**
 * A mask needs an interior.
 *
 * A line or an open path has no inside, so a mask built from one would cover
 * nothing and the author would see an invisible layer with no explanation. This
 * is the "documented unsupported combination" the brief asks for, enforced at
 * validation rather than approximated at render time.
 */
export function validateMask(raw: unknown, path: string, issues: DomainIssue[]): void {
  if (!isRecord(raw)) {
    issues.push({ path, message: 'mask must be an object' });
    return;
  }
  if (typeof raw['id'] !== 'string' || raw['id'].length === 0) issues.push({ path: `${path}.id`, message: 'required id' });
  if (typeof raw['name'] !== 'string') issues.push({ path: `${path}.name`, message: 'required name' });
  const mode = raw['mode'];
  if (typeof mode !== 'string' || !(MASK_MODES as readonly string[]).includes(mode)) {
    issues.push({ path: `${path}.mode`, message: `mode must be one of ${MASK_MODES.join(', ')}` });
  }
  if (typeof raw['inverted'] !== 'boolean') issues.push({ path: `${path}.inverted`, message: 'boolean required' });
  if (!isFiniteNumber(raw['feather']) || raw['feather'] < 0) {
    issues.push({ path: `${path}.feather`, message: 'feather must be a finite number >= 0' });
  }

  const geometry = raw['geometry'];
  validateShapeGeometry(geometry, `${path}.geometry`, issues);
  if (isRecord(geometry)) {
    const kind = geometry['kind'];
    const closed = geometry['closed'];
    if (kind === 'line' || (kind === 'path' && closed !== true)) {
      issues.push({
        path: `${path}.geometry`,
        message:
          'a mask needs a shape with an interior; a line or an open path has none. Use a closed path, rect, ellipse or polygon.',
      });
    }
  }
}

export function validateEffect(raw: unknown, path: string, issues: DomainIssue[]): void {
  if (!isRecord(raw)) {
    issues.push({ path, message: 'effect must be an object' });
    return;
  }
  if (typeof raw['id'] !== 'string' || raw['id'].length === 0) issues.push({ path: `${path}.id`, message: 'required id' });
  const type = raw['type'];
  if (typeof type !== 'string' || !(EFFECT_TYPES as readonly string[]).includes(type)) {
    issues.push({ path: `${path}.type`, message: `type must be one of ${EFFECT_TYPES.join(', ')}` });
    return;
  }
  if (typeof raw['enabled'] !== 'boolean') issues.push({ path: `${path}.enabled`, message: 'boolean required' });
  if (!isFiniteNumber(raw['opacity']) || raw['opacity'] < 0 || raw['opacity'] > 1) {
    issues.push({ path: `${path}.opacity`, message: 'opacity must be within 0..1' });
  }
  const params = raw['params'];
  if (!isRecord(params)) {
    issues.push({ path: `${path}.params`, message: 'params object required' });
    return;
  }
  for (const [key, value] of Object.entries(params)) {
    if (!isFiniteNumber(value)) issues.push({ path: `${path}.params.${key}`, message: 'finite number required' });
  }
  validateEffectColor(raw['color'], `${path}.color`, issues);
  validateEffectColor(raw['secondaryColor'], `${path}.secondaryColor`, issues);

  // Range checks per effect type. A parameter outside its documented range is a
  // validation error, not something the renderer silently clamps: clamping hides
  // the author's mistake and makes the saved file disagree with the screen.
  const requireRange = (key: string, lo: number, hi: number): void => {
    const v = params[key];
    if (v === undefined) {
      issues.push({ path: `${path}.params.${key}`, message: `required for ${type}` });
      return;
    }
    if (!isFiniteNumber(v) || v < lo || v > hi) {
      issues.push({ path: `${path}.params.${key}`, message: `must be within ${String(lo)}..${String(hi)}` });
    }
  };

  switch (type) {
    case 'gaussian-blur':
      requireRange('radius', 0, COMPOSITION_LIMITS.maxBlurRadius);
      break;
    case 'directional-blur':
      requireRange('angleDeg', -3600, 3600);
      requireRange('length', 0, COMPOSITION_LIMITS.maxBlurRadius);
      break;
    case 'brightness-contrast':
      requireRange('brightness', -1, 1);
      requireRange('contrast', -1, 1);
      break;
    case 'hue-saturation':
      requireRange('hueDeg', -3600, 3600);
      requireRange('saturation', -1, 1);
      requireRange('lightness', -1, 1);
      break;
    case 'levels':
      requireRange('inLow', 0, 1);
      requireRange('inHigh', 0, 1);
      requireRange('gamma', 0.01, 10);
      requireRange('outLow', 0, 1);
      requireRange('outHigh', 0, 1);
      if (isFiniteNumber(params['inLow']) && isFiniteNumber(params['inHigh']) && params['inHigh'] <= params['inLow']) {
        issues.push({ path: `${path}.params.inHigh`, message: 'must be greater than inLow' });
      }
      break;
    case 'drop-shadow':
      requireRange('offsetX', -10000, 10000);
      requireRange('offsetY', -10000, 10000);
      requireRange('blur', 0, COMPOSITION_LIMITS.maxBlurRadius);
      requireRange('shadowOpacity', 0, 1);
      break;
    case 'glow':
      requireRange('radius', 0, COMPOSITION_LIMITS.maxBlurRadius);
      requireRange('threshold', 0, 1);
      requireRange('intensity', 0, 4);
      break;
    case 'gradient-ramp':
      requireRange('startX', -10000, 10000);
      requireRange('startY', -10000, 10000);
      requireRange('endX', -10000, 10000);
      requireRange('endY', -10000, 10000);
      requireRange('shape', 0, 1);
      if (isFiniteNumber(params['shape']) && !Number.isInteger(params['shape'])) {
        issues.push({ path: `${path}.params.shape`, message: 'must be 0 (linear) or 1 (radial)' });
      }
      break;
    case 'fill':
    case 'tint':
      // Colour-only effects: the colours are optional (white / black-to-white defaults) and the
      // amount is the effect's own opacity, so there is no parameter to require.
      break;
  }
}

/* ------------------------------------------------------------------ *
 * Layer hierarchy and composition nesting
 * ------------------------------------------------------------------ */

/**
 * Validate a composition's layer graph: parents, cycles, nesting references.
 *
 * Runs after the per-layer checks so it can assume structurally valid layers.
 */
export function validateCompositionGraph(
  composition: Composition,
  project: ProjectDocument,
  path: string,
  issues: DomainIssue[],
): void {
  const byId = new Map<string, Layer>();
  for (const layer of composition.layers) byId.set(layer.id as string, layer);

  if (composition.layers.length > COMPOSITION_LIMITS.maxLayers) {
    issues.push({
      path: `${path}.layers`,
      message: `${String(composition.layers.length)} layers exceeds the ${String(COMPOSITION_LIMITS.maxLayers)} limit`,
    });
  }

  composition.layers.forEach((layer, i) => {
    const lp = `${path}.layers[${String(i)}]`;

    if (layer.blend !== undefined && !(BLEND_MODES as readonly string[]).includes(layer.blend)) {
      issues.push({ path: `${lp}.blend`, message: `blend must be one of ${BLEND_MODES.join(', ')}` });
    }

    // --- track matte (v7) ---
    const matte = (layer as { matte?: unknown }).matte;
    if (matte !== undefined) {
      if (!isRecord(matte)) {
        issues.push({ path: `${lp}.matte`, message: 'matte must be an object { layerId, mode }' });
      } else {
        if (typeof matte['mode'] !== 'string' || !(MATTE_MODES as readonly string[]).includes(matte['mode'])) {
          issues.push({ path: `${lp}.matte.mode`, message: `mode must be one of ${MATTE_MODES.join(', ')}` });
        }
        const matteId = matte['layerId'];
        if (typeof matteId !== 'string' || matteId.length === 0) {
          issues.push({ path: `${lp}.matte.layerId`, message: 'required layerId' });
        } else if (matteId === layer.id) {
          issues.push({ path: `${lp}.matte.layerId`, message: 'a layer cannot be its own matte' });
        } else if (!byId.has(matteId)) {
          issues.push({ path: `${lp}.matte.layerId`, message: `matte layer "${matteId}" does not exist in this composition` });
        }
      }
    }

    // --- parent link ---
    const parentId = layer.parentId;
    if (parentId !== undefined && parentId !== null) {
      const parent = byId.get(parentId as string);
      if (!parent) {
        issues.push({ path: `${lp}.parentId`, message: `parent layer "${String(parentId)}" does not exist in this composition` });
      } else if (parent.kind !== 'group') {
        issues.push({ path: `${lp}.parentId`, message: `parent layer "${String(parentId)}" is a ${parent.kind}; only a group can have children` });
      } else if (parent.id === layer.id) {
        issues.push({ path: `${lp}.parentId`, message: 'a layer cannot be its own parent' });
      } else {
        // Walk up; a repeat means a cycle.
        const seen = new Set<string>([layer.id as string]);
        let cursor: Layer | undefined = parent;
        while (cursor) {
          if (seen.has(cursor.id as string)) {
            issues.push({ path: `${lp}.parentId`, message: 'layer hierarchy contains a cycle' });
            break;
          }
          seen.add(cursor.id as string);
          const next: string | null | undefined = cursor.parentId;
          cursor = next ? byId.get(next) : undefined;
        }
      }
    }

    // --- kind-specific fields ---
    if (layer.kind === 'shape') {
      if (layer.shape === undefined) {
        issues.push({ path: `${lp}.shape`, message: 'a shape layer requires geometry' });
      } else {
        validateShapeGeometry(layer.shape, `${lp}.shape`, issues);
      }
      if (layer.fill === undefined && (layer.stroke === undefined || layer.stroke.width === 0)) {
        issues.push({
          path: lp,
          message: 'a shape layer with neither a fill nor a stroke would render nothing; give it one of them',
        });
      }
    } else if (layer.shape !== undefined) {
      issues.push({ path: `${lp}.shape`, message: `geometry is meaningless on a ${layer.kind} layer` });
    }

    if (layer.kind === 'composition-ref') {
      if (layer.compositionId === undefined) {
        issues.push({ path: `${lp}.compositionId`, message: 'a composition reference requires compositionId' });
      } else if (!project.compositions.some((c) => c.id === layer.compositionId)) {
        issues.push({
          path: `${lp}.compositionId`,
          message: `composition "${String(layer.compositionId)}" does not exist in this project`,
        });
      }
      for (const key of ['refWidth', 'refHeight'] as const) {
        const v = layer[key];
        if (v === undefined || !isFiniteNumber(v) || v <= 0) {
          issues.push({ path: `${lp}.${key}`, message: 'a composition reference needs a positive display size' });
        }
      }
    }

    // --- masks and effects ---
    if (layer.masks) {
      if (layer.masks.length > COMPOSITION_LIMITS.maxMasks) {
        issues.push({ path: `${lp}.masks`, message: `at most ${String(COMPOSITION_LIMITS.maxMasks)} masks per layer` });
      }
      const seenIds = new Set<string>();
      layer.masks.forEach((mask: Mask, mi) => {
        validateMask(mask, `${lp}.masks[${String(mi)}]`, issues);
        if (seenIds.has(mask.id)) issues.push({ path: `${lp}.masks[${String(mi)}].id`, message: 'duplicate mask id' });
        seenIds.add(mask.id);
      });
    }
    if (layer.effects) {
      if (layer.effects.length > COMPOSITION_LIMITS.maxEffects) {
        issues.push({ path: `${lp}.effects`, message: `at most ${String(COMPOSITION_LIMITS.maxEffects)} effects per stack` });
      }
      const seenIds = new Set<string>();
      layer.effects.forEach((effect: Effect, ei) => {
        validateEffect(effect, `${lp}.effects[${String(ei)}]`, issues);
        if (seenIds.has(effect.id)) issues.push({ path: `${lp}.effects[${String(ei)}].id`, message: 'duplicate effect id' });
        seenIds.add(effect.id);
      });
    }
  });
}

/**
 * Detect composition reference cycles across the whole project.
 *
 * Returns every distinct cycle path found, e.g. `["A → B → A"]`. Validation and
 * evaluation both call this: validation to reject a document at load time,
 * evaluation to refuse to run rather than recurse. Two call sites, one
 * implementation — a second copy would eventually disagree about what a cycle is.
 */
export function findCompositionCycles(project: ProjectDocument): readonly string[] {
  const refs = new Map<string, readonly string[]>();
  for (const comp of project.compositions) {
    const targets: string[] = [];
    for (const layer of comp.layers) {
      if (layer.kind === 'composition-ref' && layer.compositionId) targets.push(layer.compositionId as string);
    }
    refs.set(comp.id as string, targets);
  }

  const cycles: string[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];

  const visit = (id: string): void => {
    const current = state.get(id);
    if (current === 'done') return;
    if (current === 'visiting') {
      const start = stack.indexOf(id);
      const path = [...stack.slice(start), id].join(' → ');
      if (!cycles.includes(path)) cycles.push(path);
      return;
    }
    state.set(id, 'visiting');
    stack.push(id);
    for (const next of refs.get(id) ?? []) {
      if (refs.has(next)) visit(next);
    }
    stack.pop();
    state.set(id, 'done');
  };

  for (const comp of project.compositions) visit(comp.id as string);
  return cycles;
}

/** Longest acyclic reference chain, used to check `maxNestingDepth` at load. */
export function compositionDepth(project: ProjectDocument): number {
  const refs = new Map<string, readonly string[]>();
  for (const comp of project.compositions) {
    refs.set(
      comp.id as string,
      comp.layers.filter((l) => l.kind === 'composition-ref' && l.compositionId).map((l) => l.compositionId as string),
    );
  }
  const memo = new Map<string, number>();
  const depth = (id: string, seen: ReadonlySet<string>): number => {
    if (seen.has(id)) return 0; // cycle: already reported separately
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    const next = new Set(seen).add(id);
    let best = 0;
    for (const child of refs.get(id) ?? []) best = Math.max(best, 1 + depth(child, next));
    memo.set(id, best);
    return best;
  };
  let max = 0;
  for (const comp of project.compositions) max = Math.max(max, depth(comp.id as string, new Set()));
  return max;
}

export type { ShapeGeometry };
