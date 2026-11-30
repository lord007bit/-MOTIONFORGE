/**
 * R2.7 / BUG-10 (integrity half): bezier handle time stays inside its segment, and a refused key
 * move is reported instead of silently snapping back. Multi-track drag is R4.
 */
import { describe, expect, it } from 'vitest';
import { addLayer, createProject, primaryComposition, type ProjectDocument } from '@mf/doc';
import { sequentialIdSource } from '@mf/core';
import { solveBezierValue } from '@mf/anim';
import { animatedPropertiesOf, animCommands, keyCollisionMessage, keyMoveCollisions } from '../../apps/motionforge/src/commands/animCommands.js';

const ids = sequentialIdSource();
const makeDoc = (): { doc: ProjectDocument; layerId: string } => {
  let doc = createProject({ name: 'Keys', ids, width: 64, height: 64 });
  doc = addLayer(doc, { ids, name: 'L', kind: 'solid' });
  return { doc, layerId: primaryComposition(doc)!.layers[0]!.id };
};
const key = (frame: number, value: number) => ({ frame, value, interpolation: 'bezier' as const });

function twoKeys() {
  const { doc, layerId } = makeDoc();
  let d = animCommands.setKey(doc, layerId, 'transform.x', key(10, 0));
  d = animCommands.setKey(d, layerId, 'transform.x', key(20, 100));
  return { d, layerId };
}
const keysOf = (d: ProjectDocument) => primaryComposition(d)!.tracks[0]!.keys;

describe('setHandle clamps handle time into the segment', () => {
  it('an out-handle dragged past the next key stops at it; its value is kept', () => {
    const { d, layerId } = twoKeys();
    const next = animCommands.setHandle(d, layerId, 'transform.x', 10, 'out', { frame: 35, value: 80 });
    expect(keysOf(next)[0]!.outHandle).toEqual({ frame: 20, value: 80 });
  });

  it('an out-handle dragged before its own key stops at it', () => {
    const { d, layerId } = twoKeys();
    const next = animCommands.setHandle(d, layerId, 'transform.x', 10, 'out', { frame: 2, value: 5 });
    expect(keysOf(next)[0]!.outHandle).toEqual({ frame: 10, value: 5 });
  });

  it('an in-handle is clamped between the previous key and its own', () => {
    const { d, layerId } = twoKeys();
    expect(keysOf(animCommands.setHandle(d, layerId, 'transform.x', 20, 'in', { frame: 0, value: 50 }))[1]!.inHandle).toEqual({ frame: 10, value: 50 });
    expect(keysOf(animCommands.setHandle(d, layerId, 'transform.x', 20, 'in', { frame: 25, value: 50 }))[1]!.inHandle).toEqual({ frame: 20, value: 50 });
  });

  it('a handle inside the segment is stored unchanged', () => {
    const { d, layerId } = twoKeys();
    expect(keysOf(animCommands.setHandle(d, layerId, 'transform.x', 10, 'out', { frame: 14, value: 30 }))[0]!.outHandle).toEqual({ frame: 14, value: 30 });
  });

  it('rejects non-finite handles', () => {
    const { d, layerId } = twoKeys();
    expect(animCommands.setHandle(d, layerId, 'transform.x', 10, 'out', { frame: Number.NaN, value: 1 })).toBe(d);
  });
});

describe('the curve stays a function of time even for handles stored out of range', () => {
  it('has no jump when handle frames were stored outside the segment', () => {
    /**
     * Before the clamp, bisection on a folded x(t) picked a different branch from one frame to the
     * next, so the value jumped (measured: 39–49 units between quarter-frames on a 0→100 segment).
     * Clamped, the steepest step is the middle of a full ease, 18.74 units per quarter-frame.
     */
    for (const [h1, h2] of [[40, -10], [100, -70], [60, -30]] as const) {
      let previous: number | null = null;
      let maxJump = 0;
      for (let f = 0; f <= 30; f += 0.25) {
        const v = solveBezierValue({ frame: 0, value: 0 }, { frame: h1, value: 0 }, { frame: h2, value: 100 }, { frame: 30, value: 100 }, f);
        if (previous !== null) maxJump = Math.max(maxJump, Math.abs(v - previous));
        previous = v;
      }
      expect(maxJump, `handles at ${String(h1)}/${String(h2)}`).toBeLessThan(25);
    }
  });

  it('in-range handles evaluate exactly as before', () => {
    const v = solveBezierValue({ frame: 0, value: 0 }, { frame: 10, value: 0 }, { frame: 20, value: 100 }, { frame: 30, value: 100 }, 15);
    expect(v).toBeCloseTo(50, 9);
  });
});

describe('a refused key move is reported', () => {
  it('finds the frames a move would land on', () => {
    const { d } = twoKeys();
    const comp = primaryComposition(d)!;
    const layerId = comp.layers[0]!.id;
    expect(keyMoveCollisions(comp, layerId, 'transform.x', [10], 10)).toEqual([20]);
    expect(keyMoveCollisions(comp, layerId, 'transform.x', [10], 5)).toEqual([]);
    // Moving both keys together never collides with itself.
    expect(keyMoveCollisions(comp, layerId, 'transform.x', [10, 20], 10)).toEqual([]);
  });

  it('agrees with the command: a colliding move is refused, a free one is applied', () => {
    const { d, layerId } = twoKeys();
    expect(animCommands.moveKeys(d, layerId, 'transform.x', [10], 10)).toBe(d);
    expect(keysOf(animCommands.moveKeys(d, layerId, 'transform.x', [10], 5)).map((k) => k.frame)).toEqual([15, 20]);
  });

  it('says what happened', () => {
    expect(keyCollisionMessage([20])).toBe('Key not moved: frame 20 already has a key on this property.');
    expect(keyCollisionMessage([1, 2, 3, 4])).toMatch(/^Keys not moved: frames 1, 2, 3…/);
  });
});

describe('a viewport drag keys only the properties animated on the dragged layer (BUG-16)', () => {
  it('ignores tracks that belong to other layers', () => {
    const { doc, layerId: animatedLayer } = makeDoc();
    const withSecond = addLayer(doc, { ids, name: 'Static', kind: 'solid' });
    const staticLayer = primaryComposition(withSecond)!.layers.find((l) => l.id !== animatedLayer)!.id;
    const d = animCommands.setKey(withSecond, animatedLayer, 'transform.x', key(0, 10));
    const tracks = primaryComposition(d)!.tracks;
    expect([...animatedPropertiesOf(tracks, animatedLayer)]).toEqual(['transform.x']);
    expect([...animatedPropertiesOf(tracks, staticLayer)]).toEqual([]);
  });
});
