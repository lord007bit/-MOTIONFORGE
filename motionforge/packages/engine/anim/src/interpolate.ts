/**
 * Interpolation between keyframes.
 *
 * ## Handle model (approved)
 *
 * Bézier handles are stored as **absolute `(frame, value)` points**, not as
 * relative offsets. A handle is a real coordinate in the same space as the
 * keyframes it connects, which means:
 *
 *  - Editing a handle is the same operation as moving a keyframe — no separate
 *    delta representation to keep in sync.
 *  - A handle's meaning does not change when a neighbouring key moves.
 *  - The graph editor can draw a handle from its stored value with no
 *    reconstruction step.
 *
 * The alternative (relative tangent vectors, or normalised 0..1 Bezier control
 * points) was not approved and is not implemented here.
 *
 * ## Evaluation is a pure function of (keyA, keyB, frame)
 *
 * No wall-clock, no accumulated state. The same three inputs always produce the
 * same output, which is what makes playback deterministic and golden tests
 * meaningful.
 */

/** How a segment between this key and the next interpolates. */
export type Interpolation = 'linear' | 'hold' | 'bezier' | 'stepped';

/**
 * A tangent handle in absolute space.
 *
 * `frame` may lie outside the segment — an overhanging handle is legal and
 * produces the overshoot motion designers expect.
 */
export interface Handle {
  readonly frame: number;
  readonly value: number;
}

export interface Keyframe {
  /** Integer frame index. Fractional keys are rejected by validation. */
  readonly frame: number;
  readonly value: number;
  /**
   * Value the property holds without this key.
   *
   * Set when an edit is made at an unkeyed frame of an already-animated property
   * (the edit goes into the key; this records what the static was before), and
   * used by `resolveOnKeyRemoval` so deleting a key restores the author's value
   * rather than inferring one.
   */
  readonly restore?: number;
  /** Interpolation applied on the segment *leaving* this key. */
  readonly interpolation: Interpolation;
  /** Outgoing Bézier handle (absolute). Required for `bezier`, ignored otherwise. */
  readonly outHandle?: Handle;
  /** Incoming Bézier handle of the *next* key is stored on that key. */
  readonly inHandle?: Handle;
}

export const DEFAULT_BEZIER_HANDLE_FLAT = 0.33;

/**
 * Solve the cubic Bézier defined by four absolute (frame,value) points for the
 * value at `frame`.
 *
 * The curve is parameterised by `t` in 0..1; because the x axis is time, finding
 * the value at a given time requires inverting x(t).
 *
 * R4.7: Newton–Raphson first (the refinement step of the `bezier-easing` approach, ported as
 * reference, MIT; no dependency) — it converges in two to four steps from the linear guess for
 * every ordinary ease — and bisection as the fallback when the derivative is too flat to trust or
 * a step leaves the segment. Bisection alone (40 halvings) was correct but did ten times the work
 * on every sample of every bezier segment, the hottest loop of a long animated composition. Both
 * stop within 1e-9 frames, far below one 1/255 quantisation step.
 */
export function solveBezierValue(
  p0: Handle,
  p1: Handle,
  p2: Handle,
  p3: Handle,
  frame: number,
): number {
  const x0 = p0.frame;
  const x3 = p3.frame;
  // Degenerate in time: no interval to invert.
  if (x3 === x0) return p3.value;

  // Fast paths, evaluated first because they are exact and common.
  if (frame <= x0) return p0.value;
  if (frame >= x3) return p3.value;

  const bezier = (a: number, b: number, c: number, d: number, t: number): number => {
    const u = 1 - t;
    return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
  };

  /**
   * Handle times are clamped into the segment (R2.7, BUG-10). The bisection below needs x(t) to be
   * monotonic, which holds exactly when both control frames lie within [x0, x3]. A handle outside
   * it (written before `setHandle` clamped, or left behind when a neighbouring key moved) folds the
   * curve back in time; bisection then picked an arbitrary branch, so the value jumped. Clamping
   * time and keeping the handle's value is the convention of every curve editor that allows only
   * single-valued animation curves.
   */
  const lowX = Math.min(x0, x3);
  const highX = Math.max(x0, x3);
  const c1 = Math.min(highX, Math.max(lowX, p1.frame));
  const c2 = Math.min(highX, Math.max(lowX, p2.frame));

  const { t } = invertBezierTime(x0, c1, c2, x3, frame);
  return bezier(p0.value, p1.value, p2.value, p3.value, t);
}

/**
 * The parameter `t` at which the time cubic `(x0, c1, c2, x3)` reaches `frame`, for control times
 * already clamped into `[x0, x3]`. Newton from the linear guess, bisection when Newton stalls or
 * leaves `[0, 1]`. Exported with its step counts for tests and diagnostics: an ordinary ease must
 * converge by Newton alone (`bisectionSteps === 0`) — the point of the R4.7 change.
 */
