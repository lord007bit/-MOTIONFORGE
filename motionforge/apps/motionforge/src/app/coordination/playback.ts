/**
 * Playback clock.
 *
 * The clock decides **which frame to request**; it never decides what a frame
 * contains. Animation values come from `@mf/anim` evaluated at an integer frame,
 * so a slow machine and a fast machine show the same thing at frame 42.
 *
 * ## Why the frame is computed from elapsed time, not incremented
 *
 * Incrementing by one per tick drifts: a browser that delivers 59 callbacks in a
 * second at 60fps loses a frame every second, and the error compounds. Instead,
 * elapsed wall-clock time is converted to an absolute frame index each tick, so a
 * dropped callback skips frames rather than slowing the animation down. The
 * clock is allowed to consult real time; the evaluator is not.
 *
 * `advanceFrom` is a pure function so this policy is unit-testable without a
 * browser or a timer.
 */
import type { Rational } from '@mf/anim';

/**
 * Given a playback start time and the current time, which frame should be shown?
 *
 * Pure. No clock access — the caller supplies both timestamps.
 *
 * @param startTimeMs   when playback started (performance.now())
 * @param nowMs         now
 * @param startFrame    frame that was showing when play started
 * @param fps           exact rational frame rate
 * @param rangeStart    inclusive first frame of the playback range
 * @param rangeEnd      inclusive last frame of the playback range
 * @param loop          whether to wrap at the end instead of stopping
 */
export function frameForElapsed(
  startTimeMs: number,
  nowMs: number,
  startFrame: number,
  fps: Rational,
  rangeStart: number,
  rangeEnd: number,
  loop: boolean,
): { frame: number; ended: boolean } {
  const span = rangeEnd - rangeStart;
  if (!(span > 0)) return { frame: rangeStart, ended: false };

  const elapsedMs = Math.max(0, nowMs - startTimeMs);
  // Convert elapsed milliseconds to a whole number of frames using the exact
  // rational rate. secondsToFrame rounds to the nearest frame, so a callback that
  // arrives fractionally early does not step backwards.
  const elapsedFrames = Math.floor((elapsedMs * fps.num) / (1000 * fps.den));
  const relative = startFrame - rangeStart + elapsedFrames;

  if (relative <= span) {
    return { frame: rangeStart + relative, ended: false };
  }

  if (loop) {
    // Wrap within the range; the modulo keeps the phase correct even if several
    // frames were skipped.
    return { frame: rangeStart + (relative % (span + 1)), ended: false };
  }

  return { frame: rangeEnd, ended: true };
}
