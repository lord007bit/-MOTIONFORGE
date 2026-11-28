/**
 * `@mf/audio` — decoding metadata, deterministic offline analysis, and feature grids.
 *
 * ## What this package is
 *
 * A pure analysis and binding library. It turns decoded sample data into feature grids by a
 * deterministic offline computation, and it turns grids into numbers the existing animation
 * resolver can consume.
 *
 * ## What this package is not, and must never become
 *
 * - **Not a second evaluator.** It has no notion of a timeline, a layer, a frame rate or a
 *   document. It answers "what is the value of this feature at this time" and stops. Deciding
 *   what that value means to a property is `@mf/eval`'s job, through the resolver that already
 *   exists.
 * - **Not a platform owner.** It never constructs an `AudioContext`. Decoding lives behind an
 *   adapter supplied by the caller (see `decode.ts`), so this module runs in Node under test.
 * - **Not a source of musical claims.** There is no tempo, beat, key or mood detection here.
 *   Onsets are a spectral-flux heuristic over energy increases; that is what they are called,
 *   and the limitations are documented where they are computed.
 */
export * from './fft.js';
export * from './analysis.js';
export * from './grid.js';
export * from './decode.js';
export * from './binding.js';
export * from './session.js';
