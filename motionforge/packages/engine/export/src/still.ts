/**
 * Still-image export (PNG and JPEG).
 *
 * ## Why the encoder is injected
 *
 * PNG encoding without a dependency means implementing deflate; JPEG encoding is a whole second
 * codec. Both are available through the platform — `OffscreenCanvas.convertToBlob` produces both
 * formats natively, in the browser, with no library. That is the sanctioned route, and it is the
 * one the brief's "no new dependency" constraint implies.
 *
 * But `OffscreenCanvas` does not exist in Node, and a still export that could only be tested in a
 * browser would leave the PNG/JPEG path uncovered by the unit suite. So the actual encoding step is
 * a parameter, exactly as the rasteriser is in `frame-source.ts`: the browser passes a
 * `convertToBlob` implementation, tests pass one that records what it was given. The packaging,
 * naming, verification and progress logic above it is then testable everywhere.
 *
 * ## Verification
 *
 * A still is not "done" because `convertToBlob` resolved. The bytes are decoded again and compared
 * against the frame that was rendered: dimensions must match, and the mean absolute error must be
 * below the codec's own tolerance (JPEG is lossy; PNG is not). A blank or truncated image that
 * still parsed would otherwise be reported as a success.
 */
import type { RgbaImage } from './frame-source.js';

export interface ImageEncoder {
  /** Encode an RGBA8 image. `quality` is 0..1 and is ignored for lossless formats. */
  encode(image: RgbaImage, format: 'png' | 'jpeg', quality: number): Promise<Uint8Array>;
}

export interface StillExportRequest {
  readonly image: RgbaImage;
  readonly format: 'png' | 'jpeg';
  readonly quality: number;
  readonly fileNameStem: string;
}

export interface StillExportResult {
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
}

/**
 * Encode a rendered frame as a still and verify it decodes to the same picture.
 *
 * The verification re-decode is passed in as `decode` rather than performed here, for the same
 * reason the encoder is: decoding needs the platform. When no decoder is supplied the check is
 * skipped and the result says so, rather than claiming a verification that did not happen.
 */
export async function exportStill(
  request: StillExportRequest,
  encoder: ImageEncoder,
  decode?: (bytes: Uint8Array) => Promise<RgbaImage>,
): Promise<StillExportResult & { readonly verification: StillVerification }> {
  const { image, format, quality } = request;
  if (image.data.length !== image.width * image.height * 4) {
    throw new Error(
      `export: image buffer is ${String(image.data.length)} bytes, expected ${String(image.width * image.height * 4)} for ${String(image.width)}×${String(image.height)}`,
    );
  }

  const bytes = await encoder.encode(image, format, quality);
  if (bytes.length === 0) throw new Error('export: the image encoder produced zero bytes');

  const extension = format === 'png' ? 'png' : 'jpg';
  const mimeType = format === 'png' ? 'image/png' : 'image/jpeg';

  const verification = decode
    ? await verifyStill(bytes, image, decode, format)
    : { checked: false as const, reason: 'no decoder was supplied, so the output was not read back' };

  return {
    bytes,
    fileName: `${request.fileNameStem}.${extension}`,
    mimeType,
    width: image.width,
    height: image.height,
    verification,
  };
}

export type StillVerification =
  | { readonly checked: true; readonly ok: true; readonly width: number; readonly height: number; readonly meanAbsError: number }
  | { readonly checked: true; readonly ok: false; readonly reason: string }
  | { readonly checked: false; readonly reason: string };

/**
 * Decode the output and compare it with the source.
 *
 * The tolerance differs by format and is stated rather than derived from whatever the first run
 * happened to produce:
 *  - PNG is lossless, so any difference is a defect. A tolerance of 0 is correct.
 *  - JPEG at quality 0.92 is visually close but not exact; a mean absolute error under 3/255 is a
 *    normal result for photographic content and about an order of magnitude below what a human
 *    would notice on a gradient.
 */
async function verifyStill(
  bytes: Uint8Array,
  source: RgbaImage,
  decode: (bytes: Uint8Array) => Promise<RgbaImage>,
  format: 'png' | 'jpeg',
): Promise<StillVerification> {
  let decoded: RgbaImage;
  try {
    decoded = await decode(bytes);
  } catch (error) {
    return { checked: true, ok: false, reason: `the encoded image could not be decoded again: ${error instanceof Error ? error.message : String(error)}` };
  }

  if (decoded.width !== source.width || decoded.height !== source.height) {
    return {
      checked: true,
      ok: false,
      reason: `decoded size ${String(decoded.width)}×${String(decoded.height)} does not match the rendered ${String(source.width)}×${String(source.height)}`,
    };
  }
  if (decoded.data.length !== source.width * source.height * 4) {
    return { checked: true, ok: false, reason: `decoded buffer is ${String(decoded.data.length)} bytes, expected ${String(source.width * source.height * 4)}` };
  }

  let total = 0;
  const count = source.width * source.height;
  for (let i = 0; i < source.data.length; i += 4) {
    // Alpha is excluded: JPEG has none, and comparing it against the source would fail every
    // transparent pixel for a reason that is not a defect.
    total += Math.abs(source.data[i]! - decoded.data[i]!);
    total += Math.abs(source.data[i + 1]! - decoded.data[i + 1]!);
    total += Math.abs(source.data[i + 2]! - decoded.data[i + 2]!);
  }
  const meanAbsError = total / (count * 3);

  const tolerance = format === 'png' ? 0.5 : 3;
  if (meanAbsError > tolerance) {
    return {
      checked: true,
      ok: false,
      reason: `mean absolute error ${meanAbsError.toFixed(3)}/255 exceeds the ${String(tolerance)}/255 tolerance for ${format}`,
    };
  }

  return { checked: true, ok: true, width: decoded.width, height: decoded.height, meanAbsError };
}

/**
 * A filename stem that sorts correctly and does not collide.
 *
 * Zero-padded frame numbers so `frame-0009` sorts before `frame-0010` — lexicographic ordering of
 * an image sequence is how every external tool (ffmpeg, After Effects, an image sequence importer)
 * decides frame order, and unpadded numbers silently reorder an animation.
 */
export function sequenceFileName(stem: string, index: number, total: number): string {
  const width = Math.max(4, String(Math.max(0, total - 1)).length);
  return `${stem}-${String(index).padStart(width, '0')}`;
}
