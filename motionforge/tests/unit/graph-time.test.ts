/**
 * R5.1 (GAP-05, GAP-06): graphs have time, and their parameters animate.
 *
 * - `value.time` is the one node whose output depends on the frame, and the frame is an input to
 *   `compute`, never a clock it reads.
 * - The plan signature covers computed numbers, so a time-driven graph re-executes per frame while a
 *   graph with no time node keeps one signature (and one execution) across the timeline.
 * - Graph parameters animate on the **host layer** at `graph.<nodeId>.<param>`: number parameters
 *   through scalar tracks, colour parameters through R4's typed colour tracks.
 * - The evaluator asks for a graph per layer at the layer's local frame; preview and export build
 *   that request through one renderer, so an animated graph exports exactly as it previews (J3).
 */
import { describe, expect, it } from 'vitest';
import type { DocumentTrack, DocumentTypedTrack, NodeGraph, ProjectDocument } from '@mf/doc';
import { DEFAULT_GRAPH_SETTINGS } from '@mf/doc';
import { evaluateFrame, type GraphFrameRequest } from '@mf/eval';
import { isAnimatableProperty, narrowDocumentTracks } from '@mf/anim';
import {
  animatableGraphParams,
  compileGraph,
  graphParamPath,
  nodeDefinition,
  parseGraphParamPath,
  validateGraph,
  withGraphParamValues,
} from '@mf/graph';
import { renderComposition } from '@mf/render-ref';
import { createAppFrameSource } from '../../apps/motionforge/src/app/export-runtime.js';
import type { RendererClient } from '../../apps/motionforge/src/renderer/RendererClient.js';
import { createGraphFrameCache, createGraphFrameRenderer } from '../../apps/motionforge/src/renderer/graph-pixels.js';
import { graphLink as link, graphNode as node, projectWithGraph, solidGraph } from '../support/graph-docs.js';

const small = { ...DEFAULT_GRAPH_SETTINGS, width: 32, height: 18 };

/** Solid → gain (driven by time) → output: brightness ramps with time. */
const timeGraph = (unit: 'seconds' | 'frames' = 'frames'): NodeGraph =>
  ({
    id: 'graph-1',
    name: 'Time ramp',
    version: 1,
    settings: small,
    nodes: [
      node('src', 'source.solid', { color: [0.02, 0.02, 0.02, 1] }),
      node('t', 'value.time', { unit, speed: 0.01, offset: 1 }),
      node('gain', 'colour.gain'),
      node('out', 'output.result'),
    ],
    connections: [link('c1', 'src', 'gain'), link('c2', 't', 'gain', 'gain'), link('c3', 'gain', 'out')],
    outputNodeId: 'out',
  }) as unknown as NodeGraph;

const withTracks = (doc: ProjectDocument, tracks: readonly DocumentTrack[], typed: readonly DocumentTypedTrack[] = []): ProjectDocument => ({
  ...doc,
  compositions: doc.compositions.map((c) => ({ ...c, tracks: [...c.tracks, ...tracks], typedTracks: [...(c.typedTracks ?? []), ...typed] })),
});

const hostLayerId = (doc: ProjectDocument): string => doc.compositions[0]!.layers[0]!.id as string;

