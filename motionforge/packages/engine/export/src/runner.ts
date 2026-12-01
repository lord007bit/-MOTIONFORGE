/**
 * The job runner: turns one `ExportJob` into a verified artifact, or a specific failure.
 *
 * This is the only module that knows about *all* the layers, and it is intentionally thin. It
 * chooses a path by export kind, calls the layer that does the work, and converts the result into
 * a `JobOutcome`. Anything that looks like a decision about pixels belongs below it; anything that
 * looks like a decision about *whether the result is acceptable* belongs in `verify.ts`.
 */
import { FileDeliveryError } from './render-queue.js';
import type { ExportJob, ExportSettings, JobFailure } from './jobs.js';
import type { JobOutcome, RunContext } from './render-queue.js';
import type { FrameSource, RenderedFrame, RgbaImage } from './frame-source.js';
import type { ImageEncoder } from './still.js';
import { exportStill, sequenceFileName } from './still.js';
import { WebmMuxer } from './webm.js';
import { createVideoEncoder, createAudioEncoder, type VideoEncoderAdapter } from './encoders.js';
import { exportVideo } from './video.js';
import { verifyVideo } from './verify.js';
import { videoCodecString } from './capabilities.js';
import { digest } from './verify.js';

export interface RunnerServices {
  /** Build a frame source for the job. Supplied by the app, which owns document loading. */
  readonly createSource: (settings: ExportSettings, signal: AbortSignal) => Promise<FrameSource>;
  /** PNG/JPEG encoder. Injected so the runner is testable outside a browser. */
  readonly imageEncoder: ImageEncoder;
  /** Re-decode a still, for its verification step. Optional — the report says so when absent. */
  readonly decodeImage?: (bytes: Uint8Array) => Promise<RgbaImage>;
  /**
   * Decoder for the video verification step. A factory because a decoder cannot be reused across
   * codecs and is stateful within one.
   */
  readonly createVideoDecoder?: (config: { codec: string; width: number; height: number }) => {
    decodeFrame: (chunk: { data: Uint8Array; isKey: boolean }, index: number) => Promise<RgbaImage | null>;
    /**
     * Drain frames the decoder is holding. **Required**, not optional: without it the final sampled
     * frame can wait forever on a frame the decoder never emits, which hung a real export at
     * "Exporting — 100%" with no file and no failure.
     */
    flush: () => Promise<void>;
    close: () => void;
  };
  /** Frames per second of the *source*, used to recompute an expected duration in the verifier. */
  readonly rendererName?: string;
  /**
   * Audio bed for video export, in interleaved float samples.
   *
   * `null` means the composition has no audio, which is a different thing from "audio was requested
   * but could not be encoded" — the latter is a failure, the former is a video-only export that was
   * always going to be video-only.
   */
  readonly resolveAudio?: (
    settings: ExportSettings,
    source: FrameSource,
    signal: AbortSignal,
  ) => Promise<{ samples: Float32Array; sampleRate: number; channels: number } | null>;
}

/**
 * Race a promise against a deadline.
 *
 * Used only on the decoder drain, where the alternative to giving up is a job that can never be
 * completed, cancelled *or* failed — the worst of the three states, because the operator has no
 * information and no action.
 */
async function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(message));
        }, ms);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

const fail = (code: JobFailure['code'], message: string, frame?: number): JobOutcome => ({
  ok: false,
  failure: { code, message, ...(frame === undefined ? {} : { frame }) },
});

/**
 * Build a `JobRunner` for the render queue.
 *
 * Each branch is separate rather than parameterised into one general path, because stills, sequences
 * and videos have genuinely different verification: a still is one image compared to itself, a
 * sequence is N images whose *count* and *naming* matter, and a video is a container whose timing
 * and audio must be inspected. A single generalised path would have to disable most of its checks
 * per kind, which is how a verifier becomes decorative.
 */
