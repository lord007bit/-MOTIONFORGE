/**
 * Schema v3 → v4: graph-layer placement (R2.2 / BUG-02).
 *
 * v3 composited a graph layer's output full-frame at identity and ignored its transform, parent and
 * transform keyframes. v4 lets the transform place the output. The migration must make every v3
 * project render exactly as before, which for a graph layer means "identity placement, full frame".
 */
import { describe, expect, it } from 'vitest';
import { addLayer, deserializeProject, type ProjectDocument } from '@mf/doc';
import { createIdSource } from '@mf/core';
import { evaluateFrame } from '@mf/eval';
import { evaluateGraphPixels } from '../../apps/motionforge/src/renderer/graph-pixels.js';
import { attachGraph } from '../../apps/motionforge/src/features/graph/document-graphs.js';
import { projectWithGraph, solidGraph } from '../support/graph-docs.js';

const moved = { x: 120, y: 100, scaleX: 2, scaleY: 1.5, rotationDeg: 30, opacity: 0.5 };

/** A v3 file: a graph layer with a non-identity transform and transform keyframes. */
function v3File(): string {
  const ids = createIdSource();
  let doc = projectWithGraph(solidGraph());
  doc = addLayer(doc, { ids, name: 'Other', kind: 'solid' });
  const [graphLayer, other] = doc.compositions[0]!.layers;
  const layers = [
    {
      ...graphLayer!,
      transform: { ...graphLayer!.transform, ...moved },
    },
    {
      ...other!,
      transform: { ...other!.transform, x: 300, y: 40 },
    },
  ];
  const keys = [
    { frame: 0, value: 0, interpolation: 'linear' },
    { frame: 10, value: 50, interpolation: 'linear' },
  ];
  const tracks = [
    { layerId: graphLayer!.id, property: 'transform.x', keys },
    { layerId: graphLayer!.id, property: 'transform.opacity', keys: [{ frame: 0, value: 1, interpolation: 'linear' }, { frame: 10, value: 0.2, interpolation: 'linear' }] },
    { layerId: other!.id, property: 'transform.y', keys },
  ];
  const v3 = { ...doc, schemaVersion: 3, compositions: [{ ...doc.compositions[0]!, layers, tracks }] };
  return JSON.stringify(v3);
}

function load(text: string): ProjectDocument {
  const result = deserializeProject(text);
  if (!result.ok) throw new Error(result.error.message);
  return result.document;
}

describe('schema v3 → v4 migration (graph-layer placement)', () => {
  it('resets the inert placement of a graph layer and reports the step', () => {
    const result = deserializeProject(v3File());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.migrated.some((m) => m.includes('schema v4'))).toBe(true);
    const [graphLayer, other] = result.document.compositions[0]!.layers;
    expect(graphLayer!.transform).toEqual({ x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 0.5 });
    // A layer without a graph is never touched.
    expect(other!.transform.x).toBe(300);
  });

  it('keeps opacity keyframes and drops only the transform keyframes that never applied', () => {
    const doc = load(v3File());
    const [graphLayer, other] = doc.compositions[0]!.layers;
    const tracks = doc.compositions[0]!.tracks ?? [];
    const of = (id: string) => tracks.filter((t) => t.layerId === id).map((t) => t.property).sort();
    expect(of(graphLayer!.id)).toEqual(['transform.opacity']);
    expect(of(other!.id)).toEqual(['transform.y']);
  });

  it('renders a migrated project exactly as v3 did: identity placement, full frame', () => {
    const doc = load(v3File());
    const pixels = evaluateGraphPixels(doc, new Map()).pixels;
    for (const frame of [0, 5, 10]) {
      const result = evaluateFrame(doc, frame, { imagePixels: pixels });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const node = result.frame.nodes.find((n) => n.kind === 'image') as { transform: { m: readonly number[] }; rect: { x: number; y: number; width: number; height: number } };
      expect(node.transform.m).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
      expect(node.rect).toEqual({ x: 0, y: 0, width: doc.compositions[0]!.settings.width, height: doc.compositions[0]!.settings.height });
    }
  });

  it('is a no-op for a v3 project without graphs', () => {
    const ids = createIdSource();
    const plain = addLayer(projectWithGraph(null), { ids, name: 'S', kind: 'solid' });
    const noGraph = {
      ...plain,
      graphs: [],
      compositions: plain.compositions.map((c) => ({ ...c, layers: c.layers.map(({ graphId: _g, ...l }) => l) })),
    };
    const doc = load(JSON.stringify({ ...noGraph, schemaVersion: 3 }));
    expect(doc.compositions[0]!.layers.map((l) => l.transform)).toEqual(noGraph.compositions[0]!.layers.map((l) => l.transform));
  });
});

describe('attaching a graph', () => {
  it('starts the output full-frame by resetting placement in the same edit', () => {
    const ids = createIdSource();
    const base = addLayer(projectWithGraph(null), { ids, name: 'S', kind: 'solid', transform: { x: 120, y: 100, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 0.8 } });
    const layer = base.compositions[0]!.layers[1]!;
    const next = attachGraph(base, layer.id as string, 'graph-new', 'G');
    const attached = next.compositions[0]!.layers[1]!;
    expect(attached.graphId).toBe('graph-new');
    expect(attached.transform).toEqual({ x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 0.8 });
  });
});
