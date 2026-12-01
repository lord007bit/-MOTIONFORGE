/**
 * R4.4: moving a layer in time, trimming its in/out points, slipping a precomp.
 *
 * Invariants: every operation is one edit, never writes what the validator rejects, and refuses
 * (with a reason) rather than half-applying. A move keeps what the layer shows at its own frames:
 * keys, in/out and the precomp offset shift together.
 */
import { describe, expect, it } from 'vitest';
import { addLayer, createProject, validateProjectDocument, type Layer, type ProjectDocument } from '@mf/doc';
import { layerSpan, layerTimeCommands } from '../../apps/motionforge/src/commands/layerTimeCommands.js';

const lin = (frame: number, value: number) => ({ frame, value, interpolation: 'linear' as const });

function doc(layer: Partial<Layer> = {}, withKeys = true): ProjectDocument {
  const base = addLayer(createProject(), { kind: 'solid', name: 'Dot', ids: { next: () => 'L1' } } as never);
  const comp = base.compositions[0]!;
  return {
    ...base,
    compositions: [{
      ...comp,
      layers: [{ ...comp.layers[0]!, ...layer } as Layer],
      tracks: withKeys ? [{ layerId: 'L1' as never, property: 'transform.x', keys: [lin(10, 0), lin(20, 100)] }] : [],
      typedTracks: withKeys ? [{ layerId: 'L1' as never, property: 'solid.color', valueType: 'color', keys: [{ frame: 15, value: [1, 0, 0, 1], interpolation: 'linear' }] }] : [],
    }],
  };
}

const compId = (d: ProjectDocument) => d.compositions[0]!.id as string;
const layerOf = (d: ProjectDocument) => d.compositions[0]!.layers[0]!;
const valid = (d: ProjectDocument) => validateProjectDocument(JSON.parse(JSON.stringify(d))).ok;
const applied = (r: ReturnType<typeof layerTimeCommands.moveLayers>): ProjectDocument => {
  if (!r || 'refused' in r) throw new Error(`expected an edit, got ${JSON.stringify(r)}`);
  return r.doc;
};

describe('moveLayers', () => {
  it('shifts in, out, every scalar and typed key, and the precomp offset together, as one edit', () => {
    const d = doc({ inPoint: 5, outPoint: 50, startFrame: 3 });
    const r = layerTimeCommands.moveLayers(d, compId(d), ['L1'], 7);
    expect(r && 'label' in r && r.label).toBe('Move layer in time');
    const n = applied(r);
    expect(layerOf(n)).toMatchObject({ inPoint: 12, outPoint: 57, startFrame: 10 });
    expect(n.compositions[0]!.tracks[0]!.keys.map((k) => k.frame)).toEqual([17, 27]);
    expect(n.compositions[0]!.typedTracks![0]!.keys.map((k) => k.frame)).toEqual([22]);
    expect(valid(n)).toBe(true);
  });

  it('a layer shown from the start, moved later, now starts at the move; "to the end" stays to the end', () => {
    const d = doc();
    const n = applied(layerTimeCommands.moveLayers(d, compId(d), ['L1'], 4));
    expect(layerOf(n).inPoint).toBe(4);
    expect(layerOf(n).outPoint).toBeUndefined();
    expect(layerOf(n).startFrame).toBe(4);
  });

  it('moving back to frame 0 restores the normal form (fields absent)', () => {
    const d = doc({ inPoint: 6, startFrame: 6 }, false);
    const n = applied(layerTimeCommands.moveLayers(d, compId(d), ['L1'], -6));
    expect('inPoint' in layerOf(n)).toBe(false);
    expect('startFrame' in layerOf(n)).toBe(false);
  });

  it('refuses, whole, a move that would put the start or a key before frame 0, or touch a locked layer', () => {
    const d = doc({ inPoint: 5 });
    expect(layerTimeCommands.moveLayers(d, compId(d), ['L1'], -6)).toEqual({ refused: 'Layer not moved: it would start before frame 0.' });
    const k = doc();
    expect(layerTimeCommands.moveLayers(k, compId(k), ['L1'], -11)).toEqual({ refused: 'Layer not moved: one of its keys would move before frame 0.' });
    const locked = doc({ locked: true });
    expect(layerTimeCommands.moveLayers(locked, compId(locked), ['L1'], 1)).toEqual({ refused: 'Layer not moved: it is locked.' });
  });

  it('a layer with no in point and no keys can move before 0 (its content starts earlier)', () => {
    const d = doc({ kind: 'composition-ref' } as Partial<Layer>, false);
    const n = applied(layerTimeCommands.moveLayers(d, compId(d), ['L1'], -5));
    expect(layerOf(n).startFrame).toBe(-5);
    expect(layerOf(n).inPoint).toBeUndefined();
  });

  it('refuses a move that would end a layer at or before frame 0', () => {
    const d = doc({ outPoint: 5 }, false);
    expect(layerTimeCommands.moveLayers(d, compId(d), ['L1'], -5)).toEqual({ refused: 'Layer not moved: it would end before frame 0.' });
  });
});

