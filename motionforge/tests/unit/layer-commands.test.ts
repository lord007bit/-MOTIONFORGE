/**
 * R3.1: layer creation and edits extracted from `App.tsx` into `commands/layerCommands.ts`, and
 * the active composition.
 *
 * The extraction is behaviour-preserving (the e2e suite is the evidence for that); these tests pin
 * the one thing that changed on purpose: every command acts on the composition it is given rather
 * than on `compositions[0]` (GAP-03).
 */
import { describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import { addLayer, createProject, validateProjectDocument, type Composition, type ProjectDocument } from '@mf/doc';
import * as layerCommands from '../../apps/motionforge/src/commands/layerCommands.js';
import { resolveActiveComposition } from '../../apps/motionforge/src/app/active-composition.js';
import { reduce, initialState } from '../../apps/motionforge/src/app/coordination/reducer.js';

/** A project with two compositions; the second is the target. */
function twoComps(): { doc: ProjectDocument; first: Composition; second: Composition } {
  const base = createProject({ ids: sequentialIdSource(), now: () => new Date('2026-11-30T00:00:00Z') });
  const first = base.compositions[0]!;
  const second: Composition = { ...first, id: 'comp-2' as Composition['id'], name: 'Second', layers: [], tracks: [] };
  return { doc: { ...base, compositions: [first, second] }, first, second };
}

const valid = (doc: ProjectDocument) => {
  const r = validateProjectDocument(doc);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
};

describe('layer creation targets the given composition', () => {
  const ids = sequentialIdSource(100);
  const cases: [string, (d: ProjectDocument, c: string) => layerCommands.CreatedLayer | null][] = [
    ['solid', (d, c) => layerCommands.createSolidLayer(d, c, ids)],
    ['rectangle', (d, c) => layerCommands.createShapeLayer(d, c, ids, 'rect')],
    ['line', (d, c) => layerCommands.createShapeLayer(d, c, ids, 'line')],
    ['text', (d, c) => layerCommands.createTextLayer(d, c, ids)],
    ['3D', (d, c) => layerCommands.create3dLayer(d, c, ids)],
    ['particles', (d, c) => layerCommands.createParticleLayer(d, c, ids, 7)],
    ['group', (d, c) => layerCommands.createGroupLayer(d, c, ids)],
  ];
  for (const [name, create] of cases) {
    it(`${name}: lands in the second composition, the first is untouched, and the result validates`, () => {
      const { doc, first } = twoComps();
      const created = create(doc, 'comp-2');
      expect(created).not.toBeNull();
      const next = created!.doc;
      expect(next.compositions[0]).toBe(first);
      expect(next.compositions[1]!.layers.map((l) => l.id)).toEqual([created!.layerId]);
      valid(next);
    });
  }

  it('the undo label names the layer that was added, not the project', () => {
    const { doc } = twoComps();
    expect(layerCommands.createSolidLayer(doc, 'comp-2', ids)!.label).toBe('Add Solid 1');
    const g1 = layerCommands.createGroupLayer(doc, 'comp-2', ids)!;
    expect(g1.label).toBe('Add Group 1');
    expect(layerCommands.createGroupLayer(g1.doc, 'comp-2', ids)!.label).toBe('Add Group 2');
  });

  it('a composition id that does not exist creates nothing', () => {
    const { doc } = twoComps();
    expect(layerCommands.createSolidLayer(doc, 'missing', ids)).toBeNull();
    expect(layerCommands.createTextLayer(doc, 'missing', ids)).toBeNull();
  });

  it('names and cascades by the target composition\'s own layer count', () => {
    let { doc } = twoComps();
    doc = layerCommands.createSolidLayer(doc, doc.compositions[0]!.id, ids)!.doc;
    doc = layerCommands.createSolidLayer(doc, doc.compositions[0]!.id, ids)!.doc;
    const inSecond = layerCommands.createSolidLayer(doc, 'comp-2', ids)!;
    const layer = inSecond.doc.compositions[1]!.layers[0]!;
    expect(layer.name).toBe('Solid 1');
    expect(layer.transform.x).toBe(80);
  });
});

describe('edits act on the given composition', () => {
  function withSolidInSecond() {
    const { doc } = twoComps();
    const created = layerCommands.createSolidLayer(doc, 'comp-2', sequentialIdSource(200))!;
    return { doc: created.doc, layerId: created.layerId! };
  }

  it('commitTransform moves the static of an unanimated layer, one labelled edit', () => {
    const { doc, layerId } = withSolidInSecond();
    const edit = layerCommands.commitTransform(doc, 'comp-2', layerId, 0, { x: 10, y: -5, scaleX: 1, scaleY: 1, rotationDeg: 0 });
    expect(edit?.label).toBe('Transform Solid 1');
    expect(edit!.doc.compositions[1]!.layers[0]!.transform).toMatchObject({ x: 90, y: 75 });
  });

  it('commitTransform refuses a locked layer and a layer from another composition', () => {
    const { doc, layerId } = withSolidInSecond();
    const delta = { x: 1, y: 1, scaleX: 1, scaleY: 1, rotationDeg: 0 };
    expect(layerCommands.commitTransform(doc, doc.compositions[0]!.id, layerId, 0, delta)).toBeNull();
    const locked: ProjectDocument = {
      ...doc,
      compositions: doc.compositions.map((c) => ({ ...c, layers: c.layers.map((l) => ({ ...l, locked: true })) })),
    };
    expect(layerCommands.commitTransform(locked, 'comp-2', layerId, 0, delta)).toBeNull();
  });

  it('setPropertyValue: static when unanimated, a key once the property is animated', () => {
    const { doc, layerId } = withSolidInSecond();
    const set = layerCommands.setPropertyValue(doc, 'comp-2', layerId, 0, 'transform.x', 300)!;
    expect(set.label).toBe('Set transform.x');
    expect(set.doc.compositions[1]!.layers[0]!.transform.x).toBe(300);
    const keyed = layerCommands.toggleKeyframe(set.doc, 'comp-2', layerId, 0, 'transform.x', false)!;
    const atTen = layerCommands.setPropertyValue(keyed.doc, 'comp-2', layerId, 10, 'transform.x', 400)!;
    expect(atTen.label).toBe('Key transform.x at 10');
    expect(atTen.doc.compositions[1]!.tracks[0]!.keys.map((k) => [k.frame, k.value])).toEqual([[0, 300], [10, 400]]);
  });

  it('toggleVisibility names what happened', () => {
    const { doc, layerId } = withSolidInSecond();
    const hidden = layerCommands.toggleVisibility(doc, layerId)!;
    expect(hidden.label).toBe('Hide Solid 1');
    expect(layerCommands.toggleVisibility(hidden.doc, layerId)!.label).toBe('Show Solid 1');
  });
});

describe('active composition', () => {
  it('resolves the id, and falls back to the first composition when it is null or gone', () => {
    const { doc, first, second } = twoComps();
    expect(resolveActiveComposition(doc, 'comp-2')).toBe(second);
    expect(resolveActiveComposition(doc, null)).toBe(first);
    expect(resolveActiveComposition(doc, 'deleted')).toBe(first);
    expect(resolveActiveComposition(null, 'comp-2')).toBeNull();
  });

  it('opening a composition clears selection, hover and playhead, and starts a new trail', () => {
    let s = initialState({ playhead: 40 });
    s = reduce(s, { type: 'selectLayer', layerId: 'a' });
    s = reduce(s, { type: 'setHoverLayer', layerId: 'a' });
    s = reduce(s, { type: 'openComposition', compositionId: 'c2' });
    expect(s.activeCompositionId).toBe('c2');
    expect(s.compositionTrail).toEqual(['c2']);
    expect(s.selection.layerIds).toEqual([]);
    expect(s.hoverLayerId).toBeNull();
    expect(s.playhead).toBe(0);
  });

  it('entering extends the trail, exiting walks back up it, re-entering does not duplicate', () => {
    let s = reduce(initialState(), { type: 'openComposition', compositionId: 'main' });
    s = reduce(s, { type: 'enterComposition', compositionId: 'pre1' });
    s = reduce(s, { type: 'enterComposition', compositionId: 'pre2' });
    expect(s.compositionTrail).toEqual(['main', 'pre1', 'pre2']);
    s = reduce(s, { type: 'exitToComposition', compositionId: 'pre1' });
    expect(s.compositionTrail).toEqual(['main', 'pre1']);
    expect(s.activeCompositionId).toBe('pre1');
    s = reduce(s, { type: 'enterComposition', compositionId: 'main' });
    expect(s.compositionTrail).toEqual(['main']);
  });

  it('entering from the implicitly opened first composition records it, so there is a way back', () => {
    let s = reduce(initialState(), { type: 'enterComposition', compositionId: 'pre1', fromCompositionId: 'main' });
    expect(s.compositionTrail).toEqual(['main', 'pre1']);
    s = reduce(s, { type: 'enterComposition', compositionId: 'pre2', fromCompositionId: 'pre1' });
    expect(s.compositionTrail).toEqual(['main', 'pre1', 'pre2']);
    // From a composition opened by tab (trail is just it), entering starts the path there.
    s = reduce(s, { type: 'openComposition', compositionId: 'other' });
    s = reduce(s, { type: 'enterComposition', compositionId: 'pre1', fromCompositionId: 'other' });
    expect(s.compositionTrail).toEqual(['other', 'pre1']);
  });

  it('a drag in progress keeps the composition (the commit must land where the drag began)', () => {
    let s = reduce(initialState(), { type: 'openComposition', compositionId: 'main' });
    s = reduce(s, { type: 'beginDrag', drag: { kind: 'transform', origin: { x: 0, y: 0 }, startFrame: 0, delta: { frames: 0, x: 0, y: 0 }, moved: false } });
    expect(reduce(s, { type: 'openComposition', compositionId: 'other' })).toBe(s);
  });
});

/* ------------------------------------------------------------------ *
 * R3.2 structure commands
 * ------------------------------------------------------------------ */

/**
 * Bottom → top: A (solid), G (group), C (solid in G), S (shape). C and A are animated; C has an
 * audio binding (not validated here: bindings need an analysed clip).
 */
function stack() {
  const ids = sequentialIdSource(300);
  const { doc: base } = twoComps();
  const T = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 };
  let doc = layerCommands.createSolidLayer(base, 'comp-2', ids)!.doc;
  doc = addLayerTo(doc, 'group', 'G', ids, T);
  doc = layerCommands.createSolidLayer(doc, 'comp-2', ids)!.doc;
  doc = layerCommands.createShapeLayer(doc, 'comp-2', ids, 'rect')!.doc;
  const comp = doc.compositions[1]!;
  const [a, g, c, s] = comp.layers;
  const layers = comp.layers.map((l) => (l.id === c!.id ? { ...l, name: 'C', parentId: g!.id } : l.id === a!.id ? { ...l, name: 'A' } : l.id === s!.id ? { ...l, name: 'S' } : l));
  const key = (layerId: string) => ({ layerId: layerId as never, property: 'transform.x', keys: [{ frame: 0, value: 1, interpolation: 'linear' as const }] });
  doc = { ...doc, compositions: [doc.compositions[0]!, { ...comp, layers, tracks: [key(c!.id), key(a!.id)] }] };
  const ids4 = { a: a!.id as string, g: g!.id as string, c: c!.id as string, s: s!.id as string };
  return { doc, ids: ids4 };
}

