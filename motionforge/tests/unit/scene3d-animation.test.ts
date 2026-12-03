// @vitest-environment jsdom
/**
 * R8.8: glTF animation — clips read from the file (node TRS, skins, morph targets), sampled with
 * glTF's STEP / LINEAR / CUBICSPLINE rules, posed on the CPU as a pure function of (model, clip,
 * time), and drawn by the scene graph adapter. Fixture: `animated-rig.glb`, generated in-house by
 * `tools/make-model-fixtures.mjs`; its every vertex and key is described there.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { BufferGeometry, Group, Mesh } from 'three';
import { MODEL_LIMITS, buildOrUpdate, createSceneCache, inspectModel, parseModel, poseModel, sampleChannel } from '@mf/scene3d';
import type { Scene3DChannelIr, Scene3DModelIr, Scene3DNode, Scene3DObjectIr } from '@mf/ir';
import { fixtureBytes } from '../support/model-fixtures.js';
import { sceneNodeWithX } from '../support/scene3d-node.js';

const rig = () => fixtureBytes('animated-rig.glb');
let model: Scene3DModelIr;

beforeAll(async () => {
  const r = await parseModel(rig(), 'asset-rig');
  if (!r.ok) throw new Error(r.message);
  model = r.model;
});

/** xyz of vertex `i` of a flat array. */
const vertex = (a: ArrayLike<number>, i: number): number[] => [a[i * 3]!, a[i * 3 + 1]!, a[i * 3 + 2]!];
const close = (actual: readonly number[], expected: readonly number[], digits = 5): void => {
  expect(actual.length).toBe(expected.length);
  actual.forEach((v, i) => expect(v, `component ${String(i)} of [${actual.join(', ')}]`).toBeCloseTo(expected[i]!, digits));
};
const S22 = Math.sin(Math.PI / 8);
const C22 = Math.cos(Math.PI / 8);

describe('reading a model\'s animation (R8.8)', () => {
  it('keeps the node hierarchy, the skin, the morph target and both clips; nothing is reported as dropped', async () => {
    const r = await parseModel(rig(), 'asset-rig');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.warnings).toEqual([]);
    expect(r.inspection.ignored).toEqual([]);
    const rigIr = r.model.rig!;
    expect(rigIr.nodes.map((n) => [n.name, n.parent])).toEqual([['Rig', -1], ['Elbow', 0], ['Arm', -1], ['Flag', -1]]);
    expect(rigIr.nodes[1]!.translation).toEqual([0, 1, 0]);
    expect(rigIr.clips.map((c) => [c.name, c.duration])).toEqual([['Bend', 2], ['Wave', 1]]);
    expect(rigIr.skins).toHaveLength(1);
    expect(rigIr.skins[0]!.joints).toEqual([0, 1]);
    expect(Array.from(rigIr.skins[0]!.inverseBindMatrices.subarray(16, 32))).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1]);
    // Mesh 0 is the arm (skinned, on node Arm); mesh 1 the flag (one morph target, on node Flag).
    expect(r.model.meshes).toHaveLength(2);
    expect(rigIr.meshes.map((m) => [m.node, m.skin, m.morphPositions.length])).toEqual([[2, 0, 0], [3, -1, 1]]);
    expect(rigIr.meshes[1]!.morphWeights).toEqual([0]);
    expect(vertex(rigIr.meshes[1]!.morphPositions[0]!, 2)).toEqual([0, expect.closeTo(0.4, 6), expect.closeTo(0.3, 6)]);
    // The ring at y = 1 is weighted half to each joint; weights sum to 1 everywhere.
    const weights = rigIr.meshes[0]!.weights!;
    for (let v = 0; v < weights.length / 4; v += 1) expect(weights[v * 4]! + weights[v * 4 + 1]! + weights[v * 4 + 2]! + weights[v * 4 + 3]!).toBeCloseTo(1, 6);
    expect(Array.from(weights.subarray(8 * 4, 8 * 4 + 2))).toEqual([0.5, 0.5]);
  });

  it('a model without animation has no rig, and parses exactly as before', async () => {
    const r = await parseModel(fixtureBytes('textured-crate.glb'), 'asset-crate');
    expect(r.ok && r.model.rig).toBeUndefined();
  });

  it('refuses a skin with more joints, or a mesh with more morph targets, than the caps, with a sentence', () => {
    const joints = inspectModel(rig(), { ...MODEL_LIMITS, maxJointsPerSkin: 1 });
    expect(joints).toEqual({ ok: false, message: 'A skin in the model has 2 joints; the limit is 1. Simplify its skeleton and export again.' });
    const morphs = inspectModel(rig(), { ...MODEL_LIMITS, maxMorphTargets: 0 });
    expect(morphs).toEqual({ ok: false, message: 'A mesh in the model has 1 morph target; the limit is 0. Remove unused shape keys and export again.' });
    expect(MODEL_LIMITS.maxJointsPerSkin).toBe(128);
    expect(MODEL_LIMITS.maxMorphTargets).toBe(16);
  });
});

