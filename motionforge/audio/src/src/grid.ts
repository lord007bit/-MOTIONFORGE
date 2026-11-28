/**
 * The feature grid: the only thing the evaluator is allowed to see.
 *
 * ## Why a grid and not an `AnalysisResult`
 *
 * `AnalysisResult` holds raw samples-derived tracks at the analysis hop rate. The evaluator
 * needs something different: a value **per project frame**, at a project frame rate, with
 * defined behaviour before the audio starts, after it ends, and between analysis windows. Making
 * that a separate object means the evaluator's dependency on audio is exactly "given frame *f*,
 * give me a number in [0,1]" — no sample rate, no FFT size, no decoder.
 *
 * ## Time ↔ frame mapping, defined once
 *
 * Project frame *f* is at `f / fps` seconds. A composition that starts its audio at frame 40
 * offsets the *clip*, not the grid: `clipStartFrame` is subtracted before converting to
 * seconds, so the same clip placed at two positions produces two grids that differ by a shift
 * in frame space and agree in audio space.
 *
 * ## Interpolation and boundaries, chosen explicitly
 *
 * - **Between windows: linear.** A feature is defined at window centres; a frame between two
 *   centres gets a linear blend. Nearest-neighbour would make a slowly rising amplitude look
 *   like a staircase, which is visible on a scale binding.
 * - **Before the audio: the first value.** For `amplitude`/`rms`/`band` the first window's
 *   value is the honest "no audio yet" answer, which is near zero for a fade-in and near the
 *   clip's level for a clip that starts mid-sound. Zero would be *wrong* for the second case:
 *   it would make a layer pop when the clip begins even though the audio was already loud.
 * - **After the audio: the last value.** Symmetric reasoning; a clip that ends loud should not
 *   snap to zero unless the audio itself did.
 * - **Frame before the clip starts: the first value**, per the rule above — a layer bound to a
 *   clip should hold its start value until the clip begins rather than jumping from an
 *   unrelated one.
 *
 * Those four rules are the whole boundary contract, and each has a test.
 */
import type { AudioAnalysisSettings } from '@mf/doc';
import { analyse, type AnalysisResult, type FeatureTrack, type WaveformSummary } from './analysis.js';

/** Cache identity for one analysed asset under one set of settings. */
export interface GridKey {
  readonly assetId: string;
  readonly hash: string;
  readonly settings: AudioAnalysisSettings;
}

/**
 * A grid materialised at one project frame rate.
 *
 * Immutable once built. `samples[kind][bandIndex ?? '']` is a `Float32Array` indexed by frame.
 */
export interface FeatureGrid {
  readonly assetId: string;
  readonly fps: number;
  readonly durationSeconds: number;
  readonly frameCount: number;
  readonly clipStartFrame: number;
  /** Cache key, so a stale grid is detectable rather than silently reused. */
  readonly key: GridKey;
  /** Raw analysis, kept for the waveform view and for reporting settings back to the UI. */
  readonly analysis: AnalysisResult;
  /** `kind` or `kind:bandIndex` → one value per frame, already interpolated. */
  readonly byFeature: ReadonlyMap<string, Float32Array>;
}

/** Stable lookup key for a feature, including its band. */
export function featureKey(kind: string, bandIndex?: number): string {
  return bandIndex === undefined ? kind : `${kind}:${String(bandIndex)}`;
}

/**
 * Resample one analysis track onto the frame grid.
 *
 * Exported because it is the exact function the boundary and interpolation claims are about,
 * and testing it directly is clearer than inferring it from a grid.
 */
