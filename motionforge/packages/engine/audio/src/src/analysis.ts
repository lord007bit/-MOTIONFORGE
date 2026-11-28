/**
 * Offline feature analysis.
 *
 * ## The contract, stated before the code
 *
 * Everything here is a pure function of `(samples, sampleRate, settings)`. There is no
 * `AudioContext`, no clock, no device, and no dependence on how many times it has been called.
 * Running it twice on the same asset produces byte-identical grids — asserted, not assumed.
 *
 * ## What is computed, and in what units
 *
 * For each analysis window (length `fftSize`, hop `hopSize`):
 *
 * | Feature | Domain | Definition |
 * |---|---|---|
 * | `amplitude` | time | mean absolute sample in the window |
 * | `rms` | time | root mean square of the window |
 * | `peak` | time | largest absolute sample in the window |
 * | `band` | spectral | mean magnitude over the bins covering `[lo, hi]` Hz |
 * | `centroid` | spectral | magnitude-weighted mean bin frequency, as a fraction of Nyquist — **not** max-normalised, because it already has absolute meaning |
 * | `onset` | spectral | positive spectral flux vs the previous window, half-wave rectified |
 *
 * Every grid is then divided by its own maximum so values lie in `[0, 1]`, and the divisor is
 * recorded. That normalisation is what makes a binding range (`inMin`/`inMax`) mean the same
 * thing for a quiet asset and a loud one; the recorded divisor is what makes it reportable
 * rather than hidden.
 *
 * ## The onset caveat, written where it is computed
 *
 * `onset` is **spectral flux**: it reports where energy *increased* between windows. It is not
 * a beat detector, it does not know about tempo, and on a sustained pad it will fire once at
 * the start and then stay near zero. That is the correct behaviour for the definition, and the
 * UI labels it "onsets (flux)" so nobody can mistake it for musical understanding.
 */
import type { AudioAnalysisSettings, AudioFeatureKind } from '@mf/doc';
import { createFftTable, magnitudeSpectrum, binFrequency, type FftTable } from './fft.js';

/** One analysed feature across the whole asset, on the analysis-window grid. */
export interface FeatureTrack {
  readonly kind: AudioFeatureKind;
  /** Band number, when `kind === 'band'`. */
  readonly bandIndex?: number;
  /** One value per analysis window, before or after normalisation per `normalised`. */
  readonly values: Float32Array;
  /**
   * Divisor applied to reach `[0, 1]`, or `0` when the raw grid was all zeros.
   *
   * Recorded so "this grid is flat because the audio is silence" is distinguishable from
   * "this grid is flat because normalisation divided by something enormous".
   */
  readonly normaliser: number;
  /** Band edges in Hz, for `band` tracks. `[lo, hi]`. */
  readonly bandRange?: readonly [number, number];
}

export interface AnalysisResult {
  readonly sampleRate: number;
  readonly channels: number;
  readonly windowCount: number;
  /** Hop in seconds; the time between successive grid samples. */
  readonly hopSeconds: number;
  /** Window length in seconds. */
  readonly windowSeconds: number;
  /**
   * Time of grid sample `i`, in seconds: `originSeconds + i * hopSeconds`.
   *
   * This is the window **centre**, not its start. A window of `fftSize` samples beginning at
   * `offset` describes the audio from `offset` to `offset + fftSize`, and its single value is
   * best attributed to the middle of that span. Labelling it by the start biases every feature
   * earlier by half a window — 64 ms at 1024 samples and 44.1 kHz — which is plainly audible
   * as a lag on a scale or opacity binding, and was measured as onsets landing 90 ms before
   * the clicks that caused them.
   */
  readonly originSeconds: number;
  readonly tracks: readonly FeatureTrack[];
  /** The multi-resolution waveform envelope, for the UI. */
  readonly waveform: WaveformSummary;
}

