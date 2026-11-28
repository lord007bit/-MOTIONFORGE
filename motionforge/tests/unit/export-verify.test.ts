/**
 * The verifier must fail broken output.
 *
 * This is the most important test file in the stage. A verifier that passes everything is worse
 * than none, because it turns "we checked" into a false claim. Every test here takes a *correct*
 * file, breaks exactly one thing, and asserts that the corresponding check reports a failure —
 * and, crucially, that the failure names the right problem.
 *
 * Building the fixtures: a real WebM is produced by the muxer with synthetic chunks. It is not
 * playable (the chunks are not VP8), which is why the decode checks are exercised with an injected
 * decoder rather than by asking the browser.
 */
import { describe, expect, it } from 'vitest';
import { WebmMuxer } from '@mf/export/webm';
import { verifyVideo, digest, type VideoExpectation } from '@mf/export';
import type { RgbaImage } from '@mf/export';

const W = 64;
const H = 48;
const FPS = 30;

function makeVideo(options: {
  frames?: number;
  withAudio?: boolean;
  codec?: 'vp8' | 'vp9' | 'av1';
  /** Skip every Nth frame, simulating a dropped frame. */
  dropEvery?: number;
  /**
   * Shift the audio track later by this many milliseconds.
   *
   * The control for the A/V alignment check: a muxer that assembled the two tracks on different
   * time bases produces a file that is structurally perfect — right tracks, right codecs, right
   * durations — and plays with the sound out of sync. Nothing else in the verifier can see it.
   */
  audioOffsetMs?: number;
} = {}): Uint8Array {
  const frames = options.frames ?? 30;
  const muxer = new WebmMuxer({
    video: { codec: options.codec ?? 'vp9', width: W, height: H, frameDurationNs: Math.round(1_000_000_000 / FPS) },
    audio: options.withAudio
      ? { codec: 'opus', sampleRate: 48_000, channels: 2, codecPrivate: new Uint8Array([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64]) }
      : null,
  });
  for (let i = 0; i < frames; i += 1) {
    if (options.dropEvery && i % options.dropEvery === 0 && i !== 0) continue;
    muxer.addVideoChunk({
      timestampUs: Math.round((i * 1_000_000) / FPS),
      durationUs: Math.round(1_000_000 / FPS),
      data: new Uint8Array(32).fill(i & 0xff),
      isKey: i % 30 === 0,
    });
    if (options.withAudio) {
      muxer.addAudioChunk({
        timestampUs: Math.round((i * 1_000_000) / FPS) + Math.round((options.audioOffsetMs ?? 0) * 1000),
        durationUs: Math.round(1_000_000 / FPS),
        data: new Uint8Array(16),
        isKey: true,
      });
    }
  }
  return muxer.finish();
}

const expectation = (overrides: Partial<VideoExpectation> = {}): VideoExpectation => ({
  frameCount: 30,
  fps: FPS,
  width: W,
  height: H,
  expectAudio: false,
  videoCodecId: 'V_VP9',
  ...overrides,
});

function checkNamed(report: Awaited<ReturnType<typeof verifyVideo>>, name: string) {
  return report.checks.find((c) => c.name === name);
}

describe('verifyVideo — the happy path', () => {
  it('passes a correct file and reports every check', async () => {
    const report = await verifyVideo(makeVideo(), expectation());
    expect(report.ok).toBe(true);
    expect(report.checks.filter((c) => c.status === 'fail')).toHaveLength(0);
    expect(report.measured.videoFrames).toBe(30);
  });

  it('records measured dimensions and frame counts', async () => {
    const report = await verifyVideo(makeVideo(), expectation());
    expect(report.measured.width).toBe(W);
    expect(report.measured.height).toBe(H);
    expect(report.measured.clusterCount).toBeGreaterThanOrEqual(1);
  });
});

