/**
 * R2 acceptance (J3, unit half): a graph that uses **every node category the CPU evaluator
 * supports** — source, value, transform, colour, filter, composite, output — renders identically
 * through the preview path and through the export frame source.
 *
 * Both are rendered with the reference CPU renderer (`@mf/render-ref`), so the comparison is exact:
 * tolerance 0. The browser half (GPU preview screenshot vs decoded PNG, tolerance ±6/channel) is
 * `tests/e2e/journeys.spec.ts` › J3. `input.layer` is excluded on purpose: graphs that read other
 * layers are skipped in preview by design until R5 (GAP-06).
 */
import { describe, expect, it } from 'vitest';
import type { NodeGraph } from '@mf/doc';
import { DEFAULT_GRAPH_SETTINGS } from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import type { EvaluatedFrame } from '@mf/ir';
import { renderComposition } from '@mf/render-ref';
import { createAppFrameSource } from '../../apps/motionforge/src/app/export-runtime.js';
import type { RendererClient } from '../../apps/motionforge/src/renderer/RendererClient.js';
import { evaluateGraphPixels } from '../../apps/motionforge/src/renderer/graph-pixels.js';
import { graphLink as link, graphNode as node, projectWithGraph } from '../support/graph-docs.js';

const everyCategory: NodeGraph = {
  id: 'graph-1',
  name: 'Every CPU category',
  version: 1,
  settings: DEFAULT_GRAPH_SETTINGS,
  nodes: [
    node('grad', 'source.gradient'),
    node('noise', 'source.noise'),
    node('solid', 'source.solid', { color: [0.1, 0.9, 0.2, 0.6] }),
    node('k', 'value.constant', { value: 0.5 }),
    node('math', 'value.math', { operation: 'add', b: 0.75 }),
    node('scale', 'transform.scale', { scale: 0.8 }),
    node('flip', 'transform.flip'),
    node('levels', 'colour.levels'),
    node('hs', 'colour.hue-saturation'),
    node('tint', 'colour.tint'),
    node('gain', 'colour.gain'),
    node('invert', 'colour.invert'),
    node('blur', 'filter.blur', { radius: 3 }),
    node('dblur', 'filter.directional-blur'),
    node('thresh', 'filter.threshold'),
    node('over', 'composite.over'),
    node('blend', 'composite.blend', { mode: 'screen' }),
    node('mask', 'composite.mask'),
    node('out', 'output.result'),
  ],
  connections: [
    link('c1', 'grad', 'scale'),
    link('c2', 'scale', 'flip'),
    link('c3', 'flip', 'levels'),
    link('c4', 'levels', 'hs'),
    link('c5', 'hs', 'tint'),
    link('c6', 'tint', 'gain'),
    link('c7', 'k', 'math', 'a'),
    link('c8', 'math', 'gain', 'gain'),
    link('c9', 'gain', 'blur'),
    link('c10', 'blur', 'dblur'),
    link('c11', 'dblur', 'over', 'a'),
    link('c12', 'solid', 'over', 'b'),
    link('c13', 'noise', 'invert'),
    link('c14', 'invert', 'thresh'),
    link('c15', 'over', 'blend', 'a'),
    link('c16', 'thresh', 'blend', 'b'),
    link('c17', 'blend', 'mask', 'a'),
    link('c18', 'grad', 'mask', 'b'),
    link('c19', 'mask', 'out'),
  ],
  outputNodeId: 'out',
} as unknown as NodeGraph;

const renderer = {} as unknown as RendererClient; // never asked to rasterise: we render on the CPU

function distinctColours(data: Uint8Array | Uint8ClampedArray): number {
  const seen = new Set<number>();
  for (let i = 0; i < data.length; i += 4) seen.add((data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!);
  return seen.size;
}

describe('graph output: preview and export agree for every CPU node category (J3)', () => {
  it('renders byte-identical frames through both paths', async () => {
    const doc = projectWithGraph(everyCategory, 'graph-1', { width: 192, height: 108 });

    const graphs = evaluateGraphPixels(doc, new Map());
    expect([...graphs.skipped.values()], 'the graph must run in the CPU evaluator').toEqual([]);
    const categories = new Set(everyCategory.nodes.map((n) => n.type.split('.')[0]));
    expect([...categories].sort()).toEqual(['colour', 'composite', 'filter', 'output', 'source', 'transform', 'value']);

    const previewEval = evaluateFrame(doc, 0, { imagePixels: graphs.pixels });
    if (!previewEval.ok) throw new Error(previewEval.detail);
    expect(previewEval.skipped).toEqual([]);
    const preview = renderComposition(previewEval.frame);

    const exportFrame: EvaluatedFrame = await createAppFrameSource(doc, { renderer }).evaluateFrame(0);
    const exported = renderComposition(exportFrame);

    expect(exported.width).toBe(preview.width);
    expect(distinctColours(preview.data), 'the graph must produce a non-trivial image').toBeGreaterThan(8);
    expect(Buffer.from(exported.data).equals(Buffer.from(preview.data))).toBe(true);
  });
});
