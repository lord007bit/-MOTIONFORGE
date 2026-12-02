#!/usr/bin/env node
/**
 * Writes the single HDR environment fixture used by the R6.7 tests
 * (`tests/fixtures/environments/studio-small-03-256.hdr`).
 *
 * Source: Poly Haven's “Studio Small 03” at 1k (CC0 1.0, https://polyhaven.com/a/studio_small_03),
 * as mirrored by pmndrs/assets (CC0) at commit 7364e7cedc15c1ddfa3d817391a32b3f2a43f1a1, file
 * `src/hdri/studio.hdr` (drei maps its `studio` preset to `studio_small_03_1k.hdr`). The source is
 * 1024 × 512 and 1.68 MB; the plan allows “one small CC0 test asset”, so this script reduces it to
 * 256 × 128 (a 4 × 4 box filter in linear light) and writes it uncompressed: about 128 KB.
 *
 *   node tools/make-hdri-fixture.mjs --from <path to studio.hdr>   # write the .hdr (and the .exr)
 *   node tools/make-hdri-fixture.mjs --exr                         # write the .exr from the committed .hdr
 *   node tools/make-hdri-fixture.mjs --check                       # verify both committed files
 *
 * The OpenEXR copy (R6 follow-up F2, `studio-small-03-256.exr`) is the same image, derived from the
 * committed `.hdr` — so it is the same single CC0 asset, not a second one — and written by three's
 * `EXRExporter` as half-float, ZIP-compressed: the format most EXR environment maps use. Because it
 * is derived from a committed file, `--check` rebuilds it and compares bytes.
 *
 * The source is not committed, so `--check` works offline: it verifies the committed file's hash
 * (pinned below, written by this script) and that its header and size are what the tests assume.
 * To fetch the source: GET https://api.github.com/repos/pmndrs/assets/git/blobs/3565559df49fe13dece328c2118710f6770bc162
 * with `Accept: application/vnd.github.raw`.
 */
import { createHash } from 'node:crypto';
import { DataTexture, FloatType, HalfFloatType, RGBAFormat } from 'three';
import { EXRExporter, ZIP_COMPRESSION } from 'three/examples/jsm/exporters/EXRExporter.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'tests', 'fixtures', 'environments', 'studio-small-03-256.hdr');
const OUT_EXR = join(ROOT, 'tests', 'fixtures', 'environments', 'studio-small-03-256.exr');
const SOURCE_SHA256 = '29267a4aa8c10de26cae758e4e3c4daadde88673798666ad657724bab7224a35';
/** Written by this script; `--check` compares against it. */
const OUTPUT_SHA256 = 'd18ae9918fa4c69a81f0ee29710a854fd642ed16e5b99516b0b4dede7290b09d';
const FACTOR = 4;

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Decode a Radiance file (flat or new-style RLE scanlines) to linear RGB floats. */
function decode(bytes) {
  let p = 0;
  const line = () => {
    const start = p;
    while (bytes[p] !== 0x0a) p += 1;
    p += 1;
    return Buffer.from(bytes.subarray(start, p - 1)).toString('latin1');
  };
  if (!line().startsWith('#?')) throw new Error('not a Radiance file');
  for (let l = line(); l !== ''; l = line()) {
    if (l.startsWith('FORMAT=') && l !== 'FORMAT=32-bit_rle_rgbe') throw new Error(`unsupported ${l}`);
  }
  const m = /^-Y (\d+) \+X (\d+)$/.exec(line());
  if (!m) throw new Error('unsupported orientation');
  const height = Number(m[1]);
  const width = Number(m[2]);
  const rgbe = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const row = rgbe.subarray(y * width * 4, (y + 1) * width * 4);
    if (bytes[p] === 2 && bytes[p + 1] === 2 && (bytes[p + 2] & 0x80) === 0) {
      p += 4;
      for (let c = 0; c < 4; c += 1) {
        for (let x = 0; x < width; ) {
          let n = bytes[p++];
          if (n > 128) {
            n -= 128;
            const v = bytes[p++];
            for (let i = 0; i < n; i += 1) row[(x++) * 4 + c] = v;
          } else {
            for (let i = 0; i < n; i += 1) row[(x++) * 4 + c] = bytes[p++];
          }
        }
      }
    } else {
      row.set(bytes.subarray(p, p + width * 4));
      p += width * 4;
    }
  }
  const out = new Float64Array(width * height * 3);
  for (let i = 0; i < width * height; i += 1) {
    const e = rgbe[i * 4 + 3];
    const f = e === 0 ? 0 : 2 ** (e - 136);
    for (let c = 0; c < 3; c += 1) out[i * 3 + c] = rgbe[i * 4 + c] * f;
  }
  return { width, height, data: out };
}

function boxDown(image, k) {
  const width = image.width / k;
  const height = image.height / k;
  const data = new Float64Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      for (let c = 0; c < 3; c += 1) {
        let s = 0;
        for (let dy = 0; dy < k; dy += 1) for (let dx = 0; dx < k; dx += 1) s += image.data[((y * k + dy) * image.width + x * k + dx) * 3 + c];
        data[(y * width + x) * 3 + c] = s / (k * k);
      }
    }
  }
  return { width, height, data };
}

