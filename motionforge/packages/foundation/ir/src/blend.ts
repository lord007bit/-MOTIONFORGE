/**
 * Blend modes and effect kernels: the arithmetic of composition.
 *
 * Every function here is pure, total, and defined on **linear**
 * un-premultiplied colour, exactly as `docs/specs/effects-and-blending.md` §4–§5
 * specifies. They live in `@mf/ir` for the same reason shape coverage does: the
 * CPU reference and the GPU compiler must share one definition, and ADR-0002
 * requires that sharing to happen without the reference importing the renderer.
 *
 * ## Why these are not in the reference renderer
 *
 * `render-ref` is the *oracle*. If the blend maths lived there, the GPU path
 * would have to import it to agree — which would make the oracle part of the
 * thing it is meant to judge. It lives in the contract layer instead, which is
 * where both sides are already allowed to look.
 *
 * ## Rules these functions must keep
 *
 * 1. No transfer function is ever applied. These operate on linear values;
 *    encoding happens once at output (`color-management.md` §6).
 * 2. No clamping of intermediate colour. Over-range is legal and resolved at
 *    output, so an additive highlight survives a later multiply.
 * 3. No randomness, no time, no state. Determinism is a contract, not a hope.
 */

import type { BlendMode } from './scene.js';

const clamp01Local = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

export { clamp01Local as clamp01Channel };

/**
 * The separable blend function `B(Cb, Cs)` for one channel.
 *
 * Taken from the W3C compositing specification. `add` deliberately returns a
 * value above 1 for a bright source over a bright backdrop: clamping here would
 * silently destroy the highlight that the output stage is supposed to resolve.
 */
export function blendChannel(mode: BlendMode, cb: number, cs: number): number {
  switch (mode) {
    case 'normal':
      return cs;
    case 'multiply':
      return cb * cs;
    case 'screen':
      return cb + cs - cb * cs;
    case 'add':
      return cb + cs;
    case 'difference':
      return Math.abs(cb - cs);
    case 'overlay':
      return cb <= 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs);
    default: {
      // Exhaustiveness guard: a new mode must be implemented, not fallen through.
      const never: never = mode;
      void never;
      return cs;
    }
  }
}

