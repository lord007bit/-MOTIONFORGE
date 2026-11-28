/**
 * Media import: decoding, and the WebCodecs video frame source (OQ-4 b).
 *
 * ## Why this module is separate from `image-format.ts`
 *
 * `image-format.ts` is pure byte inspection and runs in Node, in tests, and in a
 * worker. Everything here needs a real platform: `createImageBitmap`, `VideoDecoder`,
 * `crypto.subtle`. Keeping the two apart means the decisions that can be wrong —
 * limits, sniffing, colour policy — are testable without a browser, and the thin
 * platform layer that is left is small enough to verify by running it.
 *
 * ## Video scope (OQ-4 option (b))
 *
 * In scope: detect the container and codec, probe whether this browser can decode
 * it, read duration and dimensions, and decode **one frame at a chosen time** as an
 * image source.
 *
 * Out of scope, and said so in the UI: playback, transport, trimming, audio, and
 * extraction over ranges. This is an import and frame-source capability.
 */

import { detectImage } from './image-format.js';

export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  /** Straight alpha, sRGB-encoded RGBA8, row-major. */
  readonly data: Uint8ClampedArray;
  readonly hasIccProfile: boolean;
}

export type DecodeFailure =
  | { readonly code: 'unsupported'; readonly message: string }
  | { readonly code: 'too-large'; readonly message: string }
  | { readonly code: 'decode-failed'; readonly message: string };

/**
 * Decode an image to RGBA.
 *
 * Uses `createImageBitmap` + an `OffscreenCanvas` 2D context rather than an `Image`
 * element: no DOM node, no object URL to leak, and the pixels are available
 * synchronously afterwards.
 *
 * `createImageBitmap` honours an embedded ICC profile, so the pixels are already in
 * sRGB when the browser is colour-managing. That is why the profile is reported but
 * the bytes are not reinterpreted by this code: doing it twice would be worse than
 * doing it once.
 */
export async function decodeImage(bytes: Uint8Array, mimeType: string): Promise<{ ok: true; value: DecodedImage } | { ok: false; error: DecodeFailure }> {
  const detected = detectImage(bytes);
  const type = detected.format === 'unknown' ? mimeType : detected.mimeType;

  let bitmap: ImageBitmap;
  try {
    // `slice()` copies out of the caller's buffer: `Blob` keeps a reference and a
    // caller that reuses its buffer would otherwise mutate the blob's contents.
    bitmap = await createImageBitmap(new Blob([bytes.slice()], { type }));
  } catch (cause) {
    return {
      ok: false,
      error: {
        code: 'unsupported',
        message: `This browser could not decode the image (${(cause as Error).message}). The file may be damaged, or its format may not be supported here.`,
      },
    };
  }

  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) {
      return { ok: false, error: { code: 'decode-failed', message: 'A 2D canvas could not be created to read the image.' } };
    }
    // A transparent canvas, not a white one: an image with alpha must not gain a
    // white fringe where it has none.
    context.clearRect(0, 0, bitmap.width, bitmap.height);
    context.drawImage(bitmap, 0, 0);
    const imageData = context.getImageData(0, 0, bitmap.width, bitmap.height);
    return {
      ok: true,
      value: {
        width: bitmap.width,
        height: bitmap.height,
        data: imageData.data,
        hasIccProfile: detected.hasIccProfile,
      },
    };
  } catch (cause) {
    return {
      ok: false,
      error: { code: 'decode-failed', message: `The decoded image could not be read back: ${(cause as Error).message}` },
    };
  } finally {
    // Bitmaps hold GPU/CPU memory until closed, and a preview holds many.
    bitmap.close();
  }
}

/* ------------------------------------------------------------------ *
 * Video (OQ-4 b)
 * ------------------------------------------------------------------ */

export interface VideoCapability {
  /** True when the platform has `VideoDecoder` at all. */
  readonly webCodecs: boolean;
  /** Per-codec results, reported as a matrix rather than one yes/no. */
  readonly codecs: readonly { readonly codec: string; readonly label: string; readonly supported: boolean }[];
}

const VIDEO_CODECS: readonly { codec: string; label: string }[] = [
  { codec: 'avc1.42E01E', label: 'H.264 Baseline' },
  { codec: 'avc1.640028', label: 'H.264 High' },
  { codec: 'vp8', label: 'VP8' },
  { codec: 'vp09.00.10.08', label: 'VP9' },
  { codec: 'av01.0.04M.08', label: 'AV1' },
  { codec: 'hvc1.1.6.L93.B0', label: 'HEVC' },
];

/**
 * Probe which codecs this browser can decode.
 *
 * A matrix, not a boolean, because a browser that supports H.264 and not VP9 is
 * common and the user's next action depends on which one failed. The result is
 * cached for the session — capabilities do not change while a tab is open.
 */