const centre = (data: Uint8Array | Uint8ClampedArray, width: number, height: number): number[] => {
  const i = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
  return [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
};

describe('R5.1: the Time node', () => {
  const def = nodeDefinition('value.time')!;

  it('reads the frame or the seconds it is given, then applies speed and offset', () => {
    const time = { frame: 30, seconds: 1.25 };
    expect(def.compute!({ unit: 'frames', speed: 1, offset: 0 }, [], time)).toBe(30);
    expect(def.compute!({ unit: 'seconds', speed: 1, offset: 0 }, [], time)).toBe(1.25);
    expect(def.compute!({ unit: 'seconds', speed: 2, offset: 0.5 }, [], time)).toBe(3);
  });

  it('a time-driven graph changes signature per frame; a graph without time keeps one', () => {
    const at = (graph: NodeGraph, frame: number): string => {
      const r = compileGraph(graph, validateGraph(graph), { time: { frame, seconds: frame / 30 } });
      if (!r.ok) throw new Error(r.issues[0]?.message);
      return r.plan.signature;
    };
    const timed = timeGraph();
    expect(at(timed, 0)).not.toBe(at(timed, 10));
    expect(at(timed, 10)).toBe(at(timed, 10));
    const still = solidGraph();
    expect(at(still, 0)).toBe(at(still, 10));
  });

  it('absent time means frame 0, so pre-R5 callers see what they always saw', () => {
    const graph = timeGraph();
    const none = compileGraph(graph);
    const zero = compileGraph(graph, validateGraph(graph), { time: { frame: 0, seconds: 0 } });
    if (!none.ok || !zero.ok) throw new Error('compile');
    expect(none.plan.signature).toBe(zero.plan.signature);
    expect(none.plan.numbers.get('t')).toBe(1);
  });
});

describe('R5.1: animatable graph parameters', () => {
  it('paths are graph.<node>.<param>, recognised by the track boundary', () => {
    expect(graphParamPath('src', 'opacity')).toBe('graph.src.opacity');
    expect(parseGraphParamPath('graph.src.opacity')).toEqual({ nodeId: 'src', param: 'opacity' });
    expect(parseGraphParamPath('effect.e1.radius')).toBeNull();
    expect(isAnimatableProperty('graph.src.opacity')).toBe(true);
    const narrowed = narrowDocumentTracks([{ layerId: 'l', property: 'graph.src.opacity', keys: [] }]);
    expect(narrowed.rejected).toEqual([]);
  });

  it('lists number parameters as scalar and colour parameters as colour; switches are not offered', () => {
    const params = animatableGraphParams(timeGraph());
    const byPath = new Map(params.map((p) => [p.path, p.valueType]));
    expect(byPath.get('graph.src.color')).toBe('color');
    expect(byPath.get('graph.src.opacity')).toBe('scalar');
    expect(byPath.get('graph.t.speed')).toBe('scalar');
    expect(byPath.has('graph.t.unit')).toBe(false); // an enum switches, it does not interpolate
  });

  it('substitutes values, clamps numbers to the parameter bounds and ignores the wrong shape', () => {
    const graph = solidGraph();
    expect(withGraphParamValues(graph, new Map())).toBe(graph);
    const out = withGraphParamValues(
      graph,
      new Map<string, number | readonly number[]>([
        ['src.opacity', 1.7],
        ['src.color', [0.1, 0.2, 0.3, 1]],
        ['src.nope', 3],
        ['ghost.opacity', 0.2],
      ]),
    );
    const src = out.nodes.find((n) => n.id === 'src')!;
    expect(src.params['opacity']).toBe(1); // max 1
    expect(src.params['color']).toEqual([0.1, 0.2, 0.3, 1]);
    expect('nope' in src.params).toBe(false);
    const wrong = withGraphParamValues(graph, new Map<string, number | readonly number[]>([['src.opacity', [1, 2]], ['src.color', 0.5]]));
    expect(wrong).toBe(graph);
  });
});

describe('R5.1: the evaluator asks per layer, at the layer’s frame', () => {
  it('passes the local frame, the seconds and the sampled scalar and colour tracks', () => {
    const base = projectWithGraph(solidGraph(), 'graph-1', { width: 64, height: 36 });
    const layerId = hostLayerId(base);
    const doc = withTracks(
      {
        ...base,
        compositions: base.compositions.map((c) => ({ ...c, layers: c.layers.map((l) => ({ ...l, startFrame: 4 })) })),
      } as ProjectDocument,
      [
        {
          layerId,
          property: 'graph.src.opacity',
          keys: [
            { frame: 0, value: 0, interpolation: 'linear' },
            { frame: 20, value: 1, interpolation: 'linear' },
          ],
        } as unknown as DocumentTrack,
      ],
      [
        {
          layerId,
          property: 'graph.src.color',
          valueType: 'color',
          keys: [
            { frame: 0, value: [0, 0, 0, 1], interpolation: 'linear' },
            { frame: 20, value: [1, 0.5, 0, 1], interpolation: 'linear' },
          ],
        } as unknown as DocumentTypedTrack,
      ],
    );
    const requests: GraphFrameRequest[] = [];
    const r = evaluateFrame(doc, 10, {
      graphFrame: (req) => {
        requests.push(req);
        return { ok: false, reason: 'probe' };
      },
    });
    if (!r.ok) throw new Error(r.detail);
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.graphId).toBe('graph-1');
    expect(req.layerId).toBe(layerId);
    expect(req.frame).toBe(6); // composition frame 10 minus start offset 4
    const fps = doc.compositions[0]!.settings;
    expect(req.seconds).toBeCloseTo((6 * fps.fpsDenominator) / fps.fpsNumerator, 12);
    // Tracks are sampled at the composition frame, like every other property of the layer.
    expect(req.params.get('src.opacity')).toBeCloseTo(0.5, 12);
    expect(req.params.get('src.color')).toEqual([0.5, 0.25, 0, 1]); // linear keys, no transfer function
    // The callback's reason reaches the caption.
    expect(r.skipped.find((s) => s.layerId === layerId)?.reason).toBe('probe');
  });
});

