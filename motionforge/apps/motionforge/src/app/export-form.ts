/**
 * The export dialog's decisions, without React (R7 UX track, R7.1, R7.5).
 *
 * Every choice the dialog offers is derived here from the measured capability matrix, so the
 * panel cannot offer a combination the browser refused: an option is either available or carries
 * the sentence that says why not. Ranges, sizes and presets resolve to exact frames and a scale
 * here too, so "work area" or "1080p" means the same number of frames and pixels wherever it is
 * asked.
 */
import {
  CONTAINER_CODECS,
  codecLabel,
  preferredCombination,
  type EncodingCapabilities,
  type ExportAudioCodec,
  type ExportContainer,
  type ExportVideoCodec,
} from '@mf/export';
import type { ExportPreset } from '@mf/doc';

export type FormKind = 'still' | 'sequence' | 'video';
export type RangeChoice = 'composition' | 'workArea' | 'custom';
export type AudioChoice = 'none' | ExportAudioCodec;
export type SizeChoice = { readonly scale: number } | { readonly height: number };

export interface ExportFormState {
  readonly kind: FormKind;
  readonly container: ExportContainer;
  readonly videoCodec: ExportVideoCodec;
  readonly audio: AudioChoice;
  readonly packaging: 'files' | 'zip';
  /** ZIP only: write the archive to a file the user picks, as it is produced (R7.4/R7.6). */
  readonly toDisk: boolean;
  readonly range: RangeChoice;
  /** Custom range, inclusive, in composition frames. */
  readonly customFrom: number;
  readonly customTo: number;
  /** Still only: the frame to export. `null` = the playhead. */
  readonly stillFrame: number | null;
  readonly size: SizeChoice;
}

export interface FormComposition {
  readonly id: string;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly frames: number;
  readonly fpsNumerator: number;
  readonly fpsDenominator: number;
  readonly workArea?: { readonly start: number; readonly end: number };
  /** Whether the composition (or a precomp it places) has audio clips (R7.7). */
  readonly hasAudio?: boolean;
}

export interface Choice<T> {
  readonly value: T;
  readonly label: string;
  readonly available: boolean;
  /** Why not, when unavailable. */
  readonly reason: string | null;
}

export const CONTAINER_LABEL: Readonly<Record<ExportContainer, string>> = Object.freeze({ webm: 'WebM', mp4: 'MP4' });

/** WebM stays the default (R7 risk: codec availability differs by build). */
export function initialFormState(capabilities: EncodingCapabilities | null): ExportFormState {
  const container: ExportContainer = capabilities && !capabilities.containers.includes('webm') && capabilities.containers.includes('mp4') ? 'mp4' : 'webm';
  const best = capabilities ? preferredCombination(capabilities, container, false) : null;
  return {
    // Video when anything encodes; otherwise a still, which needs no encoder.
    kind: best ? 'video' : 'still',
    container,
    videoCodec: best?.videoCodec ?? CONTAINER_CODECS[container].video[0]!,
    audio: 'none',
    packaging: 'files',
    toDisk: false,
    range: 'workArea',
    customFrom: 0,
    customTo: 0,
    stillFrame: null,
    size: { scale: 1 },
  };
}

export function containerChoices(capabilities: EncodingCapabilities): readonly Choice<ExportContainer>[] {
  return (Object.keys(CONTAINER_CODECS) as ExportContainer[]).map((container) => {
    const available = capabilities.combinations.some((c) => c.container === container);
    return {
      value: container,
      label: CONTAINER_LABEL[container],
      available,
      reason: available
        ? null
        : `None of the codecs this exporter writes to ${CONTAINER_LABEL[container]} (${CONTAINER_CODECS[container].video.map(codecLabel).join(', ')}) encodes in this browser.`,
    };
  });
}

function cell(capabilities: EncodingCapabilities, container: ExportContainer, videoCodec: ExportVideoCodec, audio: AudioChoice) {
  const audioCodec = audio === 'none' ? null : audio;
  return capabilities.matrix.find((c) => c.container === container && c.videoCodec === videoCodec && c.audioCodec === audioCodec) ?? null;
}

/** The video codecs the container carries, each available or with the browser's reason. */
export function videoCodecChoices(capabilities: EncodingCapabilities, container: ExportContainer): readonly Choice<ExportVideoCodec>[] {
  return CONTAINER_CODECS[container].video.map((codec) => {
    const c = cell(capabilities, container, codec, 'none');
    return { value: codec, label: codecLabel(codec), available: c?.available ?? false, reason: c?.available ? null : (c?.reason ?? `${codecLabel(codec)} was not measured.`) };
  });
}

