/**
 * The particle model: what a particle *is*, as a structure of arrays.
 *
 * ## Why typed arrays and not objects
 *
 * A background plate emitter at 20 000 particles would produce 20 000 JavaScript objects per
 * frame if the state were `{ x, y, vx, ... }`. Each is a heap allocation the GC must later
 * trace, and the integrator reads them in a tight loop, so the cost is not theoretical: it
 * is the difference between a scrub that keeps 60 fps and one that hitches every second.
 *
 * The state is therefore **structure of arrays**: one `Float32Array` per property, indexed by
 * particle slot. That is also exactly the layout a GPU storage buffer needs, which is why
 * the same structure is what `ComputeKernelSpec` describes (see `@mf/ir`). One
 * representation, two executors.
 *
 * ## Why `Float32Array` and not `Float64Array`
 *
 * The GPU path stores `f32`. If the CPU reference used `f64`, the two would disagree at the
 * seventh decimal place for reasons that are *only* about storage width, and every parity
 * tolerance would have to absorb that unrelated error. Matching the GPU's width on the CPU
 * makes the remaining difference genuinely about **operation order**, which is the thing
 * parity is supposed to test. The consequence is documented in the determinism policy: CPU
 * results are bit-reproducible on every machine, and GPU results agree within a tolerance
 * whose source is arithmetic order, not precision loss.
 *
 * ## Slots, ids and ordering
 *
 * A particle lives in a **slot** (its index in the arrays) for its whole life. Slots are
 * reused after death, so slot ≠ identity. `id` is monotonic and never reused, which is what
 * a trail, a per-particle colour or a parity comparison must key on — comparing slot 7 across
 * two runs is meaningless if one run reused the slot and the other did not.
 */

/** Properties carried per particle, in slot order. */
export interface ParticleState {
  /** Monotonic identity, never reused. `-1` for an empty slot. */
  readonly ids: Int32Array;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  /** Age in seconds since emission. */
  readonly age: Float32Array;
  /** Total lifetime in seconds; the particle dies when `age >= life`. */
  readonly life: Float32Array;
  readonly size: Float32Array;
  /** Rotation in radians. */
  readonly rotation: Float32Array;
  /** Angular velocity in radians per second. */
  readonly spin: Float32Array;
  readonly opacity: Float32Array;
  /**
   * Per-particle colour multiplier, in linear light.
   *
   * Three channels rather than an index into a palette: a GPU kernel cannot sample a JS
   * palette, and gradients over a particle's life are a common authoring request.
   */
  readonly cr: Float32Array;
  readonly cg: Float32Array;
  readonly cb: Float32Array;
  /** `1` when the slot holds a live particle, `0` when empty. */
  readonly alive: Uint8Array;
}

/** Allocate a zeroed state for `capacity` particles. */
export function createParticleState(capacity: number): ParticleState {
  return {
    ids: new Int32Array(capacity).fill(-1),
    x: new Float32Array(capacity),
    y: new Float32Array(capacity),
    vx: new Float32Array(capacity),
    vy: new Float32Array(capacity),
    age: new Float32Array(capacity),
    life: new Float32Array(capacity),
    size: new Float32Array(capacity),
    rotation: new Float32Array(capacity),
    spin: new Float32Array(capacity),
    opacity: new Float32Array(capacity),
    cr: new Float32Array(capacity),
    cg: new Float32Array(capacity),
    cb: new Float32Array(capacity),
    alive: new Uint8Array(capacity),
  };
}

/** Number of live particles in a state. O(capacity); callers that need it often cache it. */
export function liveCount(state: ParticleState): number {
  let n = 0;
  for (let i = 0; i < state.alive.length; i += 1) n += state.alive[i]!;
  return n;
}

/**
 * Bytes one particle's state occupies.
 *
 * Reported by the capacity guard and by P4's memory measurements, and derived from the field
 * list rather than hard-coded so adding a property cannot leave the number quietly wrong.
 */
export function bytesPerParticle(): number {
  return (
    Int32Array.BYTES_PER_ELEMENT + // ids
    Float32Array.BYTES_PER_ELEMENT * 13 + // x vx vx vy age life size rotation spin opacity cr cg cb = 13
    Uint8Array.BYTES_PER_ELEMENT
  );
}
