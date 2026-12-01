/**
 * Animation tracks.
 *
 * ## Stable identity
 *
 * A track is keyed by `(layerId, property)` where `property` is a **stable
 * property path**, not an index. Renaming a layer or reordering the layer stack
 * must not re-point an animation at the wrong property — the classic bug when
 * tracks are addressed positionally.
 *
 * ## Statics are preserved
 *
 * A track *overrides* a property at frames it covers; it never destroys the
 * layer's authored static value. Removing a track therefore restores exactly the
 * value the user set, with no "what was it before?" bookkeeping. This is what
 * makes "animate a property, then un-animate it" non-destructive.
 */
import type { Keyframe } from './interpolate.js';
import { sampleKeys } from './interpolate.js';

/** Animatable numeric properties of a layer transform. */
export const ANIMATABLE_PROPERTIES = [
  'transform.x',
  'transform.y',
  'transform.scaleX',
  'transform.scaleY',
  'transform.rotationDeg',
  'transform.opacity',
] as const;

export type AnimatableProperty = (typeof ANIMATABLE_PROPERTIES)[number];

/**
 * Animatable properties present in a document, including effect parameters.
 *
 * Effect parameters use the path `effect.<effectId>.<param>`, which cannot be a
 * member of the closed `AnimatableProperty` union because the effect id is
 * document data. They are a **recognised open-ended family** rather than a new
 * member of that union: `@mf/anim` still only interpolates numbers on a known
 * path, but the set of known paths is now "the six transforms, plus anything that
 * names an effect parameter".
 *
 * The distinction matters for the Inspector: a transform property gets a property
 * row with a stopwatch; an effect parameter gets its own row inside the effect's
 * disclosure. Both animate through this one resolver, so there is no second
 * interpolation implementation.
 */
/**
 * 3D paths, the other open-ended family (Stage 10).
 *
 * `object.<id>.position.x`, `light.<id>.light.intensity`, `camera.<id>.camera.fov` — the same
 * shape as effect paths and recognised for the same reason: the target id is document data, so
 * the family cannot be a closed union. It is still a **path this resolver knows**, and it still
 * interpolates through this single `sampleTrack`, so "3D animation is `@mf/anim`" holds.
 *
 * This has to be recognised here, at the one narrowing boundary, or `narrowDocumentTracks` drops
 * every 3D track with a "not animatable in this build" reason and the scene silently evaluates
 * with no animation at all. That is exactly what happened before this line existed: the
 * evaluator's 3D resolver was correct and never received a single track.
 */
export const isScene3DPath = (property: string): boolean =>
  /^(?:object|light|camera)\.[A-Za-z0-9_-]+\.(?:(?:position|rotation|scale)\.[xyz]|material\.opacity|light\.intensity|camera\.(?:fov|orthoHeight))$/.test(
    property,
  );

/**
 * Scalar content paths from the property registry (R4.1): stroke width, font size, and a mask's
 * feather, corner radius, radius and rotation. Recognised here for the same reason as the 3D
 * family: a track this boundary does not recognise is dropped before it reaches the evaluator.
 * Colour and vec2 properties are typed tracks (R4.3), not scalar tracks, and are not listed.
 */
export const isContentScalarPath = (property: string): boolean =>
  property === 'shape.stroke.width' ||
  property === 'text.fontSize' ||
  /^mask\.[A-Za-z0-9_-]+\.(?:feather|cornerRadius|radius|rotationDeg)$/.test(property);

/**
 * Graph parameters on a graph layer (R5.1, GAP-05): `graph.<nodeId>.<param>`. The fourth open-ended
 * family, recognised here for the reason the 3D family is — a path this boundary does not know is
 * dropped before the evaluator sees it. Number parameters are scalar tracks; colour parameters are
 * typed colour tracks at the same path.
 */
export const isGraphParamPath = (property: string): boolean => /^graph\.[A-Za-z0-9_-]+\.[A-Za-z0-9_]+$/.test(property);

export const isAnimatableProperty = (property: string): boolean =>
  (ANIMATABLE_PROPERTIES as readonly string[]).includes(property) ||
  /^effect\.[A-Za-z0-9_-]+\.[A-Za-z0-9_]+$/.test(property) ||
  isScene3DPath(property) ||
  isContentScalarPath(property) ||
  isGraphParamPath(property);

