/**
 * Helpers for the glTF tests (R6.5): the committed fixtures, and a pure PNG decoder for them.
 *
 * The decoder handles exactly what `tools/make-model-fixtures.mjs` writes — 8-bit RGB or RGBA,
 * every row filter 0 — so the texture path can be tested without a browser.
 */
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import type { ModelImageDecoder } from '@mf/scene3d';

export const fixtureBytes = (name: string): Uint8Array => new Uint8Array(readFileSync(`tests/fixtures/models/${name}`));

export const decodeFixturePng: ModelImageDecoder = async (bytes) => {
  const buf = Buffer.from(bytes);
  if (buf.readUInt32BE(0) !== 0x89504e47) return null;
  let offset = 8;
  let width = 0, height = 0, channels = 0;
  const idat: Buffer[] = [];
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      channels = data[9] === 6 ? 4 : data[9] === 2 ? 3 : 0;
      if (data[8] !== 8 || channels === 0) return null;
    } else if (type === 'IDAT') idat.push(data);
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * channels + 1);
    if (raw[row] !== 0) return null;
    for (let x = 0; x < width; x += 1) {
      const s = row + 1 + x * channels;
      out.set([raw[s]!, raw[s + 1]!, raw[s + 2]!, channels === 4 ? raw[s + 3]! : 255], (y * width + x) * 4);
    }
  }
  return { width, height, data: out };
};

/** Patch a GLB's JSON chunk (re-padded) — for building refused variants of a valid fixture. */
export function patchGlbJson(glb: Uint8Array, patch: (json: Record<string, unknown>) => void): Uint8Array {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength))) as Record<string, unknown>;
  patch(json);
  const rest = glb.subarray(20 + jsonLength);
  let text = new TextEncoder().encode(JSON.stringify(json));
  const padded = Math.ceil(text.length / 4) * 4;
  const jsonChunk = new Uint8Array(padded).fill(0x20);
  jsonChunk.set(text);
  text = jsonChunk;
  const out = new Uint8Array(20 + padded + rest.length);
  const o = new DataView(out.buffer);
  o.setUint32(0, 0x46546c67, true);
  o.setUint32(4, 2, true);
  o.setUint32(8, out.length, true);
  o.setUint32(12, padded, true);
  o.setUint32(16, 0x4e4f534a, true);
  out.set(text, 20);
  out.set(rest, 20 + padded);
  return out;
}
