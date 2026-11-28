/**
 * A minimal PNG reader for the files the exporters write: 8-bit RGBA, no interlace.
 *
 * Shared by every spec that asserts on an exported or screenshotted image. It reads the bytes the
 * user actually gets rather than asking a library to summarise a picture — an assertion that
 * "something was drawn" is worth nothing if the thing that filled in the pixels is the reader.
 */
import { inflateSync } from 'node:zlib';

/** Decode a PNG's IDAT stream and count distinct RGB triples. */
export function distinctColours(png: Uint8Array): Set<number> {
  const { width, height, pixels } = decodePng(png);
  const seen = new Set<number>();
  for (let i = 0; i < width * height; i += 1) {
    const r = pixels[i * 4]!;
    const g = pixels[i * 4 + 1]!;
    const b = pixels[i * 4 + 2]!;
    seen.add((r << 16) | (g << 8) | b);
  }
  return seen;
}

export function countDistinctColours(png: Uint8Array): number {
  return distinctColours(png).size;
}

/**
 * Minimal PNG reader for the formats the exporter writes: 8-bit RGBA, no interlace.
 *
 * Written out rather than pulled from a dependency because the whole point of these assertions is
 * to read the file the user downloads. A library that decoded it *for* us would still be reading
 * the same bytes, but it would also be a new dependency in the e2e project for one function; the
 * exporter's own reader (`@mf/export`'s `webm-read`/`png` paths) lives in a package the app bundle
 * already contains, so this avoids adding a second source of truth about PNG.
 *
 * Only what the assertions need is implemented: unfiltering (all five filter types), because a
 * filtered row cannot be compared byte-wise against another.
 */
export function decodePng(bytes: Uint8Array): { width: number; height: number; pixels: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  /** 4 for RGBA, 3 for RGB. Set from IHDR; PNG requires IHDR first. */
  let channels = 4;
  const idat: Uint8Array[] = [];

  while (offset < bytes.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      const bitDepth = data[8];
      const colourType = data[9];
      const interlace = data[12];
      /**
       * Two colour types are supported, and the distinction matters.
       *
       * `6` (RGBA) is what MF's exporter writes. `2` (RGB) is what a browser screenshot produces,
       * because a screenshot of an opaque element has no alpha channel to carry. Browsers also emit
       * `0` (greyscale) for some content and `4`/`6` for others, so an unsupported type throws with
       * the numbers rather than silently decoding garbage — the alternative, assuming 4 bytes per
       * pixel for an RGB image, reads three bytes past the end of every row and reports a picture
       * that was never drawn.
       *
       * Interlaced PNGs are rejected: neither source produces them, and Adam7 would silently
       * reorder rows rather than fail.
       */
      if (bitDepth !== 8 || (colourType !== 6 && colourType !== 2) || interlace !== 0) {
        throw new Error(`unexpected PNG: depth ${String(bitDepth)}, colour type ${String(colourType)}, interlace ${String(interlace)}`);
      }
      channels = colourType === 6 ? 4 : 3;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  const deflated = new Uint8Array(idat.reduce((n, chunk) => n + chunk.length, 0));
  let cursor = 0;
  for (const chunk of idat) {
    deflated.set(chunk, cursor);
    cursor += chunk.length;
  }
  const raw = inflate(deflated);

  const bpp = channels;
  const stride = width * bpp;
  const unfiltered = new Uint8Array(width * height * bpp);
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]!;
    const row = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const out = new Uint8Array(stride);
    for (let x = 0; x < stride; x += 1) {
      const a = x >= bpp ? out[x - bpp]! : 0;
      const b = previous[x]!;
      const c = x >= bpp ? previous[x - bpp]! : 0;
      const value = row[x]!;
      let restored: number;
      switch (filter) {
        case 0: restored = value; break;
        case 1: restored = value + a; break;
        case 2: restored = value + b; break;
        case 3: restored = value + ((a + b) >> 1); break;
        case 4: restored = value + paeth(a, b, c); break;
        default: throw new Error(`unknown PNG filter ${String(filter)}`);
      }
      out[x] = restored & 0xff;
    }
    unfiltered.set(out, y * stride);
    previous = out;
  }

  /**
   * Normalise to RGBA so every consumer reads one layout.
   *
   * An RGB image becomes RGBA with alpha 255: it has no transparency to preserve, and a screenshot
   * of an opaque element is opaque by construction.
   */
  if (bpp === 4) return { width, height, pixels: unfiltered };
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    pixels[i * 4] = unfiltered[i * 3]!;
    pixels[i * 4 + 1] = unfiltered[i * 3 + 1]!;
    pixels[i * 4 + 2] = unfiltered[i * 3 + 2]!;
    pixels[i * 4 + 3] = 255;
  }
  return { width, height, pixels };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * zlib inflate via Node's own implementation.
 *
 * Deliberately not a hand-written inflater: the test's job is to read the exporter's output, and a
 * second decompressor would be a second thing to be wrong.
 */
function inflate(data: Uint8Array): Uint8Array {
  return new Uint8Array(inflateSync(data));
}
