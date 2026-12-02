/**
 * Audio settings, feature references and property bindings — the *document* half of Stage 9.
 *
 * ## The one rule this file exists to respect
 *
 * The brief forbids a second animated-property mechanism. So a binding does **not** carry a
 * value and does not interpolate anything: it names a feature, says how to map that feature
 * onto a number, and hands that number to the existing resolver in `@mf/anim` as if it were a
 * keyframe. Everything downstream — `resolveProperty`, the Inspector, the renderer — cannot
 * tell a binding-driven value from a keyframed one, which is the property that makes this an
 * extension of the animation system rather than a rival to it.
 *
 * ## Why bindings are separate from tracks
 *
 * They are the same *kind* of thing (a number per frame) but not the same *storage*: a track
 * stores keys the user authored, while a binding stores a rule that produces a value at every
 * frame. Storing a rule as an enormous key list would be wrong for a 10-minute track at 30 fps
 * (18 000 keys per binding), so the rule is stored and evaluated on demand. The output feeds
 * the same resolver input map that keyframes feed, and the ordering between the two is explicit
 * (`BINDING_OVER_KEYFRAME` below).
 */

/** Which channels an analysed asset may have. Recorded, never guessed. */
export type AudioChannelLayout = 'mono' | 'stereo' | 'unknown';

/**
 * A feature family the analyser can produce.
 *
 * `amplitude` and `peak` are time-domain; `rms` is an energy summary of the same window;
 * `band` and `centroid` are spectral; `onset` is a discrete event strength. Each maps to a
 * *grid* — a value per frame — except `onset`, which is also discrete in time but is sampled
 * onto the same grid so a binding can be evaluated without special cases.
 *
 * Deliberately absent: `tempo`, `beat`, `key`, `mood`. There is no beat detector in this
 * implementation, and a feature name that implies one would be a claim the code cannot support.
 */
export type AudioFeatureKind =
  | 'amplitude'
  | 'rms'
  | 'peak'
  | 'band'
  | 'centroid'
  | 'onset';

/**
 * Reference to one analysable feature.
 *
 * `band` requires `bandIndex`, and `bandIndex` is invalid on every other kind — enforced by
 * `validateAudioBinding` rather than left to convention, because a silent `bandIndex` on an
 * amplitude feature would mean two documents describing different analyses with identical
 * fields.
 */
export interface AudioFeatureRef {
  readonly audioAssetId: string;
  readonly kind: AudioFeatureKind;
  /** Band number within `bandEnergy`, 0-based. Only valid when `kind === 'band'`. */
  readonly bandIndex?: number;
  /**
   * Which grid this binding reads, when the asset is used by more than one clip.
   *
   * Two clips of one file may carry different analysis settings and therefore different
   * grids. An asset id alone cannot say which one a binding meant, so a binding created
   * while such a clip is selected records the composite key. It is optional because the
   * overwhelmingly common case — one clip per asset — needs no disambiguation, and because
   * a document written before this field existed must still load: absent means "the grid
   * for this asset, whatever its settings", which is exactly the old behaviour.
   */
  readonly analysisKey?: string;
}

/** How a feature value becomes a property value. */
export interface AudioBindingMapping {
  /**
   * Feature value that maps to `outMin`, after normalisation.
   *
   * The analyser normalises each grid to [0, 1] by its own maximum, so these are always in the
   * unit interval. Using the measured maximum rather than a fixed full-scale reference is a
   * deliberate choice: a quiet recording produces a usable grid instead of a flat near-zero
   * one, and the grid records the maximum it divided by so the choice is reportable.
   */
  readonly inMin: number;
  readonly inMax: number;
  /** Property value produced when the feature equals `inMin`. */
  readonly outMin: number;
  /** Property value produced when the feature equals `inMax`. */
  readonly outMax: number;
  /** Exponential smoothing applied across frames, `0` = none. Deterministic in frame order. */
  readonly smoothing: number;
  /** Values below this threshold map to `outMin`, so quiet passages do not jitter. */
  readonly threshold: number;
  /** Multiply after mapping, before clamping. */
  readonly gain: number;
  /** Add after gain. */
  readonly offset: number;
  /** Clamp output into this range. Always present: an unbounded opacity is a bug. */
  readonly clampMin: number;
  readonly clampMax: number;
}

