import { describe, expect, it } from 'vitest';
import { frameForElapsed } from '../../apps/motionforge/src/app/coordination/playback.js';
import { FPS } from '@mf/anim';

describe('playback frame scheduling', () => {
  it('starts on the start frame', () => {
    const r = frameForElapsed(0, 0, 10, FPS.fps30, 0, 300, false);
    expect(r.frame).toBe(10);
    expect(r.ended).toBe(false);
  });

  it('advances one frame per frame period', () => {
    // 30fps -> one frame per 33.33ms. At 200ms, floor(200*30/1000) = 6 frames.
    const r = frameForElapsed(0, 200, 0, FPS.fps30, 0, 300, false);
    expect(r.frame).toBe(6);
  });

  it('skips frames when a callback is late instead of slowing down', () => {
    // A 100ms gap is three frame periods at 30fps; the animation keeps real time.
    const r = frameForElapsed(0, 100, 0, FPS.fps30, 0, 300, false);
    expect(r.frame).toBe(3);
  });

  it('does not drift over many periods', () => {
    // 10,000 frames at 30fps is exactly 333,333.33ms. Derived from elapsed time,
    // the frame index is absolute, so no per-tick rounding accumulates.
    const elapsed = (10000 * 1000) / 30;
    const r = frameForElapsed(0, elapsed, 0, FPS.fps30, 0, 20000, false);
    expect(r.frame).toBe(10000);
  });

  it('handles a 29.97 rate exactly', () => {
    // One second at 30000/1001 is 29.97 frames -> frame 29.
    const r = frameForElapsed(0, 1000, 0, FPS.fps29_97, 0, 300, false);
    expect(r.frame).toBe(29);
  });

  it('stops at the range end when not looping', () => {
    const r = frameForElapsed(0, 100000, 0, FPS.fps30, 0, 50, false);
    expect(r.frame).toBe(50);
    expect(r.ended).toBe(true);
  });

  it('loops within the range when looping', () => {
    const r = frameForElapsed(0, 100000, 0, FPS.fps30, 0, 10, true);
    expect(r.frame).toBeGreaterThanOrEqual(0);
    expect(r.frame).toBeLessThanOrEqual(10);
    expect(r.ended).toBe(false);
  });

  it('respects a playback range that does not start at zero', () => {
    const r = frameForElapsed(0, 0, 40, FPS.fps30, 40, 60, false);
    expect(r.frame).toBe(40);
    const later = frameForElapsed(0, 100, 40, FPS.fps30, 40, 60, false);
    expect(later.frame).toBe(43);
  });

  it('is a pure function of its inputs', () => {
    const a = frameForElapsed(1000, 2500, 5, FPS.fps30, 0, 300, false);
    const b = frameForElapsed(1000, 2500, 5, FPS.fps30, 0, 300, false);
    expect(a).toEqual(b);
  });

  it('is monotonic in elapsed time', () => {
    let prev = -1;
    for (let ms = 0; ms <= 1000; ms += 7) {
      const { frame } = frameForElapsed(0, ms, 0, FPS.fps30, 0, 300, false);
      expect(frame).toBeGreaterThanOrEqual(prev);
      prev = frame;
    }
  });
});
