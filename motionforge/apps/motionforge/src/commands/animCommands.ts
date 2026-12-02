/**
 * Animation commands.
 *
 * Every persistent change to animation data goes through one of these, exactly
 * as document changes do. The timeline and graph editor never mutate a track
 * directly — they call an intent that resolves to one of these functions — which
 * is what makes undo, save/load and the "one undo entry per interaction" rule
 * hold by construction rather than by discipline.
 *
 * All functions are pure `ProjectDocument → ProjectDocument` and return the
 * **same reference** when nothing changed, so the command bus can drop no-op
 * entries instead of filling undo history.
 */
import type { Composition, DocumentKeyframe, DocumentTrack, Layer, ProjectDocument } from '@mf/doc';
import type { LayerId } from '@mf/core';
import { resolveOnKeyRemoval, withKeyedEdit } from '@mf/anim';
import { layerPropertySpecIn } from './layerProperties.js';

/** Locate the composition owning `layerId`, and the track for a property. */
function findTrack(
  doc: ProjectDocument,
  layerId: string,
  property: string,
): { comp: Composition; track: DocumentTrack; index: number } | null {
  for (const comp of doc.compositions) {
    const index = comp.tracks.findIndex((t) => t.layerId === layerId && t.property === property);
    if (index >= 0) return { comp, track: comp.tracks[index]!, index };
  }
  // A layer may exist without a track yet; find the owning composition.
  for (const comp of doc.compositions) {
    if (comp.layers.some((l) => l.id === layerId)) {
      return {
        comp,
        track: { layerId: layerId as LayerId, property, keys: [] },
        index: -1,
      };
    }
  }
  return null;
}

function replaceTracks(doc: ProjectDocument, compId: string, tracks: readonly DocumentTrack[]): ProjectDocument {
  return {
    ...doc,
    compositions: doc.compositions.map((c) => (c.id === compId ? { ...c, tracks } : c)),
  };
}

const sortKeys = (keys: readonly DocumentKeyframe[]): DocumentKeyframe[] =>
  [...keys].sort((a, b) => a.frame - b.frame);

/** The layer a track belongs to, wherever it lives in the document. */
function layerFor(doc: ProjectDocument, layerId: string): Layer | undefined {
  for (const comp of doc.compositions) {
    const found = comp.layers.find((l) => l.id === layerId);
    if (found) return found;
  }
  return undefined;
}

/**
 * Authored (static) value of the property a track path names, read through the property registry.
 *
 * BUG-26: this used to assume every path was `transform.<field>`. For `effect.<id>.radius` it read
 * `transform["<id>"]` (absent, so 0), and `writeStatic` below wrote `transform["<id>"] = …`: removing
 * the last key of an effect parameter added a junk field to the layer's transform and never touched
 * the parameter, and a keyed edit recorded 0 as the value to restore. Paths the registry does not
 * list (3D object paths, keyed in the 3D panel until R6) have no static here: 0 is used as before,
 * and nothing is written.
 */