/** One binding: a feature driving a property of one layer. */
export interface AudioBinding {
  readonly id: string;
  readonly layerId: string;
  /**
   * Property path in the *same* closed vocabulary the animation resolver uses —
   * `transform.opacity`, `transform.scaleX`, and the rest of `ANIMATABLE_PROPERTIES`.
   *
   * This is what makes bindings go through the canonical pipeline rather than beside it. It is
   * a plain string in the document for the same reason a track's property is: so a future
   * property needs no schema change. `@mf/anim` narrows it and reports anything it does not
   * animate.
   */
  readonly property: string;
  readonly feature: AudioFeatureRef;
  readonly mapping: AudioBindingMapping;
  readonly enabled: boolean;
  /** Human label, so a list of six bindings is readable. */
  readonly name: string;
}

/**
 * Per-asset analysis request.
 *
 * These are inputs to a pure function, stored in the document so that re-analysing later
 * reproduces the same grid. Changing any of them invalidates the cache key; that is why they
 * are here rather than baked into a build-time constant — an author who wants finer time
 * resolution can have it, and the file records that they did.
 */
export interface AudioAnalysisSettings {
  /** FFT size, power of two. Also the analysis window length in samples. */
  readonly fftSize: number;
  /** Hop between successive analysis windows, in samples. */
  readonly hopSize: number;
  /**
   * Number of bands for `bandEnergy`.
   *
   * Bands are equal-width in Hz between `bandMinHz` and `bandMaxHz`, not musical bands — a
   * critical-band or mel layout would be a perceptual claim this implementation does not make.
   */
  readonly bandCount: number;
  readonly bandMinHz: number;
  readonly bandMaxHz: number;
  /** Chunk length in seconds for the multiresolution waveform. */
  readonly waveformChunkSeconds: number;
}

export const AUDIO_LIMITS = Object.freeze({
  maxFftSize: 8192,
  minFftSize: 32,
  maxHopSize: 16384,
  maxBands: 32,
  maxBindingsPerLayer: 8,
  maxBindingsPerProject: 128,
  maxAudioSeconds: 600,
  /**
   * How much of a clip is analysed.
   *
   * Raised from 120 s to match `maxAudioSeconds`. The previous value meant a five-minute
   * track was importable and only two minutes of it produced a grid, so every binding
   * after 120 s silently held its last analysed value — the author saw a property stop
   * responding part-way through the clip with nothing to explain it. The cost of raising
   * it is bounded and paid once per analysis: windows are `hopSize` apart, so 600 s at the
   * default 256-sample hop is 103 359 windows at 44.1 kHz, against 20 672 before.
   *
   * The limit itself stays, because an unbounded analysis is an unbounded allocation; what
   * changed is that it now equals the import limit, so "importable" and "analysable" are
   * the same set and the remaining cut can only come from a longer-than-600 s clip, which
   * import already refuses.
   */
  maxAnalysisSeconds: 600,
});

export const DEFAULT_AUDIO_ANALYSIS: AudioAnalysisSettings = Object.freeze({
  fftSize: 1024,
  hopSize: 256,
  bandCount: 8,
  bandMinHz: 40,
  bandMaxHz: 16000,
  waveformChunkSeconds: 0.25,
});

/**
 * Default mapping for a new binding.
 *
 * Chosen so that the first binding an author adds does something visible: a normalised feature
 * in [0, 1] drives the property over the property's own authored range rather than into it.
 * The clamp is wide enough for opacity and scale, and a colour or rotation binding is expected
 * to be edited — which is why the panel shows every field.
 */
export const DEFAULT_BINDING_MAPPING: AudioBindingMapping = Object.freeze({
  inMin: 0,
  inMax: 1,
  outMin: 0,
  outMax: 1,
  smoothing: 0,
  threshold: 0,
  gain: 1,
  offset: 0,
  clampMin: 0,
  clampMax: 1,
});

/**
 * Resolution order once a binding exists.
 *
 * A binding is an *animated* source in the resolver's vocabulary: it participates in the
 * `animated` branch, not the `static` one. Where a keyframe track and a binding both drive the
 * same property, the **binding wins** — because a binding is a live rule over the whole
 * timeline, and a keyframe authored before it would otherwise silently mask it.
 *
 * That precedence is a decision, not an accident, and it is asserted in `audio-binding.test.ts`.
 * The alternative (keyframes win) makes a binding appear broken until the author finds and
 * deletes keys they may not remember authoring.
 */
export const BINDING_OVER_KEYFRAME = true as const;

