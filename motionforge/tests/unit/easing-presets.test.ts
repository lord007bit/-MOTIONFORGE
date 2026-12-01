/**
 * R4.7: easing presets, the Newton step in `solveBezierValue`, and `keyCommands.applyEasing`.
 *
 * Property tests (R4 testing requirement "easing monotonicity"): a preset without overshoot never
 * reverses the motion between its keys, whatever the span and values; scalar and typed keys sample
 * the same progress for the same preset; the Newton solver agrees with a reference bisection.
 */
import { describe, expect, it } from 'vitest';
import {
  EASING_PRESETS,
  cubicBezierProgress,
  invertBezierTime,
  presetHandles,
  presetOfCurve,
  presetOfSegment,
  sampleKeys,
  solveBezierValue,
  type Handle,
  type Keyframe,
} from '@mf/anim';
import { addLayer, createProject, validateProjectDocument, type ProjectDocument } from '@mf/doc';
import { keyCommands, type KeyEdit } from '../../apps/motionforge/src/commands/keyCommands.js';

/** A small deterministic PRNG, so a failure reproduces. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Reference inversion: 200 halvings, no Newton. */
function referenceBezier(p0: Handle, p1: Handle, p2: Handle, p3: Handle, frame: number): number {
  const b = (a: number, c: number, d: number, e: number, t: number) => {
    const u = 1 - t;
    return u * u * u * a + 3 * u * u * t * c + 3 * u * t * t * d + t * t * t * e;
  };
  if (frame <= p0.frame) return p0.value;
  if (frame >= p3.frame) return p3.value;
  const c1 = Math.min(p3.frame, Math.max(p0.frame, p1.frame));
  const c2 = Math.min(p3.frame, Math.max(p0.frame, p2.frame));
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 200; i += 1) {
    const mid = (lo + hi) / 2;
    if (b(p0.frame, c1, c2, p3.frame, mid) < frame) lo = mid;
    else hi = mid;
  }
  return b(p0.value, p1.value, p2.value, p3.value, (lo + hi) / 2);
}

const segment = (a: { frame: number; value: number }, b: { frame: number; value: number }, presetId: string): Keyframe[] => {
  const preset = EASING_PRESETS.find((p) => p.id === presetId)!;
  if (!preset.curve) return [{ ...a, interpolation: preset.interpolation }, { ...b, interpolation: 'linear' }];
  const h = presetHandles(a, b, preset.curve);
  return [{ ...a, interpolation: 'bezier', outHandle: h.outHandle }, { ...b, interpolation: 'linear', inHandle: h.inHandle }];
};

describe('solveBezierValue (Newton with bisection fallback)', () => {
  /**
   * Both solvers stop within 1e-9 *frames*. Where the time curve is well sloped that pins the value
   * to ~1e-9 too; where it is flat (a handle on the far end of the segment, which makes x′(t) = 0
   * somewhere inside) the same time tolerance allows ~1e-3 of value — the old bisection-only solver
   * gave exactly the same answer on those curves. Hence two tolerances.
   */
  it('agrees with a 200-step bisection on 2 000 random curves (1e-6; 1e-3 where the time curve is flat)', () => {
    const r = rng(7);
    for (let n = 0; n < 2000; n += 1) {
      const f0 = Math.floor(r() * 50);
      const f3 = f0 + 1 + Math.floor(r() * 200);
      const span = f3 - f0;
      const p0 = { frame: f0, value: r() * 200 - 100 };
      const p3 = { frame: f3, value: r() * 200 - 100 };
      // Some handles deliberately leave the segment (clamped in time) or sit on its ends (flat slopes).
      const u1 = r() < 0.1 ? (r() < 0.5 ? 0 : 1) : r() * 1.4 - 0.2;
      const u2 = r() < 0.1 ? (r() < 0.5 ? 0 : 1) : r() * 1.4 - 0.2;
      const p1 = { frame: f0 + u1 * span, value: r() * 400 - 200 };
      const p2 = { frame: f0 + u2 * span, value: r() * 400 - 200 };
      const ordinary = u1 > 0.02 && u1 < 0.6 && u2 > 0.4 && u2 < 0.98;
      for (let k = 0; k <= 8; k += 1) {
        const frame = f0 + (span * k) / 8;
        const got = solveBezierValue(p0, p1, p2, p3, frame);
        const want = referenceBezier(p0, p1, p2, p3, frame);
        expect(Math.abs(got - want), `curve ${String(n)} frame ${String(frame)}`).toBeLessThan(ordinary ? 1e-6 : 1e-3);
      }
    }
  });

  it('an ordinary ease converges by Newton alone, in a few steps (the point of the change)', () => {
    for (const preset of EASING_PRESETS.filter((p) => p.curve)) {
      const span = 24;
      const c1 = preset.curve!.x1 * span;
      const c2 = preset.curve!.x2 * span;
      for (let f = 0.5; f < span; f += 0.5) {
        const r = invertBezierTime(0, c1, c2, span, f);
        expect(r.bisectionSteps, `${preset.id} @${String(f)} fell back to bisection`).toBe(0);
        expect(r.newtonSteps, `${preset.id} @${String(f)}`).toBeLessThanOrEqual(6);
      }
    }
    // A flat time curve (handles on the far ends: x′ = 0 mid-segment) falls back, and still lands.
    const flat = invertBezierTime(0, 24, 0, 24, 12);
    expect(flat.t).toBeCloseTo(0.5, 6);
  });

  it('is exact at the keys and holds outside the segment', () => {
    const p0 = { frame: 10, value: 3 };
    const p3 = { frame: 20, value: 9 };
    expect(solveBezierValue(p0, { frame: 13, value: 3 }, { frame: 17, value: 9 }, p3, 10)).toBe(3);
    expect(solveBezierValue(p0, { frame: 13, value: 3 }, { frame: 17, value: 9 }, p3, 20)).toBe(9);
    expect(solveBezierValue(p0, { frame: 13, value: 3 }, { frame: 17, value: 9 }, p3, 5)).toBe(3);
  });
});

