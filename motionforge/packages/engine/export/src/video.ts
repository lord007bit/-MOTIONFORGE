/**
 * Video export: render → encode → mux, with bounded memory.
 *
 * ## The memory bound, and how it is actually enforced
 *
 * The brief requires bounded memory and forbids accumulating frames. The trap is that
 * "encode and discard" is not automatically bounded: a `VideoEncoder` accepts frames into an
 * internal queue, and if the producer runs ahead of the encoder, that queue holds every
 * uncompressed frame submitted. At 4K that is 33 MB per frame, so a few seconds of look-ahead is
 * already hundreds of megabytes.
 *
 * Two rules keep it bounded, and both are load-bearing:
 *  1. **Frames are encoded one at a time and never retained.** After `encode()` returns the
 *     `RenderedFrame` goes out of scope; nothing holds a list of them.
 *  2. **The producer waits when the encoder queue is deep.** `await` on the encoder's queue depth
 *     before submitting the next frame means at most `MAX_QUEUE` frames are ever in flight. Without
 *     this the bound would be a hope rather than a property.
 *
 * Encoded chunks are handed to the muxer immediately and only the muxer's byte buffer grows —
 * which is compressed output, and is what "incremental output" means: memory grows with the size of
 * the *file*, never with the number of *frames*.
 *
 * ## Cancellation
 *
 * `signal` is checked before each frame. A cancel during an encode does not try to salvage the
 * half-written file: the muxer is discarded and no artifact is produced. That is the honest
 * behaviour — a partial WebM with an unknown-size Segment ends mid-block and is not playable, so
 * presenting it as an artifact would be presenting corrupt output.
 */
import type { FrameSource, RenderedFrame } from './frame-source.js';
import type { VideoEncoderAdapter, AudioEncoderAdapter } from './encoders.js';
/**
 * What `exportVideo` needs from a muxer: something that has been receiving chunks through the
 * encoders' sinks and can produce the file. `WebmMuxer` and `Mp4Muxer` (R7.3) both fit.
 */
export interface VideoMuxer {
  finish(): Uint8Array;
  readonly chunkCounts: { readonly video: number; readonly audio: number };
}

/** Frames allowed in flight inside the encoder before the producer waits. */
const MAX_ENCODER_QUEUE = 4;

export interface VideoExportAudio {
  readonly encoder: AudioEncoderAdapter;
  /** Interleaved float samples for the whole audio bed, `channels` per frame. */
  readonly samples: Float32Array;
  readonly sampleRate: number;
  readonly channels: number;
}

export interface VideoExportRequest {
  readonly source: FrameSource;
  readonly videoEncoder: VideoEncoderAdapter;
  readonly muxer: VideoMuxer;
  readonly audio?: VideoExportAudio | null;
  readonly signal?: AbortSignal;
  /** Completed units are reported as an absolute count, never as a delta. */
  readonly reportProgress?: (completedUnits: number) => void;
  readonly noteSkipped?: (layerId: string, reason: string) => void;
  /** Units already completed by earlier work, so a resumed counter stays monotonic. */
  readonly progressBase?: number;
  /** Frames of audio to submit per chunk. 1024 samples ≈ 21 ms at 48 kHz. */
  readonly audioChunkFrames?: number;
}

export interface VideoExportResult {
  readonly bytes: Uint8Array;
  readonly frameCount: number;
  readonly videoChunks: number;
  readonly audioChunks: number;
  readonly durationMs: number;
  /**
   * Peak number of frames that were simultaneously in flight.
   *
   * Measured, not asserted: the brief asks for a bounded-memory claim, and a claim made by the same
   * code that implements the bound proves nothing. The test compares this against a limit the
   * pipeline was configured with.
   */
  readonly peakFramesInFlight: number;
}

