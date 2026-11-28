/**
 * CPU/GPU parity tolerances, as code rather than as prose in a report.
 *
 * ## Where the numbers come from
 *
 * `docs/quality/determinism-policy.md` §4.2, measured by `tools/parity.mjs` against
 * `docs/evidence/stage8/parity.json`:
 *
 * | Steps | max |Δy| | max |Δvy| |
 * |---|---|---|
 * | 1   | 7.45e-9 | 4.77e-7 |
 * | 10  | 4.77e-7 | 3.82e-6 |
 * | 60  | 0       | 3.05e-5 |
 * | 300 | 0       | 1.22e-4 |
 *
 * Position agrees exactly after a few steps — both backends perform the same IEEE-754
 * single-precision sequence — and velocity drifts as `√n` because the CPU accumulates in
 * doubles between stores while the GPU accumulates in `f32` registers.
 *
 * ## Why velocity gets a tolerance and position does not
 *
 * Because that is what was measured. Giving position a tolerance "for safety" would mean a
 * genuine positional defect — a transposed axis, a missed step — could hide inside it, and
 * position is the only one of the two the viewer sees.
 *
 * ## The headroom, and the prohibition
 *
 * `1e-3` is roughly eight times the worst observed velocity difference at 300 steps: enough to
 * survive a different floating-point unit on a different GPU, small enough that a step of
 * magnitude `g·dt = 5` cannot pass through it. **These constants must not be increased to make
 * a failing comparison pass.** A failure beyond them is a defect in one of the two executors;
 * find which.
 */

/** Positions must agree exactly. Any difference is a defect, not drift. */
export const PARTICLE_POSITION_TOLERANCE = 0;

/**
 * Velocity may differ by this much, in composition pixels per second.
 *
 * Set from measurement (§4.2), with ~8× headroom over the worst observed value at 300 steps.
 */
export const PARTICLE_VELOCITY_TOLERANCE = 1e-3;

/** The step count above which the measured tolerances were not verified. */
export const PARITY_MEASURED_MAX_STEPS = 300;

export interface ParityComparison {
  readonly maxPositionDelta: number;
  readonly maxVelocityDelta: number;
  readonly steps: number;
}

export interface ParityVerdict {
  readonly ok: boolean;
  readonly problems: readonly string[];
}

/**
 * Judge a CPU/GPU comparison against the measured tolerances.
 *
 * Returns every problem rather than the first: a parity failure usually shows up in several
 * particles at once, and reporting one at a time turns a diagnosis into a guessing game.
 */
export function checkParity(comparison: ParityComparison): ParityVerdict {
  const problems: string[] = [];
  if (comparison.steps > PARITY_MEASURED_MAX_STEPS) {
    problems.push(
      `parity was measured to ${String(PARITY_MEASURED_MAX_STEPS)} steps; ${String(comparison.steps)} steps is unverified, so this comparison proves nothing about it`,
    );
  }
  if (comparison.maxPositionDelta > PARTICLE_POSITION_TOLERANCE) {
    problems.push(
      `position differs by ${comparison.maxPositionDelta.toExponential(3)}; positions must be exact (no tolerance)`,
    );
  }
  if (comparison.maxVelocityDelta > PARTICLE_VELOCITY_TOLERANCE) {
    problems.push(
      `velocity differs by ${comparison.maxVelocityDelta.toExponential(3)}, beyond the measured tolerance ${PARTICLE_VELOCITY_TOLERANCE.toExponential(1)}`,
    );
  }
  return { ok: problems.length === 0, problems };
}
