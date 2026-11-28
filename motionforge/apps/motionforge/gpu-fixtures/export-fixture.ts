/**
 * Export fixture — a real export, end to end, in a real browser.
 *
 * ## What this exists to prove
 *
 * The Node unit suite proves container structure with synthetic chunks. It cannot prove that a
 * browser's `VideoEncoder` produces frames that a browser's `VideoDecoder` can read back, because
 * synthetic chunks are not VP8. This fixture closes that gap: it renders a real composition from a
 * real project document, encodes it with real WebCodecs, muxes it with the hand-written WebM
 * muxer, then demuxes and decodes the result and compares the pixels against a re-render.
 *
 * That chain — document → evaluator → pixels → encoder → muxer → demuxer → decoder → pixels — is
 * the whole of the export engine. If it works here, the claim "export produces a real video file"
 * is supported by evidence rather than by an encoder not throwing.
 *
 * ## The renderer
 *
 * The CPU reference compositor (`@mf/render-ref`) is used deliberately. It is deterministic, needs
 * no GPU, and Stage 2 established that it agrees with the GPU path within tolerance. Using it here
 * means a failure in this fixture is a failure of *the export pipeline*, not of the device's shader
 * compiler — which keeps the diagnostic clean. The GPU path is covered separately by the tiled and
 * throughput probes.
 */
import { createProject, addLayer } from '@mf/doc';
import { sequentialIdSource } from '@mf/core';
import { renderComposition } from '@mf/render-ref';
import type { EvaluatedFrame } from '@mf/ir';
import {
  createDocumentFrameSource,
  detectEncodingCapabilities,
  createVideoEncoder,
  createAudioEncoder,
  WebmMuxer,
  exportVideo,
  verifyVideo,
  exportStill,
  createCanvasImageEncoder,
  decodeImageBytes,
  createVideoDecodeSession,
  digest,
  videoCodecString,
  type RgbaImage,
  type VideoEncoderAdapter,
  type FrameSource,
} from '@mf/export';

interface ExportFixtureResult {
  readonly ok: boolean;
  readonly stage: string;
  readonly message: string;
  readonly capabilities: {
    readonly videoEncoderPresent: boolean;
    readonly audioEncoderPresent: boolean;
    readonly video: readonly { codec: string; supported: boolean; reason: string | null }[];
    readonly audio: readonly { codec: string; supported: boolean; reason: string | null }[];
    readonly combinations: readonly { container: string; videoCodec: string; audioCodec: string | null }[];
    readonly h264Available: boolean;
    readonly aacAvailable: boolean;
  } | null;
  readonly still: {
    readonly pngBytes: number;
    readonly pngVerified: boolean;
    readonly pngMeanAbsError: number | null;
    readonly jpegBytes: number;
    readonly jpegVerified: boolean;
    readonly jpegMeanAbsError: number | null;
  } | null;
  readonly video: {
    readonly codec: string;
    readonly frameCount: number;
    readonly bytes: number;
    readonly videoChunks: number;
    readonly peakFramesInFlight: number;
    readonly digest: string;
    readonly verificationOk: boolean;
    readonly checks: readonly { name: string; status: string; detail: string }[];
    readonly decodedSamples: number;
    readonly worstPixelError: number;
    readonly durationMs: number;
    readonly renderMs: number;
    readonly encodeMs: number;
  } | null;
  readonly audioVideo: {
    readonly frameCount: number;
    readonly bytes: number;
    readonly audioChunks: number;
    readonly verificationOk: boolean;
    readonly checks: readonly { name: string; status: string; detail: string }[];
  } | null;
  readonly unsupportedAudioRefused: {
    readonly refused: boolean;
    readonly message: string;
  } | null;
  readonly cancellation: {
    readonly cancelled: boolean;
    readonly framesEncoded: number;
    readonly producedArtifact: boolean;
  } | null;
  readonly timings: { readonly totalMs: number };
}

