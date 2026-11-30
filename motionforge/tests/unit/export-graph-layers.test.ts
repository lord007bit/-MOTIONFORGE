/**
 * R2.1 / BUG-01 — graph layers in export — and BUG-14 — evaluator skip reasons in export.
 *
 * Before R2 the export frame source supplied only decoded image pixels, so every layer driven by a
 * graph evaluated to "This layer uses a graph that produced no image" and exported as nothing. And
 * because `createDocumentFrameSource.renderFrame` read `skipped` off the `EvaluatedFrame` (which has
 * no such field), that reason never reached the export queue either: the layer vanished under a
 * `Done`. These tests drive the app's real frame source with a fake renderer.
 */
import { describe, expect, it } from 'vitest';
import { createDocumentFrameSource, type RgbaImage } from '@mf/export';
import type { ImageNode } from '@mf/ir';
import { createAppFrameSource } from '../../apps/motionforge/src/app/export-runtime.js';
import type { RendererClient } from '../../apps/motionforge/src/renderer/RendererClient.js';
import { evaluateGraphPixels, graphAssetId } from '../../apps/motionforge/src/renderer/graph-pixels.js';
import { graphLink, graphNode, projectWithGraph, solidGraph } from '../support/graph-docs.js';

/** A renderer that returns an opaque grey buffer of the requested size. */
const fakeRenderer = {
  rasterise: (_plan: unknown, width: number, height: number) =>
    Promise.resolve({ ok: true, pixels: new Uint8Array(width * height * 4).fill(128), width, height, imageIssues: [] }),
} as unknown as RendererClient;

const graphImage = (nodes: readonly { kind: string }[]): ImageNode | undefined =>
  nodes.find((n): n is ImageNode => n.kind === 'image' && (n as ImageNode).assetId.startsWith('graph:'));

describe('graph layers in export (BUG-01)', () => {
  it('evaluates the graph and hands its pixels to the exported frame', async () => {
    const doc = projectWithGraph(solidGraph());
    const source = createAppFrameSource(doc, { renderer: fakeRenderer });
    const frame = await source.evaluateFrame(0);
    const image = graphImage(frame.nodes);
    expect(image, 'the graph layer must be in the exported frame').toBeDefined();
    expect(image!.assetId).toBe(graphAssetId('graph-1'));
    // Same pixels the preview publishes — one module, two callers.
    const preview = evaluateGraphPixels(doc, new Map()).pixels.get(graphAssetId('graph-1'))!;
    expect(image!.width).toBe(preview.width);
    expect(Buffer.from(image!.pixels).equals(Buffer.from(preview.data))).toBe(true);
    const rendered = await source.renderFrame(0);
    expect(rendered.skipped).toEqual([]);
  });

  it('keeps decoded images alongside graph pixels', async () => {
    const doc = projectWithGraph(solidGraph());
    const photo = { width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]) };
    const source = createAppFrameSource(doc, { renderer: fakeRenderer, imagePixels: new Map([['asset-x', photo]]) });
    const frame = await source.evaluateFrame(0);
    expect(graphImage(frame.nodes)).toBeDefined();
  });

  it('reports the same reason as the preview when a graph cannot run', async () => {
    const graph = {
      ...solidGraph(),
      nodes: [graphNode('layer', 'input.layer'), graphNode('out', 'output.result')],
      connections: [graphLink('c1', 'layer', 'out')],
    } as typeof solidGraph extends () => infer G ? G : never;
    const doc = projectWithGraph(graph);
    const previewReason = evaluateGraphPixels(doc, new Map()).skipped.get('graph-1');
    expect(previewReason).toMatch(/Layer Input/);
    const source = createAppFrameSource(doc, { renderer: fakeRenderer });
    const rendered = await source.renderFrame(0);
    expect(rendered.skipped.map((s) => s.reason)).toContain(previewReason);
  });
});

describe('evaluator skip reasons reach the export (BUG-14)', () => {
  it('carries a skipped layer from the evaluator into the rendered frame', async () => {
    const doc = projectWithGraph(null, 'graph-missing');
    const rasterise = (_f: unknown, size: { width: number; height: number }): RgbaImage => ({
      width: size.width, height: size.height, data: new Uint8ClampedArray(size.width * size.height * 4),
    });
    const source = createDocumentFrameSource({ document: doc, rasterise });
    const rendered = await source.renderFrame(0);
    const layerId = doc.compositions[0]!.layers[0]!.id as string;
    expect(rendered.skipped.some((s) => s.layerId === layerId && s.reason.length > 0)).toBe(true);
  });

  it('reports the skips of the second pass, not the first, when prepare supplies inputs', async () => {
    const doc = projectWithGraph(solidGraph());
    const pixels = evaluateGraphPixels(doc, new Map()).pixels;
    const rasterise = (_f: unknown, size: { width: number; height: number }): RgbaImage => ({
      width: size.width, height: size.height, data: new Uint8ClampedArray(size.width * size.height * 4),
    });
    const source = createDocumentFrameSource({ document: doc, rasterise, prepare: () => ({ imagePixels: pixels }) });
    const rendered = await source.renderFrame(0);
    expect(rendered.skipped).toEqual([]);
  });
});
