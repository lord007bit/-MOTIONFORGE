// @vitest-environment jsdom
/**
 * R6.5: glTF / GLB import — the reader (`inspectModel`, `parseModel`) and the scene graph's model
 * objects. Fixtures are generated in-house by `tools/make-model-fixtures.mjs`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Group, Mesh, MeshStandardMaterial } from 'three';
import { MODEL_LIMITS, buildOrUpdate, createSceneCache, inspectModel, parseModel } from '@mf/scene3d';
import type { Scene3DModelIr, Scene3DNode, Scene3DObjectIr } from '@mf/ir';
import { decodeFixturePng, fixtureBytes, patchGlbJson } from '../support/model-fixtures.js';
import { sceneNodeWithX } from '../support/scene3d-node.js';

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = function getContext() {
    return {
      createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: () => undefined,
    } as never;
  } as never;
});

const crate = () => fixtureBytes('textured-crate.glb');
const refuse = (bytes: Uint8Array, limits = MODEL_LIMITS): string => {
  const r = inspectModel(bytes, limits);
  if (r.ok) throw new Error('expected a refusal');
  return r.message;
};

describe('inspectModel: limits and refusals, without decoding', () => {
  it('accepts the fixtures and measures them from the file', () => {
    const glb = inspectModel(crate());
    expect(glb).toEqual({ ok: true, inspection: { container: 'glb', triangles: 18, meshes: 2, materials: 2, textures: 1, ignored: [] } });
    const gltf = inspectModel(fixtureBytes('green-triangle.gltf'));
    expect(gltf.ok && gltf.inspection).toMatchObject({ container: 'gltf', triangles: 1, meshes: 1 });
  });

  it('refuses what is not a glTF 2.0 file, with a sentence', () => {
    expect(refuse(new Uint8Array(0))).toBe('The file is empty.');
    expect(refuse(new TextEncoder().encode('hello'))).toMatch(/not a glTF model/);
    expect(refuse(new TextEncoder().encode('{"asset":{"version":"1.0"}}'))).toMatch(/glTF 1\.0 file; only glTF 2\.0/);
    expect(refuse(crate().slice(0, 30))).toMatch(/damaged/);
  });

  it('refuses a file over the size cap, naming both sizes', () => {
    expect(refuse(crate(), { ...MODEL_LIMITS, maxBytes: 1024 })).toMatch(/^The model is 0\.0 MB|^The model is .* the limit is/);
  });

  it('refuses too many triangles, meshes or textures', () => {
    expect(refuse(crate(), { ...MODEL_LIMITS, maxTriangles: 17 })).toBe('The model has 18 triangles; the limit is 17. Decimate it and export again.');
    expect(refuse(crate(), { ...MODEL_LIMITS, maxMeshes: 1 })).toMatch(/2 separate meshes; the limit is 1/);
    expect(refuse(crate(), { ...MODEL_LIMITS, maxTextures: 0 })).toMatch(/1 textures; the limit is 0/);
  });

  it('refuses references to other files, which cannot travel with the project', () => {
    const external = patchGlbJson(crate(), (j) => { (j['images'] as Record<string, unknown>[])[0] = { uri: 'crate.png' }; });
    expect(refuse(external)).toMatch(/separate image \(crate\.png\)\. Export it as a single \.glb/);
    const bin = patchGlbJson(crate(), (j) => { (j['buffers'] as Record<string, unknown>[])[0]!['uri'] = 'crate.bin'; });
    expect(refuse(bin)).toMatch(/separate file \(crate\.bin\)/);
  });

  it('refuses required texture-compression extensions and says what to do (mesh compression is decoded since F4)', () => {
    const ktx = patchGlbJson(crate(), (j) => { j['extensionsRequired'] = ['KHR_texture_basisu']; });
    expect(refuse(ktx)).toBe('The model requires KHR_texture_basisu, which MotionForge does not support. Export it again without texture compression (PNG or JPEG textures).');
    const other = patchGlbJson(crate(), (j) => { j['extensionsRequired'] = ['EXT_mesh_gpu_instancing']; });
    expect(refuse(other)).toBe('The model requires EXT_mesh_gpu_instancing, which MotionForge does not support.');
  });

  it('refuses a model with nothing to draw, and reports what it will not keep', () => {
    const lines = patchGlbJson(crate(), (j) => { for (const m of j['meshes'] as { primitives: Record<string, unknown>[] }[]) for (const p of m.primitives) p['mode'] = 1; });
    expect(refuse(lines)).toMatch(/no triangle meshes/);
    // Animations and skins are read since R8.8 (`unit/scene3d-animation`); cameras are still not.
    const animated = patchGlbJson(crate(), (j) => { j['animations'] = [{ channels: [], samplers: [] }]; j['skins'] = [{ joints: [0] }]; j['cameras'] = [{ type: 'perspective', perspective: { yfov: 1, znear: 0.1 } }]; });
    const r = inspectModel(animated);
    expect(r.ok && r.inspection.ignored).toEqual(['cameras']);
  });
});

describe('parseModel: geometry, hierarchy, materials and textures as plain IR', () => {
  it('flattens the hierarchy into per-mesh matrices and measures bounds and triangles', async () => {
    const r = await parseModel(crate(), 'asset-crate', { decodeImage: decodeFixturePng });
    if (!r.ok) throw new Error(r.message);
    expect(r.model.meshes).toHaveLength(2);
    expect(r.model.triangles).toBe(18);
    expect(r.model.boundsMin).toEqual([-0.5, -0.5, -0.5]);
    expect(r.model.boundsMax).toEqual([0.5, 1, 0.5]);
    // The roof is a child node translated 0.5 up; its matrix carries that.
    expect(r.model.meshes[1]!.matrix.slice(12, 15)).toEqual([0, 0.5, 0]);
    expect(r.warnings).toEqual([]);
  });

  it('turns glTF UVs (v = 0 at the image top) into three\'s (v = 0 at the bottom)', async () => {
    const r = await parseModel(crate(), 'asset-crate', { decodeImage: decodeFixturePng });
    if (!r.ok) throw new Error(r.message);
    // The fixture's first vertex has glTF uv (0, 1): image bottom-left. In three's convention v = 0.
    expect(Array.from(r.model.meshes[0]!.uvs!.slice(0, 2))).toEqual([0, 0]);
  });

  it('attaches the embedded texture to its material as sRGB, top-left origin, named by the model', async () => {
    const r = await parseModel(crate(), 'asset-crate', { decodeImage: decodeFixturePng });
    if (!r.ok) throw new Error(r.message);
    const [box, roof] = r.model.meshes;
    const map = box!.material.baseColorTexture!;
    expect(map).toMatchObject({ assetId: 'asset-crate#t0', width: 64, height: 64, srgb: true });
    expect(Array.from(map.pixels.slice(0, 4))).toEqual([235, 120, 20, 255]); // top-left: orange
    expect(Array.from(map.pixels.slice(63 * 4, 64 * 4))).toEqual([30, 70, 200, 255]); // top-right: blue
    expect(box!.material).toMatchObject({ roughness: 0.8, metalness: 0, baseColor: [1, 1, 1, 1] });
    expect(roof!.material.baseColorTexture).toBeNull();
    expect(roof!.material.baseColor[0]).toBeCloseTo(0.8, 6);
    expect(roof!.material.baseColor[1]).toBeCloseTo(0.05, 6);
  });

  it('reads a .gltf with embedded data the same way', async () => {
    const r = await parseModel(fixtureBytes('green-triangle.gltf'), 'asset-tri');
    if (!r.ok) throw new Error(r.message);
    expect(r.inspection.container).toBe('gltf');
    expect(Array.from(r.model.meshes[0]!.positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    expect(r.model.meshes[0]!.material.doubleSided).toBe(true);
  });

  it('a texture that will not decode is dropped and reported; the model still imports', async () => {
    const r = await parseModel(crate(), 'asset-crate', { decodeImage: async () => null });
    if (!r.ok) throw new Error(r.message);
    expect(r.model.meshes[0]!.material.baseColorTexture).toBeNull();
    expect(r.warnings).toEqual(['1 texture could not be decoded and is not shown.']);
  });

  it('downscales a texture over the side cap, and says so', async () => {
    const r = await parseModel(crate(), 'asset-crate', { decodeImage: decodeFixturePng, limits: { ...MODEL_LIMITS, maxTextureSide: 16 } });
    if (!r.ok) throw new Error(r.message);
    expect(r.model.meshes[0]!.material.baseColorTexture).toMatchObject({ width: 16, height: 16 });
    expect(r.warnings).toEqual(['1 texture was larger than 16 px and was downscaled.']);
  });

  it('a refused file is refused before the loader runs', async () => {
    const r = await parseModel(crate(), 'x', { limits: { ...MODEL_LIMITS, maxTriangles: 1 } });
    expect(r).toEqual({ ok: false, message: 'The model has 18 triangles; the limit is 1. Decimate it and export again.' });
  });
});

describe('scene graph: model objects', () => {
  let model: Scene3DModelIr;
  beforeAll(async () => {
    const r = await parseModel(crate(), 'asset-crate', { decodeImage: decodeFixturePng });
    if (!r.ok) throw new Error(r.message);
    model = r.model;
  });

  const modelObject = (id: string, m: Scene3DModelIr | null, opacity = 1): Scene3DObjectIr => {
    const base = sceneNodeWithX(0).objects[0]!;
    return { ...base, id, primitive: 'model', geometry: {}, model: m, material: { ...base.material, opacity } };
  };
  const node = (...objects: Scene3DObjectIr[]): Scene3DNode => ({ ...sceneNodeWithX(0), objects });
  const parts = (handle: ReturnType<typeof buildOrUpdate>, id: string) => (handle.objects.get(id) as Group).children as Mesh[];

  it('a model object is a group holding one mesh per model mesh, placed by the model\'s matrices', () => {
    const handle = buildOrUpdate(node(modelObject('m', model)), createSceneCache(), null);
    const meshes = parts(handle, 'm');
    expect(meshes).toHaveLength(2);
    expect(meshes[1]!.matrix.elements.slice(12, 15)).toEqual([0, 0.5, 0]);
    const crateMaterial = meshes[0]!.material as MeshStandardMaterial;
    expect(crateMaterial.map).toBeTruthy();
    expect((meshes[1]!.material as MeshStandardMaterial).map).toBeNull();
  });

  it('two objects showing one model share its geometry and materials', () => {
    const cache = createSceneCache();
    buildOrUpdate(node(modelObject('a', model), modelObject('b', model)), cache, null);
    expect(cache.geometry.size).toBe(2);
    expect(cache.material.size).toBe(2);
    expect(cache.textures.size).toBe(1);
  });

  it('the object\'s opacity fades every material in the model, and fading back releases the faded ones', () => {
    const cache = createSceneCache();
    const first = buildOrUpdate(node(modelObject('m', model)), cache, null);
    const faded = buildOrUpdate(node(modelObject('m', model, 0.5)), cache, first);
    for (const mesh of parts(faded, 'm')) {
      expect((mesh.material as MeshStandardMaterial).opacity).toBeCloseTo(0.5, 6);
      expect((mesh.material as MeshStandardMaterial).transparent).toBe(true);
    }
    const back = buildOrUpdate(node(modelObject('m', model)), cache, faded);
    for (const mesh of parts(back, 'm')) {
      expect((mesh.material as MeshStandardMaterial).opacity).toBe(1);
      expect((mesh.material as MeshStandardMaterial).transparent).toBe(false);
    }
    expect(cache.material.size).toBe(2);
  });

  it('a model that is not loaded yet draws nothing, and appears when it loads — same object', () => {
    const cache = createSceneCache();
    const empty = buildOrUpdate(node(modelObject('m', null)), cache, null);
    expect(parts(empty, 'm')).toHaveLength(0);
    const uuid = empty.objects.get('m')!.uuid;
    const loaded = buildOrUpdate(node(modelObject('m', model)), cache, empty);
    expect(parts(loaded, 'm')).toHaveLength(2);
    expect(loaded.objects.get('m')!.uuid).toBe(uuid);
  });

  it('removing the object, or the handle, releases every mesh it held', () => {
    const cache = createSceneCache();
    const first = buildOrUpdate(node(modelObject('m', model)), cache, null);
    expect(cache.geometry.size).toBe(2);
    buildOrUpdate(node(), cache, first);
    expect(cache.geometry.size).toBe(0);
    expect(cache.material.size).toBe(0);
    const again = buildOrUpdate(node(modelObject('m', model)), cache, null);
    again.dispose();
    expect(cache.geometry.size).toBe(0);
  });

  it('an object that changes between a primitive and a model gets the right kind of object', () => {
    const cache = createSceneCache();
    const box = buildOrUpdate(sceneNodeWithX(0), cache, null);
    expect((box.objects.get('cube') as Mesh).isMesh).toBe(true);
    const asModel = buildOrUpdate(node(modelObject('cube', model)), cache, box);
    expect((asModel.objects.get('cube') as Group).isGroup).toBe(true);
    expect(parts(asModel, 'cube')).toHaveLength(2);
    const asBox = buildOrUpdate(sceneNodeWithX(0), cache, asModel);
    expect((asBox.objects.get('cube') as Mesh).isMesh).toBe(true);
    expect(cache.geometry.size).toBe(1);
  });
});
