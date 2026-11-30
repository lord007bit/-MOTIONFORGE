/**
 * Graph pixels in the frame evaluator.
 *
 * The claim under test is not "the graph runs" — the graph suites already cover that.
 * It is that **attaching a graph changes what a layer renders**, through the same
 * pipeline a photo goes through, and that a layer with no graph is untouched.
 */
import { describe, expect, it } from 'vitest';
import { addLayer, createProject, DEFAULT_GRAPH_SETTINGS, type NodeGraph, type ProjectDocument } from '@mf/doc';
import { createIdSource } from '@mf/core';
import { evaluateFrame } from '@mf/eval';
import { autoLayout } from '../../apps/motionforge/src/features/graph/commands.js';
import { evaluateGraphPixels, graphAssetId, pruneGraphCache } from '../../apps/motionforge/src/renderer/graph-pixels.js';
import type { EvaluatedFrame } from '@mf/ir';

const node = (id: string, type: string, params: Record<string, unknown> = {}) =>
  ({ id, type, x: 0, y: 0, params }) as unknown as NodeGraph['nodes'][number];

const link = (id: string, from: string, to: string) =>
  ({ id, from: { node: from, port: 'out' }, to: { node: to, port: 'in' } }) as unknown as NodeGraph['connections'][number];

/** A project with one rectangle layer, optionally attached to a solid graph. */
const project = (attach: boolean): ProjectDocument => {
  const ids = createIdSource();
  const base = createProject({ name: 'Graph pixels', ids, now: () => new Date('2026-10-01T10:00:00.000Z') });
  const withLayer = addLayer(base, { ids, name: 'Rect', kind: 'shape', shape: { kind: 'rect' } } as never);
  if (!attach) return withLayer;
  const graph: NodeGraph = {
    id: 'graph-1',
    name: 'Solid',
    version: 1,
    settings: DEFAULT_GRAPH_SETTINGS,
    nodes: [node('src', 'source.solid', { color: [0.9, 0.1, 0.1, 1] }), node('out', 'output.result')],
    connections: [link('c1', 'src', 'out')],
    outputNodeId: 'out',
  } as unknown as NodeGraph;

  return {
    ...withLayer,
    graphs: [graph],
    compositions: withLayer.compositions.map((c) => ({
      ...c,
      layers: c.layers.map((l, i) => (i === 0 ? { ...l, graphId: 'graph-1' } : l)),
    })),
  } as ProjectDocument;
};

/** Read the evaluated frame's first leaf as an image node, if it is one. */
const firstNode = (doc: ProjectDocument, pixels: Map<string, { width: number; height: number; data: Uint8ClampedArray }>) => {
  const evaluated = evaluateFrame(doc as never, 0, { imagePixels: pixels });
  if (!evaluated.ok) throw new Error(evaluated.detail);
  return { frame: evaluated.frame as EvaluatedFrame, evaluated };
};

describe('graph auto layout', () => {
  /**
   * Layout exists to stop cards overlapping, so the assertions are geometric: no two
   * nodes share a position, the chain that feeds the output is on top, and parked nodes
   * sit below it rather than on top of the source.
   */
  const laid = (): { id: string; x: number; y: number }[] => {
    const nodes: NodeGraph['nodes'] = [
      node('src', 'source.solid'),
      node('levels', 'colour.levels'),
      node('out', 'output.result'),
      ...[0, 1, 2, 3, 4].map((i) => node(`stray-${String(i)}`, 'source.solid')),
    ] as NodeGraph['nodes'];
    const g = {
      id: 'graph-1',
      name: 'Layout',
      version: 1,
      settings: DEFAULT_GRAPH_SETTINGS,
      nodes,
      connections: [link('c1', 'src', 'levels'), link('c2', 'levels', 'out')],
      outputNodeId: 'out',
    } as unknown as NodeGraph;
    return autoLayout(g).nodes.map((n) => ({ id: n.id as string, x: n.x, y: n.y }));
  };

  it('gives every node its own position', () => {
    const positions = laid();
    const keys = positions.map((p) => `${String(p.x)},${String(p.y)}`);
    expect(new Set(keys).size).toBe(positions.length);
  });

  it('puts the chain that feeds the output first', () => {
    const positions = laid();
    const top = positions.filter((p) => p.y === 0).map((p) => p.id);
    expect(top.sort()).toEqual(['levels', 'out', 'src']);
    const strayYs = positions.filter((p) => p.id.startsWith('stray-')).map((p) => p.y);
    expect(Math.min(...strayYs)).toBeGreaterThan(0);
  });

  it('advances left to right along the chain', () => {
    const byId = new Map(laid().map((p) => [p.id, p]));
    const src = byId.get('src');
    const levels = byId.get('levels');
    const out = byId.get('out');
    expect(levels!.x).toBeGreaterThan(src!.x);
    expect(out!.x).toBeGreaterThan(levels!.x);
  });
});