function addLayerTo(doc: ProjectDocument, kind: 'group', name: string, ids: ReturnType<typeof sequentialIdSource>, transform: Composition['layers'][number]['transform']) {
  return addLayer(doc, { ids, compositionId: 'comp-2', kind, name, transform });
}

const names = (doc: ProjectDocument) => doc.compositions[1]!.layers.map((l) => l.name);
const binding = (layerId: string) => ({
  id: `b-${layerId}`, layerId, property: 'transform.opacity', enabled: true, name: 'b',
  feature: { clipId: 'clip', kind: 'amplitude' }, mapping: { inMin: 0, inMax: 1, outMin: 0, outMax: 1, clampMin: 0, clampMax: 1 },
}) as unknown as NonNullable<ProjectDocument['audio']>['bindings'][number];

describe('deleteLayers', () => {
  it('removes the layer, its tracks and its bindings, and leaves the first composition alone', () => {
    const { doc: d0, ids } = stack();
    const doc = { ...d0, audio: { clips: [], bindings: [binding(ids.a), binding(ids.s)] } };
    const r = layerCommands.deleteLayers(doc, 'comp-2', [ids.a])!;
    expect(r.label).toBe('Delete “A”');
    expect(names(r.doc)).toEqual(['G', 'C', 'S']);
    expect(r.doc.compositions[1]!.tracks.map((t) => t.layerId)).toEqual([ids.c]);
    expect(r.doc.audio!.bindings.map((b) => b.layerId)).toEqual([ids.s]);
    expect(r.doc.compositions[0]).toBe(doc.compositions[0]);
    // The binding stubs are not analysable, so validate the document without them.
    valid({ ...r.doc, audio: { clips: [], bindings: [] } });
  });

  it('a group goes with its children; the label names what was picked', () => {
    const { doc, ids } = stack();
    const r = layerCommands.deleteLayers(doc, 'comp-2', [ids.g])!;
    expect(names(r.doc)).toEqual(['A', 'S']);
    expect(r.label).toBe('Delete “G”');
    expect(r.doc.compositions[1]!.tracks.map((t) => t.layerId)).toEqual([ids.a]);
    valid(r.doc);
    expect(layerCommands.deleteLayers(doc, 'comp-2', [ids.a, ids.s])!.label).toBe('Delete 2 layers');
  });

  it('keeps locked layers (and the contents of a locked group) and says how many', () => {
    const { doc: d0, ids } = stack();
    const doc = layerCommands.setLayersLocked(d0, [ids.g], true)!.doc;
    const r = layerCommands.deleteLayers(doc, 'comp-2', [ids.g, ids.a])!;
    expect(names(r.doc)).toEqual(['G', 'C', 'S']);
    expect(r.keptLocked).toBe(2);
    expect(layerCommands.deleteLayers(doc, 'comp-2', [ids.g])).toBeNull();
  });

  it('clears a depth placement that pointed at a deleted scene', () => {
    const { doc: d0, ids } = stack();
    const comp = d0.compositions[1]!;
    const doc = {
      ...d0,
      compositions: [d0.compositions[0]!, { ...comp, layers: comp.layers.map((l) => (l.id === ids.s ? { ...l, depthPlacement: { targetSceneLayerId: ids.a, cameraDistance: 5 } } : l)) }],
    };
    const r = layerCommands.deleteLayers(doc, 'comp-2', [ids.a])!;
    expect(r.doc.compositions[1]!.layers.find((l) => l.id === ids.s)!.depthPlacement).toBeUndefined();
  });
});

