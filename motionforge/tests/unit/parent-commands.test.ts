/**
 * R3.4 — parenting commands. "Kept in place" is measured through the evaluator (the node
 * transforms `evaluateFrame` produces), not through the command's own matrix code, so a shared
 * mistake cannot make both sides agree.
 */
import { describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import { addLayer, createProject, validateProjectDocument, type DocumentKeyframe, type Layer, type ProjectDocument } from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import { mat3FromTRS, type SceneNode } from '@mf/ir';
import {
  decompose,
  groupLayers,
  layerDepths,
  parentCandidates,
  setLayerParent,
  ungroupLayers,
  type ParentRefusal,
  type ReparentEdit,
} from '../../apps/motionforge/src/commands/parentCommands.js';

const T = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 };
const COMP = 'c';

/**
 * Stack (paint order): G1 (group, moved/rotated/scaled 2×) ⊃ B; A (root solid); G2 (group,
 * non-uniform scale 2×1) ⊃ G3 (group) ; S (root solid).
 */
function stack(): ProjectDocument {
  const ids = sequentialIdSource(100);
  let doc = createProject({ ids: sequentialIdSource(), now: () => new Date('2026-11-30T00:00:00Z'), width: 640, height: 360 });
  const comp0 = doc.compositions[0]!;
  doc = { ...doc, compositions: [{ ...comp0, id: COMP as typeof comp0.id }] };
  const add = (name: string, kind: 'solid' | 'group', transform = T) => { doc = addLayer(doc, { ids, compositionId: COMP, name, kind, transform }); };
  add('G1', 'group', { ...T, x: 100, y: 50, rotationDeg: 30, scaleX: 2, scaleY: 2 });
  add('B', 'solid', { ...T, x: 10, y: 5, rotationDeg: 15 });
  add('A', 'solid', { ...T, x: 40, y: 60, rotationDeg: 10, scaleX: 1.5, scaleY: 0.75 });
  add('G2', 'group', { ...T, x: -20, y: 10, scaleX: 2, scaleY: 1 });
  add('G3', 'group');
  add('S', 'solid', { ...T, x: 200, y: 100 });
  const comp = doc.compositions[0]!;
  const id = (n: string) => comp.layers.find((l) => l.name === n)!.id;
  const layers = comp.layers.map((l) =>
    l.name === 'B' ? { ...l, parentId: id('G1') } : l.name === 'G3' ? { ...l, parentId: id('G2') } : l,
  );
  return { ...doc, compositions: [{ ...comp, layers }] };
}

const idOf = (doc: ProjectDocument, name: string) => doc.compositions[0]!.layers.find((l) => l.name === name)!.id as string;
const layerOf = (doc: ProjectDocument, name: string) => doc.compositions[0]!.layers.find((l) => l.name === name)!;
const names = (doc: ProjectDocument) => doc.compositions[0]!.layers.map((l) => l.name);
const issues = (doc: ProjectDocument) => {
  const r = validateProjectDocument(JSON.parse(JSON.stringify(doc)));
  return r.ok ? [] : r.issues.map((i) => `${i.path}: ${i.message}`);
};
/**
 * The layer's node, found through groups, with its *effective* opacity: a group's opacity applies
 * to its composite, so the product along the path is what the viewer sees (for a lone child).
 * Child nodes already carry the accumulated transform.
 */
