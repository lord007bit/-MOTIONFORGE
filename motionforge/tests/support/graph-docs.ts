/**
 * Small graph documents shared by the R2 export/preview tests (BUG-01, BUG-09, BUG-14).
 *
 * Kept deliberately tiny: one solid layer, optionally carrying a graph. Built through the same
 * document constructors the app uses so validation-shaped defaults are real.
 */
import { addLayer, createProject, DEFAULT_GRAPH_SETTINGS, type NodeGraph, type ProjectDocument } from '@mf/doc';
import { createIdSource } from '@mf/core';

export const graphNode = (id: string, type: string, params: Record<string, unknown> = {}) =>
  ({ id, type, x: 0, y: 0, params }) as unknown as NodeGraph['nodes'][number];

export const graphLink = (id: string, from: string, to: string, port = 'in') =>
  ({ id, from: { node: from, port: 'out' }, to: { node: to, port } }) as unknown as NodeGraph['connections'][number];

export function solidGraph(color: readonly [number, number, number, number] = [0.9, 0.1, 0.1, 1]): NodeGraph {
  return {
    id: 'graph-1',
    name: 'Solid',
    version: 1,
    settings: DEFAULT_GRAPH_SETTINGS,
    nodes: [graphNode('src', 'source.solid', { color }), graphNode('out', 'output.result')],
    connections: [graphLink('c1', 'src', 'out')],
    outputNodeId: 'out',
  } as unknown as NodeGraph;
}

/** One shape layer whose pixels come from `graph` (attached under `graphId`). */
export function projectWithGraph(graph: NodeGraph | null, graphId = 'graph-1', size?: { width: number; height: number }): ProjectDocument {
  const ids = createIdSource();
  const base = createProject({ name: 'Graph export', ids, now: () => new Date('2026-11-30T10:00:00.000Z'), ...(size ?? {}) });
  const withLayer = addLayer(base, { ids, name: 'Graph host', kind: 'solid' });
  return {
    ...withLayer,
    graphs: graph ? [graph] : [],
    compositions: withLayer.compositions.map((c) => ({
      ...c,
      layers: c.layers.map((l, i) => (i === 0 ? { ...l, graphId } : l)),
    })),
  } as ProjectDocument;
}
