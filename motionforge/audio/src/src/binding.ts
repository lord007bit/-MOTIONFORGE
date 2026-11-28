/**
 * Binding evaluation: feature value → property value.
 *
 * ## The rule this module is written to satisfy
 *
 * The brief says audio bindings must go through the **existing property resolver** and that
 * there must be no second animation mechanism. So this module does *not* apply anything. It
 * **produces numbers**, keyed exactly the way `@mf/anim`'s resolver keys its inputs
 * (`layerId::property`), and hands them over. The resolver then decides — through the same
 * `animated` branch a keyframe uses — what the value of the property is.
 *
 * That means:
 *
 * - Nothing here knows about rendering, layers, or the document beyond a layer id.
 * - Nothing here interpolates between keyframes; there are no keyframes here.
 * - If the resolver changes its precedence, these numbers obey it, because they arrive as one
 *   of its inputs rather than beside it.
 *
 * `bindingOverrides` below is the seam. It returns a `Map<string, number>` in precisely the
 * shape `resolveProperty` consumes for keyframed values.
 *
 * ## Smoothing, and why it is not a filter on the audio
 *
 * `smoothing` is an exponential moving average **across frames in ascending order**. That makes
 * it deterministic for a given (binding, frame count) — the frame-independent rule in the
 * determinism policy is preserved because smoothing is a function of frame index and grid, not
 * of how many times the evaluator ran. A frame *can* be evaluated out of order: the smoother is
 * replayed from frame 0 each time, which is O(n) per query and is why `session.ts` caches it.
 */
import type { AudioBinding, AudioBindingMapping, AudioFeatureKind } from '@mf/doc';
import type { FeatureGrid } from './grid.js';
import { sampleGrid } from './grid.js';

/** Where a binding's value came from, for reporting in the UI and in tests. */
export type BindingStatus =
  | { readonly ok: true; readonly raw: number; readonly mapped: number }
  | { readonly ok: false; readonly reason: 'no-grid' | 'no-feature' };

/**
 * Map one raw feature value through a binding's mapping.
 *
 * The order is fixed and documented because each step changes the meaning of the next:
 *
 * 1. **threshold** — below it, the value is pinned to `inMin`. This is hysteresis for quiet
 *    passages: a −50 dB noise floor jittering an opacity by 2% is visible and unwanted.
 * 2. **normalise** into `[inMin, inMax]` → `[0, 1]`, clamped (an out-of-range input is a
 *    clamp, not an extrapolation: extrapolating a scale binding turns a loud passage into an
 *    inverted layer).
 * 3. **map** linearly to `[outMin, outMax]`.
 * 4. **gain**, then **offset** — in that order, so gain scales the authored span and offset
 *    shifts it, which is what those words mean to an author.
 * 5. **clamp** into `[clampMin, clampMax]` — always applied, so no binding can produce a
 *    NaN, an infinity or a negative opacity.
 *
 * Every non-finite input is treated as `inMin` rather than propagated: a NaN or an infinity
 * reaching the renderer produces an invisible layer with no explanation, which is the worst
 * failure mode available. Falling to the **floor** for all of them is a single rule rather than
 * three special cases — and a non-finite feature value means the grid is broken, so the
 * conservative direction is the right one.
 */
export function mapFeatureValue(raw: number, mapping: AudioBindingMapping): number {
  const safe = Number.isFinite(raw) ? raw : mapping.inMin;
  const belowThreshold = safe < mapping.threshold;
  const base = belowThreshold ? mapping.inMin : safe;

  const inSpan = mapping.inMax - mapping.inMin;
  // A zero-length input span would divide by zero; treat it as a step at `inMin`.
  const unit = inSpan === 0 ? (base >= mapping.inMin ? 1 : 0) : (base - mapping.inMin) / inSpan;
  const clampedUnit = Math.min(1, Math.max(0, unit));

  const mapped = mapping.outMin + (mapping.outMax - mapping.outMin) * clampedUnit;
  const scaled = mapped * mapping.gain + mapping.offset;

  if (!Number.isFinite(scaled)) return mapping.clampMin;
  const lo = Math.min(mapping.clampMin, mapping.clampMax);
  const hi = Math.max(mapping.clampMin, mapping.clampMax);
  return Math.min(hi, Math.max(lo, scaled));
}

/** Read and map one binding at one frame, without smoothing. */
export function evaluateBinding(binding: AudioBinding, grid: FeatureGrid | null, frame: number): BindingStatus {
  if (!grid) return { ok: false, reason: 'no-grid' };
  const raw = sampleGrid(grid, binding.feature.kind, binding.feature.bandIndex, frame);
  if (raw === null) return { ok: false, reason: 'no-feature' };
  return { ok: true, raw, mapped: mapFeatureValue(raw, binding.mapping) };
}

/**
 * Apply exponential smoothing across frames 0..frame, in order.
 *
 * Exported separately because the "same answer regardless of evaluation order" claim is about
 * *this* function: it always replays from frame 0, so frame 90 evaluated after frame 200 gives
 * the same result as frame 90 evaluated first. The cost is O(frame); the caller caches.
 *
 * `smoothing` is clamped to `[0, 1)`. At 1 the average would never move off its initial value
 * and the binding would be silently dead, so 1 is refused rather than accepted.
 */
