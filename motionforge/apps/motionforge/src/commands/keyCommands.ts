/**
 * Keys across tracks (R4.6): move, nudge, delete, copy and paste any selection of keys, on scalar
 * and typed tracks alike, as **one** edit.
 *
 * BUG-10 (multi-track): before R4 a drag moved only the keys of the track the pointer was on, so a
 * selection spanning X and Y lost its relative timing, and a delete over several tracks was one
 * undo entry per key in effect (one reducer pass per key). Here every operation takes the whole
 * selection and returns one document, so it is one undo entry and the keys keep their spacing.
 *
 * Moves are all-or-nothing. If any moved key would land on a key that stays, or before frame 0,
 * nothing moves and the caller shows the reason. A partial move would break the relative timing
 * the user is preserving.
 */
import type { Composition, DocumentKeyframe, DocumentTypedKeyframe, ProjectDocument } from '@mf/doc';
import { easingPreset, presetHandles, propertiesOf, propertySpec } from '@mf/anim';
import { animCommands, keyCollisionMessage } from './animCommands.js';
import { typedTrackCommands } from './typedTrackCommands.js';
import { layerPropertySpecIn } from './layerProperties.js';
import { compositionById, type LabelledEdit } from './layerCommands.js';

export interface KeyRef {
  readonly layerId: string;
  readonly property: string;
  readonly frame: number;
}

/** `layerId::property::frame`, the id the timeline selection stores. Ids never contain `::`. */
export const keyIdOf = (k: KeyRef): string => `${k.layerId}::${k.property}::${String(k.frame)}`;

export function parseKeyId(id: string): KeyRef | null {
  const parts = id.split('::');
  if (parts.length !== 3) return null;
  const frame = Number(parts[2]);
  return parts[0] && parts[1] && Number.isInteger(frame) ? { layerId: parts[0], property: parts[1], frame } : null;
}

/** One track as the timeline lists it, whichever list it lives in. */
export interface TimelineTrack {
  readonly layerId: string;
  readonly property: string;
  readonly typed: boolean;
  readonly keys: readonly { readonly frame: number; readonly interpolation: string; readonly valueText: string }[];
}

const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(2));

