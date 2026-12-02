/**
 * `@mf/export` — the export engine.
 *
 * ## Layering
 *
 * The brief requires the architecture to separate the job model, scheduler, evaluator, renderer,
 * readback, encoder, muxer, packaging, verification, persistence and queue UI. Each is its own
 * module here, and the dependency direction is one-way:
 *
 * ```
 *   jobs.ts          job data + pure reducer        (no imports from below)
 *   render-queue.ts  scheduling, cancellation       (→ jobs)
 *   frame-source.ts  document → evaluated → pixels  (→ @mf/eval)
 *   tiled.ts         tile planning + seam verify    (→ frame-source)
 *   encoders.ts      WebCodecs adapters             (no project knowledge)
 *   ebml / webm      container writer                (no project knowledge)
 *   webm-read        container reader                (no project knowledge)
 *   mp4 / mp4-read   ISO-BMFF writer and reader      (no project knowledge, R7.3)
 *   zip              STORE ZIP writer and reader     (no project knowledge, R7.4)
 *   codec-config     codec strings, config records   (no project knowledge, R7.3)
 *   still.ts         PNG/JPEG + verification
 *   video.ts         render→encode→mux, bounded
 *   verify.ts        the checks that decide "success"
 *   platform.ts      the only DOM-facing file
 *   runner.ts        composes a job into an outcome
 * ```
 *
 * Nothing below `runner.ts` imports the project document except `frame-source.ts`, which is the
 * whole point: the encoder cannot know what it is encoding, and the muxer cannot know what the
 * project contains.
 *
 * ## What export does *not* own
 *
 * No animation semantics (that is `@mf/anim`), no document semantics (that is `@mf/doc`), no
 * evaluation (that is `@mf/eval`), no rendering decisions (that is `@mf/render`). This package asks
 * the evaluator for a frame and asks the renderer for pixels; it never decides what a frame
 * *means*.
 */
export * from './jobs.js';
export * from './render-queue.js';
export * from './frame-source.js';
export * from './capabilities.js';
export * from './encoders.js';
export * from './colour-convert.js';
export * from './webm.js';
export * from './webm-read.js';
export * from './codec-config.js';
export * from './mp4.js';
export * from './mp4-read.js';
export * from './zip.js';
export * from './verify.js';
export * from './still.js';
export * from './video.js';
export * from './tiled.js';
export * from './platform.js';
export * from './runner.js';
export * from './queue-store.js';
