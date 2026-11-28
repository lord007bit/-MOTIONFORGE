/**
 * Analysis determinism and correctness, against signals whose answers are known in closed form.
 *
 * The point of these tests is not "the analyser runs". It is that a *named* property holds:
 * a 440 Hz tone reported by the centroid as 440 Hz, a silence producing zero, an onset landing
 * on the frame where a click happens. Where a test can only assert a bound rather than an exact
 * value, the bound is derived and written next to the assertion.
 */
import { describe, expect, it } from 'vitest';
import {
  analyse,
  toMono,
  summariseWaveform,
  decodeAudioAsset,
  detectContainer,
  parseWavFormat,
  decodeWavPcm16,
  buildFeatureGrid,
  resampleTrack,
  sampleGrid,
  featureKey,
  type FeatureTrack,
} from '@mf/audio';
import { DEFAULT_AUDIO_ANALYSIS, writeWavPcm16, tone, silence, clickTrain } from './audio-fixtures.js';

const SETTINGS = { ...DEFAULT_AUDIO_ANALYSIS, fftSize: 1024, hopSize: 256, bandCount: 8 };

const trackOf = (tracks: readonly FeatureTrack[], kind: string, bandIndex?: number) =>
  tracks.find((t) => t.kind === kind && t.bandIndex === bandIndex);

describe('mono mixdown', () => {
  it('averages two channels', () => {
    const mono = toMono([new Float32Array([1, 1]), new Float32Array([0, -1])]);
    expect(Array.from(mono)).toEqual([0.5, 0]);
  });

  it('passes a single channel through unchanged', () => {
    const only = new Float32Array([0.25, -0.5]);
    expect(toMono([only])).toBe(only);
  });

  it('handles no channels without throwing', () => {
    expect(toMono([]).length).toBe(0);
  });
});

