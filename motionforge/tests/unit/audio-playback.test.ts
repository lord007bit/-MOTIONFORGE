/**
 * Audio playback planning — the OQ-9 contract, tested without an audio device.
 *
 * `createAudioPlayback` needs a browser, but the decisions that matter are pure: when to start,
 * when the audio is close enough to leave alone, when to nudge the rate, and when the error is
 * large enough that a nudge would sound like a warble and a restart is the honest fix. Those
 * live in `planPlayback` / `clipLocalSeconds` / `activeClip`, so they can be asserted here.
 *
 * The rest of the file checks the *shape* of the claim: no wall clock, no `AudioContext` at
 * import time, and no import of the playback adapter from the evaluator. Those are the ways a
 * playback feature usually breaks OQ-9.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DRIFT_TOLERANCE_SECONDS,
  DEFAULT_RESYNC_SECONDS,
  activeClip,
  clipLocalSeconds,
  planPlayback,
  type PlaybackClip,
  type PlaybackSource,
} from '../../apps/motionforge/src/platform/audio-playback.js';

const source = (seconds: number, sampleRate = 1000): PlaybackSource => ({
  assetId: 'a1',
  channels: [new Float32Array(Math.round(seconds * sampleRate))],
  sampleRate,
});

const clip: PlaybackClip = { assetId: 'a1', startFrame: 30, gain: 1 };

describe('clipLocalSeconds', () => {
  it('maps the clip start frame to zero', () => {
    expect(clipLocalSeconds(clip, source(2), 30, 30)).toBe(0);
  });

  it('maps later frames to source seconds at the project frame rate', () => {
    // Frame 60 is 30 frames after the clip starts; at 30 fps that is one second in.
    expect(clipLocalSeconds(clip, source(2), 60, 30)).toBeCloseTo(1, 9);
  });

  it('is null before the clip starts', () => {
    expect(clipLocalSeconds(clip, source(2), 29, 30)).toBeNull();
  });

  it('is null at and past the end of the source', () => {
    // Exactly the end is already silent: there is no sample at `length`.
    expect(clipLocalSeconds(clip, source(2), 90, 30)).toBeNull();
    expect(clipLocalSeconds(clip, source(2), 200, 30)).toBeNull();
  });

  it('is null for an empty or malformed source', () => {
    expect(clipLocalSeconds(clip, { assetId: 'a1', channels: [], sampleRate: 1000 }, 30, 30)).toBeNull();
    expect(clipLocalSeconds(clip, source(2), 30, 0)).toBeNull();
  });

  it('respects a non-integer frame rate', () => {
    // 30000/1001 fps: 30 frames past the start is 1.001 s, not the 1 s a 30 fps assumption gives.
    const fps = 30000 / 1001;
    expect(clipLocalSeconds(clip, source(2), 30 + 30, fps)).toBeCloseTo(30 / fps, 9);
    expect(30 / fps).toBeGreaterThan(1);
  });
});

describe('planPlayback', () => {
  const base = {
    driftToleranceSeconds: DEFAULT_DRIFT_TOLERANCE_SECONDS,
    resyncSeconds: DEFAULT_RESYNC_SECONDS,
  };

  it('starts a source that is not running yet', () => {
    expect(planPlayback({ ...base, targetSeconds: 1, runningSeconds: null })).toEqual({
      kind: 'start',
      offsetSeconds: 1,
      gain: 1,
    });
  });

  it('leaves the rate alone inside the tolerance', () => {
    expect(planPlayback({ ...base, targetSeconds: 1, runningSeconds: 1.01 })).toEqual({ kind: 'rate', rate: 1 });
  });

  it('speeds up when the audio is behind the transport', () => {
    const plan = planPlayback({ ...base, targetSeconds: 1.05, runningSeconds: 1.0 });
    expect(plan.kind).toBe('rate');
    if (plan.kind === 'rate') expect(plan.rate).toBeGreaterThan(1);
  });

  it('slows down when the audio is ahead', () => {
    const plan = planPlayback({ ...base, targetSeconds: 1.0, runningSeconds: 1.05 });
    expect(plan.kind).toBe('rate');
    if (plan.kind === 'rate') expect(plan.rate).toBeLessThan(1);
  });

  it('never asks for a rate outside the audible limit', () => {
    // A large but not resync-worthy drift: 0.11 s late asks for 11%, clamped to 6%.
    const plan = planPlayback({ ...base, targetSeconds: 1.11, runningSeconds: 1.0 });
    expect(plan).toEqual({ kind: 'rate', rate: 1.06 });
  });

  it('restarts when the drift is too large to nudge', () => {
    expect(planPlayback({ ...base, targetSeconds: 3, runningSeconds: 1 })).toEqual({
      kind: 'resync',
      offsetSeconds: 3,
    });
  });

  it('resyncs in both directions', () => {
    expect(planPlayback({ ...base, targetSeconds: 0.5, runningSeconds: 2 })).toEqual({
      kind: 'resync',
      offsetSeconds: 0.5,
    });
  });

  it('is silent rather than wrong for a non-finite or negative target', () => {
    expect(planPlayback({ ...base, targetSeconds: Number.NaN, runningSeconds: null }).kind).toBe('silent');
    expect(planPlayback({ ...base, targetSeconds: -1, runningSeconds: null }).kind).toBe('silent');
  });

  it('treats a non-finite running position as "not started"', () => {
    expect(planPlayback({ ...base, targetSeconds: 1, runningSeconds: Number.NaN }).kind).toBe('start');
  });

  it('ignores a running position within one frame of the target at 60 fps', () => {
    // 16.7 ms drift is inside the 25 ms tolerance: no correction, so 60 fps playback is steady.
    expect(planPlayback({ ...base, targetSeconds: 1, runningSeconds: 1.0167 })).toEqual({ kind: 'rate', rate: 1 });
  });
});

describe('activeClip', () => {
  const request = {
    clips: [clip, { assetId: 'a2', startFrame: 0, gain: 0.5 }] as readonly PlaybackClip[],
    sources: new Map([
      ['a1', source(2)],
      ['a2', { assetId: 'a2', channels: [new Float32Array(3000)], sampleRate: 1000 }],
    ]),
    fps: 30,
    durationFrames: 300,
  };

  it('picks the clip covering the playhead', () => {
    expect(activeClip({ ...request, frame: 45, playing: true })?.clip.assetId).toBe('a1');
  });

  it('returns the first clip in document order when two overlap — deprecated helper only', () => {
    /**
     * `activeClip` is retained for callers that ask the old question, and it still answers it
     * the old way. **This is no longer the product's behaviour**: `soundingClips` returns both,
     * and the adapter mixes them. The parity suite
     * (`audio-preview-export-parity.test.ts`) asserts that the preview's selection equals the
     * export's contribution set, which is the property that actually matters.
     *
     * This test is kept because `activeClip` is still exported and its contract must not drift
     * silently. It is marked deprecated in the source.
     */
    expect(activeClip({ ...request, frame: 45, playing: true })?.clip.assetId).toBe('a1');
  });

  it('returns null when no clip covers the playhead', () => {
    expect(activeClip({ ...request, frame: 250, playing: true })).toBeNull();
  });

  it('ignores a clip whose samples were evicted', () => {
    const onlyMissing = {
      ...request,
      sources: new Map<string, PlaybackSource>(),
      frame: 45,
      playing: true,
    };
    expect(activeClip(onlyMissing)).toBeNull();
  });
});