describe('copy, paste and duplicate', () => {
  it('duplicate sits directly above the original, named “… copy”, with its tracks, and validates', () => {
    const { doc, ids } = stack();
    const r = layerCommands.duplicateLayers(doc, 'comp-2', [ids.a], sequentialIdSource(900)) as layerCommands.CreatedLayers;
    expect(r.label).toBe('Duplicate “A”');
    expect(names(r.doc)).toEqual(['A', 'A copy', 'G', 'C', 'S']);
    const copyId = r.layerIds[0]!;
    expect(copyId).not.toBe(ids.a);
    expect(r.doc.compositions[1]!.tracks.filter((t) => t.layerId === copyId)).toHaveLength(1);
    valid(r.doc);
  });

  it('duplicating a group copies its children with remapped parents, above the whole group', () => {
    const { doc, ids } = stack();
    const r = layerCommands.duplicateLayers(doc, 'comp-2', [ids.g], sequentialIdSource(900)) as layerCommands.CreatedLayers;
    expect(names(r.doc)).toEqual(['A', 'G', 'C', 'G copy', 'C', 'S']);
    const layers = r.doc.compositions[1]!.layers;
    expect(layers[4]!.parentId).toBe(layers[3]!.id);
    expect(r.layerIds).toEqual([layers[3]!.id]);
    valid(r.doc);
  });

  it('duplicating a child keeps it in its group', () => {
    const { doc, ids } = stack();
    const r = layerCommands.duplicateLayers(doc, 'comp-2', [ids.c], sequentialIdSource(900)) as layerCommands.CreatedLayers;
    expect(r.doc.compositions[1]!.layers.find((l) => l.id === r.layerIds[0])!.parentId).toBe(ids.g);
    valid(r.doc);
  });

  it('paste into another composition: fresh ids, a child without its group becomes a root, the source edit does not leak', () => {
    const { doc, ids } = stack();
    const clip = layerCommands.copyLayers(doc, 'comp-2', [ids.c, ids.s])!;
    const edited = layerCommands.renameLayer(doc, ids.c, 'Changed after copy')!.doc;
    const first = edited.compositions[0]!.id as string;
    const r = layerCommands.pasteLayers(edited, first, clip, sequentialIdSource(950)) as layerCommands.CreatedLayers;
    const pasted = r.doc.compositions[0]!.layers;
    expect(pasted.map((l) => l.name)).toEqual(['C', 'S']);
    expect(pasted[0]!.parentId).toBeUndefined();
    expect(r.label).toBe('Paste 2 layers');
    expect(r.doc.compositions[0]!.tracks.map((t) => t.layerId)).toEqual([pasted[0]!.id]);
    valid(r.doc);
  });

  it('bindings travel with pasted layers under new binding ids', () => {
    const { doc: d0, ids } = stack();
    const doc = { ...d0, audio: { clips: [], bindings: [binding(ids.a)] } };
    const clip = layerCommands.copyLayers(doc, 'comp-2', [ids.a])!;
    const r = layerCommands.pasteLayers(doc, 'comp-2', clip, sequentialIdSource(960)) as layerCommands.CreatedLayers;
    const added = r.doc.audio!.bindings[1]!;
    expect(added.layerId).toBe(r.layerIds[0]);
    expect(added.id).not.toBe(doc.audio.bindings[0]!.id);
  });

  it('refuses to paste a composition reference into a composition it shows (directly or nested)', () => {
    const { doc: d0 } = stack();
    const first = d0.compositions[0]!;
    // comp-2 contains a reference to the first composition.
    const ref = { id: 'ref' as never, name: 'Ref', kind: 'composition-ref' as const, visible: true, locked: false, transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 }, compositionId: first.id, refWidth: 100, refHeight: 100 };
    const comp2 = d0.compositions[1]!;
    const doc = { ...d0, compositions: [first, { ...comp2, layers: [...comp2.layers, ref] }] };
    valid(doc);
    const clip = layerCommands.copyLayers(doc, 'comp-2', ['ref'])!;
    const refused = layerCommands.pasteLayers(doc, first.id as string, clip, sequentialIdSource(970));
    expect(refused).toHaveProperty('refused');
    expect((refused as layerCommands.PasteRefusal).refused).toContain('inside itself');

    // Nested: comp-2 → comp-3 → first. Pasting comp-2's reference to comp-3 into the first
    // composition would close the loop two levels down.
    const comp3 = { ...comp2, id: 'comp-3' as never, name: 'Third', layers: [ref], tracks: [] };
    const toThird = { ...ref, id: 'ref3' as never, compositionId: 'comp-3' as never };
    const nested = { ...d0, compositions: [first, { ...comp2, layers: [...comp2.layers, toThird] }, comp3] };
    valid(nested);
    const clip3 = layerCommands.copyLayers(nested, 'comp-2', ['ref3'])!;
    expect(layerCommands.pasteLayers(nested, first.id as string, clip3, sequentialIdSource(980))).toHaveProperty('refused');
    // Pasting the same reference somewhere it cannot loop is fine.
    expect(layerCommands.pasteLayers(nested, 'comp-2', clip3, sequentialIdSource(990))).toHaveProperty('layerIds');
  });
});