/** Flat (uncompressed) RGBE: the shared-exponent encoding of Ward's reference `float2rgbe`. */
function encode(image) {
  const header = Buffer.from(`#?RADIANCE\n# studio_small_03 (Poly Haven, CC0), 1k reduced 4x by tools/make-hdri-fixture.mjs\nFORMAT=32-bit_rle_rgbe\n\n-Y ${image.height} +X ${image.width}\n`, 'latin1');
  const px = Buffer.alloc(image.width * image.height * 4);
  for (let i = 0; i < image.width * image.height; i += 1) {
    const [r, g, b] = [image.data[i * 3], image.data[i * 3 + 1], image.data[i * 3 + 2]];
    const v = Math.max(r, g, b);
    if (v < 1e-32) continue;
    const e = Math.floor(Math.log2(v)) + 1; // v = f · 2^e with f in [0.5, 1)
    const scale = 256 / 2 ** e;
    px[i * 4] = Math.min(255, Math.floor(r * scale));
    px[i * 4 + 1] = Math.min(255, Math.floor(g * scale));
    px[i * 4 + 2] = Math.min(255, Math.floor(b * scale));
    px[i * 4 + 3] = e + 128;
  }
  // A flat file whose first pixel reads 2,2,<128 would be taken for an RLE scanline marker.
  if (px[0] === 2 && px[1] === 2 && px[2] < 128) px[1] = 3;
  return Buffer.concat([header, px]);
}

function checkFile(bytes) {
  const problems = [];
  const head = Buffer.from(bytes.subarray(0, 200)).toString('latin1');
  if (!head.startsWith('#?RADIANCE')) problems.push('missing #?RADIANCE header');
  if (!head.includes('\n-Y 128 +X 256\n')) problems.push('size is not 256 × 128');
  if (sha256(bytes) !== OUTPUT_SHA256) problems.push(`sha256 ${sha256(bytes)} ≠ pinned ${OUTPUT_SHA256}`);
  return problems;
}

/**
 * The EXR copy of the committed `.hdr`. `EXRExporter` treats a texture's row 0 as the image's
 * **bottom** (three's convention) and writes the file top-down, so the decoded rows — top first —
 * are reversed before export. The unit test reads the file's first scanline itself, without three,
 * and compares it with the `.hdr`'s top row, so a wrong flip here cannot pass.
 */
async function exrFrom(hdrBytes) {
  const image = decode(hdrBytes);
  /**
   * `decode` follows Ward's reference (mantissa / 256); three's `HDRLoader`, which the app reads the
   * `.hdr` with, divides by 255. The EXR is scaled to the app's reading, so both fixtures give the
   * same light in the app — not two lights 0.4 % apart.
   */
  const k = 256 / 255;
  const data = new Float32Array(image.width * image.height * 4);
  for (let y = 0; y < image.height; y += 1) {
    const src = image.height - 1 - y;
    for (let x = 0; x < image.width; x += 1) {
      for (let c = 0; c < 3; c += 1) data[(y * image.width + x) * 4 + c] = image.data[(src * image.width + x) * 3 + c] * k;
      data[(y * image.width + x) * 4 + 3] = 1;
    }
  }
  const texture = new DataTexture(data, image.width, image.height, RGBAFormat, FloatType);
  return Buffer.from(await new EXRExporter().parse(texture, { type: HalfFloatType, compression: ZIP_COMPRESSION }));
}

if (process.argv.includes('--check')) {
  const hdrBytes = readFileSync(OUT);
  const problems = checkFile(hdrBytes);
  const exr = await exrFrom(hdrBytes);
  if (!readFileSync(OUT_EXR).equals(exr)) problems.push(`${OUT_EXR} is not the EXR this script derives from the .hdr (run --exr)`);
  if (problems.length > 0) {
    console.error(`make-hdri-fixture: ${OUT}: ${problems.join('; ')}`);
    process.exit(1);
  }
  console.log('make-hdri-fixture: fixtures match (.hdr and .exr)');
} else if (process.argv.includes('--exr')) {
  const exr = await exrFrom(readFileSync(OUT));
  writeFileSync(OUT_EXR, exr);
  console.log(`make-hdri-fixture: wrote ${OUT_EXR} (${exr.length} bytes, sha256 ${sha256(exr)})`);
} else {
  const fromIndex = process.argv.indexOf('--from');
  if (fromIndex < 0) {
    console.error('usage: node tools/make-hdri-fixture.mjs --from <studio.hdr> | --check');
    process.exit(2);
  }
  const source = readFileSync(process.argv[fromIndex + 1]);
  if (sha256(source) !== SOURCE_SHA256) {
    console.error(`make-hdri-fixture: source sha256 ${sha256(source)} is not the pinned ${SOURCE_SHA256}`);
    process.exit(1);
  }
  const out = encode(boxDown(decode(source), FACTOR));
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, out);
  console.log(`make-hdri-fixture: wrote ${OUT} (${out.length} bytes, sha256 ${sha256(out)})`);
  const exr = await exrFrom(out);
  writeFileSync(OUT_EXR, exr);
  console.log(`make-hdri-fixture: wrote ${OUT_EXR} (${exr.length} bytes)`);
}
