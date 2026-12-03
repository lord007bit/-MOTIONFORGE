/**
 * R8.8, document side: a model object's clip in the schema (v11), validated strictly on load and
 * repaired by the scene reader, turned into a clip time by the evaluator from the layer's frame,
 * and absent everywhere it was absent before (a pre-v11 project evaluates unchanged).
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA_VERSION, deserializeProject, serializeProject, validateScene3D, type ModelAnimation, type ProjectDocument } from '@mf/doc';
import { evaluateFrame, modelClipTime } from '@mf/eval';
import { parseModel } from '@mf/scene3d';
import type { Scene3DModelIr, Scene3DNode } from '@mf/ir';
import { fixtureBytes } from '../support/model-fixtures.js';

const anim = (a: Partial<ModelAnimation> = {}): ModelAnimation => ({ clip: 0, speed: 1, offsetFrames: 0, loop: true, ...a });

describe('modelClipTime: frames to clip seconds', () => {
  it('plays at the composition rate, from the offset, at the speed', () => {
    expect(modelClipTime(anim(), 30, 30, 1, 2)).toBe(1);
    expect(modelClipTime(anim({ offsetFrames: 15 }), 30, 30, 1, 2)).toBe(0.5);
    expect(modelClipTime(anim({ speed: 0.5 }), 30, 30, 1, 2)).toBe(0.5);
    expect(modelClipTime(anim(), 30, 30000, 1001, 2)).toBeCloseTo(1.001, 12); // 29.97 fps
  });

  it('loops into [0, duration), backwards and before the offset too; without loop it holds the ends', () => {
    expect(modelClipTime(anim(), 75, 30, 1, 2)).toBeCloseTo(0.5, 12);
    expect(modelClipTime(anim(), 60, 30, 1, 2)).toBe(0); // exactly one loop: the start again
    expect(modelClipTime(anim({ speed: -1 }), 15, 30, 1, 2)).toBeCloseTo(1.5, 12);
    expect(modelClipTime(anim({ offsetFrames: 30 }), 15, 30, 1, 2)).toBeCloseTo(1.5, 12);
    expect(modelClipTime(anim({ loop: false }), 75, 30, 1, 2)).toBe(2);
    expect(modelClipTime(anim({ loop: false, offsetFrames: 30 }), 15, 30, 1, 2)).toBe(0);
  });

  it('a clip of no length, or a nonsense rate, is time 0', () => {
    expect(modelClipTime(anim(), 30, 30, 1, 0)).toBe(0);
    expect(modelClipTime(anim(), 30, 0, 1, 2)).toBe(0);
  });
});

const v10 = () => readFileSync('tests/fixtures/schema/v10-project.json', 'utf8');
/** The v10 fixture with its 3D layer shown and its model object given `animation` (or not). */
function withAnimation(animation: unknown, layerPatch: Record<string, unknown> = {}): string {
  const raw = JSON.parse(v10()) as { schemaVersion: number; compositions: { layers: Record<string, unknown>[] }[] };
  raw.schemaVersion = CURRENT_SCHEMA_VERSION;
  const layer = raw.compositions[0]!.layers.find((l) => l['scene'])!;
  Object.assign(layer, { visible: true }, layerPatch);
  const object = (layer['scene'] as { objects: Record<string, unknown>[] }).objects[0]!;
  if (animation !== undefined) object['animation'] = animation;
  return JSON.stringify(raw);
}
const open = (text: string): ProjectDocument => {
  const r = deserializeProject(text);
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.document;
};
const issuesOf = (text: string): string => {
  const r = deserializeProject(text);
  return r.ok ? '' : JSON.stringify(r.error);
};

