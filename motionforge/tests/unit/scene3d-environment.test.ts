/**
 * R6.7: HDR environment lighting, end to end below the GPU.
 *
 * The decoder (refusals before decoding, the committed CC0 fixture, linear-light reduction), the
 * schema and validator, the commands, the evaluator (a scene is lit by its map only once decoded,
 * and says so until then), the scene hash (which the preview dedupes by), the scene graph (the
 * texture three prefilters, its orientation and its cache) and the package. What the map does to
 * pixels is in `tests/gpu/scene3d-model.spec.ts`.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DataTexture, EquirectangularReflectionMapping, HalfFloatType, DataUtils } from 'three';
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
import type { Scene3DEnvironmentIr, Scene3DNode } from '@mf/ir';
import { ENVIRONMENT_CACHE_SIZE, buildOrUpdate, createSceneCache, halve, inspectEnvironment, parseEnvironment } from '@mf/scene3d';
import { buildPackage, readPackage, referencedAssetIds } from '@mf/project-store';
import { create3dLayer } from '../../apps/motionforge/src/commands/layerCommands.js';
import { setSceneEnvironmentAsset, updateSceneEnvironment } from '../../apps/motionforge/src/commands/scene3dCommands.js';
import { hashSceneNode } from '../../apps/motionforge/src/platform/scene3d-runtime.js';

const FIXTURE = 'tests/fixtures/environments/studio-small-03-256.hdr';
const STUDIO_ID = 'asset-studio000000';
const studioBytes = (): Uint8Array => new Uint8Array(readFileSync(FIXTURE));

const studioAsset = (patch: Partial<DocumentAsset> = {}): DocumentAsset => ({
  id: STUDIO_ID,
  name: 'studio.hdr',
  mimeType: 'image/vnd.radiance',
  bytes: studioBytes().byteLength,
  width: 256,
  height: 128,
  hash: 'studio',
  colourSpace: 'srgb',
  kind: 'environment',
  ...patch,
});

/** A flat (uncompressed) Radiance file of one colour, with an arbitrary header. */
function hdr(width: number, height: number, options: { format?: string; size?: string; signature?: string } = {}): Uint8Array {
  const header = `${options.signature ?? '#?RADIANCE'}\nFORMAT=${options.format ?? '32-bit_rle_rgbe'}\n\n${options.size ?? `-Y ${String(height)} +X ${String(width)}`}\n`;
  const px = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) px.set([128, 64, 32, 129], i * 4); // ≈ (1, 0.5, 0.25)
  const head = new TextEncoder().encode(header);
  const out = new Uint8Array(head.length + px.length);
  out.set(head);
  out.set(px, head.length);
  return out;
}

function sceneDoc(): { doc: ProjectDocument; layerId: string } {
  const ids = sequentialIdSource(0);
  const base = createProject({ name: 'Lit', ids });
  const created = create3dLayer(base, primaryComposition(base)!.id as string, ids)!;
  return { doc: created.doc, layerId: created.layerId! };
}

function litDoc(): { doc: ProjectDocument; layerId: string } {
  const { doc, layerId } = sceneDoc();
  const lit = setSceneEnvironmentAsset(doc, layerId, studioAsset());
  if ('refused' in lit) throw new Error(lit.refused);
  return { doc: lit.doc, layerId };
}

const sceneOf = (doc: ProjectDocument, layerId: string) => doc.compositions.flatMap((c) => c.layers).find((l) => l.id === layerId)!.scene!;
const issuesOf = (doc: ProjectDocument): string[] => {
  const r = validateProjectDocument(doc);
  return r.ok ? [] : r.issues.map((i) => `${i.path}: ${i.message}`);
};

function studio(): Scene3DEnvironmentIr {
  const parsed = parseEnvironment(studioBytes(), STUDIO_ID);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.environment;
}

const nodeOf = (doc: ProjectDocument, environments?: ReadonlyMap<string, Scene3DEnvironmentIr>) => {
  const e = evaluateFrame(doc, 0, environments ? { environments } : {});
  if (!e.ok) throw new Error(e.detail);
  const node = e.frame.nodes.find((n) => n.kind === 'scene3d') as unknown as Scene3DNode;
  return { node, notes: e.skipped.map((s) => s.reason).filter((r) => r.includes('environment')) };
};