/** Every track of a layer (scalar first, then typed), in registry order where possible. */
export function timelineTracks(comp: Composition, layerId: string): readonly TimelineTrack[] {
  const scalar: TimelineTrack[] = comp.tracks
    .filter((t) => t.layerId === layerId && t.keys.length > 0)
    .map((t) => ({ layerId, property: t.property, typed: false, keys: t.keys.map((k) => ({ frame: k.frame, interpolation: k.interpolation, valueText: fmt(k.value) })) }));
  const typed: TimelineTrack[] = (comp.typedTracks ?? [])
    .filter((t) => t.layerId === layerId && t.keys.length > 0)
    .map((t) => ({ layerId, property: t.property, typed: true, keys: t.keys.map((k) => ({ frame: k.frame, interpolation: k.interpolation, valueText: k.value.map(fmt).join(', ') })) }));
  const layer = comp.layers.find((l) => l.id === layerId);
  const order = (p: string) => {
    if (!layer) return 0;
    const i = propertySpecIndex(layer, p);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  return [...scalar, ...typed].sort((a, b) => order(a.property) - order(b.property));
}

function propertySpecIndex(layer: Composition['layers'][number], path: string): number {
  // `propertiesOf` order is the order every surface lists properties in.
  const spec = propertySpec(layer, path);
  if (!spec) return -1;
  return registryOrder(layer).indexOf(path);
}
const registryOrder = (layer: Composition['layers'][number]) => propertiesOf(layer).map((s) => s.path);

const trackKey = (k: KeyRef) => `${k.layerId}::${k.property}`;

function framesOf(comp: Composition, layerId: string, property: string): readonly number[] | null {
  const s = comp.tracks.find((t) => t.layerId === layerId && t.property === property);
  if (s) return s.keys.map((k) => k.frame);
  const t = comp.typedTracks?.find((tt) => tt.layerId === layerId && tt.property === property);
  return t ? t.keys.map((k) => k.frame) : null;
}

const isTyped = (comp: Composition, layerId: string, property: string) =>
  (comp.typedTracks ?? []).some((t) => t.layerId === layerId && t.property === property);

/** Group refs by track, dropping refs to keys that do not exist. */
function byTrack(comp: Composition, refs: readonly KeyRef[]): Map<string, { layerId: string; property: string; frames: number[] }> {
  const out = new Map<string, { layerId: string; property: string; frames: number[] }>();
  for (const r of refs) {
    const frames = framesOf(comp, r.layerId, r.property);
    if (!frames?.includes(r.frame)) continue;
    const k = trackKey(r);
    const entry = out.get(k) ?? { layerId: r.layerId, property: r.property, frames: [] };
    if (!entry.frames.includes(r.frame)) entry.frames.push(r.frame);
    out.set(k, entry);
  }
  return out;
}

export type KeyEdit = (LabelledEdit & { readonly keys: readonly KeyRef[] }) | { readonly refused: string } | null;

const plural = (n: number) => `${String(n)} key${n === 1 ? '' : 's'}`;

export const keyCommands = {
  /**
   * Move every referenced key by `delta` frames, across tracks and layers, as one edit. Returns the
   * moved keys' new refs (to keep them selected), a refusal with the reason, or `null` for a no-op.
   */
  moveKeys(doc: ProjectDocument, compositionId: string, refs: readonly KeyRef[], delta: number): KeyEdit {
    const comp = compositionById(doc, compositionId);
    if (!comp || delta === 0 || !Number.isInteger(delta)) return null;
    const groups = byTrack(comp, refs);
    if (groups.size === 0) return null;
    const collisions: number[] = [];
    let collidingTracks = 0;
    for (const g of groups.values()) {
      const before = collisions.length;
      if (comp.layers.find((l) => l.id === g.layerId)?.locked) return { refused: 'Keys not moved: a layer in the selection is locked.' };
      const moving = new Set(g.frames);
      const staying = new Set(framesOf(comp, g.layerId, g.property)!.filter((f) => !moving.has(f)));
      for (const f of g.frames) {
        if (f + delta < 0) return { refused: 'Keys not moved: a key would move before frame 0.' };
        if (staying.has(f + delta)) collisions.push(f + delta);
      }
      if (collisions.length > before) collidingTracks += 1;
    }
    if (collisions.length > 0) {
      const frames = [...new Set(collisions)].sort((a, b) => a - b);
      return {
        refused: collidingTracks === 1
          ? keyCollisionMessage(frames)
          : `Keys not moved: ${String(collisions.length)} keys would land on keys of their own properties (frame${frames.length === 1 ? '' : 's'} ${frames.slice(0, 3).join(', ')}${frames.length > 3 ? '…' : ''}).`,
      };
    }
    let next = doc;
    const moved: KeyRef[] = [];
    for (const g of groups.values()) {
      next = isTyped(comp, g.layerId, g.property)
        ? typedTrackCommands.moveKeys(next, g.layerId, g.property, g.frames, delta)
        : animCommands.moveKeys(next, g.layerId, g.property, g.frames, delta);
      for (const f of g.frames) moved.push({ layerId: g.layerId, property: g.property, frame: f + delta });
    }
    if (next === doc) return null;
    const n = moved.length;
    return { label: `Move ${plural(n)}`, doc: next, keys: moved };
  },

  /**
   * Apply an easing preset (R4.7) to the segments of the referenced keys, across tracks, as one
   * edit. A segment is eased when its first key is referenced; a referenced key that is the last of
   * its track eases the segment arriving at it (so "select the end key, ease in" works). Scalar keys
   * get absolute handles from the preset, typed keys its curve as `ease`. Linear and Hold set the
   * interpolation and drop the handles they no longer use.
   */
  applyEasing(doc: ProjectDocument, compositionId: string, refs: readonly KeyRef[], presetId: string): KeyEdit {
    const comp = compositionById(doc, compositionId);
    const preset = easingPreset(presetId);
    if (!comp || !preset) return null;
    const groups = byTrack(comp, refs);
    if (groups.size === 0) return null;
    for (const g of groups.values()) {
      if (comp.layers.find((l) => l.id === g.layerId)?.locked) return { refused: 'Easing not applied: a layer in the selection is locked.' };
    }
    let next = doc;
    let segments = 0;
    for (const g of groups.values()) {
      const all = [...framesOf(comp, g.layerId, g.property)!].sort((a, b) => a - b);
      // A set: when the last key and the one before it are both chosen, the segment between them
      // is added twice and eased once.
      const starts = new Set<number>();
      for (const f of g.frames) {
        const i = all.indexOf(f);
        if (i < all.length - 1) starts.add(f);
        else if (i > 0) starts.add(all[i - 1]!);
      }
      for (const from of starts) {
        const to = all[all.indexOf(from) + 1]!;
        if (isTyped(comp, g.layerId, g.property)) {
          const track = comp.typedTracks!.find((t) => t.layerId === g.layerId && t.property === g.property)!;
          const a = track.keys.find((k) => k.frame === from)!;
          const { ease: _e, ...plain } = a;
          const key: DocumentTypedKeyframe = preset.curve
            ? { ...plain, interpolation: 'bezier', ease: { ...preset.curve } }
            : { ...plain, interpolation: preset.interpolation };
          next = typedTrackCommands.setKey(next, g.layerId, g.property, key);
        } else {
          const track = comp.tracks.find((t) => t.layerId === g.layerId && t.property === g.property)!;
          const a = track.keys.find((k) => k.frame === from)!;
          const b = track.keys.find((k) => k.frame === to)!;
          const { outHandle: _o, ...aPlain } = a;
          const { inHandle: _i, ...bPlain } = b;
          if (preset.curve) {
            const h = presetHandles(a, b, preset.curve);
            next = animCommands.setKey(next, g.layerId, g.property, { ...aPlain, interpolation: 'bezier', outHandle: h.outHandle } as DocumentKeyframe);
            next = animCommands.setKey(next, g.layerId, g.property, { ...bPlain, inHandle: h.inHandle } as DocumentKeyframe);
          } else {
            next = animCommands.setKey(next, g.layerId, g.property, { ...aPlain, interpolation: preset.interpolation } as DocumentKeyframe);
            next = animCommands.setKey(next, g.layerId, g.property, bPlain as DocumentKeyframe);
          }
        }
        segments += 1;
      }
    }
    if (next === doc) return null;
    const kept = [...groups.values()].flatMap((g) => g.frames.map((frame) => ({ layerId: g.layerId, property: g.property, frame })));
    return { label: `${preset.label}: ${String(segments)} segment${segments === 1 ? '' : 's'}`, doc: next, keys: kept };
  },

  /** Delete every referenced key, as one edit. */
  deleteKeys(doc: ProjectDocument, compositionId: string, refs: readonly KeyRef[]): KeyEdit {
    const comp = compositionById(doc, compositionId);
    if (!comp) return null;
    const groups = byTrack(comp, refs);
    let next = doc;
    let n = 0;
    for (const g of groups.values()) {
      if (comp.layers.find((l) => l.id === g.layerId)?.locked) continue;
      for (const f of g.frames) {
        next = isTyped(comp, g.layerId, g.property)
          ? typedTrackCommands.removeKey(next, g.layerId, g.property, f)
          : animCommands.removeKey(next, g.layerId, g.property, f);
        n += 1;
      }
    }
    return next === doc ? null : { label: `Delete ${plural(n)}`, doc: next, keys: [] };
  },

  /** A snapshot of the referenced keys with their timing relative to the earliest one. */
  copyKeys(doc: ProjectDocument, compositionId: string, refs: readonly KeyRef[]): KeyClipboard | null {
    const comp = compositionById(doc, compositionId);
    if (!comp) return null;
    const entries: KeyClipboardEntry[] = [];
    for (const g of byTrack(comp, refs).values()) {
      const s = comp.tracks.find((t) => t.layerId === g.layerId && t.property === g.property);
      const t = comp.typedTracks?.find((tt) => tt.layerId === g.layerId && tt.property === g.property);
      for (const f of g.frames) {
        if (s) entries.push({ layerId: g.layerId, property: g.property, scalar: s.keys.find((k) => k.frame === f)! });
        else if (t) entries.push({ layerId: g.layerId, property: g.property, typed: t.keys.find((k) => k.frame === f)!, valueType: t.valueType });
      }
    }
    if (entries.length === 0) return null;
    const base = Math.min(...entries.map(frameOfEntry));
    return { base, entries };
  },

  /**
   * Paste keys with their relative timing, the earliest at `atFrame`. When the keys came from one
   * layer and `targetLayerId` names another, they go to that layer's same properties (properties it
   * does not have are skipped). Keys at occupied frames replace the keys there.
   */
  pasteKeys(doc: ProjectDocument, compositionId: string, clip: KeyClipboard, atFrame: number, targetLayerId: string | null): KeyEdit {
    const comp = compositionById(doc, compositionId);
    if (!comp || !Number.isInteger(atFrame) || atFrame < 0) return null;
    const sources = new Set(clip.entries.map((e) => e.layerId));
    const retarget = targetLayerId !== null && sources.size === 1 && !sources.has(targetLayerId);
    let next = doc;
    const pasted: KeyRef[] = [];
    for (const e of clip.entries) {
      const layerId = retarget ? targetLayerId : e.layerId;
      const layer = comp.layers.find((l) => l.id === layerId);
      // Through the document, so a graph parameter's keys paste too (BUG-40).
      const spec = layer ? layerPropertySpecIn(doc, layer, e.property) : null;
      if (!layer || layer.locked || !spec) continue;
      const frame = atFrame + frameOfEntry(e) - clip.base;
      if (e.scalar && spec.type === 'scalar') {
        // Handles are absolute (frame, value), so they move with the key; \`restore\` belongs to
        // the source track's authored value and does not travel.
        const { restore: _r, ...plain } = e.scalar;
        const shift = frame - e.scalar.frame;
        const moveHandle = (h: { frame: number; value: number } | undefined) => (h ? { ...h, frame: h.frame + shift } : undefined);
        const inHandle = moveHandle(plain.inHandle);
        const outHandle = moveHandle(plain.outHandle);
        const { inHandle: _i, outHandle: _o, ...bare } = plain;
        next = animCommands.setKey(next, layerId, e.property, { ...bare, frame, ...(inHandle ? { inHandle } : {}), ...(outHandle ? { outHandle } : {}) });
      } else if (e.typed && spec.type === e.valueType) {
        next = typedTrackCommands.setKey(next, layerId, e.property, { ...e.typed, frame });
      } else continue;
      pasted.push({ layerId, property: e.property, frame });
    }
    return next === doc ? null : { label: `Paste ${plural(pasted.length)}`, doc: next, keys: pasted };
  },
};

export interface KeyClipboardEntry {
  readonly layerId: string;
  readonly property: string;
  readonly scalar?: DocumentKeyframe;
  readonly typed?: DocumentTypedKeyframe;
  readonly valueType?: 'color' | 'vec2';
}

export interface KeyClipboard {
  /** The earliest copied frame; pasted keys keep their offsets from it. */
  readonly base: number;
  readonly entries: readonly KeyClipboardEntry[];
}

const frameOfEntry = (e: KeyClipboardEntry) => (e.scalar ?? e.typed)!.frame;