describe('schema v11: SceneObject.animation', () => {
  it('a valid clip loads and round-trips unchanged', () => {
    const doc = open(withAnimation({ clip: 1, speed: -0.5, offsetFrames: 12, loop: false }));
    const object = doc.compositions[0]!.layers.find((l) => l.scene)!.scene!.objects[0]!;
    expect(object.animation).toEqual({ clip: 1, speed: -0.5, offsetFrames: 12, loop: false });
    expect(serializeProject(open(serializeProject(doc)))).toBe(serializeProject(doc));
  });

  it('is validated strictly on load, each field with its own sentence', () => {
    expect(issuesOf(withAnimation({ clip: -1, speed: 1, offsetFrames: 0, loop: true }))).toContain('animation.clip');
    expect(issuesOf(withAnimation({ clip: 1.5, speed: 1, offsetFrames: 0, loop: true }))).toContain('must be a clip index from 0 to 1023');
    expect(issuesOf(withAnimation({ clip: 0, speed: 20, offsetFrames: 0, loop: true }))).toContain('animation.speed');
    expect(issuesOf(withAnimation({ clip: 0, speed: 1, offsetFrames: 'x', loop: true }))).toContain('animation.offsetFrames');
    expect(issuesOf(withAnimation({ clip: 0, speed: 1, offsetFrames: 0 }))).toContain('animation.loop');
    expect(issuesOf(withAnimation('walk'))).toContain('must be an object (schema v11)');
  });

  it('the scene reader repairs what it can and drops what it cannot', () => {
    const scene = (animation: unknown) => validateScene3D({ objects: [{ id: 'o', primitive: 'model', modelAssetId: 'a', animation }] });
    const clamped = scene({ clip: 2, speed: 50, offsetFrames: Number.NaN });
    expect(clamped.scene.objects[0]!.animation).toEqual({ clip: 2, speed: 10, offsetFrames: 0, loop: true });
    expect(clamped.issues.map((i) => i.path)).toEqual(['obj.o.animation.speed', 'obj.o.animation.offsetFrames']);
    const exact = scene({ clip: 1, speed: -2, offsetFrames: 7, loop: false });
    expect([exact.scene.objects[0]!.animation, exact.issues]).toEqual([{ clip: 1, speed: -2, offsetFrames: 7, loop: false }, []]);
    const fractional = scene({ clip: 0.5, speed: 1, offsetFrames: 0, loop: true });
    expect(fractional.scene.objects[0]!.animation).toBeUndefined();
    expect(fractional.issues.map((i) => i.path)).toEqual(['obj.o.animation.clip']);
    const dropped = scene({ clip: 'walk' });
    expect(dropped.scene.objects[0]!.animation).toBeUndefined();
    expect(dropped.issues[0]!.message).toMatch(/drawn at rest/);
    // Only model objects play clips.
    expect(validateScene3D({ objects: [{ id: 'b', primitive: 'box', animation: { clip: 0 } }] }).scene.objects[0]!.animation).toBeUndefined();
  });
});

describe('evaluating a model object with a clip', () => {
  let rig: Scene3DModelIr;
  beforeAll(async () => {
    const r = await parseModel(fixtureBytes('animated-rig.glb'), 'asset-crate-v8');
    if (!r.ok) throw new Error(r.message);
    rig = r.model;
  });
  const sceneNode = (doc: ProjectDocument, frame: number, models: ReadonlyMap<string, Scene3DModelIr>) => {
    const e = evaluateFrame(doc, frame, { models });
    if (!e.ok) throw new Error(e.detail);
    const node = e.frame.nodes.find((n) => n.kind === 'scene3d') as Scene3DNode;
    return { node, object: node.objects[0]!, skipped: e.skipped };
  };

  it('the IR carries the clip and its time at the frame, in layer time', () => {
    const doc = open(withAnimation({ clip: 0, speed: 1, offsetFrames: 0, loop: true }));
    expect(sceneNode(doc, 45, new Map([['asset-crate-v8', rig]])).object.animation).toEqual({ clip: 0, time: 1.5 });
    // The layer starts at frame 15: its own frame 30 is composition frame 45.
    const late = open(withAnimation({ clip: 0, speed: 1, offsetFrames: 0, loop: true }, { startFrame: 15 }));
    expect(sceneNode(late, 45, new Map([['asset-crate-v8', rig]])).object.animation).toEqual({ clip: 0, time: 1 });
  });

  it('a clip the model does not have: drawn at rest, and said so', () => {
    const doc = open(withAnimation({ clip: 7, speed: 1, offsetFrames: 0, loop: true }));
    const { object, skipped } = sceneNode(doc, 10, new Map([['asset-crate-v8', rig]]));
    expect(object.animation).toBeUndefined();
    expect(JSON.stringify(skipped)).toContain('the animation chosen for');
    // BUG-58: the layer is drawn, so this is a note, not an omission.
    expect(skipped.filter((s) => s.reason.includes('animation chosen')).map((s) => (s as { drawn?: boolean }).drawn)).toEqual([true]);
  });

  it('no clip chosen (every pre-v11 project): no animation on the IR', () => {
    const doc = open(withAnimation(undefined));
    expect('animation' in sceneNode(doc, 10, new Map([['asset-crate-v8', rig]])).object).toBe(false);
  });
});
