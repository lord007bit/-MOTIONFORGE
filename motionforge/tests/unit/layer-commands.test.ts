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
import { createProject, validateProjectDocument, type Composition, type ProjectDocument } from '@mf/doc';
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

  it('a drag in progress keeps the composition (the commit must land where the drag began)', () => {
    let s = reduce(initialState(), { type: 'openComposition', compositionId: 'main' });
    s = reduce(s, { type: 'beginDrag', drag: { kind: 'transform', origin: { x: 0, y: 0 }, startFrame: 0, delta: { frames: 0, x: 0, y: 0 }, moved: false } });
    expect(reduce(s, { type: 'openComposition', compositionId: 'other' })).toBe(s);
  });
});
