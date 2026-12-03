/**
 * Encoding capability detection.
 *
 * ## Why this module exists at all
 *
 * The approved OQ-5 decision is "capability-gated audio": offer the combinations this browser can
 * actually produce, report the rest as unsupported, and **never** quietly drop the audio while
 * still calling the result an audio-video export.
 *
 * That decision only means something if the capability answer is measured rather than assumed. The
 * environment this was developed in is a good example of why: Chromium 131 on Linux reports a
 * `VideoEncoder` and an `AudioEncoder` exist, will happily construct an `avc1.42001f` config
 * object, and then reports `supported: false` for it at 1080p. (R7.1 found the reason on
 * Chromium 147: `42001f` is Baseline level 3.1, which caps a frame at 720p; the same browser
 * accepts `avc1.640028`, High 4.0, at 1080p. Levels are now computed from the size.) It also
 * *throws* for some codec strings rather than returning a negative answer. Treating "the
 * constructor accepted my object" as support would have produced an MP4 export option that failed
 * at frame 1 — or worse, one that silently wrote an empty video track.
 *
 * ## Deliberately not a feature-detection chain
 *
 * There is no fallback order and no "try it and see". Capability is resolved once, up front, and
 * the result is a table the UI reads. A fallback chain would mean the export format depends on
 * timing, and the brief's requirement that unsupported combinations are *reported* rather than
 * silently substituted rules that out.
 */

import { codecStringCandidates } from './codec-config.js';

/** Video codecs this exporter knows how to mux. */
export const EXPORT_VIDEO_CODECS = ['vp8', 'vp9', 'av1', 'h264'] as const;
export type ExportVideoCodec = (typeof EXPORT_VIDEO_CODECS)[number];

/** Audio codecs this exporter knows how to mux. */
export const EXPORT_AUDIO_CODECS = ['opus', 'aac'] as const;
export type ExportAudioCodec = (typeof EXPORT_AUDIO_CODECS)[number];

/** Containers this exporter can write. */
export const EXPORT_CONTAINERS = ['webm', 'mp4'] as const;
export type ExportContainer = (typeof EXPORT_CONTAINERS)[number];

/**
 * What each container can carry, in this exporter (R7.1).
 *
 * WebM: VP8, VP9, AV1 with Opus (`webm.ts`). MP4: H.264, AV1, VP9 with AAC or Opus (`mp4.ts`,
 * ADR-0025), listed in the order C3 prefers them — H.264 first because it plays everywhere, then
 * AV1, then VP9. VP8 has no MP4 mapping and is not offered there.
 */
export const CONTAINER_CODECS: Readonly<Record<ExportContainer, { readonly video: readonly ExportVideoCodec[]; readonly audio: readonly ExportAudioCodec[] }>> = Object.freeze({
  webm: Object.freeze({ video: Object.freeze(['vp9', 'av1', 'vp8'] as const), audio: Object.freeze(['opus'] as const) }),
  mp4: Object.freeze({ video: Object.freeze(['h264', 'av1', 'vp9'] as const), audio: Object.freeze(['aac', 'opus'] as const) }),
});

/**
 * The codec strings the **WebM** path has always used, unchanged by R7 so existing WebM exports
 * stay byte-for-byte what they were. `vp09.00.10.08` is profile 0, level 1.0, 8-bit; Chromium's
 * VP9 and AV1 encoders do not enforce the level. The MP4 path asks for size-correct levels
 * instead (`codec-config.ts`), because H.264 encoders do enforce them.
 */
const VIDEO_CODEC_STRING: Readonly<Record<ExportVideoCodec, string>> = Object.freeze({
  vp8: 'vp8',
  vp9: 'vp09.00.10.08',
  av1: 'av01.0.04M.08',
  h264: 'avc1.640028',
});

const AUDIO_CODEC_STRING: Readonly<Record<ExportAudioCodec, string>> = Object.freeze({
  opus: 'opus',
  aac: 'mp4a.40.2',
});

const CODEC_LABEL: Readonly<Record<ExportVideoCodec | ExportAudioCodec, string>> = Object.freeze({
  vp8: 'VP8',
  vp9: 'VP9',
  av1: 'AV1',
  h264: 'H.264',
  opus: 'Opus',
  aac: 'AAC',
});

/** The name a person reads for a codec ("H.264", not "h264"). */
export function codecLabel(codec: ExportVideoCodec | ExportAudioCodec): string {
  return CODEC_LABEL[codec];
}

export interface VideoCapability {
  readonly codec: ExportVideoCodec;
  readonly supported: boolean;
  /** Why it is not supported, when it is not. Populated from the browser's own answer. */
  readonly reason: string | null;
  /** The codec string the browser accepted, at the probe size. */
  readonly codecString?: string | null;
}

export interface AudioCapability {
  readonly codec: ExportAudioCodec;
  readonly supported: boolean;
  readonly reason: string | null;
}

