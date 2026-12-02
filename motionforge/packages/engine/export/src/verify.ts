/**
 * Output verification.
 *
 * ## The rule
 *
 * "Never mark an export successful merely because the encoder did not throw." This module is where
 * that rule is implemented, and it is deliberately harsh: it re-reads the produced bytes and checks
 * them against the *request*, not against the *output*.
 *
 * The distinction matters. It is easy to write a check that says "the file contains 300 frames,
 * which is what the muxer wrote" — true, and worthless. The check that has content is "the file
 * contains 300 frames, and 300 frames were requested, at 30 fps, so the duration should be
 * 10.0 s ± 1 frame".
 *
 * ## What is checked, and what each check would catch
 *
 * | check | the defect it catches |
 * |---|---|
 * | container parses | truncated write, mid-block interruption |
 * | video track present and is video | a muxer that wrote the track as audio |
 * | frame count equals the request | dropped frames, an encoder that silently stopped |
 * | timestamps monotonic and end near the expected duration | a timecode-scale mistake (off by 1000×), cluster-base errors |
 * | audio track present **when audio was requested** | silently dropped audio — the OQ-5 failure |
 * | audio block count plausible for the duration | an audio track of the right name and no content |
 * | sampled decode of real frames | a container that parses but whose payload is not decodable |
 * | pixel comparison of decoded frames against the rendered ones | an encoder fed the wrong frames, a stride/format mistake, an all-black encode |
 *
 * The pixel comparison is the expensive one and is why it is **sampled**: decoding every frame of a
 * ten-minute export to prove what a handful of frames already prove is a waste of the operator's
 * time. First, middle and last are always sampled, because those are where an off-by-one or a
 * truncated tail shows up.
 */
import { demuxWebm, blockData, type DemuxResult } from './webm-read.js';
import { demuxMp4 } from './mp4-read.js';
import type { RgbaImage } from './frame-source.js';

export interface VideoExpectation {
  /**
   * The container the file must be (R7.3). Absent means WebM, which is what every expectation
   * meant before MP4 export existed.
   */
  readonly container?: 'webm' | 'mp4';
  readonly frameCount: number;
  readonly fps: number;
  readonly width: number;
  readonly height: number;
  /** Whether an audio track was requested. `false` means its absence is correct. */
  readonly expectAudio: boolean;
  /** The codec the video track must declare. */
  readonly videoCodecId: string;
  /** The codec the audio track must declare, when audio was requested. */
  readonly audioCodecId?: string;
  /**
   * Frame indices whose decoded pixels must be compared against the rendered source.
   *
   * Supplied by the caller, which is the only party that can re-render a frame to compare against.
   */
  readonly sampleFrames?: readonly number[];
}

export type VerifyCheck =
  | { readonly name: string; readonly status: 'pass'; readonly detail: string }
  | { readonly name: string; readonly status: 'fail'; readonly detail: string }
  | { readonly name: string; readonly status: 'skip'; readonly detail: string };

export interface VideoVerificationReport {
  readonly ok: boolean;
  readonly checks: readonly VerifyCheck[];
  /** Populated when the container could not be parsed at all. */
  readonly demuxError: string | null;
  readonly demuxed: DemuxResult | null;
  readonly measured: {
    readonly videoFrames: number;
    readonly audioFrames: number;
    readonly durationMs: number;
    readonly width: number | null;
    readonly height: number | null;
    readonly clusterCount: number;
    readonly byteLength: number;
  };
}

/**
 * Await a frame, or give up on it.
 *
 * Returns `null` for a frame that did not arrive in time, which is exactly what the caller already
 * handles for a frame the decoder declined to produce. The timer is always cleared, so a suite of
 * hundreds of frames does not leave hundreds of live timers behind.
 */
async function withDeadline(
  work: Promise<RgbaImage | null>,
  ms: number,
  index: number,
): Promise<RgbaImage | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      work,
      new Promise<RgbaImage | null>((resolve) => {
        timer = setTimeout(() => {
          resolve(null);
        }, ms);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
    void index;
  }
}

/**
 * Verify a produced WebM against what was asked for.
 *
 * `decodeFrame` is injected: comparing decoded pixels requires a `VideoDecoder`, which needs a
 * browser. When it is absent the pixel check is reported as **skipped with a reason**, never as a
 * pass — a report that quietly omits the strongest check is a report that overstates its coverage.
 */