describe('R6.7: the .hdr decoder refuses before decoding, with a sentence', () => {
  it.each([
    ['an OpenEXR file', new Uint8Array([0x76, 0x2f, 0x31, 0x01, 0, 0, 0, 0]), 'OpenEXR'],
    ['a PNG', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), 'neither a Radiance .hdr file'],
    ['a non-panorama', hdr(8, 8), 'twice as wide as it is tall; this image is 8 × 8'],
    ['an XYZ map', hdr(16, 8, { format: '32-bit_rle_xyze' }), 'only RGB'],
    ['a flipped layout', hdr(16, 8, { size: '+Y 8 +X 16' }), 'standard top-down'],
  ])('%s', (_label, bytes, message) => {
    const check = inspectEnvironment(bytes);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.message).toContain(message);
  });

  it('a map wider than the cap is refused from its header, without allocating its pixels', () => {
    // Header only: 8192 × 4096 would be 512 MB of floats if it were decoded.
    const check = inspectEnvironment(new TextEncoder().encode('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 4096 +X 8192\n'));
    expect(check).toEqual({ ok: false, message: 'The map is 8192 × 4096; the largest accepted is 4096 × 2048. Download a smaller version.' });
  });

  it('a file over the byte cap is refused by size', () => {
    const check = inspectEnvironment(hdr(16, 8), { maxBytes: 100, maxFileWidth: 4096, maxKeptWidth: 2048 });
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.message).toMatch(/^The file is 0\.0 MB; environment maps are limited to /);
  });

  it('truncated pixel data is reported as damage, not thrown', () => {
    const whole = hdr(16, 8);
    const parsed = parseEnvironment(whole.subarray(0, whole.length - 40), 'x');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.message).toBe('The .hdr pixel data could not be read (118 of 128 pixels present). The file is damaged.');
  });
});

describe('R6.7: decoding', () => {
  it('decodes RGBE to linear floats as three does (mantissa × 2^(e − 128) / 255)', () => {
    const parsed = parseEnvironment(hdr(16, 8), 'x');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.environment).toMatchObject({ kind: 'environment', assetId: 'x', width: 16, height: 8 });
    const [r, g, b, a] = Array.from(parsed.environment.data.subarray(0, 4));
    expect(r).toBeCloseTo(256 / 255, 6);
    expect(g).toBeCloseTo(128 / 255, 6);
    expect(b).toBeCloseTo(64 / 255, 6);
    expect(a).toBe(1);
  });

  it('the committed CC0 fixture is the 256 × 128 studio map, bright where its softboxes are', () => {
    const map = studio();
    expect([map.width, map.height]).toEqual([256, 128]);
    let max = 0;
    for (let i = 0; i < map.data.length; i += 4) max = Math.max(max, map.data[i]!);
    expect(max).toBeGreaterThan(100); // a light source, not a photo of one: HDR
  });

  it('a map wider than the kept width is halved in linear light, and the import says so', () => {
    const parsed = parseEnvironment(studioBytes(), STUDIO_ID, { maxBytes: 1e9, maxFileWidth: 4096, maxKeptWidth: 64 });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect([parsed.environment.width, parsed.environment.height]).toEqual([64, 32]);
    expect(parsed.notes).toEqual(['The 256 × 128 map was reduced to 64 × 32; lighting is unaffected.']);
  });

  it('halving averages radiance (a 2 × 2 box), so total light is kept', () => {
    const data = new Float32Array([0, 0, 0, 1, 4, 4, 4, 1, 8, 8, 8, 1, 100, 100, 100, 1].concat(new Array(16).fill(0)));
    const small = halve({ width: 4, height: 2, data });
    expect(small.width).toBe(2);
    expect(small.height).toBe(1);
    // Top-left 2×2 block: (0, 4) over (0, 0) → 1; top-right: (8, 100) over (0, 0) → 27.
    expect(small.data[0]).toBe(1);
    expect(small.data[4]).toBe(27);
  });
});

