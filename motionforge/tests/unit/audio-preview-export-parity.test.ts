/**
 * Preview and export must agree about what the composition sounds like.
 *
 * ## What this file exists to prevent
 *
 * Until 2026-11-02 the preview adapter played **one clip at a time** (`activeClip`, first match
 * in document order) while an export **summed every clip** (`mixdown`). Both were individually
 * well tested. Neither test could see the disagreement, because each asserted its own behaviour
 * against its own expectation — the single-clip behaviour was asserted as *correct*, in a test
 * named "prefers document order when two clips overlap".
 *
 * That is the shape of this whole correction stage: the evidence measured the wrong thing. So
 * this file does not test either side's internals. It states one property — **the set of clips
 * the preview sounds equals the set of clips the export mixes, with the same gains** — and
 * fails if either side drifts.
 *
 * ## Why it is a pure test
 *
 * `soundingClips` and `mixdown` are both functions of `(clips, sources, frame/frames, fps)`.
 * The AudioContext is only the mechanism that plays what `soundingClips` selects, so the
 * agreement can be established without a device — which means it runs in CI, unlike anything
 * that would need to listen to the speakers.
 */
import { describe, expect, it } from 'vitest';
import { mixdown, type MixdownSource } from '../../apps/motionforge/src/app/audio-mixdown.js';
import {
  activeClip,
  soundingClips,
  type PlaybackClip,
  type PlaybackSource,
} from '../../apps/motionforge/src/platform/audio-playback.js';

const FPS = 30;

/** `mixdown` requires `muted`; `PlaybackClip` defaults it. Normalise at the boundary. */
const forMixdown = (clips: readonly PlaybackClip[]) =>
  clips.map((c) => ({ assetId: c.assetId, startFrame: c.startFrame, gain: c.gain, muted: c.muted ?? false }));
const SAMPLE_RATE = 1000;

/** A source whose samples are a recognisable constant, so a sum is checkable by hand. */
function source(assetId: string, seconds: number, level: number): PlaybackSource & MixdownSource {
  const length = Math.round(seconds * SAMPLE_RATE);
  const channel = new Float32Array(length).fill(level);
  return { assetId, channels: [channel], sampleRate: SAMPLE_RATE };
}

function request(clips: readonly PlaybackClip[], sources: readonly PlaybackSource[], frame: number) {
  const map = new Map(sources.map((s) => [s.assetId, s]));
  return { clips, sources: map, fps: FPS, frame, playing: true, durationFrames: 600 };
}

/** Frames a mixdown covers, chosen so the export window spans the clips under test. */
const FRAMES = 600;

