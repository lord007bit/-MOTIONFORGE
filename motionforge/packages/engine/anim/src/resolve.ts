/**
 * Property resolution order.
 *
 * The approved order, applied in exactly this sequence, first match wins:
 *
 *   1. **Animated** — a track keyed for this (layer, property) at this frame.
 *   2. **Static**   — the layer's authored transform value.
 *   3. **Identity** — the property's neutral value, used only if the static is
 *                     missing or non-finite.
 *
 * There is exactly one implementation of this order, here. It previously lived
 * inside `@mf/eval`; it moved so that "animated overrides static, and removal
 * restores static" has a single owner that both the renderer path and the
 * Inspector path call. Two copies of a resolution order is how a value comes to
 * disagree between the canvas and the panel that edits it.
 */
import type { Transform2D } from '@mf/doc';
import {
  ANIMATABLE_PROPERTIES,
  isAnimatableProperty,
  sampleTrack,
  staticValueOf,
  type AnimatableProperty,
  type Track,
} from './track.js';
import { sampleKeys, type Keyframe } from './interpolate.js';

/** Neutral values used when nothing else supplies a property. */
export const IDENTITY_TRANSFORM_VALUES: Transform2D = Object.freeze({
  x: 0,
  y: 0,
  scaleX: 1,
  scaleY: 1,
  rotationDeg: 0,
  opacity: 1,
});

export type ResolutionSource = 'animated' | 'static' | 'identity';

export interface ResolvedProperty {
  readonly value: number;
  readonly source: ResolutionSource;
}

/**
 * Resolve one property for one layer at one frame.
 *
 * `tracks` is indexed by `trackKey(layerId, property)` by the caller so this
 * stays O(1) per property rather than scanning every track for every property
 * of every layer — which matters at 100+ keyframes across many layers.
 */
export function resolveProperty(
  layerId: string,
  property: AnimatableProperty,
  transform: Transform2D,
  tracks: ReadonlyMap<string, Track>,
  frame: number,
): ResolvedProperty {
  const track = tracks.get(`${layerId}::${property}`);
  if (track) {
    const v = sampleTrack(track, frame);
    if (v !== null && Number.isFinite(v)) return { value: v, source: 'animated' };
  }
  const stat = staticValueOf(transform as unknown as Record<string, number>, property);
  if (stat !== null && Number.isFinite(stat)) return { value: stat, source: 'static' };
  const field = property.split('.')[1] as keyof Transform2D | undefined;
  const identity = field ? IDENTITY_TRANSFORM_VALUES[field] : 0;
  return { value: identity, source: 'identity' };
}

/** Resolve a full transform for a layer at a frame. */
export function resolveTransform(
  layerId: string,
  transform: Transform2D,
  tracks: ReadonlyMap<string, Track>,
  frame: number,
): Transform2D {
  return {
    x: resolveProperty(layerId, 'transform.x', transform, tracks, frame).value,
    y: resolveProperty(layerId, 'transform.y', transform, tracks, frame).value,
    scaleX: resolveProperty(layerId, 'transform.scaleX', transform, tracks, frame).value,
    scaleY: resolveProperty(layerId, 'transform.scaleY', transform, tracks, frame).value,
    rotationDeg: resolveProperty(layerId, 'transform.rotationDeg', transform, tracks, frame).value,
    opacity: resolveProperty(layerId, 'transform.opacity', transform, tracks, frame).value,
  };
}

/**
 * Narrow document tracks to animatable tracks.
 *
 * The document stores `property` as a string so that a future property can be
 * added without a schema change; `@mf/anim` needs the closed union. This is the
 * single boundary where that narrowing happens, and it is explicit: a track
 * naming a property this build does not animate is **dropped and reported**,
 * never silently coerced into a neighbouring property.
 */
export interface NarrowResult {
  readonly tracks: readonly Track[];
  readonly rejected: readonly { layerId: string; property: string; reason: string }[];
}