/** Sensible target ranges per property, used to give a new binding a usable default span. */
export const PROPERTY_RANGES: Readonly<Record<string, { readonly min: number; readonly max: number }>> =
  Object.freeze({
    'transform.x': { min: -960, max: 960 },
    'transform.y': { min: -540, max: 540 },
    'transform.scaleX': { min: 0.5, max: 2 },
    'transform.scaleY': { min: 0.5, max: 2 },
    'transform.rotationDeg': { min: -180, max: 180 },
    'transform.opacity': { min: 0, max: 1 },
  });

/** A binding default whose output span suits the property it drives. */
export function defaultMappingFor(property: string): AudioBindingMapping {
  const range = PROPERTY_RANGES[property];
  const base = DEFAULT_BINDING_MAPPING;
  if (!range) return base;
  return { ...base, outMin: range.min, outMax: range.max, clampMin: range.min, clampMax: range.max };
}

/**
 * A placed audio clip (Stage 9).
 *
 * Separate from `DocumentAsset` because the same imported file can be placed several times at
 * different offsets, and each placement needs its own start frame. The asset owns the bytes and
 * the measured format; the clip owns *where* it sits on the timeline.
 */
export interface AudioClip {
  readonly id: string;
  readonly assetId: string;
  readonly name: string;
  /**
   * The composition this clip belongs to (schema v10, R7.7). `startFrame` is in that
   * composition's frames; the clip plays when that composition plays, is exported with it, and is
   * mixed into any composition that places it as a precomp, at the placement's time.
   */
  readonly compositionId: string;
  /** Frame at which the clip's first sample plays, in its composition's frames. */
  readonly startFrame: number;
  /**
   * Playback level, `0..1`.
   *
   * Stored because it is authoring data, and applied to the *analysis input* — a muted clip is
   * analysed as silence rather than analysed loud and multiplied later, so what the features say
   * and what the author hears agree.
   */
  readonly gain: number;
  readonly muted: boolean;
  /**
   * Analysis settings for this placement.
   *
   * Per clip rather than per asset: two placements of the same file may reasonably want
   * different time resolution (a drum loop at 5 ms hop, the same loop used as a bed at 20 ms).
   */
  readonly analysis: AudioAnalysisSettings;
}

/**
 * Everything audio-related at project level (Stage 9), in one optional object.
 *
 * One object rather than two optional top-level arrays, so "this project has no audio" is a
 * single absence — the same rule `assets` and `graphs` follow. A project with bindings but no
 * clips is a validation error, not a half-populated state.
 */
export interface ProjectAudio {
  readonly clips: readonly AudioClip[];
  readonly bindings: readonly AudioBinding[];
}

// ---------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------