describe('reorder', () => {
  it('stepLayers moves among siblings only, and stops at the ends', () => {
    const { doc, ids } = stack();
    const up = layerCommands.stepLayers(doc, 'comp-2', [ids.a], 'up')!;
    // A steps over the whole group block (G and its child), not into it.
    expect(names(up.doc)).toEqual(['G', 'C', 'A', 'S']);
    expect(up.label).toBe('Bring forward “A”');
    expect(layerCommands.stepLayers(doc, 'comp-2', [ids.s], 'up')).toBeNull();
    expect(layerCommands.stepLayers(doc, 'comp-2', [ids.a], 'down')).toBeNull();
    // A lone child has no sibling to pass.
    expect(layerCommands.stepLayers(doc, 'comp-2', [ids.c], 'up')).toBeNull();
    const down = layerCommands.stepLayers(doc, 'comp-2', [ids.s], 'down')!;
    expect(names(down.doc)).toEqual(['A', 'S', 'G', 'C']);
    valid(down.doc);
  });

  it('several selected layers step together and keep their order', () => {
    const { doc, ids } = stack();
    const r = layerCommands.stepLayers(doc, 'comp-2', [ids.a, ids.g], 'up')!;
    // The block A, G (with C) passes S, so S ends up at the bottom.
    expect(names(r.doc)).toEqual(['S', 'A', 'G', 'C']);
  });

  it('moveLayers drops a layer above or below a target, carrying a group’s children', () => {
    const { doc, ids } = stack();
    expect(names(layerCommands.moveLayers(doc, 'comp-2', [ids.s], ids.a, 'below')!.doc)).toEqual(['S', 'A', 'G', 'C']);
    expect(names(layerCommands.moveLayers(doc, 'comp-2', [ids.a], ids.g, 'above')!.doc)).toEqual(['G', 'C', 'A', 'S']);
    expect(names(layerCommands.moveLayers(doc, 'comp-2', [ids.g], ids.s, 'above')!.doc)).toEqual(['A', 'S', 'G', 'C']);
    // Onto itself or its own child, or to where it already is: nothing.
    expect(layerCommands.moveLayers(doc, 'comp-2', [ids.g], ids.c, 'above')).toBeNull();
    expect(layerCommands.moveLayers(doc, 'comp-2', [ids.a], ids.g, 'below')).toBeNull();
  });
});