describe('easing presets', () => {
  it('every preset without overshoot is monotonic between its keys, for any span and values', () => {
    const r = rng(11);
    for (const preset of EASING_PRESETS.filter((p) => !p.overshoots)) {
      for (let n = 0; n < 60; n += 1) {
        const a = { frame: Math.floor(r() * 40), value: r() * 1000 - 500 };
        const b = { frame: a.frame + 2 + Math.floor(r() * 120), value: r() * 1000 - 500 };
        const keys = segment(a, b, preset.id);
        const dir = Math.sign(b.value - a.value);
        let prev = a.value;
        for (let f = a.frame; f <= b.frame; f += 0.5) {
          const v = sampleKeys(keys, f)!;
          expect((v - prev) * dir, `${preset.id} reversed at ${String(f)}`).toBeGreaterThanOrEqual(-1e-9);
          expect(Math.min(a.value, b.value) - 1e-9 <= v && v <= Math.max(a.value, b.value) + 1e-9, `${preset.id} left the range`).toBe(true);
          prev = v;
        }
      }
    }
  });

  it('overshoot presets do leave the range (that is what they are for), and come back to the key', () => {
    const keys = segment({ frame: 0, value: 0 }, { frame: 30, value: 100 }, 'back-out');
    const values = Array.from({ length: 31 }, (_, f) => sampleKeys(keys, f)!);
    expect(Math.max(...values)).toBeGreaterThan(105);
    expect(values[30]).toBe(100);
  });

  it('a scalar segment and a typed segment with the same preset sample the same progress', () => {
    for (const preset of EASING_PRESETS.filter((p) => p.curve)) {
      const keys = segment({ frame: 0, value: 0 }, { frame: 24, value: 1 }, preset.id);
      for (let f = 0; f <= 24; f += 1) {
        expect(Math.abs(sampleKeys(keys, f)! - cubicBezierProgress(preset.curve!, f / 24)), `${preset.id} @${String(f)}`).toBeLessThan(1e-6);
      }
    }
  });

  it('ease in starts slow, ease out ends slow (the CSS meaning)', () => {
    const at = (id: string, f: number) => sampleKeys(segment({ frame: 0, value: 0 }, { frame: 10, value: 1 }, id), f)!;
    expect(at('ease-in', 2)).toBeLessThan(0.2);
    expect(at('ease-out', 2)).toBeGreaterThan(0.2);
    expect(at('ease-in', 8)).toBeLessThan(0.8);
    expect(at('ease-out', 8)).toBeGreaterThan(0.8);
  });

  it('presets are recognised back from handles and curves', () => {
    for (const preset of EASING_PRESETS) {
      const [a, b] = segment({ frame: 5, value: 10 }, { frame: 35, value: -20 }, preset.id);
      expect(presetOfSegment(a!, b!)).toBe(preset.id);
      if (preset.curve) expect(presetOfCurve(preset.curve)).toBe(preset.id);
    }
    expect(presetOfCurve({ x1: 0.1, y1: 0.9, x2: 0.2, y2: 0.3 })).toBeNull();
  });
});