describe('sampling a channel: glTF\'s three interpolations', () => {
  const channel = (c: Partial<Scene3DChannelIr> & Pick<Scene3DChannelIr, 'path' | 'interpolation' | 'times' | 'values'>): Scene3DChannelIr => ({ node: 0, ...c });

  it('LINEAR rotation is spherical, on the shorter arc', () => {
    const bend = model.rig!.clips[0]!.channels.find((c) => c.path === 'rotation')!;
    expect(bend.interpolation).toBe('LINEAR');
    close(sampleChannel(bend, 0.5, []), [0, 0, S22, C22]); // 45° about Z, not a normalised lerp of the ends
    close(sampleChannel(bend, 1, []), [0, 0, Math.SQRT1_2, Math.SQRT1_2]);
    // Shorter arc: q and −q are the same rotation, so 0° → (−90° written as −q) passes through 45°.
    const flipped = channel({ path: 'rotation', interpolation: 'LINEAR', times: new Float32Array([0, 1]), values: new Float32Array([0, 0, 0, 1, 0, 0, -Math.SQRT1_2, -Math.SQRT1_2]) });
    close(sampleChannel(flipped, 0.5, []).map(Math.abs), [0, 0, S22, C22]);
  });

  it('LINEAR translation, and the ends hold before the first key and after the last', () => {
    const c = channel({ path: 'translation', interpolation: 'LINEAR', times: new Float32Array([1, 3]), values: new Float32Array([0, 0, 0, 2, 4, 6]) });
    close(sampleChannel(c, 2, []), [1, 2, 3]);
    close(sampleChannel(c, 0, []), [0, 0, 0]);
    close(sampleChannel(c, 9, []), [2, 4, 6]);
  });

  it('STEP holds each key until the next', () => {
    const hop = model.rig!.clips[1]!.channels.find((c) => c.path === 'translation')!;
    expect(hop.interpolation).toBe('STEP');
    close(sampleChannel(hop, 0.49, []), [0, 0, 0]);
    close(sampleChannel(hop, 0.5, []), [0, 0.25, 0]);
  });

  it('CUBICSPLINE is glTF\'s Hermite spline, tangents scaled by the key interval', () => {
    const wave = model.rig!.clips[1]!.channels.find((c) => c.path === 'weights')!;
    expect(wave.interpolation).toBe('CUBICSPLINE');
    close(sampleChannel(wave, 0.25, []), [0.15625]);
    close(sampleChannel(wave, 0.5, []), [0.5]);
    // With tangents: v0 = 0, b0 = 2 (out), v1 = 1, a1 = 0, over a 2 s interval, at s = 0.5:
    // h10 · td · b0 = 0.125 · 2 · 2 = 0.5, h01 · v1 = 0.5 → 1.
    const c = channel({ path: 'weights', interpolation: 'CUBICSPLINE', times: new Float32Array([0, 2]), values: new Float32Array([0, 0, 2, 0, 1, 0]) });
    close(sampleChannel(c, 1, []), [1]);
  });
});

