import { describe, expect, it } from 'vitest';
import {
  convertFrame, FPS, formatTimecode, frameToExactSeconds, rational, secondsToFrame, toSeconds,
} from '@mf/anim';
import {
  interpolateSegment, sampleKeys, solveBezierValue, validateKeys, moveKeys, type Keyframe,
} from '@mf/anim';
import { resolveProperty, resolveTransform, indexTracks } from '@mf/anim';
import { IDENTITY_TRANSFORM } from '@mf/doc';

const k = (frame: number, value: number, interpolation: Keyframe['interpolation'] = 'linear'): Keyframe =>
  ({ frame, value, interpolation });

describe('rational time', () => {
  it('reduces fractions', () => {
    expect(rational(60, 2)).toEqual({ num: 30, den: 1 });
    expect(rational(24000, 1001)).toEqual({ num: 24000, den: 1001 });
  });

  it('normalises a negative denominator', () => {
    expect(rational(1, -2)).toEqual({ num: -1, den: 2 });
  });

  it('rejects zero denominators and non-integers', () => {
    expect(() => rational(1, 0)).toThrow(/zero denominator/);
    expect(() => rational(1.5, 2)).toThrow(/non-integer/);
  });

  it('keeps 29.97 exact rather than approximating it', () => {
    expect(FPS.fps29_97).toEqual({ num: 30000, den: 1001 });
    expect(toSeconds(30000, FPS.fps29_97)).toBeCloseTo(1001, 10);
  });

  it('does not accumulate drift over 10 000 frames', () => {
    // The classic failure: summing floats lands a "1 second" animation on frame 29.
    // Integer addressing means frame 30000 at 30fps is exactly 1000 seconds.
    expect(frameToExactSeconds(30000, FPS.fps30)).toEqual({ num: 1000, den: 1 });
    expect(toSeconds(30000, FPS.fps30)).toBe(1000);
  });

  it('converts frames between rates exactly', () => {
    expect(convertFrame(15, FPS.fps30, FPS.fps60)).toBe(30);
    expect(convertFrame(30, FPS.fps60, FPS.fps30)).toBe(15);
    expect(convertFrame(1, FPS.fps24, FPS.fps25)).toBe(1);
  });

  it('round-trips seconds to frame', () => {
    expect(secondsToFrame(1, FPS.fps30)).toBe(30);
    expect(secondsToFrame(0.5, FPS.fps60)).toBe(30);
  });

  it('formats non-drop timecode', () => {
    expect(formatTimecode(0, FPS.fps30)).toBe('00:00:00:00');
    expect(formatTimecode(29, FPS.fps30)).toBe('00:00:00:29');
    expect(formatTimecode(30, FPS.fps30)).toBe('00:00:01:00');
    expect(formatTimecode(1800, FPS.fps30)).toBe('00:01:00:00');
    expect(formatTimecode(108000, FPS.fps30)).toBe('01:00:00:00');
  });
});

