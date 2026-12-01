/**
 * Layer timing (R4.4): move a layer in time, trim its in/out points, slip a precomp's content.
 *
 * Model. A layer exists in `[inPoint, outPoint)` (R3; absent = from the start / to the end). Its keys
 * live in composition frames. A `composition-ref` layer shows its precomp's frame
 * `frame − startFrame` (v6). So the three operations are:
 *
 * - **Move**: the whole layer slides in time — in, out, every key (scalar and typed) and
 *   `startFrame` shift together, so what the layer shows at its own frames does not change.
 * - **Trim**: one edge (in or out) changes; the content stays where it is in time.
 * - **Slip** (`composition-ref` only): the precomp's content slides under a fixed in/out window —
 *   only `startFrame` changes. Keys stay: they animate the layer (position, opacity…), not the
 *   precomp's content.
 *
 * Every operation is one `LabelledEdit` (one undo entry), refuses locked layers, and never writes a
 * value the validator rejects: in/out stay non-negative with out > in, keys stay at frame 0 or later.
 * A refusal says why, as a sentence for the status bar.
 *
 * Normal form. An in point of 0 and an out point at the composition's end mean "from the start" and
 * "to the end", which is what the absent fields mean, so trims to those frames remove the field; a
 * `startFrame` of 0 likewise. Moves keep an absent out point absent ("to the end" stays to the end).
 */
import { MAX_TIMELINE_FRAMES, type Composition, type Layer, type ProjectDocument } from '@mf/doc';
import { animCommands } from './animCommands.js';
import { typedTrackCommands } from './typedTrackCommands.js';
import { compositionById, type LabelledEdit } from './layerCommands.js';

export type TimeEdit = LabelledEdit | { readonly refused: string } | null;

/** The frames a layer is shown in, with the composition's ends standing in for absent fields. */
export function layerSpan(comp: Composition, layer: Layer): { readonly start: number; readonly end: number } {
  return { start: layer.inPoint ?? 0, end: layer.outPoint ?? comp.settings.durationFrames };
}

function replaceLayers(doc: ProjectDocument, compId: string, update: (l: Layer) => Layer): ProjectDocument {
  let changed = false;
  const compositions = doc.compositions.map((c) => {
    if (c.id !== compId) return c;
    const layers = c.layers.map((l) => {
      const n = update(l);
      if (n !== l) changed = true;
      return n;
    });
    return changed ? { ...c, layers } : c;
  });
  return changed ? { ...doc, compositions } : doc;
}

/** `layer` with `key` set to `value`, or removed when `value` is undefined. */
function withField<K extends 'inPoint' | 'outPoint' | 'startFrame'>(layer: Layer, key: K, value: number | undefined): Layer {
  if (layer[key] === value) return layer;
  const { [key]: _drop, ...rest } = layer;
  return (value === undefined ? rest : { ...rest, [key]: value }) as Layer;
}

const keyFramesOfLayer = (comp: Composition, layerId: string): number[] => [
  ...comp.tracks.filter((t) => t.layerId === layerId).flatMap((t) => t.keys.map((k) => k.frame)),
  ...(comp.typedTracks ?? []).filter((t) => t.layerId === layerId).flatMap((t) => t.keys.map((k) => k.frame)),
];

const layersLabel = (n: number) => (n === 1 ? 'layer' : `${String(n)} layers`);