export function createJobRunner(services: RunnerServices): (job: ExportJob, context: RunContext) => Promise<JobOutcome> {
  return async (job, context) => {
    const { settings } = job;
    const { signal } = context;
    let source: FrameSource | null = null;
    /**
     * Held in an object rather than a bare `let`.
     *
     * The decoder is created three call frames down and handed back through a callback, which
     * TypeScript's control-flow analysis cannot see — with a bare `let` the variable narrows to
     * `never` at the `finally` that has to close it.
     */
    const held: { decoder: ReturnType<NonNullable<RunnerServices['createVideoDecoder']>> | null } = { decoder: null };

    try {
      source = await services.createSource(settings, signal);
      if (source.frameCount === 0) {
        return fail('evaluate-failed', 'the composition produced no frames to export (it may be empty, or the project may have no composition)');
      }

      context.setProvenance({
        renderer: services.rendererName ?? 'unknown renderer',
        encoder: descriptionOf(settings),
        documentSignature: `${String(source.width)}x${String(source.height)}@${source.fps.toFixed(3)}/${String(source.frameCount)}f`,
      });

      switch (settings.kind) {
        case 'still':
          return await runStill(settings, source, services, context);
        case 'sequence':
          return await runSequence(settings, source, services, context);
        case 'video': {
          /**
           * The decoder created inside `runVideo` is handed back here so this scope's `finally`
           * can close it. It is assigned through a callback rather than returned because a
           * verification failure must still close the decoder — returning early would skip it, and
           * a leaked `VideoDecoder` holds its hardware context for the life of the page.
           */
          const result = await runVideo(settings, source, services, context, signal, (decoder) => {
            held.decoder = decoder;
          });
          return result;
        }
        default:
          return fail('internal', `unknown export kind ${String(settings.kind)}`);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof FileDeliveryError) return fail('io-failed', message);
      /**
       * The failure code is inferred from the message rather than carried as a typed error. That is
       * a compromise: threading a code through every `throw` in five modules would be cleaner, but
       * the codes exist to tell the operator *which stage* failed, and the stage names the layer.
       */
      const code: JobFailure['code'] = /encod|VideoEncoder|AudioEncoder/i.test(message)
        ? 'encode-failed'
        : /evaluat/i.test(message)
          ? 'evaluate-failed'
          : /mux|WebM|EBML/i.test(message)
            ? 'mux-failed'
            : /verif/i.test(message)
              ? 'verification-failed'
              : 'render-failed';
      return fail(code, message);
    } finally {
      held.decoder?.close();
      source?.dispose();
    }
  };
}

function descriptionOf(settings: ExportSettings): string {
  if (settings.kind === 'video') {
    return `${settings.videoCodec ?? 'vp9'}${settings.audioCodec ? `+${settings.audioCodec}` : ' (video only)'}`;
  }
  return settings.format;
}

/**
 * Report every way a frame failed to be drawn in full.
 *
 * Two channels, deliberately distinct:
 *
 * - **`skipped`** — content the *evaluator* refused, because this build does not support it
 *   (a 3-D layer with no renderer supplied, text with a missing font). Each entry names a layer.
 * - **`imageIssues`** — content the *rasteriser* attempt and failed (an image whose texture
 *   upload was rejected). These are failures, not refusals, and they carry no layer id.
 *
 * Both must reach the operator, which is the whole point: before Correction Stage 1 the still
 * path reported neither, and the GPU executor's `imageIssues` had no reader at all, so two
 * different failure modes were both invisible in an export that said `Done`.
 *
 * `weight` spreads a per-frame count across a multi-frame report so one bad frame in 300 does
 * not read as 300 bad frames.
 */
function reportFrameOmissions(
  frame: { readonly skipped: RenderedFrame['skipped']; readonly imageIssues?: readonly string[] },
  context: RunContext,
  weight: number,
): void {
  for (const skipped of frame.skipped) context.noteSkipped(skipped.layerId, skipped.reason, weight);
  for (const issue of frame.imageIssues ?? []) context.noteSkipped('__image__', issue, weight);
}

