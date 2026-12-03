/**
 * R6.5: a glTF model as a document asset and a scene object, end to end below the GPU.
 *
 * The schema (a model asset must describe itself), the commands that put a model in a scene, the
 * evaluator (a model draws only once it is parsed, and says so until then), and the package (a model
 * travels with the project and comes back as a model, not as an image). The parser and the scene
 * graph are covered by `scene3d-gltf.test.ts`; this file is about everything around them.
 */
import { describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import {
  createProject,
  deserializeProject,
  primaryComposition,
  serializeProject,
  validateProjectDocument,
  validateScene3D,
  type DocumentAsset,
  type ProjectDocument,
} from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import type { Scene3DModelIr, Scene3DNode } from '@mf/ir';
import { parseModel } from '@mf/scene3d';
import { buildPackage, readPackage, referencedAssetIds } from '@mf/project-store';
import { create3dLayer, create3dLayerWithModel } from '../../apps/motionforge/src/commands/layerCommands.js';
import { addModelObject, assignTexture } from '../../apps/motionforge/src/commands/scene3dCommands.js';
import { decodeFixturePng, fixtureBytes } from '../support/model-fixtures.js';

const CRATE_ID = 'asset-crate000000';

const crateAsset = (patch: Partial<DocumentAsset> = {}): DocumentAsset => ({
  id: CRATE_ID,
  name: 'textured-crate.glb',
  mimeType: 'model/gltf-binary',
  bytes: fixtureBytes('textured-crate.glb').byteLength,
  width: 0,
  height: 0,
  hash: 'crate',
  colourSpace: 'srgb',
  kind: 'model',
  model: { container: 'glb', meshes: 2, triangles: 18, materials: 2, textures: 1, boundsMin: [-0.5, -0.5, -0.5], boundsMax: [0.5, 1, 0.5] },
  ...patch,
});

const issuesOf = (doc: ProjectDocument): string[] => {
  const r = validateProjectDocument(doc);
  return r.ok ? [] : r.issues.map((i) => `${i.path}: ${i.message}`);
};

function sceneDoc(): { doc: ProjectDocument; layerId: string; compId: string } {
  const ids = sequentialIdSource(0);
  const base = createProject({ name: 'Models', ids });
  const compId = primaryComposition(base)!.id as string;
  const created = create3dLayer(base, compId, ids)!;
  return { doc: created.doc, layerId: created.layerId!, compId };
}

function withModel(): { doc: ProjectDocument; layerId: string; objectId: string } {
  const { doc, layerId } = sceneDoc();
  const added = addModelObject(doc, layerId, crateAsset(), sequentialIdSource(1000));
  if ('refused' in added) throw new Error(added.refused);
  return { doc: added.doc, layerId, objectId: added.objectId };
}

const sceneOf = (doc: ProjectDocument, layerId: string) =>
  doc.compositions.flatMap((c) => c.layers).find((l) => l.id === layerId)!.scene!;

async function parsedCrate(): Promise<Scene3DModelIr> {
  const parsed = await parseModel(fixtureBytes('textured-crate.glb'), CRATE_ID, { decodeImage: decodeFixturePng });
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.model;
}

const nodeOf = (doc: ProjectDocument, models?: ReadonlyMap<string, Scene3DModelIr>) => {
  const e = evaluateFrame(doc, 0, models ? { models } : {});
  if (!e.ok) throw new Error(e.detail);
  const node = (e.frame.tree ?? e.frame.nodes).find((n) => n.kind === 'scene3d') as unknown as Scene3DNode | undefined;
  // A node-only evaluation has no 3D renderer attached, which is reported separately; keep the model's own report.
  return { node, skipped: e.skipped.filter((s) => s.reason.includes('model')) };
};

describe('schema v8: model assets and model objects', () => {
  it('a model asset with its metadata, and an object showing it, validate and round-trip', () => {
    const { doc } = withModel();
    expect(issuesOf(doc)).toEqual([]);
    const again = deserializeProject(serializeProject(doc));
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.migrated).toEqual([]);
    expect(serializeProject(again.document)).toBe(serializeProject(doc));
  });

  it('a model asset must describe itself and has no pixel size', () => {
    const { doc } = withModel();
    const patchAsset = (patch: Partial<DocumentAsset>): ProjectDocument => ({ ...doc, assets: (doc.assets ?? []).map((a) => ({ ...a, ...patch })) });
    const { model: _omitted, ...bare } = crateAsset();
    void _omitted;
    expect(issuesOf({ ...doc, assets: [bare as DocumentAsset] }).join()).toContain('model assets require model metadata');
    expect(issuesOf(patchAsset({ width: 64 })).join()).toContain('model assets have no pixel dimensions');
  });

  it('repairing a scene turns a model object that names no asset into a box, and says so', () => {
    const { doc, layerId, objectId } = withModel();
    const raw = JSON.parse(JSON.stringify(sceneOf(doc, layerId))) as { objects: Record<string, unknown>[] };
    delete raw.objects.find((o) => o['id'] === objectId)!['modelAssetId'];
    const repaired = validateScene3D(raw);
    expect(repaired.scene.objects.find((o) => o.id === objectId)!.primitive).toBe('box');
    expect(repaired.issues.map((i) => i.message)).toContain('a model object must name its model asset; drawn as a box');
    // A well-formed model object survives repair untouched.
    const kept = validateScene3D(JSON.parse(JSON.stringify(sceneOf(doc, layerId))));
    expect(kept.scene.objects.find((o) => o.id === objectId)).toMatchObject({ primitive: 'model', modelAssetId: CRATE_ID });
  });
  it('BUG-46: loading refuses a model object with no asset, a missing asset, or a non-model asset, naming the object', () => {
    const { doc, layerId, objectId } = withModel();
    const withObject = (patch: Record<string, unknown>, assets: readonly DocumentAsset[] = doc.assets ?? []): string => {
      const raw = JSON.parse(serializeProject({ ...doc, assets })) as { compositions: { layers: { id: string; scene?: { objects: Record<string, unknown>[] } }[] }[] };
      const object = raw.compositions.flatMap((c) => c.layers).find((l) => l.id === layerId)!.scene!.objects.find((o) => o['id'] === objectId)!;
      Object.assign(object, patch);
      for (const [k, v] of Object.entries(patch)) if (v === undefined) delete object[k];
      const loaded = deserializeProject(JSON.stringify(raw));
      return loaded.ok ? '' : (loaded.error.issues ?? []).map((i) => `${i.path}: ${i.message}`).join('\n');
    };
    expect(withObject({})).toBe('');
    expect(withObject({ modelAssetId: undefined })).toMatch(/scene\.objects\[\d+\]\.modelAssetId: a model object must name its model asset/);
    expect(withObject({ modelAssetId: 'asset-gone' })).toContain(`references model "asset-gone", which is not in the project's assets manifest`);
    const image: DocumentAsset = { id: 'asset-img', name: 'a.png', mimeType: 'image/png', bytes: 1, width: 1, height: 1, hash: 'h', colourSpace: 'srgb', kind: 'image' };
    expect(withObject({ modelAssetId: 'asset-img' }, [...(doc.assets ?? []), image])).toContain('references "asset-img", which is a image asset, not a model');
  });
});