function staticValueFor(doc: ProjectDocument, layerId: string, property: string): number {
  const layer = layerFor(doc, layerId);
  const value = layer ? layerPropertySpecIn(doc, layer, property)?.read(layer) : null;
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** Write a property's authored value back onto its layer, leaving every other field alone. */
function writeStatic(
  doc: ProjectDocument,
  layerId: string,
  property: string,
  value: number,
): ProjectDocument {
  const layer = layerFor(doc, layerId);
  const spec = layer ? layerPropertySpecIn(doc, layer, property) : null;
  if (!layer || !spec || spec.type !== 'scalar') return doc;
  const next = spec.write(layer, value);
  if (next === layer) return doc;
  return {
    ...doc,
    compositions: doc.compositions.map((c) =>
      c.layers.some((l) => l.id === layerId)
        ? { ...c, layers: c.layers.map((l) => (l.id === layerId ? next : l)) }
        : c,
    ),
  };
}

export interface AnimCommands {
  /** Insert or replace a key. Returns the same document when nothing changes. */
  readonly setKey: (
    doc: ProjectDocument,
    layerId: string,
    property: string,
    key: DocumentKeyframe,
  ) => ProjectDocument;

  /**
   * Edit the value at a frame that already holds a key.
   *
   * Distinct from `setKey` because the *static* value matters here: editing an
   * animated property at a keyed frame must leave the property's unkeyed
   * appearance alone, so the static is recorded on the key as its `restore`
   * value and never touched. Writing the edit into the static instead — which is
   * what `patchLayer` would do — moves the whole curve wherever it is not keyed.
   */
  readonly editKeyValue: (
    doc: ProjectDocument,
    layerId: string,
    property: string,
    frame: number,
    value: number,
  ) => ProjectDocument;

  /**
   * Remove a key, restoring the value the property should then hold.
   *
   * See `resolveOnKeyRemoval`: a recorded fallback wins, otherwise the remaining
   * keys decide, otherwise the static. Removing a key never silently shifts the
   * curve elsewhere.
   */
  readonly removeKey: (doc: ProjectDocument, layerId: string, property: string, frame: number) => ProjectDocument;

  /**
   * Move a set of keys in one track by whole frames. One call = one undo entry,
   * regardless of how many keys move, which is what makes a multi-key drag a
   * single interaction.
   */
  readonly moveKeys: (
    doc: ProjectDocument,
    layerId: string,
    property: string,
    frames: readonly number[],
    delta: number,
  ) => ProjectDocument;

  /** Remove every key in a track. Track removal restores the static value. */
  readonly clearTrack: (doc: ProjectDocument, layerId: string, property: string) => ProjectDocument;

  /** Apply a whole-track edit, used by the graph editor after a drag. */
  readonly replaceTrackKeys: (
    doc: ProjectDocument,
    layerId: string,
    property: string,
    keys: readonly DocumentKeyframe[],
  ) => ProjectDocument;

  /** Move a Bézier handle. Absolute (frame, value) handles, per the approved model. */
  readonly setHandle: (
    doc: ProjectDocument,
    layerId: string,
    property: string,
    frame: number,
    which: 'in' | 'out',
    handle: { frame: number; value: number },
  ) => ProjectDocument;
}

/**
 * Frames a key move would land on that are held by keys which are not moving.
 *
 * `moveKeys` refuses such a move (overwriting would lose a key undo cannot rebuild). Before R2.7 the
 * refusal was silent: the drag snapped back and nothing said why. Surfaces call this first and show
 * a notice when it is non-empty (BUG-10).
 */
/**
 * The properties of **one layer** that have keyframes — the ones a viewport drag must key rather
 * than set statically (BUG-16). Reading every layer's tracks, as before R2, made a drag on a static
 * layer write keyframes whenever any other layer happened to be animated.
 */
export function animatedPropertiesOf(tracks: readonly DocumentTrack[], layerId: LayerId | string): Set<string> {
  return new Set(tracks.filter((t) => t.layerId === layerId).map((t) => t.property));
}

export function keyMoveCollisions(
  composition: { readonly tracks: readonly DocumentTrack[] },
  layerId: string,
  property: string,
  frames: readonly number[],
  delta: number,
): readonly number[] {
  if (delta === 0) return [];
  const track = composition.tracks.find((t) => t.layerId === layerId && t.property === property);
  if (!track) return [];
  const moving = new Set(frames);
  const occupied = new Set(track.keys.filter((k) => !moving.has(k.frame)).map((k) => k.frame));
  return frames.map((f) => f + delta).filter((f) => occupied.has(f));
}

/** The notice shown when a key move is refused. */
export function keyCollisionMessage(collisions: readonly number[]): string {
  const list = collisions.slice(0, 3).map(String).join(', ');
  return collisions.length === 1
    ? `Key not moved: frame ${list} already has a key on this property.`
    : `Keys not moved: frames ${list}${collisions.length > 3 ? '…' : ''} already have keys on this property.`;
}

export const animCommands: AnimCommands = {
  setKey(doc, layerId, property, key) {
    const found = findTrack(doc, layerId, property);
    if (!found) return doc;
    const existing = found.track.keys.find((k) => k.frame === key.frame);
    // Identity-preserving: re-setting a key to the same value is not an edit.
    if (
      existing &&
      existing.value === key.value &&
      existing.interpolation === key.interpolation &&
      JSON.stringify(existing.inHandle) === JSON.stringify(key.inHandle) &&
      JSON.stringify(existing.outHandle) === JSON.stringify(key.outHandle)
    ) {
      return doc;
    }
    const keys = sortKeys([...found.track.keys.filter((k) => k.frame !== key.frame), key]);
    const nextTrack: DocumentTrack = { ...found.track, keys };
    const tracks = found.index >= 0
      ? found.comp.tracks.map((t, i) => (i === found.index ? nextTrack : t))
      : [...found.comp.tracks, nextTrack];
    return replaceTracks(doc, found.comp.id, tracks);
  },

  editKeyValue(doc, layerId, property, frame, value) {
    const found = findTrack(doc, layerId, property);
    if (!found || found.index < 0) return doc;
    if (!Number.isFinite(value)) return doc;
    const keys = withKeyedEdit(
      found.track.keys,
      frame,
      value,
      staticValueFor(doc, layerId, property),
    );
    if (keys === found.track.keys) return doc;
    const nextTrack: DocumentTrack = { ...found.track, keys };
    return replaceTracks(
      doc,
      found.comp.id,
      found.comp.tracks.map((t, i) => (i === found.index ? nextTrack : t)),
    );
  },

  removeKey(doc, layerId, property, frame) {
    const found = findTrack(doc, layerId, property);
    if (!found || found.index < 0) return doc;
    if (!found.track.keys.some((k) => k.frame === frame)) return doc;

    // What the property should hold once this key is gone. Computed before the
    // key is dropped, because the answer may depend on it.
    const restore = resolveOnKeyRemoval(
      found.track.keys,
      frame,
      staticValueFor(doc, layerId, property),
    );

    const keys = found.track.keys.filter((k) => k.frame !== frame);
    const nextTrack: DocumentTrack = { ...found.track, keys };
    const tracks = keys.length === 0
      // An empty track is removed entirely: a track with no keys has no meaning
      // and would only confuse the layer stack.
      ? found.comp.tracks.filter((_, i) => i !== found.index)
      : found.comp.tracks.map((t, i) => (i === found.index ? nextTrack : t));
    const withoutKey = replaceTracks(doc, found.comp.id, tracks);

    // With every key gone the property is unanimated: the static underneath is
    // what the user sees again, and it is written to exactly `restore`.
    if (keys.length === 0) return writeStatic(withoutKey, layerId, property, restore);

    // Otherwise the curve must keep reading `restore` at this exact frame — the
    // remaining keys cannot express that on their own, so the nearest surviving
    // key carries it. This is what makes "delete a point from a curve" leave the
    // curve everywhere else untouched instead of dragging it through the gap.
    const anchor = keys.reduce((best, k) =>
      Math.abs(k.frame - frame) < Math.abs(best.frame - frame) ? k : best, keys[0]!);
    const anchored = keys.map((k) => (k === anchor ? { ...k, restore } : k));
    // `restore` on a surviving key only has meaning while that key exists; it is
    // read back by `resolveOnKeyRemoval` if this key is later deleted.
    return replaceTracks(
      withoutKey,
      found.comp.id,
      found.comp.tracks.map((t, i) =>
        i === found.comp.tracks.findIndex((x) => x.layerId === layerId && x.property === property)
          ? { ...t, keys: anchored }
          : t,
      ),
    );
  },

  moveKeys(doc, layerId, property, frames, delta) {
    const found = findTrack(doc, layerId, property);
    if (!found || found.index < 0 || delta === 0 || frames.length === 0) return doc;
    const moving = new Set(frames);
    if (!found.track.keys.some((k) => moving.has(k.frame))) return doc;

    // Keys that are not moving occupy their frames. A move onto one of those
    // frames is refused rather than silently overwriting: overwriting loses data
    // that undo cannot reconstruct once the command is the only record.
    const occupied = new Set(found.track.keys.filter((k) => !moving.has(k.frame)).map((k) => k.frame));
    for (const f of frames) {
      if (occupied.has(f + delta)) return doc;
    }

    const keys = sortKeys(
      found.track.keys.map((k) => (moving.has(k.frame) ? {
        ...k, frame: k.frame + delta,
        ...(k.inHandle ? { inHandle: { ...k.inHandle, frame: k.inHandle.frame + delta } } : {}),
        ...(k.outHandle ? { outHandle: { ...k.outHandle, frame: k.outHandle.frame + delta } } : {}),
      } : k)),
    );
    const nextTrack: DocumentTrack = { ...found.track, keys };
    return replaceTracks(
      doc,
      found.comp.id,
      found.comp.tracks.map((t, i) => (i === found.index ? nextTrack : t)),
    );
  },

  clearTrack(doc, layerId, property) {
    const found = findTrack(doc, layerId, property);
    if (!found || found.index < 0) return doc;
    return replaceTracks(doc, found.comp.id, found.comp.tracks.filter((_, i) => i !== found.index));
  },

  replaceTrackKeys(doc, layerId, property, keys) {
    const found = findTrack(doc, layerId, property);
    if (!found) return doc;
    const sorted = sortKeys(keys);
    if (found.index >= 0 && JSON.stringify(found.track.keys) === JSON.stringify(sorted)) return doc;
    const nextTrack: DocumentTrack = { ...found.track, keys: sorted };
    const tracks = sorted.length === 0
      ? found.comp.tracks.filter((_, i) => i !== found.index)
      : found.index >= 0
        ? found.comp.tracks.map((t, i) => (i === found.index ? nextTrack : t))
        : [...found.comp.tracks, nextTrack];
    return replaceTracks(doc, found.comp.id, tracks);
  },

  setHandle(doc, layerId, property, frame, which, handle) {
    const found = findTrack(doc, layerId, property);
    if (!found || found.index < 0) return doc;
    const target = found.track.keys.find((k) => k.frame === frame);
    if (!target) return doc;
    // Clamp the handle's time into its segment (R2.7, BUG-10): an in-handle lives between the
    // previous key and this one, an out-handle between this key and the next. Outside that range
    // the curve folds back in time and stops being a function of the frame.
    const index = found.track.keys.indexOf(target);
    const prev = found.track.keys[index - 1];
    const next = found.track.keys[index + 1];
    const lo = which === 'in' ? (prev?.frame ?? Number.NEGATIVE_INFINITY) : frame;
    const hi = which === 'in' ? frame : (next?.frame ?? Number.POSITIVE_INFINITY);
    if (!Number.isFinite(handle.frame) || !Number.isFinite(handle.value)) return doc;
    const clamped = { frame: Math.min(hi, Math.max(lo, handle.frame)), value: handle.value };
    const current = which === 'in' ? target.inHandle : target.outHandle;
    if (current && current.frame === clamped.frame && current.value === clamped.value) return doc;
    const keys = found.track.keys.map((k) =>
      k.frame === frame
        ? which === 'in'
          ? { ...k, inHandle: clamped }
          : { ...k, outHandle: clamped }
        : k,
    );
    const nextTrack: DocumentTrack = { ...found.track, keys };
    return replaceTracks(
      doc,
      found.comp.id,
      found.comp.tracks.map((t, i) => (i === found.index ? nextTrack : t)),
    );
  },
};