describe('keyCommands.applyEasing', () => {
  function project(): { doc: ProjectDocument; comp: string } {
    let doc = addLayer(createProject(), { kind: 'solid', name: 'A', ids: { next: () => 'L1' } } as never);
    doc = addLayer(doc, { kind: 'solid', name: 'B', ids: { next: () => 'L2' } } as never);
    const comp = doc.compositions[0]!;
    const k = (frame: number, value: number): Keyframe => ({ frame, value, interpolation: 'linear' });
    return {
      comp: comp.id as string,
      doc: {
        ...doc,
        compositions: [{
          ...comp,
          tracks: [
            { layerId: 'L1', property: 'transform.x', keys: [k(0, 0), k(10, 100), k(20, 50)] },
            { layerId: 'L2', property: 'transform.opacity', keys: [k(5, 0), k(15, 1)] },
          ],
          typedTracks: [
            { layerId: 'L1', property: 'solid.color', valueType: 'color', keys: [{ frame: 0, value: [1, 0, 0, 1], interpolation: 'linear' }, { frame: 10, value: [0, 1, 0, 1], interpolation: 'linear' }] },
          ],
        }],
      } as unknown as ProjectDocument,
    };
  }
  const ok = (e: KeyEdit) => {
    if (!e || 'refused' in e) throw new Error(JSON.stringify(e));
    const v = validateProjectDocument(e.doc);
    expect(v.ok, JSON.stringify(v)).toBe(true);
    return e;
  };
  const tracks = (d: ProjectDocument) => d.compositions[0]!;

  it('eases every selected segment across tracks and layers as one edit; scalar handles, typed curve', () => {
    const { doc, comp } = project();
    const e = ok(keyCommands.applyEasing(doc, comp, [
      { layerId: 'L1', property: 'transform.x', frame: 0 },
      { layerId: 'L2', property: 'transform.opacity', frame: 5 },
      { layerId: 'L1', property: 'solid.color', frame: 0 },
    ], 'ease-in-out'));
    expect(e.label).toBe('Ease in and out: 3 segments');
    const c = tracks(e.doc);
    const x = c.tracks[0]!.keys;
    expect(x[0]).toMatchObject({ interpolation: 'bezier', outHandle: { frame: 4.2, value: 0 } });
    expect(x[1]!.inHandle).toEqual({ frame: 5.8, value: 100 });
    expect(x[1]!.interpolation, 'the next segment is untouched').toBe('linear');
    expect(presetOfSegment(c.tracks[1]!.keys[0]!, c.tracks[1]!.keys[1]!)).toBe('ease-in-out');
    expect(c.typedTracks![0]!.keys[0]).toMatchObject({ interpolation: 'bezier', ease: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 } });
    expect(e.keys, 'the selection is kept').toHaveLength(3);
  });

  it('the last key of a track eases the segment arriving at it; two adjacent keys ease once', () => {
    const { doc, comp } = project();
    const last = ok(keyCommands.applyEasing(doc, comp, [{ layerId: 'L1', property: 'transform.x', frame: 20 }], 'ease-out'));
    expect(tracks(last.doc).tracks[0]!.keys[1]).toMatchObject({ interpolation: 'bezier' });
    expect(tracks(last.doc).tracks[0]!.keys[0]!.interpolation).toBe('linear');
    const pair = ok(keyCommands.applyEasing(doc, comp, [{ layerId: 'L2', property: 'transform.opacity', frame: 5 }, { layerId: 'L2', property: 'transform.opacity', frame: 15 }], 'ease-out'));
    expect(pair.label).toBe('Ease out: 1 segment');
  });

  it('linear and hold set the mode and drop the handles; re-applying is a no-op', () => {
    const { doc, comp } = project();
    const ref = [{ layerId: 'L1', property: 'transform.x', frame: 0 }];
    const eased = ok(keyCommands.applyEasing(doc, comp, ref, 'back-out')).doc;
    expect(keyCommands.applyEasing(eased, comp, ref, 'back-out')).toBeNull();
    const linear = ok(keyCommands.applyEasing(eased, comp, ref, 'linear')).doc;
    const [a, b] = tracks(linear).tracks[0]!.keys;
    expect(a!.interpolation).toBe('linear');
    expect('outHandle' in a!).toBe(false);
    expect('inHandle' in b!).toBe(false);
    const typedRef = [{ layerId: 'L1', property: 'solid.color', frame: 0 }];
    const typedEased = ok(keyCommands.applyEasing(eased, comp, typedRef, 'ease-in')).doc;
    expect(tracks(typedEased).typedTracks![0]!.keys[0]!.ease).toBeDefined();
    const hold = ok(keyCommands.applyEasing(typedEased, comp, typedRef, 'hold')).doc;
    expect(tracks(hold).typedTracks![0]!.keys[0]!.interpolation).toBe('hold');
    expect('ease' in tracks(hold).typedTracks![0]!.keys[0]!).toBe(false);
  });

  it('a locked layer refuses; an unknown preset or no keys is a no-op', () => {
    const { doc, comp } = project();
    const locked = { ...doc, compositions: [{ ...tracks(doc), layers: tracks(doc).layers.map((l) => (l.id === 'L2' ? { ...l, locked: true } : l)) }] } as ProjectDocument;
    expect(keyCommands.applyEasing(locked, comp, [{ layerId: 'L2', property: 'transform.opacity', frame: 5 }], 'ease-in')).toEqual({ refused: 'Easing not applied: a layer in the selection is locked.' });
    expect(keyCommands.applyEasing(doc, comp, [{ layerId: 'L1', property: 'transform.x', frame: 0 }], 'bounce')).toBeNull();
    expect(keyCommands.applyEasing(doc, comp, [], 'ease-in')).toBeNull();
  });
});