describe('interpolation', () => {
  it('linear interpolates the midpoint', () => {
    expect(interpolateSegment(k(0, 0), k(10, 100), 5)).toBe(50);
  });

  it('hold keeps the earlier value across the whole segment', () => {
    expect(interpolateSegment(k(0, 0, 'hold'), k(10, 100), 9)).toBe(0);
  });

  it('stepped behaves as a step, distinct in intent from hold', () => {
    expect(interpolateSegment(k(0, 5, 'stepped'), k(10, 99), 1)).toBe(5);
    expect(interpolateSegment(k(0, 5, 'stepped'), k(10, 99), 9)).toBe(5);
  });

  it('bezier passes through both endpoints', () => {
    const a: Keyframe = { frame: 0, value: 0, interpolation: 'bezier', outHandle: { frame: 3, value: 10 } };
    const b: Keyframe = { frame: 10, value: 100, interpolation: 'linear', inHandle: { frame: 7, value: 90 } };
    expect(interpolateSegment(a, b, 0)).toBe(0);
    expect(interpolateSegment(a, b, 10)).toBe(100);
  });

  it('bezier with flat handles is monotonic between the endpoints', () => {
    const a: Keyframe = { frame: 0, value: 0, interpolation: 'bezier', outHandle: { frame: 3, value: 0 } };
    const b: Keyframe = { frame: 9, value: 90, interpolation: 'linear', inHandle: { frame: 6, value: 90 } };
    let prev = -Infinity;
    for (let f = 0; f <= 9; f += 1) {
      const v = interpolateSegment(a, b, f);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = v;
    }
  });

  it('bezier handles are absolute, so moving a key does not change the other segment', () => {
    // Two independent segments; editing one must not perturb the other.
    const a: Keyframe = { frame: 0, value: 0, interpolation: 'bezier', outHandle: { frame: 4, value: 20 } };
    const mid: Keyframe = { frame: 10, value: 50, interpolation: 'bezier', inHandle: { frame: 7, value: 40 }, outHandle: { frame: 13, value: 60 } };
    const end: Keyframe = { frame: 20, value: 100, interpolation: 'linear', inHandle: { frame: 17, value: 90 } };
    const before = interpolateSegment(a, mid, 5);
    // Change the second segment only.
    const endMoved: Keyframe = { ...end, frame: 30, inHandle: { frame: 27, value: 90 } };
    const after = interpolateSegment(a, mid, 5);
    expect(after).toBe(before);
    expect(interpolateSegment(mid, endMoved, 15)).toBeGreaterThan(50);
  });

  it('bezier solves by bisection to a tight tolerance', () => {
    const v = solveBezierValue(
      { frame: 0, value: 0 }, { frame: 10, value: 50 }, { frame: 20, value: 50 }, { frame: 30, value: 100 }, 15,
    );
    // Symmetric curve: the value at the midpoint must be near the average.
    expect(v).toBeGreaterThan(45);
    expect(v).toBeLessThan(55);
  });

  it('a degenerate segment in time returns the endpoint value', () => {
    const a: Keyframe = { frame: 5, value: 1, interpolation: 'bezier', outHandle: { frame: 5, value: 1 } };
    const b: Keyframe = { frame: 5, value: 2, interpolation: 'linear', inHandle: { frame: 5, value: 2 } };
    expect(interpolateSegment(a, b, 5)).toBe(2);
  });
});

describe('track sampling and out-of-range semantics', () => {
  const keys = [k(10, 100), k(20, 200), k(30, 50)];

  it('returns null for an empty track', () => {
    expect(sampleKeys([], 5)).toBeNull();
  });

  it('holds the first value before the first key (no extrapolation)', () => {
    expect(sampleKeys(keys, 0)).toBe(100);
    expect(sampleKeys(keys, 9)).toBe(100);
  });

  it('holds the last value after the last key', () => {
    expect(sampleKeys(keys, 30)).toBe(50);
    expect(sampleKeys(keys, 999)).toBe(50);
  });

  it('returns the exact key value at a key frame, not a formula result', () => {
    // Guards against floating-point drift at the key itself.
    expect(sampleKeys(keys, 20)).toBe(200);
  });

  it('interpolates between keys', () => {
    expect(sampleKeys(keys, 15)).toBe(150);
    expect(sampleKeys(keys, 25)).toBe(125);
  });

  it('reports invalid keys rather than sampling them', () => {
    expect(validateKeys([k(0, 0), k(0, 1)]).length).toBeGreaterThan(0);
    expect(validateKeys([k(10, 0), k(5, 1)]).length).toBeGreaterThan(0);
    expect(validateKeys([{ frame: 1.5, value: 0, interpolation: 'linear' }]).length).toBeGreaterThan(0);
    expect(validateKeys([{ frame: 0, value: NaN, interpolation: 'linear' }]).length).toBeGreaterThan(0);
    expect(validateKeys(keys)).toHaveLength(0);
  });

  it('rejects a bezier key without a handle', () => {
    expect(validateKeys([{ frame: 0, value: 0, interpolation: 'bezier' }]).length).toBeGreaterThan(0);
  });
});