/** One cell of the capability matrix: a container/video/audio triple and whether it can be made. */
export interface CapabilityCell {
  readonly container: ExportContainer;
  readonly videoCodec: ExportVideoCodec;
  /** `null` means video-only. */
  readonly audioCodec: ExportAudioCodec | null;
  readonly available: boolean;
  /** Why not, in a sentence, when it is not available. */
  readonly reason: string | null;
}

export interface EncodingCapabilities {
  readonly videoEncoderPresent: boolean;
  readonly audioEncoderPresent: boolean;
  readonly video: readonly VideoCapability[];
  readonly audio: readonly AudioCapability[];
  /** Every container for which at least one video codec is available. */
  readonly containers: readonly ExportContainer[];
  /**
   * Combinations that are genuinely available.
   *
   * A UI must render from this list. Anything absent is a combination the export machinery will
   * refuse rather than produce with a missing track.
   */
  readonly combinations: readonly ExportCombination[];
  /**
   * Every combination this exporter can write, available or not, each with its reason (R7.1).
   * The export dialog shows unavailable options disabled, with the reason, from this list.
   */
  readonly matrix: readonly CapabilityCell[];
  /** Human-readable summary of what was measured, for the evidence record. */
  readonly summarisedAt: string;
}

export interface ExportCombination {
  readonly container: ExportContainer;
  readonly videoCodec: ExportVideoCodec;
  /** `null` means video-only. Never a codec that failed detection. */
  readonly audioCodec: ExportAudioCodec | null;
}

/**
 * Probe one video codec.
 *
 * `isConfigSupported` is wrapped in `try/catch` **per candidate** rather than once around the loop.
 * Measured behaviour: some codec strings throw `TypeError` (invalid configuration) instead of
 * resolving to `{supported: false}`. If the catch were outside the loop, one throw would abandon
 * detection for every remaining codec and the report would blame the wrong ones.
 */
