import { describe, expect, it } from 'vitest';
import { createProject, primaryComposition, type ProjectDocument } from '@mf/doc';
import { addLayer } from '@mf/doc';
import { sequentialIdSource } from '@mf/core';
import { animCommands } from '../../apps/motionforge/src/commands/animCommands.js';
import { evaluateFrame } from '@mf/eval';

const ids = sequentialIdSource();
const now = () => new Date('2026-01-01T00:00:00.000Z');

const makeDoc = (): { doc: ProjectDocument; layerId: string } => {
  let doc = createProject({ name: 'Anim', ids, now, width: 64, height: 64 });
  doc = addLayer(doc, { ids, name: 'Layer 1', kind: 'solid' });
  const comp = primaryComposition(doc)!;
  return { doc, layerId: comp.layers[0]!.id };
};

const key = (frame: number, value: number, interpolation: 'linear' | 'hold' | 'bezier' | 'stepped' = 'linear') =>
  ({ frame, value, interpolation });

describe('animation commands', () => {
  it('creates a key and then a track', () => {
    const { doc, layerId } = makeDoc();
    expect(primaryComposition(doc)!.tracks).toHaveLength(0);
    const next = animCommands.setKey(doc, layerId, 'transform.x', key(0, 100));
    expect(primaryComposition(next)!.tracks).toHaveLength(1);
    expect(primaryComposition(next)!.tracks[0]!.keys).toHaveLength(1);
  });

  it('keeps keys sorted when inserted out of order', () => {
    const { doc, layerId } = makeDoc();
    let d = animCommands.setKey(doc, layerId, 'transform.x', key(20, 2));
    d = animCommands.setKey(d, layerId, 'transform.x', key(10, 1));
    d = animCommands.setKey(d, layerId, 'transform.x', key(30, 3));
    expect(primaryComposition(d)!.tracks[0]!.keys.map((k) => k.frame)).toEqual([10, 20, 30]);
  });

  it('preserves document identity when re-setting an identical key', () => {
    const { doc, layerId } = makeDoc();
    const d1 = animCommands.setKey(doc, layerId, 'transform.x', key(0, 5));
    const d2 = animCommands.setKey(d1, layerId, 'transform.x', key(0, 5));
    // A no-op must not create an undo entry.
    expect(d2).toBe(d1);
  });

  it('replaces a key at the same frame rather than duplicating it', () => {
    const { doc, layerId } = makeDoc();
    let d = animCommands.setKey(doc, layerId, 'transform.x', key(0, 5));
    d = animCommands.setKey(d, layerId, 'transform.x', key(0, 9));
    const keys = primaryComposition(d)!.tracks[0]!.keys;
    expect(keys).toHaveLength(1);
    expect(keys[0]!.value).toBe(9);
  });

  it('removes a key and drops the track when the last key goes', () => {
    const { doc, layerId } = makeDoc();
    let d = animCommands.setKey(doc, layerId, 'transform.x', key(0, 5));
    d = animCommands.removeKey(d, layerId, 'transform.x', 0);
    expect(primaryComposition(d)!.tracks).toHaveLength(0);
  });

  it('moves multiple keys in one command', () => {
    const { doc, layerId } = makeDoc();
    let d = doc;
    for (const f of [0, 10, 20]) d = animCommands.setKey(d, layerId, 'transform.x', key(f, f));
    const moved = animCommands.moveKeys(d, layerId, 'transform.x', [10, 20], 5);
    expect(primaryComposition(moved)!.tracks[0]!.keys.map((k) => k.frame)).toEqual([0, 15, 25]);
  });

  it('refuses a move that would overwrite an unmoved key', () => {
    const { doc, layerId } = makeDoc();
    let d = doc;
    for (const f of [0, 10, 20]) d = animCommands.setKey(d, layerId, 'transform.x', key(f, f));
    const blocked = animCommands.moveKeys(d, layerId, 'transform.x', [10], 10);
    // Same reference: nothing changed, so no undo entry is created.
    expect(blocked).toBe(d);
  });

  it('clearTrack restores the static value without touching the transform', () => {
    const { doc, layerId } = makeDoc();
    const before = primaryComposition(doc)!.layers[0]!.transform.x;
    const animated = evaluateFrame(
      animCommands.setKey(doc, layerId, 'transform.x', key(0, 500)),
      0,
    );
    expect(animated.ok).toBe(true);
    if (animated.ok) expect(animated.frame.nodes[0]!.transform.m[6]).toBe(500);

    const cleared = animCommands.clearTrack(animCommands.setKey(doc, layerId, 'transform.x', key(0, 500)), layerId, 'transform.x');
    const after = evaluateFrame(cleared, 0);
    expect(after.ok).toBe(true);
    // The static value survives: animation never destroyed it.
    if (after.ok) expect(after.frame.nodes[0]!.transform.m[6]).toBe(before);
  });

  it('sets an absolute bezier handle', () => {
    const { doc, layerId } = makeDoc();
    let d = animCommands.setKey(doc, layerId, 'transform.x', key(0, 0, 'bezier'));
    d = animCommands.setHandle(d, layerId, 'transform.x', 0, 'out', { frame: 4, value: 20 });
    const k = primaryComposition(d)!.tracks[0]!.keys[0]!;
    expect(k.outHandle).toEqual({ frame: 4, value: 20 });
  });

  it('is a no-op when setting the same handle twice', () => {
    const { doc, layerId } = makeDoc();
    let d = animCommands.setKey(doc, layerId, 'transform.x', key(0, 0, 'bezier'));
    d = animCommands.setHandle(d, layerId, 'transform.x', 0, 'out', { frame: 4, value: 20 });
    const again = animCommands.setHandle(d, layerId, 'transform.x', 0, 'out', { frame: 4, value: 20 });
    expect(again).toBe(d);
  });

  it('ignores commands for an unknown layer', () => {
    const { doc } = makeDoc();
    expect(animCommands.setKey(doc, 'missing', 'transform.x', key(0, 1))).toBe(doc);
    expect(animCommands.moveKeys(doc, 'missing', 'transform.x', [0], 1)).toBe(doc);
  });

  it('never mutates the input document', () => {
    const { doc, layerId } = makeDoc();
    const before = JSON.stringify(doc);
    animCommands.setKey(doc, layerId, 'transform.x', key(0, 42));
    expect(JSON.stringify(doc)).toBe(before);
  });

  /**
   * Regression: editing and deleting keys on an *animated* property.
   *
   * The defect these cover was found by the ten-step workflow e2e test: editing a
   * value at a keyed frame wrote the static and left the key untouched, so frame
   * 15 kept reading the value set at frame 0. Deleting a key then moved the whole
   * curve instead of removing one point from it.
   */
  it('writes a keyed edit into the key, not into the static', () => {
    const { doc, layerId } = makeDoc();
    let d = animCommands.setKey(doc, layerId, 'transform.x', key(0, 80));
    d = animCommands.setKey(d, layerId, 'transform.x', key(30, 80));

    d = animCommands.editKeyValue(d, layerId, 'transform.x', 30, 420);

    const comp = primaryComposition(d)!;
    expect(comp.tracks[0]!.keys.map((k) => k.value)).toEqual([80, 420]);
    // The authored transform is untouched: editing a curve must not move the
    // property wherever the curve does not cover.
    expect(comp.layers[0]!.transform.x).toBe(0);
    // …and the renderer sees the edited curve.
    const evaluated = evaluateFrame(d, 15);
    expect(evaluated.ok && evaluated.frame.nodes[0]!.kind === 'solid-rect' ? evaluated.frame.nodes[0]!.transform.m[6] : null).toBe(250);
  });

  it('records the static it masks, once', () => {
    const { doc, layerId } = makeDoc();
    let d = animCommands.setKey(doc, layerId, 'transform.x', key(0, 80));
    d = animCommands.setKey(d, layerId, 'transform.x', key(30, 80));
    d = animCommands.editKeyValue(d, layerId, 'transform.x', 30, 420);
    d = animCommands.editKeyValue(d, layerId, 'transform.x', 30, 421);
    const k = primaryComposition(d)!.tracks[0]!.keys[1]!;
    expect(k.value).toBe(421);
    // First write wins: 0 is what the property held before it was animated.
    expect(k.restore).toBe(0);
  });

  it('is identity-preserving for a no-op keyed edit', () => {
    const { doc, layerId } = makeDoc();
    let d = animCommands.setKey(doc, layerId, 'transform.x', key(0, 80));
    d = animCommands.setKey(d, layerId, 'transform.x', key(30, 420));
    const again = animCommands.editKeyValue(d, layerId, 'transform.x', 30, 420);
    expect(again).toBe(d);
  });

  it('restores the authored static when the last key is deleted', () => {
    const { doc, layerId } = makeDoc();
    let d = animCommands.setKey(doc, layerId, 'transform.x', key(0, 80));
    d = animCommands.editKeyValue(d, layerId, 'transform.x', 0, 500);
    expect(primaryComposition(d)!.layers[0]!.transform.x).toBe(0);

    d = animCommands.removeKey(d, layerId, 'transform.x', 0);
    expect(primaryComposition(d)!.tracks).toHaveLength(0);
    // The author's value, not the keyed value and not zero-by-accident: the key
    // recorded that the static was 0 when the animation began.
    expect(primaryComposition(d)!.layers[0]!.transform.x).toBe(0);
    const evaluated = evaluateFrame(d, 0);
    expect(evaluated.ok && evaluated.frame.nodes[0]!.kind === 'solid-rect' ? evaluated.frame.nodes[0]!.transform.m[6] : null).toBe(0);
  });

  it('leaves the rest of the curve untouched when a middle key is deleted', () => {
    const { doc, layerId } = makeDoc();
    let d = animCommands.setKey(doc, layerId, 'transform.x', key(0, 0));
    d = animCommands.setKey(d, layerId, 'transform.x', key(10, 100));
    d = animCommands.setKey(d, layerId, 'transform.x', key(20, 0));

    const xAt = (doc2: ProjectDocument, frame: number): number | null => {
      const r = evaluateFrame(doc2, frame);
      return r.ok && r.frame.nodes[0]!.kind === 'solid-rect' ? r.frame.nodes[0]!.transform.m[6] : null;
    };

    expect(xAt(d, 10)).toBe(100);
    d = animCommands.removeKey(d, layerId, 'transform.x', 10);
    // Two keys remain and the reading at the deleted frame is the neighbours'
    // answer — linear from 0 to 0 is 0 — rather than a jump to the static.
    expect(primaryComposition(d)!.tracks[0]!.keys.map((k) => k.frame)).toEqual([0, 20]);
    expect(xAt(d, 10)).toBe(0);
    // …and the surviving keys keep their values.
    expect(xAt(d, 0)).toBe(0);
    expect(xAt(d, 20)).toBe(0);
  });

  it('keeps a recorded fallback readable through a later deletion', () => {
    const { doc, layerId } = makeDoc();
    let d = animCommands.setKey(doc, layerId, 'transform.x', key(0, 80));
    d = animCommands.setKey(d, layerId, 'transform.x', key(30, 80));
    // An unkeyed-style edit at frame 30 records that the static is 0.
    d = animCommands.editKeyValue(d, layerId, 'transform.x', 30, 420);
    d = animCommands.removeKey(d, layerId, 'transform.x', 30);
    // Only the frame-0 key remains, so the curve reads 80 everywhere; the static
    // underneath is still the author's 0 and is never overwritten by removal.
    expect(primaryComposition(d)!.layers[0]!.transform.x).toBe(0);
    expect(primaryComposition(d)!.tracks[0]!.keys).toHaveLength(1);
  });

  it('refuses a non-finite keyed edit', () => {
    const { doc, layerId } = makeDoc();
    let d = animCommands.setKey(doc, layerId, 'transform.x', key(0, 80));
    const same = animCommands.editKeyValue(d, layerId, 'transform.x', 0, Number.NaN);
    expect(same).toBe(d);
  });

  it('ignores a keyed edit at a frame with no key', () => {
    const { doc, layerId } = makeDoc();
    let d = animCommands.setKey(doc, layerId, 'transform.x', key(0, 80));
    expect(animCommands.editKeyValue(d, layerId, 'transform.x', 7, 1)).toBe(d);
  });
});

it('moving a Bezier key translates absolute tangent frames without changing their values', () => {
 const {doc, layerId}=makeDoc();
 const d=animCommands.setKey(doc,layerId,'transform.x',{frame:10,value:20,interpolation:'bezier',inHandle:{frame:8,value:15},outHandle:{frame:13,value:25}});
 const moved=animCommands.moveKeys(d,layerId,'transform.x',[10],5);
 const k=primaryComposition(moved)!.tracks[0]!.keys[0]!;
 expect(k.frame).toBe(15);expect(k.inHandle).toEqual({frame:13,value:15});expect(k.outHandle).toEqual({frame:18,value:25});
 expect(primaryComposition(d)!.tracks[0]!.keys[0]!.inHandle!.frame).toBe(8);
});
