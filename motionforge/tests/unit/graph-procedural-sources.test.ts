/**
 * BUG-15 (found by the R2 J3 parity test): the CPU graph executor painted `source.gradient` as its
 * end colour and `source.noise` as flat white, because `rasterDraw` ignores draw geometry and ids.
 * Graphs are evaluated on the CPU only, so this was the picture in the preview *and* every export.
 */
import { describe, expect, it } from 'vitest';
import type { NodeGraph } from '@mf/doc';
import { DEFAULT_GRAPH_SETTINGS } from '@mf/doc';
import { evaluateGraphPixels } from '../../apps/motionforge/src/renderer/graph-pixels.js';
import { graphLink, graphNode, projectWithGraph } from '../support/graph-docs.js';

function pixelsOf(type: string, params: Record<string, unknown>) {
  const graph = {
    id: 'graph-1', name: 'Source', version: 1, settings: DEFAULT_GRAPH_SETTINGS,
    nodes: [graphNode('src', type, params), graphNode('out', 'output.result')],
    connections: [graphLink('c1', 'src', 'out')],
    outputNodeId: 'out',
  } as unknown as NodeGraph;
  const result = evaluateGraphPixels(projectWithGraph(graph, 'graph-1', { width: 160, height: 90 }), new Map());
  expect([...result.skipped.values()]).toEqual([]);
  const px = [...result.pixels.values()][0]!;
  const at = (fx: number, fy: number) => {
    const x = Math.round(fx * (px.width - 1));
    const y = Math.round(fy * (px.height - 1));
    const o = (y * px.width + x) * 4;
    return Array.from(px.data.slice(o, o + 4));
  };
  return { px, at };
}

describe('procedural graph sources render on the CPU (BUG-15)', () => {
  it('a 0° gradient runs from its start colour on the left to its end colour on the right', () => {
    const { at } = pixelsOf('source.gradient', { colorA: [1, 0, 0, 1], colorB: [0, 0, 1, 1], angleDeg: 0 });
    const left = at(0, 0.5);
    const right = at(1, 0.5);
    const mid = at(0.5, 0.5);
    expect(left[0]).toBeGreaterThan(240);
    expect(left[2]).toBeLessThan(15);
    expect(right[2]).toBeGreaterThan(240);
    expect(right[0]).toBeLessThan(15);
    expect(mid[0]).toBeGreaterThan(40);
    expect(mid[2]).toBeGreaterThan(40);
    // 0° is horizontal: the top and bottom of a column agree.
    expect(at(0.25, 0)).toEqual(at(0.25, 1));
  });

  it('a 90° gradient varies vertically, not horizontally', () => {
    const { at } = pixelsOf('source.gradient', { colorA: [0, 0, 0, 1], colorB: [1, 1, 1, 1], angleDeg: 90 });
    expect(at(0, 0.3)).toEqual(at(1, 0.3));
    expect(Math.abs(at(0.5, 0)[0]! - at(0.5, 1)[0]!)).toBeGreaterThan(200);
  });

  it('noise is varied, deterministic per seed, and different across seeds', () => {
    const count = (data: Uint8ClampedArray) => {
      const seen = new Set<number>();
      for (let i = 0; i < data.length; i += 4) seen.add(data[i]!);
      return seen.size;
    };
    const a = pixelsOf('source.noise', { seed: 7, scale: 8, monochrome: true }).px;
    const again = pixelsOf('source.noise', { seed: 7, scale: 8, monochrome: true }).px;
    const other = pixelsOf('source.noise', { seed: 8, scale: 8, monochrome: true }).px;
    expect(count(a.data)).toBeGreaterThan(64);
    expect(Buffer.from(a.data).equals(Buffer.from(again.data))).toBe(true);
    expect(Buffer.from(a.data).equals(Buffer.from(other.data))).toBe(false);
    // Monochrome means grey.
    for (let i = 0; i < a.data.length; i += 4 * 97) {
      expect(a.data[i + 1]).toBe(a.data[i]);
      expect(a.data[i + 2]).toBe(a.data[i]);
    }
  });

  it('colour noise has independent channels', () => {
    const { px } = pixelsOf('source.noise', { seed: 3, scale: 8, monochrome: false });
    let differs = 0;
    for (let i = 0; i < px.data.length; i += 4) if (px.data[i] !== px.data[i + 1]) differs += 1;
    expect(differs).toBeGreaterThan(px.data.length / 8);
  });
});