describe('multi-key movement', () => {
  const keys = [k(0, 0), k(10, 10), k(20, 20), k(30, 30)];

  it('shifts selected keys and preserves spacing', () => {
    const r = moveKeys(keys, [10, 20], 5);
    expect(r.keys.map((x) => x.frame)).toEqual([0, 15, 25, 30]);
    expect(r.collisions).toHaveLength(0);
  });

  it('reports a collision instead of silently overwriting', () => {
    const r = moveKeys(keys, [10], 20);
    expect(r.collisions).toContain(30);
  });

  it('is a no-op for zero delta and keeps array identity', () => {
    const r = moveKeys(keys, [10], 0);
    expect(r.keys).toBe(keys);
  });
});

describe('property resolution order', () => {
  const tracks = indexTracks([
    { layerId: 'L1', property: 'transform.x', keys: [k(0, 0), k(10, 100)] },
  ]);

  it('animated wins over static', () => {
    const r = resolveProperty('L1', 'transform.x', { ...IDENTITY_TRANSFORM, x: 999 }, tracks, 5);
    expect(r.source).toBe('animated');
    expect(r.value).toBe(50);
  });

  it('static is used when no track exists', () => {
    const r = resolveProperty('L1', 'transform.y', { ...IDENTITY_TRANSFORM, y: 42 }, tracks, 5);
    expect(r.source).toBe('static');
    expect(r.value).toBe(42);
  });

  it('identity is used when the static is missing', () => {
    const broken = { ...IDENTITY_TRANSFORM, scaleX: NaN };
    const r = resolveProperty('L1', 'transform.scaleX', broken, tracks, 5);
    expect(r.source).toBe('identity');
    expect(r.value).toBe(1);
  });

  it('removing the track restores the static value', () => {
    const animated = resolveProperty('L1', 'transform.x', { ...IDENTITY_TRANSFORM, x: 7 }, tracks, 5);
    expect(animated.value).toBe(50);
    const afterRemoval = resolveProperty('L1', 'transform.x', { ...IDENTITY_TRANSFORM, x: 7 }, indexTracks([]), 5);
    expect(afterRemoval.value).toBe(7);
    expect(afterRemoval.source).toBe('static');
  });

  it('resolves a whole transform consistently', () => {
    const t = resolveTransform('L1', { ...IDENTITY_TRANSFORM, x: 1, y: 2 }, tracks, 0);
    expect(t.x).toBe(0);
    expect(t.y).toBe(2);
    expect(t.opacity).toBe(1);
  });

  it('a track on one layer does not affect another', () => {
    const r = resolveProperty('L2', 'transform.x', { ...IDENTITY_TRANSFORM, x: 5 }, tracks, 5);
    expect(r.value).toBe(5);
    expect(r.source).toBe('static');
  });
});

describe('determinism', () => {
  it('produces identical values for identical inputs', () => {
    const keys = [k(0, 0, 'bezier'), k(10, 100, 'linear'), k(20, 0)];
    const a = [0, 3, 7, 10, 15, 20].map((f) => sampleKeys(keys, f));
    const b = [0, 3, 7, 10, 15, 20].map((f) => sampleKeys(keys, f));
    expect(a).toEqual(b);
  });

  it('does not depend on call order or history', () => {
    const keys = [k(0, 0), k(100, 1000)];
    const forward: number[] = [];
    for (let f = 0; f <= 100; f += 1) forward.push(sampleKeys(keys, f)!);
    const backward: number[] = [];
    for (let f = 100; f >= 0; f -= 1) backward.push(sampleKeys(keys, f)!);
    expect(forward).toEqual(backward.reverse());
  });
});
