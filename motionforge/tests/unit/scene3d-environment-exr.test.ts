/**
 * R6 follow-up F2: OpenEXR environment maps.
 *
 * R6.7 shipped Radiance `.hdr` only and refused EXR. The reader now accepts EXR through three's
 * `EXRLoader`; these tests pin what that means:
 *
 *  - Orientation, against files written by the **reference OpenEXR library**
 *    (`tools/make-exr-reference-fixtures.py`), not by three: the test card is red on top and has
 *    green rising left to right, and the IR must store it top row first like the `.hdr` path.
 *  - The layouts and compressions real maps use: scanline PIZ, DWAA and ZIP, tiled, 32-bit float,
 *    multi-part (first part, reported), luminance-only.
 *  - Refusals before decoding, each a sentence: deep data, no colour channels, not a panorama,
 *    too wide, truncated header, damaged pixels.
 *  - The committed studio EXR (derived from the CC0 `.hdr` by `tools/make-hdri-fixture.mjs`) decodes
 *    to the same light as the `.hdr`, and its first scanline — read here **without** three, by
 *    inflating the file's first ZIP block by hand — is the `.hdr`'s top row.
 *  - Non-finite pixels are cleaned (one NaN would black out a prefiltered roughness level).
 */
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { DataUtils } from 'three';
import { inspectEnvironment, inspectExrHeader, parseEnvironment } from '@mf/scene3d';
import { environmentMimeType } from '../../apps/motionforge/src/platform/environments.js';

const DIR = 'tests/fixtures/environments';
const bytesOf = (name: string): Uint8Array => new Uint8Array(readFileSync(`${DIR}/${name}`));

function decoded(name: string) {
  const parsed = parseEnvironment(bytesOf(name), 'asset-exr');
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed;
}

const px = (env: { width: number; data: Float32Array }, x: number, y: number): number[] =>
  Array.from(env.data.subarray((y * env.width + x) * 4, (y * env.width + x) * 4 + 4)).map((v) => Math.round(v * 1000) / 1000);

describe('F2: EXR files written by the reference OpenEXR library decode right side up', () => {
  it.each([
    ['exr-reference-piz.exr', 'PIZ', false],
    ['exr-reference-dwaa.exr', 'DWAA', false],
    ['exr-reference-tiled.exr', 'ZIP', true],
    ['exr-reference-float.exr', 'ZIP', false],
  ])('%s (%s): red on top, blue below, green rising to the right', (name, compression, tiled) => {
    const header = inspectExrHeader(bytesOf(name));
    expect(header).toMatchObject({ width: 16, height: 8, compression, tiled, parts: 1 });
    const { environment, notes } = decoded(name);
    expect([environment.width, environment.height]).toEqual([16, 8]);
    expect(notes).toEqual([]);
    // DWAA is lossy, so compare with a tolerance; the others are exact at half precision.
    const tol = compression === 'DWAA' ? 0.02 : 0.001;
    const [r0, g0, b0, a0] = px(environment, 0, 0);
    expect(Math.abs(r0! - 2)).toBeLessThanOrEqual(tol);
    expect(Math.abs(g0!)).toBeLessThanOrEqual(tol);
    expect(Math.abs(b0!)).toBeLessThanOrEqual(tol);
    expect(a0).toBe(1);
    const [r7, , b7] = px(environment, 0, 7);
    expect(Math.abs(r7!)).toBeLessThanOrEqual(tol);
    expect(Math.abs(b7! - 0.25)).toBeLessThanOrEqual(tol);
    expect(Math.abs(px(environment, 15, 3)[1]! - 1)).toBeLessThanOrEqual(tol);
  });

  it('a multi-part file uses the first part and says so; the second part (flat grey) is not what is read', () => {
    expect(inspectExrHeader(bytesOf('exr-reference-multipart.exr'))).toMatchObject({ parts: 2, partName: 'beauty' });
    const { environment, notes } = decoded('exr-reference-multipart.exr');
    expect(px(environment, 0, 0)[0]).toBe(2);
    expect(notes).toEqual(['The file has 2 images; the first (“beauty”) is used.']);
  });

  it('a luminance-only (Y) file is read as grey', () => {
    const { environment } = decoded('exr-reference-luminance.exr');
    expect(px(environment, 0, 0)).toEqual([2, 2, 2, 1]);
    expect(px(environment, 0, 7)).toEqual([0, 0, 0, 1]);
  });
});

