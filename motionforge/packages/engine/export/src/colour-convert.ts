/**
 * RGBA → I420 (BT.709, limited range) for the video encoder (R2, BUG-18).
 *
 * ## Why the export converts colour itself
 *
 * Handing WebCodecs an `RGBA` `VideoFrame` lets the browser pick the conversion. Chromium 131
 * converts with the **BT.601** matrix, but VP8/VP9 streams carry no matrix that decoders honour,
 * and decoders — including Chromium's own `VideoDecoder` and `<video>` — read an untagged stream
 * as **BT.709**. The mismatch is invisible on greys and large on saturated colours: pure green
 * (0, 255, 0) decoded as (0, 215, 1). Every WebM the app exported was shifted that way, and the
 * export verifier rejected full-frame saturated content (mean error 13.67/255 > 12).
 *
 * Converting here makes the encoded samples and the interpretation agree by construction: BT.709
 * coefficients, limited ("TV") range, chroma averaged over each 2×2 block, and the frame tagged
 * with the same colour space. Input is 8-bit sRGB-encoded RGBA; alpha is ignored, as before (export
 * frames are composited over the background and are opaque).
 */

/** BT.709 luma coefficients. */
const KR = 0.2126;
const KB = 0.0722;
const KG = 1 - KR - KB;

/** The colour space the converted frame must be tagged with. */
export const BT709_LIMITED = Object.freeze({
  matrix: 'bt709',
  primaries: 'bt709',
  transfer: 'bt709',
  fullRange: false,
} as const);

export interface I420Planes {
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** Width and height of each chroma plane (half, rounded up). */
  readonly chromaWidth: number;
  readonly chromaHeight: number;
}

// Fixed-point (16.16) coefficients so the per-pixel loop is integer-only.
const FIX = 1 << 16;
const Y_R = Math.round(((219 * KR) / 255) * FIX);
const Y_G = Math.round(((219 * KG) / 255) * FIX);
const Y_B = Math.round(((219 * KB) / 255) * FIX);
// Cb = 128 + 224·(B − Y)/(2·(1−KB)); Cr = 128 + 224·(R − Y)/(2·(1−KR)), over 0..255 inputs.
const CB_SCALE = 224 / (2 * (1 - KB) * 255);
const CR_SCALE = 224 / (2 * (1 - KR) * 255);
const U_R = Math.round(-KR * CB_SCALE * FIX);
const U_G = Math.round(-KG * CB_SCALE * FIX);
const U_B = Math.round((1 - KB) * CB_SCALE * FIX);
const V_R = Math.round((1 - KR) * CR_SCALE * FIX);
const V_G = Math.round(-KG * CR_SCALE * FIX);
const V_B = Math.round(-KB * CR_SCALE * FIX);
const HALF = FIX >> 1;

const clamp8 = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v);

export function rgbaToI420Bt709(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): I420Planes {
  if (rgba.length < width * height * 4) throw new Error(`rgbaToI420Bt709: ${String(rgba.length)} bytes is too small for ${String(width)}×${String(height)}`);
  const chromaWidth = (width + 1) >> 1;
  const chromaHeight = (height + 1) >> 1;
  const lumaSize = width * height;
  const chromaSize = chromaWidth * chromaHeight;
  const data = new Uint8Array(lumaSize + 2 * chromaSize);

  for (let i = 0, o = 0; i < lumaSize; i += 1, o += 4) {
    data[i] = clamp8(16 + ((Y_R * rgba[o]! + Y_G * rgba[o + 1]! + Y_B * rgba[o + 2]! + HALF) >> 16));
  }

  const u0 = lumaSize;
  const v0 = lumaSize + chromaSize;
  for (let cy = 0; cy < chromaHeight; cy += 1) {
    const y0 = cy * 2;
    const y1 = Math.min(y0 + 1, height - 1);
    for (let cx = 0; cx < chromaWidth; cx += 1) {
      const x0 = cx * 2;
      const x1 = Math.min(x0 + 1, width - 1);
      const a = (y0 * width + x0) * 4;
      const b = (y0 * width + x1) * 4;
      const c = (y1 * width + x0) * 4;
      const d = (y1 * width + x1) * 4;
      // Sum of four samples; divide by 4 inside the fixed-point shift (>> 18).
      const r = rgba[a]! + rgba[b]! + rgba[c]! + rgba[d]!;
      const g = rgba[a + 1]! + rgba[b + 1]! + rgba[c + 1]! + rgba[d + 1]!;
      const bl = rgba[a + 2]! + rgba[b + 2]! + rgba[c + 2]! + rgba[d + 2]!;
      const k = cy * chromaWidth + cx;
      data[u0 + k] = clamp8(128 + ((U_R * r + U_G * g + U_B * bl + (HALF << 2)) >> 18));
      data[v0 + k] = clamp8(128 + ((V_R * r + V_G * g + V_B * bl + (HALF << 2)) >> 18));
    }
  }
  return { data, width, height, chromaWidth, chromaHeight };
}
