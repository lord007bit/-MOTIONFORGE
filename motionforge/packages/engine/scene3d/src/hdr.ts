/**
 * HDR environment map import (R6.7): Radiance `.hdr` or OpenEXR `.exr` bytes in (EXR since the R6
 * follow-up F2, `exr.ts`), plain `Scene3DEnvironmentIr` out.
 *
 * Built only because the HDRI gate (plan §4.2) was met: placed with the app's default light, an
 * imported model's materials measured visibly under-lit — a dielectric at 0.37 of its albedo and
 * a metallic one at 0.09, nearly black, since a metal has no diffuse term and only reflects its
 * surroundings (ADR-0023). An environment is what supplies those surroundings.
 *
 * ## Two passes, as for models
 *
 * 1. `inspectEnvironment` reads the text header only: the signature, the pixel format and the
 *    size. Every refusal happens here, before a byte of pixel data is decoded, so an 80-megapixel
 *    file fails with a sentence rather than an allocation.
 * 2. `parseEnvironment` hands an accepted file to three's `HDRLoader` (MIT; the plan's
 *    `RGBELoader`, renamed in three r170 with the old name kept as an alias), decoding to 32-bit
 *    floats, then halves the image in linear light until it fits {@link ENVIRONMENT_LIMITS}.
 *
 * The result is plain data (ADR-0006): the scene graph adapter turns it into a texture, and three's
 * renderer prefilters it (PMREM) for the roughness levels of the materials it lights.
 */
import { FloatType } from 'three';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import type { Scene3DEnvironmentIr } from '@mf/ir';
import { decodeExr, inspectExrHeader, isExr, type ExrHeader } from './exr.js';

export const ENVIRONMENT_LIMITS: EnvironmentLimits = Object.freeze({
  /** File size. A 4K Radiance file is about 25 MB; anything far beyond is not an environment map. */
  maxBytes: 64 * 1024 * 1024,
  /** Widest file accepted. Poly Haven's 4K maps are 4096 × 2048. */
  maxFileWidth: 4096,
  /**
   * Widest map kept. A wider file is halved in linear light until it fits. Lighting is
   * prefiltered to far lower resolutions than this, so only a background view could tell.
   */
  maxKeptWidth: 2048,
});

export interface EnvironmentLimits {
  readonly maxBytes: number;
  readonly maxFileWidth: number;
  readonly maxKeptWidth: number;
}

export interface EnvironmentInspection {
  readonly width: number;
  readonly height: number;
  /** Which decoder reads it. */
  readonly format: 'hdr' | 'exr';
  /** For an EXR: what the header said (parts, compression, layout). */
  readonly exr?: ExrHeader;
}

export type EnvironmentCheck = { readonly ok: true; readonly inspection: EnvironmentInspection } | { readonly ok: false; readonly message: string };
export type EnvironmentParseResult =
  | { readonly ok: true; readonly environment: Scene3DEnvironmentIr; readonly notes: readonly string[] }
  | { readonly ok: false; readonly message: string };

const MB = 1024 * 1024;

/** Read the header without decoding: signature, format and size, each refused with a reason. */
export function inspectEnvironment(bytes: Uint8Array, limits: EnvironmentLimits = ENVIRONMENT_LIMITS): EnvironmentCheck {
  if (bytes.byteLength > limits.maxBytes) {
    return { ok: false, message: `The file is ${(bytes.byteLength / MB).toFixed(1)} MB; environment maps are limited to ${String(limits.maxBytes / MB)} MB.` };
  }
  if (isExr(bytes)) {
    const header = inspectExrHeader(bytes);
    if (typeof header === 'string') return { ok: false, message: header };
    const size = checkPanorama(header.width, header.height, limits);
    return size ?? { ok: true, inspection: { width: header.width, height: header.height, format: 'exr', exr: header } };
  }
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.byteLength, 4096)));
  if (!head.startsWith('#?RADIANCE') && !head.startsWith('#?RGBE')) {
    return { ok: false, message: 'This is not an environment map: it is neither a Radiance .hdr file (no “#?RADIANCE” header) nor an OpenEXR file.' };
  }
  const end = head.search(/\n\s*\n/);
  if (end < 0) return { ok: false, message: 'The .hdr header never ends; the file is truncated or damaged.' };
  const lines = head.slice(0, end).split('\n');
  const format = lines.find((line) => line.startsWith('FORMAT='));
  if (format && format.trim() !== 'FORMAT=32-bit_rle_rgbe') {
    return { ok: false, message: `The .hdr pixels are “${format.slice(7).trim()}”; only RGB (32-bit_rle_rgbe) maps are supported.` };
  }
  const sizeLine = head.slice(end).trim().split('\n')[0] ?? '';
  const size = /^-Y (\d+) \+X (\d+)$/.exec(sizeLine.trim());
  if (!size) {
    return { ok: false, message: `The .hdr image orientation is “${sizeLine.trim().slice(0, 40)}”; only the standard top-down, left-to-right layout (-Y … +X …) is supported.` };
  }
  const height = Number(size[1]);
  const width = Number(size[2]);
  if (width <= 0 || height <= 0) return { ok: false, message: 'The .hdr image has no pixels.' };
  return checkPanorama(width, height, limits) ?? { ok: true, inspection: { width, height, format: 'hdr' } };
}