/** "No audio", then the container's audio codecs for the chosen video codec. */
export function audioChoices(capabilities: EncodingCapabilities, container: ExportContainer, videoCodec: ExportVideoCodec, hasAudio: boolean): readonly Choice<AudioChoice>[] {
  const none: Choice<AudioChoice> = { value: 'none', label: 'No audio', available: true, reason: null };
  return [
    none,
    ...CONTAINER_CODECS[container].audio.map((codec): Choice<AudioChoice> => {
      const c = cell(capabilities, container, videoCodec, codec);
      const encodes = c?.available ?? false;
      const reason = !encodes
        ? (c?.reason ?? `${codecLabel(codec)} was not measured.`)
        : hasAudio
          ? null
          : 'This composition has no audio clips, here or in the compositions it places.';
      return { value: codec, label: codecLabel(codec), available: encodes && hasAudio, reason };
    }),
  ];
}

/**
 * Keep the form on an available combination after a container or codec change: the chosen codec
 * if it still encodes, else the container's preferred one (C3); audio stays if it still encodes
 * with that codec, else drops to none.
 */
export function reconcile(capabilities: EncodingCapabilities, state: ExportFormState, hasAudio: boolean): ExportFormState {
  const codecs = videoCodecChoices(capabilities, state.container);
  const videoCodec = codecs.find((c) => c.value === state.videoCodec && c.available)?.value ?? preferredCombination(capabilities, state.container, false)?.videoCodec ?? state.videoCodec;
  const audio = audioChoices(capabilities, state.container, videoCodec, hasAudio).find((c) => c.value === state.audio && c.available)?.value ?? 'none';
  return videoCodec === state.videoCodec && audio === state.audio ? state : { ...state, videoCodec, audio };
}

/** Changing container preselects that container's preferred codec (C3: H.264 first in MP4). */
export function withContainer(capabilities: EncodingCapabilities, state: ExportFormState, container: ExportContainer): ExportFormState {
  const best = preferredCombination(capabilities, container, state.audio !== 'none') ?? preferredCombination(capabilities, container, false);
  return { ...state, container, videoCodec: best?.videoCodec ?? state.videoCodec, audio: best?.audioCodec ?? 'none' };
}

export type FramesResult = { readonly ok: true; readonly startFrame: number; readonly frameCount: number } | { readonly ok: false; readonly reason: string };

/** Exactly which frames the job renders (R7.5). A still renders one frame. */
export function resolveFrames(composition: FormComposition, state: ExportFormState, playhead: number): FramesResult {
  const last = composition.frames - 1;
  if (state.kind === 'still') {
    const frame = state.stillFrame ?? Math.min(Math.max(0, Math.round(playhead)), last);
    if (!Number.isInteger(frame) || frame < 0 || frame > last) return { ok: false, reason: `The still frame must be a whole frame from 0 to ${String(last)}.` };
    return { ok: true, startFrame: frame, frameCount: 1 };
  }
  if (state.range === 'workArea' && composition.workArea) {
    return { ok: true, startFrame: composition.workArea.start, frameCount: composition.workArea.end - composition.workArea.start };
  }
  if (state.range === 'custom') {
    const { customFrom: from, customTo: to } = state;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > last || from > to) {
      return { ok: false, reason: `A custom range is two whole frames from 0 to ${String(last)}, the first not after the last.` };
    }
    return { ok: true, startFrame: from, frameCount: to - from + 1 };
  }
  return { ok: true, startFrame: 0, frameCount: composition.frames };
}

/** The output scale: a fixed factor, or the factor that makes the frame `height` pixels tall. */
export function resolveScale(composition: FormComposition, size: SizeChoice): number {
  return 'scale' in size ? size.scale : size.height / Math.max(1, composition.height);
}

export function outputSize(composition: FormComposition, size: SizeChoice): { readonly width: number; readonly height: number } {
  const scale = resolveScale(composition, size);
  return { width: Math.round(composition.width * scale), height: Math.round(composition.height * scale) };
}

/** The presets every project has (R7.5). Project presets are added after these. */
export const BUILT_IN_PRESETS: readonly ExportPreset[] = Object.freeze([
  { id: 'builtin-web-1080p', name: 'Web 1080p', kind: 'video', container: 'mp4', withAudio: true, height: 1080, range: 'composition' },
  { id: 'builtin-social-square', name: 'Social square (1080 × 1080)', kind: 'video', container: 'mp4', withAudio: true, height: 1080, range: 'workArea' },
  { id: 'builtin-png-master', name: 'PNG sequence master', kind: 'sequence', packaging: 'zip', scale: 1, range: 'composition' },
] satisfies ExportPreset[]);