export interface AudioIssue {
  readonly path: string;
  readonly message: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const FEATURE_KINDS: readonly AudioFeatureKind[] = ['amplitude', 'rms', 'peak', 'band', 'centroid', 'onset'];

/** The property paths a binding may drive: exactly `ANIMATABLE_PROPERTIES`. */
const BINDABLE_PROPERTIES: readonly string[] = [
  'transform.x',
  'transform.y',
  'transform.scaleX',
  'transform.scaleY',
  'transform.rotationDeg',
  'transform.opacity',
];

/**
 * Validate one mapping.
 *
 * Every field is required and finite. A missing `gain` would default to `undefined`, which
 * multiplies to `NaN`, which produces an invisible layer — so absent-is-invalid is the only
 * safe rule here.
 */
function validateMapping(raw: unknown, path: string, issues: AudioIssue[]): void {
  if (!isRecord(raw)) {
    issues.push({ path, message: 'mapping object required' });
    return;
  }
  for (const key of ['inMin', 'inMax', 'outMin', 'outMax', 'smoothing', 'threshold', 'gain', 'offset', 'clampMin', 'clampMax'] as const) {
    if (!isFiniteNumber(raw[key])) issues.push({ path: `${path}.${key}`, message: 'finite number required' });
  }
  const smoothing = raw['smoothing'];
  if (isFiniteNumber(smoothing) && (smoothing < 0 || smoothing > 1)) {
    issues.push({ path: `${path}.smoothing`, message: 'must be within 0..1' });
  }
  const clampMin = raw['clampMin'];
  const clampMax = raw['clampMax'];
  if (isFiniteNumber(clampMin) && isFiniteNumber(clampMax) && clampMin > clampMax) {
    issues.push({ path: `${path}.clampMin`, message: 'clampMin must not exceed clampMax' });
  }
}

/** Validate one feature reference, including the band index rule. */
function validateFeature(raw: unknown, path: string, assetIds: ReadonlySet<string>, issues: AudioIssue[]): void {
  if (!isRecord(raw)) {
    issues.push({ path, message: 'feature object required' });
    return;
  }
  const assetId = raw['audioAssetId'];
  if (typeof assetId !== 'string' || assetId.length === 0) {
    issues.push({ path: `${path}.audioAssetId`, message: 'required audio asset id' });
  } else if (!assetIds.has(assetId)) {
    /**
     * A binding pointing at audio that is not in the project is a dangling reference: the
     * feature can never be read, and the UI would show an active binding that does nothing.
     * Rejecting it at load is stricter than needed to *open* the file, and that is intentional —
     * silently inactive bindings are the exact failure the brief asks to avoid.
     */
    issues.push({ path: `${path}.audioAssetId`, message: `no audio asset with id “${assetId}” in this project` });
  }
  const kind = raw['kind'];
  if (typeof kind !== 'string' || !FEATURE_KINDS.includes(kind as AudioFeatureKind)) {
    issues.push({ path: `${path}.kind`, message: `must be one of ${FEATURE_KINDS.join(', ')}` });
    return;
  }
  const bandIndex = raw['bandIndex'];
  if (kind === 'band') {
    if (!isFiniteNumber(bandIndex) || !Number.isInteger(bandIndex) || bandIndex < 0) {
      issues.push({ path: `${path}.bandIndex`, message: 'band features require a non-negative integer bandIndex' });
    }
  } else if (bandIndex !== undefined) {
    issues.push({ path: `${path}.bandIndex`, message: 'bandIndex is only valid on band features' });
  }
}

/**
 * Validate the project-level audio block.
 *
 * `layerIds` and `assetIds` come from the documents being validated, so a binding that names a
 * layer or an asset that does not exist is caught here rather than producing a layer whose
 * property silently never animates.
 */
export function validateProjectAudio(
  raw: unknown,
  context: { readonly layerIds: ReadonlySet<string>; readonly assetIds: ReadonlySet<string>; readonly compositionIds?: ReadonlySet<string> },
  issues: AudioIssue[] = [],
): readonly AudioIssue[] {
  if (raw === undefined) return issues;
  if (!isRecord(raw)) {
    issues.push({ path: '$.audio', message: 'audio object required when present' });
    return issues;
  }

  const clips = raw['clips'];
  if (!Array.isArray(clips)) {
    issues.push({ path: '$.audio.clips', message: 'clips array required' });
  } else {
    const seen = new Set<string>();
    clips.forEach((clip, i) => {
      const path = `$.audio.clips[${String(i)}]`;
      if (!isRecord(clip)) {
        issues.push({ path, message: 'clip object required' });
        return;
      }
      const id = clip['id'];
      if (typeof id !== 'string' || id.length === 0) issues.push({ path: `${path}.id`, message: 'required id' });
      else if (seen.has(id)) issues.push({ path: `${path}.id`, message: `duplicate clip id “${id}”` });
      else seen.add(id);

      const assetId = clip['assetId'];
      if (typeof assetId !== 'string') issues.push({ path: `${path}.assetId`, message: 'required asset id' });
      else if (!context.assetIds.has(assetId)) {
        issues.push({ path: `${path}.assetId`, message: `no asset with id “${assetId}” in this project` });
      }
      if (context.compositionIds) {
        const compositionId = clip['compositionId'];
        if (typeof compositionId !== 'string' || compositionId.length === 0) {
          issues.push({ path: `${path}.compositionId`, message: 'required composition id (schema v10)' });
        } else if (!context.compositionIds.has(compositionId)) {
          issues.push({ path: `${path}.compositionId`, message: `no composition with id “${compositionId}” in this project` });
        }
      }
      if (!isFiniteNumber(clip['startFrame']) || (clip['startFrame'] as number) < 0) {
        issues.push({ path: `${path}.startFrame`, message: 'non-negative frame required' });
      }
      const gain = clip['gain'];
      if (!isFiniteNumber(gain) || gain < 0 || gain > 4) {
        issues.push({ path: `${path}.gain`, message: 'gain must be within 0..4' });
      }
      if (typeof clip['muted'] !== 'boolean') issues.push({ path: `${path}.muted`, message: 'boolean required' });

      const analysis = clip['analysis'];
      if (!isRecord(analysis)) {
        issues.push({ path: `${path}.analysis`, message: 'analysis settings required' });
      } else {
        const fftSize = analysis['fftSize'];
        if (!isFiniteNumber(fftSize) || (fftSize & (fftSize - 1)) !== 0 || fftSize < AUDIO_LIMITS.minFftSize || fftSize > AUDIO_LIMITS.maxFftSize) {
          issues.push({
            path: `${path}.analysis.fftSize`,
            message: `must be a power of two within ${String(AUDIO_LIMITS.minFftSize)}..${String(AUDIO_LIMITS.maxFftSize)}`,
          });
        }
        const hopSize = analysis['hopSize'];
        if (!isFiniteNumber(hopSize) || hopSize < 1 || hopSize > AUDIO_LIMITS.maxHopSize) {
          issues.push({ path: `${path}.analysis.hopSize`, message: `must be within 1..${String(AUDIO_LIMITS.maxHopSize)}` });
        }
        const bandCount = analysis['bandCount'];
        if (!isFiniteNumber(bandCount) || !Number.isInteger(bandCount) || bandCount < 1 || bandCount > AUDIO_LIMITS.maxBands) {
          issues.push({ path: `${path}.analysis.bandCount`, message: `must be within 1..${String(AUDIO_LIMITS.maxBands)}` });
        }
        const bandMin = analysis['bandMinHz'];
        const bandMax = analysis['bandMaxHz'];
        if (!isFiniteNumber(bandMin) || bandMin < 0) issues.push({ path: `${path}.analysis.bandMinHz`, message: 'non-negative number required' });
        if (!isFiniteNumber(bandMax)) issues.push({ path: `${path}.analysis.bandMaxHz`, message: 'finite number required' });
        if (isFiniteNumber(bandMin) && isFiniteNumber(bandMax) && bandMin >= bandMax) {
          issues.push({ path: `${path}.analysis.bandMinHz`, message: 'bandMinHz must be below bandMaxHz' });
        }
      }
    });
  }

  const bindings = raw['bindings'];
  if (!Array.isArray(bindings)) {
    issues.push({ path: '$.audio.bindings', message: 'bindings array required' });
    return issues;
  }
  if (bindings.length > AUDIO_LIMITS.maxBindingsPerProject) {
    issues.push({ path: '$.audio.bindings', message: `at most ${String(AUDIO_LIMITS.maxBindingsPerProject)} bindings per project` });
  }

  const seenIds = new Set<string>();
  /** One binding per (layer, property): two rules writing one property have no defined order. */
  const driven = new Set<string>();
  const perLayer = new Map<string, number>();

  bindings.forEach((binding, i) => {
    const path = `$.audio.bindings[${String(i)}]`;
    if (!isRecord(binding)) {
      issues.push({ path, message: 'binding object required' });
      return;
    }
    const id = binding['id'];
    if (typeof id !== 'string' || id.length === 0) issues.push({ path: `${path}.id`, message: 'required id' });
    else if (seenIds.has(id)) issues.push({ path: `${path}.id`, message: `duplicate binding id “${id}”` });
    else seenIds.add(id);

    const layerId = binding['layerId'];
    if (typeof layerId !== 'string' || layerId.length === 0) {
      issues.push({ path: `${path}.layerId`, message: 'required layer id' });
    } else if (!context.layerIds.has(layerId)) {
      issues.push({ path: `${path}.layerId`, message: `no layer with id “${layerId}” in this project` });
    } else {
      const count = (perLayer.get(layerId) ?? 0) + 1;
      perLayer.set(layerId, count);
      if (count > AUDIO_LIMITS.maxBindingsPerLayer) {
        issues.push({ path: `${path}.layerId`, message: `at most ${String(AUDIO_LIMITS.maxBindingsPerLayer)} bindings on one layer` });
      }
    }

    const property = binding['property'];
    if (typeof property !== 'string' || !BINDABLE_PROPERTIES.includes(property)) {
      issues.push({ path: `${path}.property`, message: `must be one of ${BINDABLE_PROPERTIES.join(', ')}` });
    } else if (typeof layerId === 'string') {
      const key = `${layerId}::${property}`;
      if (driven.has(key)) {
        issues.push({ path: `${path}.property`, message: `“${property}” on this layer is already driven by another binding` });
      }
      driven.add(key);
    }

    validateFeature(binding['feature'], `${path}.feature`, context.assetIds, issues);
    validateMapping(binding['mapping'], `${path}.mapping`, issues);
    if (typeof binding['enabled'] !== 'boolean') issues.push({ path: `${path}.enabled`, message: 'boolean required' });
    if (typeof binding['name'] !== 'string' || binding['name'].length === 0) {
      issues.push({ path: `${path}.name`, message: 'required name' });
    }
  });

  return issues;
}