export async function verifyVideo(
  bytes: Uint8Array,
  expectation: VideoExpectation,
  decodeFrame?: (chunk: { readonly data: Uint8Array; readonly isKey: boolean }, index: number) => Promise<RgbaImage | null>,
  /**
   * Release any frames the decoder is still holding, then settle every outstanding wait.
   *
   * **This parameter exists because omitting it hung a real export.** A `VideoDecoder` is allowed to
   * hold decoded frames internally until it is flushed; that is normal platform behaviour, not a
   * fault. The verifier awaited one promise per submitted frame, and the frames the decoder had not
   * yet emitted never emitted — so the last sampled frame's promise never settled, `verifyVideo`
   * never returned, and the job sat at "Exporting — 100%" with zero files, forever, with no failure
   * and nothing to cancel into. It reproduced about one run in three.
   *
   * The decoder's own `flush()` is the correct fix: it pushes the held frames out, and any frame
   * that still produces nothing is settled as `null` so the check reports a missing frame rather
   * than waiting for one.
   */
  compare?: (decoded: RgbaImage, index: number) => Promise<{ readonly meanAbsError: number; readonly referenceWidth: number; readonly referenceHeight: number } | null>,
  flushDecoder?: () => Promise<void>,
): Promise<VideoVerificationReport> {
  const checks: VerifyCheck[] = [];
  const container = expectation.container ?? 'webm';
  const demuxed = container === 'mp4' ? demuxMp4(bytes) : demuxWebm(bytes);

  const push = (name: string, status: 'pass' | 'fail' | 'skip', detail: string): void => {
    checks.push({ name, status, detail });
  };

  if (!demuxed.ok || demuxed.error) {
    push('container parses', 'fail', demuxed.error ?? 'the container could not be parsed');
    return {
      ok: false,
      checks,
      demuxError: demuxed.error,
      demuxed,
      measured: {
        videoFrames: 0,
        audioFrames: 0,
        durationMs: 0,
        width: null,
        height: null,
        clusterCount: 0,
        byteLength: bytes.length,
      },
    };
  }
  push('container parses', 'pass', `parsed ${String(demuxed.totalBytes)} bytes across ${String(demuxed.clusterCount)} cluster(s)`);

  // ---- doc type -------------------------------------------------------------------------------
  if (container === 'mp4') {
    if (demuxed.docType === 'mp4') push('container is MP4', 'pass', 'the file starts with an ftyp box and parses as ISO-BMFF');
    else push('container is MP4', 'fail', `the file parsed as "${demuxed.docType}", expected an MP4`);
    /**
     * Moov before mdat is what lets a player (or an upload site) start before the whole file has
     * arrived; ADR-0025 chose that layout, so a file that does not have it was not written as
     * designed.
     */
    const faststart = 'moovBeforeMdat' in demuxed && demuxed.moovBeforeMdat === true;
    push('sample table precedes the media data', faststart ? 'pass' : 'fail', faststart ? 'moov comes before mdat (progressive, "faststart")' : 'mdat comes before moov, so the file cannot play until it has fully loaded');
  } else if (demuxed.docType === 'webm') {
    push('container is WebM', 'pass', `DocType is "${demuxed.docType}"`);
  } else {
    push('container is WebM', 'fail', `DocType is "${demuxed.docType}", expected "webm"`);
  }

  // ---- tracks ---------------------------------------------------------------------------------
  const videoTrack = demuxed.tracks.find((t) => t.type === 'video');
  const audioTrack = demuxed.tracks.find((t) => t.type === 'audio');

  if (!videoTrack) {
    push('video track present', 'fail', 'the file declares no video track');
  } else {
    push('video track present', 'pass', `track ${String(videoTrack.number)} is ${videoTrack.codecId}`);

    if (videoTrack.codecId === expectation.videoCodecId) {
      push('video codec matches', 'pass', `declared ${videoTrack.codecId}`);
    } else {
      push('video codec matches', 'fail', `declared ${videoTrack.codecId}, requested ${expectation.videoCodecId}`);
    }

    const dimsMatch = videoTrack.width === expectation.width && videoTrack.height === expectation.height;
    push(
      'video dimensions match',
      dimsMatch ? 'pass' : 'fail',
      `declared ${String(videoTrack.width)}×${String(videoTrack.height)}, requested ${String(expectation.width)}×${String(expectation.height)}`,
    );
  }

  /**
   * Audio presence is checked in both directions.
   *
   * A requested-but-absent track is the OQ-5 failure: an "audio-video export" that is silently
   * video-only. An unrequested-but-present track is also a defect, in the other direction — it means
   * something was muxed that the operator did not ask for.
   */
  if (expectation.expectAudio) {
    if (!audioTrack) {
      push('audio track present', 'fail', 'audio was requested but the file contains no audio track');
    } else {
      push('audio track present', 'pass', `track ${String(audioTrack.number)} is ${audioTrack.codecId}`);
      if (expectation.audioCodecId && audioTrack.codecId !== expectation.audioCodecId) {
        push('audio codec matches', 'fail', `declared ${audioTrack.codecId}, requested ${expectation.audioCodecId}`);
      } else if (expectation.audioCodecId) {
        push('audio codec matches', 'pass', `declared ${audioTrack.codecId}`);
      }
      if (audioTrack.codecPrivateLength === 0) {
        // Opus without OpusHead decodes to silence or wrong pitch in most players.
        push('audio has codec private data', 'fail', 'the audio track has no CodecPrivate; Opus needs its OpusHead');
      } else {
        push('audio has codec private data', 'pass', `${String(audioTrack.codecPrivateLength)} bytes of CodecPrivate`);
      }
    }
  } else if (audioTrack) {
    push('no unintended audio track', 'fail', 'the file contains an audio track that was not requested');
  } else {
    push('no unintended audio track', 'pass', 'video-only export contains no audio track');
  }

  // ---- frame count ----------------------------------------------------------------------------
  if (demuxed.videoBlockCount === expectation.frameCount) {
    push('frame count matches', 'pass', `${String(demuxed.videoBlockCount)} video frames`);
  } else {
    push(
      'frame count matches',
      'fail',
      `the file contains ${String(demuxed.videoBlockCount)} video frames, ${String(expectation.frameCount)} were requested`,
    );
  }

  // ---- timing ---------------------------------------------------------------------------------
  const videoBlocks = demuxed.blocks.filter((b) => videoTrack && b.track === videoTrack.number);
  const expectedDurationMs = (expectation.frameCount / expectation.fps) * 1000;

  if (videoBlocks.length >= 2) {
    let monotonic = true;
    for (let i = 1; i < videoBlocks.length; i += 1) {
      if (videoBlocks[i]!.timeMs < videoBlocks[i - 1]!.timeMs) {
        monotonic = false;
        break;
      }
    }
    push('timestamps are monotonic', monotonic ? 'pass' : 'fail', monotonic ? 'every video timestamp is ≥ the previous one' : 'a video timestamp went backwards');

    const last = videoBlocks[videoBlocks.length - 1]!.timeMs;
    const measuredDurationMs = last + 1000 / expectation.fps;
    /**
     * Tolerance is one frame, not a percentage. The last frame's timestamp is the *start* of that
     * frame, so the duration is that plus one frame interval; anything beyond one frame of slop
     * means frames were dropped or the timebase is wrong.
     */
    const frameMs = 1000 / expectation.fps;
    const within = Math.abs(measuredDurationMs - expectedDurationMs) <= frameMs + 1;
    push(
      'duration matches the request',
      within ? 'pass' : 'fail',
      `measured ${measuredDurationMs.toFixed(1)} ms, expected ${expectedDurationMs.toFixed(1)} ms (tolerance ±${(frameMs + 1).toFixed(1)} ms)`,
    );

    let maxGap = 0;
    for (let i = 1; i < videoBlocks.length; i += 1) {
      maxGap = Math.max(maxGap, videoBlocks[i]!.timeMs - videoBlocks[i - 1]!.timeMs);
    }
    const gapOk = maxGap <= frameMs * 2 + 2;
    push(
      'frame spacing is uniform',
      gapOk ? 'pass' : 'fail',
      `largest gap between consecutive frames is ${maxGap.toFixed(1)} ms; one frame is ${frameMs.toFixed(1)} ms`,
    );
  } else {
    push('duration matches the request', 'fail', `only ${String(videoBlocks.length)} video frames were written; timing cannot be established`);
  }

  // ---- audio content --------------------------------------------------------------------------
  if (expectation.expectAudio && audioTrack) {
    const audioBlocks = demuxed.blocks.filter((b) => b.track === audioTrack.number);
    /**
     * Roughly one Opus packet every 20 ms. The bound is deliberately loose on the high side — an
     * encoder may use smaller packets — but strict on the low side: a track with a handful of
     * packets for a ten-second file is an empty track with a plausible header.
     */
    const expectedAudioPackets = expectedDurationMs / 20;
    const plausible = audioBlocks.length >= Math.max(2, expectedAudioPackets * 0.5);
    push(
      'audio contains data',
      plausible ? 'pass' : 'fail',
      `${String(audioBlocks.length)} audio packets for a ${(expectedDurationMs / 1000).toFixed(1)} s file (expected at least ~${String(Math.floor(Math.max(2, expectedAudioPackets * 0.5)))})`,
    );
  }

  /**
   * ---- audio/video alignment ----
   *
   * The P5b question is not "is there an audio track" but "does it line up with the picture". Two
   * ways to answer it, and only one is available here without a decoder for Opus:
   *
   *  - **Sample-accurate:** decode both tracks and cross-correlate. Needs an Opus decoder, which
   *    this build does not have, so it is honestly out of reach rather than skipped quietly.
   *  - **Container-level:** compare the *timestamps of the blocks*, which the muxer wrote and the
   *    demuxer read back. That establishes that the audio starts where the video starts and covers
   *    the same span. It cannot detect a codec's internal pre-skip, and the check says so in its
   *    detail text rather than claiming more.
   *
   * A systematic offset here is the classic muxer bug — a `TimecodeScale` error, a missing cluster
   * relative timecode, audio written in microseconds among milliseconds — and every one of those
   * shows up as a first-block delta in the hundreds or thousands of milliseconds.
   */
  if (expectation.expectAudio && audioTrack) {
    const audioBlocks = demuxed.blocks.filter((b) => b.track === audioTrack.number);
    if (audioBlocks.length > 0 && videoBlocks.length > 0) {
      /**
       * Derived here rather than reused from the timing block above, because that one is inside a
       * branch that requires two video frames. A one-frame file still has audio worth aligning.
       */
      const frameMs = 1000 / expectation.fps;
      const firstAudioMs = audioBlocks[0]!.timeMs;
      const firstVideoMs = videoBlocks[0]!.timeMs;
      const startDeltaMs = Math.abs(firstAudioMs - firstVideoMs);
      /**
       * Tolerance of one video frame. Both tracks start at t=0 in a correct file; a frame of slack
       * covers the encoder choosing to emit its first packet one frame in. Anything larger means the
       * tracks were assembled on different time bases, which is a real sync error rather than
       * rounding.
       */
      const tolerance = frameMs;
      push(
        'audio and video start together',
        startDeltaMs <= tolerance ? 'pass' : 'fail',
        `first audio packet at ${firstAudioMs.toFixed(1)} ms, first video frame at ${firstVideoMs.toFixed(1)} ms (delta ${startDeltaMs.toFixed(1)} ms, tolerance ${tolerance.toFixed(1)} ms)`,
      );

      const lastAudioMs = audioBlocks[audioBlocks.length - 1]!.timeMs;
      const lastVideoMs = videoBlocks[videoBlocks.length - 1]!.timeMs;
      /**
       * The audio must cover the picture, to within a few packets. A soundtrack that stops early is
       * as wrong as one that never started, and it is the more common failure: the video encoder
       * flushes and the audio encoder's tail is never drained.
       */
      const endDeltaMs = Math.abs(lastAudioMs - lastVideoMs);
      const endTolerance = Math.max(frameMs * 2, 60);
      push(
        'audio covers the picture',
        endDeltaMs <= endTolerance ? 'pass' : 'fail',
        `last audio packet at ${lastAudioMs.toFixed(1)} ms, last video frame at ${lastVideoMs.toFixed(1)} ms (delta ${endDeltaMs.toFixed(1)} ms, tolerance ${endTolerance.toFixed(1)} ms)`,
      );
    }
  }

  // ---- decode and pixel comparison ------------------------------------------------------------
  const sampleFrames = expectation.sampleFrames ?? [];
  if (sampleFrames.length === 0) {
    push('sampled frames decode', 'skip', 'no sample frames were requested');
  } else if (!decodeFrame) {
    push(
      'sampled frames decode',
      'skip',
      'no decoder was supplied — this run did not read the frames back, so payload decodability is unverified',
    );
  } else {
    /**
     * Every sampled frame is decoded from its **keyframe predecessor** onwards. A P-frame cannot be
     * decoded alone; submitting it to a fresh decoder produces nothing, and treating that "nothing"
     * as a failure would blame the file for the verifier's mistake.
     */
    /**
     * ## Why the sample set is turned into contiguous runs
     *
     * A delta frame cannot be decoded without every frame between it and its keyframe. So each
     * sample forces a run starting at the nearest preceding keyframe. The naive implementation
     * decodes one run per sample — and when two samples fall inside the same GOP, the second run
     * re-submits frames the decoder has already consumed. The browser's decoder then either
     * rejects the rewind ("a key frame is required") or silently produces nothing, and the
     * verifier reports a failure on a perfectly good file.
     *
     * Merging overlapping runs into one monotonically increasing pass fixes it: each frame is
     * submitted exactly once, in order, exactly as a player would.
     */
    const keyframeIndices = videoBlocks.map((b, i) => (b.isKey ? i : -1)).filter((i) => i >= 0);
    const runStarts = sampleFrames.map((frameIndex) => [...keyframeIndices].reverse().find((k) => k <= frameIndex) ?? 0);
    const runEnds = sampleFrames.map((frameIndex) => frameIndex);
    const merged: { start: number; end: number }[] = [];
    for (let i = 0; i < sampleFrames.length; i += 1) {
      const start = runStarts[i]!;
      const end = runEnds[i]!;
      const last = merged[merged.length - 1];
      if (last && start <= last.end) last.end = Math.max(last.end, end);
      else merged.push({ start, end });
    }

    let decodedCount = 0;
    let worstDecodeError: string | null = null;
    /** The decoded pixels of each sampled frame, kept only for the frames that are compared. */
    const decodedSamples = new Map<number, RgbaImage>();

    for (const frameIndex of sampleFrames) {
      if (frameIndex < 0 || frameIndex >= videoBlocks.length) {
        push('sampled frames decode', 'fail', `sample frame ${String(frameIndex)} is outside the file's ${String(videoBlocks.length)} frames`);
        decodedCount = -1;
        break;
      }
    }

    if (decodedCount === 0) {
      /**
       * ## Submit first, flush, then collect
       *
       * The obvious loop — `for each frame: await decodeFrame(frame)` — deadlocks on a decoder that
       * holds frames. The await for frame *n* blocks until frame *n* is emitted, and a decoder is
       * entitled to hold frame *n* until it is flushed; flush is only reached after the loop; the
       * loop never finishes. That is not a hypothetical: it is what stalled a real export at
       * "Exporting — 100%" with no file and no way to cancel.
       *
       * So the run is submitted without awaiting, the decoder is drained, and only then are the
       * promises collected. Both orders produce the same output for an eager decoder, and only this
       * one terminates for a withholding one.
       */
      const submitted: { index: number; promise: Promise<RgbaImage | null> }[] = [];
      try {
        for (const run of merged) {
          for (let i = run.start; i <= run.end; i += 1) {
            const block = videoBlocks[i]!;
            /**
             * Keyed by submission index. A reordering decoder emits frames tagged with the timestamp
             * they were submitted under and the adapter resolves on that key, so pairing by arrival
             * order here would compare the wrong frame and report a large error on a correct encode.
             */
            submitted.push({
              index: i,
              promise: decodeFrame({ data: blockData(bytes, block), isKey: block.isKey }, i),
            });
          }
        }
      } catch (error) {
        worstDecodeError = error instanceof Error ? error.message : String(error);
      }

      /**
       * Drain on **both** paths. A decoder that failed part-way is still holding whatever it decoded
       * before the failure, and those waits have to be released or the export hangs in the failing
       * case — the one the operator is actually waiting to hear about.
       */
      if (flushDecoder) {
        try {
          await flushDecoder();
        } catch (error) {
          worstDecodeError = worstDecodeError ?? (error instanceof Error ? error.message : String(error));
        }
      }

      /**
       * ## Why each wait has a deadline
       *
       * The submit-then-flush order removes the deadlock for a *well-behaved* decoder. It does not
       * remove it in general: a decoder with no `flush` to offer, or one that wedged, can leave a
       * submitted frame unresolved forever, and `await entry.promise` would then wait forever.
       *
       * A verifier that can hang is worse than a verifier that reports a missing frame, because the
       * hang has no failure, no message and no cancellation — the operator sees a progress bar at
       * 100% and no file. Frames that do not arrive within the deadline are recorded as missing and
       * the corresponding check fails, which is a true statement about what was read back.
       */
      const deadlineMs = 5_000;

      for (const entry of submitted) {
        try {
          const image = await withDeadline(entry.promise, deadlineMs, entry.index);
          if (image && sampleFrames.includes(entry.index)) decodedSamples.set(entry.index, image);
        } catch (error) {
          worstDecodeError = worstDecodeError ?? (error instanceof Error ? error.message : String(error));
        }
      }

      decodedCount = decodedSamples.size;
      /**
       * No flush supplied and frames missing: say so. The verifier cannot distinguish a frame the
       * file does not contain from one the decoder is still holding, and guessing that it is the
       * file's fault would be a fabricated failure.
       */
      if (decodedCount < sampleFrames.length && !flushDecoder && worstDecodeError === null) {
        worstDecodeError =
          'no decoder flush was supplied, so frames the decoder was still holding could not be read back';
      }
    }

    if (decodedCount === -1) {
      // Range check already pushed its own failure.
    } else if (decodedCount === sampleFrames.length) {
      push('sampled frames decode', 'pass', `${String(decodedCount)} sampled frame(s) decoded back to pixels`);
    } else {
      push('sampled frames decode', 'fail', `${String(decodedCount)} of ${String(sampleFrames.length)} sampled frames decoded${worstDecodeError ? `: ${worstDecodeError}` : ''}`);
    }

    if (compare && decodedCount === sampleFrames.length) {
      let worstError = 0;
      let compared = 0;
      let dimensionMismatch: string | null = null;
      for (const frameIndex of sampleFrames) {
        const decoded = decodedSamples.get(frameIndex);
        if (!decoded) continue;
        if (decoded.width !== expectation.width || decoded.height !== expectation.height) {
          dimensionMismatch = `decoded ${String(decoded.width)}×${String(decoded.height)}, expected ${String(expectation.width)}×${String(expectation.height)}`;
          break;
        }
        const result = await compare(decoded, frameIndex);
        if (!result) continue;
        if (result.referenceWidth !== expectation.width || result.referenceHeight !== expectation.height) {
          dimensionMismatch = `the source frame is ${String(result.referenceWidth)}×${String(result.referenceHeight)}, expected ${String(expectation.width)}×${String(expectation.height)}`;
          break;
        }
        worstError = Math.max(worstError, result.meanAbsError);
        compared += 1;
      }
      if (dimensionMismatch) {
        push('decoded pixels match the render', 'fail', dimensionMismatch);
      } else if (compared === 0) {
        push('decoded pixels match the render', 'skip', 'the comparison produced no result for any sampled frame');
      } else {
        /**
         * Tolerance of 12/255 mean absolute error reflects VP8/VP9 at a modest bitrate: a correct
         * encode of a detailed frame is not pixel-exact. What the check is looking for is not
         * compression noise but a *wrong frame* — blank, black, shifted, or the wrong scene — all of
         * which produce errors an order of magnitude larger than this.
         */
        const tolerance = 12;
        push(
          'decoded pixels match the render',
          worstError <= tolerance ? 'pass' : 'fail',
          `worst mean absolute error across ${String(compared)} frame(s) is ${worstError.toFixed(2)}/255 (tolerance ${String(tolerance)})`,
        );
      }
    }
  }

  const ok = checks.every((c) => c.status !== 'fail');
  const measured = {
    videoFrames: demuxed.videoBlockCount,
    audioFrames: demuxed.audioBlockCount,
    durationMs: (demuxed.videoBlockCount / expectation.fps) * 1000,
    width: videoTrack?.width ?? null,
    height: videoTrack?.height ?? null,
    clusterCount: demuxed.clusterCount,
    byteLength: bytes.length,
  };

  return { ok, checks, demuxError: null, demuxed, measured };
}

/** A short, stable digest of a buffer. FNV-1a, 32-bit, hex. Enough to tell two runs apart. */
export function digest(bytes: Uint8Array): string {
  const running = createDigest();
  running.update(bytes);
  return running.value();
}

/**
 * The same digest, fed in pieces — for a file that is streamed to disk and never whole in memory
 * (R7.4). `digest(a ++ b)` equals `update(a); update(b); value()`.
 */
export function createDigest(): { update(bytes: Uint8Array): void; value(): string } {
  let hash = 0x811c9dc5;
  return {
    update(bytes) {
      for (let i = 0; i < bytes.length; i += 1) {
        hash ^= bytes[i]!;
        hash = Math.imul(hash, 0x01000193) >>> 0;
      }
    },
    value: () => hash.toString(16).padStart(8, '0'),
  };
}