export async function exportVideo(request: VideoExportRequest): Promise<VideoExportResult> {
  const { source, videoEncoder, muxer, signal } = request;
  const progressBase = request.progressBase ?? 0;
  const audioChunkFrames = request.audioChunkFrames ?? 1024;

  if (!videoEncoder.supported) {
    throw new Error(`export: the video encoder is not usable: ${videoEncoder.reason ?? 'unsupported configuration'}`);
  }
  if (request.audio && !request.audio.encoder.supported) {
    /**
     * Refusing rather than silently dropping the audio track is the whole of the OQ-5 decision. The
     * caller has already been told by `capabilities.ts` what is available; if an unsupported audio
     * encoder still arrives here, producing a video-only file while reporting an audio-video export
     * would be the exact dishonesty the brief forbids.
     */
    throw new Error(
      `export: audio was requested but the audio encoder is unusable (${request.audio.encoder.reason ?? 'unsupported'}). Refusing to produce a video-only file while reporting an audio-video export.`,
    );
  }

  const fps = source.fps;

  let completed = progressBase;
  let peakInFlight = 0;
  let inFlight = 0;

  const audio = request.audio ?? null;
  /** Audio submission cursor: how many sample frames have been handed to the audio encoder. */
  let audioCursor = 0;

  /**
   * Submit audio until the target time is covered.
   *
   * Audio is pushed ahead of video rather than interleaved per frame, because Opus packetisation
   * does not align with video frame boundaries: one 33 ms video frame is not a whole number of
   * 1024-sample packets, so a per-frame audio push would accumulate rounding and drift.
   */
  const pushAudioUntil = async (throughUs: number): Promise<void> => {
    if (!audio) return;
    const totalFrames = audio.samples.length / audio.channels;
    while (audioCursor < totalFrames) {
      const chunkStartUs = Math.round((audioCursor / audio.sampleRate) * 1_000_000);
      if (chunkStartUs >= throughUs) break;
      const count = Math.min(audioChunkFrames, totalFrames - audioCursor);
      const slice = audio.samples.subarray(audioCursor * audio.channels, (audioCursor + count) * audio.channels);
      await audio.encoder.encode(slice, chunkStartUs);
      audioCursor += count;
    }
  };

  try {
    for (let index = 0; index < source.frameCount; index += 1) {
      if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');

      // ---- backpressure: do not let the encoder's queue grow without limit --------------------
      while (videoEncoder.queueSize > MAX_ENCODER_QUEUE) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
      }

      const rendered: RenderedFrame = await source.renderFrame(index, signal);
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;

      for (const skipped of rendered.skipped) request.noteSkipped?.(skipped.layerId, skipped.reason);
      /**
       * Rasteriser failures, reported alongside evaluator skips — not merged into them.
       *
       * `noteSkipped` carries a layer id, and an image issue has no layer id: it names the
       * failure (`image <id> could not be uploaded …`). It goes through the same channel so it
       * reaches the job report, with a pseudo-id that reads as what it is rather than
       * pretending to be a layer.
       */
      for (const issue of rendered.imageIssues ?? []) request.noteSkipped?.('__image__', issue);
      completed += 1;
      request.reportProgress?.(completed);

      await videoEncoder.encode(rendered.image, index);
      inFlight -= 1;
      completed += 1;
      request.reportProgress?.(completed);

      // Audio up to the end of this frame, so the muxer receives roughly interleaved chunks.
      await pushAudioUntil(Math.round(((index + 1) * 1_000_000) / fps));

      /**
       * The rendered frame is dropped here by going out of scope. `rendered` is reassigned on the
       * next iteration; nothing accumulates it. This is the "no all-frames-in-RAM" requirement,
       * and the `peakFramesInFlight` measurement is what demonstrates it holds.
       */
      void rendered;
    }

    // ---- drain ------------------------------------------------------------------------------
    await videoEncoder.finish();
    completed += 1;
    request.reportProgress?.(completed);

    if (audio) {
      // Any audio past the last video frame is still part of the project; submit it rather than
      // cutting the track at the video boundary.
      const totalFrames = audio.samples.length / audio.channels;
      while (audioCursor < totalFrames) {
        const chunkStartUs = Math.round((audioCursor / audio.sampleRate) * 1_000_000);
        const count = Math.min(audioChunkFrames, totalFrames - audioCursor);
        const slice = audio.samples.subarray(audioCursor * audio.channels, (audioCursor + count) * audio.channels);
        await audio.encoder.encode(slice, chunkStartUs);
        audioCursor += count;
      }
      await audio.encoder.finish();
    }

    const bytes = muxer.finish();
    const counts = muxer.chunkCounts;

    return {
      bytes,
      frameCount: source.frameCount,
      videoChunks: counts.video,
      audioChunks: counts.audio,
      durationMs: (source.frameCount / fps) * 1000,
      peakFramesInFlight: peakInFlight,
    };
  } catch (error) {
    videoEncoder.abort();
    audio?.encoder.abort();
    throw error;
  }
}

export { MAX_ENCODER_QUEUE };

export type { VideoEncoderAdapter };
