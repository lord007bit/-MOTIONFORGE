/**
 * Keyframing graph parameters from the node inspector (R5.1 UI, R5.5).
 *
 * A graph parameter animates on the **host layer** — the layer the graph is attached to — at
 * `graph.<nodeId>.<param>` (ADR-0018): numbers through scalar tracks, colours through typed colour
 * tracks whose values are linear RGBA, the graph's working space. Keys are in composition frames,
 * like every other track of the layer, so the timeline shows and moves them with the rest.
 *
 * The inspector's contract, the same as every other animatable property:
 *
 * - the stopwatch on an unanimated parameter keys it at the playhead with the value it shows;
 * - the stopwatch on an animated one removes the animation, leaving the authored value;
 * - an edit to an animated parameter sets (or adds) the key at the playhead — it never changes the
 *   authored value under the curve.
 */
import type { Composition, DocumentKeyframe, DocumentTrack, DocumentTypedTrack, NodeGraph, ProjectDocument } from '@mf/doc';
import { narrowDocumentTracks, sampleTrack, sampleTypedKeys } from '@mf/anim';
import { graphParamPath } from '@mf/graph';
import { layerPropertySpecIn } from './layerProperties.js';

export type GraphParamValue = number | readonly number[];

interface Located {
  readonly comp: Composition;
  readonly path: string;
  readonly valueType: 'scalar' | 'color';
  readonly scalar: DocumentTrack | undefined;
  readonly typed: DocumentTypedTrack | undefined;
}

/**
 * The parameter's registry entry on its host layer (R5.5): the node inspector asks the same lookup
 * the timeline and the key commands ask (`layerPropertySpecIn`), so they agree on what exists.
 */
function locate(doc: ProjectDocument, graph: NodeGraph, layerId: string, nodeId: string, param: string): Located | null {
  const comp = doc.compositions.find((c) => c.layers.some((l) => l.id === layerId && l.graphId === graph.id));
  const layer = comp?.layers.find((l) => l.id === layerId);
  if (!comp || !layer) return null;
  const path = graphParamPath(nodeId, param);
  const spec = layerPropertySpecIn(doc, layer, path);
  if (!spec || spec.type === 'vec2') return null;
  return {
    comp,
    path,
    valueType: spec.type,
    scalar: comp.tracks.find((t) => t.layerId === layerId && t.property === path),
    typed: (comp.typedTracks ?? []).find((t) => t.layerId === layerId && t.property === path && t.valueType === 'color'),
  };
}

/** Whether the parameter has keys on this host layer. */
export function isGraphParamAnimated(doc: ProjectDocument, graph: NodeGraph, layerId: string, nodeId: string, param: string): boolean {
  const at = locate(doc, graph, layerId, nodeId, param);
  return !!at && ((at.scalar?.keys.length ?? 0) > 0 || (at.typed?.keys.length ?? 0) > 0);
}

/** Whether there is a key exactly at `frame`. */
export function hasGraphParamKeyAt(doc: ProjectDocument, graph: NodeGraph, layerId: string, nodeId: string, param: string, frame: number): boolean {
  const at = locate(doc, graph, layerId, nodeId, param);
  if (!at) return false;
  return (at.valueType === 'scalar' ? at.scalar?.keys : at.typed?.keys)?.some((k) => k.frame === frame) ?? false;
}

/** The animated value at `frame` (unclamped, as the track holds it), or `null` when unanimated. */
export function graphParamValueAt(doc: ProjectDocument, graph: NodeGraph, layerId: string, nodeId: string, param: string, frame: number): GraphParamValue | null {
  const at = locate(doc, graph, layerId, nodeId, param);
  if (!at) return null;
  if (at.valueType === 'scalar') {
    if (!at.scalar || at.scalar.keys.length === 0) return null;
    const narrowed = narrowDocumentTracks([at.scalar]).tracks[0];
    return narrowed ? sampleTrack(narrowed, frame) : null;
  }
  if (!at.typed || at.typed.keys.length === 0) return null;
  return sampleTypedKeys(at.typed.keys, frame, 'color', 'linear');
}

function writeScalar(doc: ProjectDocument, at: Located, layerId: string, keys: readonly DocumentKeyframe[]): ProjectDocument {
  const others = at.comp.tracks.filter((t) => t !== at.scalar);
  const tracks = keys.length === 0 ? others : [...others, { layerId: layerId as DocumentTrack['layerId'], property: at.path, keys } as DocumentTrack];
  return { ...doc, compositions: doc.compositions.map((c) => (c === at.comp ? { ...c, tracks } : c)) };
}