describe('preview sounds exactly the clips export mixes', () => {
  const a1 = source('a1', 4, 0.25);
  const a2 = source('a2', 4, 0.5);

  it('sounds both overlapping clips, not just the first', () => {
    const clips: PlaybackClip[] = [
      { assetId: 'a1', startFrame: 0, gain: 1 },
      { assetId: 'a2', startFrame: 0, gain: 1 },
    ];
    const frame = 30; // one second in; both cover the playhead

    const sounded = soundingClips(request(clips, [a1, a2], frame));
    expect(sounded.map((s) => s.clip.assetId)).toEqual(['a1', 'a2']);

    /**
     * The regression this test is for: `activeClip` returns one. It is kept exported for
     * callers that ask the old question, but if it were ever wired back into the adapter the
     * preview would silently return to playing a single clip.
     */
    expect(activeClip(request(clips, [a1, a2], frame))?.clip.assetId).toBe('a1');
  });

  it('sounds the same clips mixdown would contribute to that instant of the export', () => {
    const clips: PlaybackClip[] = [
      { assetId: 'a1', startFrame: 0, gain: 1 },
      { assetId: 'a2', startFrame: 15, gain: 0.5 },
    ];
    const frame = 45;

    const sounded = new Set(soundingClips(request(clips, [a1, a2], frame)).map((s) => s.clip.assetId));

    /**
     * Ask the export what it puts in the file, at the sample instant the playhead is on, by
     * building each clip alone and checking which produced non-zero energy there. This avoids
     * re-implementing mixdown's arithmetic in the test — the assertion is about *which clips
     * contribute*, which is what the two sides disagreed about.
     */
    const contributions = new Map<string, number>();
    for (const clip of clips) {
      const solo = mixdown({
        clips: forMixdown([clip]),
        sources: new Map([[clip.assetId, clip.assetId === 'a1' ? a1 : a2]]),
        fps: FPS,
        frameCount: FRAMES,
        sampleRate: SAMPLE_RATE,
        channels: 1,
      });
      const atSample = Math.round((frame / FPS) * SAMPLE_RATE);
      contributions.set(clip.assetId, solo.samples[atSample] ?? 0);
    }

    const audible = new Set(
      [...contributions.entries()].filter(([, value]) => value !== 0).map(([assetId]) => assetId),
    );
    expect(sounded).toEqual(audible);
  });

  it('applies the same gain the export applies', () => {
    const clips: PlaybackClip[] = [
      { assetId: 'a1', startFrame: 0, gain: 0.5 },
      { assetId: 'a2', startFrame: 0, gain: 0.25 },
    ];
    const frame = 30;

    /**
     * Preview: each voice multiplies its source by `clip.gain`, and the Web Audio graph sums the
     * voices at the destination. Export: `samples += sample * clip.gain`, also a sum. Both are
     * therefore `sum(level_i * gain_i)`; this asserts the two formulations agree numerically.
     */
    /** Levels are declared alongside the sources so the expected sum is not a magic number. */
    const level: Record<string, number> = { a1: 0.25, a2: 0.5 };
    const previewSum = soundingClips(request(clips, [a1, a2], frame)).reduce(
      (total, s) => total + (level[s.clip.assetId] ?? 0) * s.clip.gain,
      0,
    );

    const mixed = mixdown({
      clips: forMixdown(clips),
      sources: new Map([
        ['a1', a1],
        ['a2', a2],
      ]),
      fps: FPS,
      frameCount: FRAMES,
      sampleRate: SAMPLE_RATE,
      channels: 1,
    });
    const exported = mixed.samples[Math.round((frame / FPS) * SAMPLE_RATE)] ?? 0;

    expect(exported).toBeCloseTo(previewSum, 6);
    // 0.25*0.5 + 0.5*0.25 = 0.25
  });

  it('excludes muted clips on both sides, rather than mixing them at zero', () => {
    const clips: PlaybackClip[] = [
      { assetId: 'a1', startFrame: 0, gain: 1 },
      { assetId: 'a2', startFrame: 0, gain: 1, muted: true },
    ];
    const frame = 30;

    expect(soundingClips(request(clips, [a1, a2], frame)).map((s) => s.clip.assetId)).toEqual(['a1']);

    const mixed = mixdown({
      clips: forMixdown(clips),
      sources: new Map([
        ['a1', a1],
        ['a2', a2],
      ]),
      fps: FPS,
      frameCount: FRAMES,
      sampleRate: SAMPLE_RATE,
      channels: 1,
    });
    /** `mixdown` reports the muted clip in `skipped` rather than contributing samples. */
    expect(mixed.skipped.map((s) => s.assetId)).toEqual(['a2']);
    expect(mixed.samples[Math.round((frame / FPS) * SAMPLE_RATE)]).toBeCloseTo(0.25, 6);
  });

  it('excludes a clip whose audio could not be decoded on both sides', () => {
    const clips: PlaybackClip[] = [{ assetId: 'missing', startFrame: 0, gain: 1 }];
    const frame = 30;

    expect(soundingClips(request(clips, [], frame))).toEqual([]);

    const mixed = mixdown({
      clips: forMixdown(clips),
      sources: new Map<string, MixdownSource>(),
      fps: FPS,
      frameCount: FRAMES,
      sampleRate: SAMPLE_RATE,
      channels: 1,
    });
    expect(mixed.skipped).toHaveLength(1);
    expect(mixed.peak).toBe(0);
  });

  it('agrees about the boundary: a clip that has ended sounds nowhere', () => {
    const short = source('short', 1, 0.5);
    const clips: PlaybackClip[] = [{ assetId: 'short', startFrame: 0, gain: 1 }];
    /** One second at 30 fps is frame 30; `clipLocalSeconds` treats the end as outside. */
    const frame = 30;

    expect(soundingClips(request(clips, [short], frame))).toEqual([]);

    const mixed = mixdown({
      clips: forMixdown(clips),
      sources: new Map([['short', short]]),
      fps: FPS,
      frameCount: FRAMES,
      sampleRate: SAMPLE_RATE,
      channels: 1,
    });
    /** The sample index for frame 30 is the first sample past the source's last sample. */
    expect(mixed.samples[Math.round((frame / FPS) * SAMPLE_RATE)] ?? 0).toBe(0);
  });

  it('sounds a clip that starts mid-timeline at its own local zero', () => {
    const clips: PlaybackClip[] = [{ assetId: 'a1', startFrame: 90, gain: 1 }];

    expect(soundingClips(request(clips, [a1], 89))).toEqual([]);
    const atStart = soundingClips(request(clips, [a1], 90));
    expect(atStart).toHaveLength(1);
    expect(atStart[0]?.offsetSeconds).toBe(0);
  });

  it('keeps three overlapping clips distinct, including two of the same asset', () => {
    /**
     * Two clips of one asset is the case a cache keyed only by `assetId` would collapse: the
     * second voice would overwrite the first's bookkeeping and one of them would stop. The
     * adapter keys voices by `assetId@startFrame` for this reason.
     */
    const clips: PlaybackClip[] = [
      { assetId: 'a1', startFrame: 0, gain: 1 },
      { assetId: 'a1', startFrame: 30, gain: 0.5 },
      { assetId: 'a2', startFrame: 15, gain: 0.75 },
    ];
    const sounded = soundingClips(request(clips, [a1, a2], 45));
    expect(sounded).toHaveLength(3);
    /** Two voices of `a1` at different offsets, not one voice twice. */
    expect(new Set(sounded.map((s) => s.offsetSeconds)).size).toBe(3);
  });
});