describe('R6.7: the document', () => {
  it('a scene without an environment reads unchanged — earlier scenes gain no field', () => {
    const { doc, layerId } = sceneDoc();
    expect('environment' in sceneOf(doc, layerId)).toBe(false);
    const read = validateScene3D(sceneOf(doc, layerId));
    expect('environment' in read.scene).toBe(false);
  });

  it('the stored environment is normalised: intensity clamped, malformed dropped with an issue', () => {
    const base = sceneOf(sceneDoc().doc, sceneDoc().layerId);
    expect(validateScene3D({ ...base, environment: { assetId: 'a', intensity: 1e6, background: true } }).scene.environment)
      .toEqual({ assetId: 'a', intensity: 10, background: true });
    expect(validateScene3D({ ...base, environment: { assetId: 'a' } }).scene.environment).toEqual({ assetId: 'a', intensity: 1, background: false });
    const bad = validateScene3D({ ...base, environment: { intensity: 2 } });
    expect(bad.scene.environment).toBeNull();
    expect(bad.issues.map((i) => i.path)).toContain('scene3d.environment');
  });

  it('the validator requires the environment to name a declared environment asset', () => {
    const { doc, layerId } = litDoc();
    expect(issuesOf(doc)).toEqual([]);
    const missing = { ...doc, assets: [] };
    expect(issuesOf(missing).join('\n')).toContain(`references environment "${STUDIO_ID}", which is not in the project's assets manifest`);
    const wrongKind = { ...doc, assets: [{ ...studioAsset(), kind: 'image' as const }] };
    expect(issuesOf(wrongKind).join('\n')).toContain(`references "${STUDIO_ID}", which is a image asset, not an environment map`);
    expect(sceneOf(doc, layerId).environment?.assetId).toBe(STUDIO_ID);
  });

  it('survives a save and a reload (schema v8)', () => {
    const { doc, layerId } = litDoc();
    const changed = updateSceneEnvironment(doc, layerId, { intensity: 0.5, background: true });
    const back = deserializeProject(serializeProject(changed));
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(sceneOf(back.document, layerId).environment).toEqual({ assetId: STUDIO_ID, intensity: 0.5, background: true });
    expect(back.document.assets?.find((a) => a.id === STUDIO_ID)?.kind).toBe('environment');
  });
});

describe('R6.7: commands', () => {
  it('lighting a layer declares the asset and keeps an earlier intensity and background', () => {
    const { doc, layerId } = litDoc();
    expect(doc.assets?.filter((a) => a.id === STUDIO_ID)).toHaveLength(1);
    const tuned = updateSceneEnvironment(doc, layerId, { intensity: 2, background: true });
    const swapped = setSceneEnvironmentAsset(tuned, layerId, studioAsset({ id: 'asset-other', name: 'other.hdr' }));
    if ('refused' in swapped) throw new Error(swapped.refused);
    expect(sceneOf(swapped.doc, layerId).environment).toEqual({ assetId: 'asset-other', intensity: 2, background: true });
  });

  it('refuses a non-environment asset and a non-3D layer', () => {
    const { doc, layerId } = sceneDoc();
    expect(setSceneEnvironmentAsset(doc, layerId, studioAsset({ kind: 'image' }))).toEqual({ refused: '“studio.hdr” is not an environment map.' });
    expect(setSceneEnvironmentAsset(doc, 'nope', studioAsset())).toEqual({ refused: 'Environment maps light 3D layers. Select a 3D layer first.' });
  });

  it('clamps intensity, ignores a non-number, and removes the environment with null', () => {
    const { doc, layerId } = litDoc();
    expect(sceneOf(updateSceneEnvironment(doc, layerId, { intensity: 99 }), layerId).environment?.intensity).toBe(10);
    expect(sceneOf(updateSceneEnvironment(doc, layerId, { intensity: -1 }), layerId).environment?.intensity).toBe(0);
    expect(sceneOf(updateSceneEnvironment(doc, layerId, { intensity: Number.NaN }), layerId).environment?.intensity).toBe(1);
    expect(sceneOf(updateSceneEnvironment(doc, layerId, null), layerId).environment).toBeNull();
  });
});

describe('R6.7: evaluation and the scene hash', () => {
  it('a decoded map reaches the node; without it the node keeps the settings, a null map, and a note', () => {
    const { doc } = litDoc();
    const map = studio();
    const lit = nodeOf(doc, new Map([[STUDIO_ID, map]]));
    expect(lit.node.environment).toEqual({ assetId: STUDIO_ID, intensity: 1, background: false, map });
    expect(lit.notes).toEqual([]);
    const pending = nodeOf(doc);
    expect(pending.node.environment).toEqual({ assetId: STUDIO_ID, intensity: 1, background: false, map: null });
    expect(pending.notes).toEqual(['the environment map is not loaded, so the scene is lit by its lights only']);
  });

  it('a scene without an environment has none on its node and no note', () => {
    const { node, notes } = nodeOf(sceneDoc().doc);
    expect(node.environment).toBeNull();
    expect(notes).toEqual([]);
  });

  it('the hash changes with the map, its intensity, its background flag, and whether it has loaded', () => {
    const { doc, layerId } = litDoc();
    const map = studio();
    const maps = new Map([[STUDIO_ID, map]]);
    const base = hashSceneNode(nodeOf(doc, maps).node);
    const variants = [
      hashSceneNode(nodeOf(doc).node),
      hashSceneNode(nodeOf(sceneDoc().doc).node),
      hashSceneNode(nodeOf(updateSceneEnvironment(doc, layerId, { intensity: 0.5 }), maps).node),
      hashSceneNode(nodeOf(updateSceneEnvironment(doc, layerId, { background: true }), maps).node),
    ];
    expect(new Set([base, ...variants]).size).toBe(5);
  });
});

