/**
 * `@mf/sim` — the particle simulation, without a renderer and without a device.
 *
 * ## The boundary this package exists to hold
 *
 * Simulation is a **numerical model**: emitters, forces, lifetimes, integration, seeded
 * randomness. It has no GPU handle, no canvas, no React state and no wall clock. Everything it
 * computes can be computed in a worker, in a test with no browser, or on the CPU while a GPU
 * path is being prototyped.
 *
 * That boundary is enforced by the layer rules, not by convention: `@mf/sim` does not list
 * `@mf/gpu` as a dependency and `tools/dependency-cruiser.cjs` fails CI if an import appears.
 * The equivalent import in the other direction is banned for the same reason — a GPU package
 * that knows what a "particle" is cannot also be the package the renderer uses for image
 * compositing.
 *
 * ## What it owns
 *
 * - The particle model and its structure-of-arrays layout (`particles.ts`).
 * - Emission: shapes, rates, bursts, cones.
 * - Force fields and their evaluation order (`forces.ts`).
 * - Lifetime curves, so appearance is decided once rather than per-renderer (`evaluate.ts`).
 * - Seeded randomness addressed by particle identity (`rng.ts`).
 * - Fixed-step integration and the arbitrary-frame contract (`simulate.ts`).
 * - The `ParticleSnapshot` handoff (`snapshot.ts`).
 *
 * ## What it does not own
 *
 * - The kernel *description*. `ComputeKernelSpec` lives in `@mf/ir` because it is data the
 *   IR carries across a boundary, and because the GPU package must be able to consume one
 *   without importing this package (`kernel-spec.ts` builds the data, `@mf/ir` defines it).
 * - Buffers, dispatch, devices. Those are `@mf/gpu`'s, and only its.
 * - LOD. How many instances to draw is a render-time decision derived from `EvaluationMode`;
 *   the simulator is told a budget, it does not choose one.
 */

export * from './particles.js';
export * from './rng.js';
export * from './forces.js';
export * from './simulate.js';
export * from './session.js';
export * from './evaluate.js';
export * from './snapshot.js';
export * from './kernel-spec.js';
export * from './parity.js';
