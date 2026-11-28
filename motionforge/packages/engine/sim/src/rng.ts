/**
 * Seeded randomness: one stream per purpose, addressable by particle, replayable forever.
 *
 * ## The requirement that shapes this file
 *
 * The evaluator is asked for **arbitrary frames**, out of order, and its result must not
 * depend on what was asked before. A particle system that advances a single global RNG as it
 * steps is therefore unusable: asking for frame 100 then frame 10 would give frame 10
 * different particles than asking for frame 10 first. Two of the acceptance criteria —
 * "deterministic frame evaluation" and "arbitrary frames out of order" — fail together if the
 * randomness is a running stream.
 *
 * So randomness here is a **pure function of (seed, particle id, purpose)**: `rand(seed, id,
 * stream)` with no state that advances. Two consequences:
 *
 * - A particle's lifetime, size and velocity are decided when it is *created*, and a re-run
 *   that creates the same particle computes the same values, in any order.
 * - A GPU kernel can compute them too, from the same three integers, without a random-number
 *   buffer to upload. This is what makes CPU/GPU parity possible at all.
 *
 * ## The hash
 *
 * `splitmix32`-style finalisation on a mixed tuple: cheap (a few integer ops, no allocation),
 * well-distributed for sequential ids, and identical in JS and WGSL because it is pure `u32`
 * arithmetic. WGSL's `u32` wraps exactly like JavaScript's `Math.imul`-based version here;
 * that is deliberate, because a hash that overflows differently on the two backends would
 * produce *different particles*, not merely different rounding.
 */

/** Independent random streams. One per decision, so adding a decision cannot shift another. */
export const RNG_STREAM = Object.freeze({
  /** Direction of emission. */
  direction: 0,
  /** Speed multiplier on the emitter's base speed. */
  speed: 1,
  /** Lifetime multiplier. */
  lifetime: 2,
  /** Initial size multiplier. */
  size: 3,
  /** Initial rotation. */
  rotation: 4,
  /** Angular velocity. */
  spin: 5,
  /** Emission position jitter inside the emitter shape. */
  position: 6,
  /** Colour variation. */
  colour: 7,
});

export type RngStream = (typeof RNG_STREAM)[keyof typeof RNG_STREAM];

const GOLDEN = 0x9e3779b9;

/**
 * A `u32` hash of three `u32` inputs.
 *
 * Kept small enough to mirror operation-for-operation in WGSL (`kernel.wgsl` has the same
 * function). If you change one, change both, and run the parity test — it will tell you.
 */
export function hash3(a: number, b: number, c: number): number {
  let h = (a | 0) ^ Math.imul(b | 0, GOLDEN);
  h = (h ^ (h >>> 16)) | 0;
  h = Math.imul(h, 0x85ebca6b) | 0;
  h ^= Math.imul(c | 0, 0xc2b2ae35);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 0x27d4eb2d) | 0;
  h = (h ^ (h >>> 16)) | 0;
  // `>>> 0` so callers get an unsigned 32-bit value, matching WGSL's u32.
  return h >>> 0;
}

/**
 * Uniform in `[0, 1)` from a hash.
 *
 * Dividing by `2^32` rather than `2^32 − 1` keeps the value strictly below 1, so a caller
 * multiplying by a count can never index one past the end.
 */
export function rand01(seed: number, particleId: number, stream: number): number {
  return hash3(seed | 0, particleId | 0, (stream * GOLDEN) | 0) / 4294967296;
}

/** Uniform in `[min, max)`. */
export function randRange(seed: number, particleId: number, stream: number, min: number, max: number): number {
  return min + (max - min) * rand01(seed, particleId, stream);
}

/**
 * A **streamed** generator for decisions that are not per-particle.
 *
 * Emission asks "does a particle start on this step?" — a decision about a *tick*, not about a
 * particle that already exists. It still must be replayable, so it is seeded by (seed, tick)
 * rather than by particle id. Named separately from `rand01` because confusing the two is how
 * an emitter stops being deterministic.
 */
export function randAtTick(seed: number, tick: number, stream: number): number {
  return rand01(seed, tick, stream);
}
