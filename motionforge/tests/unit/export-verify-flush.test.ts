/**
 * The verifier must not be able to hang.
 *
 * A real export stalled at "Exporting — 100%" with zero files, roughly one run in three. The cause
 * was not an encoder fault: `VideoDecoder` is allowed to hold decoded frames internally until it is
 * flushed, the verifier awaited one promise per submitted frame, and the frame the decoder was
 * holding never emitted — so the final awaited promise never settled and `verifyVideo` never
 * returned. The job could not complete, could not be cancelled and could not fail.
 *
 * These tests use a fake decoder that withholds its last frame until `flush()`, which is exactly the
 * platform behaviour that exposed it. They run without a browser, so the failure they describe is
 * covered on every run rather than on the runs where the emulator happens to behave that way.
 */
import { describe, expect, it } from 'vitest';
import { WebmMuxer } from '@mf/export/webm';
import { verifyVideo, type VideoExpectation } from '@mf/export';
import type { RgbaImage } from '@mf/export';

const W = 8;
const H = 8;
const FPS = 30;

function makeVideo(frames = 12): Uint8Array {
  const muxer = new WebmMuxer({
    video: { codec: 'vp9', width: W, height: H, frameDurationNs: Math.round(1_000_000_000 / FPS) },
    audio: null,
  });
  for (let i = 0; i < frames; i += 1) {
    muxer.addVideoChunk({
      timestampUs: Math.round((i * 1_000_000) / FPS),
      durationUs: Math.round(1_000_000 / FPS),
      data: new Uint8Array(16).fill(i & 0xff),
      isKey: i % 4 === 0,
    });
  }
  return muxer.finish();
}

const expectation = (overrides: Partial<VideoExpectation> = {}): VideoExpectation => ({
  frameCount: 12,
  fps: FPS,
  width: W,
  height: H,
  expectAudio: false,
  videoCodecId: 'V_VP9',
  sampleFrames: [0, 5, 11],
  ...overrides,
});

const image = (): RgbaImage => ({ width: W, height: H, data: new Uint8ClampedArray(W * H * 4).fill(128) });

/**
 * A decoder that behaves like the platform one: frames come back in order, except that the **last**
 * submission stays inside the decoder until it is flushed.
 */
function withholdingDecoder() {
  const submitted: number[] = [];
  let pendingResolve: ((value: RgbaImage | null) => void) | null = null;
  return {
    submitted,
    decodeFrame: (_chunk: { data: Uint8Array; isKey: boolean }, index: number) => {
      submitted.push(index);
      if (index === 11) {
        // Withheld: the promise is kept open and only settled by flush().
        return new Promise<RgbaImage | null>((resolve) => {
          pendingResolve = resolve;
        });
      }
      return Promise.resolve(image());
    },
    flush: () => {
      pendingResolve?.(image());
      pendingResolve = null;
      return Promise.resolve();
    },
  };
}

describe('verifyVideo — a decoder that holds frames', () => {
  it('flushes the decoder so a held final frame is read back', async () => {
    const decoder = withholdingDecoder();
    const report = await verifyVideo(
      makeVideo(),
      expectation(),
      (chunk, index) => decoder.decodeFrame(chunk, index),
      undefined,
      () => decoder.flush(),
    );

    const check = report.checks.find((c) => c.name === 'sampled frames decode');
    expect(check?.status).toBe('pass');
    expect(check?.detail).toContain('3 sampled frame(s)');
    /**
     * Every frame from the keyframe predecessor of each sample through the sample itself must have
     * been submitted — the runs are 0, 4..5 and 8..11.
     */
    expect(decoder.submitted).toEqual([0, 4, 5, 8, 9, 10, 11]);
  });

  it('does not hang when no flush is supplied', async () => {
    /**
     * The shape of the original bug, kept as a test.
     *
     * Without a flush the verifier cannot know whether a missing frame is the file's fault or the
     * decoder's own buffering. It must say so and return — never wait. A report that names an
     * unread frame is a report the operator can act on; a promise that never settles is not.
     *
     * The guard here is deliberately **longer than the verifier's own per-frame deadline** (5 s).
     * The first version used 2 s and produced a false failure: the harness won the race and the test
     * reported a hang that had not happened. A timeout guard has to outlast the deadline it is
     * watching, or it measures itself.
     */
    const decoder = withholdingDecoder();
    const outcome = await Promise.race([
      verifyVideo(makeVideo(), expectation(), (chunk, index) => decoder.decodeFrame(chunk, index)),
      new Promise<'timed-out'>((resolve) => setTimeout(() => { resolve('timed-out'); }, 12_000)),
    ]);

    expect(outcome, 'verifyVideo returned instead of hanging').not.toBe('timed-out');
    const report = outcome as Exclude<typeof outcome, 'timed-out'>;
    const check = report.checks.find((c) => c.name === 'sampled frames decode');
    expect(check?.status).toBe('fail');
    expect(check?.detail).toMatch(/2 of 3 sampled frames decoded/);
    expect(report.ok).toBe(false);
    /**
     * The test's own budget must also exceed the verifier's deadline, or Vitest's 5 s default
     * becomes the binding constraint and reports a hang that did not happen. Three timeouts were
     * involved in this one test: the guard (12 s), the verifier's deadline (5 s) and the runner's
     * default (5 s). Only the shortest one is visible in a failure message, which is why it took
     * three attempts to see that none of them was the code under test.
     */
  }, 20_000);

  it('reports a decoder error as a failure rather than throwing', async () => {
    const report = await verifyVideo(
      makeVideo(),
      expectation(),
      () => Promise.reject(new Error('decoder exploded')),
      undefined,
      () => Promise.resolve(),
    );
    const check = report.checks.find((c) => c.name === 'sampled frames decode');
    expect(check?.status).toBe('fail');
    expect(check?.detail).toContain('decoder exploded');
    expect(report.ok).toBe(false);
  });

  it('still flushes after a decoder error, so held waits are released', async () => {
    /**
     * A decoder that errored part-way is still holding whatever it decoded before it errored. If the
     * flush is skipped on the error path, the export hangs in the *failure* case — which is worse,
     * because a failing export is the one the operator is waiting to hear about.
     */
    let flushed = false;
    const report = await verifyVideo(
      makeVideo(),
      expectation(),
      () => Promise.reject(new Error('decode failed at frame 5')),
      undefined,
      () => {
        flushed = true;
        return Promise.resolve();
      },
    );
    expect(flushed).toBe(true);
    expect(report.ok).toBe(false);
  });
});
