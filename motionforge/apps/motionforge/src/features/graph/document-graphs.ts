/**
 * Document-level graph operations.
 *
 * The `@mf/graph` package deliberately does not depend on `@mf/doc`'s *editing*
 * surface, and `@mf/doc` does not depend on the graph engine — so the glue between a
 * `NodeGraph` transform and the immutable `ProjectDocument` lives here, in the app,
 * where both are visible.
 *
 * Every function is pure and returns the same document object when nothing changed.
 * That matters for two reasons: `useDocumentHistory` skips identical documents (so a
 * no-op edit records no undo entry), and the editor's memoisation is keyed on document
 * identity.
 */
import type { Composition, Layer, NodeGraph, ProjectDocument } from '@mf/doc';
import { DEFAULT_GRAPH_SETTINGS, GRAPH_MODEL_VERSION } from '@mf/doc';

/** The graph attached to a layer, if any. */
export function graphForLayer(document: ProjectDocument | null, layerId: string | null): NodeGraph | null {
  if (!document || !layerId) return null;
  for (const composition of document.compositions) {
    const layer = composition.layers.find((l) => l.id === layerId);
    if (layer?.graphId) return document.graphs?.find((g) => g.id === layer.graphId) ?? null;
  }
  return null;
}

export function findLayer(document: ProjectDocument | null, layerId: string | null): { composition: Composition; layer: Layer; index: number } | null {
  if (!document || !layerId) return null;
  for (const composition of document.compositions) {
    const index = composition.layers.findIndex((l) => l.id === layerId);
    if (index >= 0) return { composition, layer: composition.layers[index]!, index };
  }
  return null;
}

/**
 * Replace one graph in a document, preserving its position in the list.
 *
 * Order is preserved rather than normalised because the *list* is document data: a
 * user who reorders graphs expects that order to survive a save, and a store that
 * sorted them would also make the undo diff noisy.
 */
export function replaceGraph(document: ProjectDocument, graph: NodeGraph): ProjectDocument {
  const graphs = document.graphs ?? [];
  const index = graphs.findIndex((g) => g.id === graph.id);
  if (index < 0) return document;
  if (graphs[index] === graph) return document;
  const next = [...graphs];
  next[index] = graph;
  return { ...document, graphs: next };
}

/**
 * Create an empty graph and attach it to a layer.
 *
 * Attaching means the layer now renders **through** the graph instead of through its
 * effect stack, so any existing effects are moved into the graph rather than dropped.
 * Dropping them would silently change the picture the moment a graph was added.
 */
export function attachGraph(
  document: ProjectDocument,
  layerId: string,
  graphId: string,
  name: string,
): ProjectDocument {
  const found = findLayer(document, layerId);
  if (!found) return document;
  const { composition, layer } = found;
  if (layer.graphId) return document;

  const graph: NodeGraph = {
    id: graphId as NodeGraph['id'],
    name,
    version: GRAPH_MODEL_VERSION,
    settings: { ...DEFAULT_GRAPH_SETTINGS },
    nodes: [],
    connections: [],
    outputNodeId: null,
  };

  /**
   * The static placement is reset to identity in the same edit, so the graph output appears
   * full-frame where the author expects it rather than offset by the host layer's position (new
   * layers cascade from 120, 100). Opacity and any keyframes are kept: from schema v4 the transform
   * places the output, so animating it afterwards does what it says. One undo entry restores all.
   */
  const placed: Layer['transform'] = { ...layer.transform, x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0 };
  const layers = composition.layers.map((l) => (l.id === layerId ? { ...l, graphId: graph.id, transform: placed } : l));
  const compositions = document.compositions.map((c) => (c.id === composition.id ? { ...c, layers } : c));
  return { ...document, graphs: [...(document.graphs ?? []), graph], compositions };
}

/** Detach the graph from a layer. The graph itself stays in the project. */
export function detachGraph(document: ProjectDocument, layerId: string): ProjectDocument {
  const found = findLayer(document, layerId);
  if (!found || !found.layer.graphId) return document;
  const { composition } = found;
  const layers = composition.layers.map((l) => {
    if (l.id !== layerId) return l;
    const { graphId: _removed, ...rest } = l;
    void _removed;
    return rest as Layer;
  });
  const compositions = document.compositions.map((c) => (c.id === composition.id ? { ...c, layers } : c));
  return { ...document, compositions };
}

/** Delete a graph and every attachment to it. */
export function removeGraph(document: ProjectDocument, graphId: string): ProjectDocument {
  if (!document.graphs?.some((g) => g.id === graphId)) return document;
  const graphs = document.graphs.filter((g) => g.id !== graphId);
  const compositions = document.compositions.map((composition) => ({
    ...composition,
    layers: composition.layers.map((layer) => {
      if (layer.graphId !== graphId) return layer;
      const { graphId: _removed, ...rest } = layer;
      void _removed;
      return rest as Layer;
    }),
  }));
  /**
   * `graphs` is omitted entirely when the last one goes, matching the document's own
   * convention (a project with no graphs has no `graphs` key). `exactOptionalPropertyTypes`
   * means "absent" cannot be spelled as `undefined`, so this rebuilds rather than
   * assigning.
   */
  const { graphs: _previous, ...rest } = document;
  void _previous;
  return graphs.length > 0 ? { ...rest, graphs, compositions } : { ...rest, compositions };
}

/**
 * Whether a layer can host a graph.
 *
 * A group layer has no pixels of its own — its content is the layers inside it — so
 * "filter this layer through a graph" has no meaning for one. Restricting it here
 * rather than in the UI keeps the rule in one place and testable.
 */
export function canHostGraph(layer: Layer | null): boolean {
  if (!layer) return false;
  return layer.kind !== 'group';
}

/**
 * The document the **preview** renders while "View on canvas" (R5.5) shows `nodeId` of `graphId`:
 * that graph's output retargeted to the node, everything else identical. Never saved or exported —
 * the caller passes it to the viewport only. Returns `document` itself when there is nothing to
 * view (no override, the graph or node is gone, or the node is already the output), so the
 * preview's caches see an unchanged document.
 */
export function withGraphOutputView(
  document: ProjectDocument | null,
  view: { readonly graphId: string; readonly nodeId: string } | null,
): ProjectDocument | null {
  if (!document || !view) return document;
  const graph = document.graphs?.find((g) => g.id === view.graphId);
  if (!graph || graph.outputNodeId === view.nodeId || !graph.nodes.some((n) => n.id === view.nodeId)) return document;
  return {
    ...document,
    graphs: document.graphs!.map((g) => (g === graph ? { ...g, outputNodeId: view.nodeId as NodeGraph['outputNodeId'] } : g)),
  };
}
