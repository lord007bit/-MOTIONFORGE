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
 * object, and then reports `supported: false` for it because no H.264 encoder is built in. It also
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
 * The codec string handed to WebCodecs for each codec.
 *
 * The H.264 and AAC entries are here because a browser with those encoders should be able to use
 * them, not because they work here. `vp09.00.10.08` is profile 0, level 1.0, 8-bit — the safest
 * 4:2:0 string, accepted by every VP9 implementation tested.
 */
const VIDEO_CODEC_STRING: Readonly<Record<ExportVideoCodec, string>> = Object.freeze({
  vp8: 'vp8',
  vp9: 'vp09.00.10.08',
  av1: 'av01.0.04M.08',
  h264: 'avc1.42001f',
});

const AUDIO_CODEC_STRING: Readonly<Record<ExportAudioCodec, string>> = Object.freeze({
  opus: 'opus',
  aac: 'mp4a.40.2',
});

/**
 * Only WebM containers are written. MP4 would need a fragmented-MP4 muxer, which cannot be
 * verified in an environment with no H.264 or AAC encoder — see `webm.ts`.
 */
const CONTAINER_FOR_CODEC: Readonly<Record<ExportVideoCodec, ExportContainer | null>> = Object.freeze({
  vp8: 'webm',
  vp9: 'webm',
  av1: 'webm',
  h264: null,
});

const AUDIO_CONTAINER: Readonly<Record<ExportAudioCodec, ExportContainer | null>> = Object.freeze({
  opus: 'webm',
  aac: null,
});

export interface VideoCapability {
  readonly codec: ExportVideoCodec;
  readonly supported: boolean;
  /** Why it is not supported, when it is not. Populated from the browser's own answer. */
  readonly reason: string | null;
}

export interface AudioCapability {
  readonly codec: ExportAudioCodec;
  readonly supported: boolean;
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
 * `isConfigSupported` is wrapped in `try/catch` **per codec** rather than once around the loop.
 * Measured behaviour: some codec strings throw `TypeError` (invalid configuration) instead of
 * resolving to `{supported: false}`. If the catch were outside the loop, one throw would abandon
 * detection for every remaining codec and the report would blame the wrong ones.
 */
async function probeVideo(codec: ExportVideoCodec, width: number, height: number, bitrate: number): Promise<VideoCapability> {
  const Encoder = (globalThis as { VideoEncoder?: typeof VideoEncoder }).VideoEncoder;
  if (!Encoder || typeof Encoder.isConfigSupported !== 'function') {
    return { codec, supported: false, reason: 'VideoEncoder is not available in this browser.' };
  }
  if (CONTAINER_FOR_CODEC[codec] === null) {
    return { codec, supported: false, reason: `No ${codec} container is implemented by this exporter.` };
  }
  try {
    const result = await Encoder.isConfigSupported({
      codec: VIDEO_CODEC_STRING[codec],
      width,
      height,
      bitrate,
      framerate: 30,
    });
    return result.supported
      ? { codec, supported: true, reason: null }
      : { codec, supported: false, reason: `The browser reported ${VIDEO_CODEC_STRING[codec]} as unsupported.` };
  } catch (error) {
    return {
      codec,
      supported: false,
      reason: `Probing ${VIDEO_CODEC_STRING[codec]} threw: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

async function probeAudio(codec: ExportAudioCodec, sampleRate: number, channels: number, bitrate: number): Promise<AudioCapability> {
  const Encoder = (globalThis as { AudioEncoder?: typeof AudioEncoder }).AudioEncoder;
  if (!Encoder || typeof Encoder.isConfigSupported !== 'function') {
    return { codec, supported: false, reason: 'AudioEncoder is not available in this browser.' };
  }
  if (AUDIO_CONTAINER[codec] === null) {
    return { codec, supported: false, reason: `No ${codec} container is implemented by this exporter.` };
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

/** The exact WebCodecs codec string for a codec. Used by the encoder adapters. */
export function videoCodecString(codec: ExportVideoCodec): string {
  return VIDEO_CODEC_STRING[codec];
}

export function audioCodecString(codec: ExportAudioCodec): string {
  return AUDIO_CODEC_STRING[codec];
}

/** The container a video codec can be written to, or `null` when none is implemented. */
export function containerForVideo(codec: ExportVideoCodec): ExportContainer | null {
  return CONTAINER_FOR_CODEC[codec];
}

export function containerForAudio(codec: ExportAudioCodec): ExportContainer | null {
  return AUDIO_CONTAINER[codec];
}

/**
 * Probe everything.
 *
 * The size and bitrate are those of the smallest thing the exporter will ever ask for, because
 * `isConfigSupported` answers for a *specific configuration*: a browser can support 720p VP9 and
 * refuse 8K. The caller re-probes at the real export size before starting a job; this function is
 * the "what can this browser do at all" pass that drives the UI.
 */
export async function detectEncodingCapabilities(
  options: { readonly width?: number; readonly height?: number; readonly bitrate?: number } = {},
): Promise<EncodingCapabilities> {
  const width = options.width ?? 1280;
  const height = options.height ?? 720;
  const bitrate = options.bitrate ?? 5_000_000;

  const videoEncoderPresent = typeof (globalThis as { VideoEncoder?: unknown }).VideoEncoder === 'function';
  const audioEncoderPresent = typeof (globalThis as { AudioEncoder?: unknown }).AudioEncoder === 'function';

  const [video, audio] = await Promise.all([
    Promise.all(EXPORT_VIDEO_CODECS.map((codec) => probeVideo(codec, width, height, bitrate))),
    Promise.all(EXPORT_AUDIO_CODECS.map((codec) => probeAudio(codec, 48_000, 2, 128_000))),
  ]);

  const usableVideo = video.filter((v) => v.supported);
  const usableAudio = audio.filter((a) => a.supported);

  const containers = [...new Set(usableVideo.map((v) => CONTAINER_FOR_CODEC[v.codec]).filter((c): c is ExportContainer => c !== null))];

  const combinations: ExportCombination[] = [];
  for (const v of usableVideo) {
    const container = CONTAINER_FOR_CODEC[v.codec];
    if (!container) continue;
    combinations.push({ container, videoCodec: v.codec, audioCodec: null });
    for (const a of usableAudio) {
      if (AUDIO_CONTAINER[a.codec] !== container) continue;
      combinations.push({ container, videoCodec: v.codec, audioCodec: a.codec });
    }
  }

  return {
    videoEncoderPresent,
    audioEncoderPresent,
    video,
    audio,
    containers,
    combinations,
    summarisedAt: new Date().toISOString(),
  };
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
  const probe = await probeVideo(config.codec, config.width, config.height, config.bitrate);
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