describe('the adapter stays on its side of OQ-9', () => {
  const adapter = readFileSync(resolve('apps/motionforge/src/platform/audio-playback.ts'), 'utf8');

  it('does not read a wall clock', () => {
    /**
     * `ctx.currentTime` is the audio device's own clock and is what the *drift* is measured
     * against; `performance.now`/`Date.now` would make the adapter a second clock competing with
     * the rAF transport.
     */
    expect(adapter).not.toMatch(/performance\.now|Date\.now/);
  });

  it('constructs no AudioContext at module scope', () => {
    /**
     * Every construction must sit inside `ensureContext`, which is only reached from `sync` on a
     * play request. A top-level `new AudioContext()` is suspended before a gesture and the first
     * sound is silent — the exact bug this test exists to prevent.
     */
    const constructions = adapter.match(/new Ctor\(\)/g) ?? [];
    expect(constructions).toHaveLength(1);
    const fnStart = adapter.indexOf('const ensureContext');
    expect(fnStart).toBeGreaterThan(-1);
    expect(adapter.indexOf('new Ctor()')).toBeGreaterThan(fnStart);
  });

  it('is not imported by the evaluator or by export', () => {
    const evaluator = readFileSync(resolve('packages/engine/eval/src/evaluate.ts'), 'utf8');
    expect(evaluator).not.toMatch(/audio-playback/);
    const audio = readFileSync(resolve('packages/engine/audio/src/index.ts'), 'utf8');
    expect(audio).not.toMatch(/audio-playback/);
  });
});
