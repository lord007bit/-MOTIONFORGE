/**
 * BUG-18 (found by the R2 J3 WebM decode-back): the encoder received RGBA frames, which Chromium
 * converts with BT.601, while decoders read VP8/VP9 as BT.709 — pure green came back as
 * (0, 215, 1). The export now converts to BT.709 limited-range I420 itself.
 *
 * The browser half (encode → decode → compare, in Chromium) is the J3 WebM test in
 * `tests/e2e/journeys.spec.ts`. These tests pin the arithmetic.
 */
import { describe, expect, it } from 'vitest';
import { BT709_LIMITED, rgbaToI420Bt709 } from '@mf/export';

const solid = (w: number, h: number, rgb: readonly [number, number, number]) => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < d.length; i += 4) d.set([...rgb, 255], i);
  return d;
};

const yuvOf = (rgb: readonly [number, number, number]) => {
  const p = rgbaToI420Bt709(solid(2, 2, rgb), 2, 2);
  return [p.data[0], p.data[4], p.data[5]];
};

/** What a decoder does with a BT.709 limited-range sample. */
function decode709(y: number, u: number, v: number): number[] {
  const yy = (y - 16) / 219;
  const cb = (u - 128) / 224;
  const cr = (v - 128) / 224;
  const r = yy + 1.5748 * cr;
  const g = yy - 0.1873 * cb - 0.4681 * cr;
  const b = yy + 1.8556 * cb;
  return [r, g, b].map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255));
}

describe('RGBA → I420, BT.709 limited range (BUG-18)', () => {
  it('matches the BT.709 reference values for black, white and the primaries', () => {
    expect(yuvOf([0, 0, 0])).toEqual([16, 128, 128]);
    expect(yuvOf([255, 255, 255])).toEqual([235, 128, 128]);
    expect(yuvOf([0, 255, 0])).toEqual([173, 42, 26]);
    expect(yuvOf([255, 0, 0])).toEqual([63, 102, 240]);
    expect(yuvOf([0, 0, 255])).toEqual([32, 240, 118]);
  });

  it('round-trips through a BT.709 decoder within 2 levels for a spread of colours', () => {
    for (const rgb of [[0, 255, 0], [255, 0, 0], [0, 0, 255], [255, 200, 0], [12, 34, 56], [200, 30, 180], [128, 128, 128]] as const) {
      const [y, u, v] = yuvOf(rgb);
      const back = decode709(y!, u!, v!);
      for (let c = 0; c < 3; c += 1) expect(Math.abs(back[c]! - rgb[c]!), `${String(rgb)} → ${String(back)}`).toBeLessThanOrEqual(2);
    }
  });

  it('averages chroma over each 2×2 block and handles odd sizes', () => {
    const w = 3;
    const h = 3;
    const p = rgbaToI420Bt709(solid(w, h, [255, 255, 255]), w, h);
    expect(p.chromaWidth).toBe(2);
    expect(p.chromaHeight).toBe(2);
    expect(p.data.length).toBe(9 + 2 * 4);
    expect([...p.data.subarray(0, 9)].every((y) => y === 235)).toBe(true);
    expect([...p.data.subarray(9)].every((c) => c === 128)).toBe(true);
  });

  it('is tagged with the colour space it was converted in', () => {
    expect(BT709_LIMITED).toEqual({ matrix: 'bt709', primaries: 'bt709', transfer: 'bt709', fullRange: false });
  });
});