describe('commands: putting a model in a scene', () => {
  it('adds a model object at the origin, named after the file, and declares the asset once', () => {
    const { doc, layerId, objectId } = withModel();
    const object = sceneOf(doc, layerId).objects.find((o) => o.id === objectId)!;
    expect(object).toMatchObject({ name: 'textured-crate', primitive: 'model', modelAssetId: CRATE_ID });
    expect(object.transform).toEqual({ position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] });
    expect((doc.assets ?? []).filter((a) => a.id === CRATE_ID)).toHaveLength(1);

    const second = addModelObject(doc, layerId, crateAsset(), sequentialIdSource(2000));
    if ('refused' in second) throw new Error(second.refused);
    expect(sceneOf(second.doc, layerId).objects.filter((o) => o.modelAssetId === CRATE_ID)).toHaveLength(2);
    expect((second.doc.assets ?? []).filter((a) => a.id === CRATE_ID)).toHaveLength(1);
  });

  it('the declared asset is a plain manifest entry (no library-only fields leak into the document)', () => {
    const { doc, layerId } = sceneDoc();
    const stored = { ...crateAsset(), importedAt: '2026-11-30T00:00:00.000Z' };
    const added = addModelObject(doc, layerId, stored, sequentialIdSource(1000));
    if ('refused' in added) throw new Error(added.refused);
    expect(Object.keys((added.doc.assets ?? [])[0]!)).not.toContain('importedAt');
    expect(issuesOf(added.doc)).toEqual([]);
  });

  it('refuses an image, and refuses a layer that is not 3D', () => {
    const { doc, layerId } = sceneDoc();
    const image = crateAsset({ kind: 'image', width: 4, height: 4, name: 'photo.png' });
    const { model: _m, ...imageWithoutModel } = image;
    void _m;
    expect(addModelObject(doc, layerId, imageWithoutModel as DocumentAsset, sequentialIdSource(3000))).toEqual({ refused: '“photo.png” is not a 3D model.' });
    expect(addModelObject(doc, 'not-a-layer', crateAsset(), sequentialIdSource(3000))).toEqual({ refused: 'Models can only be added to a 3D layer.' });
  });

  it('placing a model with no 3D layer selected makes one: the model, a key light and a camera', () => {
    const ids = sequentialIdSource(4000);
    const base = createProject({ name: 'Place', ids });
    const compId = primaryComposition(base)!.id as string;
    const created = create3dLayerWithModel(base, compId, ids, crateAsset());
    expect(created).not.toBeNull();
    const scene = sceneOf(created!.doc, created!.layerId!);
    expect(scene.objects.map((o) => o.primitive)).toEqual(['model']);
    expect(scene.objects[0]!.id).toBe(created!.objectId);
    expect(scene.lights).toHaveLength(1);
    expect(scene.cameras).toHaveLength(1);
    expect(created!.label).toBe('Place textured-crate.glb');
    expect(issuesOf(created!.doc)).toEqual([]);
    expect(create3dLayerWithModel(base, compId, ids, crateAsset({ kind: 'image' }))).toBeNull();
  });
});