async function runStill(
  settings: ExportSettings,
  source: FrameSource,
  services: RunnerServices,
  context: RunContext,
): Promise<JobOutcome> {
  const frame = await source.renderFrame(0, context.signal);
  /**
   * Report layers that contributed nothing **before** writing the file.
   *
   * The sequence and video paths already did this; the still path did not, which made a still the
   * one export kind that could silently omit content. Measured: a composition with one 3D layer
   * exported a 1920×1080 PNG containing exactly one colour and the queue said `Done`.
   *
   * A still is the export an operator is most likely to look at directly, so it is the worst place
   * to lose a layer quietly.
   */
  reportFrameOmissions(frame, context, frame.skipped.length || 1);
  context.reportProgress(1);

  const stem = sequenceFileName(`still-${settings.compositionId}-${String(frame.compositionFrame).padStart(4, '0')}`, 0, 1);
  const result = await exportStill(
    {
      image: frame.image,
      format: settings.format === 'jpeg' ? 'jpeg' : 'png',
      quality: settings.quality ?? 0.92,
      fileNameStem: stem,
    },
    services.imageEncoder,
    services.decodeImage,
  );
  context.reportProgress(2);

  if (result.verification.checked && !result.verification.ok) {
    return fail('verification-failed', `the exported still did not survive verification: ${result.verification.reason}`);
  }
  if (!result.verification.checked) {
    /**
     * An unverified still is not a failure — but it must not be reported as verified either. The
     * artifact records what was actually established, and the caller's report shows the skip.
     */
    context.noteSkipped('__export__', `still verification was skipped: ${result.verification.reason}`, 1);
  }

  context.addArtifact({
    fileName: result.fileName,
    mimeType: result.mimeType,
    byteLength: result.bytes.byteLength,
    digest: digest(result.bytes),
  });
  context.deliverFile({ fileName: result.fileName, mimeType: result.mimeType, bytes: result.bytes });
  return { ok: true };
}

async function runSequence(
  settings: ExportSettings,
  source: FrameSource,
  services: RunnerServices,
  context: RunContext,
): Promise<JobOutcome> {
  const stem = `sequence-${settings.compositionId}`;
  let completed = 0;
  let encoded = 0;

  for (let index = 0; index < source.frameCount; index += 1) {
    if (context.signal.aborted) throw new DOMException('Export cancelled', 'AbortError');

    const frame = await source.renderFrame(index, context.signal);
    reportFrameOmissions(frame, context, 1);
    completed += 1;
    context.reportProgress(completed);

    /**
     * Each frame is encoded and released immediately. A sequence is where "no all-frames-in-RAM"
     * is most tempting to violate — collecting the encoded images to hand them to a ZIP writer all
     * at once is the obvious implementation, and on a 300-frame 4K sequence it is 9 GB.
     */
    const result = await exportStill(
      {
        image: frame.image,
        format: settings.format === 'jpeg' ? 'jpeg' : 'png',
        quality: settings.quality ?? 0.92,
        /**
         * Named by composition frame, not by position in the range (R4.5): a work-area export of
         * frames 120–149 writes `…-0120.png` to `…-0149.png`, so the files line up with the
         * timeline and with a full export of the same composition. For a range starting at 0 the
         * two are the same.
         */
        fileNameStem: sequenceFileName(stem, frame.compositionFrame, settings.startFrame + source.frameCount),
      },
      services.imageEncoder,
      services.decodeImage,
    );
    completed += 1;
    context.reportProgress(completed);

    if (result.verification.checked && !result.verification.ok) {
      return fail('verification-failed', `frame ${String(index)} did not survive verification: ${result.verification.reason}`, index);
    }

    context.addArtifact({
      fileName: result.fileName,
      mimeType: result.mimeType,
      byteLength: result.bytes.byteLength,
      digest: digest(result.bytes),
    });
    /**
     * Delivered one frame at a time, as it is encoded.
     *
     * A sequence export is exactly where buffering the output is most tempting and most wrong: three
     * hundred 4K PNGs is gigabytes. Handing each file to the sink as it exists means the sink may
     * write it and forget it, and the peak stays at one frame.
     */
    context.deliverFile({ fileName: result.fileName, mimeType: result.mimeType, bytes: result.bytes });
    encoded += 1;
  }

  if (encoded !== source.frameCount) {
    return fail('verification-failed', `${String(encoded)} images were written for a ${String(source.frameCount)}-frame sequence`);
  }
  return { ok: true };
}