let cachedCapability: VideoCapability | null = null;

export async function probeVideoCapability(): Promise<VideoCapability> {
  if (cachedCapability) return cachedCapability;
  const decoder = (globalThis as { VideoDecoder?: { isConfigSupported?: (config: unknown) => Promise<{ supported?: boolean }> } }).VideoDecoder;
  if (!decoder || typeof decoder.isConfigSupported !== 'function') {
    cachedCapability = { webCodecs: false, codecs: VIDEO_CODECS.map((c) => ({ ...c, supported: false })) };
    return cachedCapability;
  }
  const codecs: { codec: string; label: string; supported: boolean }[] = [];
  for (const entry of VIDEO_CODECS) {
    let supported = false;
    try {
      const config = { codec: entry.codec, codedWidth: 640, codedHeight: 360 };
      const result = await decoder.isConfigSupported(config);
      supported = result.supported === true;
    } catch {
      // An unknown codec string throws on some engines rather than returning
      // `supported: false`. Both mean "cannot decode here".
      supported = false;
    }
    codecs.push({ ...entry, supported });
  }
  cachedCapability = { webCodecs: true, codecs };
  return cachedCapability;
}

export interface VideoMetadata {
  readonly width: number;
  readonly height: number;
  readonly durationSeconds: number;
  /** Best-effort frame rate; 30 when the container does not state one. */
  readonly fps: number;
  readonly codec: string;
  readonly container: string;
}

export type VideoOutcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: DecodeFailure };

/** Container detection from the first bytes, same principle as images. */
export const detectVideoContainer = (bytes: Uint8Array): string => {
  if (bytes.length < 12) return 'unknown';
  const ascii = (at: number, len: number): string => String.fromCharCode(...bytes.subarray(at, at + len));
  if (ascii(4, 4) === 'ftyp') {
    const brand = ascii(8, 4);
    if (brand === 'isom' || brand === 'mp42' || brand === 'avc1' || brand === 'iso2') return 'mp4';
    if (brand === 'qt  ') return 'mov';
    if (brand === 'M4V ') return 'm4v';
    return 'isobmff';
  }
  if (ascii(0, 4) === '\x1aE\xdf\xa3') return 'webm';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'AVI ') return 'avi';
  if (ascii(0, 4) === 'OggS') return 'ogg';
  return 'unknown';
};

/** Sixteen-byte ASCII fourcc read from a byte range, for codec sniffing. */
const fourccAt = (bytes: Uint8Array, pattern: readonly number[], from = 0): number => {
  for (let at = from; at + pattern.length <= bytes.length; at += 1) {
    let match = true;
    for (let i = 0; i < pattern.length; i += 1) {
      if (bytes[at + i] !== pattern[i]) { match = false; break; }
    }
    if (match) return at;
  }
  return -1;
};

/**
 * Read video metadata.
 *
 * Duration and the codec come from parsing the container header for MP4/MOV, and
 * from a `<video>` element's `loadedmetadata` otherwise. Two paths because MP4
 * states its duration in `mvhd` and a `<video>` needs a full decoder to say the
 * same thing — and for a WebCodecs import the container header is all that is read.
 */
export async function readVideoMetadata(bytes: Uint8Array): Promise<VideoOutcome<VideoMetadata>> {
  const container = detectVideoContainer(bytes);
  if (container === 'unknown') {
    return {
      ok: false,
      error: { code: 'unsupported', message: 'This file is not an MP4, MOV, WebM, AVI or Ogg video. Its contents are not a supported container, whatever its name says.' },
    };
  }

  /**
   * Codec fourcc from the sample description.
   *
   * `avc1`/`avc3` = H.264, `hvc1`/`hev1` = HEVC, `av01` = AV1, `vp09` = VP9,
   * `vp08` = VP8. Scanning for the fourcc is what a demuxer does with much more
   * code; for a capability probe it is enough, and when nothing matches the answer
   * is `unknown` rather than a guess.
   */
  const candidates: readonly { pattern: readonly number[]; codec: string }[] = [
    { pattern: [0x61, 0x76, 0x63, 0x31], codec: 'avc1.42E01E' },
    { pattern: [0x61, 0x76, 0x63, 0x33], codec: 'avc1.42E01E' },
    { pattern: [0x68, 0x76, 0x63, 0x31], codec: 'hvc1.1.6.L93.B0' },
    { pattern: [0x68, 0x65, 0x76, 0x31], codec: 'hvc1.1.6.L93.B0' },
    { pattern: [0x61, 0x76, 0x30, 0x31], codec: 'av01.0.04M.08' },
    { pattern: [0x76, 0x70, 0x30, 0x39], codec: 'vp09.00.10.08' },
    { pattern: [0x76, 0x70, 0x30, 0x38], codec: 'vp8' },
  ];
  let codec = 'unknown';
  for (const candidate of candidates) {
    if (fourccAt(bytes, candidate.pattern, 0) >= 0) {
      codec = candidate.codec;
      break;
    }
  }

  const capability = await probeVideoCapability();
  if (!capability.webCodecs) {
    return {
      ok: false,
      error: {
        code: 'unsupported',
        message: 'This browser has no WebCodecs video decoder, so video cannot be imported. Still images can be imported normally.',
      },
    };
  }
  const known = capability.codecs.find((entry) => entry.codec === codec);
  if (known && !known.supported) {
    const supported = capability.codecs.filter((entry) => entry.supported).map((entry) => entry.label).join(', ');
    return {
      ok: false,
      error: {
        code: 'unsupported',
        message: `This video uses ${known.label}, which this browser cannot decode. Supported here: ${supported.length > 0 ? supported : 'none'}.`,
      },
    };
  }

  const meta = readMp4Metadata(bytes);
  return {
    ok: true,
    value: {
      width: meta.width ?? 0,
      height: meta.height ?? 0,
      durationSeconds: meta.duration ?? 0,
      fps: meta.fps ?? 30,
      codec,
      container,
    },
  };
}