describe('verifyVideo — every check must be able to fail', () => {
  it('fails when the frame count does not match the request', async () => {
    // Five frames dropped out of thirty: the file is valid, it is just wrong.
    const report = await verifyVideo(makeVideo({ dropEvery: 6 }), expectation());
    expect(report.ok).toBe(false);
    const check = checkNamed(report, 'frame count matches');
    expect(check?.status).toBe('fail');
    expect(check?.detail).toMatch(/requested/);
  });

  it('fails when the file declares the wrong video codec', async () => {
    const report = await verifyVideo(makeVideo({ codec: 'vp8' }), expectation({ videoCodecId: 'V_VP9' }));
    expect(report.ok).toBe(false);
    expect(checkNamed(report, 'video codec matches')?.status).toBe('fail');
  });

  it('fails when the dimensions do not match the request', async () => {
    const report = await verifyVideo(makeVideo(), expectation({ width: 1920, height: 1080 }));
    expect(report.ok).toBe(false);
    expect(checkNamed(report, 'video dimensions match')?.status).toBe('fail');
  });

  it('fails when audio was requested and is absent — the OQ-5 violation', async () => {
    const report = await verifyVideo(makeVideo({ withAudio: false }), expectation({ expectAudio: true, audioCodecId: 'A_OPUS' }));
    expect(report.ok).toBe(false);
    const check = checkNamed(report, 'audio track present');
    expect(check?.status).toBe('fail');
    expect(check?.detail).toContain('no audio track');
  });

  it('passes the audio check when audio was requested and present', async () => {
    const report = await verifyVideo(makeVideo({ withAudio: true }), expectation({ expectAudio: true, audioCodecId: 'A_OPUS' }));
    expect(checkNamed(report, 'audio track present')?.status).toBe('pass');
    expect(checkNamed(report, 'audio codec matches')?.status).toBe('pass');
    expect(checkNamed(report, 'audio has codec private data')?.status).toBe('pass');
  });

  it('fails when audio is present but was never requested', async () => {
    const report = await verifyVideo(makeVideo({ withAudio: true }), expectation({ expectAudio: false }));
    expect(report.ok).toBe(false);
    expect(checkNamed(report, 'no unintended audio track')?.status).toBe('fail');
  });

  it('fails on a truncated file rather than reporting a shorter valid one', async () => {
    const full = makeVideo();
    const report = await verifyVideo(full.subarray(0, Math.floor(full.length * 0.6)), expectation());
    expect(report.ok).toBe(false);
    // Either the container failed to parse, or the frame count check caught the missing frames.
    const parseFailed = report.demuxError !== null;
    const countFailed = checkNamed(report, 'frame count matches')?.status === 'fail';
    expect(parseFailed || countFailed).toBe(true);
  });

  it('fails on a buffer that is not a container at all', async () => {
    const report = await verifyVideo(new Uint8Array(512).fill(0x41), expectation());
    expect(report.ok).toBe(false);
    expect(report.checks[0]!.status).toBe('fail');
    expect(report.checks[0]!.detail).toContain('not an EBML file');
  });

  it('fails when the duration is off by more than one frame', async () => {
    /**
     * Asking for the same 30 frames at 60 fps instead of 30: the file's actual duration of 1 s is
     * now *double* what 30 frames at 60 fps should take. This is the timebase mistake the check
     * exists for.
     */
    const report = await verifyVideo(makeVideo(), expectation({ fps: 60 }));
    expect(report.ok).toBe(false);
    expect(checkNamed(report, 'duration matches the request')?.status).toBe('fail');
  });
});

