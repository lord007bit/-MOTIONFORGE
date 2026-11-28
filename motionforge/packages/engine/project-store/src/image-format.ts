/**
 * Image format detection and import limits — the part that needs no DOM.
 *
 * ## Why sniff bytes instead of trusting the extension
 *
 * A file called `logo.png` that is really a JPEG fails at `createImageBitmap` with
 * a message about a blob, or worse, decodes and produces a subtly wrong result. A
 * file called `logo.png` that is really HTML is a scripting vector in any system
 * that later re-serves it. The first bytes decide the format because they are the
 * only part of the file the decoder actually agrees with.
 *
 * ## Why the limits are checked before decoding
 *
 * A 30000 × 30000 PNG is 3.6 GB decoded. `createImageBitmap` will try, the tab will
 * be killed, and the user will see the application disappear with no error at all —
 * the one failure mode this project must never ship. Reading the dimensions from
 * the header costs a few bytes and lets the import be refused with a sentence.
 */

import { IR_LIMITS } from '@mf/ir';

export type ImageFormat = 'png' | 'jpeg' | 'gif' | 'webp' | 'avif' | 'bmp' | 'unknown';

export interface DetectedImage {
  readonly format: ImageFormat;
  readonly mimeType: string;
  /** From the header when the format carries it cheaply; null when it does not. */
  readonly width: number | null;
  readonly height: number | null;
  readonly hasIccProfile: boolean;
}

export interface ImageLimits {
  /** Largest edge accepted. Matches the composition limit so an image can be 1:1. */
  readonly maxDimension: number;
  /** Largest total pixel count accepted, which bounds decoded memory. */
  readonly maxPixels: number;
  /** Largest file size accepted, which bounds storage. */
  readonly maxBytes: number;
}

/**
 * Defaults.
 *
 * `maxPixels` is 40 megapixels — comfortably above a 45 MP camera JPEG's
 * 8256×5504 (45.4 MP is above it; see below) and well under what exhausts a tab.
 * RGBA8 at 40 MP is 160 MB, which is survivable; 100 MP is 400 MB, which is not on
 * a machine that also holds a GPU preview.
 *
 * A single 45 MP photo is refused and the message says so with the actual figures.
 * That is the honest boundary: this build has no tiled decode, and pretending
 * otherwise by raising the number would just move the crash later.
 */
/**
 * Defaults come from `@mf/ir`, not from this module.
 *
 * Two numbers meaning "the biggest image" is how they drift apart: the renderer
 * refuses a 50 MP node while the importer accepts one, and the user sees an import
 * succeed and a layer fail to draw. Import is the *stricter* of the two checks by
 * design — it is the one the author sees — but it must be stricter by being equal.
 */
export const DEFAULT_IMAGE_LIMITS: ImageLimits = Object.freeze({
  maxDimension: IR_LIMITS.maxDimension,
  maxPixels: IR_LIMITS.maxImagePixels,
  maxBytes: 256 * 1024 * 1024,
});

const readU32BE = (bytes: Uint8Array, at: number): number =>
  ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;

const readU16BE = (bytes: Uint8Array, at: number): number => (bytes[at]! << 8) | bytes[at + 1]!;

const ascii = (bytes: Uint8Array, at: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(at, at + length));

/**
 * Detect an image's real format from its header.
 *
 * Returns `unknown` rather than throwing for anything unrecognised: an unsupported
 * file is a normal import outcome with a message, not an exception.
 */