describe('rename, lock, show/hide', () => {
  it('rename trims, refuses blank or unchanged, and labels old → new', () => {
    const { doc, ids } = stack();
    const r = layerCommands.renameLayer(doc, ids.a, '  Background  ')!;
    expect(r.label).toBe('Rename “A” to “Background”');
    expect(names(r.doc)[0]).toBe('Background');
    expect(layerCommands.renameLayer(doc, ids.a, '   ')).toBeNull();
    expect(layerCommands.renameLayer(doc, ids.a, 'A')).toBeNull();
  });

  it('lock and visibility act on many layers as one edit, skipping those already there', () => {
    const { doc, ids } = stack();
    const locked = layerCommands.setLayersLocked(doc, [ids.a, ids.s], true)!;
    expect(locked.label).toBe('Lock 2 layers');
    expect(layerCommands.setLayersLocked(locked.doc, [ids.a], true)).toBeNull();
    expect(layerCommands.setLayersLocked(locked.doc, [ids.a], false)!.label).toBe('Unlock “A”');
    const hidden = layerCommands.setLayersVisible(doc, [ids.a, ids.s], false)!;
    expect(hidden.doc.compositions[1]!.layers.filter((l) => !l.visible).map((l) => l.name)).toEqual(['A', 'S']);
  });
});