describe('R5.1: preview and export agree on an animated graph, frame by frame (J3 extended)', () => {
  const renderer = {} as unknown as RendererClient; // never asked to rasterise: frames are rendered on the CPU

  const animatedDoc = (): ProjectDocument => {
    const base = projectWithGraph(solidGraph([0.1, 0.1, 0.1, 1]), 'graph-1', { width: 48, height: 27 });
    const layerId = hostLayerId(base);
    return withTracks(base, [], [
      {
        layerId,
        property: 'graph.src.color',
        valueType: 'color',
        keys: [
          { frame: 0, value: [1, 0, 0, 1], interpolation: 'linear' },
          { frame: 10, value: [0, 1, 0, 1], interpolation: 'linear' },
        ],
      } as unknown as DocumentTypedTrack,
    ]);
  };

  it('an animated graph colour changes the picture and exports byte-identically at every frame', async () => {
    const doc = animatedDoc();
    const source = createAppFrameSource(doc, { renderer });
    const cache = createGraphFrameCache();
    const centres: number[][] = [];
    for (const frame of [0, 5, 10]) {
      const previewEval = evaluateFrame(doc, frame, { graphFrame: createGraphFrameRenderer(doc, cache) });
      if (!previewEval.ok) throw new Error(previewEval.detail);
      expect(previewEval.skipped).toEqual([]);
      const preview = renderComposition(previewEval.frame);
      const exported = renderComposition(await source.evaluateFrame(frame));
      expect(Buffer.from(exported.data).equals(Buffer.from(preview.data)), `frame ${String(frame)}`).toBe(true);
      centres.push(centre(preview.data, preview.width, preview.height));
    }
    // Red at 0, green at 10, and something between at 5: the parameter really animated.
    expect(centres[0]![0]).toBeGreaterThan(200);
    expect(centres[0]![1]).toBeLessThan(10);
    expect(centres[2]![1]).toBeGreaterThan(200);
    expect(centres[2]![0]).toBeLessThan(10);
    expect(centres[1]![0]).toBeGreaterThan(20);
    expect(centres[1]![1]).toBeGreaterThan(20);
  });

  it('a time-driven graph ramps with the frame, identically in preview and export', async () => {
    const doc = projectWithGraph(timeGraph(), 'graph-1', { width: 48, height: 27 });
    const source = createAppFrameSource(doc, { renderer });
    const cache = createGraphFrameCache();
    const reds: number[] = [];
    for (const frame of [0, 20, 40]) {
      const previewEval = evaluateFrame(doc, frame, { graphFrame: createGraphFrameRenderer(doc, cache) });
      if (!previewEval.ok) throw new Error(previewEval.detail);
      const preview = renderComposition(previewEval.frame);
      const exported = renderComposition(await source.evaluateFrame(frame));
      expect(Buffer.from(exported.data).equals(Buffer.from(preview.data)), `frame ${String(frame)}`).toBe(true);
      reds.push(centre(preview.data, preview.width, preview.height)[0]!);
    }
    expect(reds[1]!).toBeGreaterThan(reds[0]!);
    expect(reds[2]!).toBeGreaterThan(reds[1]!);
  });

  it('caches by signature: a still graph runs once across the timeline, a timed one per frame', () => {
    const still = projectWithGraph(solidGraph(), 'graph-1', { width: 48, height: 27 });
    const stillCache = createGraphFrameCache();
    for (let f = 0; f < 6; f += 1) evaluateFrame(still, f, { graphFrame: createGraphFrameRenderer(still, stillCache) });
    expect(stillCache.executed).toHaveLength(1);

    const timed = projectWithGraph(timeGraph(), 'graph-1', { width: 48, height: 27 });
    const timedCache = createGraphFrameCache();
    for (let f = 0; f < 6; f += 1) evaluateFrame(timed, f, { graphFrame: createGraphFrameRenderer(timed, timedCache) });
    expect(timedCache.executed).toHaveLength(6);
    // Revisiting a frame is a hit, not a re-execution.
    evaluateFrame(timed, 3, { graphFrame: createGraphFrameRenderer(timed, timedCache) });
    expect(timedCache.executed).toHaveLength(6);
  });

  it('the cache is bounded', () => {
    const timed = projectWithGraph(timeGraph(), 'graph-1', { width: 48, height: 27 });
    const cache = createGraphFrameCache(4);
    for (let f = 0; f < 10; f += 1) evaluateFrame(timed, f, { graphFrame: createGraphFrameRenderer(timed, cache) });
    expect(cache.entries.size).toBe(4);
  });
});