describe('F2: EXR refusals happen at the header, each with a sentence', () => {
  it('no colour channels (depth only)', () => {
    const check = inspectEnvironment(bytesOf('exr-reference-depth-only.exr'));
    expect(check).toEqual({ ok: false, message: 'The EXR has no colour channels an environment can use (it has Z; R, G and B, or Y, are needed).' });
  });

  it('deep data, flagged in the version field', () => {
    const deep = bytesOf('exr-reference-piz.exr').slice();
    deep[5] = deep[5]! | 0x08; // version flag 0x800: non-image (deep) parts
    expect(inspectEnvironment(deep)).toEqual({ ok: false, message: 'This EXR holds deep data (several samples per pixel), which is not an image an environment can use. Save a flat scanline or tiled image.' });
  });

  it('a version other than 2, and a header cut short', () => {
    const v3 = bytesOf('exr-reference-piz.exr').slice();
    v3[4] = 3;
    expect(inspectEnvironment(v3)).toEqual({ ok: false, message: 'This is OpenEXR version 3; only version 2 files are read.' });
    expect(inspectEnvironment(bytesOf('exr-reference-piz.exr').slice(0, 40))).toEqual({ ok: false, message: 'The EXR header is truncated or damaged.' });
  });

  it('the panorama and size rules are the .hdr rules', () => {
    const square = inspectExrHeader(bytesOf('exr-reference-piz.exr'));
    expect(square).not.toBeTypeOf('string');
    const narrow = inspectEnvironment(bytesOf('exr-reference-piz.exr'), { maxBytes: 1e9, maxFileWidth: 8, maxKeptWidth: 8 });
    expect(narrow).toEqual({ ok: false, message: 'The map is 16 × 8; the largest accepted is 8 × 4. Download a smaller version.' });
  });

  it('damaged pixel data is refused after the header passes, naming the format', () => {
    const whole = bytesOf('exr-reference-piz.exr');
    const cut = whole.slice(0, whole.byteLength - 200);
    const parsed = parseEnvironment(cut, 'x');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.message).toMatch(/^The EXR pixel data could not be read \(.+\)\. The file is damaged\.$/);
  });

  it('a file that is neither format says both names', () => {
    expect(inspectEnvironment(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toEqual({
      ok: false,
      message: 'This is not an environment map: it is neither a Radiance .hdr file (no “#?RADIANCE” header) nor an OpenEXR file.',
    });
  });
});

describe('F2: the committed studio EXR is the CC0 .hdr, in EXR', () => {
  it('decodes to the same light as the .hdr (within half-float precision)', () => {
    const fromHdr = parseEnvironment(bytesOf('studio-small-03-256.hdr'), 'a');
    const fromExr = parseEnvironment(bytesOf('studio-small-03-256.exr'), 'a');
    if (!fromHdr.ok || !fromExr.ok) throw new Error('fixture did not decode');
    expect([fromExr.environment.width, fromExr.environment.height]).toEqual([256, 128]);
    let worst = 0;
    for (let i = 0; i < fromHdr.environment.data.length; i += 1) {
      const a = fromHdr.environment.data[i]!;
      const b = fromExr.environment.data[i]!;
      worst = Math.max(worst, Math.abs(a - b) / Math.max(1e-3, Math.abs(a)));
    }
    expect(worst).toBeLessThan(2e-3); // half floats keep 11 significant bits
  });

  it('its first scanline, read without three, is the .hdr’s top row', () => {
    const exr = bytesOf('studio-small-03-256.exr');
    const header = inspectExrHeader(exr);
    if (typeof header === 'string') throw new Error(header);
    expect(header).toMatchObject({ compression: 'ZIP', channels: ['A', 'B', 'G', 'R'] });
    // Skip the header (attributes end at a NUL name), then the offset table (one u64 per 16-line block).
    let at = 8;
    for (;;) {
      if (exr[at] === 0) { at += 1; break; }
      while (exr[at] !== 0) at += 1;
      at += 1;
      while (exr[at] !== 0) at += 1;
      at += 1;
      at += 4 + new DataView(exr.buffer, exr.byteOffset).getInt32(at, true);
    }
    const view = new DataView(exr.buffer, exr.byteOffset, exr.byteLength);
    const first = Number(view.getBigUint64(at, true));
    const size = view.getInt32(first + 4, true);
    const raw = inflateSync(exr.subarray(first + 8, first + 8 + size));
    // Undo ZIP's predictor, then its byte interleave (OpenEXR's reference `zip.cpp`).
    for (let i = 1; i < raw.length; i += 1) raw[i] = (raw[i - 1]! + raw[i]! - 128) & 0xff;
    const half = Math.ceil(raw.length / 2);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < half; i += 1) bytes[i * 2] = raw[i]!;
    for (let i = 0; i < raw.length - half; i += 1) bytes[i * 2 + 1] = raw[half + i]!;
    // Scanline 0, channels alphabetically (A, B, G, R), 256 half floats each.
    const lane = (channel: number, x: number): number => DataUtils.fromHalfFloat(bytes[(channel * 256 + x) * 2]! | (bytes[(channel * 256 + x) * 2 + 1]! << 8));
    const fromHdr = parseEnvironment(bytesOf('studio-small-03-256.hdr'), 'a');
    if (!fromHdr.ok) throw new Error(fromHdr.message);
    for (const x of [0, 64, 128, 200, 255]) {
      const top = fromHdr.environment.data.subarray(x * 4, x * 4 + 3);
      const bottom = fromHdr.environment.data.subarray((127 * 256 + x) * 4, (127 * 256 + x) * 4 + 3);
      expect(lane(3, x)).toBeCloseTo(top[0]!, 1);
      expect(lane(1, x)).toBeCloseTo(top[2]!, 1);
      // and it is not the bottom row (the map's floor and ceiling differ by orders of magnitude)
      expect(Math.abs(lane(3, x) - bottom[0]!)).toBeGreaterThan(Math.abs(lane(3, x) - top[0]!));
    }
  });

  it('is stored under an EXR MIME type; a .hdr under the Radiance one', () => {
    expect(environmentMimeType(bytesOf('studio-small-03-256.exr'))).toBe('image/x-exr');
    expect(environmentMimeType(bytesOf('studio-small-03-256.hdr'))).toBe('image/vnd.radiance');
  });
});

describe('F2: non-finite pixels are cleaned and reported', () => {
  it('+∞ and NaN (written by the reference library) become 0, with a note; finite pixels are untouched', () => {
    const { environment, notes } = decoded('exr-reference-nonfinite.exr');
    expect(notes).toEqual(['2 pixel values were not a finite number and were set to 0.']);
    expect(px(environment, 0, 0)[0]).toBe(0);
    expect(px(environment, 1, 0)[1]).toBe(0);
    expect(px(environment, 2, 0)[0]).toBe(2);
    expect(environment.data.every((v) => Number.isFinite(v))).toBe(true);
  });

  it('a clean file has no note', () => {
    expect(decoded('exr-reference-float.exr').notes).toEqual([]);
  });
});
