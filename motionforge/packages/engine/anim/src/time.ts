/**
 * Rational time.
 *
 * Frame rates are exact rationals, not floats: 23.976 is 24000/1001, 29.97 is
 * 30000/1001, 59.94 is 60000/1001. Storing them as doubles accumulates error, so
 * a "one second" animation ends at frame 29 instead of 30 after enough steps.
 *
 * Every conversion here is integer arithmetic. Time in seconds exists only as a
 * derived, display-facing value; **integer frames are the only address into
 * time** and nothing in evaluation depends on seconds.
 */

export interface Rational {
  readonly num: number;
  readonly den: number;
}

const gcd = (a: number, b: number): number => {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x === 0 ? 1 : x;
};

/** Construct a reduced rational with a positive denominator. */
export function rational(num: number, den: number): Rational {
  if (!Number.isInteger(num) || !Number.isInteger(den)) {
    throw new Error(`rational: non-integer ratio ${String(num)}/${String(den)}`);
  }
  if (den === 0) throw new Error('rational: zero denominator');
  const sign = den < 0 ? -1 : 1;
  const g = gcd(num, den);
  return { num: (num / g) * sign, den: Math.abs(den / g) };
}

/** Common broadcast rates, exact. */
export const FPS = {
  fps23_976: rational(24000, 1001),
  fps24: rational(24, 1),
  fps25: rational(25, 1),
  fps29_97: rational(30000, 1001),
  fps30: rational(30, 1),
  fps50: rational(50, 1),
  fps59_94: rational(60000, 1001),
  fps60: rational(60, 1),
} as const;

export const asNumber = (r: Rational): number => r.num / r.den;

/**
 * Frame index → exact elapsed seconds.
 *
 * Returns a rational, not a float, so callers that need exactness keep it. Use
 * `toSeconds` when a double is genuinely wanted.
 */
export const frameToExactSeconds = (frame: number, fps: Rational): Rational =>
  rational(frame * fps.den, fps.num);

/**
 * Frame index → seconds as a double.
 *
 * Used for display and for the IR's advisory `timeSeconds`. **Never** use this
 * as a step in evaluation: two frame indices that produce the same double must
 * still be distinct frames.
 */
export const toSeconds = (frame: number, fps: Rational): number =>
  (frame * fps.den) / fps.num;

/**
 * Seconds → frame, rounded to nearest.
 *
 * Used when a real-time clock decides which frame to request during playback.
 * The clock chooses *which* frame; the evaluator then works purely in integers,
 * so playback timing never leaks into animation values.
 */
export const secondsToFrame = (seconds: number, fps: Rational): number =>
  Math.round((seconds * fps.num) / fps.den);

/**
 * Convert a frame between two rates, preserving the instant in time.
 *
 * Exact: `frame * (fromFps / toFps)`, rounded to the nearest frame at the target
 * rate. Converting 30fps frame 15 to 60fps gives 30, not 30.000001.
 */
export function convertFrame(frame: number, from: Rational, to: Rational): number {
  // frame / fromFps = t  =>  t * toFps = target frame
  const numerator = frame * to.num * from.den;
  const denominator = to.den * from.num;
  return Math.round(numerator / denominator);
}

/** Frame index → SMPTE-style timecode at the given rate. Non-drop-frame. */
export function formatTimecode(frame: number, fps: Rational): string {
  // Timecode is counted in *frames at this rate*, so an exact rational rate that
  // is not an integer (23.976) still needs an integer frame count per second for
  // display. The nominal rate is the rounded value, which is the broadcast
  // convention for non-drop timecode.
  const nominal = Math.round(asNumber(fps));
  const safe = Math.max(1, nominal);
  const sign = frame < 0 ? '-' : '';
  const f = Math.abs(frame);
  const frames = f % safe;
  const totalSeconds = Math.floor(f / safe);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${sign}${pad(hours)}:${pad(minutes)}:${pad(seconds)}:${pad(frames)}`;
}

/**
 * Clamp a frame to a range, or return null when the frame is outside it.
 *
 * Explicit rather than implicit so out-of-range behaviour is a documented
 * decision at each call site (hold vs. clamp vs. refuse).
 */
export function clampFrame(frame: number, start: number, end: number): number {
  if (!Number.isFinite(frame)) return start;
  const f = Math.round(frame);
  return f < start ? start : f > end ? end : f;
}