async function probeVideo(
  codec: ExportVideoCodec,
  width: number,
  height: number,
  bitrate: number,
  framerate = 30,
  candidates: readonly string[] = codecStringCandidates(codec, width, height, framerate),
): Promise<VideoCapability> {
  const Encoder = (globalThis as { VideoEncoder?: typeof VideoEncoder }).VideoEncoder;
  if (!Encoder || typeof Encoder.isConfigSupported !== 'function') {
    return { codec, supported: false, reason: 'VideoEncoder is not available in this browser.', codecString: null };
  }
  const answers: string[] = [];
  for (const codecString of candidates) {
    try {
      const result = await Encoder.isConfigSupported({ codec: codecString, width, height, bitrate, framerate });
      if (result.supported) return { codec, supported: true, reason: null, codecString };
      answers.push(`The browser reported ${codecString} as unsupported at ${String(width)}×${String(height)}.`);
    } catch (error) {
      answers.push(`Probing ${codecString} threw: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { codec, supported: false, reason: answers.join(' '), codecString: null };
}

async function probeAudio(codec: ExportAudioCodec, sampleRate: number, channels: number, bitrate: number): Promise<AudioCapability> {
  const Encoder = (globalThis as { AudioEncoder?: typeof AudioEncoder }).AudioEncoder;
  if (!Encoder || typeof Encoder.isConfigSupported !== 'function') {
    return { codec, supported: false, reason: 'AudioEncoder is not available in this browser.' };
  }
  try {
    const result = await Encoder.isConfigSupported({
      codec: AUDIO_CODEC_STRING[codec],
      sampleRate,
      numberOfChannels: channels,
      bitrate,
    });
    return result.supported
      ? { codec, supported: true, reason: null }
      : { codec, supported: false, reason: `The browser reported ${AUDIO_CODEC_STRING[codec]} as unsupported.` };
  } catch (error) {
    return {
      codec,
      supported: false,
      reason: `Probing ${AUDIO_CODEC_STRING[codec]} threw: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** The exact WebCodecs codec string the WebM path uses for a codec. */
export function videoCodecString(codec: ExportVideoCodec): string {
  return VIDEO_CODEC_STRING[codec];
}

export function audioCodecString(codec: ExportAudioCodec): string {
  return AUDIO_CODEC_STRING[codec];
}

/** The containers a video codec can be written to. */
export function containersForVideo(codec: ExportVideoCodec): readonly ExportContainer[] {
  return EXPORT_CONTAINERS.filter((container) => CONTAINER_CODECS[container].video.includes(codec));
}

/** Build the matrix and the available combinations from per-codec answers. Pure; exported for tests. */
export function buildCapabilityMatrix(
  video: readonly VideoCapability[],
  audio: readonly AudioCapability[],
): { readonly matrix: readonly CapabilityCell[]; readonly combinations: readonly ExportCombination[]; readonly containers: readonly ExportContainer[] } {
  const matrix: CapabilityCell[] = [];
  for (const container of EXPORT_CONTAINERS) {
    const carries = CONTAINER_CODECS[container];
    for (const videoCodec of carries.video) {
      const v = video.find((entry) => entry.codec === videoCodec);
      const videoReason = !v ? `${codecLabel(videoCodec)} was not probed.` : v.supported ? null : v.reason ?? `${codecLabel(videoCodec)} cannot be encoded in this browser.`;
      matrix.push({ container, videoCodec, audioCodec: null, available: videoReason === null, reason: videoReason });
      for (const audioCodec of carries.audio) {
        const a = audio.find((entry) => entry.codec === audioCodec);
        const audioReason = !a ? `${codecLabel(audioCodec)} was not probed.` : a.supported ? null : a.reason ?? `${codecLabel(audioCodec)} cannot be encoded in this browser.`;
        const reason = videoReason ?? audioReason;
        matrix.push({ container, videoCodec, audioCodec, available: reason === null, reason });
      }
    }
  }
  const combinations = matrix
    .filter((cell) => cell.available)
    .map(({ container, videoCodec, audioCodec }) => ({ container, videoCodec, audioCodec }));
  const containers = EXPORT_CONTAINERS.filter((container) => combinations.some((c) => c.container === container));
  return { matrix, combinations, containers };
}

/**
 * The combination to preselect for a container (C3): the first available video codec in the
 * container's preference order, with the first available audio codec when audio is wanted.
 * For MP4 that is H.264 + AAC where both encode, otherwise AV1 or VP9 with Opus.
 */
export function preferredCombination(
  capabilities: Pick<EncodingCapabilities, 'combinations'>,
  container: ExportContainer,
  withAudio: boolean,
): ExportCombination | null {
  const carries = CONTAINER_CODECS[container];
  for (const videoCodec of carries.video) {
    if (!withAudio) {
      const found = capabilities.combinations.find((c) => c.container === container && c.videoCodec === videoCodec && c.audioCodec === null);
      if (found) return found;
      continue;
    }
    for (const audioCodec of carries.audio) {
      const found = capabilities.combinations.find((c) => c.container === container && c.videoCodec === videoCodec && c.audioCodec === audioCodec);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Probe everything.
 *
 * The size and bitrate are those of a typical export (1080p30), because `isConfigSupported`
 * answers for a *specific configuration*: a browser can support 720p VP9 and refuse 8K, and an
 * H.264 level that is fine at 720p is refused at 1080p. The caller re-probes at the real export
 * size before starting a job (`resolveVideoCodecString`); this function is the "what can this
 * browser do at all" pass that drives the UI.
 */
export async function detectEncodingCapabilities(
  options: { readonly width?: number; readonly height?: number; readonly bitrate?: number } = {},
): Promise<EncodingCapabilities> {
  const width = options.width ?? 1920;
  const height = options.height ?? 1080;
  const bitrate = options.bitrate ?? 5_000_000;

  const videoEncoderPresent = typeof (globalThis as { VideoEncoder?: unknown }).VideoEncoder === 'function';
  const audioEncoderPresent = typeof (globalThis as { AudioEncoder?: unknown }).AudioEncoder === 'function';

  const [video, audio] = await Promise.all([
    Promise.all(EXPORT_VIDEO_CODECS.map((codec) => probeVideo(codec, width, height, bitrate))),
    Promise.all(EXPORT_AUDIO_CODECS.map((codec) => probeAudio(codec, 48_000, 2, 128_000))),
  ]);

  const { matrix, combinations, containers } = buildCapabilityMatrix(video, audio);
  return {
    videoEncoderPresent,
    audioEncoderPresent,
    video,
    audio,
    containers,
    combinations,
    matrix,
    summarisedAt: new Date().toISOString(),
  };
}

/**
 * Choose the codec string for an MP4 job at its real size and rate, and confirm the browser
 * accepts it. H.264 tries High, Main and Constrained Baseline at the level the size needs.
 */
export async function resolveVideoCodecString(config: {
  readonly codec: ExportVideoCodec;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly bitrate: number;
}): Promise<{ readonly supported: boolean; readonly reason: string | null; readonly codecString: string | null }> {
  const probe = await probeVideo(config.codec, config.width, config.height, config.bitrate, config.fps);
  return { supported: probe.supported, reason: probe.reason, codecString: probe.codecString ?? null };
}

/**
 * Re-probe one exact configuration before a job starts.
 *
 * Separate from `detectEncodingCapabilities` because support is per-size: the UI list is built at
 * a default resolution, and an 8K export must not assume the same answer.
 */
export async function isVideoConfigSupported(config: {
  readonly codec: ExportVideoCodec;
  readonly width: number;
  readonly height: number;
  readonly bitrate: number;
}): Promise<{ readonly supported: boolean; readonly reason: string | null }> {
  const probe = await probeVideo(config.codec, config.width, config.height, config.bitrate, 30, [VIDEO_CODEC_STRING[config.codec]]);
  return { supported: probe.supported, reason: probe.reason };
}

export async function isAudioConfigSupported(config: {
  readonly codec: ExportAudioCodec;
  readonly sampleRate: number;
  readonly channels: number;
  readonly bitrate: number;
}): Promise<{ readonly supported: boolean; readonly reason: string | null }> {
  const probe = await probeAudio(config.codec, config.sampleRate, config.channels, config.bitrate);
  return { supported: probe.supported, reason: probe.reason };
}