export function resampleTrack(
  track: FeatureTrack,
  hopSeconds: number,
  frameCount: number,
  fps: number,
  clipStartFrame: number,
  originSeconds = 0,
): Float32Array {
  const out = new Float32Array(frameCount);
  const count = track.values.length;
  if (count === 0) return out;

  for (let frame = 0; frame < frameCount; frame += 1) {
    const clipFrame = frame - clipStartFrame;
    // Frame → seconds within the clip. Negative frames (before the clip) clamp to the start.
    const seconds = clipFrame / fps;
    /**
     * `originSeconds` shifts the mapping so a grid sample corresponds to the **centre** of the
     * analysis window it came from, not its start. Frame `f` at `f / fps` seconds asks "which
     * window best describes this instant", and that is the window whose centre is nearest.
     */
    const position = (seconds - originSeconds) / hopSeconds;

    if (position <= 0) {
      out[frame] = track.values[0]!;
      continue;
    }
    if (position >= count - 1) {
      out[frame] = track.values[count - 1]!;
      continue;
    }
    const low = Math.floor(position);
    const frac = position - low;
    const a = track.values[low]!;
    const b = track.values[low + 1]!;
    out[frame] = a + (b - a) * frac;
  }
  return out;
}

export interface BuildGridOptions {
  readonly assetId: string;
  readonly hash: string;
  readonly channels: readonly Float32Array[];
  readonly sampleRate: number;
  readonly settings: AudioAnalysisSettings;
  readonly fps: number;
  readonly frameCount: number;
  readonly clipStartFrame?: number;
  readonly maxWindows?: number;
}

/**
 * Analyse and resample in one step.
 *
 * The analysis is *not* cached here — `session.ts` owns the cache, keyed by `GridKey`. Keeping
 * construction pure means a test can build a grid without touching a cache, and means the cache
 * cannot accidentally serve a grid whose settings differ from the request.
 */
export function buildFeatureGrid(options: BuildGridOptions): FeatureGrid {
  const analysis = analyse(
    { channels: options.channels, sampleRate: options.sampleRate, settings: options.settings },
    options.maxWindows === undefined ? {} : { maxWindows: options.maxWindows },
  );
  const clipStartFrame = options.clipStartFrame ?? 0;
  const byFeature = new Map<string, Float32Array>();
  for (const track of analysis.tracks) {
    byFeature.set(
      featureKey(track.kind, track.bandIndex),
      resampleTrack(track, analysis.hopSeconds, options.frameCount, options.fps, clipStartFrame, analysis.originSeconds),
    );
  }
  return {
    assetId: options.assetId,
    fps: options.fps,
    durationSeconds: analysis.waveform.durationSeconds,
    frameCount: options.frameCount,
    clipStartFrame,
    key: {
      assetId: options.assetId,
      hash: options.hash,
      settings: options.settings,
    },
    analysis,
    byFeature,
  };
}

/** Read one feature at one frame. Out-of-range frames clamp; a missing feature returns `null`. */
export function sampleGrid(grid: FeatureGrid, kind: string, bandIndex: number | undefined, frame: number): number | null {
  const values = grid.byFeature.get(featureKey(kind, bandIndex));
  if (!values) return null;
  const index = Math.max(0, Math.min(values.length - 1, Math.round(frame)));
  return values[index] ?? null;
}

/** The waveform for display: precomputed chunks, never raw samples. */
export function waveformOf(grid: FeatureGrid): WaveformSummary {
  return grid.analysis.waveform;
}

/**
 * Are two grid keys the same analysis?
 *
 * Compared field by field rather than by stringifying, because key order in an object literal
 * is not part of its meaning and a `JSON.stringify` comparison would report a spurious
 * invalidation whenever someone reordered the settings object.
 */
export function sameGridKey(a: GridKey, b: GridKey): boolean {
  return (
    a.assetId === b.assetId &&
    a.hash === b.hash &&
    a.settings.fftSize === b.settings.fftSize &&
    a.settings.hopSize === b.settings.hopSize &&
    a.settings.bandCount === b.settings.bandCount &&
    a.settings.bandMinHz === b.settings.bandMinHz &&
    a.settings.bandMaxHz === b.settings.bandMaxHz &&
    a.settings.waveformChunkSeconds === b.settings.waveformChunkSeconds
  );
}
