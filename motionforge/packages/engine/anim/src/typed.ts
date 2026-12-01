/**
 * Typed tracks (R4.3, schema v6): colour and vec2 animation.
 *
 * ## Colour is interpolated in linear light
 *
 * The renderer composites in linear light (the project's working space), and documents store
 * colours in the input space (sRGB by default). Interpolating the stored sRGB numbers would make
 * a red→green fade pass through a muddy dark yellow that no compositing step produces; decoding
 * both keys to linear first gives the fade the renderer's own blend would. The sampled value is
 * re-encoded to the input space so it is a document colour like any other, and the evaluator
 * decodes it exactly once, as it does for a static colour. Alpha is linear in every space and is
 * interpolated as is.
 *
 * ## Timing
 *
 * A typed key's `ease` is a CSS-style cubic Bézier: progress along the segment as a function of
 * time. `cubicBezierProgress` inverts x(t) with Newton steps and falls back to bisection when the
 * derivative is too flat, so it converges for every legal curve (x1, x2 within 0..1). The same
 * solver serves the easing presets for scalar keys (R4.7).
 */
import type { ColorSpaceName, DocumentTypedKeyframe, KeyEase } from '@mf/doc';
import { linearToSrgb, srgbToLinear } from '@mf/ir';

export type TypedValueType = 'color' | 'vec2';

/**
 * Progress (0..1) at time `x` (0..1) along a cubic Bézier through (0,0), (x1,y1), (x2,y2), (1,1).
 *
 * Newton–Raphson on x(t) (the refinement step of the `bezier-easing` approach, ported as reference,
 * MIT; no dependency), with bisection as the fallback when |x'(t)| is tiny. Exact at both ends.
 */
export function cubicBezierProgress(ease: KeyEase, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const x1 = Math.min(1, Math.max(0, ease.x1));
  const x2 = Math.min(1, Math.max(0, ease.x2));
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * ease.y1;
  const by = 3 * (ease.y2 - ease.y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t: number): number => ((ax * t + bx) * t + cx) * t;
  const slopeX = (t: number): number => (3 * ax * t + 2 * bx) * t + cx;
  const sampleY = (t: number): number => ((ay * t + by) * t + cy) * t;

  let t = x;
  for (let i = 0; i < 8; i += 1) {
    const err = sampleX(t) - x;
    if (Math.abs(err) < 1e-12) return sampleY(t);
    const d = slopeX(t);
    if (Math.abs(d) < 1e-7) break;
    t -= err / d;
  }
  // Bisection: x(t) is monotonic on [0, 1] when x1, x2 ∈ [0, 1].
  let lo = 0;
  let hi = 1;
  t = x;
  for (let i = 0; i < 60; i += 1) {
    const v = sampleX(t);
    if (Math.abs(v - x) < 1e-12) break;
    if (v < x) lo = t;
    else hi = t;
    t = (lo + hi) / 2;
  }
  return sampleY(t);
}

const decode = (c: number, space: ColorSpaceName): number => (space === 'linear' ? c : srgbToLinear(Math.min(1, Math.max(0, c))));
const encode = (c: number, space: ColorSpaceName): number => (space === 'linear' ? c : linearToSrgb(Math.min(1, Math.max(0, c))));

/** Interpolate two typed values at progress `p`. Colour goes through linear light. */
export function mixTyped(
  a: readonly number[],
  b: readonly number[],
  p: number,
  valueType: TypedValueType,
  inputSpace: ColorSpaceName,
): readonly number[] {
  if (valueType === 'vec2') return [a[0]! + (b[0]! - a[0]!) * p, a[1]! + (b[1]! - a[1]!) * p];
  const out: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    const la = decode(a[i]!, inputSpace);
    const lb = decode(b[i]!, inputSpace);
    out.push(encode(la + (lb - la) * p, inputSpace));
  }
  out.push(a[3]! + (b[3]! - a[3]!) * p);
  return out;
}

/**
 * Value of a typed track at `frame`, or `null` for an empty track.
 *
 * Out-of-range and exact-key behaviour matches `sampleKeys`: hold the first value before the first
 * key and the last value after the last key, and return a key's own value verbatim on its frame.
 */
export function sampleTypedKeys(
  keys: readonly DocumentTypedKeyframe[],
  frame: number,
  valueType: TypedValueType,
  inputSpace: ColorSpaceName = 'srgb',
): readonly number[] | null {
  if (keys.length === 0) return null;
  const first = keys[0]!;
  const last = keys[keys.length - 1]!;
  if (frame <= first.frame) return first.value;
  if (frame >= last.frame) return last.value;
  let lo = 0;
  let hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid]!.frame <= frame) lo = mid;
    else hi = mid;
  }
  const a = keys[lo]!;
  const b = keys[hi]!;
  if (frame === a.frame) return a.value;
  if (frame === b.frame) return b.value;
  if (a.interpolation === 'hold') return a.value;
  const t = (frame - a.frame) / (b.frame - a.frame);
  const p = a.interpolation === 'bezier' && a.ease ? cubicBezierProgress(a.ease, t) : t;
  return mixTyped(a.value, b.value, p, valueType, inputSpace);
}

/** Index key for a typed track; the same shape as a scalar track's. */
export const typedTrackKey = (layerId: string, property: string): string => `${layerId}::${property}`;