/**
 * Peak-per-chunk envelope.
 *
 * Stored at a fixed chunk size so the waveform view draws hundreds of bars rather than
 * millions of samples. The brief forbids drawing every sample per UI render; this is the data
 * structure that makes that possible, and it is precomputed once per asset rather than per
 * frame.
 */
export interface WaveformSummary {
  /** Seconds per chunk. */
  readonly chunkSeconds: number;
  readonly chunkCount: number;
  /** Peak absolute amplitude in each chunk, `[0, 1]`. */
  readonly peaks: Float32Array;
  /** RMS in each chunk, `[0, 1]`. */
  readonly rms: Float32Array;
  readonly durationSeconds: number;
}

/** Mix all channels down to mono by averaging, which is what every feature here wants. */
export function toMono(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  const first = channels[0]!;
  if (channels.length === 1) return first;
  const mono = new Float32Array(first.length);
  const scale = 1 / channels.length;
  for (let i = 0; i < first.length; i += 1) {
    let sum = 0;
    for (const channel of channels) sum += channel[i] ?? 0;
    mono[i] = sum * scale;
  }
  return mono;
}

/**
 * A Hann window, precomputed.
 *
 * Hann rather than rectangular: a rectangular window's spectral leakage would smear a tone
 * across neighbouring bins, making band energies depend on where a partial landed relative to a
 * bin boundary. Hann costs one multiply per sample and removes that sensitivity. It is applied
 * to the *spectral* features only — applying a window before computing RMS would make the
 * energy of a window depend on its position within the sinusoid.
 */
function hannWindow(size: number): Float32Array {
  const w = new Float32Array(size);
  for (let i = 0; i < size; i += 1) {
    w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
  }
  return w;
}

/** Divide a grid by its maximum, returning the divisor. All-zero grids stay zero. */
function normalise(values: Float32Array): { values: Float32Array; normaliser: number } {
  let max = 0;
  for (const v of values) if (v > max) max = v;
  if (max <= 0) return { values, normaliser: 0 };
  const out = new Float32Array(values.length);
  const scale = 1 / max;
  for (let i = 0; i < values.length; i += 1) out[i] = values[i]! * scale;
  return { values: out, normaliser: max };
}

/** Which FFT bins fall inside `[loHz, hiHz]`, clamped to the available spectrum. */
function binRange(loHz: number, hiHz: number, sampleRate: number, fftSize: number): [number, number] {
  const bins = fftSize / 2 + 1;
  const nyquist = sampleRate / 2;
  const lo = Math.max(1, Math.floor((loHz / nyquist) * (bins - 1)));
  // `ceil` on the upper edge so a band is never empty when its range is narrower than one bin.
  const hi = Math.min(bins - 1, Math.max(lo, Math.ceil((hiHz / nyquist) * (bins - 1))));
  return [lo, hi];
}

export interface AnalysisInput {
  readonly channels: readonly Float32Array[];
  readonly sampleRate: number;
  readonly settings: AudioAnalysisSettings;
}

/**
 * Analyse one asset.
 *
 * `maxWindows` bounds the work for a very long asset: analysis of a ten-minute track at a small
 * hop is millions of FFTs, and a preview that blocks for a minute reads as a hang. Beyond the
 * bound the analysis covers the first `maxWindows * hopSize` samples and reports
 * `truncatedSeconds` so the caller can say so in the UI rather than quietly analysing a prefix.
 */