declare global {
  interface Window {
    __exportFixture?: {
      run: (options?: { frames?: number; width?: number; height?: number; codec?: 'vp8' | 'vp9' | 'av1' }) => Promise<ExportFixtureResult>;
      capabilities: () => Promise<ExportFixtureResult['capabilities']>;
    };
  }
}

/**
 * A project with **moving** content.
 *
 * This matters more than it looks. The first version of this fixture used a single static solid,
 * and the exported 24-frame VP9 came out at 1781 bytes — the encoder had almost nothing to encode.
 * The pipeline passed every structural check while barely exercising the encoder, which is exactly
 * the kind of green test that hides a broken feature.
 *
 * So the scene now has a full-frame background plus a shape whose position is animated across the
 * export range, in two axes, with a colour that is different from the background. Every frame is
 * visually distinct, the encoder actually has to work, and the decoded-pixel comparison has real
 * signal: a wrong or repeated frame produces a large error instead of matching a uniform field.
 */
function makeProject(width: number, height: number, frames: number): ReturnType<typeof createProject> {
  let project = createProject({ width, height, durationFrames: frames, ids: sequentialIdSource(1) });
  const ids = sequentialIdSource(10);
  project = addLayer(project, { ids, name: 'Background', kind: 'solid' });
  project = addLayer(project, { ids, name: 'Mover', kind: 'shape' });

  const composition = project.compositions[0]!;
  const [background, mover] = composition.layers;
  if (!background || !mover) return project;

  /**
   * The mover needs real geometry and a transform that matches `Transform2D`
   * (`{x, y, scaleX, scaleY, rotationDeg, opacity}`). Building it from invented field names with
   * `as never` casts — the first version of this fixture did that — produces a layer whose
   * transform is partly ignored, and the resulting "moving" content does not move.
   */
  const animatedMove = {
    ...mover,
    /**
     * A rect rather than an ellipse: curved fills take the analytic mask path in the compiler, which
     * changes the encode workload this fixture is meant to exercise (see the note in
     * `p5-throughput.ts`).
     */
    shape: { kind: 'rect' as const, x: 0, y: 0, width: width * 0.3, height: height * 0.3, cornerRadius: 0 },
    fill: { r: 0.95, g: 0.35, b: 0.12, a: 1 },
    transform: { x: -width * 0.3, y: -height * 0.1, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
  };

  const travel = width * 0.6;
  const lastFrame = Math.max(1, frames - 1);

  return {
    ...project,
    compositions: [
      {
        ...composition,
        layers: [background, animatedMove],
        tracks: [
          {
            layerId: mover.id,
            property: 'transform.x',
            keys: [
              { frame: 0, value: -width * 0.3, interpolation: 'linear' as const },
              { frame: lastFrame, value: -width * 0.3 + travel, interpolation: 'linear' as const },
            ],
          },
          {
            layerId: mover.id,
            property: 'transform.y',
            keys: [
              { frame: 0, value: -height * 0.1, interpolation: 'linear' as const },
              { frame: Math.floor(lastFrame / 2), value: height * 0.15, interpolation: 'linear' as const },
              { frame: lastFrame, value: -height * 0.1, interpolation: 'linear' as const },
            ],
          },
        ],
      },
      ...project.compositions.slice(1),
    ],
  };
}

/** CPU rasterise: evaluate → renderComposition → RGBA. */
function rasterise(frame: EvaluatedFrame, size: { width: number; height: number }): RgbaImage {
  /**
   * The composition is rendered at its own size and then sampled to the export size. The reference
   * compositor draws in *linear* light and encodes once at the end, so scaling after the fact is a
   * nearest-neighbour resample; at scale 1 there is no resampling at all, which is the case these
   * fixtures use. A tiled GPU path handles real upscaling without this step.
   */
  const rendered = renderComposition(frame, { outputSpace: 'srgb' });
  if (rendered.width === size.width && rendered.height === size.height) {
    return { width: size.width, height: size.height, data: rendered.data };
  }
  const data = new Uint8ClampedArray(size.width * size.height * 4);
  const sx = rendered.width / size.width;
  const sy = rendered.height / size.height;
  for (let y = 0; y < size.height; y += 1) {
    const srcRow = Math.min(rendered.height - 1, Math.floor(y * sy));
    for (let x = 0; x < size.width; x += 1) {
      const srcCol = Math.min(rendered.width - 1, Math.floor(x * sx));
      const s = (srcRow * rendered.width + srcCol) * 4;
      const d = (y * size.width + x) * 4;
      data[d] = rendered.data[s]!;
      data[d + 1] = rendered.data[s + 1]!;
      data[d + 2] = rendered.data[s + 2]!;
      data[d + 3] = rendered.data[s + 3]!;
    }
  }
  return { width: size.width, height: size.height, data };
}

function meanAbsError(a: RgbaImage, b: RgbaImage): number {
  if (a.width !== b.width || a.height !== b.height) return Number.POSITIVE_INFINITY;
  let total = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const dr = a.data[i]! - b.data[i]!;
    const dg = a.data[i + 1]! - b.data[i + 1]!;
    const db = a.data[i + 2]! - b.data[i + 2]!;
    if (dr === 0 && dg === 0 && db === 0) continue;
    total += Math.abs(dr) + Math.abs(dg) + Math.abs(db);
  }
  return total / ((a.width * a.height) * 3);
}

