/**
 * Every animatable property of a layer **in its document** (R5.5).
 *
 * `propertiesOf(layer)` (the R4.1 registry) lists what a layer animates by itself. A layer that
 * hosts a node graph also animates the graph's number and colour parameters at
 * `graph.<nodeId>.<param>` (ADR-0018), but the graph lives in `document.graphs`, so only a caller
 * holding the document can list them. This module does that, and every command that asks "what is
 * this path?" (key move, delete, easing, paste, layer time moves, static-value restore, timeline
 * labels) asks here. Before it did, graph keys were unknown paths to those commands (BUG-40).
 *
 * The graph entries are built from `animatableGraphParams`, the `@mf/graph` description the node
 * inspector's stopwatches use too, so the two surfaces cannot disagree about which parameters exist.
 *
 * **Authored values live on the graph node.** `read` returns the node's parameter (or its default).
 * `write` returns the layer unchanged. The graph editor edits authored values, as one graph edit and
 * one undo entry. Removing the last key of a graph parameter therefore leaves its authored value
 * exactly as it was, which is the same contract as every other property.
 */
import { propertiesOf, propertySpec, type PropertySpec, type PropertyValue } from '@mf/anim';
import { animatableGraphParams, parseGraphParamPath } from '@mf/graph';
import type { Layer, NodeGraph, ProjectDocument } from '@mf/doc';

const graphSpecCache = new WeakMap<NodeGraph, readonly PropertySpec[]>();

const isColour = (v: unknown): v is readonly number[] =>
  Array.isArray(v) && v.length === 4 && v.every((c) => typeof c === 'number' && Number.isFinite(c));

/** The graph's animatable parameters as registry entries. Stable per graph object. */
export function graphPropertySpecs(graph: NodeGraph): readonly PropertySpec[] {
  const cached = graphSpecCache.get(graph);
  if (cached) return cached;
  const specs = animatableGraphParams(graph).map((p): PropertySpec => {
    const node = graph.nodes.find((n) => n.id === p.nodeId)!;
    const nodeLabel = p.label.slice(0, p.label.lastIndexOf(' · '));
    const authored = (): PropertyValue => {
      const v = (node.params as Readonly<Record<string, unknown>>)[p.param];
      if (p.valueType === 'color') return isColour(v) ? v : (p.spec.default as readonly number[]);
      return typeof v === 'number' && Number.isFinite(v) ? v : (p.spec.default as number);
    };
    return {
      path: p.path,
      type: p.valueType,
      label: p.spec.label,
      group: nodeLabel,
      groupId: `graph.${p.nodeId}`,
      unit: '',
      ...(p.spec.min === undefined ? {} : { min: p.spec.min }),
      ...(p.spec.max === undefined ? {} : { max: p.spec.max }),
      defaultValue: p.spec.default as PropertyValue,
      read: authored,
      write: (layer) => layer,
      ...(p.valueType === 'color' ? { colorSpace: 'linear' as const } : {}),
    };
  });
  graphSpecCache.set(graph, specs);
  return specs;
}

/** The graph `layer` hosts in `doc`, or `null`. */
export function hostGraphOf(doc: ProjectDocument, layer: Layer): NodeGraph | null {
  const id = layer.graphId;
  return id ? (doc.graphs?.find((g) => g.id === id) ?? null) : null;
}

/** The layer's own registry properties, then its graph's parameters. */
export function layerPropertiesIn(doc: ProjectDocument, layer: Layer): readonly PropertySpec[] {
  const graph = hostGraphOf(doc, layer);
  return graph ? [...propertiesOf(layer), ...graphPropertySpecs(graph)] : propertiesOf(layer);
}

/** The spec for `path` on `layer` in `doc`, or `null` when the layer does not animate it. */
export function layerPropertySpecIn(doc: ProjectDocument, layer: Layer, path: string): PropertySpec | null {
  if (parseGraphParamPath(path)) {
    const graph = hostGraphOf(doc, layer);
    return graph ? (graphPropertySpecs(graph).find((s) => s.path === path) ?? null) : null;
  }
  return propertySpec(layer, path);
}

/**
 * A timeline row's label. Transform properties show their own label; everything else carries its
 * group, so two "Radius" rows (a blur and a polygon mask) can be told apart. An unknown path shows
 * as itself rather than disappearing.
 */
export function timelineTrackLabel(doc: ProjectDocument, layer: Layer, path: string): string {
  const spec = layerPropertySpecIn(doc, layer, path);
  if (!spec) return path;
  return spec.groupId === 'transform' ? spec.label : `${spec.group} › ${spec.label}`;
}