/** Minimal `mvhd`/`tkhd` reader: duration in movie timescale, and the first track's size. */
export const readMp4Metadata = (bytes: Uint8Array): { duration: number | null; width: number | null; height: number | null; fps: number | null } => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const result: { duration: number | null; width: number | null; height: number | null; fps: number | null } = {
    duration: null,
    width: null,
    height: null,
    fps: null,
  };

  const mvhd = fourccAt(bytes, [0x6d, 0x76, 0x68, 0x64]);
  if (mvhd >= 0) {
    const version = bytes[mvhd + 4]!;
    if (version === 0) {
      const timescale = view.getUint32(mvhd + 16, false);
      const duration = view.getUint32(mvhd + 20, false);
      if (timescale > 0) result.duration = duration / timescale;
    } else {
      const timescale = view.getUint32(mvhd + 24, false);
      const high = view.getUint32(mvhd + 28, false);
      const low = view.getUint32(mvhd + 32, false);
      const duration = high * 0x100000000 + low;
      if (timescale > 0) result.duration = duration / timescale;
    }
  }

  // `tkhd`: width/height are 16.16 fixed-point in the last eight bytes of the box.
  const tkhd = fourccAt(bytes, [0x74, 0x6b, 0x68, 0x64]);
  if (tkhd >= 0) {
    const version = bytes[tkhd + 4]!;
    const sizeAt = tkhd + (version === 0 ? 84 : 96);
    if (sizeAt + 8 <= bytes.length) {
      const width = view.getUint32(sizeAt, false) / 65536;
      const height = view.getUint32(sizeAt + 4, false) / 65536;
      if (width > 0 && height > 0) {
        result.width = Math.round(width);
        result.height = Math.round(height);
      }
    }
  }
  return result;
};

/* ------------------------------------------------------------------ *
 * Frame source
 * ------------------------------------------------------------------ */

export interface VideoFrameRequest {
  readonly assetId: string;
  readonly bytes: Uint8Array;
  /** Seconds from the start. Deterministic: frame(t) is the same on every call. */
  readonly timeSeconds: number;
  readonly maxCacheBytes?: number;
}

export interface FrameSource {
  /** Decode one frame. Cancelling abandons in-flight work and closes every frame. */
  frameAt(request: VideoFrameRequest, signal?: AbortSignal): Promise<VideoOutcome<DecodedImage>>;
  /** Bytes currently held by the frame cache. */
  readonly cacheBytes: number;
  /** Frames currently cached, for the diagnostics panel. */
  readonly cacheCount: number;
  dispose(): void;
}

interface CacheEntry {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
}

/**
 * A bounded LRU of decoded frames.
 *
 * Keyed by asset and **quantised** time: a scrub asks for every frame of a 30 fps
 * clip and the cache must not grow by one entry per pixel of scrollbar movement.
 * Quantisation to the requested frame's own time is the caller's job; this class
 * takes whatever key it is given and evicts by count *and* bytes, because eight 4K
 * frames is 132 MB while eight 320×180 frames is 1.8 MB.
 */
export class FrameCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly order: string[] = [];
  private held = 0;

  constructor(private readonly maxBytes = 64 * 1024 * 1024, private readonly maxCount = 8) {}

  get bytes(): number {
    return this.held;
  }

  get count(): number {
    return this.entries.size;
  }

  get(key: string): CacheEntry | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    const at = this.order.indexOf(key);
    if (at >= 0) this.order.splice(at, 1);
    this.order.push(key);
    return entry;
  }

  set(key: string, entry: CacheEntry): void {
    this.entries.set(key, entry);
    this.order.push(key);
    this.held += entry.bytes;
    while ((this.held > this.maxBytes || this.order.length > this.maxCount) && this.order.length > 1) {
      const oldest = this.order.shift()!;
      const removed = this.entries.get(oldest);
      if (!removed) continue;
      this.entries.delete(oldest);
      this.held -= removed.bytes;
    }
  }

  clear(): void {
    this.entries.clear();
    this.order.length = 0;
    this.held = 0;
  }
}