describe('analysis', () => {
  const sampleRate = 8000;

  it('is byte-identical across runs', () => {
    /**
     * The determinism claim, in its strongest form. Not "within a tolerance" — the same bits.
     * If this fails, nothing above it is trustworthy, because a feature grid that varies between
     * runs makes every downstream binding non-reproducible.
     */
    const samples = [tone(440, 1, sampleRate, 0.8)];
    const a = analyse({ channels: samples, sampleRate, settings: SETTINGS });
    const b = analyse({ channels: samples, sampleRate, settings: SETTINGS });
    expect(a.windowCount).toBe(b.windowCount);
    for (let i = 0; i < a.tracks.length; i += 1) {
      expect(Array.from(a.tracks[i]!.values)).toEqual(Array.from(b.tracks[i]!.values));
      expect(a.tracks[i]!.normaliser).toBe(b.tracks[i]!.normaliser);
    }
  });

  it('reports silence as a flat zero grid, with a zero normaliser', () => {
    /**
     * The distinction the `normaliser` field exists for: all-zero because the audio is silent,
     * versus all-zero because normalisation divided by an enormous number.
     */
    const result = analyse({ channels: [silence(0.5, sampleRate)], sampleRate, settings: SETTINGS });
    const amplitude = trackOf(result.tracks, 'amplitude')!;
    expect(Math.max(...Array.from(amplitude.values))).toBe(0);
    expect(amplitude.normaliser).toBe(0);
  });

  it('locates a 440 Hz tone in the band that contains it', () => {
    const result = analyse({ channels: [tone(440, 1, sampleRate, 0.8)], sampleRate, settings: SETTINGS });
    const bands = result.tracks.filter((t) => t.kind === 'band');
    let bestIndex = -1;
    let bestMean = -1;
    bands.forEach((band, i) => {
      const mean = band.values.reduce((s, v) => s + v, 0) / band.values.length;
      if (mean > bestMean) {
        bestMean = mean;
        bestIndex = i;
      }
    });
    const winner = bands[bestIndex]!;
    const [lo, hi] = winner.bandRange!;
    // The band with the most energy must actually contain 440 Hz.
    expect(lo).toBeLessThanOrEqual(440);
    expect(hi).toBeGreaterThanOrEqual(440);
  });

  it('puts the spectral centroid near the tone frequency', () => {
    const sr = 44100;
    const result = analyse({
      channels: [tone(2000, 1, sr, 0.9)],
      sampleRate: sr,
      settings: { ...SETTINGS, fftSize: 4096, hopSize: 1024 },
    });
    const centroid = trackOf(result.tracks, 'centroid')!;
    // Normalised by Nyquist: 2000 Hz at 44.1 kHz is 2000/22050 of full scale.
    const expected = 2000 / (sr / 2);
    const mean = centroid.values.reduce((s, v) => s + v, 0) / centroid.values.length;
    /**
     * 25% relative tolerance. Deliberately loose, because the centroid is an energy average over
     * the whole spectrum and Hann-window leakage plus the DC bin pull it below the true tone;
     * a tight bound here would be asserting a property the estimator does not have. The band
     * test above is the one that pins the frequency precisely.
     */
    expect(mean).toBeGreaterThan(expected * 0.75);
    expect(mean).toBeLessThan(expected * 1.25);
  });

  it('fires onsets on the clicks and not between them', () => {
    const sr = 8000;
    const { samples, clickTimes } = clickTrain([0.25, 0.5, 0.75], 1, sr, 0.9);
    const result = analyse({ channels: [samples], sampleRate: sr, settings: SETTINGS });
    const onset = trackOf(result.tracks, 'onset')!;
    const { hopSeconds, originSeconds } = result;
    /**
     * The time of grid sample `i` is `originSeconds + i * hopSeconds` — the window **centre**.
     * The first version of this test used `i * hopSeconds` and reported onsets 90 ms early;
     * the code was right and the arithmetic in the test was wrong. Using the documented mapping
     * is the whole point of documenting it.
     */
    const timeOf = (i: number): number => originSeconds + i * hopSeconds;

    let marked = 0;
    for (let i = 0; i < onset.values.length; i += 1) {
      if (onset.values[i]! > 0.5) {
        marked += 1;
        const t = timeOf(i);
        const nearest = Math.min(...clickTimes.map((c) => Math.abs(c - t)));
        /**
         * One hop of tolerance, plus half a window: an onset is attributed to the window that
         * contains the transient, and a click landing near a window boundary can legitimately
         * be picked up by either neighbour.
         */
        const tolerance = hopSeconds + result.windowSeconds / 2;
        expect(nearest, `onset at ${t.toFixed(3)}s is not near a click`).toBeLessThan(tolerance);
      }
    }
    // There must actually be onsets: a detector that reports nothing would pass the loop above
    // vacuously.
    expect(marked).toBeGreaterThan(0);
    expect(clickTimes.length).toBe(3);
  });

  it('timestamps a window at its centre, not its start', () => {
    /**
     * The bias this pins: a window of `fftSize` samples beginning at `offset` describes audio
     * from `offset` to `offset + fftSize`, and its value belongs to the middle of that span.
     * Labelling it by the start makes every feature lead by half a window.
     */
    const result = analyse({ channels: [silence(1, sampleRate)], sampleRate, settings: SETTINGS });
    expect(result.originSeconds).toBeCloseTo(512 / sampleRate, 9);
    expect(result.originSeconds).toBeCloseTo(result.windowSeconds / 2, 9);
  });

  it('reports the duration and hop it actually used', () => {
    const sr = 8000;
    const result = analyse({ channels: [silence(2, sr)], sampleRate: sr, settings: SETTINGS });
    expect(result.waveform.durationSeconds).toBeCloseTo(2, 3);
    expect(result.hopSeconds).toBeCloseTo(256 / sr, 9);
    expect(result.windowSeconds).toBeCloseTo(1024 / sr, 9);
    // 2s at hop 256/8000 = 62.5 samples per hop -> 63 windows (last one partial).
    expect(result.windowCount).toBe(Math.floor((sr * 2 - 1) / 256) + 1);
  });

  it('truncates rather than hanging on a long asset', () => {
    const sr = 8000;
    const result = analyse({ channels: [silence(60, sr)], sampleRate: sr, settings: SETTINGS }, { maxWindows: 100 });
    expect(result.windowCount).toBe(100);
  });
});

describe('waveform summary', () => {
  it('produces peaks per chunk without keeping every sample', () => {
    const sr = 8000;
    const summary = summariseWaveform(tone(400, 1, sr, 1), sr, 0.1);
    expect(summary.chunkCount).toBe(10);
    // A full-scale tone: every chunk has a peak near 1.
    expect(Math.min(...Array.from(summary.peaks))).toBeGreaterThan(0.9);
    // 10 floats, not 8000.
    expect(summary.peaks.length).toBe(10);
  });

  it('reports a silent chunk as silent', () => {
    const sr = 1000;
    const samples = new Float32Array(1000); // 0.5s silent
    samples.set(tone(100, 0.5, sr, 0.5), 500); // then 0.5s loud
    const summary = summariseWaveform(samples, sr, 0.25);
    expect(summary.peaks[0]).toBe(0);
    expect(summary.peaks[1]).toBe(0);
    expect(summary.peaks[2]).toBeGreaterThan(0.4);
  });
});

