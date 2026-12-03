/**
 * OpenEXR environment maps (R6 follow-up F2): the header reader and the decoder.
 *
 * R6.7 shipped Radiance `.hdr` only and refused an EXR with a sentence. Most HDRI sources publish
 * both, but VFX pipelines and some libraries publish EXR only, so this reads it too.
 *
 * The same two passes as the `.hdr` path (`hdr.ts`):
 *
 * 1. {@link inspectExrHeader} reads the header attributes — no pixel data — and refuses what the
 *    decoder cannot use: deep images, images with no colour channels, a missing data window.
 *    Every refusal is a sentence, and happens before anything is decompressed.
 * 2. {@link decodeExr} hands the file to three's `EXRLoader` (MIT, already a dependency, no new
 *    package). It handles scanline and tiled images, multi-part files (first part), RGB(A), Y and
 *    YC channels, half and float pixels, and every standard compression (NONE, RLE, ZIPS, ZIP,
 *    PIZ, PXR24, B44, B44A, DWAA, DWAB) — measured against files written by the reference OpenEXR
 *    library (`tests/fixtures/environments/exr-reference-*.exr`).
 *
 * ## Orientation
 *
 * `EXRLoader` returns rows **bottom-up** (row 0 is the image's bottom; it marks its texture
 * `flipY = false` for that reason), while the IR stores environments **top row first**, as the
 * Radiance decoder does. {@link decodeExr} flips. The reference fixtures are bright on top and
 * dark below, written by OpenEXR itself rather than by three's exporter, so a missing or doubled
 * flip fails a test instead of passing because the writer and the reader share a convention.
 */
import { FloatType } from 'three';
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';

export interface ExrHeader {
  readonly width: number;
  readonly height: number;
  readonly channels: readonly string[];
  readonly compression: string;
  readonly tiled: boolean;
  /** Parts in the file; only the first is read. */
  readonly parts: number;
  /** The first part's name, when the file names its parts. */
  readonly partName: string | null;
}

const COMPRESSION = ['NONE', 'RLE', 'ZIPS', 'ZIP', 'PIZ', 'PXR24', 'B44', 'B44A', 'DWAA', 'DWAB'];

/** Does this look like an OpenEXR file (magic 0x762f3101)? */
export function isExr(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0x76 && bytes[1] === 0x2f && bytes[2] === 0x31 && bytes[3] === 0x01;
}

/**
 * Read the first part's header: size, channels, compression, layout. Returns a sentence when the
 * file is not one the decoder can use.
 */