/** Why a preset cannot be used here, or `null` when it can. */
export function presetBlocker(preset: ExportPreset, capabilities: EncodingCapabilities, composition: FormComposition): string | null {
  if (preset.id === 'builtin-social-square' && composition.width !== composition.height) {
    return `Needs a square composition; “${composition.name}” is ${String(composition.width)} × ${String(composition.height)}. Place it in a square composition and export that.`;
  }
  if (preset.kind === 'video') {
    const container = preset.container ?? 'webm';
    if (!capabilities.combinations.some((c) => c.container === container)) return containerChoices(capabilities).find((c) => c.value === container)!.reason;
    if (preset.videoCodec && !videoCodecChoices(capabilities, container).find((c) => c.value === preset.videoCodec)?.available) {
      return videoCodecChoices(capabilities, container).find((c) => c.value === preset.videoCodec)?.reason ?? null;
    }
  }
  return null;
}

/**
 * The form a preset asks for. Audio is included when the preset wants it, the composition has some,
 * and an audio codec encodes with the chosen video codec; otherwise the export is video-only and
 * `notes` says why, so a preset never fails a job the user did not configure.
 */
export function applyPreset(
  preset: ExportPreset,
  capabilities: EncodingCapabilities,
  composition: FormComposition,
  base: ExportFormState,
): { readonly state: ExportFormState; readonly notes: readonly string[] } {
  const notes: string[] = [];
  const size: SizeChoice = preset.height !== undefined ? { height: preset.height } : { scale: preset.scale ?? 1 };
  let state: ExportFormState = { ...base, kind: preset.kind, range: preset.range, size, stillFrame: null };
  if (preset.kind === 'sequence') state = { ...state, packaging: preset.packaging ?? 'files' };
  if (preset.kind === 'video') {
    const container = preset.container ?? 'webm';
    const hasAudio = composition.hasAudio ?? false;
    const wantAudio = (preset.withAudio ?? false) && hasAudio;
    if (preset.withAudio && !hasAudio) notes.push('This composition has no audio, so the video will have none.');
    let combination = preset.videoCodec
      ? (capabilities.combinations.find((c) => c.container === container && c.videoCodec === preset.videoCodec && (wantAudio ? c.audioCodec !== null : c.audioCodec === null)) ?? null)
      : preferredCombination(capabilities, container, wantAudio);
    if (!combination && wantAudio) {
      notes.push(`No audio codec encodes into ${CONTAINER_LABEL[container]} in this browser, so the video will have none.`);
      combination = preset.videoCodec
        ? (capabilities.combinations.find((c) => c.container === container && c.videoCodec === preset.videoCodec && c.audioCodec === null) ?? null)
        : preferredCombination(capabilities, container, false);
    }
    state = { ...state, container, videoCodec: combination?.videoCodec ?? state.videoCodec, audio: combination?.audioCodec ?? 'none' };
  }
  if (preset.range === 'workArea' && !composition.workArea && preset.kind !== 'still') notes.push('This composition has no work area, so the whole composition is exported.');
  return { state, notes };
}

/** A preset recording the form's intent (codec only when the user picked one other than the best). */
export function presetFromState(state: ExportFormState, capabilities: EncodingCapabilities, id: string, name: string): ExportPreset {
  const range = state.range === 'custom' ? 'composition' : state.range;
  const size = 'scale' in state.size ? { scale: state.size.scale } : { height: state.size.height };
  if (state.kind === 'video') {
    const best = preferredCombination(capabilities, state.container, state.audio !== 'none');
    return {
      id,
      name,
      kind: 'video',
      container: state.container,
      ...(best?.videoCodec === state.videoCodec ? {} : { videoCodec: state.videoCodec }),
      withAudio: state.audio !== 'none',
      ...size,
      range,
    };
  }
  if (state.kind === 'sequence') return { id, name, kind: 'sequence', packaging: state.packaging, ...size, range };
  return { id, name, kind: 'still', ...size, range };
}

/** One line describing what the Export button will make. */
export function describeExport(state: ExportFormState, composition: FormComposition, frames: FramesResult): string {
  const { width, height } = outputSize(composition, state.size);
  const px = `${String(width)} × ${String(height)}`;
  if (!frames.ok) return frames.reason;
  const span = frames.frameCount === 1 ? `frame ${String(frames.startFrame)}` : `frames ${String(frames.startFrame)}–${String(frames.startFrame + frames.frameCount - 1)} (${String(frames.frameCount)})`;
  if (state.kind === 'still') return `One PNG of ${span}, ${px}.`;
  if (state.kind === 'sequence') {
    const packaging = state.packaging === 'zip' ? (state.toDisk ? 'one ZIP written to a file you choose' : 'one ZIP') : 'separate PNG files';
    return `PNG sequence of ${span}, ${px}, as ${packaging}.`;
  }
  const audio = state.audio === 'none' ? 'no audio' : `${codecLabel(state.audio)} audio`;
  return `${CONTAINER_LABEL[state.container]} video, ${codecLabel(state.videoCodec)} with ${audio}, ${span}, ${px}.`;
}