describe('verifyVideo — decode and pixel checks', () => {
  it('skips the decode check with a stated reason when no decoder exists', async () => {
    const report = await verifyVideo(makeVideo(), expectation({ sampleFrames: [0, 15, 29] }));
    const check = checkNamed(report, 'sampled frames decode');
    expect(check?.status).toBe('skip');
    expect(check?.detail).toContain('did not read the frames back');
    // A skip must never be counted as a pass.
    expect(report.ok).toBe(true);
    expect(check?.status).not.toBe('pass');
  });

  it('reports a decoded frame of the wrong size as a failure', async () => {
    const wrong: RgbaImage = { width: 32, height: 32, data: new Uint8ClampedArray(32 * 32 * 4).fill(255) };
    const report = await verifyVideo(
      makeVideo(),
      expectation({ sampleFrames: [0] }),
      () => Promise.resolve(wrong),
      () => Promise.resolve({ meanAbsError: 0, referenceWidth: W, referenceHeight: H }),
    );
    expect(report.ok).toBe(false);
    expect(checkNamed(report, 'decoded pixels match the render')?.status).toBe('fail');
  });

  it('fails when a sampled frame decodes to nothing', async () => {
    const report = await verifyVideo(makeVideo(), expectation({ sampleFrames: [0, 5] }), () => Promise.resolve(null));
    expect(report.ok).toBe(false);
    expect(checkNamed(report, 'sampled frames decode')?.status).toBe('fail');
  });

  it('fails when decoded pixels differ from the render by more than tolerance', async () => {
    // A decoded frame that is uniformly wrong: the signature of an all-black or wrong-frame encode.
    const black: RgbaImage = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4).fill(0) };
    const report = await verifyVideo(
      makeVideo(),
      expectation({ sampleFrames: [0] }),
      () => Promise.resolve(black),
      () => Promise.resolve({ meanAbsError: 200, referenceWidth: W, referenceHeight: H }),
    );
    expect(report.ok).toBe(false);
    const check = checkNamed(report, 'decoded pixels match the render');
    expect(check?.status).toBe('fail');
    expect(check?.detail).toContain('200.00');
  });

  it('passes a small pixel difference, because a lossy codec is not pixel-exact', async () => {
    const close: RgbaImage = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4).fill(128) };
    const report = await verifyVideo(
      makeVideo(),
      expectation({ sampleFrames: [0] }),
      () => Promise.resolve(close),
      () => Promise.resolve({ meanAbsError: 4.2, referenceWidth: W, referenceHeight: H }),
    );
    expect(report.ok).toBe(true);
    expect(checkNamed(report, 'decoded pixels match the render')?.status).toBe('pass');
  });

  it('decodes from the preceding keyframe when a sample is a delta frame', async () => {
    /**
     * A P-frame cannot be decoded alone. The verifier must feed the keyframe first; a version that
     * submitted the delta frame straight to a decoder would produce nothing and then blame the
     * file. This test records the order it was asked to decode in.
     */
    const order: number[] = [];
    await verifyVideo(
      makeVideo({ frames: 60 }),
      expectation({ frameCount: 60, sampleFrames: [45] }),
      (_chunk, index) => {
        order.push(index);
        return Promise.resolve({ width: W, height: H, data: new Uint8ClampedArray(W * H * 4) });
      },
    );
    // Keyframes are every 30 frames, so frame 45 requires frames 30..45 in order.
    expect(order[0]).toBe(30);
    expect(order[order.length - 1]).toBe(45);
    expect(order).toEqual(Array.from({ length: 16 }, (_, i) => 30 + i));
  });
});

describe('digest', () => {
  it('is stable and distinguishes different buffers', () => {
    expect(digest(new Uint8Array([1, 2, 3]))).toBe(digest(new Uint8Array([1, 2, 3])));
    expect(digest(new Uint8Array([1, 2, 3]))).not.toBe(digest(new Uint8Array([1, 2, 4])));
  });

  it('is eight hex characters', () => {
    expect(digest(new Uint8Array(100))).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe('verifyVideo — audio/video alignment (P5b)', () => {
  it('passes when the two tracks start together and end together', async () => {
    const report = await verifyVideo(makeVideo({ withAudio: true }), expectation({ expectAudio: true, audioCodecId: 'A_OPUS' }));
    const start = checkNamed(report, 'audio and video start together');
    const end = checkNamed(report, 'audio covers the picture');
    expect(start?.status).toBe('pass');
    expect(end?.status).toBe('pass');
    // The detail names both timestamps, so a reader can check the arithmetic rather than trust it.
    expect(start?.detail).toMatch(/first audio packet at [\d.]+ ms, first video frame at [\d.]+ ms/);
  });

  it('has no alignment check to run when no audio was requested', async () => {
    const report = await verifyVideo(makeVideo(), expectation());
    expect(checkNamed(report, 'audio and video start together')).toBeUndefined();
  });

  it('fails when the audio track is shifted by a third of a second', async () => {
    /**
     * The defect this exists for. A muxer that writes audio timecodes in the wrong unit, or starts
     * its audio clusters from a different base, produces exactly this: a file whose tracks are both
     * present, both the right codec, both the right length — and out of sync.
     */
    const report = await verifyVideo(
      makeVideo({ withAudio: true, audioOffsetMs: 333 }),
      expectation({ expectAudio: true, audioCodecId: 'A_OPUS' }),
    );
    expect(report.ok).toBe(false);
    const start = checkNamed(report, 'audio and video start together');
    expect(start?.status).toBe('fail');
    expect(start?.detail).toContain('333');
  });

  it('tolerates a shift smaller than one frame', async () => {
    /**
     * Tolerance, stated rather than implied. An encoder may emit its first audio packet a fraction
     * of a frame in, and failing that would make the check unusable on a healthy file. Half a frame
     * at 30 fps is ~16 ms.
     */
    const report = await verifyVideo(
      makeVideo({ withAudio: true, audioOffsetMs: 10 }),
      expectation({ expectAudio: true, audioCodecId: 'A_OPUS' }),
    );
    expect(checkNamed(report, 'audio and video start together')?.status).toBe('pass');
  });
});