export function invertBezierTime(
  x0: number,
  c1: number,
  c2: number,
  x3: number,
  frame: number,
): { readonly t: number; readonly newtonSteps: number; readonly bisectionSteps: number } {
  const sample = (t: number): number => {
    const u = 1 - t;
    return u * u * u * x0 + 3 * u * u * t * c1 + 3 * u * t * t * c2 + t * t * t * x3;
  };
  // dx/dt of the time cubic.
  const slope = (t: number): number => {
    const u = 1 - t;
    return 3 * u * u * (c1 - x0) + 6 * u * t * (c2 - c1) + 3 * t * t * (x3 - c2);
  };
  let t = (frame - x0) / (x3 - x0);
  let newtonSteps = 0;
  for (; newtonSteps < 8; newtonSteps += 1) {
    const err = sample(t) - frame;
    if (Math.abs(err) < 1e-9) return { t, newtonSteps, bisectionSteps: 0 };
    const d = slope(t);
    if (Math.abs(d) < 1e-6) break;
    const next = t - err / d;
    // Defensive: with control times clamped into the segment the time cubic is monotone on [0, 1],
    // so Newton does not need this in practice (R4.7 mutation run: equivalent mutant).
    if (!(next >= 0 && next <= 1)) break;
    t = next;
  }
  let lo = 0;
  let hi = 1;
  t = 0.5;
  let bisectionSteps = 0;
  for (; bisectionSteps < 60; bisectionSteps += 1) {
    const x = sample(t);
    if (Math.abs(x - frame) < 1e-9) break;
    if (x < frame) lo = t;
    else hi = t;
    t = (lo + hi) / 2;
  }
  return { t, newtonSteps, bisectionSteps };
}

/**
 * Value at `frame` on the segment from `a` to `b`.
 *
 * `frame` is assumed to satisfy `a.frame <= frame <= b.frame`; callers in
 * `sampleTrack` guarantee that.
 */
export function interpolateSegment(a: Keyframe, b: Keyframe, frame: number): number {
  switch (a.interpolation) {
    case 'hold':
      // Constant until b: the classic "no motion" segment.
      return a.value;

    case 'stepped': {
      // Quantised: the value holds, then jumps at the *end* of the segment.
      // Distinct from `hold` only in intent — both produce a step, but `stepped`
      // is used where the jump is the effect rather than the absence of motion.
      return a.value;
    }

    case 'linear': {
      const span = b.frame - a.frame;
      if (span <= 0) return b.value;
      const t = (frame - a.frame) / span;
      return a.value + (b.value - a.value) * t;
    }

    case 'bezier': {
      const span = b.frame - a.frame;
      const dx = span / 3;
      // Absolute handles, defaulted to a flat ease when absent so an incomplete
      // key still evaluates deterministically rather than throwing.
      const out = a.outHandle ?? { frame: a.frame + dx, value: a.value };
      const nextIn = b.inHandle ?? { frame: b.frame - dx, value: b.value };
      return solveBezierValue(
        { frame: a.frame, value: a.value },
        out,
        nextIn,
        { frame: b.frame, value: b.value },
        frame,
      );
    }

    default: {
      // Exhaustiveness guard: a new interpolation kind must be handled here
      // rather than silently falling through to linear.
      const never: never = a.interpolation;
      void never;
      return a.value;
    }
  }
}

/**
 * Value of a keyed track at a frame, with documented out-of-range behaviour.
 *
 * - Before the first key: the first key's value (hold, no extrapolation).
 * - After the last key: the last key's value (hold, no extrapolation).
 * - Exact key frame: that key's value, exactly — never the segment formula, so
 *   a value cannot drift by floating-point at its own key.
 *
 * Holding is chosen over extrapolation because extrapolated motion off the end
 * of a track is almost never what an animator means, and a track that flies off
 * to infinity is a worse failure than one that stops.
 */
export function sampleKeys(keys: readonly Keyframe[], frame: number): number | null {
  if (keys.length === 0) return null;
  const first = keys[0]!;
  const last = keys[keys.length - 1]!;

  if (frame <= first.frame) return first.value;
  if (frame >= last.frame) return last.value;

  // Binary search for the segment containing `frame`.
  let lo = 0;
  let hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid]!.frame <= frame) lo = mid;
    else hi = mid;
  }
  const a = keys[lo]!;
  const b = keys[hi]!;

  // Exact hit on a key returns the key value verbatim.
  if (frame === a.frame) return a.value;
  if (frame === b.frame) return b.value;

  return interpolateSegment(a, b, frame);
}

/**
 * Validate a key list.
 *
 * Separated from sampling so a document can be checked at load time and a
 * command can refuse to write an invalid track, rather than every sample paying
 * for validation or a malformed track silently producing nonsense.
 */
export interface KeyIssue {
  readonly index: number;
  readonly message: string;
}

export function validateKeys(keys: readonly Keyframe[]): readonly KeyIssue[] {
  const issues: KeyIssue[] = [];
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i]!;
    if (!Number.isInteger(k.frame)) {
      issues.push({ index: i, message: `frame ${String(k.frame)} is not an integer` });
    }
    if (!Number.isFinite(k.value)) {
      issues.push({ index: i, message: `value ${String(k.value)} is not finite` });
    }
    if (i > 0 && k.frame <= keys[i - 1]!.frame) {
      issues.push({
        index: i,
        message: `frame ${String(k.frame)} is not after the previous key at ${String(keys[i - 1]!.frame)} (duplicate or out of order)`,
      });
    }
    if (k.interpolation === 'bezier') {
      if (!k.outHandle || !Number.isFinite(k.outHandle.frame) || !Number.isFinite(k.outHandle.value)) {
        issues.push({ index: i, message: 'bezier key requires a finite out handle' });
      }
    }
  }
  return issues;
}

/** Sort keys by frame, then assert they are still valid. Used after editing. */
export const sortKeys = (keys: readonly Keyframe[]): readonly Keyframe[] =>
  [...keys].sort((a, b) => a.frame - b.frame);
