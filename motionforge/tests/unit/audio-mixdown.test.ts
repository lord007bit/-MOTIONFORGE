import { describe, expect, it } from 'vitest';
import { mixdown, type MixdownClip, type MixdownSource } from '../../apps/motionforge/src/app/audio-mixdown.js';

/**
 * The audio bed a video export encodes.
 *
 * These tests are about the three ways a mixdown goes quietly wrong:
 *
 *  1. **Timing.** A clip placed at frame 30 must start at frame 30 of the exported range, converted
 *     through the composition's rate. Getting this wrong by a frame or two is a lip-sync drift
 *     nobody can attribute to anything, and it is invisible in any test that only checks "there is
 *     audio".
 *  2. **Silence that lies.** A missing or muted clip must produce a *stated* skip, so an export that
 *     comes out silent can say why rather than being reported as success.
 *  3. **Length.** The bed must be exactly as long as the export. A short bed makes the last frames
 *     silent; a long one makes the muxer's duration wrong.
 */

const HALF_SECOND_WAV: MixdownSource = {
  sampleRate: 48_000,
  // One channel of a constant 0.5, exactly 1 second at 48 kHz.
  channels: [new Float32Array(48_000).fill(0.5)],
};

const source = (value: number, seconds: number, sampleRate = 48_000, channelCount = 1): MixdownSource => ({
  sampleRate,
  channels: Array.from({ length: channelCount }, () => new Float32Array(Math.round(seconds * sampleRate)).fill(value)),
});

const clip = (overrides: Partial<MixdownClip> = {}): MixdownClip => ({
  assetId: 'a1',
  startFrame: 0,
  gain: 1,
  muted: false,
  ...overrides,
});

const sources = (entries: readonly [string, MixdownSource][]): ReadonlyMap<string, MixdownSource> => new Map(entries);