export function inspectExrHeader(bytes: Uint8Array): ExrHeader | string {
  if (!isExr(bytes)) return 'This is not an OpenEXR file.';
  if (bytes.byteLength < 8) return 'The EXR file is truncated: it ends inside its header.';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  if ((version & 0xff) !== 2) return `This is OpenEXR version ${String(version & 0xff)}; only version 2 files are read.`;
  const tiledFlag = (version & 0x200) !== 0;
  const deepFlag = (version & 0x800) !== 0;
  const multipart = (version & 0x1000) !== 0;
  if (deepFlag) return 'This EXR holds deep data (several samples per pixel), which is not an image an environment can use. Save a flat scanline or tiled image.';

  let offset = 8;
  const fail = 'The EXR header is truncated or damaged.';
  const readString = (): string | null => {
    const start = offset;
    while (offset < bytes.byteLength && bytes[offset] !== 0) offset += 1;
    if (offset >= bytes.byteLength) return null;
    const text = new TextDecoder('latin1').decode(bytes.subarray(start, offset));
    offset += 1;
    return text;
  };

  /** One header: attributes until an empty name. `null` = the end-of-headers marker (multi-part). */
  const readHeader = (): Map<string, { type: string; at: number; size: number }> | null | string => {
    const attributes = new Map<string, { type: string; at: number; size: number }>();
    for (;;) {
      const name = readString();
      if (name === null) return fail;
      if (name === '') return attributes.size === 0 ? null : attributes;
      const type = readString();
      if (type === null || offset + 4 > bytes.byteLength) return fail;
      const size = view.getInt32(offset, true);
      offset += 4;
      if (size < 0 || offset + size > bytes.byteLength) return fail;
      attributes.set(name, { type, at: offset, size });
      offset += size;
    }
  };

  const first = readHeader();
  if (typeof first === 'string') return first;
  if (first === null) return 'The EXR file has no image header.';
  let parts = 1;
  if (multipart) {
    for (;;) {
      const next = readHeader();
      if (typeof next === 'string') return next;
      if (next === null) break;
      parts += 1;
    }
  }

  const type = first.get('type');
  const typeName = type ? new TextDecoder('latin1').decode(bytes.subarray(type.at, type.at + type.size)).replace(/\0+$/, '') : '';
  if (typeName.startsWith('deep')) return 'This EXR holds deep data (several samples per pixel), which is not an image an environment can use. Save a flat scanline or tiled image.';

  const window = first.get('dataWindow');
  if (!window || window.size < 16) return 'The EXR header has no data window, so its size is unknown; the file is damaged.';
  const xMin = view.getInt32(window.at, true);
  const yMin = view.getInt32(window.at + 4, true);
  const xMax = view.getInt32(window.at + 8, true);
  const yMax = view.getInt32(window.at + 12, true);
  const width = xMax - xMin + 1;
  const height = yMax - yMin + 1;
  if (!(width > 0 && height > 0)) return 'The EXR image has no pixels.';

  const channelList = first.get('channels');
  if (!channelList) return 'The EXR header lists no channels; the file is damaged.';
  const channels: string[] = [];
  {
    let at = channelList.at;
    const end = channelList.at + channelList.size;
    while (at < end && bytes[at] !== 0) {
      const start = at;
      while (at < end && bytes[at] !== 0) at += 1;
      channels.push(new TextDecoder('latin1').decode(bytes.subarray(start, at)));
      at += 1 + 16; // NUL, then pixel type, pLinear + reserved, xSampling, ySampling
    }
  }
  const has = (c: string): boolean => channels.includes(c);
  if (!(has('R') && has('G') && has('B')) && !has('Y')) {
    const named = channels.length > 0 ? channels.slice(0, 6).join(', ') : 'none';
    return `The EXR has no colour channels an environment can use (it has ${named}; R, G and B, or Y, are needed).`;
  }

  const compressionAttr = first.get('compression');
  const code = compressionAttr ? bytes[compressionAttr.at] ?? 0 : 0;
  const compression = COMPRESSION[code];
  if (compression === undefined) return `The EXR uses compression method ${String(code)}, which is not a standard OpenEXR method; the file is damaged or from a newer format.`;

  const name = first.get('name');
  const partName = name ? new TextDecoder('latin1').decode(bytes.subarray(name.at, name.at + name.size)).replace(/\0+$/, '') : null;
  return { width, height, channels, compression, tiled: tiledFlag || typeName === 'tiledimage', parts, partName };
}

/**
 * Decode an EXR whose header was accepted: linear RGBA floats, **top row first**. Throws on
 * damaged pixel data, with the loader's message.
 */
export function decodeExr(bytes: Uint8Array): { width: number; height: number; data: Float32Array } {
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const out = new EXRLoader().setDataType(FloatType).parse(copy) as unknown as { width: number; height: number; data: Float32Array };
  const { width, height, data } = out;
  if (!(data instanceof Float32Array) || data.length !== width * height * 4) {
    throw new Error(`${String(Math.floor((data?.length ?? 0) / 4))} of ${String(width * height)} pixels present`);
  }
  const flipped = new Float32Array(data.length);
  const row = width * 4;
  for (let y = 0; y < height; y += 1) flipped.set(data.subarray((height - 1 - y) * row, (height - y) * row), y * row);
  return { width, height, data: flipped };
}