describe('layers whose pixels come from a graph', () => {
  it('produces pixels under the id the layer refers to', () => {
    const doc = project(true);
    const result = evaluateGraphPixels(doc, new Map());
    expect(result.skipped.size).toBe(0);
    const pixels = result.pixels.get(graphAssetId('graph-1'));
    expect(pixels).toBeDefined();
    expect(pixels?.width).toBe(DEFAULT_GRAPH_SETTINGS.width);
    expect(result.executed).toEqual(['graph-1']);
  });

  it('does not re-execute an unchanged graph on the next frame', () => {
    /**
     * Scrubbing is the case that matters: 300 frames of an unchanged graph must not run
     * 300 compilations. The cache is signature-keyed, so this asserts the signature is
     * stable across two calls on the same document — which is the property a naive
     * "cache by object identity" would get right for the wrong reason and then lose.
     */
    const doc = project(true);
    const cache = new Map<string, { readonly signature: string; readonly pixels: { readonly width: number; readonly height: number; readonly data: Uint8ClampedArray } }>();
    const first = evaluateGraphPixels(doc, cache as never);
    const second = evaluateGraphPixels(doc, cache as never);
    expect(first.executed).toEqual(['graph-1']);
    expect(second.executed).toEqual([]);
    expect(second.pixels.get(graphAssetId('graph-1'))).toBe(first.pixels.get(graphAssetId('graph-1')));
  });

  it('re-executes when a parameter changes', () => {
    const doc = project(true);
    const cache = new Map<string, never>();
    evaluateGraphPixels(doc, cache as never);
    const edited = {
      ...doc,
      graphs: [
        {
          ...(doc.graphs ?? [])[0]!,
          nodes: [node('src', 'source.solid', { color: [0.1, 0.9, 0.1, 1] }), node('out', 'output.result')],
        },
      ],
    } as ProjectDocument;
    const second = evaluateGraphPixels(edited, cache as never);
    expect(second.executed).toEqual(['graph-1']);
  });

  it('renders the graph through the layer, keeping the layer transform', () => {
    const doc = project(true);
    const { pixels } = evaluateGraphPixels(doc, new Map());
    const { frame } = firstNode(doc, pixels as never);
    const leaf = frame.nodes[0] as { kind: string; assetId?: string; rect?: { width: number; height: number } };
    expect(leaf.kind).toBe('image');
    expect(leaf.assetId).toBe(graphAssetId('graph-1'));
    // Full-frame: a graph's targets are graph resolution and its sources run edge to
    // edge, so a smaller rect would letterbox a solid colour.
    expect(leaf.rect?.width).toBe(frame.width);
    expect(leaf.rect?.height).toBe(frame.height);
  });

  it('places a graph output with the layer transform, full-frame at identity (R2.2)', () => {
    /**
     * Until R2 the placement was forced to identity, which made a graph layer impossible to move,
     * scale or rotate (BUG-02). The output is now placed by the layer's own transform, like a
     * photo; at identity it is full-frame, which is what every graph layer looked like before.
     * Old documents keep that look because the v3→v4 migration resets their inert transform
     * (`tests/unit/graph-layer-migration.test.ts`).
     */
    const doc = project(true);
    const atRest = {
      ...doc,
      compositions: doc.compositions.map((c) => ({
        ...c,
        layers: c.layers.map((l, i) => (i === 0 ? { ...l, transform: { ...l.transform, x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0 } } : l)),
      })),
    } as ProjectDocument;
    const { pixels } = evaluateGraphPixels(atRest, new Map());
    const rest = firstNode(atRest, pixels as never).frame.nodes[0] as { transform: { m: readonly number[] }; rect: { width: number; height: number } };
    expect(rest.transform.m).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(rest.rect).toMatchObject({ width: atRest.compositions[0]!.settings.width, height: atRest.compositions[0]!.settings.height });

    const moved = {
      ...atRest,
      compositions: atRest.compositions.map((c) => ({
        ...c,
        layers: c.layers.map((l, i) => (i === 0 ? { ...l, transform: { ...l.transform, x: 640, y: 480 } } : l)),
      })),
    } as ProjectDocument;
    const leaf = firstNode(moved, pixels as never).frame.nodes[0] as { transform: { m: readonly number[] } };
    expect(leaf.transform.m[6]).toBe(640);
    expect(leaf.transform.m[7]).toBe(480);
  });

  it('says why a layer produced nothing when its graph has no output', () => {
    const doc = project(true);
    const broken = {
      ...doc,
      graphs: [{ ...(doc.graphs ?? [])[0]!, outputNodeId: null }],
    } as ProjectDocument;
    const result = evaluateGraphPixels(broken, new Map());
    expect(result.pixels.size).toBe(0);
    const reason = result.skipped.get('graph-1');
    expect(reason).toContain('Choose which node the graph outputs');
  });

  it('names Layer Input as the thing the live preview cannot supply', () => {
    const doc = project(true);
    const withLayerInput = {
      ...doc,
      graphs: [
        {
          ...(doc.graphs ?? [])[0]!,
          nodes: [node('in', 'input.layer'), node('out', 'output.result')],
          connections: [link('c1', 'in', 'out')],
        },
      ],
    } as ProjectDocument;
    const result = evaluateGraphPixels(withLayerInput, new Map());
    expect(result.skipped.get('graph-1')).toContain('Layer Input');
  });

  it('leaves a layer with no graph exactly as it was', () => {
    const plain = project(false);
    const result = evaluateGraphPixels(plain, new Map());
    expect(result.pixels.size).toBe(0);
    expect(result.executed).toEqual([]);
  });

  it('drops cache entries for a deleted graph', () => {
    const doc = project(true);
    const cache = new Map<string, { readonly signature: string; readonly pixels: unknown }>();
    evaluateGraphPixels(doc, cache as never);
    expect(cache.size).toBe(1);
    pruneGraphCache(cache as never, project(false));
    expect(cache.size).toBe(0);
  });
});