describe('trimLayer', () => {
  it('sets an edge without moving content; out is held after in, in before out', () => {
    const d = doc({ inPoint: 5, outPoint: 50 });
    const a = applied(layerTimeCommands.trimLayer(d, compId(d), 'L1', 'in', 20));
    expect(layerOf(a)).toMatchObject({ inPoint: 20, outPoint: 50 });
    expect(a.compositions[0]!.tracks[0]!.keys.map((k) => k.frame)).toEqual([10, 20]); // keys stay
    expect(layerOf(applied(layerTimeCommands.trimLayer(d, compId(d), 'L1', 'in', 999)))).toMatchObject({ inPoint: 49 });
    expect(layerOf(applied(layerTimeCommands.trimLayer(d, compId(d), 'L1', 'out', 0)))).toMatchObject({ outPoint: 6 });
  });

  it('trimming to the composition ends removes the field (from the start / to the end)', () => {
    const d = doc({ inPoint: 5, outPoint: 50 });
    const duration = d.compositions[0]!.settings.durationFrames;
    expect('inPoint' in layerOf(applied(layerTimeCommands.trimLayer(d, compId(d), 'L1', 'in', -3)))).toBe(false);
    expect('outPoint' in layerOf(applied(layerTimeCommands.trimLayer(d, compId(d), 'L1', 'out', duration + 40)))).toBe(false);
  });

  it('is a no-op (null) when nothing changes, and refuses locked layers', () => {
    const d = doc({ inPoint: 5 });
    expect(layerTimeCommands.trimLayer(d, compId(d), 'L1', 'in', 5)).toBeNull();
    const locked = doc({ locked: true });
    expect(layerTimeCommands.trimLayer(locked, compId(locked), 'L1', 'in', 5)).toEqual({ refused: 'Layer not trimmed: it is locked.' });
  });

  it('layerSpan reads absent fields as the composition ends', () => {
    const d = doc();
    expect(layerSpan(d.compositions[0]!, layerOf(d))).toEqual({ start: 0, end: d.compositions[0]!.settings.durationFrames });
  });
});

describe('slipLayer', () => {
  it('moves only a precomp\'s content offset: in, out and keys stay', () => {
    const d = doc({ kind: 'composition-ref', inPoint: 5, outPoint: 50 } as Partial<Layer>);
    const n = applied(layerTimeCommands.slipLayer(d, compId(d), 'L1', -8));
    expect(layerOf(n)).toMatchObject({ inPoint: 5, outPoint: 50, startFrame: -8 });
    expect(n.compositions[0]!.tracks[0]!.keys.map((k) => k.frame)).toEqual([10, 20]);
  });

  it('refuses other layer kinds, saying why', () => {
    const d = doc();
    expect(layerTimeCommands.slipLayer(d, compId(d), 'L1', 1)).toEqual({ refused: 'Only a precomp layer can slip: other layers have no content timing of their own.' });
  });
});