describe('container detection', () => {
  it('identifies a WAV written by the fixture writer', () => {
    const bytes = writeWavPcm16([tone(440, 0.1, 8000, 0.5)], 8000);
    expect(detectContainer(bytes).container).toBe('wav');
    expect(detectContainer(bytes).mimeType).toBe('audio/wav');
  });

  it('identifies formats it cannot decode, without claiming it can', () => {
    const flac = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 0]);
    const detected = detectContainer(flac);
    expect(detected.container).toBe('flac');
    // `confirmable` is about the sniff, not about decode support.
    expect(detected.confirmable).toBe(true);
  });

  it('reports an unknown file as unknown rather than guessing', () => {
    expect(detectContainer(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])).container).toBe('unknown');
  });
});

describe('WAV decoding', () => {
  const sr = 8000;

  it('round-trips a known waveform', () => {
    const original = tone(440, 0.2, sr, 0.75);
    const bytes = writeWavPcm16([original], sr);
    const format = parseWavFormat(bytes)!;
    expect(format.sampleRate).toBe(sr);
    expect(format.channels).toBe(1);
    expect(format.bitsPerSample).toBe(16);
    const decoded = decodeWavPcm16(bytes, format);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    const samples = decoded.channels[0]!;
    expect(samples.length).toBe(original.length);
    /**
     * 16-bit quantisation error is at most half a step: 1/65536 ≈ 1.5e-5. The bound is that,
     * not a hand-picked epsilon.
     */
    let worst = 0;
    for (let i = 0; i < samples.length; i += 1) {
      worst = Math.max(worst, Math.abs(samples[i]! - original[i]!));
    }
    expect(worst).toBeLessThanOrEqual(1 / 65536 + 1e-7);
  });

  it('reads stereo into two channels, not interleaved into one', () => {
    const left = tone(300, 0.1, sr, 0.5);
    const right = tone(600, 0.1, sr, 0.3);
    const bytes = writeWavPcm16([left, right], sr);
    const decoded = decodeWavPcm16(bytes, parseWavFormat(bytes)!);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.channels.length).toBe(2);
    expect(decoded.channels[0]!.length).toBe(left.length);
    // Frequencies must not have been mixed.
    expect(Math.abs(decoded.channels[0]![100]! - left[100]!)).toBeLessThan(1 / 65536 + 1e-7);
    expect(Math.abs(decoded.channels[1]![100]! - right[100]!)).toBeLessThan(1 / 65536 + 1e-7);
  });

  it('refuses a format it does not implement instead of producing noise', () => {
    const bytes = writeWavPcm16([tone(440, 0.05, sr, 0.5)], sr);
    const format = parseWavFormat(bytes)!;
    const float = { ...format, bitsPerSample: 32, formatTag: 3 };
    const decoded = decodeWavPcm16(bytes, float);
    expect(decoded.ok).toBe(false);
    if (decoded.ok) return;
    expect(decoded.reason).toMatch(/uncompressed PCM|16-bit/);
  });
});