describe('selectLayers (range / select all)', () => {
  it('replaces the selection, anchors on the given layer or the last, and drops key selection', () => {
    let s = reduce(initialState(), { type: 'selectKey', layerId: 'a', property: 'transform.x', frame: 0 });
    s = reduce(s, { type: 'selectLayers', layerIds: ['a', 'b', 'c', 'b'] });
    expect(s.selection.layerIds).toEqual(['a', 'b', 'c']);
    expect(s.selection.anchor).toEqual({ kind: 'layer', layerId: 'c' });
    expect(s.selection.keys).toEqual([]);
    const anchored = reduce(s, { type: 'selectLayers', layerIds: ['a', 'b'], anchorId: 'a' });
    expect(anchored.selection.anchor).toEqual({ kind: 'layer', layerId: 'a' });
    // A foreign anchor falls back to the last layer.
    expect(reduce(s, { type: 'selectLayers', layerIds: ['a', 'b'], anchorId: 'z' }).selection.anchor).toEqual({ kind: 'layer', layerId: 'b' });
  });

  it('the same selection is the same state, and an empty one clears', () => {
    const s = reduce(initialState(), { type: 'selectLayers', layerIds: ['a', 'b'] });
    expect(reduce(s, { type: 'selectLayers', layerIds: ['a', 'b'] })).toBe(s);
    expect(reduce(s, { type: 'selectLayers', layerIds: [] }).selection.layerIds).toEqual([]);
  });
});