const node = (doc: ProjectDocument, name: string, frame = 0): SceneNode & { readonly effective: number } => {
  const e = evaluateFrame(doc, frame);
  if (!e.ok) throw new Error(e.detail);
  const want = idOf(doc, name);
  const find = (nodes: readonly SceneNode[], opacity: number): (SceneNode & { effective: number }) | null => {
    for (const n of nodes) {
      const o = opacity * ((n as { opacity?: number }).opacity ?? 1);
      if (n.id === want) return { ...n, effective: o };
      const kids = (n as { children?: readonly SceneNode[] }).children;
      if (n.kind === 'group' && kids) { const hit = find(kids, o); if (hit) return hit; }
    }
    return null;
  };
  const n = find(e.frame.nodes, 1);
  if (!n) throw new Error(`no node for ${name} at ${String(frame)}`);
  return n;
};
const expectSameWorld = (a: ProjectDocument, b: ProjectDocument, name: string, frame = 0) => {
  const ma = (node(a, name, frame) as { transform: { m: readonly number[] } }).transform.m;
  const mb = (node(b, name, frame) as { transform: { m: readonly number[] } }).transform.m;
  ma.forEach((v, i) => { expect(mb[i]).toBeCloseTo(v, 6); });
};
const ok = (r: ReparentEdit | ParentRefusal | null): ReparentEdit => {
  if (!r || 'refused' in r) throw new Error(`expected an edit, got ${JSON.stringify(r)}`);
  return r;
};
const withTracks = (doc: ProjectDocument, tracks: { layer: string; property: string; keys: DocumentKeyframe[] }[]): ProjectDocument => {
  const comp = doc.compositions[0]!;
  return { ...doc, compositions: [{ ...comp, tracks: tracks.map((t) => ({ layerId: idOf(doc, t.layer) as Layer['id'], property: t.property, keys: t.keys })) }] };
};
const lin = (frame: number, value: number): DocumentKeyframe => ({ frame, value, interpolation: 'linear' });