export interface Track {
  /** Layer this track drives. Stable document identity, not an index. */
  readonly layerId: string;
  readonly property: AnimatableProperty;
  /** Sorted, unique by frame. */
  readonly keys: readonly Keyframe[];
}

/** Composite key so tracks can be looked up without scanning. */
export const trackKey = (layerId: string, property: AnimatableProperty): string =>
  `${layerId}::${property}`;

/**
 * The path an effect-parameter track uses in the document.
 *
 * `effect.<effectId>.<param>`. Defined here, next to `trackKey`, so the three
 * places that build or parse an effect path — the evaluator, the Inspector and the
 * track-narrowing boundary — cannot disagree about its shape. They did once: the
 * evaluator looked up the bare path instead of the indexed `layerId::property`
 * key, and an animated effect parameter silently evaluated to its static value.
 */
export const effectTrackPath = (effectId: string, param: string): string => `effect.${effectId}.${param}`;

/** Index key for an effect-parameter track. */
export const effectTrackKey = (layerId: string, effectId: string, param: string): string =>
  `${layerId}::${effectTrackPath(effectId, param)}`;

/** Is this document property path an effect parameter? */
export const isEffectTrackPath = (property: string): boolean => /^effect\.[A-Za-z0-9_-]+\.[A-Za-z0-9_]+$/.test(property);

export const splitTrackKey = (key: string): { layerId: string; property: string } => {
  const idx = key.indexOf('::');
  return { layerId: key.slice(0, idx), property: key.slice(idx + 2) };
};

/**
 * Value of a property at a frame, or `null` when the track does not key it.
 *
 * Returning `null` rather than falling back to the static value is deliberate:
 * the caller must decide whether "not animated" means "use the static value".
 * A silent fallback inside this function would make it impossible to tell an
 * animated property that happens to equal its static value from an unanimated
 * one — and the Inspector needs that distinction to show a keying affordance.
 */
export function sampleTrack(track: Track, frame: number): number | null {
  return sampleKeys(track.keys, frame);
}

/** Read the static value a track would override, from a layer's transform. */
export function staticValueOf(transform: Record<string, number>, property: AnimatableProperty): number | null {
  const field = property.split('.')[1];
  if (!field) return null;
  const v = transform[field];
  return typeof v === 'number' ? v : null;
}

/**
 * Insert or replace a key at `frame`.
 *
 * Replacing in place rather than appending keeps the track sorted and avoids
 * duplicate-frame keys, which have no defined interpolation.
 */
export function setKey(
  keys: readonly Keyframe[],
  key: Keyframe,
): readonly Keyframe[] {
  const without = keys.filter((k) => k.frame !== key.frame);
  const next = [...without, key].sort((a, b) => a.frame - b.frame);
  return next;
}

/** Remove the key at `frame`. Returns the same array identity when absent. */
export function removeKey(keys: readonly Keyframe[], frame: number): readonly Keyframe[] {
  const next = keys.filter((k) => k.frame !== frame);
  return next.length === keys.length ? keys : next;
}

/**
 * Move a set of keys by a frame delta, preserving relative spacing.
 *
 * Used by a multi-key drag. Collisions with keys that are not moving are
 * resolved by the caller (a document command decides the policy); this function
 * reports them rather than silently overwriting.
 */
export interface MoveResult {
  readonly keys: readonly Keyframe[];
  /** Frames the move was clamped away from, if any. */
  readonly collisions: readonly number[];
}

export function moveKeys(
  keys: readonly Keyframe[],
  frames: readonly number[],
  delta: number,
): MoveResult {
  if (delta === 0) return { keys, collisions: [] };
  const moving = new Set(frames);
  const staying = new Set(keys.filter((k) => !moving.has(k.frame)).map((k) => k.frame));
  const collisions: number[] = [];
  const moved = keys.map((k) => {
    if (!moving.has(k.frame)) return k;
    const to = k.frame + delta;
    if (staying.has(to)) collisions.push(to);
    return { ...k, frame: to };
  });
  return { keys: moved.sort((a, b) => a.frame - b.frame), collisions };
}