export const layerTimeCommands = {
  /** Slide whole layers (bars, keys, precomp offset) by `delta` frames. All or nothing. */
  moveLayers(doc: ProjectDocument, compositionId: string, layerIds: readonly string[], delta: number): TimeEdit {
    const comp = compositionById(doc, compositionId);
    if (!comp || delta === 0 || !Number.isInteger(delta)) return null;
    const layers = [...new Set(layerIds)].map((id) => comp.layers.find((l) => l.id === id)).filter((l): l is Layer => l !== undefined);
    if (layers.length === 0) return null;
    if (layers.some((l) => l.locked)) return { refused: 'Layer not moved: it is locked.' };
    for (const l of layers) {
      if (l.inPoint !== undefined && l.inPoint + delta < 0) return { refused: 'Layer not moved: it would start before frame 0.' };
      if (l.inPoint === undefined && l.outPoint !== undefined && l.outPoint + delta <= 0) return { refused: 'Layer not moved: it would end before frame 0.' };
      if (keyFramesOfLayer(comp, l.id as string).some((f) => f + delta < 0)) return { refused: 'Layer not moved: one of its keys would move before frame 0.' };
    }
    let next = doc;
    for (const l of layers) {
      const id = l.id as string;
      // Every key of the layer moves, so no key can land on one that stays.
      for (const t of comp.tracks.filter((tr) => tr.layerId === id)) next = animCommands.moveKeys(next, id, t.property, t.keys.map((k) => k.frame), delta);
      for (const t of (comp.typedTracks ?? []).filter((tr) => tr.layerId === id)) next = typedTrackCommands.moveKeys(next, id, t.property, t.keys.map((k) => k.frame), delta);
      next = replaceLayers(next, compositionId, (layer) => {
        if (layer.id !== l.id) return layer;
        let out = layer;
        // An absent in point means "from frame 0"; moved later, the layer now starts at `delta`.
        const start = (layer.inPoint ?? 0) + delta;
        out = withField(out, 'inPoint', layer.inPoint === undefined && delta < 0 ? undefined : start > 0 ? start : undefined);
        out = withField(out, 'outPoint', layer.outPoint === undefined ? undefined : layer.outPoint + delta);
        const sf = (layer.startFrame ?? 0) + delta;
        return withField(out, 'startFrame', sf === 0 ? undefined : sf);
      });
    }
    return next === doc ? null : { label: `Move ${layersLabel(layers.length)} in time`, doc: next };
  },

  /**
   * Set one edge to `frame`, held inside the composition and at least one frame from the other
   * edge. Content does not move.
   */
  trimLayer(doc: ProjectDocument, compositionId: string, layerId: string, edge: 'in' | 'out', frame: number): TimeEdit {
    const comp = compositionById(doc, compositionId);
    const layer = comp?.layers.find((l) => l.id === layerId);
    if (!comp || !layer || !Number.isFinite(frame)) return null;
    if (layer.locked) return { refused: 'Layer not trimmed: it is locked.' };
    const duration = comp.settings.durationFrames;
    const span = layerSpan(comp, layer);
    const f = Math.round(frame);
    const next = edge === 'in'
      ? (() => {
          const v = Math.max(0, Math.min(span.end - 1, f));
          return replaceLayers(doc, compositionId, (l) => (l.id === layerId ? withField(l, 'inPoint', v === 0 ? undefined : v) : l));
        })()
      : (() => {
          const v = Math.max(span.start + 1, Math.min(Math.max(duration, span.end), f));
          return replaceLayers(doc, compositionId, (l) => (l.id === layerId ? withField(l, 'outPoint', v === duration ? undefined : v) : l));
        })();
    return next === doc ? null : { label: edge === 'in' ? 'Trim in point' : 'Trim out point', doc: next };
  },

  /** Slide a precomp's content under its in/out window. `composition-ref` layers only. */
  slipLayer(doc: ProjectDocument, compositionId: string, layerId: string, delta: number): TimeEdit {
    const comp = compositionById(doc, compositionId);
    const layer = comp?.layers.find((l) => l.id === layerId);
    if (!comp || !layer || delta === 0 || !Number.isInteger(delta)) return null;
    if (layer.kind !== 'composition-ref') return { refused: 'Only a precomp layer can slip: other layers have no content timing of their own.' };
    if (layer.locked) return { refused: 'Layer not slipped: it is locked.' };
    return layerTimeCommands.setStartFrame(doc, compositionId, layerId, (layer.startFrame ?? 0) + delta, 'Slip layer');
  },

  /** Set the precomp offset exactly (Inspector field). */
  setStartFrame(doc: ProjectDocument, compositionId: string, layerId: string, frame: number, label = 'Set start frame'): TimeEdit {
    const comp = compositionById(doc, compositionId);
    const layer = comp?.layers.find((l) => l.id === layerId);
    if (!comp || !layer || !Number.isFinite(frame)) return null;
    if (layer.locked) return { refused: 'Layer not changed: it is locked.' };
    const v = Math.max(-MAX_TIMELINE_FRAMES, Math.min(MAX_TIMELINE_FRAMES, Math.round(frame)));
    const next = replaceLayers(doc, compositionId, (l) => (l.id === layerId ? withField(l, 'startFrame', v === 0 ? undefined : v) : l));
    return next === doc ? null : { label, doc: next };
  },
};