describe('setLayerParent — keeps the layer in place', () => {
  it('into a rotated, uniformly scaled group: exact, valid, and placed at the top of the group', () => {
    const doc = stack();
    const r = ok(setLayerParent(doc, COMP, idOf(doc, 'A'), idOf(doc, 'G1'), 0));
    expect(r.approximate).toBe(false);
    expect(r.label).toBe('Parent “A” to “G1”');
    expect(layerOf(r.doc, 'A').parentId).toBe(idOf(doc, 'G1'));
    expect(names(r.doc)).toEqual(['G1', 'B', 'A', 'G2', 'G3', 'S']);
    expect(issues(r.doc)).toEqual([]);
    expectSameWorld(doc, r.doc, 'A');
  });

  it('out of a group to the root: exact, placed just above the group it left', () => {
    const doc = stack();
    const r = ok(setLayerParent(doc, COMP, idOf(doc, 'B'), null, 0));
    expect(r.approximate).toBe(false);
    expect(r.label).toBe('Unparent “B”');
    expect(layerOf(r.doc, 'B').parentId ?? null).toBeNull();
    expect('parentId' in layerOf(r.doc, 'B')).toBe(false);
    expect(names(r.doc)).toEqual(['G1', 'B', 'A', 'G2', 'G3', 'S']);
    expectSameWorld(doc, r.doc, 'B');
    expect(issues(r.doc)).toEqual([]);
  });

  it('moves the layer in the stack: to the top of the new group, or just above the group it left', () => {
    const doc = stack();
    const into = ok(setLayerParent(doc, COMP, idOf(doc, 'S'), idOf(doc, 'G1'), 0)).doc;
    expect(names(into)).toEqual(['G1', 'B', 'S', 'A', 'G2', 'G3']);
    expectSameWorld(doc, into, 'S');
    // B leaves G1, which still holds S: B lands above the whole G1 block, not inside it.
    const out = ok(setLayerParent(into, COMP, idOf(doc, 'B'), null, 0)).doc;
    expect(names(out)).toEqual(['G1', 'S', 'B', 'A', 'G2', 'G3']);
    // A group moves with its contents.
    const g = ok(setLayerParent(doc, COMP, idOf(doc, 'G2'), idOf(doc, 'G1'), 0)).doc;
    expect(names(g)).toEqual(['G1', 'B', 'G2', 'G3', 'A', 'S']);
    expect(issues(g)).toEqual([]);
  });

  it('round trip: parent then unparent gives back the original numbers', () => {
    const doc = stack();
    const there = ok(setLayerParent(doc, COMP, idOf(doc, 'A'), idOf(doc, 'G1'), 0)).doc;
    const back = ok(setLayerParent(there, COMP, idOf(doc, 'A'), null, 0)).doc;
    const t0 = layerOf(doc, 'A').transform;
    const t1 = layerOf(back, 'A').transform;
    for (const k of ['x', 'y', 'scaleX', 'scaleY', 'rotationDeg', 'opacity'] as const) expect(t1[k]).toBeCloseTo(t0[k], 9);
  });

  it('into a non-uniformly scaled group with a rotated child: shear cannot be held, so it is flagged', () => {
    const doc = stack();
    const r = ok(setLayerParent(doc, COMP, idOf(doc, 'A'), idOf(doc, 'G2'), 0));
    expect(r.approximate).toBe(true);
    // The anchor point still lands exactly where it was; only the shape's skew is lost.
    const before = (node(doc, 'A') as { transform: { m: readonly number[] } }).transform.m;
    const after = (node(r.doc, 'A') as { transform: { m: readonly number[] } }).transform.m;
    expect(after[6]).toBeCloseTo(before[6]!, 6);
    expect(after[7]).toBeCloseTo(before[7]!, 6);
  });

  it('an unrotated child into a non-uniform group is exact (no shear arises)', () => {
    const doc = stack();
    const r = ok(setLayerParent(doc, COMP, idOf(doc, 'S'), idOf(doc, 'G2'), 0));
    expect(r.approximate).toBe(false);
    expectSameWorld(doc, r.doc, 'S');
    expect(layerOf(r.doc, 'S').transform.scaleX).toBeCloseTo(0.5, 9);
  });

  it('linear position and eased rotation keys under a rotated parent: exact on every frame', () => {
    const doc = withTracks(stack(), [
      { layer: 'A', property: 'transform.x', keys: [lin(0, 40), lin(30, 160)] },
      { layer: 'A', property: 'transform.y', keys: [lin(0, 60), lin(30, -20)] },
      { layer: 'A', property: 'transform.rotationDeg', keys: [
        { frame: 0, value: 0, interpolation: 'bezier', outHandle: { frame: 10, value: 0 } },
        { frame: 30, value: 90, interpolation: 'bezier', inHandle: { frame: 20, value: 90 } },
      ] },
      { layer: 'A', property: 'transform.scaleX', keys: [lin(0, 1), lin(30, 3)] },
    ]);
    const r = ok(setLayerParent(doc, COMP, idOf(doc, 'A'), idOf(doc, 'G1'), 0));
    expect(r.approximate).toBe(false);
    for (const f of [0, 7, 15, 22, 30, 40]) expectSameWorld(doc, r.doc, 'A', f);
    // Rotation is offset, handles and easing kept; scale keys halved (G1 scales 2×).
    const rot = r.doc.compositions[0]!.tracks.find((t) => t.property === 'transform.rotationDeg')!;
    expect(rot.keys.map((k) => k.interpolation)).toEqual(['bezier', 'bezier']);
    expect(rot.keys[0]!.value).toBeCloseTo(-30, 9);
    expect(rot.keys[0]!.outHandle!.value).toBeCloseTo(-30, 9);
    expect(r.doc.compositions[0]!.tracks.find((t) => t.property === 'transform.scaleX')!.keys[1]!.value).toBeCloseTo(1.5, 9);
    expect(issues(r.doc)).toEqual([]);
  });

  it('position keyed on one axis under a rotated parent: both axes keyed, still exact (linear)', () => {
    const doc = withTracks(stack(), [{ layer: 'A', property: 'transform.x', keys: [lin(0, 40), lin(20, 100)] }]);
    const r = ok(setLayerParent(doc, COMP, idOf(doc, 'A'), idOf(doc, 'G1'), 0));
    const props = r.doc.compositions[0]!.tracks.filter((t) => t.layerId === idOf(doc, 'A')).map((t) => t.property).sort();
    expect(props).toEqual(['transform.x', 'transform.y']);
    expect(r.approximate).toBe(false);
    for (const f of [0, 5, 10, 20, 25]) expectSameWorld(doc, r.doc, 'A', f);
  });

  it('eased position under a rotated parent is exact at the keys and honestly flagged between them', () => {
    const doc = withTracks(stack(), [
      { layer: 'A', property: 'transform.x', keys: [{ frame: 0, value: 0, interpolation: 'bezier', outHandle: { frame: 15, value: 0 } }, lin(30, 100)] },
      { layer: 'A', property: 'transform.y', keys: [lin(0, 0), lin(30, 0)] },
    ]);
    const r = ok(setLayerParent(doc, COMP, idOf(doc, 'A'), idOf(doc, 'G1'), 0));
    expect(r.approximate).toBe(true);
    expectSameWorld(doc, r.doc, 'A', 0);
    expectSameWorld(doc, r.doc, 'A', 30);
  });

  it('an axis-aligned parent maps position keys and their handles exactly', () => {
    const doc = withTracks(stack(), [
      { layer: 'S', property: 'transform.x', keys: [{ frame: 0, value: 0, interpolation: 'bezier', outHandle: { frame: 10, value: 50 } }, lin(30, 300)] },
    ]);
    const r = ok(setLayerParent(doc, COMP, idOf(doc, 'S'), idOf(doc, 'G2'), 0));
    expect(r.approximate).toBe(false);
    for (const f of [0, 4, 13, 30]) expectSameWorld(doc, r.doc, 'S', f);
    const x = r.doc.compositions[0]!.tracks.find((t) => t.property === 'transform.x')!;
    expect(x.keys[0]!.outHandle!.value).toBeCloseTo((50 + 20) / 2, 9);
  });
});

