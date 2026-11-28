/**
 * Stage 9 commands: audio clips and property bindings.
 *
 * Same contract as every other command module — pure `ProjectDocument → ProjectDocument`,
 * returning the **same reference** when nothing changed, because the undo stack is built from
 * reference inequality. A command that rebuilds an equal document pushes an undo entry for an
 * edit nobody can see, and Undo then appears broken.
 *
 * ## What is deliberately not here
 *
 * Anything that needs the asset bytes. Attaching an asset id, placing a clip, editing analysis
 * settings and writing bindings are all document edits and belong here; decoding and analysing
 * are async, happen in the store, and produce the *data* these commands then record.
 */
import type {
  AudioAnalysisSettings,
  AudioBinding,
  AudioBindingMapping,
  AudioClip,
  AudioFeatureKind,
  ProjectDocument,
} from '@mf/doc';
import { AUDIO_LIMITS, DEFAULT_AUDIO_ANALYSIS, defaultMappingFor } from '@mf/doc';

/** The audio block, materialised, so every command can assume both arrays exist. */
const audioOf = (doc: ProjectDocument): { clips: readonly AudioClip[]; bindings: readonly AudioBinding[] } => ({
  clips: doc.audio?.clips ?? [],
  bindings: doc.audio?.bindings ?? [],
});

/**
 * Write an audio block back, removing the property entirely when it becomes empty.
 *
 * "No audio" has exactly one representation — absence — matching the rule `assets` and `graphs`
 * follow. Leaving `{clips: [], bindings: []}` behind would give a document two ways to say the
 * same thing, and a serialiser that has to choose between them.
 */
const withAudio = (
  doc: ProjectDocument,
  next: { clips: readonly AudioClip[]; bindings: readonly AudioBinding[] },
): ProjectDocument => {
  if (next.clips.length === 0 && next.bindings.length === 0) {
    if (doc.audio === undefined) return doc;
    const { audio: _removed, ...rest } = doc;
    return rest;
  }
  return { ...doc, audio: { clips: next.clips, bindings: next.bindings } };
};

export interface AudioCommands {
  /** Place an imported asset on the timeline as a clip. */
  readonly addAudioClip: (doc: ProjectDocument, clip: AudioClip) => ProjectDocument;
  readonly removeAudioClip: (doc: ProjectDocument, clipId: string) => ProjectDocument;
  readonly setAudioClipTiming: (
    doc: ProjectDocument,
    clipId: string,
    patch: { readonly startFrame?: number; readonly gain?: number; readonly muted?: boolean },
  ) => ProjectDocument;
  readonly setAudioClipAnalysis: (
    doc: ProjectDocument,
    clipId: string,
    settings: AudioAnalysisSettings,
  ) => ProjectDocument;
  readonly addAudioBinding: (doc: ProjectDocument, binding: AudioBinding) => ProjectDocument;
  readonly removeAudioBinding: (doc: ProjectDocument, bindingId: string) => ProjectDocument;
  readonly setAudioBinding: (
    doc: ProjectDocument,
    bindingId: string,
    patch: Partial<Omit<AudioBinding, 'id'>>,
  ) => ProjectDocument;
  readonly setAudioBindingMapping: (
    doc: ProjectDocument,
    bindingId: string,
    patch: Partial<AudioBindingMapping>,
  ) => ProjectDocument;
}

/** Clamp into `[lo, hi]`, treating a non-finite input as `lo`. */
const clamp = (value: number, lo: number, hi: number): number => {
  if (!Number.isFinite(value)) return lo;
  return Math.min(hi, Math.max(lo, value));
};

/** A clip id that is stable, readable and unique in this document. */
export function nextClipId(doc: ProjectDocument, assetId: string): string {
  const existing = new Set((doc.audio?.clips ?? []).map((c) => c.id));
  const base = `clip-${assetId.replace(/^asset-/, '')}`;
  if (!existing.has(base)) return base;
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${base}-${String(n)}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${base}-${String(Date.now())}`;
}

/** A binding id unique in this document. */
export function nextBindingId(doc: ProjectDocument): string {
  const existing = new Set((doc.audio?.bindings ?? []).map((b) => b.id));
  for (let n = 1; n < 1000; n += 1) {
    const candidate = `binding-${String(n)}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `binding-${String(Date.now())}`;
}