/** The shape and size rules both formats share. `null` when the image passes. */
function checkPanorama(width: number, height: number, limits: EnvironmentLimits): { ok: false; message: string } | null {
  if (width !== height * 2) {
    return { ok: false, message: `An environment map is an equirectangular panorama twice as wide as it is tall; this image is ${String(width)} × ${String(height)}.` };
  }
  if (width > limits.maxFileWidth) {
    return { ok: false, message: `The map is ${String(width)} × ${String(height)}; the largest accepted is ${String(limits.maxFileWidth)} × ${String(limits.maxFileWidth / 2)}. Download a smaller version.` };
  }
  return null;
}

/** Decode an accepted file to linear-light RGBA floats, halved until it fits. */
export function parseEnvironment(bytes: Uint8Array, assetId: string, limits: EnvironmentLimits = ENVIRONMENT_LIMITS): EnvironmentParseResult {
  const check = inspectEnvironment(bytes, limits);
  if (!check.ok) return check;
  let decoded: { width: number; height: number; data: Float32Array };
  const notes: string[] = [];
  if (check.inspection.format === 'exr') {
    try {
      decoded = decodeExr(bytes);
    } catch (cause) {
      const reason = String((cause as Error).message ?? cause).replace(/^THREE\.EXRLoader:\s*/, '');
      return { ok: false, message: `The EXR pixel data could not be read (${reason}). The file is damaged.` };
    }
    if (decoded.width !== check.inspection.width || decoded.height !== check.inspection.height) {
      return { ok: false, message: `The EXR pixel data could not be read (its pixels are ${String(decoded.width)} × ${String(decoded.height)}, its header says ${String(check.inspection.width)} × ${String(check.inspection.height)}). The file is damaged.` };
    }
    const parts = check.inspection.exr?.parts ?? 1;
    if (parts > 1) {
      const name = check.inspection.exr?.partName;
      notes.push(`The file has ${String(parts)} images; the first${name ? ` (“${name}”)` : ''} is used.`);
    }
    return finish(decoded, assetId, limits, notes);
  }
  try {
    const loader = new HDRLoader().setDataType(FloatType);
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const out = loader.parse(copy) as { width: number; height: number; data: Float32Array };
    decoded = { width: out.width, height: out.height, data: out.data };
  } catch (cause) {
    const reason = String((cause as Error).message ?? cause).replace(/^THREE\.HDRLoader:\s*/, '');
    return { ok: false, message: `The .hdr pixel data could not be read (${reason}). The file is damaged.` };
  }
  /**
   * The loader does not notice a short uncompressed file: it returns fewer pixels than the header
   * promised, and a renderer told `width × height` would read past the end.
   */
  if (decoded.width !== check.inspection.width || decoded.height !== check.inspection.height || decoded.data.length !== decoded.width * decoded.height * 4) {
    const got = Math.floor(decoded.data.length / 4);
    return { ok: false, message: `The .hdr pixel data could not be read (${String(got)} of ${String(check.inspection.width * check.inspection.height)} pixels present). The file is damaged.` };
  }
  return finish(decoded, assetId, limits, notes);
}

/** Halve to the kept width and wrap as IR. */
function finish(image: { width: number; height: number; data: Float32Array }, assetId: string, limits: EnvironmentLimits, notes: string[]): EnvironmentParseResult {
  let decoded = image;
  /**
   * Non-finite pixels (an EXR can store NaN and infinity; a half-float overflow is +∞) would turn
   * the prefiltered lighting into NaN everywhere they are sampled — one bad texel blacks out a
   * whole roughness level. They are replaced by 0 and reported.
   */
  let bad = 0;
  for (let i = 0; i < decoded.data.length; i += 1) {
    if (!Number.isFinite(decoded.data[i]!)) { decoded.data[i] = 0; bad += 1; }
  }
  if (bad > 0) notes.push(`${String(bad)} pixel value${bad === 1 ? ' was' : 's were'} not a finite number and ${bad === 1 ? 'was' : 'were'} set to 0.`);
  const original = `${String(decoded.width)} × ${String(decoded.height)}`;
  while (decoded.width > limits.maxKeptWidth) decoded = halve(decoded);
  if (original !== `${String(decoded.width)} × ${String(decoded.height)}`) {
    notes.push(`The ${original} map was reduced to ${String(decoded.width)} × ${String(decoded.height)}; lighting is unaffected.`);
  }
  return { ok: true, environment: { kind: 'environment', assetId, width: decoded.width, height: decoded.height, data: decoded.data }, notes };
}

/** A 2×2 box filter, in linear light (averaging radiance, which is what light does). */
export function halve(image: { width: number; height: number; data: Float32Array }): { width: number; height: number; data: Float32Array } {
  const w = Math.max(1, image.width >> 1);
  const h = Math.max(1, image.height >> 1);
  const out = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      for (let c = 0; c < 4; c += 1) {
        let sum = 0;
        for (let dy = 0; dy < 2; dy += 1) {
          for (let dx = 0; dx < 2; dx += 1) {
            const sx = Math.min(image.width - 1, x * 2 + dx);
            const sy = Math.min(image.height - 1, y * 2 + dy);
            sum += image.data[(sy * image.width + sx) * 4 + c]!;
          }
        }
        out[(y * w + x) * 4 + c] = sum / 4;
      }
    }
  }
  return { width: w, height: h, data: out };
}