describe('posing a model: a pure function of (model, clip, time)', () => {
  it('skinning: Bend at 1 s folds the arm 90° at the elbow; the half-weighted ring lands halfway', () => {
    const pose = poseModel(model, { clip: 0, time: 1 })!;
    const arm = pose.meshes[0]!;
    expect(arm.matrix).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); // skinned: model space
    close(vertex(arm.positions!, 0), [-0.2, 0, -0.2]); // bottom ring: Rig only, unmoved
    // Top ring (−0.2, 2, −0.2): 1 m above the elbow, rotated 90° about Z → (−1, 0.8, −0.2).
    close(vertex(arm.positions!, 16), [-1, 0.8, -0.2]);
    // Middle ring (0.2, 1, −0.2): half unmoved, half rotated to (0, 1.2) → (0.1, 1.1, −0.2).
    close(vertex(arm.positions!, 9), [0.1, 1.1, -0.2]);
    expect(arm.normals).toBeNull(); // the arm stores none; the adapter computes them
  });

  it('a node that is not skinned moves by its matrix, its vertices untouched', () => {
    const flag = poseModel(model, { clip: 0, time: 1 })!.meshes[1]!;
    expect(flag.positions).toBeNull();
    close(flag.matrix.slice(12, 15), [1.2, 0.8, 0]);
  });

  it('morph targets, then the STEP root: Wave at 0.5 s', () => {
    const pose = poseModel(model, { clip: 1, time: 0.5 })!;
    const flag = pose.meshes[1]!;
    close(vertex(flag.positions!, 2), [0.3, 0.3 + 0.5 * 0.4, 0.5 * 0.3]); // weight 0.5
    close(vertex(flag.positions!, 0), [-0.3, -0.3, 0]);
    close(vertex(flag.normals!, 2), [0, 0, 1]); // no normal targets: normals unchanged
    close(flag.matrix.slice(12, 15), [1.2, 0.5, 0]);
    close(vertex(pose.meshes[0]!.positions!, 16), [-0.2, 2.25, -0.2]); // Rig jumped 0.25 m
    const early = poseModel(model, { clip: 1, time: 0.25 })!;
    close(vertex(early.meshes[1]!.positions!, 2), [0.3, 0.3 + 0.15625 * 0.4, 0.15625 * 0.3]);
    close(vertex(early.meshes[0]!.positions!, 16), [-0.2, 2, -0.2]);
  });

  it('at rest the skinned arm is its bind pose: the stored vertices', () => {
    const arm = poseModel(model, { clip: 0, time: 0 })!.meshes[0]!;
    Array.from(arm.positions!).forEach((v, i) => expect(v).toBeCloseTo(model.meshes[0]!.positions[i]!, 6));
  });

  it('the same inputs give the same pose, whatever was posed before (scrubbing is frame-accurate)', () => {
    const fresh = poseModel(model, { clip: 0, time: 40 / 30 })!;
    poseModel(model, { clip: 0, time: 100 / 30 });
    poseModel(model, { clip: 1, time: 0.7 });
    const again = poseModel(model, { clip: 0, time: 40 / 30 })!;
    expect(Array.from(again.meshes[0]!.positions!)).toEqual(Array.from(fresh.meshes[0]!.positions!));
    expect(again.meshes[1]!.matrix).toEqual(fresh.meshes[1]!.matrix);
  });

  it('no rig or no such clip: no pose (the stored meshes are drawn)', () => {
    expect(poseModel(model, { clip: 2, time: 0 })).toBeNull();
    expect(poseModel({ ...model, rig: undefined } as unknown as Scene3DModelIr, { clip: 0, time: 0 })).toBeNull();
  });
});