/** Build a binding with defaults appropriate for the property it will drive. */
export function makeBinding(options: {
  readonly id: string;
  readonly layerId: string;
  readonly property: string;
  readonly audioAssetId: string;
  readonly kind: AudioFeatureKind;
  readonly bandIndex?: number;
  /**
   * Composite grid key, recorded when the clip's analysis settings are known.
   *
   * Optional so a caller that has no clip in hand still works — the field's absence means
   * "whatever grid this asset has", which is the pre-existing behaviour.
   */
  readonly analysisKey?: string;
  readonly name: string;
}): AudioBinding {
  return {
    id: options.id,
    layerId: options.layerId,
    property: options.property,
    feature: {
      audioAssetId: options.audioAssetId,
      kind: options.kind,
      ...(options.bandIndex === undefined ? {} : { bandIndex: options.bandIndex }),
      ...(options.analysisKey === undefined ? {} : { analysisKey: options.analysisKey }),
    },
    mapping: defaultMappingFor(options.property),
    enabled: true,
    name: options.name,
  };
}

export const audioCommands: AudioCommands = {
  addAudioClip(doc, clip) {
    const { clips, bindings } = audioOf(doc);
    if (clips.some((c) => c.id === clip.id)) return doc;
    const normalised: AudioClip = {
      ...clip,
      startFrame: Math.max(0, Math.round(clip.startFrame)),
      gain: clamp(clip.gain, 0, 4),
      analysis: { ...DEFAULT_AUDIO_ANALYSIS, ...clip.analysis },
    };
    return withAudio(doc, { clips: [...clips, normalised], bindings });
  },

  removeAudioClip(doc, clipId) {
    const { clips, bindings } = audioOf(doc);
    if (!clips.some((c) => c.id === clipId)) return doc;
    const remaining = clips.filter((c) => c.id !== clipId);
    /**
     * Bindings that referenced this clip's asset are removed with it.
     *
     * Leaving them would produce a document that fails validation on the next open — a
     * binding pointing at an asset nothing references — and the failure would appear on
     * *reload*, long after the action that caused it. Removing them together keeps the document
     * valid at every step, and one undo restores both.
     */
    const assetIds = new Set(remaining.map((c) => c.assetId));
    const keptBindings = bindings.filter((b) => assetIds.has(b.feature.audioAssetId));
    return withAudio(doc, { clips: remaining, bindings: keptBindings });
  },

  setAudioClipTiming(doc, clipId, patch) {
    const { clips, bindings } = audioOf(doc);
    const clip = clips.find((c) => c.id === clipId);
    if (!clip) return doc;
    const updated: AudioClip = {
      ...clip,
      ...(patch.startFrame === undefined ? {} : { startFrame: Math.max(0, Math.round(patch.startFrame)) }),
      ...(patch.gain === undefined ? {} : { gain: clamp(patch.gain, 0, 4) }),
      ...(patch.muted === undefined ? {} : { muted: patch.muted }),
    };
    if (
      updated.startFrame === clip.startFrame &&
      updated.gain === clip.gain &&
      updated.muted === clip.muted
    ) {
      return doc;
    }
    return withAudio(doc, { clips: clips.map((c) => (c.id === clipId ? updated : c)), bindings });
  },

  setAudioClipAnalysis(doc, clipId, settings) {
    const { clips, bindings } = audioOf(doc);
    const clip = clips.find((c) => c.id === clipId);
    if (!clip) return doc;
    const current = clip.analysis;
    if (
      current.fftSize === settings.fftSize &&
      current.hopSize === settings.hopSize &&
      current.bandCount === settings.bandCount &&
      current.bandMinHz === settings.bandMinHz &&
      current.bandMaxHz === settings.bandMaxHz &&
      current.waveformChunkSeconds === settings.waveformChunkSeconds
    ) {
      return doc;
    }
    /**
     * Clamped to the same bounds validation enforces, so the panel cannot author a document
     * that fails to open. A power-of-two `fftSize` is the one rule that cannot be clamped into
     * compliance — it is rounded to the nearest power of two instead, which is what a slider
     * dragging past the requirement should do.
     */
    const pow2 = (n: number, lo: number, hi: number): number => {
      const target = clamp(Math.round(n), lo, hi);
      let best = lo;
      while (best * 2 <= target) best *= 2;
      return best;
    };
    const next: AudioAnalysisSettings = {
      fftSize: pow2(settings.fftSize, AUDIO_LIMITS.minFftSize, AUDIO_LIMITS.maxFftSize),
      hopSize: Math.round(clamp(settings.hopSize, 1, AUDIO_LIMITS.maxHopSize)),
      bandCount: Math.round(clamp(settings.bandCount, 1, AUDIO_LIMITS.maxBands)),
      bandMinHz: clamp(settings.bandMinHz, 0, 24000),
      bandMaxHz: clamp(settings.bandMaxHz, 1, 24000),
      waveformChunkSeconds: clamp(settings.waveformChunkSeconds, 0.01, 5),
    };
    // A band range whose ends crossed would fail validation; swap rather than reject, because a
    // dragged slider crossing over is a normal gesture.
    if (next.bandMinHz >= next.bandMaxHz) {
      return withAudio(doc, {
        clips: clips.map((c) =>
          c.id === clipId
            ? { ...c, analysis: { ...next, bandMinHz: next.bandMaxHz - 1, bandMaxHz: next.bandMaxHz } }
            : c,
        ),
        bindings,
      });
    }
    return withAudio(doc, { clips: clips.map((c) => (c.id === clipId ? { ...c, analysis: next } : c)), bindings });
  },

  addAudioBinding(doc, binding) {
    const { clips, bindings } = audioOf(doc);
    if (bindings.some((b) => b.id === binding.id)) return doc;
    /**
     * One binding per (layer, property). A second rule writing the same property would have no
     * defined precedence, and validation would reject the document on the next open — so the
     * command refuses rather than letting the author create a file that cannot be reopened.
     */
    if (bindings.some((b) => b.layerId === binding.layerId && b.property === binding.property)) return doc;
    if (bindings.length >= AUDIO_LIMITS.maxBindingsPerProject) return doc;
    const sameLayer = bindings.filter((b) => b.layerId === binding.layerId).length;
    if (sameLayer >= AUDIO_LIMITS.maxBindingsPerLayer) return doc;
    return withAudio(doc, { clips, bindings: [...bindings, binding] });
  },

  removeAudioBinding(doc, bindingId) {
    const { clips, bindings } = audioOf(doc);
    if (!bindings.some((b) => b.id === bindingId)) return doc;
    return withAudio(doc, { clips, bindings: bindings.filter((b) => b.id !== bindingId) });
  },

  setAudioBinding(doc, bindingId, patch) {
    const { clips, bindings } = audioOf(doc);
    const binding = bindings.find((b) => b.id === bindingId);
    if (!binding) return doc;
    const updated: AudioBinding = {
      ...binding,
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
      ...(patch.property === undefined ? {} : { property: patch.property }),
      ...(patch.feature === undefined
        ? {}
        : {
            feature: {
              audioAssetId: patch.feature.audioAssetId,
              kind: patch.feature.kind,
              // `bandIndex` is present only on band features; carrying a stale index across a
              // kind change would fail validation, and dropping it silently would lose the band
              // number when the author switches away and back.
              ...(patch.feature.kind === 'band'
                ? { bandIndex: patch.feature.bandIndex ?? binding.feature.bandIndex ?? 0 }
                : {}),
            },
          }),
    };
    if (
      updated.name === binding.name &&
      updated.enabled === binding.enabled &&
      updated.property === binding.property &&
      updated.feature.kind === binding.feature.kind &&
      updated.feature.audioAssetId === binding.feature.audioAssetId &&
      updated.feature.bandIndex === binding.feature.bandIndex
    ) {
      return doc;
    }
    return withAudio(doc, { clips, bindings: bindings.map((b) => (b.id === bindingId ? updated : b)) });
  },

  setAudioBindingMapping(doc, bindingId, patch) {
    const { clips, bindings } = audioOf(doc);
    const binding = bindings.find((b) => b.id === bindingId);
    if (!binding) return doc;

    const numeric = (value: number | undefined, fallback: number, lo: number, hi: number): number =>
      value === undefined ? fallback : clamp(value, lo, hi);

    const draft: AudioBindingMapping = {
      inMin: numeric(patch.inMin, binding.mapping.inMin, -10, 10),
      inMax: numeric(patch.inMax, binding.mapping.inMax, -10, 10),
      outMin: numeric(patch.outMin, binding.mapping.outMin, -100000, 100000),
      outMax: numeric(patch.outMax, binding.mapping.outMax, -100000, 100000),
      smoothing: numeric(patch.smoothing, binding.mapping.smoothing, 0, 1),
      threshold: numeric(patch.threshold, binding.mapping.threshold, 0, 1),
      gain: numeric(patch.gain, binding.mapping.gain, 0, 100),
      offset: numeric(patch.offset, binding.mapping.offset, -100000, 100000),
      clampMin: numeric(patch.clampMin, binding.mapping.clampMin, -100000, 100000),
      clampMax: numeric(patch.clampMax, binding.mapping.clampMax, -100000, 100000),
    };
    /**
     * A clamp whose ends crossed is swapped rather than accepted, so the document stays valid —
     * building a new value instead of assigning into `draft`, because the document's types are
     * readonly and `exactOptionalPropertyTypes` is on. (Stage 8 hit the same TS2540 here.)
     */
    const next: AudioBindingMapping =
      draft.clampMin > draft.clampMax
        ? { ...draft, clampMin: draft.clampMax, clampMax: draft.clampMin }
        : draft;
    const unchanged = (Object.keys(next) as (keyof AudioBindingMapping)[]).every((k) => next[k] === binding.mapping[k]);
    if (unchanged) return doc;
    return withAudio(doc, { clips, bindings: bindings.map((b) => (b.id === bindingId ? { ...b, mapping: next } : b)) });
  },
};