function writeTyped(doc: ProjectDocument, at: Located, layerId: string, keys: DocumentTypedTrack['keys']): ProjectDocument {
  const others = (at.comp.typedTracks ?? []).filter((t) => t !== at.typed);
  const typedTracks = keys.length === 0
    ? others
    : [...others, { layerId: layerId as DocumentTypedTrack['layerId'], property: at.path, valueType: 'color' as const, keys }];
  const comp: Composition = typedTracks.length > 0
    ? { ...at.comp, typedTracks }
    : (() => { const { typedTracks: _gone, ...rest } = at.comp; return rest as Composition; })();
  return { ...doc, compositions: doc.compositions.map((c) => (c === at.comp ? comp : c)) };
}

const validValue = (value: GraphParamValue, type: 'scalar' | 'color'): boolean =>
  type === 'scalar'
    ? typeof value === 'number' && Number.isFinite(value)
    : Array.isArray(value) && value.length === 4 && value.every((v) => typeof v === 'number' && Number.isFinite(v));

/** Insert or replace the key at `frame`. Interpolation follows the key before it, else linear. */
export function setGraphParamKey(doc: ProjectDocument, graph: NodeGraph, layerId: string, nodeId: string, param: string, frame: number, value: GraphParamValue): ProjectDocument {
  const at = locate(doc, graph, layerId, nodeId, param);
  if (!at || !Number.isInteger(frame) || !validValue(value, at.valueType)) return doc;
  if (at.valueType === 'scalar') {
    const keys = at.scalar?.keys ?? [];
    const existing = keys.find((k) => k.frame === frame);
    if (existing && existing.value === value) return doc;
    const before = [...keys].reverse().find((k) => k.frame < frame);
    const key: DocumentKeyframe = existing
      ? { ...existing, value: value as number }
      : ({ frame, value: value as number, interpolation: before?.interpolation === 'bezier' ? 'linear' : (before?.interpolation ?? 'linear') } as DocumentKeyframe);
    return writeScalar(doc, at, layerId, [...keys.filter((k) => k.frame !== frame), key].sort((a, b) => a.frame - b.frame));
  }
  const keys = at.typed?.keys ?? [];
  const colour = [...(value as readonly number[])];
  const existing = keys.find((k) => k.frame === frame);
  if (existing && existing.value.every((v, i) => v === colour[i])) return doc;
  const before = [...keys].reverse().find((k) => k.frame < frame);
  const key = existing
    ? { ...existing, value: colour }
    : { frame, value: colour, interpolation: before?.interpolation ?? ('linear' as const), ...(before?.ease ? { ease: before.ease } : {}) };
  return writeTyped(doc, at, layerId, [...keys.filter((k) => k.frame !== frame), key].sort((a, b) => a.frame - b.frame));
}

/**
 * The stopwatch: key an unanimated parameter at `frame` with `shown` (the value the inspector
 * shows), or remove an animated parameter's track so the authored value applies again.
 */
export function toggleGraphParamAnimation(doc: ProjectDocument, graph: NodeGraph, layerId: string, nodeId: string, param: string, frame: number, shown: GraphParamValue): ProjectDocument {
  const at = locate(doc, graph, layerId, nodeId, param);
  if (!at) return doc;
  if (isGraphParamAnimated(doc, graph, layerId, nodeId, param)) {
    return at.valueType === 'scalar' ? writeScalar(doc, at, layerId, []) : writeTyped(doc, at, layerId, []);
  }
  return setGraphParamKey(doc, graph, layerId, nodeId, param, frame, shown);
}

/** Remove the key at `frame`; removing the last key removes the animation. */
export function removeGraphParamKey(doc: ProjectDocument, graph: NodeGraph, layerId: string, nodeId: string, param: string, frame: number): ProjectDocument {
  const at = locate(doc, graph, layerId, nodeId, param);
  if (!at) return doc;
  if (at.valueType === 'scalar') {
    if (!at.scalar?.keys.some((k) => k.frame === frame)) return doc;
    return writeScalar(doc, at, layerId, at.scalar.keys.filter((k) => k.frame !== frame));
  }
  if (!at.typed?.keys.some((k) => k.frame === frame)) return doc;
  return writeTyped(doc, at, layerId, at.typed.keys.filter((k) => k.frame !== frame));
}
