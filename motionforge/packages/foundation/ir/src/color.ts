/**
 * Colour in the renderer contract is **linear** premultiplied RGBA in 0..1.
 * Documents store sRGB-encoded values; the evaluator converts. Keeping one
 * colour space in the IR removes the class of bug where a value is multiplied
 * in the wrong space and every downstream layer disagrees about brightness.
 */
export interface LinearRgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

export const srgbToLinear = (c: number): number =>
  c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);

export const linearToSrgb = (c: number): number =>
  c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;

export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

export function linearFromSrgb(r: number, g: number, b: number, a: number): LinearRgba {
  return { r: srgbToLinear(clamp01(r)), g: srgbToLinear(clamp01(g)), b: srgbToLinear(clamp01(b)), a: clamp01(a) };
}

export function srgbBytes(c: LinearRgba): readonly [number, number, number, number] {
  const to255 = (v: number): number => Math.round(clamp01(linearToSrgb(clamp01(v))) * 255);
  return [to255(c.r), to255(c.g), to255(c.b), to255(c.a)];
}