export function smoothedValue(
  binding: AudioBinding,
  grid: FeatureGrid | null,
  frame: number,
): BindingStatus {
  if (!grid) return { ok: false, reason: 'no-grid' };
  const raw0 = sampleGrid(grid, binding.feature.kind, binding.feature.bandIndex, 0);
  if (raw0 === null) return { ok: false, reason: 'no-feature' };

  /**
   * `smoothing` reads as "how much smoothing", so higher means **slower**. The moving average's
   * coefficient is therefore `1 - smoothing`.
   *
   * This was inverted in the first version — the coefficient *was* `smoothing`, so raising the
   * value made the binding respond faster. The name and the behaviour disagreed, which a test
   * caught by asserting that a high smoothing value lags a low one, and finding them identical.
   *
   * Upper bound 0.99, not 1: at exactly 1 the coefficient is 0 and the value never moves off its
   * initial sample. A binding that looks connected but is permanently stuck is worse than one
   * that refuses the input, so 1 is clamped to something that converges.
   */
  const alpha = 1 - Math.min(0.99, Math.max(0, binding.mapping.smoothing));
  if (alpha >= 1) {
    const raw = sampleGrid(grid, binding.feature.kind, binding.feature.bandIndex, frame);
    if (raw === null) return { ok: false, reason: 'no-feature' };
    return { ok: true, raw, mapped: mapFeatureValue(raw, binding.mapping) };
  }

  let smoothed = raw0;
  const last = Math.max(0, Math.min(frame, grid.frameCount - 1));
  for (let f = 1; f <= last; f += 1) {
    const raw = sampleGrid(grid, binding.feature.kind, binding.feature.bandIndex, f);
    if (raw === null) continue;
    smoothed = smoothed + alpha * (raw - smoothed);
  }
  const rawNow = sampleGrid(grid, binding.feature.kind, binding.feature.bandIndex, frame) ?? smoothed;
  return { ok: true, raw: rawNow, mapped: mapFeatureValue(smoothed, binding.mapping) };
}

/**
 * The seam into the canonical resolver.
 *
 * Returns a map keyed `layerId::property` — **the same key `indexTracks` uses** — so a caller
 * merges these into the resolver's input rather than reimplementing resolution. Values are in
 * the *property's* units (opacity 0..1, x in pixels), exactly as a keyframe's value would be.
 *
 * Bindings whose feature is missing from the grid are omitted rather than defaulted, so the
 * property falls through to its keyframe or static value. That is the "missing-feature
 * behaviour" the brief asks for: a deleted asset must not freeze a layer at some arbitrary
 * number.
 */
export function bindingOverrides(
  bindings: readonly AudioBinding[],
  grids: ReadonlyMap<string, FeatureGrid>,
  frame: number,
  options: { readonly layerFilter?: (layerId: string) => boolean } = {},
): { readonly values: ReadonlyMap<string, number>; readonly problems: readonly string[] } {
  const values = new Map<string, number>();
  const problems: string[] = [];
  /**
   * Which grid a binding reads.
   *
   * The grid map is keyed by `(assetId, analysis settings)` — one entry per *clip*, because
   * two clips of one file can legitimately carry different settings and therefore different
   * grids. A bare asset id is not among the keys, so looking up `audioAssetId` here matched
   * nothing and every binding reported `no-grid` and was skipped.
   *
   * That failure mode is the worst kind: the binding stayed in the document, the panel showed
   * a grid and the analysis controls kept working, and only the picture was unresponsive —
   * a control that looks functional while doing nothing. The panel had already solved this
   * question (`bindingGridKey`); this is the same rule, applied where the renderer can see it:
   *
   *   1. a binding that recorded `analysisKey` uses exactly that grid;
   *   2. otherwise any grid for the asset will do, preferring the bare asset id so a caller
   *      that still keys by asset (the older shape of this map) keeps working.
   */
  const gridFor = (feature: AudioBinding['feature']): FeatureGrid | null => {
    if (feature.analysisKey !== undefined) {
      const exact = grids.get(feature.analysisKey);
      if (exact) return exact;
    }
    const direct = grids.get(feature.audioAssetId);
    if (direct) return direct;
    for (const [key, candidate] of grids) {
      if (key === feature.audioAssetId || key.startsWith(`${feature.audioAssetId}#`)) return candidate;
    }
    return null;
  };
  for (const binding of bindings) {
    if (!binding.enabled) continue;
    if (options.layerFilter && !options.layerFilter(binding.layerId)) continue;
    const grid = gridFor(binding.feature);
    const status = smoothedValue(binding, grid, frame);
    if (!status.ok) {
      problems.push(
        status.reason === 'no-grid'
          ? `Binding “${binding.name}” refers to audio that is not loaded, so it is inactive.`
          : `Binding “${binding.name}” asks for a feature this audio does not provide, so it is inactive.`,
      );
      continue;
    }
    // Later bindings on the same property win, which matches "the one you added last is the one
    // you are looking at". Duplicates are rejected by validation, so this only matters for a
    // hand-edited file.
    values.set(`${binding.layerId}::${binding.property}`, status.mapped);
  }
  return { values, problems };
}

/** Feature kinds exposed to the UI, with labels that do not overclaim. */
export const FEATURE_LABELS: Readonly<Record<AudioFeatureKind, string>> = Object.freeze({
  amplitude: 'Amplitude',
  rms: 'RMS energy',
  peak: 'Peak',
  band: 'Band energy',
  centroid: 'Spectral centroid',
  onset: 'Onsets (flux)',
});

/** One-line description of each feature, shown next to the selector so the words are not guesses. */
export const FEATURE_DESCRIPTIONS: Readonly<Record<AudioFeatureKind, string>> = Object.freeze({
  amplitude: 'Mean absolute sample value per analysis window. Follows the overall level.',
  rms: 'Root mean square per window. Closer to perceived loudness than peak.',
  peak: 'Largest absolute sample per window. Reacts to transients, ignores sustain.',
  band: 'Average spectral magnitude between two frequencies. Pick the band below.',
  centroid: 'Magnitude-weighted mean frequency. Brightness, not loudness.',
  onset: 'Positive spectral flux between windows. Marks energy increases, not musical beats.',
});