describe('evaluation: a model draws once parsed, and says so until then', () => {
  it('without the parsed model the object is in the node with no model, and the layer reports why', () => {
    const { doc, layerId } = withModel();
    const { node, skipped } = nodeOf(doc);
    expect(node).toBeDefined();
    expect(node!.objects.find((o) => o.primitive === 'model')!.model ?? null).toBeNull();
    expect(skipped).toEqual([{ layerId, reason: 'the model for “textured-crate” is not loaded, so that object draws nothing', drawn: true }]); // the layer is drawn; the note is about one object (BUG-58)
  });

  it('with the parsed model the object carries it, and nothing is reported', async () => {
    const { doc } = withModel();
    const model = await parsedCrate();
    const { node, skipped } = nodeOf(doc, new Map([[CRATE_ID, model]]));
    expect(skipped).toEqual([]);
    const ir = node!.objects.find((o) => o.primitive === 'model')!;
    expect(ir.model).toBe(model);
    expect(ir.model!.meshes).toHaveLength(2);
  });
});

describe('package: a model travels with the project and comes back as a model', () => {
  it('scene references count as asset references: the model and every texture slot', () => {
    const { doc, layerId, objectId } = withModel();
    const imageAsset: DocumentAsset = { id: 'img-1', name: 'wood.png', mimeType: 'image/png', bytes: 10, width: 2, height: 2, hash: 'h', colourSpace: 'srgb', kind: 'image' };
    const withImage: ProjectDocument = { ...doc, assets: [...(doc.assets ?? []), imageAsset] };
    const cube = sceneOf(withImage, layerId).objects.find((o) => o.id !== objectId)!;
    const textured = assignTexture(withImage, layerId, cube.id, 'roughnessTextureId', 'img-1');
    if ('refused' in textured) throw new Error(textured.refused);
    expect([...referencedAssetIds(textured.doc)].sort()).toEqual([CRATE_ID, 'img-1'].sort());
  });

  it('round-trips: the manifest says model, the bytes are identical, the document still names it', async () => {
    const { doc } = withModel();
    const bytes = fixtureBytes('textured-crate.glb');
    const pkg = await buildPackage({
      document: doc,
      assets: [{ id: CRATE_ID, mimeType: 'model/gltf-binary', bytes, width: 0, height: 0, colourSpace: 'srgb', kind: 'model' }],
    });
    const read = await readPackage(pkg);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.manifest.assets[0]).toMatchObject({ id: CRATE_ID, kind: 'model', mimeType: 'model/gltf-binary' });
    expect(Buffer.from(read.value.assets[0]!.bytes).equals(Buffer.from(bytes))).toBe(true);
    expect(read.value.document.assets?.find((a) => a.id === CRATE_ID)).toMatchObject({ kind: 'model', name: 'textured-crate.glb' });
  });

  it('a package without the model it draws is refused, naming the asset', async () => {
    const { doc } = withModel();
    const read = await readPackage(await buildPackage({ document: doc }));
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.error.code).toBe('MISSING_ASSET');
    expect(read.error.message).toContain(CRATE_ID);
  });

  it('an image asset writes no kind, so packages from before models are read the same way', async () => {
    const { doc } = sceneDoc();
    const pkg = await buildPackage({
      document: doc,
      assets: [{ id: 'img-1', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]), width: 1, height: 1, colourSpace: 'srgb' }],
    });
    const read = await readPackage(pkg);
    expect(read.ok).toBe(true);
    if (read.ok) expect('kind' in read.value.manifest.assets[0]!).toBe(false);
  });
});
