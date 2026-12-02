// @vitest-environment jsdom
/**
 * R6 follow-up F4: compressed glTF geometry (Draco, meshopt) and `KHR_texture_transform` (BUG-51).
 *
 * The fixtures are the in-house `textured-crate.glb` compressed by the two tools people actually
 * use — `gltf-pipeline -d` (Draco) and `gltfpack -cc` (meshopt + quantization) — see
 * `tests/fixtures/models/README.md`. Each must import as the same crate: the same triangles, the
 * same bounds within the tools' quantization, the same texture, and the same textured surface.
 * "Same surface" is checked as the set of (position, UV) corners rounded to the quantization step,
 * because both tools reorder vertices.
 *
 * The Draco decoder is three's bundled copy, read from `node_modules` here as the app fetches it.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inspectModel, instantiateDraco, parseModel, type DracoBox, type ModelParseResult } from '@mf/scene3d';
import { decodeFixturePng, fixtureBytes, patchGlbJson } from '../support/model-fixtures.js';

const threeRoot = dirname(dirname(createRequire(import.meta.url).resolve('three')));
const dracoDir = join(threeRoot, 'examples', 'jsm', 'libs', 'draco', 'gltf');
let dracoPending: Promise<DracoBox> | null = null;
const draco = (): Promise<DracoBox> => {
  dracoPending ??= instantiateDraco(readFileSync(join(dracoDir, 'draco_wasm_wrapper.js'), 'utf8'), readFileSync(join(dracoDir, 'draco_decoder.wasm')));
  return dracoPending;
};

const parse = async (name: string, bytes = fixtureBytes(name), withDraco = true): Promise<Extract<ModelParseResult, { ok: true }>> => {
  const r = await parseModel(bytes, `asset-${name}`, { decodeImage: decodeFixturePng, ...(withDraco ? { draco } : {}) });
  if (!r.ok) throw new Error(`${name}: ${r.message}`);
  return r;
};

/**
 * Every triangle corner as "material: x y z | u v" in model space, rounded, sorted: the textured
 * surface, independent of vertex and mesh order (gltfpack reorders both) and of where the
 * dequantization lives (gltfpack's quantized positions are scaled back by the node matrix).
 */
function surface(r: Extract<ModelParseResult, { ok: true }>, step = 0.01): string[] {
  const round = (v: number) => (Math.round(v / step) * step).toFixed(2);
  const out: string[] = [];
  for (const mesh of r.model.meshes) {
    const e = mesh.matrix;
    const kind = mesh.material.baseColorTexture ? 'textured' : 'plain';
    const count = mesh.indices ? mesh.indices.length : mesh.positions.length / 3;
    for (let k = 0; k < count; k += 1) {
      const i = mesh.indices ? mesh.indices[k]! : k;
      const x = mesh.positions[i * 3]!, y = mesh.positions[i * 3 + 1]!, z = mesh.positions[i * 3 + 2]!;
      const p = [0, 1, 2].map((c) => round(e[c]! * x + e[4 + c]! * y + e[8 + c]! * z + e[12 + c]!)).join(' ');
      const uv = mesh.uvs ? `${round(mesh.uvs[i * 2]!)} ${round(mesh.uvs[i * 2 + 1]!)}` : '-';
      out.push(`${kind}: ${p} | ${uv}`);
    }
  }
  return out.sort();
}
const textured = (r: Extract<ModelParseResult, { ok: true }>) => r.model.meshes.find((m) => m.material.baseColorTexture)!;

describe('F4: compressed models are accepted and measured without decoding', () => {
  it('inspection accepts Draco and meshopt files and counts the same crate', () => {
    for (const name of ['textured-crate-draco.glb', 'textured-crate-meshopt.glb']) {
      const r = inspectModel(fixtureBytes(name));
      expect(r.ok, name).toBe(true);
      if (r.ok) expect({ triangles: r.inspection.triangles, meshes: r.inspection.meshes, textures: r.inspection.textures }).toEqual({ triangles: 18, meshes: 2, textures: 1 });
    }
  });

  it('KTX2 / Basis textures are still refused, and the advice is about textures only', () => {
    const basis = patchGlbJson(fixtureBytes('textured-crate.glb'), (j) => { j['extensionsRequired'] = ['KHR_texture_basisu']; });
    const r = inspectModel(basis);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toBe('The model requires KHR_texture_basisu, which MotionForge does not support. Export it again without texture compression (PNG or JPEG textures).');
  });

  it('a Draco file with no decoder supplied is refused with a sentence, before the loader runs', async () => {
    const r = await parseModel(fixtureBytes('textured-crate-draco.glb'), 'asset-d', { decodeImage: decodeFixturePng });
    expect(r).toEqual({ ok: false, message: 'The model’s meshes are Draco-compressed, and no Draco decoder is available here.' });
  });
});