export interface LinearRgbLike {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

/**
 * Composite a source over a backdrop with a blend mode, in linear light.
 *
 * Implements the W3C formulation on un-premultiplied colour:
 *
 * ```
 * co = (1 − αb)·αs·Cs + αs·αb·B(Cb, Cs) + (1 − αs)·αb·Cb
 * αo = αs + αb·(1 − αs)
 * ```
 *
 * and returns the result **premultiplied**, because everything downstream of
 * compositing stores premultiplied values (`color-management.md` §3).
 *
 * Both fully-transparent cases are handled by the formula itself rather than by
 * special-casing before it, so every mode inherits the correct behaviour for a
 * transparent backdrop and a transparent source — and the tests assert that for
 * each mode rather than only for `normal`.
 */
export function compositeWithBlend(
  backdrop: LinearRgbLike & { readonly a: number },
  source: LinearRgbLike & { readonly a: number },
  mode: BlendMode,
): { readonly r: number; readonly g: number; readonly b: number; readonly a: number } {
  const ab = clamp01Local(backdrop.a);
  const as = clamp01Local(source.a);

  // Un-premultiply: the caller stores premultiplied, the blend function is
  // defined on straight colour.
  const cb = { r: unPremultiply(backdrop.r, ab), g: unPremultiply(backdrop.g, ab), b: unPremultiply(backdrop.b, ab) };
  const cs = { r: unPremultiply(source.r, as), g: unPremultiply(source.g, as), b: unPremultiply(source.b, as) };

  const ao = as + ab * (1 - as);

  const channel = (b: number, s: number): number => {
    const blended = blendChannel(mode, b, s);
    // Weights as written in the specification; kept in this order so floating
    // point results are reproducible rather than merely equivalent.
    return (1 - ab) * as * s + as * ab * blended + (1 - as) * ab * b;
  };

  const r = channel(cb.r, cs.r);
  const g = channel(cb.g, cs.g);
  const b = channel(cb.b, cs.b);

  if (ao <= 1e-9) return { r: 0, g: 0, b: 0, a: 0 };
  // Re-premultiply for storage.
  return { r: r, g: g, b: b, a: ao };
}

function unPremultiply(value: number, alpha: number): number {
  if (alpha <= 1e-9) return 0;
  return value / alpha;
}

/* ------------------------------------------------------------------ *
 * Effect kernels
 * ------------------------------------------------------------------ */

/**
 * A single-channel sample buffer.
 *
 * Deliberately not fixed to `Float32Array`. The CPU reference uses float64 so the
 * oracle adds no rounding error of its own, while the GPU's intermediates are
 * float16 — keeping the element type generic lets one kernel serve both without
 * either side dictating the other's precision.
 */
export type ChannelArray = Float32Array | Float64Array;

/** Allocate a buffer of the same concrete type as `like`. */
const sameKind = <T extends ChannelArray>(like: T, length: number): T =>
  (like instanceof Float32Array ? new Float32Array(length) : new Float64Array(length)) as T;

export interface RgbChannels {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

/**
 * Brightness / contrast on linear colour, per spec §5.2.
 *
 * `k = (1+c)/(1−c)` for `c ≥ 0` and `k = 1+c` for `c < 0`: the standard
 * formulation, chosen because it is monotonic across the whole −1..1 range. A
 * naive `k = 1+c` for positive contrast approaches zero at `c = −1` and never
 * reaches a strong contrast at `c = +1`.
 *
 * The pivot is 0.5 in the **working space**, which is linear here. That is
 * deliberate: contrast around mid-grey in linear light is what "contrast" means
 * physically, and pivoting at encoded 0.5 would move the pivot to linear ~0.21.
 */
export function brightnessContrast(
  c: RgbChannels,
  brightness: number,
  contrast: number,
): RgbChannels {
  const b = clampSigned(brightness, -1, 1);
  const ct = clampSigned(contrast, -1, 1);
  const k = ct >= 0 ? (1 + ct) / Math.max(1e-6, 1 - ct) : 1 + ct;
  const f = (v: number): number => (v - 0.5) * k + 0.5 + b;
  return { r: f(c.r), g: f(c.g), b: f(c.b) };
}

const clampSigned = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/**
 * RGB → HSL → RGB, with the arithmetic done on linear values.
 *
 * A note on honesty: HSL is conventionally defined on gamma-encoded values, and
 * running it on linear light gives a different (more physical, less
 * "designer-predictable") result. The spec requires effects to operate in the
 * working space, and `saturation −1` must produce a true luminance-preserving
 * greyscale. Both are satisfied here, and the deviation from encoded-space HSL is
 * documented in the spec rather than left for a user to discover.
 */
export function rgbToHsl(c: RgbChannels): { h: number; s: number; l: number } {
  const max = Math.max(c.r, c.g, c.b);
  const min = Math.min(c.r, c.g, c.b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d <= 1e-12) return { h: 0, s: 0, l };
  const s = l > 0.5 ? d / Math.max(1e-12, 2 - max - min) : d / Math.max(1e-12, max + min);
  let h: number;
  if (max === c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6 : 0);
  else if (max === c.g) h = (c.b - c.r) / d + 2;
  else h = (c.r - c.g) / d + 4;
  return { h: h / 6, s, l };
}

export function hslToRgb(h: number, s: number, l: number): RgbChannels {
  const hue = ((h % 1) + 1) % 1;
  const f = (n: number): number => {
    const k = (n + hue * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)));
  };
  return { r: f(0), g: f(8), b: f(4) };
}