describe('R6.7: the scene graph', () => {
  const nodeWith = (environment: NonNullable<Scene3DNode['environment']> | null): Scene3DNode => ({ ...nodeOf(sceneDoc().doc).node, environment });
  const map2x1 = (id: string, top: number, bottom: number): Scene3DEnvironmentIr => ({
    kind: 'environment', assetId: id, width: 2, height: 1 * 2, data: new Float32Array([top, top, top, 1, top, top, top, 1, bottom, bottom, bottom, 1, bottom, bottom, bottom, 1]),
  });

  it('a loaded map becomes the scene environment: an equirectangular half-float texture at the set intensity', () => {
    const cache = createSceneCache();
    const handle = buildOrUpdate(nodeWith({ assetId: 'm', intensity: 0.7, background: false, map: map2x1('m', 2, 0) }), cache, null);
    const texture = handle.scene.environment as DataTexture;
    expect(texture).toBeInstanceOf(DataTexture);
    expect(texture.mapping).toBe(EquirectangularReflectionMapping);
    expect(texture.type).toBe(HalfFloatType);
    expect(handle.scene.environmentIntensity).toBe(0.7);
    expect(handle.scene.background).toBeNull();
  });

  it('rows are flipped: the map’s top row is the texture’s last (v = 1, which three puts at +Y)', () => {
    const handle = buildOrUpdate(nodeWith({ assetId: 'm', intensity: 1, background: false, map: map2x1('m', 2, 0) }), createSceneCache(), null);
    const data = (handle.scene.environment as DataTexture).image.data as Uint16Array;
    expect(DataUtils.fromHalfFloat(data[0]!)).toBe(0); // first texture row = map bottom
    expect(DataUtils.fromHalfFloat(data[8]!)).toBe(2); // last texture row = map top
  });

  it('the background shows the map only when asked; an unloaded map or none leaves the scene unlit by one', () => {
    const cache = createSceneCache();
    const shown = buildOrUpdate(nodeWith({ assetId: 'm', intensity: 1, background: true, map: map2x1('m', 1, 0) }), cache, null);
    expect(shown.scene.background).toBe(shown.scene.environment);
    const pending = buildOrUpdate(nodeWith({ assetId: 'm', intensity: 1, background: true, map: null }), cache, shown);
    expect(pending.scene.environment).toBeNull();
    expect(pending.scene.background).toBeNull();
    const none = buildOrUpdate(nodeWith(null), cache, pending);
    expect(none.scene.environment).toBeNull();
  });

  it('a map is uploaded once per asset, and at most a few are kept (least recently used evicted and disposed)', () => {
    const cache = createSceneCache();
    let handle = buildOrUpdate(nodeWith({ assetId: 'a', intensity: 1, background: false, map: map2x1('a', 1, 0) }), cache, null);
    const first = handle.scene.environment as DataTexture;
    handle = buildOrUpdate(nodeWith({ assetId: 'a', intensity: 2, background: false, map: map2x1('a', 1, 0) }), cache, handle);
    expect(handle.scene.environment).toBe(first);
    let disposed = 0;
    first.addEventListener('dispose', () => { disposed += 1; });
    for (let i = 0; i < ENVIRONMENT_CACHE_SIZE; i += 1) {
      handle = buildOrUpdate(nodeWith({ assetId: `b${String(i)}`, intensity: 1, background: false, map: map2x1(`b${String(i)}`, 1, 0) }), cache, handle);
    }
    expect(cache.environments.size).toBe(ENVIRONMENT_CACHE_SIZE);
    expect(cache.environments.has('a')).toBe(false);
    expect(disposed).toBe(1);
    cache.dispose();
    expect(cache.environments.size).toBe(0);
  });
});

describe('R6.7: the package', () => {
  it('a lit scene references its map, so a package travels with it and is refused without it', async () => {
    const { doc } = litDoc();
    expect(referencedAssetIds(doc)).toContain(STUDIO_ID);
    const without = await readPackage(await buildPackage({ document: doc }));
    expect(without.ok).toBe(false);
    if (!without.ok) expect(without.error.message).toContain(STUDIO_ID);
    const bytes = studioBytes();
    const read = await readPackage(await buildPackage({
      document: doc,
      assets: [{ id: STUDIO_ID, mimeType: 'image/vnd.radiance', bytes, width: 256, height: 128, colourSpace: 'srgb', kind: 'environment' }],
    }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.manifest.assets[0]).toMatchObject({ id: STUDIO_ID, kind: 'environment' });
    expect(Buffer.from(read.value.assets[0]!.bytes).equals(Buffer.from(bytes))).toBe(true);
  });
});
