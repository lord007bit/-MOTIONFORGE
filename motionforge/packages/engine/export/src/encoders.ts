/**
 * Encoder adapters.
 *
 * ## Why WebCodecs does not appear anywhere else
 *
 * `VideoEncoder`, `AudioEncoder` and `EncodedVideoChunk` are browser APIs with browser-specific
 * behaviour: `output` may be called synchronously or on a later task, `close()` throws if the
 * encoder already errored, `flush()` can reject with the encoder's terminal error, and
 * `isConfigSupported` sometimes throws instead of answering. The architecture brief requires
 * WebCodecs to stay behind adapters so the pipeline above this file deals in a small, testable
 * contract instead of in those quirks.
 *
 * ## The contract
 *
 * Push frames in order; chunks come back through a sink as they are produced. The adapter never
 * buffers the whole export: `encodeQueueSize` is exposed so the caller can apply backpressure, and
 * a sink that returns a promise is awaited, which makes the encoder's own queue the only buffer in
 * the system.
 *
 * ## Backpressure is not optional here
 *
 * An encoder fed frames faster than it can encode grows an unbounded internal queue, and the
 * process holds every uncompressed frame it was handed until the encoder catches up. On a 4K
 * export that is 33 MB per frame. `await sink()` inside `output` is what keeps the pipeline
 * bounded: a slow muxer or a slow disk slows the encoder instead of filling memory.
 */

import { BT709_LIMITED, rgbaToI420Bt709 } from './colour-convert.js';

export interface EncodedChunkSink {
  (chunk: {
    readonly timestampUs: number;
    readonly durationUs: number;
    readonly data: Uint8Array;
    readonly isKey: boolean;
    /**
     * The encoder's `decoderConfig.description`, on the first chunk that carries one (R7.3): an
     * `avcC` for H.264 in `avc` format, an `OpusHead` for Opus. The MP4 muxer needs it before it
     * can describe the track; the WebM muxer ignores it.
     */
    readonly description?: Uint8Array | null;
  }): void | Promise<void>;
}

export interface VideoEncoderAdapterOptions {
  readonly codec: string;
  readonly width: number;
  readonly height: number;
  readonly bitrate: number;
  readonly framerate: number;
  /** Force a keyframe every N frames. 0 disables periodic keyframes. */
  readonly keyframeInterval?: number;
  /**
   * H.264 only: `avc` (length-prefixed NAL units plus an `avcC` description, what MP4 stores) or
   * `annexb` (start codes). Defaults to `avc`, because the only container that carries H.264 here
   * is MP4.
   */
  readonly avcFormat?: 'avc' | 'annexb';
  readonly sink: EncodedChunkSink;
}

export interface VideoEncoderAdapter {
  /** Whether this browser can construct the encoder with the given configuration. */
  readonly supported: boolean;
  readonly reason: string | null;
  /** The codec's private data from `decoderConfig.description`, needed by some muxers. */
  readonly description: Uint8Array | null;
  /** Encode one frame. Resolves when the sink has taken the produced chunk(s), if any. */
  encode(image: { readonly width: number; readonly height: number; readonly data: Uint8ClampedArray }, frameIndex: number): Promise<void>;
  /** Flush and close. Resolves when every pending chunk has reached the sink. */
  finish(): Promise<void>;
  /** Abandon without flushing. Safe to call after an error. */
  abort(): void;
  /** Encoder queue depth, for backpressure decisions and progress reporting. */
  readonly queueSize: number;
  readonly chunksProduced: number;
}

/**
 * Convert RGBA8 to the `VideoFrame` the encoder wants.
 *
 * Done per frame rather than through a canvas: an `OffscreenCanvas` round-trip would add a GPU
 * upload and a readback per frame on exactly the path that is already the bottleneck, and — more
 * importantly — would make the pixels depend on the canvas's colour management rather than on what
 * the renderer produced.
 */