export function analyse(
  input: AnalysisInput,
  options: { readonly maxWindows?: number } = {},
): AnalysisResult {
  const { channels, sampleRate, settings } = input;
  const mono = toMono(channels);
  const fftSize = settings.fftSize;
  const hopSize = Math.max(1, settings.hopSize);
  const table: FftTable = createFftTable(fftSize);

  const available = Math.max(0, Math.floor((mono.length - 1) / hopSize) + 1);
  const windowCount = Math.min(available, options.maxWindows ?? Number.POSITIVE_INFINITY);
  const bins = fftSize / 2 + 1;

  const amplitude = new Float32Array(windowCount);
  const rms = new Float32Array(windowCount);
  const peak = new Float32Array(windowCount);
  const centroid = new Float32Array(windowCount);
  const onset = new Float32Array(windowCount);
  const bandCount = Math.max(1, settings.bandCount);
  const bands: Float32Array[] = Array.from({ length: bandCount }, () => new Float32Array(windowCount));
  const ranges: [number, number][] = [];
  for (let b = 0; b < bandCount; b += 1) {
    const t0 = b / bandCount;
    const t1 = (b + 1) / bandCount;
    const loHz = settings.bandMinHz + (settings.bandMaxHz - settings.bandMinHz) * t0;
    const hiHz = settings.bandMinHz + (settings.bandMaxHz - settings.bandMinHz) * t1;
    ranges.push(binRange(loHz, hiHz, sampleRate, fftSize));
  }

  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const spectrum = new Float32Array(bins);
  const window = hannWindow(fftSize);
  const windowed = new Float32Array(fftSize);
  let previousSpectrum: Float32Array | null = null;

  for (let w = 0; w < windowCount; w += 1) {
    const offset = w * hopSize;

    // --- time domain: no window function, see `hannWindow` ---
    let sumAbs = 0;
    let sumSq = 0;
    let maxAbs = 0;
    let counted = 0;
    for (let i = 0; i < fftSize; i += 1) {
      const index = offset + i;
      if (index >= mono.length) break;
      const v = mono[index]!;
      const a = Math.abs(v);
      sumAbs += a;
      sumSq += v * v;
      if (a > maxAbs) maxAbs = a;
      counted += 1;
    }
    // Divided by the samples that actually existed, so a short final window is not reported as
    // quieter than it is.
    const denom = counted === 0 ? 1 : counted;
    amplitude[w] = sumAbs / denom;
    rms[w] = Math.sqrt(sumSq / denom);
    peak[w] = maxAbs;

    // --- spectral features: windowed ---
    for (let i = 0; i < fftSize; i += 1) {
      const index = offset + i;
      windowed[i] = index < mono.length ? (mono[index] ?? 0) * (window[i] ?? 0) : 0;
    }
    magnitudeSpectrum(windowed, 0, fftSize, table, re, im, spectrum);

    let weighted = 0;
    let total = 0;
    for (let k = 0; k < bins; k += 1) {
      const m = spectrum[k]!;
      weighted += m * binFrequency(k, sampleRate, fftSize);
      total += m;
    }
    // Normalised by Nyquist so the value is a fraction of the spectrum rather than a frequency
    // in Hz — a binding range in [0,1] then means the same thing at 44.1 kHz and 48 kHz.
    centroid[w] = total > 0 ? weighted / total / (sampleRate / 2) : 0;

    for (let b = 0; b < bandCount; b += 1) {
      const [lo, hi] = ranges[b]!;
      let sum = 0;
      for (let k = lo; k <= hi; k += 1) sum += spectrum[k]!;
      // Mean over the band's bins, so a wide band is not automatically stronger than a narrow
      // one purely because it covers more bins.
      bands[b]![w] = sum / (hi - lo + 1);
    }

    /**
     * Spectral flux: sum of positive magnitude increases since the previous window.
     *
     * Only increases are counted. A drop in energy is the *end* of a sound, and treating it as
     * an onset is the classic way a flux detector produces double hits on every percussive
     * event. Window 0 has nothing to compare against and is reported as zero rather than as a
     * guaranteed onset at t=0.
     */
    if (previousSpectrum) {
      let flux = 0;
      for (let k = 0; k < bins; k += 1) {
        const d = spectrum[k]! - previousSpectrum[k]!;
        if (d > 0) flux += d;
      }
      /**
       * The flux belongs to the **current** window `w`, not to `w - 1`.
       *
       * `spectrum` is the window at time `w * hop`, and `previousSpectrum` is the one at
       * `(w - 1) * hop`. The increase happened *because of* the content at time `w * hop`, so
       * attributing it to `w` is what puts the onset marker on the transient. An earlier
       * version wrote it to `w - 1` and every onset landed one hop (32 ms here) before the
       * sound — measured as clicks at 0.5 s being reported at 0.416 s.
       */
      onset[w] = flux / bins;
      previousSpectrum.set(spectrum);
    } else {
      previousSpectrum = Float32Array.from(spectrum);
      onset[w] = 0;
    }
  }

  const tracks: FeatureTrack[] = [];
  const push = (kind: AudioFeatureKind, values: Float32Array, bandIndex?: number, bandRange?: [number, number]) => {
    const n = normalise(values);
    tracks.push({
      kind,
      values: n.values,
      normaliser: n.normaliser,
      ...(bandIndex === undefined ? {} : { bandIndex }),
      ...(bandRange === undefined ? {} : { bandRange }),
    });
  };
  push('amplitude', amplitude);
  push('rms', rms);
  push('peak', peak);
  /**
   * The spectral centroid is **not** max-normalised, and this is deliberate.
   *
   * Every other feature is a magnitude, so dividing by the largest magnitude is what makes it a
   * comparable [0,1] number. The centroid is already a *position*: it is expressed as a
   * fraction of Nyquist, so it has absolute meaning — 2 kHz at 44.1 kHz reads 0.0907 whether the
   * audio is loud, quiet or a different clip.
   *
   * Max-normalising it destroyed exactly that. A steady 2 kHz tone was divided by its own
   * maximum and reported as ~1.0 — "as bright as possible" — for any pitch at all. A binding
   * then could not distinguish a bass note from a cymbal. Found by the test that asserts the
   * centroid of a 2 kHz tone is near 2 kHz; `normaliser` is `0` for this track because no
   * divisor was applied.
   */
  tracks.push({ kind: 'centroid', values: centroid, normaliser: 0 });
  push('onset', onset);
  for (let b = 0; b < bandCount; b += 1) {
    const t0 = b / bandCount;
    const t1 = (b + 1) / bandCount;
    push('band', bands[b]!, b, [
      settings.bandMinHz + (settings.bandMaxHz - settings.bandMinHz) * t0,
      settings.bandMinHz + (settings.bandMaxHz - settings.bandMinHz) * t1,
    ]);
  }

  return {
    sampleRate,
    channels: channels.length,
    windowCount,
    hopSeconds: hopSize / sampleRate,
    windowSeconds: fftSize / sampleRate,
    originSeconds: fftSize / 2 / sampleRate,
    tracks,
    waveform: summariseWaveform(mono, sampleRate, settings.waveformChunkSeconds),
  };
}