describe('setLayerParent — refusals', () => {
  it('cannot put a group inside its own descendant', () => {
    const doc = stack();
    const r = setLayerParent(doc, COMP, idOf(doc, 'G2'), idOf(doc, 'G3'), 0) as ParentRefusal;
    expect(r.refused).toContain('inside');
    expect(parentCandidates(doc.compositions[0]!, idOf(doc, 'G2')).map((l) => l.name)).toEqual(['G1']);
  });

  it('only groups can be parents; same parent is a no-op', () => {
    const doc = stack();
    expect((setLayerParent(doc, COMP, idOf(doc, 'A'), idOf(doc, 'S'), 0) as ParentRefusal).refused).toContain('Only a group');
    expect(setLayerParent(doc, COMP, idOf(doc, 'B'), idOf(doc, 'G1'), 0)).toBeNull();
  });

  it('locked layer, locked parent, depth-placed layer and zero-scale parent are refused with a reason', () => {
    const base = stack();
    const patch = (name: string, p: Partial<Layer>) => ({
      ...base,
      compositions: [{ ...base.compositions[0]!, layers: base.compositions[0]!.layers.map((l) => (l.name === name ? ({ ...l, ...p } as Layer) : l)) }],
    });
    expect((setLayerParent(patch('A', { locked: true }), COMP, idOf(base, 'A'), idOf(base, 'G1'), 0) as ParentRefusal).refused).toContain('locked');
    expect((setLayerParent(patch('G1', { locked: true }), COMP, idOf(base, 'A'), idOf(base, 'G1'), 0) as ParentRefusal).refused).toContain('“G1” is locked');
    expect((setLayerParent(patch('A', { depthPlacement: { targetSceneLayerId: 'x', cameraDistance: 5 } }), COMP, idOf(base, 'A'), idOf(base, 'G1'), 0) as ParentRefusal).refused).toContain('3D scene');
    expect((setLayerParent(patch('G1', { transform: { ...T, scaleX: 0 } }), COMP, idOf(base, 'A'), idOf(base, 'G1'), 0) as ParentRefusal).refused).toContain('zero scale');
  });
});

