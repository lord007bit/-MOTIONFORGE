/**
 * Linear scalar surface: the reference's working buffer.
 *
 * ## Why not write straight into the 8-bit output
 *
 * A renderer that quantises after every node cannot composite in linear light:
 * the backdrop has already been encoded, so a partially transparent layer blends
 * against a gamma-encoded value and the result is the classic "too dark"
 * compositing error. `docs/specs/color-management.md` §3 requires the working
 * buffer to be linear, unclamped between passes and finite throughout.
 *
 * Three parallel `Float64Array`s rather than one interleaved array: the blur and
 * the mask evaluator walk one channel at a time, and interleaving turns a
 * sequential scan into a strided one for no benefit at these sizes.
 *
 * `Float64Array` and not `Float32Array`: the reference is the oracle, so it must
 * not introduce rounding error of its own. Storing in float32 loses ~1 LSB on
 * sRGB round-trips (0.1 encodes to 26 in float64 and 25 in float32 for one
 * measured colour), which would make "the composition path renders an opaque frame
 * identically to the Stage 2 path" false for reasons that have nothing to do with
 * compositing. The GPU's own intermediates are `rgba16float` — coarser still, and
 * that coarseness is part of the documented GPU tolerance rather than something
 * the oracle should imitate.
 *
 * ## Premultiplication
 *
 * Values are **premultiplied linear**. That is the same convention the GPU holds
 * in its `rgba16float` intermediates, which is what lets the two paths be compared
 * without a conversion step that could itself be wrong.
 */
import type { LinearRgba } from '@mf/ir';

export interface LinearSurface {
  readonly width: number;
  readonly height: number;
  /** Premultiplied linear channels, row-major, `width * height` entries each. */
  readonly r: Float64Array;
  readonly g: Float64Array;
  readonly b: Float64Array;
  readonly a: Float64Array;
}

export function createSurface(width: number, height: number, fill?: LinearRgba): LinearSurface {
  const n = width * height;
  const r = new Float64Array(n);
  const g = new Float64Array(n);
  const b = new Float64Array(n);
  const a = new Float64Array(n);
  if (fill) {
    // The fill is a straight (un-premultiplied) colour; premultiply once here.
    const alpha = clamp(fill.a);
    const pr = fill.r * alpha;
    const pg = fill.g * alpha;
    const pb = fill.b * alpha;
    r.fill(pr);
    g.fill(pg);
    b.fill(pb);
    a.fill(alpha);
  }
  return { width, height, r, g, b, a };
}

export function cloneSurface(s: LinearSurface): LinearSurface {
  return {
    width: s.width,
    height: s.height,
    r: s.r.slice(),
    g: s.g.slice(),
    b: s.b.slice(),
    a: s.a.slice(),
  };
}

/** Fresh, fully transparent surface of the same geometry. */
export function emptyLike(s: LinearSurface): LinearSurface {
  return createSurface(s.width, s.height);
}

/** Straight-alpha form of one pixel, for code that needs un-premultiplied colour. */
export function pixelStraightAt(s: LinearSurface, x: number, y: number): LinearRgba {
  const i = y * s.width + x;
  const a = s.a[i]!;
  if (a <= 1e-9) return { r: 0, g: 0, b: 0, a: 0 };
  return { r: s.r[i]! / a, g: s.g[i]! / a, b: s.b[i]! / a, a };
}

const clamp = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Replace non-finite values with zero, in place.
 *
 * Called after every effect. A single NaN — from a degenerate kernel, a division
 * by a collapsed parameter — spreads through every subsequent pixel that samples
 * it and turns the whole frame into a black or white rectangle with no clue where
 * it came from. Trapping it at the pass boundary keeps the damage local and keeps
 * the "always finite" promise in the colour spec honest.
 */
export function sanitise(s: LinearSurface): number {
  let repaired = 0;
  for (const channel of [s.r, s.g, s.b, s.a]) {
    for (let i = 0; i < channel.length; i += 1) {
      if (!Number.isFinite(channel[i]!)) {
        channel[i] = 0;
        repaired += 1;
      }
    }
  }
  return repaired;
}

/** IEEE binary16 round-to-nearest, ties-to-even; independent numeric storage oracle.
 * Used only when explicitly modelling GPU render-attachment stores, not simulation state. */
export function roundBinary16(value: number): number {
  if (!Number.isFinite(value) || value === 0) return value;
  const sign = Math.sign(value), absolute = Math.abs(value);
  if (absolute >= 65520) return sign * Infinity;
  const step = 2 ** Math.max(-24, Math.floor(Math.log2(absolute)) - 10);
  const scaled = absolute / step, low = Math.floor(scaled), fraction = scaled - low;
  const rounded = fraction > .5 || (fraction === .5 && low % 2 !== 0) ? low + 1 : low;
  return sign * rounded * step;
}
export function storeBinary16(surface: LinearSurface): void {
  for (const channel of [surface.r,surface.g,surface.b,surface.a]) {
    for (let i=0;i<channel.length;i++) channel[i] = roundBinary16(channel[i]!);
  }
}
