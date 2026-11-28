/**
 * How much work a *view* is willing to do for one frame.
 *
 * ## Why this is an evaluation input and not a document field
 *
 * The same project must render the same picture for everyone who opens it. If the number of
 * particles drawn were stored in the file, then a project authored on a fast machine would
 * open showing 20 000 particles on a laptop that can only draw 2 000 — or, worse, would render
 * *differently* depending on who saved it last. Preview quality is a property of the viewer,
 * like the zoom level, and it is passed in at evaluation time.
 *
 * The brief states the rule directly: **particle LOD is a render-time parameter derived from
 * `EvaluationMode`, never a stored document property.** This type is what that sentence means
 * in code.
 *
 * ## What it does *not* change
 *
 * Evaluation mode changes **how much of a simulation is drawn**, never what the simulation
 * computes. A `draft` frame and a `final` frame contain the same particle *state*; the draft
 * node reports a smaller `budget`. That distinction is what lets the two agree when the export
 * runs at `final` and the preview ran at `draft` — the picture differs by how many particles
 * are visible, not by where any of them are.
 */

/**
 * Viewer quality tier.
 *
 * - `draft` — scrubbing. Fewest instances; the sim runs at the same step size, so the motion
 *   is identical and only the count is reduced.
 * - `preview` — the default playback tier.
 * - `final` — an export or a still. Everything the emitter's capacity allows.
 */
export type EvaluationMode = 'draft' | 'preview' | 'final';

/**
 * Fraction of an emitter's capacity each tier draws.
 *
 * Chosen from the P4 measurements rather than picked: the CPU cost of the simulation is linear
 * in particle count, and 20 000 particles measured ~85 ms per simulated second on the test
 * machine — so a draft tier that draws a quarter of them is what keeps a scrub interactive
 * while leaving the motion untouched. These are *draw* fractions, not simulation fractions:
 * the simulation always runs at full capacity, because a draft frame must agree with a final
 * frame about where every particle is.
 */
export const PARTICLE_BUDGET_FRACTION: Readonly<Record<EvaluationMode, number>> = Object.freeze({
  draft: 0.25,
  preview: 0.6,
  final: 1,
});

/** Absolute floor, so a tiny emitter is not cut down to one particle in draft. */
export const PARTICLE_BUDGET_FLOOR = 32;

/** Deterministic budget for a mode and a capacity. Pure, so a test can assert it directly. */
export function particleBudget(mode: EvaluationMode, capacity: number): number {
  const fraction = PARTICLE_BUDGET_FRACTION[mode];
  return Math.max(Math.min(capacity, PARTICLE_BUDGET_FLOOR), Math.min(capacity, Math.round(capacity * fraction)));
}
