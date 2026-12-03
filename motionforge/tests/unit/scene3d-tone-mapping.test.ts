/**
 * R6 follow-up F3: tone mapping, below the GPU.
 *
 * R6.7 shipped with "no tone mapping: a bright environment map washes out highlights at intensity
 * 1". A scene now carries an optional curve and exposure. These tests pin the document side (the
 * field is optional, normalised and survives save/load), the command (`none` removes the field),
 * the evaluator (passes it to the IR), the scene hash (the preview must redraw when it changes) and
 * the render port (a tone-mapped scene is drawn through the renderer's tone-mapped path, an
 * untone-mapped one exactly as before, and a renderer that cannot tone map says so). What the
 * curve does to pixels is in `tests/gpu/scene3d-model.spec.ts` (F3 cases).
 */
import { describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import {
  createProject,
  deserializeProject,
  primaryComposition,
  serializeProject,
  validateScene3D,
  DEFAULT_SCENE_3D,
  type ProjectDocument,
} from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import type { Scene3DNode } from '@mf/ir';
import { buildOrUpdate, createSceneCache, renderScene, type Scene3DRendererLike } from '@mf/scene3d';
import { create3dLayer } from '../../apps/motionforge/src/commands/layerCommands.js';
import { updateSceneToneMapping } from '../../apps/motionforge/src/commands/scene3dCommands.js';
import { hashSceneNode } from '../../apps/motionforge/src/platform/scene3d-runtime.js';
import { sceneNodeWithX } from '../support/scene3d-node.js';

function sceneDoc(): { doc: ProjectDocument; layerId: string } {
  const ids = sequentialIdSource(0);
  const base = createProject({ name: 'Tone', ids });
  const created = create3dLayer(base, primaryComposition(base)!.id as string, ids)!;
  return { doc: created.doc, layerId: created.layerId! };
}
const sceneOf = (doc: ProjectDocument, layerId: string) => doc.compositions.flatMap((c) => c.layers).find((l) => l.id === layerId)!.scene!;
const nodeOf = (doc: ProjectDocument): Scene3DNode => {
  const e = evaluateFrame(doc, 0, {});
  if (!e.ok) throw new Error(e.detail);
  return e.frame.nodes.find((n) => n.kind === 'scene3d') as unknown as Scene3DNode;
};

describe('F3: the document field', () => {
  it('is absent from a new scene and from every earlier scene (absent = no curve, as before)', () => {
    const { doc, layerId } = sceneDoc();
    expect('toneMapping' in sceneOf(doc, layerId)).toBe(false);
    expect('toneMapping' in validateScene3D(DEFAULT_SCENE_3D).scene).toBe(false);
  });

  it('is normalised: exposure clamped to ±10 EV, a missing exposure is 0, an unknown curve is dropped with an issue', () => {
    expect(validateScene3D({ ...DEFAULT_SCENE_3D, toneMapping: { operator: 'agx', exposure: 99 } }).scene.toneMapping).toEqual({ operator: 'agx', exposure: 10 });
    expect(validateScene3D({ ...DEFAULT_SCENE_3D, toneMapping: { operator: 'aces' } }).scene.toneMapping).toEqual({ operator: 'aces', exposure: 0 });
    const bad = validateScene3D({ ...DEFAULT_SCENE_3D, toneMapping: { operator: 'filmic-ish', exposure: 1 } });
    expect(bad.scene.toneMapping).toBeNull();
    expect(bad.issues.map((i) => i.path)).toContain('scene3d.toneMapping');
    const nan = validateScene3D({ ...DEFAULT_SCENE_3D, toneMapping: { operator: 'neutral', exposure: 'bright' } });
    expect(nan.scene.toneMapping).toEqual({ operator: 'neutral', exposure: 0 });
    expect(nan.issues.map((i) => i.path)).toContain('scene3d.toneMapping.exposure');
  });

  it('survives save and load', () => {
    const { doc, layerId } = sceneDoc();
    const mapped = updateSceneToneMapping(doc, layerId, { operator: 'neutral', exposure: -1.5 });
    const back = deserializeProject(serializeProject(mapped));
    if (!back.ok) throw new Error(back.error.message);
    expect(sceneOf(back.document, layerId).toneMapping).toEqual({ operator: 'neutral', exposure: -1.5 });
  });
});

describe('F3: the command', () => {
  it('sets the curve, then the exposure, keeping the other', () => {
    const { doc, layerId } = sceneDoc();
    const a = updateSceneToneMapping(doc, layerId, { operator: 'aces' });
    expect(sceneOf(a, layerId).toneMapping).toEqual({ operator: 'aces', exposure: 0 });
    const b = updateSceneToneMapping(a, layerId, { exposure: 2.5 });
    expect(sceneOf(b, layerId).toneMapping).toEqual({ operator: 'aces', exposure: 2.5 });
    const c = updateSceneToneMapping(b, layerId, { operator: 'reinhard' });
    expect(sceneOf(c, layerId).toneMapping).toEqual({ operator: 'reinhard', exposure: 2.5 });
  });

  it('`none` removes the field, so turned-off and never-used serialise the same', () => {
    const { doc, layerId } = sceneDoc();
    const off = updateSceneToneMapping(updateSceneToneMapping(doc, layerId, { operator: 'agx', exposure: 1 }), layerId, { operator: 'none' });
    expect('toneMapping' in sceneOf(off, layerId)).toBe(false);
    expect(serializeProject(off)).toBe(serializeProject(doc));
  });

  it('clamps exposure, ignores a non-finite one and an unknown curve, and returns the same document for no change', () => {
    const { doc, layerId } = sceneDoc();
    const a = updateSceneToneMapping(doc, layerId, { operator: 'aces', exposure: -50 });
    expect(sceneOf(a, layerId).toneMapping).toEqual({ operator: 'aces', exposure: -10 });
    expect(updateSceneToneMapping(a, layerId, { exposure: Number.NaN })).toBe(a);
    expect(updateSceneToneMapping(a, layerId, { operator: 'sepia' as never })).toBe(a);
    expect(updateSceneToneMapping(doc, layerId, { operator: 'none' })).toBe(doc);
  });
});

describe('F3: evaluation and the scene hash', () => {
  it('the evaluator puts the curve on the IR node; none puts nothing there', () => {
    const { doc, layerId } = sceneDoc();
    expect(nodeOf(doc).toneMapping ?? null).toBeNull();
    expect(nodeOf(updateSceneToneMapping(doc, layerId, { operator: 'agx', exposure: 0.5 })).toneMapping).toEqual({ operator: 'agx', exposure: 0.5 });
    // A file may store `none` explicitly (the schema keeps what it reads); it evaluates as absent.
    const explicitNone = { ...doc, compositions: doc.compositions.map((c) => ({ ...c, layers: c.layers.map((l) => (l.id === layerId ? { ...l, scene: { ...l.scene!, toneMapping: { operator: 'none' as const, exposure: 2 } } } : l)) })) };
    expect('toneMapping' in nodeOf(explicitNone)).toBe(false);
  });

  it('the hash changes with the curve and with exposure, and absent equals none', () => {
    const a = sceneNodeWithX(1);
    const aces = { ...a, toneMapping: { operator: 'aces' as const, exposure: 0 } };
    expect(hashSceneNode(aces)).not.toBe(hashSceneNode(a));
    expect(hashSceneNode({ ...a, toneMapping: { operator: 'agx' as const, exposure: 0 } })).not.toBe(hashSceneNode(aces));
    expect(hashSceneNode({ ...a, toneMapping: { operator: 'aces' as const, exposure: 1 } })).not.toBe(hashSceneNode(aces));
    expect(hashSceneNode({ ...a, toneMapping: { operator: 'none' as const, exposure: 3 } })).toBe(hashSceneNode(a));
    expect(hashSceneNode({ ...a, toneMapping: null })).toBe(hashSceneNode(a));
  });
});

describe('F3: the render port', () => {
  const recorder = (withToneMapping: boolean) => {
    const calls: string[] = [];
    const renderer: Scene3DRendererLike = {
      backend: { isWebGPUBackend: true },
      setSize: () => undefined,
      setRenderTarget: () => undefined,
      render: () => { calls.push('render'); },
      ...(withToneMapping ? { renderToneMapped: (_s: unknown, _c: unknown, target: unknown, m: { operator: string; exposure: number }) => { calls.push(`tone:${m.operator}:${String(m.exposure)}:${String((target as { id: string }).id)}`); } } : {}),
    };
    return { calls, renderer };
  };
  const draw = (node: Scene3DNode, renderer: Scene3DRendererLike) =>
    renderScene({ ir: node, handle: buildOrUpdate(node, createSceneCache(), null), target: { width: 4, height: 4, texture: {} }, device: {}, renderer, attach: () => ({ id: 'T' }) });

  it('a tone-mapped scene goes through the renderer’s tone-mapped path, into the attached target, with its curve and exposure', () => {
    const { calls, renderer } = recorder(true);
    const result = draw({ ...sceneNodeWithX(1), toneMapping: { operator: 'neutral', exposure: -2 } }, renderer);
    expect(calls).toEqual(['tone:neutral:-2:T']);
    expect(result).toMatchObject({ rendered: true, reason: null });
  });

  it('an untone-mapped scene (absent, null or none) is drawn exactly as before', () => {
    for (const toneMapping of [undefined, null, { operator: 'none' as const, exposure: 4 }]) {
      const { calls, renderer } = recorder(true);
      const node = { ...sceneNodeWithX(1), ...(toneMapping === undefined ? {} : { toneMapping }) };
      expect(draw(node, renderer)).toMatchObject({ rendered: true, reason: null });
      expect(calls).toEqual(['render']);
    }
  });

  it('a renderer that cannot tone map draws without the curve and says so', () => {
    const { calls, renderer } = recorder(false);
    const result = draw({ ...sceneNodeWithX(1), toneMapping: { operator: 'aces', exposure: 0 } }, renderer);
    expect(calls).toEqual(['render']);
    expect(result).toMatchObject({ rendered: true, reason: 'this renderer cannot tone map; drawn without the curve' });
  });
});
