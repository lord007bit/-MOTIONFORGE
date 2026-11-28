/**
 * `ParticleSnapshot`: the one thing the rest of the application is allowed to know about a
 * simulation.
 *
 * ## Why a snapshot and not the live state
 *
 * The renderer must produce the same picture whether the particles came from the CPU executor
 * or a GPU compute pass and readback. If `@mf/render` could see a `ParticleState` it would
 * start reading `age` and `spin` and computing fades itself, and then the GPU path — which
 * has no `age` array to read back, only what it chose to write — would render differently.
 *
 * So the handoff is a **flat, finished description**: positions, sizes, rotations, colours and
 * opacities, already evaluated at the requested time. The renderer draws what it is given.
 * Evaluation of lifetime curves happens in the simulator, once, on either executor.
 *
 * ## Why typed arrays here too
 *
 * A snapshot is copied to the renderer every frame. An array of 20 000 objects would be 20 000
 * allocations per frame, for data that lives one frame. Typed arrays are also directly
 * uploadable to a vertex/instance buffer, which is what the renderer does with them.
 */

export interface ParticleSnapshot {
  /**
   * Identity for each emitted instance, parallel to the other arrays.
   *
   * Never reused within a simulation run, which is what lets a trail follow one particle and
   * what makes a parity comparison meaningful (`slot 3` may be two different particles).
   */
  readonly ids: Int32Array;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly size: Float32Array;
  readonly rotation: Float32Array;
  readonly opacity: Float32Array;
  /** Linear-light colour, three channels per particle. */
  readonly r: Float32Array;
  readonly g: Float32Array;
  readonly b: Float32Array;
  /**
   * Normalised age in `[0, 1)`.
   *
   * Included even though the renderer must *not* use it to compute the fade: it is what the
   * trail renderer uses to decide which history entries are still worth drawing, and what a
   * test uses to assert lifetimes. The fade is already baked into `opacity`.
   */
  readonly age01: Float32Array;
  /** Number of live particles; the arrays may be longer than this. */
  readonly count: number;
  /** Capacity of the backing arrays, so callers never index past the end. */
  readonly capacity: number;
  /**
   * Bumped whenever the simulation's configuration changes.
   *
   * The renderer uses it to invalidate cached buffers and any trail history: a new seed is a
   * different animation, and trails from the old one would smear the discontinuity across the
   * screen.
   */
  readonly revision: number;
}

/** An empty snapshot for a frame with no live particles. Shared, because it is immutable. */
export const EMPTY_SNAPSHOT: ParticleSnapshot = Object.freeze({
  ids: new Int32Array(0),
  x: new Float32Array(0),
  y: new Float32Array(0),
  size: new Float32Array(0),
  rotation: new Float32Array(0),
  opacity: new Float32Array(0),
  r: new Float32Array(0),
  g: new Float32Array(0),
  b: new Float32Array(0),
  age01: new Float32Array(0),
  count: 0,
  capacity: 0,
  revision: 0,
});

/** Where a snapshot came from. Recorded so tests and the report can say which path ran. */
export type ExecutorKind = 'cpu' | 'gpu';