export function detectImage(bytes: Uint8Array): DetectedImage {
  const unknown: DetectedImage = { format: 'unknown', mimeType: 'application/octet-stream', width: null, height: null, hasIccProfile: false };
  if (bytes.length < 16) return unknown;

  // PNG: \x89PNG\r\n\x1a\n, then IHDR at offset 8: width/height as u32 BE.
  if (bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG') {
    const width = readU32BE(bytes, 16);
    const height = readU32BE(bytes, 20);
    // An `iCCP` chunk means the file carries a profile. Scan the chunk names only
    // (not the payload) so a 40 MB PNG costs a header walk, not a parse.
    return { format: 'png', mimeType: 'image/png', width, height, hasIccProfile: hasChunk(bytes, 'iCCP') };
  }

  // JPEG: FFD8FF, then walk segments to SOFn for the dimensions.
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    const dims = jpegDimensions(bytes);
    return {
      format: 'jpeg',
      mimeType: 'image/jpeg',
      width: dims.width,
      height: dims.height,
      hasIccProfile: hasJpegSegment(bytes, 0xe2),
    };
  }

  // GIF87a / GIF89a: logical screen width/height as u16 LE at 6..10.
  if (ascii(bytes, 0, 3) === 'GIF') {
    const width = bytes[6]! | (bytes[7]! << 8);
    const height = bytes[8]! | (bytes[9]! << 8);
    return { format: 'gif', mimeType: 'image/gif', width, height, hasIccProfile: false };
  }

  // WebP: RIFF....WEBP
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    const dims = webpDimensions(bytes);
    return { format: 'webp', mimeType: 'image/webp', width: dims.width, height: dims.height, hasIccProfile: false };
  }

  // AVIF / HEIF: ISOBMFF with an 'ftyp' box and an avif brand.
  if (ascii(bytes, 4, 4) === 'ftyp') {
    const brand = ascii(bytes, 8, 4);
    if (brand === 'avif' || brand === 'avis') {
      const dims = isobmffDimensions(bytes);
      return { format: 'avif', mimeType: 'image/avif', width: dims.width, height: dims.height, hasIccProfile: false };
    }
    return unknown;
  }

  // BMP: 'BM' then u32 LE size, u32 LE reserved, u32 LE offset; DIB header follows.
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const width = (bytes[18]! | (bytes[19]! << 8) | (bytes[20]! << 16) | (bytes[21]! << 24)) | 0;
    const height = (bytes[22]! | (bytes[23]! << 8) | (bytes[24]! << 16) | (bytes[25]! << 24)) | 0;
    return { format: 'bmp', mimeType: 'image/bmp', width, height: Math.abs(height), hasIccProfile: false };
  }

  return unknown;
}

/** Walk PNG chunks looking for a named one. */
function hasChunk(bytes: Uint8Array, name: string): boolean {
  let at = 8;
  // Bounded: a malformed length could otherwise spin through the whole file.
  let guard = 0;
  while (at + 8 <= bytes.length && guard < 4096) {
    guard += 1;
    const length = readU32BE(bytes, at);
    const type = ascii(bytes, at + 4, 4);
    if (type === name) return true;
    if (type === 'IDAT' || type === 'IEND') return false;
    at += 12 + length;
    if (length > bytes.length) return false;
  }
  return false;
}

function jpegDimensions(bytes: Uint8Array): { width: number | null; height: number | null } {
  let at = 2;
  let guard = 0;
  while (at + 9 < bytes.length && guard < 512) {
    guard += 1;
    if (bytes[at] !== 0xff) {
      at += 1;
      continue;
    }
    const marker = bytes[at + 1]!;
    // Restart and padding markers carry no length.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    const length = readU16BE(bytes, at + 2);
    // SOF0..SOF15, excluding DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = readU16BE(bytes, at + 5);
      const width = readU16BE(bytes, at + 7);
      return { width, height };
    }
    at += 2 + length;
  }
  return { width: null, height: null };
}

function hasJpegSegment(bytes: Uint8Array, marker: number): boolean {
  let at = 2;
  let guard = 0;
  while (at + 4 < bytes.length && guard < 512) {
    guard += 1;
    if (bytes[at] !== 0xff) {
      at += 1;
      continue;
    }
    const current = bytes[at + 1]!;
    if (current === marker) return true;
    if (current === 0xd8 || current === 0x01 || (current >= 0xd0 && current <= 0xd7)) {
      at += 2;
      continue;
    }
    if (current === 0xda) return false; // start of scan: metadata is over
    const length = readU16BE(bytes, at + 2);
    at += 2 + length;
  }
  return false;
}

function webpDimensions(bytes: Uint8Array): { width: number | null; height: number | null } {
  const chunk = ascii(bytes, 12, 4);
  if (chunk === 'VP8 ' && bytes.length >= 30) {
    // Lossy: 3-byte frame tag, then 3-byte sync, then u16 LE width/height & 0x3fff.
    const width = (bytes[26]! | (bytes[27]! << 8)) & 0x3fff;
    const height = (bytes[28]! | (bytes[29]! << 8)) & 0x3fff;
    return { width, height };
  }
  if (chunk === 'VP8L' && bytes.length >= 25) {
    // Lossless: signature 0x2f then 14 bits width-1 and 14 bits height-1.
    const bits = bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X' && bytes.length >= 30) {
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    return { width, height };
  }
  return { width: null, height: null };
}

