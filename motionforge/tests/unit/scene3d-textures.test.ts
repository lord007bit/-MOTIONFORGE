// @vitest-environment jsdom
/**
 * BUG-44 (found by R6.3): material textures never reached a material.
 *
 * The material cache key carried the texture ids, but the cache factory rebuilt each material from
 * the key with every texture slot `null`, so an assigned texture rendered nowhere — viewport,
 * composition preview or export. The key test (`scene3d-graph`) passed throughout, because it
 * looked at the key and not at the material built from it.
 *
 * jsdom has no 2D canvas; a minimal context is stubbed, enough for `TextureCache` to upload.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Mesh, MeshStandardMaterial } from 'three';
import { SRGBColorSpace, LinearSRGBColorSpace } from 'three';
import { buildOrUpdate, createSceneCache } from '@mf/scene3d';
import type { Scene3DNode, Scene3DTextureIr } from '@mf/ir';
import { sceneNodeWithX } from '../support/scene3d-node.js';
import { sequentialIdSource } from '@mf/core';
import { createProject, primaryComposition, validateProjectDocument, type ProjectDocument } from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import { create3dLayer } from '../../apps/motionforge/src/commands/layerCommands.js';
import { assignTexture } from '../../apps/motionforge/src/commands/scene3dCommands.js';

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = function getContext() {
    return {
      createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: () => undefined,
    } as never;
  } as never;
});

const tex = (assetId: string, srgb: boolean): Scene3DTextureIr => ({ assetId, width: 2, height: 2, pixels: new Uint8Array(16).fill(200), srgb });

function textured(patch: Partial<Scene3DNode['objects'][number]['material']>, id = 'cube'): Scene3DNode['objects'][number] {
  const base = sceneNodeWithX(0).objects[0]!;
  return { ...base, id, material: { ...base.material, ...patch } };
}

const materialOf = (node: Scene3DNode, id: string) => {
  const handle = buildOrUpdate(node, createSceneCache(), null);
  return (handle.objects.get(id) as Mesh).material as MeshStandardMaterial;
};

describe('BUG-44: textures reach the material', () => {
  it('a base-colour map is on the material, decoded as sRGB, with the tint reset to white', () => {
    const node = { ...sceneNodeWithX(0), objects: [textured({ baseColor: [0.2, 0.2, 0.2, 1], baseColorTexture: tex('img-1', true) })] };
    const material = materialOf(node, 'cube');
    expect(material.map).toBeTruthy();
    expect(material.map!.colorSpace).toBe(SRGBColorSpace);
    expect(material.color.r).toBeCloseTo(1, 6);
  });

  it('the material honours the colour space the IR gives a base-colour map', () => {
    const node = { ...sceneNodeWithX(0), objects: [textured({ baseColorTexture: tex('img-1', false) })] };
    expect(materialOf(node, 'cube').map!.colorSpace).toBe(LinearSRGBColorSpace);
  });

  it('normal and roughness maps are on the material as data (linear)', () => {
    const node = { ...sceneNodeWithX(0), objects: [textured({ normalTexture: tex('n', false), roughnessTexture: tex('r', false) })] };
    const material = materialOf(node, 'cube');
    expect(material.normalMap).toBeTruthy();
    expect(material.normalMap!.colorSpace).toBe(LinearSRGBColorSpace);
    expect(material.roughnessMap).toBeTruthy();
    expect(material.map).toBeNull();
  });

  it('two objects with the same image share one upload; an untextured object has no map', () => {
    const cache = createSceneCache();
    const node = {
      ...sceneNodeWithX(0),
      objects: [
        textured({ baseColorTexture: tex('img-1', true) }, 'a'),
        textured({ baseColorTexture: tex('img-1', true), roughness: 0.9 }, 'b'),
        textured({}, 'c'),
      ],
    };
    const handle = buildOrUpdate(node, cache, null);
    const m = (id: string) => ((handle.objects.get(id) as Mesh).material as MeshStandardMaterial);
    expect(m('a').map).toBe(m('b').map);
    expect(m('c').map).toBeNull();
    expect(cache.textures.size).toBe(1);
  });

  it('changing the assigned image swaps the map on the next update', () => {
    const cache = createSceneCache();
    const first = buildOrUpdate({ ...sceneNodeWithX(0), objects: [textured({ baseColorTexture: tex('img-1', true) })] }, cache, null);
    const before = ((first.objects.get('cube') as Mesh).material as MeshStandardMaterial).map;
    const second = buildOrUpdate({ ...sceneNodeWithX(0), objects: [textured({ baseColorTexture: tex('img-2', true) })] }, cache, first);
    const after = ((second.objects.get('cube') as Mesh).material as MeshStandardMaterial).map;
    expect(after).toBeTruthy();
    expect(after).not.toBe(before);
  });
});

describe('R6.3: assigning an image to a texture slot', () => {
  const fixture = () => {
    const ids = sequentialIdSource();
    const base = createProject({ name: 'T', ids, now: () => new Date('2026-01-01T00:00:00.000Z'), width: 64, height: 64 });
    const compId = primaryComposition(base)!.id as string;
    const created = create3dLayer(base, compId, ids)!;
    const asset = (id: string, kind: 'image' | 'audio') => ({ id, name: `${id}.png`, mimeType: 'image/png', bytes: 16, width: kind === 'image' ? 2 : 0, height: kind === 'image' ? 2 : 0, hash: id, colourSpace: 'srgb' as const, kind });
    const doc: ProjectDocument = { ...created.doc, assets: [asset('img-1', 'image'), asset('clip', 'audio')] };
    const layer = doc.compositions.flatMap((c) => c.layers).find((l) => l.id === created.layerId)!;
    return { doc, layerId: created.layerId!, objectId: layer.scene!.objects[0]!.id };
  };
  const material = (doc: ProjectDocument, layerId: string) => doc.compositions.flatMap((c) => c.layers).find((l) => l.id === layerId)!.scene!.objects[0]!.material;

  it('sets and clears a slot; the result validates and the evaluator carries the pixels to the IR', () => {
    const f = fixture();
    const set = assignTexture(f.doc, f.layerId, f.objectId, 'baseColorTextureId', 'img-1');
    if (!('doc' in set)) throw new Error(set.refused);
    expect(material(set.doc, f.layerId).baseColorTextureId).toBe('img-1');
    const v = validateProjectDocument(JSON.parse(JSON.stringify(set.doc)));
    expect(v.ok ? [] : v.issues.map((i) => `${i.path}: ${i.message}`)).toEqual([]);
    const pixels = new Map([['img-1', { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) }]]);
    const r = evaluateFrame(set.doc, 0, { imagePixels: pixels });
    if (!r.ok) throw new Error(r.detail);
    const n = r.frame.nodes.find((x): x is Scene3DNode => x.kind === 'scene3d')!;
    expect(n.objects[0]!.material.baseColorTexture).toMatchObject({ assetId: 'img-1', width: 2, height: 2, srgb: true });
    const cleared = assignTexture(set.doc, f.layerId, f.objectId, 'baseColorTextureId', null);
    if (!('doc' in cleared)) throw new Error(cleared.refused);
    expect(material(cleared.doc, f.layerId).baseColorTextureId).toBeNull();
  });

  it('a normal or roughness slot is sampled as data, not colour', () => {
    const f = fixture();
    const set = assignTexture(f.doc, f.layerId, f.objectId, 'normalTextureId', 'img-1');
    if (!('doc' in set)) throw new Error(set.refused);
    const r = evaluateFrame(set.doc, 0, { imagePixels: new Map([['img-1', { width: 2, height: 2, data: new Uint8ClampedArray(16) }]]) });
    if (!r.ok) throw new Error(r.detail);
    expect(r.frame.nodes.find((x): x is Scene3DNode => x.kind === 'scene3d')!.objects[0]!.material.normalTexture?.srgb).toBe(false);
  });

  it('refuses an asset that is missing or not a still image', () => {
    const f = fixture();
    expect(assignTexture(f.doc, f.layerId, f.objectId, 'baseColorTextureId', 'nope')).toEqual({ refused: 'That image is not in this project.' });
    expect(assignTexture(f.doc, f.layerId, f.objectId, 'baseColorTextureId', 'clip')).toMatchObject({ refused: expect.stringContaining('not a still image') });
  });

  /**
   * BUG-50: the slots offered, and the command accepted, only images already declared in the
   * document. An image imported into the media library is not declared until something uses it, so
   * following the panel's own advice ("Import an image in Media to use it as a texture") left the
   * slot with nothing to pick. A library image is now declared by the assignment itself, in the
   * same undo entry, as placing a model or using an environment map does.
   */
  it('assigns an image from the media library and declares it in the manifest [BUG-50]', () => {
    const f = fixture();
    const entry = { id: 'lib-img', name: 'checker.png', mimeType: 'image/png', bytes: 90, width: 4, height: 4, hash: 'h', colourSpace: 'srgb' as const, kind: 'image' as const };
    // A store record: the manifest entry plus the store's own bookkeeping, which must not leak in.
    const library = [{ ...entry, importedAt: '2026-01-01T00:00:00.000Z' }];
    const set = assignTexture(f.doc, f.layerId, f.objectId, 'baseColorTextureId', 'lib-img', library);
    if (!('doc' in set)) throw new Error(set.refused);
    expect(material(set.doc, f.layerId).baseColorTextureId).toBe('lib-img');
    expect(set.doc.assets?.filter((a) => a.id === 'lib-img')).toEqual([entry]);
    const v = validateProjectDocument(JSON.parse(JSON.stringify(set.doc)));
    expect(v.ok ? [] : v.issues.map((i) => `${i.path}: ${i.message}`)).toEqual([]);
    // Assigning it again (another slot) does not declare it twice.
    const again = assignTexture(set.doc, f.layerId, f.objectId, 'roughnessTextureId', 'lib-img', library);
    if (!('doc' in again)) throw new Error(again.refused);
    expect(again.doc.assets?.filter((a) => a.id === 'lib-img')).toHaveLength(1);
    // The library is no back door for other kinds.
    const clip = [{ ...library[0]!, id: 'lib-clip', kind: 'audio' as const }];
    expect(assignTexture(f.doc, f.layerId, f.objectId, 'baseColorTextureId', 'lib-clip', clip)).toMatchObject({ refused: expect.stringContaining('not a still image') });
  });
});