describe('mixdown', () => {
  it('produces exactly the exported range at the composition rate', () => {
    // 60 frames at 30 fps is 2 seconds; at 48 kHz that is 96 000 samples.
    const result = mixdown({
      clips: [clip()],
      sources: sources([['a1', source(0.5, 5)]]),
      fps: 30,
      frameCount: 60,
      sampleRate: 48_000,
      channels: 1,
    });
    expect(result.frames).toBe(96_000);
    expect(result.samples).toHaveLength(96_000);
  });

  it('starts a clip at the frame it is placed on, not at the start of the export', () => {
    // Placed at frame 30 = 1 s, in a 2 s export. The first second must be silent.
    const result = mixdown({
      clips: [clip({ startFrame: 30 })],
      sources: sources([['a1', source(0.5, 5)]]),
      fps: 30,
      frameCount: 60,
      sampleRate: 48_000,
      channels: 1,
    });
    const at = (sample: number): number => result.samples[sample] ?? Number.NaN;
    expect(at(0)).toBe(0);
    expect(at(47_999)).toBe(0);
    // The clip's own first sample lands on the first sample of second 1.
    expect(at(48_000)).toBeCloseTo(0.5, 6);
    expect(at(95_999)).toBeCloseTo(0.5, 6);
  });

  it('applies gain and sums overlapping clips instead of dropping the later one', () => {
    /**
     * The preview plays one clip at a time (monitoring). An export must not: dropping the second
     * clip would silently lose authored material, and the author would only find out by scrubbing
     * the output. So overlapping regions sum, and the sum is what gets encoded.
     */
    const result = mixdown({
      clips: [clip({ assetId: 'a1', gain: 1 }), clip({ assetId: 'a2', gain: 0.5 })],
      sources: sources([
        ['a1', source(0.4, 1)],
        ['a2', source(0.8, 1)],
      ]),
      fps: 30,
      frameCount: 30,
      sampleRate: 48_000,
      channels: 1,
    });
    // 0.4 * 1 + 0.8 * 0.5 = 0.8
    expect(result.samples[1000]).toBeCloseTo(0.8, 6);
    expect(result.peak).toBeCloseTo(0.8, 6);
  });

  it('clips a source that runs past the end of the export rather than wrapping or truncating the bed', () => {
    const result = mixdown({
      clips: [clip()],
      sources: sources([['a1', source(0.25, 10)]]),
      fps: 30,
      frameCount: 30, // 1 second
      sampleRate: 48_000,
      channels: 1,
    });
    expect(result.frames).toBe(48_000);
    expect(result.samples).toHaveLength(48_000);
    // The last sample is still real audio, not zero: the clip covers the whole range.
    expect(result.samples[47_999]).toBeCloseTo(0.25, 6);
  });

  it('takes the middle of a clip that starts before the exported range', () => {
    // A clip placed at frame -30 (1 s before the range) in a 1 s export contributes its second
    // second, which for a constant source looks the same — so use a ramp to make the offset visible.
    const ramp = new Float32Array(96_000);
    for (let i = 0; i < ramp.length; i += 1) ramp[i] = i / 96_000;
    const result = mixdown({
      clips: [clip({ startFrame: -30 })],
      sources: sources([['a1', { sampleRate: 48_000, channels: [ramp] }]]),
      fps: 30,
      frameCount: 30,
      sampleRate: 48_000,
      channels: 1,
    });
    /**
     * Sample 0 of the output corresponds to sample 48 000 of the source, i.e. value 0.5 — not 0.
     * If the reader wrapped or restarted, this would be near zero and the export would play the
     * wrong part of the clip.
     */
    expect(result.samples[0]).toBeCloseTo(0.5, 3);
    expect(result.samples[47_999]).toBeCloseTo(0.9999, 3);
  });

  it('feeds a mono source to every output channel', () => {
    const result = mixdown({
      clips: [clip()],
      sources: sources([['a1', source(0.3, 1)]]),
      fps: 30,
      frameCount: 30,
      sampleRate: 48_000,
      channels: 2,
    });
    expect(result.samples[100]).toBeCloseTo(0.3, 6); // left
    expect(result.samples[101]).toBeCloseTo(0.3, 6); // right
  });

  it('keeps a stereo source on its own channels', () => {
    const left = new Float32Array(48_000).fill(0.2);
    const right = new Float32Array(48_000).fill(-0.4);
    const result = mixdown({
      clips: [clip()],
      sources: sources([['a1', { sampleRate: 48_000, channels: [left, right] }]]),
      fps: 30,
      frameCount: 30,
      sampleRate: 48_000,
      channels: 2,
    });
    expect(result.samples[100]).toBeCloseTo(0.2, 6);
    expect(result.samples[101]).toBeCloseTo(-0.4, 6);
  });

  it('resamples 44.1 kHz to 48 kHz so the bed matches the encoder rate', () => {
    const result = mixdown({
      clips: [clip()],
      sources: sources([['a1', source(0.5, 1, 44_100)]]),
      fps: 30,
      frameCount: 30,
      sampleRate: 48_000,
      channels: 1,
    });
    // One second of source becomes one second of output, measured in the *output* rate.
    expect(result.frames).toBe(48_000);
    // A constant source is unchanged by nearest-neighbour resampling.
    expect(result.samples[47_000]).toBeCloseTo(0.5, 6);
  });

  it('states why a muted clip contributed nothing', () => {
    const result = mixdown({
      clips: [clip({ assetId: 'muted', muted: true })],
      sources: sources([['muted', source(0.5, 1)]]),
      fps: 30,
      frameCount: 30,
      sampleRate: 48_000,
      channels: 1,
    });
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]!.assetId).toBe('muted');
    expect(result.skipped[0]!.reason).toContain('muted');
    expect(result.peak).toBe(0);
  });

  it('states why a placed clip with no decoded audio contributed nothing', () => {
    const result = mixdown({
      clips: [clip({ assetId: 'missing' })],
      sources: sources([]),
      fps: 30,
      frameCount: 30,
      sampleRate: 48_000,
      channels: 1,
    });
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]!.reason).toContain('could not be decoded');
  });

  it('returns an empty bed for a zero-length export rather than dividing by zero', () => {
    const result = mixdown({
      clips: [clip()],
      sources: sources([['a1', HALF_SECOND_WAV]]),
      fps: 30,
      frameCount: 0,
      sampleRate: 48_000,
      channels: 2,
    });
    expect(result.frames).toBe(0);
    expect(result.samples).toHaveLength(0);
    expect(result.peak).toBe(0);
  });

  it('is deterministic: the same request twice produces identical samples', () => {
    /**
     * The property an export depends on. A mixdown that read a clock, an `AudioContext` or an
     * iteration order would produce a different file each run and make "the export matches the
     * preview" unfalsifiable.
     */
    const request = {
      clips: [clip({ assetId: 'a1' }), clip({ assetId: 'a2', startFrame: 10 })],
      sources: sources([
        ['a1', source(0.1, 1)],
        ['a2', source(0.2, 1)],
      ]),
      fps: 30,
      frameCount: 45,
      sampleRate: 48_000,
      channels: 2,
    } as const;
    const a = mixdown(request);
    const b = mixdown(request);
    expect(a.samples).toEqual(b.samples);
  });
});

/**
 * The resampler must actually interpolate, not hold the nearest sample.
 *
 * Written after `sampleChannel` was changed from nearest-neighbour to linear. It is a *mutation
 * test in disguise*: with nearest-neighbour every output of a source ramp is an exact source
 * sample, so **zero** outputs are fractional; with linear interpolation roughly 1 output in 44 is.
 * Measured both ways — 1 081 fractional outputs with the fix, **0** with the old implementation
 * restored — so this test cannot pass against the code it was written to replace.
 *
 * A ramp is used because it is the clearest case: any interpolation shows up immediately, and the
 * expected count can be reasoned about rather than tuned.
 */
describe('resampling interpolates rather than holds', () => {
  it('a 44.1 kHz ramp mixed down to 48 kHz contains fractional samples', () => {
    const source = new Float32Array(1000);
    for (let i = 0; i < source.length; i++) source[i] = i;

    const result = mixdown({
      clips: [{ assetId: 'a', startFrame: 0, lengthFrames: 30, gain: 1, muted: false }],
      sources: new Map([['a', { channels: [source], sampleRate: 44100 }]]),
      fps: 30,
      frameCount: 30,
      sampleRate: 48000,
      channels: 1,
    } as never);

    const fractional = [...result.samples].filter((v) => Math.abs(v - Math.round(v)) > 1e-6).length;

    // Nearest-neighbour gives exactly 0 here. Any interpolation gives hundreds.
    expect(fractional).toBeGreaterThan(500);
  });
});