export function narrowDocumentTracks(
  raw: readonly { layerId: string; property: string; keys: readonly unknown[] }[],
): NarrowResult {
  const tracks: Track[] = [];
  const rejected: { layerId: string; property: string; reason: string }[] = [];
  const known = new Set<string>(ANIMATABLE_PROPERTIES);
  for (const t of raw) {
    if (!known.has(t.property) && !isAnimatableProperty(t.property)) {
      rejected.push({ layerId: t.layerId, property: t.property, reason: 'not an animatable property in this build' });
      continue;
    }
    tracks.push({
      layerId: t.layerId,
      // Effect-parameter paths are kept verbatim: they are looked up by their full
      // string and never used where an `AnimatableProperty` is required, so the
      // cast does not erase a distinction any caller depends on.
      property: t.property as AnimatableProperty,
      keys: t.keys as readonly import('./interpolate.js').Keyframe[],
    });
  }
  return { tracks, rejected };
}

/**
 * Build a lookup map from a track list.
 *
 * Later duplicates win, which cannot occur in a validated document but keeps the
 * function total if a migration ever produces them.
 */
export function indexTracks(tracks: readonly Track[]): Map<string, Track> {
  const map = new Map<string, Track>();
  for (const t of tracks) map.set(`${t.layerId}::${t.property}`, t);
  return map;
}

/**
 * The value a property should hold once the key at `frame` is deleted.
 *
 * This is the answer to a question a keyframe cannot answer on its own: a key
 * stores a value, so deleting it leaves the property with nothing to fall back
 * to. There are only three possible answers, and each is correct in a different
 * situation:
 *
 *  1. **The key recorded its own fallback.** An edit made at an unkeyed frame of
 *     an already-animated property writes into the key it lands on rather than
 *     into the static (see `withUnkeyedEdit`), and records what the static was
 *     before. That recorded value is returned verbatim — it is the author's own
 *     intent, not an inference.
 *  2. **No other keys.** The property stops being animated, so the static value
 *     underneath is what remains. Returned unchanged.
 *  3. **Other keys, no record.** The key was authored as part of a curve, so the
 *     value that survives its deletion is what the neighbours say the curve was
 *     doing at that frame — evaluated by `sampleKeys`, the same function the
 *     renderer uses, with the key itself excluded.
 *
 * There is no fourth case and no heuristic. In particular, deleting a key never
 * silently shifts the static: a curve that was correct before the deletion stays
 * correct after it.
 */
export function resolveOnKeyRemoval(
  keys: readonly Keyframe[],
  frame: number,
  staticValue: number,
): number {
  const target = keys.find((k) => k.frame === frame);
  if (!target) return staticValue;
  if (target.restore !== undefined && Number.isFinite(target.restore)) return target.restore;
  const others = keys.filter((k) => k.frame !== frame);
  if (others.length === 0) return staticValue;
  const sampled = sampleKeys(others, frame);
  return sampled !== null && Number.isFinite(sampled) ? sampled : staticValue;
}

/**
 * Apply an edit to a property at a frame that holds a key.
 *
 * The value goes into the key — the curve is what the user is looking at — and
 * the static value it is masking is recorded on keys that do not already record
 * one. `restore` is deliberately *first write wins*: it is the value the
 * property had before it was animated, so it must not be overwritten by a later
 * edit made while the track already exists.
 *
 * `restore` is recorded only when the value actually changes. An edit that sets
 * the value the key already holds has lost nothing — the static is still intact
 * and still correct — and recording a fallback for it would create an undo entry
 * for a change the user cannot see.
 *
 * Returns the same array identity when nothing changed, so a no-op edit does not
 * create an undo entry.
 */
export function withKeyedEdit(
  keys: readonly Keyframe[],
  frame: number,
  value: number,
  staticValue: number,
): readonly Keyframe[] {
  const target = keys.find((k) => k.frame === frame);
  if (!target || target.value === value) return keys;
  return keys.map((k) =>
    k.frame === frame
      ? { ...k, value, ...(k.restore === undefined ? { restore: staticValue } : {}) }
      : k,
  );
}