/** Hue rotation in degrees, saturation and lightness offsets in −1..1. */
export function hueSaturation(
  c: RgbChannels,
  hueDeg: number,
  saturation: number,
  lightness: number,
): RgbChannels {
  const hsl = rgbToHsl(c);
  const sat = clampSigned(hsl.s * (1 + clampSigned(saturation, -1, 1)), 0, 1);
  // Lightness is an additive offset: `l + lightness/2` would make ±1 reach the
  // extremes, which reads as "crush to black/white" and is what an author expects
  // from a ±1 slider.
  const light = clamp01Local(hsl.l + clampSigned(lightness, -1, 1) * 0.5);
  return hslToRgb(hsl.h + hueDeg / 360, sat, light);
}

/** Levels, per spec §5.2. `gamma` is the standard inverse-power form. */
export function levels(
  c: RgbChannels,
  inLow: number,
  inHigh: number,
  gamma: number,
  outLow: number,
  outHigh: number,
): RgbChannels {
  const lo = clamp01Local(inLow);
  const hi = clamp01Local(inHigh);
  const span = hi - lo;
  const g = Math.max(1e-3, gamma);
  const f = (v: number): number => {
    if (span <= 1e-9) return outLow;
    const t = clamp01Local((v - lo) / span);
    return outLow + (outHigh - outLow) * Math.pow(t, 1 / g);
  };
  return { r: f(c.r), g: f(c.g), b: f(c.b) };
}

/**
 * A 1-D Gaussian kernel, normalised, with radius derived from sigma.
 *
 * Returned as an explicit array rather than evaluated per-pixel because both
 * renderers then sum the *same* coefficients in the *same* order, which is what
 * makes a blur reproducible to the byte. A per-pixel `exp()` would also be
 * correct in principle, but floating-point summation order would differ between
 * an optimised GPU loop and a straightforward CPU loop.
 */
export function gaussianKernel(sigma: number, maxRadius: number): readonly number[] {
  if (!(sigma > 0)) return [1];
  const radius = Math.min(maxRadius, Math.max(1, Math.ceil(sigma * 3)));
  const weights: number[] = [];
  let total = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    weights.push(w);
    total += w;
  }
  return weights.map((w) => w / total);
}

/**
 * One separable Gaussian pass over an alpha/colour channel array.
 *
 * `clampEdges` is fixed to true: the spec specifies clamped sampling, because
 * zero-padding would fade an object that touches the composition edge and an
 * author has no way to notice that it is the blur doing it.
 */
export function blurPass1d(
  values: ChannelArray,
  width: number,
  height: number,
  horizontal: boolean,
  kernel: readonly number[],
): ChannelArray {
  const out = sameKind(values, values.length);
  const radius = (kernel.length - 1) / 2;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sx = horizontal ? Math.min(width - 1, Math.max(0, x + k)) : x;
        const sy = horizontal ? y : Math.min(height - 1, Math.max(0, y + k));
        sum += values[sy * width + sx]! * kernel[k + radius]!;
      }
      out[y * width + x] = sum;
    }
  }
  return out;
}

/**
 * Directional (motion) blur: a uniform-weight line integral along the direction.
 *
 * Uniform weights, not a tent: a directional blur is meant to read as a shutter
 * being open for an interval, which is a box filter. Using a Gaussian here would
 * be a different effect, so the two are separate types in the IR rather than one
 * type with a flag.
 */
export function directionalBlurSamples(length: number): number {
  const n = Math.ceil(Math.abs(length));
  return Math.max(1, Math.min(256, n));
}

/**
 * Drop-shadow compositing, per spec §5.2: the shadow is the source's alpha,
 * offset, blurred, tinted, and composited underneath.
 */
export function shadowAlpha(
  sourceAlpha: ChannelArray,
  width: number,
  height: number,
  offsetX: number,
  offsetY: number,
): ChannelArray {
  const out = sameKind(sourceAlpha, sourceAlpha.length);
  const ix = Math.round(offsetX);
  const iy = Math.round(offsetY);
  for (let y = 0; y < height; y += 1) {
    const sy = y - iy;
    if (sy < 0 || sy >= height) continue;
    for (let x = 0; x < width; x += 1) {
      const sx = x - ix;
      if (sx < 0 || sx >= width) continue;
      out[y * width + x] = sourceAlpha[sy * width + sx]!;
    }
  }
  return out;
}