describe('F4: compressed models import as the same crate', () => {
  it('Draco: same meshes, triangles, texture and textured surface as the uncompressed file', async () => {
    const plain = await parse('textured-crate.glb');
    const d = await parse('textured-crate-draco.glb');
    expect(d.model.meshes).toHaveLength(2);
    expect(d.model.triangles).toBe(18);
    d.model.boundsMin.forEach((v, i) => { expect(v).toBeCloseTo(plain.model.boundsMin[i]!, 2); });
    d.model.boundsMax.forEach((v, i) => { expect(v).toBeCloseTo(plain.model.boundsMax[i]!, 2); });
    expect(textured(d).material.baseColorTexture).toMatchObject({ width: 64, height: 64, srgb: true });
    expect(surface(d)).toEqual(surface(plain));
    expect(d.warnings).toEqual([]);
  });

  it('meshopt (quantized, with the texture transform that undoes the UV quantization): same textured surface', async () => {
    const plain = await parse('textured-crate.glb');
    const m = await parse('textured-crate-meshopt.glb', undefined, false);
    expect(m.model.triangles).toBe(18);
    expect(textured(m).material.baseColorTexture).toMatchObject({ width: 64, height: 64, srgb: true });
    expect(surface(m)).toEqual(surface(plain));
    expect(m.warnings).toEqual([]);
  });

  it('meshopt as a .gltf with embedded data and a fallback buffer reads the same', async () => {
    const glb = fixtureBytes('textured-crate-meshopt.glb');
    const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    const jsonLength = view.getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength))) as { buffers: Record<string, unknown>[] };
    const binLength = view.getUint32(20 + jsonLength, true);
    const bin = glb.subarray(28 + jsonLength, 28 + jsonLength + binLength);
    // The fallback buffer stays first here, so the data buffer's index changes: views must be renumbered.
    const fallback = json.buffers[1]!;
    json.buffers = [fallback, { byteLength: json.buffers[0]!['byteLength'], uri: `data:application/octet-stream;base64,${Buffer.from(bin).toString('base64')}` }];
    const text = JSON.stringify(json, (key, value: unknown) => (key === 'buffer' && typeof value === 'number' ? 1 - value : value));
    const gltf = await parse('crate-meshopt.gltf', new TextEncoder().encode(text), false);
    expect(surface(gltf)).toEqual(surface(await parse('textured-crate.glb')));
  });
});

describe('BUG-51: KHR_texture_transform is baked into the UVs', () => {
  it('applies the spec example (lower-left quadrant, rotated 90° clockwise)', async () => {
    const plain = await parse('textured-crate.glb');
    const patched = patchGlbJson(fixtureBytes('textured-crate.glb'), (j) => {
      const pbr = (j['materials'] as Record<string, Record<string, Record<string, unknown>>>[])[0]!['pbrMetallicRoughness']!;
      pbr['baseColorTexture'] = { ...pbr['baseColorTexture'], extensions: { KHR_texture_transform: { offset: [0, 1], rotation: Math.PI / 2, scale: [0.5, 0.5] } } };
      j['extensionsUsed'] = ['KHR_texture_transform'];
    });
    const r = await parse('transformed.glb', patched);
    // Each glTF uv (u, v) becomes (0.5 v, 1 − 0.5 u), then v is flipped for upload: (0.5 v, 0.5 u).
    const before = plain.model.meshes[0]!.uvs!;
    const after = r.model.meshes[0]!.uvs!;
    for (let i = 0; i < before.length; i += 2) {
      const u = before[i]!, v = 1 - before[i + 1]!; // back to glTF's v-down
      expect(after[i]!).toBeCloseTo(0.5 * v, 6);
      expect(after[i + 1]!).toBeCloseTo(0.5 * u, 6);
    }
    // The roof has no texture and no transform: untouched.
    expect(Array.from(r.model.meshes[1]!.uvs ?? [])).toEqual(Array.from(plain.model.meshes[1]!.uvs ?? []));
    expect(r.warnings).toEqual([]);
  });

  it('says so when a material’s maps disagree, or a transform picks a second UV set', async () => {
    const mixed = patchGlbJson(fixtureBytes('textured-crate.glb'), (j) => {
      const m = (j['materials'] as Record<string, unknown>[])[0]!;
      const pbr = m['pbrMetallicRoughness'] as Record<string, Record<string, unknown>>;
      pbr['baseColorTexture'] = { ...pbr['baseColorTexture'], extensions: { KHR_texture_transform: { scale: [2, 2] } } };
      m['normalTexture'] = { index: 0 };
    });
    expect((await parse('mixed.glb', mixed)).warnings).toContain('1 material places its maps with different texture transforms; the base colour’s is used for all of them.');
    const second = patchGlbJson(fixtureBytes('textured-crate.glb'), (j) => {
      const pbr = (j['materials'] as Record<string, Record<string, Record<string, unknown>>>[])[0]!['pbrMetallicRoughness']!;
      pbr['baseColorTexture'] = { ...pbr['baseColorTexture'], extensions: { KHR_texture_transform: { scale: [2, 2], texCoord: 1 } } };
    });
    const r = await parse('second.glb', second);
    expect(r.warnings).toContain('1 texture transform selects a second UV set, which is not imported; it is not applied.');
    expect(surface(r)).toEqual(surface(await parse('textured-crate.glb')));
  });
});