describe('the scene graph draws the pose', () => {
  const modelObject = (animation?: { clip: number; time: number }): Scene3DObjectIr => {
    const base = sceneNodeWithX(0).objects[0]!;
    return { ...base, id: 'm', primitive: 'model', geometry: {}, model, ...(animation ? { animation } : {}) };
  };
  const node = (o: Scene3DObjectIr): Scene3DNode => ({ ...sceneNodeWithX(0), objects: [o] });
  const parts = (handle: ReturnType<typeof buildOrUpdate>) => (handle.objects.get('m') as Group).children as Mesh[];
  const positionsOf = (mesh: Mesh) => Array.from((mesh.geometry as BufferGeometry).getAttribute('position').array);

  it('a clip deforms the skinned mesh and moves the rigid one; a new time updates them in place', () => {
    const cache = createSceneCache();
    const still = buildOrUpdate(node(modelObject()), cache, null);
    const restArm = positionsOf(parts(still)[0]!);
    const bent = buildOrUpdate(node(modelObject({ clip: 0, time: 1 })), cache, still);
    const [arm, flag] = parts(bent);
    close(vertex(positionsOf(arm!), 16), [-1, 0.8, -0.2]);
    close(Array.from(flag!.matrix.elements.slice(12, 15)), [1.2, 0.8, 0]);
    expect((arm!.geometry as BufferGeometry).getAttribute('normal')).toBeTruthy();
    const later = buildOrUpdate(node(modelObject({ clip: 0, time: 2 })), cache, bent);
    expect(parts(later)[0]).toBe(arm); // same mesh, updated
    close(vertex(positionsOf(parts(later)[0]!), 16), [-0.2, 2, -0.2]);
    // Back to no clip from a bent pose (Bend at 2 s is the rest pose, so it would hide a stale
    // deformed geometry): exactly the stored geometry again, shared through the cache.
    const bentAgain = buildOrUpdate(node(modelObject({ clip: 0, time: 1 })), cache, later);
    const back = buildOrUpdate(node(modelObject()), cache, bentAgain);
    expect(positionsOf(parts(back)[0]!)).toEqual(restArm);
    expect(parts(back)[0]!.geometry).toBe(parts(still)[0]!.geometry);
    close(Array.from(parts(back)[1]!.matrix.elements.slice(12, 15)), [1.2, 0.5, 0]);
  });

  it('stored normals turn with the skin, and are updated in place when the time changes', () => {
    // The fixture's arm stores no normals (the adapter computes them); give it some, all +X.
    const arm = model.meshes[0]!;
    const withNormals: Scene3DModelIr = { ...model, meshes: [{ ...arm, normals: new Float32Array(arm.positions.length).map((_, i) => (i % 3 === 0 ? 1 : 0)) }, ...model.meshes.slice(1)] };
    const object = (time: number): Scene3DObjectIr => ({ ...modelObject({ clip: 0, time }), model: withNormals });
    const cache = createSceneCache();
    const normalsOf = (handle: ReturnType<typeof buildOrUpdate>) => Array.from((parts(handle)[0]!.geometry as BufferGeometry).getAttribute('normal').array);
    const half = buildOrUpdate(node(object(0.5)), cache, null);
    const full = buildOrUpdate(node(object(1)), cache, half);
    const expected = poseModel(withNormals, { clip: 0, time: 1 })!.meshes[0]!.normals!;
    // Vertex 16 is on the top ring, fully on the elbow: at 90° its +X normal points +Y.
    close(vertex(normalsOf(full), 16), [0, 1, 0]);
    expect(normalsOf(full)).toEqual(Array.from(expected));
  });

  it('an animated object owns its deformed geometry and releases it; the cache holds only the shared one', () => {
    const cache = createSceneCache();
    const a = buildOrUpdate(node(modelObject({ clip: 1, time: 0.5 })), cache, null);
    const deformed = parts(a)[1]!.geometry as BufferGeometry;
    let disposed = false;
    deformed.addEventListener('dispose', () => { disposed = true; });
    buildOrUpdate({ ...sceneNodeWithX(0), objects: [] }, cache, a);
    expect(disposed).toBe(true);
    expect(cache.geometry.size).toBe(0);
  });
});