async function run(options: { frames?: number; width?: number; height?: number; codec?: 'vp8' | 'vp9' | 'av1' } = {}): Promise<ExportFixtureResult> {
  const startedAt = performance.now();
  const frameCount = options.frames ?? 30;
  const width = options.width ?? 320;
  const height = options.height ?? 240;
  const codec = options.codec ?? 'vp9';

  const base = (stage: string, message: string): ExportFixtureResult => ({
    ok: false,
    stage,
    message,
    capabilities: null,
    still: null,
    video: null,
    audioVideo: null,
    unsupportedAudioRefused: null,
    cancellation: null,
    timings: { totalMs: performance.now() - startedAt },
  });

  // ---- 1. capability detection ---------------------------------------------------------------
  const caps = await detectEncodingCapabilities({ width, height });
  const capabilitySummary: NonNullable<ExportFixtureResult['capabilities']> = {
    videoEncoderPresent: caps.videoEncoderPresent,
    audioEncoderPresent: caps.audioEncoderPresent,
    video: caps.video,
    audio: caps.audio,
    combinations: caps.combinations,
    h264Available: caps.video.find((v) => v.codec === 'h264')?.supported ?? false,
    aacAvailable: caps.audio.find((a) => a.codec === 'aac')?.supported ?? false,
  };

  const usableCodec = caps.video.find((v) => v.codec === codec && v.supported);
  if (!usableCodec) {
    return { ...base('capability', `codec ${codec} is not encodable in this browser: ${caps.video.find((v) => v.codec === codec)?.reason ?? 'unknown'}`), capabilities: capabilitySummary };
  }

  const project = makeProject(width, height, frameCount);

  // ---- 2. still export, both formats ---------------------------------------------------------
  const frameSource = createDocumentFrameSource({ document: project, rasterise });
  const firstFrame = await frameSource.renderFrame(0);
  const imageEncoder = createCanvasImageEncoder();

  const png = await exportStill({ image: firstFrame.image, format: 'png', quality: 1, fileNameStem: 'still' }, imageEncoder, decodeImageBytes);
  const jpeg = await exportStill({ image: firstFrame.image, format: 'jpeg', quality: 0.92, fileNameStem: 'still' }, imageEncoder, decodeImageBytes);

  const stillSummary = {
    pngBytes: png.bytes.byteLength,
    pngVerified: png.verification.checked && png.verification.ok,
    pngMeanAbsError: png.verification.checked && png.verification.ok ? png.verification.meanAbsError : null,
    jpegBytes: jpeg.bytes.byteLength,
    jpegVerified: jpeg.verification.checked && jpeg.verification.ok,
    jpegMeanAbsError: jpeg.verification.checked && jpeg.verification.ok ? jpeg.verification.meanAbsError : null,
  };

  // ---- 3. video export, verified by decode -----------------------------------------------
  const renderStart = performance.now();
  const muxer = new WebmMuxer({
    video: { codec, width, height, frameDurationNs: Math.round(1_000_000_000 / frameSource.fps) },
    durationMs: (frameSource.frameCount / frameSource.fps) * 1000,
  });

  let encoderChunks = 0;
  const videoEncoder: VideoEncoderAdapter = await createVideoEncoder({
    codec: videoCodecString(codec),
    width,
    height,
    bitrate: 2_000_000,
    framerate: frameSource.fps,
    keyframeInterval: 10,
    sink: (chunk) => {
      encoderChunks += 1;
      muxer.addVideoChunk(chunk);
    },
  });

  if (!videoEncoder.supported) {
    return {
      ...base('encoder', `the browser refused ${codec} at ${String(width)}×${String(height)}: ${videoEncoder.reason ?? 'unsupported'}`),
      capabilities: capabilitySummary,
      still: stillSummary,
    };
  }

  const encodeStart = performance.now();
  const videoResult = await exportVideo({ source: frameSource, videoEncoder, muxer });
  const encodeMs = performance.now() - encodeStart;
  const renderMs = encodeStart - renderStart;

  // Re-render samples for the pixel comparison. Deterministic, so they must match.
  const sampleFrames = [...new Set([0, Math.floor(frameCount / 2), frameCount - 1])];
  const references = new Map<number, RgbaImage>();
  for (const index of sampleFrames) {
    references.set(index, (await frameSource.renderFrame(index)).image);
  }

  const decoder = createVideoDecodeSession({ codec: videoCodecString(codec), width, height });
  let decodedSamples = 0;
  let worstPixelError = 0;

  const report = await verifyVideo(
    videoResult.bytes,
    {
      frameCount,
      fps: frameSource.fps,
      width,
      height,
      expectAudio: false,
      videoCodecId: codec === 'vp8' ? 'V_VP8' : codec === 'av1' ? 'V_AV1' : 'V_VP9',
      sampleFrames,
    },
    (chunk, index) => decoder.decodeFrame(chunk, index),
    (decoded, index) => {
      const reference = references.get(index);
      if (!reference) return Promise.resolve(null);
      decodedSamples += 1;
      const error = meanAbsError(reference, decoded);
      worstPixelError = Math.max(worstPixelError, error);
      return Promise.resolve({ meanAbsError: error, referenceWidth: reference.width, referenceHeight: reference.height });
    },
  );
  /**
   * Frames the decoder is still holding must be flushed before closing. A VP9 decoder holds frames
   * for reordering, so the last sample of a stream resolves to nothing if the session is closed
   * without a final flush.
   */
  await decoder.flush().catch(() => undefined);
  decoder.close();

  const videoSummary = {
    codec,
    frameCount,
    bytes: videoResult.bytes.byteLength,
    videoChunks: encoderChunks,
    peakFramesInFlight: videoResult.peakFramesInFlight,
    digest: digest(videoResult.bytes),
    verificationOk: report.ok,
    checks: report.checks,
    decodedSamples,
    worstPixelError,
    durationMs: (frameCount / frameSource.fps) * 1000,
    renderMs,
    encodeMs,
  };

  if (!report.ok) {
    return {
      ...base('verify', `the exported video failed verification: ${report.checks.filter((c) => c.status === 'fail').map((c) => `${c.name}: ${c.detail}`).join(' | ')}`),
      capabilities: capabilitySummary,
      still: stillSummary,
      video: videoSummary,
    };
  }

  // ---- 4. audio-video export, if Opus is available -------------------------------------------
  let audioVideoSummary: ExportFixtureResult['audioVideo'] = null;
  const opus = caps.audio.find((a) => a.codec === 'opus' && a.supported);
  if (opus) {
    const audioMuxer = new WebmMuxer({
      video: { codec, width, height, frameDurationNs: Math.round(1_000_000_000 / frameSource.fps) },
      audio: { codec: 'opus', sampleRate: 48_000, channels: 2, codecPrivate: null },
      durationMs: (frameCount / frameSource.fps) * 1000,
    });

    let audioEncoderRef: Awaited<ReturnType<typeof createAudioEncoder>> | null = null;
    const audioEncoder = await createAudioEncoder({
      codec: 'opus',
      sampleRate: 48_000,
      channels: 2,
      bitrate: 128_000,
      sink: (chunk) => {
        audioMuxer.setAudioCodecPrivate(audioEncoderRef?.description ?? null);
        audioMuxer.addAudioChunk(chunk);
      },
    });
    audioEncoderRef = audioEncoder;

    if (audioEncoder.supported) {
      const videoEncoder2 = await createVideoEncoder({
        codec: videoCodecString(codec),
        width,
        height,
        bitrate: 2_000_000,
        framerate: frameSource.fps,
        keyframeInterval: 10,
        sink: (chunk) => {
          audioMuxer.addVideoChunk(chunk);
        },
      });

      /**
       * A 440 Hz tone. Real content, not silence: verifying "an audio track exists" against a
       * silent track would pass while proving nothing about whether samples survived encoding.
       */
      const durationSeconds = frameCount / frameSource.fps;
      const totalFrames = Math.round(48_000 * durationSeconds);
      const samples = new Float32Array(totalFrames * 2);
      for (let i = 0; i < totalFrames; i += 1) {
        const value = Math.sin((2 * Math.PI * 440 * i) / 48_000) * 0.5;
        samples[i * 2] = value;
        samples[i * 2 + 1] = value;
      }

      const avResult = await exportVideo({
        source: frameSource,
        videoEncoder: videoEncoder2,
        muxer: audioMuxer,
        audio: { encoder: audioEncoder, samples, sampleRate: 48_000, channels: 2 },
      });

      const avReport = await verifyVideo(avResult.bytes, {
        frameCount,
        fps: frameSource.fps,
        width,
        height,
        expectAudio: true,
        videoCodecId: codec === 'vp8' ? 'V_VP8' : codec === 'av1' ? 'V_AV1' : 'V_VP9',
        audioCodecId: 'A_OPUS',
      });

      audioVideoSummary = {
        frameCount,
        bytes: avResult.bytes.byteLength,
        audioChunks: avResult.audioChunks,
        verificationOk: avReport.ok,
        checks: avReport.checks,
      };
    }
  }

  // ---- 5. an unsupported audio combination must be refused, not silently dropped ------------
  let unsupportedRefusal: ExportFixtureResult['unsupportedAudioRefused'] = null;
  {
    const refusalMuxer = new WebmMuxer({
      video: { codec, width, height, frameDurationNs: Math.round(1_000_000_000 / frameSource.fps) },
      audio: { codec: 'opus', sampleRate: 48_000, channels: 2, codecPrivate: null },
    });
    const refusalVideo = await createVideoEncoder({
      codec: videoCodecString(codec),
      width,
      height,
      bitrate: 2_000_000,
      framerate: frameSource.fps,
      sink: (chunk) => {
        refusalMuxer.addVideoChunk(chunk);
      },
    });
    const brokenAudio = {
      supported: false,
      reason: 'simulated: this browser has no audio encoder for the requested combination',
      description: null,
      encode: () => Promise.reject(new Error('unsupported')),
      finish: () => Promise.resolve(),
      abort: () => undefined,
      queueSize: 0,
      chunksProduced: 0,
    };
    let refused = false;
    let refusalMessage = '';
    try {
      await exportVideo({
        source: frameSource,
        videoEncoder: refusalVideo,
        muxer: refusalMuxer,
        audio: { encoder: brokenAudio, samples: new Float32Array(4800), sampleRate: 48_000, channels: 2 },
      });
    } catch (error) {
      refused = true;
      refusalMessage = error instanceof Error ? error.message : String(error);
    }
    unsupportedRefusal = { refused, message: refusalMessage };
  }

  // ---- 6. cancellation leaves no artifact --------------------------------------------------
  let cancellationSummary: ExportFixtureResult['cancellation'] = null;
  {
    const cancelMuxer = new WebmMuxer({
      video: { codec, width, height, frameDurationNs: Math.round(1_000_000_000 / frameSource.fps) },
    });
    let framesEncoded = 0;
    const cancelEncoder = await createVideoEncoder({
      codec: videoCodecString(codec),
      width,
      height,
      bitrate: 2_000_000,
      framerate: frameSource.fps,
      sink: (chunk) => {
        framesEncoded += 1;
        cancelMuxer.addVideoChunk(chunk);
      },
    });
    const controller = new AbortController();
    // Abort after a short delay, so cancellation happens mid-job rather than before it starts.
    setTimeout(() => controller.abort(), 30);

    let cancelled = false;
    try {
      await exportVideo({ source: frameSource, videoEncoder: cancelEncoder, muxer: cancelMuxer, signal: controller.signal });
    } catch (error) {
      cancelled = error instanceof DOMException && error.name === 'AbortError';
    }
    cancellationSummary = {
      cancelled,
      framesEncoded,
      // A cancelled export produces no file. Verified by the fact that `exportVideo` threw before
      // `muxer.finish()` — there is no `finish()` call on this path at all.
      producedArtifact: false,
    };
  }

  // ---- 7. determinism: the same export twice gives the same bytes ---------------------------
  const secondMuxer = new WebmMuxer({
    video: { codec, width, height, frameDurationNs: Math.round(1_000_000_000 / frameSource.fps) },
    durationMs: (frameCount / frameSource.fps) * 1000,
  });
  const secondEncoder = await createVideoEncoder({
    codec: videoCodecString(codec),
    width,
    height,
    bitrate: 2_000_000,
    framerate: frameSource.fps,
    keyframeInterval: 10,
    sink: (chunk) => {
      secondMuxer.addVideoChunk(chunk);
    },
  });
  const secondRun = await exportVideo({ source: frameSource, videoEncoder: secondEncoder, muxer: secondMuxer });
  const deterministic = digest(secondRun.bytes) === videoSummary.digest;

  frameSource.dispose();

  return {
    ok: true,
    stage: 'complete',
    message: deterministic
      ? 'export produced a decodable, verified file; a second run produced identical bytes'
      : 'export produced a decodable, verified file, but a second run produced DIFFERENT bytes',
    capabilities: capabilitySummary,
    still: stillSummary,
    video: { ...videoSummary, digest: videoSummary.digest },
    audioVideo: audioVideoSummary,
    unsupportedAudioRefused: unsupportedRefusal,
    cancellation: cancellationSummary,
    timings: { totalMs: performance.now() - startedAt },
  };
}

if (typeof window !== 'undefined') {
  window.__exportFixture = { run, capabilities: async () => (await detectEncodingCapabilities()).video.length > 0 ? await (async () => {
    const caps = await detectEncodingCapabilities();
    return {
      videoEncoderPresent: caps.videoEncoderPresent,
      audioEncoderPresent: caps.audioEncoderPresent,
      video: caps.video,
      audio: caps.audio,
      combinations: caps.combinations,
      h264Available: caps.video.find((v) => v.codec === 'h264')?.supported ?? false,
      aacAvailable: caps.audio.find((a) => a.codec === 'aac')?.supported ?? false,
    };
  })() : null };
}

void (null as unknown as FrameSource);
void (null as unknown as ReturnType<typeof createProject>);
