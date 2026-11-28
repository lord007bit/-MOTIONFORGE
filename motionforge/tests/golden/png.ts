/**
 * Minimal, dependency-free PNG codec for golden baselines.
 *
 * ## Why this exists instead of `@mf/render-ref`'s `toPngDataUrl`
 *
 * That function uses a `<canvas>` to encode, which is correct for evidence
 * capture in the browser and impossible in Node. The golden suite runs headless
 * in vitest, so it needs an encoder and a decoder that use only `node:zlib`.
 *
 * ## Why baselines are decoded, not compared as PNG bytes
 *
 * zlib's exact output for a given input is an implementation detail and has
 * changed between Node releases. Comparing PNG *bytes* would therefore make the
 * golden suite fail on a Node upgrade while every pixel stayed identical — a
 * false alarm precisely where the suite must be trusted.
 *
 * So the baseline file is a stored artifact, and the comparison is on the
 * **decoded RGBA**, exactly, at tolerance 0. The PNG bytes are still hashed in
 * the manifest so that a corrupted or hand-edited baseline is caught as a
 * provenance failure rather than being silently reinterpreted.
 *
 * Encoding writes filter type 0 (None) on every scanline: the baselines are
 * small, and a filter-free stream is trivial to verify by eye when debugging.
 */
import { deflateSync, inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** Encode RGBA8 to a PNG. Deterministic for a given zlib build. */
export function encodePng(width: number, height: number, rgba: Uint8ClampedArray): Buffer {
  if (rgba.length !== width * height * 4) {
    throw new Error(`png: expected ${String(width * height * 4)} bytes, received ${String(rgba.length)}`);
  }
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter: None
    raw.set(rgba.subarray(y * stride, y * stride + stride), rowStart + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // interlace: none

  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Decode an 8-bit RGBA, non-interlaced PNG.
 *
 * All five filter types are handled even though `encodePng` only writes type 0,
 * so a baseline produced by another tool still decodes rather than being
 * rejected with a confusing error.
 */
export function decodePng(buf: Buffer): DecodedPng {
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (buf[i] !== PNG_SIGNATURE[i]) throw new Error('png: bad signature');
  }
  let offset = PNG_SIGNATURE.length;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const depth = data[8];
      const colour = data[9];
      const interlace = data[12];
      if (depth !== 8 || colour !== 6 || interlace !== 0) {
        throw new Error(`png: unsupported IHDR (depth ${String(depth)}, colour ${String(colour)}, interlace ${String(interlace)})`);
      }
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data));
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  if (width === 0 || height === 0) throw new Error('png: missing IHDR');
  if (idat.length === 0) throw new Error('png: missing IDAT');

  const inflated = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const out = new Uint8ClampedArray(width * height * 4);
  let prev = new Uint8Array(stride);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    const filter = inflated[rowStart]!;
    const src = inflated.subarray(rowStart + 1, rowStart + 1 + stride);
    const cur = new Uint8Array(stride);
    for (let x = 0; x < stride; x += 1) {
      const raw = src[x]!;
      const a = x >= 4 ? cur[x - 4]! : 0;
      const b = prev[x]!;
      const c = x >= 4 ? prev[x - 4]! : 0;
      let value: number;
      switch (filter) {
        case 0:
          value = raw;
          break;
        case 1:
          value = raw + a;
          break;
        case 2:
          value = raw + b;
          break;
        case 3:
          value = raw + ((a + b) >> 1);
          break;
        case 4:
          value = raw + paeth(a, b, c);
          break;
        default:
          throw new Error(`png: unsupported filter ${String(filter)} on row ${String(y)}`);
      }
      cur[x] = value & 0xff;
    }
    out.set(cur, y * stride);
    prev = cur;
  }

  return { width, height, data: out };
}
