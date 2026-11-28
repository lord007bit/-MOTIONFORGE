/**
 * `@mf/graph` — executable visual-effects graphs.
 *
 * Responsibilities are separated deliberately:
 *
 * - `registry`  — what nodes exist (data + pure compute functions)
 * - `validate`  — does this graph mean anything?
 * - `compile`   — graph → `RenderPlan`-shaped passes, with exact resource lifetime
 * - `execute`   — the CPU reference executor (correctness oracle, no device)
 * - `preview`   — bounded, invalidated per-node previews
 * - `render-bridge` — graph passes → real `RenderPlan` passes, spliced into a frame
 *
 * The package owns **no device resources** and cannot import the GPU package; the
 * layering rule and `lint:layers` enforce it. Graph *data* lives in `@mf/doc`.
 */
export * from './registry.js';
export * from './validate.js';
export * from './compile.js';
export * from './execute.js';
export * from './preview.js';
export * from './render-bridge.js';