function toVideoFrame(image: { readonly width: number; readonly height: number; readonly data: Uint8ClampedArray }, timestampUs: number, durationUs: number): VideoFrame {
  /**
   * I420 converted here with BT.709 and tagged as such, never `RGBA` (BUG-18): the browser's own
   * RGBA conversion uses BT.601 while every decoder reads the stream as BT.709, which shifted every
   * saturated colour in every export. See `colour-convert.ts`. The planes are a fresh buffer, so
   * the frame may retain it.
   */
  const planes = rgbaToI420Bt709(image.data, image.width, image.height);
  return new VideoFrame(planes.data as unknown as AllowSharedBufferSource, {
    format: 'I420',
    codedWidth: image.width,
    codedHeight: image.height,
    timestamp: timestampUs,
    duration: durationUs,
    colorSpace: { ...BT709_LIMITED },
    layout: [
      { offset: 0, stride: planes.width },
      { offset: planes.width * planes.height, stride: planes.chromaWidth },
      { offset: planes.width * planes.height + planes.chromaWidth * planes.chromaHeight, stride: planes.chromaWidth },
    ],
  });
}

export async function createVideoEncoder(options: VideoEncoderAdapterOptions): Promise<VideoEncoderAdapter> {
  const Encoder = (globalThis as { VideoEncoder?: typeof VideoEncoder }).VideoEncoder;
  if (!Encoder) {
    return unavailable('VideoEncoder is not available in this browser.');
  }

  /**
   * Capability is checked here as well as in `capabilities.ts`. That is not redundant: this
   * function is the last place before bytes are produced, and an export that starts and fails at
   * frame 1 leaves a half-written file and a confused operator. The check is cheap and it is the
   * only one that guards the actual construction.
   */
  let supported = false;
  let reason: string | null = null;
  try {
    const probe = await Encoder.isConfigSupported({
      codec: options.codec,
      width: options.width,
      height: options.height,
      bitrate: options.bitrate,
      framerate: options.framerate,
    });
    supported = probe.supported === true;
    if (!supported) reason = `The browser reported codec ${options.codec} unsupported at ${String(options.width)}×${String(options.height)}.`;
  } catch (error) {
    supported = false;
    reason = `Probing ${options.codec} threw: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (!supported) return unavailable(reason ?? 'unsupported configuration');

  let description: Uint8Array | null = null;
  let closed = false;
  let chunksProduced = 0;
  /** Rejections from the `error` callback, surfaced at the next await point. */
  let pendingError: Error | null = null;
  /** Serialises sink calls so chunk order matches submission order even if the sink is async. */
  let sinkChain: Promise<void> = Promise.resolve();

  const encoder = new Encoder({
    output: (chunk, metadata) => {
      chunksProduced += 1;
      let fresh: Uint8Array | null = null;
      if (!description && metadata?.decoderConfig?.description) {
        const source = metadata.decoderConfig.description;
        fresh = source instanceof ArrayBuffer
          ? new Uint8Array(source.slice(0))
          : new Uint8Array((source as ArrayBufferView).buffer.slice((source as ArrayBufferView).byteOffset, (source as ArrayBufferView).byteOffset + (source as ArrayBufferView).byteLength));
        description = fresh;
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const payload = {
        timestampUs: chunk.timestamp ?? 0,
        durationUs: chunk.duration ?? 0,
        data,
        isKey: chunk.type === 'key',
        ...(fresh ? { description: fresh } : {}),
      };
      /**
       * Chained rather than awaited: `output` is a callback with no return value, so the only way
       * to make an async sink backpressure the encoder is to keep the promise chain and await it
       * in `encode()`. Sink errors are captured so they surface there rather than being swallowed
       * inside a floating promise.
       */
      sinkChain = sinkChain.then(() => options.sink(payload)).catch((error: unknown) => {
        pendingError = pendingError ?? (error instanceof Error ? error : new Error(String(error)));
      });
    },
    error: (error) => {
      pendingError = pendingError ?? (error instanceof Error ? error : new Error(String(error)));
    },
  });

  encoder.configure({
    codec: options.codec,
    width: options.width,
    height: options.height,
    bitrate: options.bitrate,
    framerate: options.framerate,
    latencyMode: 'quality',
    ...(options.codec.startsWith('avc1') ? { avc: { format: options.avcFormat ?? 'avc' } } : {}),
  });

  const keyframeInterval = options.keyframeInterval ?? 60;

  return {
    supported: true,
    reason: null,
    get description() {
      return description;
    },
    async encode(image, frameIndex) {
      if (closed) throw new Error('export: encoder is closed');
      if (pendingError) throw pendingError;

      const frameDurationUs = Math.round(1_000_000 / options.framerate);
      /**
       * Timestamps are computed from the frame index, never accumulated. Accumulating a rounded
       * per-frame duration drifts: at 30 fps, 33 333 µs per frame is 0.000033 s per frame short,
       * which is 4 ms over an hour of frames — small, but it means the frame time no longer equals
       * `index / fps`, and the verifier's duration comparison would have to account for it.
       */
      const timestampUs = Math.round((frameIndex * 1_000_000) / options.framerate);
      const videoFrame = toVideoFrame(image, timestampUs, frameDurationUs);
      try {
        encoder.encode(videoFrame, {
          keyFrame: keyframeInterval > 0 && frameIndex % keyframeInterval === 0,
        });
      } finally {
        // The frame holds a GPU-backed buffer; not closing it leaks one frame per encode.
        videoFrame.close();
      }
      if (pendingError) throw pendingError;
    },
    async finish() {
      if (closed) return;
      closed = true;
      try {
        await encoder.flush();
      } finally {
        await sinkChain;
        if (!closed) return;
        try {
          encoder.close();
        } catch {
          // `close()` throws when the encoder already errored; the error callback has the reason.
        }
      }
      if (pendingError) throw pendingError;
    },
    abort() {
      closed = true;
      try {
        encoder.close();
      } catch {
        /* already closed or errored */
      }
    },
    get queueSize() {
      return encoder.encodeQueueSize;
    },
    get chunksProduced() {
      return chunksProduced;
    },
  };
}

export interface AudioEncoderAdapterOptions {
  readonly codec: string;
  readonly sampleRate: number;
  readonly channels: number;
  readonly bitrate: number;
  readonly sink: EncodedChunkSink;
}

export interface AudioEncoderAdapter {
  readonly supported: boolean;
  readonly reason: string | null;
  readonly description: Uint8Array | null;
  /** Encode interleaved float samples, `channels` values per frame. */
  encode(samples: Float32Array, timestampUs: number): Promise<void>;
  finish(): Promise<void>;
  abort(): void;
  readonly queueSize: number;
  readonly chunksProduced: number;
}

export async function createAudioEncoder(options: AudioEncoderAdapterOptions): Promise<AudioEncoderAdapter> {
  const Encoder = (globalThis as { AudioEncoder?: typeof AudioEncoder }).AudioEncoder;
  if (!Encoder) {
    return {
      supported: false,
      reason: 'AudioEncoder is not available in this browser.',
      description: null,
      encode: () => Promise.reject(new Error('unsupported')),
      finish: () => Promise.resolve(),
      abort: () => undefined,
      queueSize: 0,
      chunksProduced: 0,
    };
  }

  let supported = false;
  let reason: string | null = null;
  try {
    const probe = await Encoder.isConfigSupported({
      codec: options.codec,
      sampleRate: options.sampleRate,
      numberOfChannels: options.channels,
      bitrate: options.bitrate,
    });
    supported = probe.supported === true;
    if (!supported) reason = `The browser reported audio codec ${options.codec} unsupported.`;
  } catch (error) {
    supported = false;
    reason = `Probing ${options.codec} threw: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (!supported) {
    return {
      supported: false,
      reason: reason ?? 'unsupported audio configuration',
      description: null,
      encode: () => Promise.reject(new Error('unsupported')),
      finish: () => Promise.resolve(),
      abort: () => undefined,
      queueSize: 0,
      chunksProduced: 0,
    };
  }

  let closed = false;
  let chunksProduced = 0;
  let pendingError: Error | null = null;
  /**
   * Opus `OpusHead` in `decoderConfig.description`.
   *
   * Captured from the encoder's own metadata rather than synthesised: the encoder knows its
   * pre-skip and channel mapping, and guessing those produces a track that decodes to slightly
   * wrong pitch or with a click at every chunk boundary.
   */
  let description: Uint8Array | null = null;
  let sinkChain: Promise<void> = Promise.resolve();

  const encoder = new Encoder({
    output: (chunk, metadata) => {
      chunksProduced += 1;
      if (!description && metadata?.decoderConfig?.description) {
        const source = metadata.decoderConfig.description;
        description =
          source instanceof ArrayBuffer
            ? new Uint8Array(source.slice(0))
            : new Uint8Array((source as ArrayBufferView).buffer.slice((source as ArrayBufferView).byteOffset, (source as ArrayBufferView).byteOffset + (source as ArrayBufferView).byteLength));
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const payload = {
        timestampUs: chunk.timestamp ?? 0,
        durationUs: chunk.duration ?? 0,
        data,
        isKey: true,
      };
      sinkChain = sinkChain.then(() => options.sink(payload)).catch((error: unknown) => {
        pendingError = pendingError ?? (error instanceof Error ? error : new Error(String(error)));
      });
    },
    error: (error) => {
      pendingError = pendingError ?? (error instanceof Error ? error : new Error(String(error)));
    },
  });

  encoder.configure({
    codec: options.codec,
    sampleRate: options.sampleRate,
    numberOfChannels: options.channels,
    bitrate: options.bitrate,
  });

  return {
    supported: true,
    reason: null,
    get description() {
      return description;
    },
    async encode(samples, timestampUs) {
      if (closed) throw new Error('export: audio encoder is closed');
      if (pendingError) throw pendingError;
      /**
       * Planar `f32` per channel, which is what `AudioData` expects. The caller supplies
       * interleaved samples (the natural output of a mixer), so they are de-interleaved here — at
       * the boundary, once, rather than asking every producer to agree on a layout.
       */
      const frameCount = samples.length / options.channels;
      const planar = new Float32Array(samples.length);
      for (let channel = 0; channel < options.channels; channel += 1) {
        for (let i = 0; i < frameCount; i += 1) {
          planar[channel * frameCount + i] = samples[i * options.channels + channel] ?? 0;
        }
      }
      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate: options.sampleRate,
        numberOfFrames: frameCount,
        numberOfChannels: options.channels,
        timestamp: timestampUs,
        data: planar,
      });
      try {
        encoder.encode(audioData);
      } finally {
        audioData.close();
      }
      if (pendingError) throw pendingError;
    },
    async finish() {
      if (closed) return;
      closed = true;
      try {
        await encoder.flush();
      } finally {
        await sinkChain;
        try {
          encoder.close();
        } catch {
          /* already closed or errored */
        }
      }
      if (pendingError) throw pendingError;
    },
    abort() {
      closed = true;
      try {
        encoder.close();
      } catch {
        /* already closed or errored */
      }
    },
    get queueSize() {
      return encoder.encodeQueueSize;
    },
    get chunksProduced() {
      return chunksProduced;
    },
  };
}

function unavailable(reason: string): VideoEncoderAdapter {
  return {
    supported: false,
    reason,
    description: null,
    encode: () => Promise.reject(new Error(reason)),
    finish: () => Promise.resolve(),
    abort: () => undefined,
    queueSize: 0,
    chunksProduced: 0,
  };
}