describe('groupLayers / ungroupLayers', () => {
  it('groups layers that share a parent at the topmost one, without moving anything', () => {
    const doc = stack();
    const r = groupLayers(doc, COMP, [idOf(doc, 'A'), idOf(doc, 'S')], sequentialIdSource(900));
    if (!r || 'refused' in r) throw new Error('expected a group');
    expect(r.label).toBe('Group 2 layers');
    expect(names(r.doc)).toEqual(['G1', 'B', 'G2', 'G3', 'Group 1', 'A', 'S']);
    expect(layerOf(r.doc, 'A').parentId).toBe(r.layerIds[0]);
    expect(issues(r.doc)).toEqual([]);
    expectSameWorld(doc, r.doc, 'A');
    expectSameWorld(doc, r.doc, 'S');
  });

  it('a picked group takes its children; layers in different groups are refused', () => {
    const doc = stack();
    const r = groupLayers(doc, COMP, [idOf(doc, 'G1'), idOf(doc, 'B')], sequentialIdSource(900));
    if (!r || 'refused' in r) throw new Error('expected a group');
    expect(layerOf(r.doc, 'G1').parentId).toBe(r.layerIds[0]);
    expect(layerOf(r.doc, 'B').parentId).toBe(idOf(doc, 'G1'));
    expect((groupLayers(doc, COMP, [idOf(doc, 'B'), idOf(doc, 'A')], sequentialIdSource(900)) as ParentRefusal).refused).toContain('different groups');
  });

  it('ungroup keeps children in place and folds a static group opacity and hidden state into them', () => {
    const base = stack();
    const doc = { ...base, compositions: [{ ...base.compositions[0]!, layers: base.compositions[0]!.layers.map((l) => (l.name === 'G1' ? { ...l, transform: { ...l.transform, opacity: 0.5 } } : l)) }] };
    const r = ungroupLayers(doc, COMP, [idOf(doc, 'G1')], 0);
    if (!r || 'refused' in r) throw new Error('expected an edit');
    expect(r.approximate).toBe(false);
    expect(names(r.doc)).toEqual(['B', 'A', 'G2', 'G3', 'S']);
    expectSameWorld(doc, r.doc, 'B');
    expect(node(r.doc, 'B').effective).toBeCloseTo(node(doc, 'B').effective, 9);
    expect(node(r.doc, 'B').effective).toBeCloseTo(0.5, 9);
    expect(r.layerIds).toEqual([idOf(doc, 'B')]);
    expect(issues(r.doc)).toEqual([]);

    const hidden = { ...base, compositions: [{ ...base.compositions[0]!, layers: base.compositions[0]!.layers.map((l) => (l.name === 'G1' ? { ...l, visible: false } : l)) }] };
    const h = ungroupLayers(hidden, COMP, [idOf(base, 'G1')], 0);
    if (!h || 'refused' in h) throw new Error('expected an edit');
    expect(layerOf(h.doc, 'B').visible).toBe(false);
  });

  it('a translucent group with several children cannot be ungrouped exactly (overlaps), and says so', () => {
    const base = stack();
    const comp = base.compositions[0]!;
    const doc = { ...base, compositions: [{ ...comp, layers: comp.layers.map((l) =>
      l.name === 'G1' ? { ...l, transform: { ...l.transform, opacity: 0.5 } } : l.name === 'A' ? { ...l, parentId: idOf(base, 'G1') as Layer['id'] } : l) }] };
    const r = ungroupLayers(doc, COMP, [idOf(base, 'G1')], 0);
    if (!r || 'refused' in r) throw new Error('expected an edit');
    expect(r.approximate).toBe(true);
    expectSameWorld(doc, r.doc, 'A');
  });

  it('ungrouping an animated group bakes it at the frame and says so; its tracks go with it', () => {
    const doc = withTracks(stack(), [{ layer: 'G1', property: 'transform.x', keys: [lin(0, 100), lin(30, 300)] }]);
    const r = ungroupLayers(doc, COMP, [idOf(doc, 'G1')], 15);
    if (!r || 'refused' in r) throw new Error('expected an edit');
    expect(r.approximate).toBe(true);
    expectSameWorld(doc, r.doc, 'B', 15);
    expect(r.doc.compositions[0]!.tracks).toEqual([]);
  });

  it('nested ungroup moves children to the group\u2019s own parent', () => {
    const doc = stack();
    const withChild = { ...doc, compositions: [{ ...doc.compositions[0]!, layers: doc.compositions[0]!.layers.map((l) => (l.name === 'S' ? { ...l, parentId: idOf(doc, 'G3') as Layer['id'] } : l)) }] };
    const r = ungroupLayers(withChild, COMP, [idOf(doc, 'G3')], 0);
    if (!r || 'refused' in r) throw new Error('expected an edit');
    expect(layerOf(r.doc, 'S').parentId).toBe(idOf(doc, 'G2'));
    expectSameWorld(withChild, r.doc, 'S');
  });
});

describe('helpers', () => {
  it('decompose inverts mat3FromTRS, honouring a flip and the nearest turn', () => {
    const m = mat3FromTRS(0, 0, -2, 3, (370 * Math.PI) / 180).m;
    const d = decompose(m[0], m[1], m[3], m[4], 365, -1);
    expect(d.scaleX).toBeCloseTo(-2, 9);
    expect(d.scaleY).toBeCloseTo(3, 9);
    expect(d.rotationDeg).toBeCloseTo(370, 9);
    expect(d.shear).toBeLessThan(1e-12);
  });

  it('layerDepths follows the chain', () => {
    const doc = stack();
    const depths = layerDepths(doc.compositions[0]!);
    expect(['G1', 'B', 'A', 'G2', 'G3', 'S'].map((n) => depths.get(idOf(doc, n)))).toEqual([0, 1, 0, 0, 1, 0]);
  });
});