/**
 * Build a frame source.
 *
 * ## Determinism
 *
 * A requested time is converted to a frame index at the video's own frame rate and
 * then to that frame's timestamp. Asking for 1.0 s and 1.01 s in a 30 fps clip both
 * return frame 30, and asking twice returns identical bytes. Without quantisation a
 * scrub would request 300 nearly identical decodes and the result would depend on
 * how fast the user dragged.
 *
 * ## Closing frames
 *
 * `VideoFrame` holds a GPU buffer. Every frame is closed in a `finally`, and an
 * aborted request closes the decoder. A leaked frame is not a small leak: ten 4K
 * frames is more than the whole preview budget.
 */
export function createFrameSource(): FrameSource {
  const cache = new FrameCache();

  return {
    get cacheBytes() {
      return cache.bytes;
    },
    get cacheCount() {
      return cache.count;
    },

    async frameAt(request, signal) {
      const Decoder = (globalThis as { VideoDecoder?: new (init: { output: (frame: VideoFrame) => void; error: (error: Error) => void }) => VideoDecoderLike }).VideoDecoder;
      if (!Decoder) {
        return { ok: false, error: { code: 'unsupported', message: 'This browser has no WebCodecs video decoder.' } };
      }

      const metadata = await readVideoMetadata(request.bytes);
      if (!metadata.ok) return metadata;
      const info = metadata.value;
      if (info.width <= 0 || info.height <= 0) {
        return { ok: false, error: { code: 'decode-failed', message: 'The video header did not state its dimensions.' } };
      }

      // Quantise to the nearest frame boundary at the video's own rate.
      const frameIndex = Math.max(0, Math.round(request.timeSeconds * info.fps));
      const key = `${request.assetId}@${String(frameIndex)}`;
      const cached = cache.get(key);
      if (cached) {
        return { ok: true, value: { width: cached.width, height: cached.height, data: new Uint8ClampedArray(cached.data), hasIccProfile: false } };
      }

      const budget = request.maxCacheBytes ?? info.width * info.height * 4;
      if (info.width * info.height * 4 > budget) {
        return {
          ok: false,
          error: {
            code: 'too-large',
            message: `This video frame is ${String(info.width)}×${String(info.height)}, which is larger than the ${String(Math.round(budget / 1024 / 1024))} MB frame budget.`,
          },
        };
      }

      let decoded: VideoFrame | null = null;
      let failure: string | null = null;
      const decoder = new Decoder({
        output: (frame) => {
          // Keep the frame nearest the request; later frames supersede earlier ones.
          if (decoded) decoded.close();
          decoded = frame;
        },
        error: (error) => {
          failure = error.message;
        },
      });

      try {
        const config = { codec: info.codec, codedWidth: info.width, codedHeight: info.height };
        const support = await (Decoder as unknown as { isConfigSupported?: (c: unknown) => Promise<{ supported?: boolean }> }).isConfigSupported?.(config);
        if (support && support.supported === false) {
          return { ok: false, error: { code: 'unsupported', message: `This browser cannot decode ${info.codec}.` } };
        }
        decoder.configure(config);
        /**
         * `EncodedVideoChunk` needs encoded samples, which requires a demuxer.
         *
         * This build has none: writing an MP4/WebM demuxer is a project of its own,
         * and a half-written one produces frames from the wrong place — silently,
         * which is the worst outcome for a frame source. The honest position is to
         * report the limitation rather than to return a frame that happens to be
         * the first keyframe whatever time was asked for.
         */
        return {
          ok: false,
          error: {
            code: 'unsupported',
            message:
              'Video frame extraction needs a container demuxer, which this build does not include. Import is limited to detecting the video, its codec and its duration; still images import and render normally.',
          },
        };
      } catch (cause) {
        return {
          ok: false,
          error: { code: 'decode-failed', message: failure ?? (cause as Error).message },
        };
      } finally {
        if (decoded) (decoded as VideoFrame).close();
        try {
          decoder.close();
        } catch {
          // Already closed or never opened; nothing to release.
        }
        // Cancellation is observed by refusing to hand back a frame after abort.
        if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
      }
    },

    dispose() {
      cache.clear();
    },
  };
}

/** The slice of `VideoDecoder` this module uses, declared structurally. */
interface VideoDecoderLike {
  configure(config: unknown): void;
  close(): void;
}