async function runVideo(
  settings: ExportSettings,
  source: FrameSource,
  services: RunnerServices,
  context: RunContext,
  signal: AbortSignal,
  registerDecoder: (decoder: NonNullable<ReturnType<NonNullable<RunnerServices['createVideoDecoder']>>>) => void,
): Promise<JobOutcome> {
  const codec = settings.videoCodec ?? 'vp9';
  const bitrate = settings.videoBitrate ?? 8_000_000;

  // ---- audio resolution, before any encoding ---------------------------------------------------
  const audioBed = settings.audioCodec && services.resolveAudio ? await services.resolveAudio(settings, source, signal) : null;
  /**
   * `audioRequested` is true when the *settings* asked for audio, which is not the same as the
   * composition having an audio bed. If audio was requested and there is nothing to encode, the job
   * fails rather than quietly producing a video-only file: the operator asked for an audio-video
   * export and would otherwise receive a silent one labelled as having audio.
   */
  const audioRequested = settings.audioCodec != null;
  if (audioRequested && !audioBed) {
    return fail(
      'unsupported-configuration',
      'audio was requested but the composition has no audio bed to encode. Export video-only, or add audio to the composition.',
    );
  }

  const muxer = new WebmMuxer({
    video: {
      codec: codec,
      width: source.width,
      height: source.height,
      frameDurationNs: Math.round(1_000_000_000 / source.fps),
    },
    audio: audioBed
      ? {
          codec: 'opus',
          sampleRate: audioBed.sampleRate,
          channels: audioBed.channels,
          /**
           * Filled in below, after the audio encoder has produced its metadata. The muxer reads this
           * when it writes Tracks, which happens on the first chunk — and audio chunks are only
           * produced after `encode()` has been called, by which point `description` is set.
           */
          codecPrivate: null,
        }
      : null,
    durationMs: (source.frameCount / source.fps) * 1000,
  });

  const videoEncoder: VideoEncoderAdapter = await createVideoEncoder({
    codec: videoCodecString(codec),
    width: source.width,
    height: source.height,
    bitrate,
    framerate: source.fps,
    keyframeInterval: Math.max(1, Math.round(source.fps * 2)),
    sink: (chunk) => {
      muxer.addVideoChunk(chunk);
    },
  });

  if (!videoEncoder.supported) {
    return fail('unsupported-configuration', videoEncoder.reason ?? `the browser cannot encode ${codec} at this size`);
  }

  let audioEncoder: Awaited<ReturnType<typeof createAudioEncoder>> | null = null;
  if (audioBed && settings.audioCodec) {
    audioEncoder = await createAudioEncoder({
      codec: 'opus',
      sampleRate: audioBed.sampleRate,
      channels: audioBed.channels,
      bitrate: settings.audioBitrate ?? 128_000,
      sink: (chunk) => {
        /*
         * The first audio chunk is when `decoderConfig.description` becomes available. The muxer's
         * Tracks element is written on the first *video* chunk's cluster, which may already have
         * happened — so the codec private data is patched in through the muxer's audio config
         * accessor rather than being available at construction time.
         */
        muxer.setAudioCodecPrivate(audioEncoder?.description ?? null);
        muxer.addAudioChunk(chunk);
      },
    });
    if (!audioEncoder.supported) {
      /**
       * The OQ-5 decision: the browser cannot encode the requested audio. Report it and offer the
       * supported alternative — do not produce a silent file and call it an audio export.
       */
      return fail(
        'unsupported-configuration',
        `audio encoding was requested but is unavailable in this browser (${audioEncoder.reason ?? 'unsupported'}). Export video-only, or use a browser with an Opus encoder.`,
      );
    }
  }

  const result = await exportVideo({
    source,
    videoEncoder,
    muxer,
    audio: audioBed && audioEncoder ? { encoder: audioEncoder, samples: audioBed.samples, sampleRate: audioBed.sampleRate, channels: audioBed.channels } : null,
    signal,
    reportProgress: (units) => {
      context.reportProgress(units);
    },
    noteSkipped: (layerId, reason) => {
      context.noteSkipped(layerId, reason, 1);
    },
    ...(settings.kind === 'video' ? {} : {}),
  });

  // ---- verification ---------------------------------------------------------------------------
  let decoder: ReturnType<NonNullable<RunnerServices['createVideoDecoder']>> | null = null;
  if (services.createVideoDecoder) {
    decoder = services.createVideoDecoder({ codec: videoCodecString(codec), width: source.width, height: source.height });
    registerDecoder(decoder);
  }

  /**
   * Sampled frames: first, middle, last. Three is deliberate. The first catches a broken keyframe,
   * the last catches a truncated tail, and the middle catches an encoder that stopped producing
   * real content after a few frames. Sampling more would cost decoding time without finding a class
   * of defect these three cannot.
   */
  const lastIndex = Math.max(0, Math.floor(source.frameCount * 0.5));
  const sampleFrames = [...new Set([0, lastIndex, source.frameCount - 1])].filter((i) => i >= 0 && i < source.frameCount);

  /** Re-render a sampled frame to compare against. Deterministic, so it must match. */
  const references = new Map<number, RgbaImage>();
  if (decoder) {
    for (const index of sampleFrames) {
      const frame = await source.renderFrame(index, signal);
      references.set(index, frame.image);
    }
  }

  const report = await verifyVideo(
    result.bytes,
    {
      frameCount: source.frameCount,
      fps: source.fps,
      width: source.width,
      height: source.height,
      expectAudio: audioRequested,
      videoCodecId: codecIdFor(codec),
      ...(audioRequested ? { audioCodecId: 'A_OPUS' } : {}),
      sampleFrames,
    },
    decoder ? (chunk, index) => decoder!.decodeFrame(chunk, index) : undefined,
    references.size > 0
      ? async (decoded, index) => {
          const reference = references.get(index);
          if (!reference) return null;
          return {
            meanAbsError: meanAbsError(reference, decoded),
            referenceWidth: reference.width,
            referenceHeight: reference.height,
          };
        }
      : undefined,
    /**
     * Bound the flush as well as performing it. `flush()` on a decoder that has wedged produces no
     * output at all, and a verification step is not allowed to be the thing that makes an export
     * unkillable: if the drain does not complete, the frame samples are reported missing and the
     * job finishes with a stated reason.
     */
    decoder
      ? async () => {
          await withTimeout(decoder!.flush(), 20_000, 'the video decoder did not flush within 20 s');
        }
      : undefined,
  );

  if (!report.ok) {
    const failed = report.checks.filter((c) => c.status === 'fail');
    return fail(
      'verification-failed',
      `the produced file did not pass verification: ${failed.map((c) => `${c.name} — ${c.detail}`).join('; ')}`,
    );
  }

  const videoFileName = `export-${settings.compositionId}-${String(source.frameCount)}f.webm`;
  context.addArtifact({
    fileName: videoFileName,
    mimeType: 'video/webm',
    byteLength: result.bytes.byteLength,
    digest: digest(result.bytes),
  });
  context.deliverFile({ fileName: videoFileName, mimeType: 'video/webm', bytes: result.bytes });

  /**
   * The verification report is attached to the job as a pseudo-skipped entry when checks were
   * skipped, so an operator reading the queue sees "pixels were not compared" rather than assuming
   * everything was checked.
   */
  for (const check of report.checks) {
    if (check.status === 'skip') context.noteSkipped('__export__', `${check.name}: ${check.detail}`, 1);
  }

  return { ok: true };
}

function codecIdFor(codec: 'vp8' | 'vp9' | 'av1'): string {
  switch (codec) {
    case 'vp8':
      return 'V_VP8';
    case 'vp9':
      return 'V_VP9';
    case 'av1':
      return 'V_AV1';
    default:
      return 'V_VP9';
  }
}

function meanAbsError(a: RgbaImage, b: RgbaImage): number {
  if (a.width !== b.width || a.height !== b.height) return Number.POSITIVE_INFINITY;
  let total = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    total += Math.abs(a.data[i]! - b.data[i]!);
    total += Math.abs(a.data[i + 1]! - b.data[i + 1]!);
    total += Math.abs(a.data[i + 2]! - b.data[i + 2]!);
  }
  return total / ((a.width * a.height) * 3);
}