describe('decodeAudioAsset', () => {
  const sr = 8000;

  it('decodes a WAV with no decoder port at all', async () => {
    // The property that makes this pipeline testable in Node.
    const bytes = writeWavPcm16([tone(440, 0.2, sr, 0.6)], sr);
    const outcome = await decodeAudioAsset(bytes, null, { maxSeconds: 600 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.metadata.sampleRate).toBe(sr);
    expect(outcome.metadata.channels).toBe(1);
    expect(outcome.metadata.channelLayout).toBe('mono');
    expect(outcome.metadata.codecConfirmed).toBe(true);
    expect(outcome.metadata.durationSeconds).toBeCloseTo(0.2, 3);
    expect(outcome.via).toMatch(/built-in PCM/);
  });

  it('names the reason a format is unsupported rather than failing vaguely', async () => {
    const flac = new Uint8Array(64);
    flac.set([0x66, 0x4c, 0x61, 0x43]);
    const outcome = await decodeAudioAsset(flac, null, { maxSeconds: 600 });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe('unsupported');
    expect(outcome.message).toContain('FLAC');
  });

  it('uses a supplied decoder for a format it cannot read itself', async () => {
    const flac = new Uint8Array(64);
    flac.set([0x66, 0x4c, 0x61, 0x43]);
    const port = {
      name: 'fake decoder',
      canDecode: (c: string) => c === 'flac',
      decode: async () => ({ sampleRate: 8000, channels: [tone(300, 0.1, 8000, 0.4)], durationSeconds: 0.1 }),
    };
    const outcome = await decodeAudioAsset(flac, port, { maxSeconds: 600 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.via).toBe('fake decoder');
    expect(outcome.metadata.codecConfirmed).toBe(true);
  });

  it('reports a decoder that throws, with the decoder’s own message', async () => {
    const flac = new Uint8Array(64);
    flac.set([0x66, 0x4c, 0x61, 0x43]);
    const port = {
      name: 'broken decoder',
      canDecode: () => true,
      decode: async () => {
        throw new Error('not really a FLAC');
      },
    };
    const outcome = await decodeAudioAsset(flac, port, { maxSeconds: 600 });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe('undecodable');
    expect(outcome.message).toContain('not really a FLAC');
  });

  it('refuses an asset beyond the analysis limit, and says the real duration', async () => {
    const bytes = writeWavPcm16([silence(10, sr)], sr);
    const outcome = await decodeAudioAsset(bytes, null, { maxSeconds: 5 });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe('too-long');
    expect(outcome.message).toContain('10.0s');
  });
});

describe('feature grid', () => {
  const sr = 8000;
  const fps = 30;

  const gridFor = (channels: Float32Array[], frameCount = 60, clipStartFrame = 0) =>
    buildFeatureGrid({
      assetId: 'a1',
      hash: 'h1',
      channels,
      sampleRate: sr,
      settings: SETTINGS,
      fps,
      frameCount,
      clipStartFrame,
    });

  it('gives every frame a value for every feature', () => {
    const grid = gridFor([tone(440, 2, sr, 0.8)], 60);
    expect(grid.frameCount).toBe(60);
    for (const [key, values] of grid.byFeature) {
      expect(values.length, key).toBe(60);
    }
    expect(grid.byFeature.has(featureKey('amplitude'))).toBe(true);
    expect(grid.byFeature.has(featureKey('band', 3))).toBe(true);
  });

  it('is deterministic for the same inputs', () => {
    const a = gridFor([tone(440, 2, sr, 0.8)], 60);
    const b = gridFor([tone(440, 2, sr, 0.8)], 60);
    for (const [key, values] of a.byFeature) {
      expect(Array.from(values), key).toEqual(Array.from(b.byFeature.get(key)!));
    }
  });

  it('interpolates linearly between analysis windows', () => {
    /**
     * Tested directly on `resampleTrack` so the claim is about the interpolation, not about
     * whatever a real spectrum happened to produce.
     */
    const track: FeatureTrack = {
      kind: 'amplitude',
      values: Float32Array.from([0, 1]),
      normaliser: 1,
    };
    // hop 0.1s; at fps 10 a frame is 0.1s, so frames land exactly on windows.
    const exact = resampleTrack(track, 0.1, 3, 10, 0);
    expect(Array.from(exact)).toEqual([0, 1, 1]);

    // fps 20 -> frames at 0, 0.05, 0.1 -> the middle one is a half-way blend.
    const blended = resampleTrack(track, 0.1, 3, 20, 0);
    expect(blended[0]!).toBeCloseTo(0, 6);
    expect(blended[1]!).toBeCloseTo(0.5, 6);
    expect(blended[2]!).toBeCloseTo(1, 6);
  });

  it('holds the first value before the audio and the last after it', () => {
    const track: FeatureTrack = { kind: 'amplitude', values: Float32Array.from([0.3, 0.9]), normaliser: 1 };
    // hop 1s, audio is 2 windows long (1s); frames before zero clamp to 0.3.
    const before = resampleTrack(track, 1, 3, 60, 120); // clip starts at frame 120
    expect(before[0]!).toBeCloseTo(0.3, 6); // long before the clip
    const after = resampleTrack(track, 1, 200, 60, 0); // 3.3s of frames, audio ends at 1s
    expect(after[150]!).toBeCloseTo(0.9, 6);
  });

  it('shifts the grid when the same clip is placed later, without changing its shape', () => {
    /**
     * A clip at frame 0 and the same clip at frame 30 should differ by a shift in frame space
     * and agree in audio space. This is the sample↔project-time mapping claim.
     */
    const channels = [clickTrain([0.2, 0.4], 1, sr, 0.9).samples];
    const at0 = gridFor(channels, 90, 0);
    const at30 = gridFor(channels, 90, 30);
    const a = at0.byFeature.get(featureKey('amplitude'))!;
    const b = at30.byFeature.get(featureKey('amplitude'))!;
    // Frame 10 of the unshifted grid equals frame 40 of the shifted one.
    expect(b[40]!).toBeCloseTo(a[10]!, 6);
  });

  it('clamps a lookup outside the frame range rather than returning undefined', () => {
    const grid = gridFor([tone(440, 2, sr, 0.8)], 60);
    expect(sampleGrid(grid, 'amplitude', undefined, -5)).toBe(sampleGrid(grid, 'amplitude', undefined, 0));
    expect(sampleGrid(grid, 'amplitude', undefined, 9999)).toBe(sampleGrid(grid, 'amplitude', undefined, 59));
  });

  it('returns null for a feature the analysis does not provide', () => {
    const grid = gridFor([tone(440, 2, sr, 0.8)], 60);
    expect(sampleGrid(grid, 'band', 99, 0)).toBeNull();
    expect(sampleGrid(grid, 'tempo', undefined, 0)).toBeNull();
  });
});