/**
 * Dimensions from an ISOBMFF `ispe` box.
 *
 * A linear scan for the box type is enough: `ispe` appears once per image and its
 * payload is the size. A full box-tree walk would be more correct in principle and
 * would also be the place a malicious file puts a nesting bomb.
 */
function isobmffDimensions(bytes: Uint8Array): { width: number | null; height: number | null } {
  for (let at = 0; at + 20 < bytes.length; at += 1) {
    if (bytes[at] === 0x69 && bytes[at + 1] === 0x73 && bytes[at + 2] === 0x70 && bytes[at + 3] === 0x65) {
      const width = readU32BE(bytes, at + 8);
      const height = readU32BE(bytes, at + 12);
      if (width > 0 && height > 0 && width < 100_000 && height < 100_000) return { width, height };
    }
  }
  return { width: null, height: null };
}

export type ImageCheck =
  | { readonly ok: true; readonly detected: DetectedImage; readonly warnings: readonly string[] }
  | { readonly ok: false; readonly code: 'UNSUPPORTED_ASSET' | 'INVALID_PROJECT'; readonly message: string };

/**
 * Decide whether an image may be imported, before any decoding happens.
 *
 * Every rejection names the actual figure and the limit, because "image too large"
 * leaves the user with no action. "This image is 12000×9000; the limit is 8192 on
 * a side" tells them to resize it.
 */
export function checkImageImport(bytes: Uint8Array, limits: ImageLimits = DEFAULT_IMAGE_LIMITS): ImageCheck {
  const effective = limits;
  const detected = detectImage(bytes);

  if (detected.format === 'unknown') {
    return {
      ok: false,
      code: 'UNSUPPORTED_ASSET',
      message:
        'This file is not a PNG, JPEG, GIF, WebP, AVIF or BMP image. Its contents are not a supported image format, whatever its name says.',
    };
  }

  if (bytes.byteLength > effective.maxBytes) {
    return {
      ok: false,
      code: 'UNSUPPORTED_ASSET',
      message: `This image is ${formatMb(bytes.byteLength)}; the import limit is ${formatMb(effective.maxBytes)}.`,
    };
  }

  const warnings: string[] = [];
  if (detected.width !== null && detected.height !== null) {
    const { width, height } = detected;
    if (width > effective.maxDimension || height > effective.maxDimension) {
      return {
        ok: false,
        code: 'UNSUPPORTED_ASSET',
        message: `This image is ${String(width)}×${String(height)}; the limit is ${String(effective.maxDimension)} pixels on a side. Resize it and import again.`,
      };
    }
    const pixels = width * height;
    if (pixels > effective.maxPixels) {
      return {
        ok: false,
        code: 'UNSUPPORTED_ASSET',
        message: `This image is ${String(width)}×${String(height)} (${String(Math.round(pixels / 1e6))} megapixels); the limit is ${String(Math.round(effective.maxPixels / 1e6))} megapixels, because decoding it would need about ${String(Math.round((pixels * 4) / 1024 / 1024))} MB of memory.`,
      };
    }
  } else {
    // Dimensions not readable from the header is not fatal — the decoder will say —
    // but it is worth reporting so an odd result is explainable.
    warnings.push('The image header did not state its dimensions; they will be read during decoding.');
  }

  /**
   * A colour profile is reported, never applied.
   *
   * Applying an arbitrary ICC profile needs a colour-management engine this build
   * does not have, and silently treating a Display-P3 or Adobe RGB image as sRGB
   * shifts every colour in it. Tagging it `unknown-profile` means the UI says so and
   * the reference renderer reports it in `unsupported[]`, which is a visible,
   * explainable inaccuracy rather than a silent one.
   */
  if (detected.hasIccProfile) {
    warnings.push('This image carries an embedded colour profile. MotionForge renders it as sRGB and does not convert from the profile, so colours may differ from a colour-managed application.');
  }

  return { ok: true, detected, warnings };
}

const formatMb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