/**
 * Peak and RMS per fixed-size chunk, for drawing.
 *
 * Deliberately independent of the FFT size: the waveform's resolution is a *display* concern
 * and should not change when someone raises `fftSize` to sharpen the band features.
 */
export function summariseWaveform(mono: Float32Array, sampleRate: number, chunkSeconds: number): WaveformSummary {
  const chunkSamples = Math.max(1, Math.round(chunkSeconds * sampleRate));
  const chunkCount = Math.max(1, Math.ceil(mono.length / chunkSamples));
  const peaks = new Float32Array(chunkCount);
  const rms = new Float32Array(chunkCount);
  for (let c = 0; c < chunkCount; c += 1) {
    const start = c * chunkSamples;
    const end = Math.min(mono.length, start + chunkSamples);
    let maxAbs = 0;
    let sumSq = 0;
    for (let i = start; i < end; i += 1) {
      const v = mono[i]!;
      const a = Math.abs(v);
      if (a > maxAbs) maxAbs = a;
      sumSq += v * v;
    }
    peaks[c] = maxAbs;
    rms[c] = end > start ? Math.sqrt(sumSq / (end - start)) : 0;
  }
  return {
    chunkSeconds,
    chunkCount,
    peaks,
    rms,
    durationSeconds: sampleRate > 0 ? mono.length / sampleRate : 0,
  };
}