describe('solid content and anchor edits (R3 UX track: Inspector Size, Colour and Anchor)', () => {
  const withSolid = () => {
    const { doc, second } = twoComps();
    const made = layerCommands.createSolidLayer(doc, second.id as string, sequentialIdSource(500))!;
    return { doc: made.doc, id: made.layerId!, comp: second.id as string };
  };
  const layerOf = (doc: ProjectDocument, id: string) => doc.compositions.flatMap((c) => c.layers).find((l) => l.id === id)!;

  it('sets size and colour as one labelled edit each, in the composition that holds the layer', () => {
    const { doc, id } = withSolid();
    const sized = layerCommands.setSolidContent(doc, id, { width: 320, height: 90 })!;
    expect(sized.label).toBe('Change “Solid 1” size');
    expect(layerOf(sized.doc, id).solid).toMatchObject({ width: 320, height: 90 });
    valid(sized.doc);

    const red = { r: 1, g: 0, b: 0, a: 1 };
    const coloured = layerCommands.setSolidContent(sized.doc, id, { color: red })!;
    expect(coloured.label).toBe('Change “Solid 1” colour');
    expect(layerOf(coloured.doc, id).solid).toEqual({ color: red, width: 320, height: 90 });
    valid(coloured.doc);
  });

  it('refuses non-integer, zero, negative and oversize sides, no-op edits, and non-solids', () => {
    const { doc, id, comp } = withSolid();
    const s = layerOf(doc, id).solid!;
    for (const width of [0, -4, 10.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(layerCommands.setSolidContent(doc, id, { width }), String(width)).toBeNull();
    }
    expect(layerCommands.setSolidContent(doc, id, { height: 1_000_000 })).toBeNull();
    expect(layerCommands.setSolidContent(doc, id, { width: s.width, height: s.height, color: s.color })).toBeNull();
    const group = layerCommands.createGroupLayer(doc, comp, sequentialIdSource(900))!;
    expect(layerCommands.setSolidContent(group.doc, group.layerId!, { width: 10 })).toBeNull();
    expect(layerCommands.setSolidContent(doc, 'missing', { width: 10 })).toBeNull();
  });

  it('moves the anchor without moving the position, and (0, 0) removes the field', () => {
    const { doc, id } = withSolid();
    const before = layerOf(doc, id);
    const moved = layerCommands.setLayerAnchor(doc, id, 25, -10)!;
    expect(moved.label).toBe('Move “Solid 1” anchor');
    expect(layerOf(moved.doc, id).anchor).toEqual({ x: 25, y: -10 });
    expect(layerOf(moved.doc, id).transform).toEqual(before.transform);
    valid(moved.doc);

    const back = layerCommands.setLayerAnchor(moved.doc, id, 0, 0)!;
    expect('anchor' in layerOf(back.doc, id)).toBe(false);
    expect(back.doc.compositions[1]!.layers).toEqual(doc.compositions[1]!.layers);
  });

  it('refuses non-finite anchors and a no-op', () => {
    const { doc, id } = withSolid();
    expect(layerCommands.setLayerAnchor(doc, id, 0, 0)).toBeNull();
    expect(layerCommands.setLayerAnchor(doc, id, Number.NaN, 0)).toBeNull();
    expect(layerCommands.setLayerAnchor(doc, id, 0, Number.POSITIVE_INFINITY)).toBeNull();
    expect(layerCommands.setLayerAnchor(doc, 'missing', 1, 1)).toBeNull();
  });
});
