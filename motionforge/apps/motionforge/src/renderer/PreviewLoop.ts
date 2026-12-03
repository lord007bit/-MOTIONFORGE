/**
 * The preview loop: the single coordinate point between evaluation and rendering.
 *
 * Division of responsibility, deliberately strict:
 *  - the loop decides *when* to ask for a frame;
 *  - `@mf/eval` decides *what* a frame contains, from an explicit frame number;
 *  - `@mf/render` compiles that IR into a plan;
 *  - the worker executes it.
 *
 * The loop never derives the frame from elapsed wall-clock time. A tick without
 * a changed frame number asks for nothing. This keeps animation state a function
 * of the frame index, as the architecture requires, and is why a slow machine
 * produces the same frame content as a fast one.
 */
import type { ProjectDocument } from '@mf/doc';
import { evaluateFrame, type GraphFrameRenderer, type ImagePixel, type ImagePixelSource, type Scene3DModelSource, type Scene3DEnvironmentSource, type SkippedLayer } from '@mf/eval';
import type { Scene3DNode, Scene3DRender } from '@mf/ir';
import { compileFrame, type PassDiagnostic, type RenderPlan } from '@mf/render';
import { createGraphFrameCache, createGraphFrameRenderer } from './graph-pixels.js';
import { isProfilingEnabled, profileBegin, profileSpan } from '../platform/profiling.js';
import type { RendererClient, RendererError, RendererEvents } from './RendererClient.js';
import type { WorkerDiagnostics, WorkerMetrics } from '@mf/runtime';

export type PreviewStatus = 'idle' | 'initialising' | 'ready' | 'rendering' | 'error' | 'unavailable' | 'disposed';

export interface PreviewSnapshot {
  readonly status: PreviewStatus;
  readonly diagnostics: WorkerDiagnostics | null;
  readonly metrics: WorkerMetrics | null;
  readonly lastSignature: string | null;
  readonly lastFrame: number | null;
  /**
   * The frame the worker has actually finished drawing — not the frame last *requested*.
   *
   * `lastFrame` is updated when a plan is submitted, so it runs ahead of the GPU: for a few
   * milliseconds (or, when the main thread is busy, far longer) it names a frame whose pixels are
   * not on the canvas yet. Anything that asks "what am I looking at?" must use this field instead.
   *
   * It exists because a pixel-reading test cannot otherwise tell a settled picture from a stale
   * one: `audio-layer.spec.ts` polled the canvas for a *stable* ink count and, under parallel load,
   * read the previous frame twice, concluded the binding did nothing, and failed on a correct
   * build. A test that has to guess whether the renderer has caught up is a test that will
   * eventually guess wrong.
   *
   * Null until the first `rendered` message, and never decreases within a mount.
   */
  readonly renderedFrame: number | null;
  readonly planDiagnostics: readonly PassDiagnostic[];
  readonly error: RendererError | null;
  readonly compileMs: number;
  /**
   * Layers this frame deliberately did not draw, with the reason.
   *
   * The composition viewport had no such channel before the correction, which is the second half
   * of the silent-omission defect: `PreviewLoop` evaluated the frame, dropped `skipped` on the
   * floor, and compiled a plan with no 3D pass in it. A composition containing a 3D layer previewed
   * as a blank composition — no error, no warning, `GPU preview` in the caption.
   */
  readonly skippedLayers: readonly SkippedLayer[];
}

export interface PreviewLoopOptions {
  readonly client: RendererClient;
  readonly onSnapshot: (snapshot: PreviewSnapshot) => void;
  /**
   * Render every 3D layer in a frame, keyed by layer id.
   *
   * Optional, and absent means "3D layers cannot be drawn here" — the layer is then reported
   * through `skipped` and named in the viewport caption, never silently omitted.
   *
   * ## Why this is a callback rather than a runtime the loop owns
   *
   * The preview loop sits between evaluation and rendering and must stay free of GPU ownership:
   * `@mf/eval` owns what a frame *contains*, `@mf/render` owns the plan, the worker owns the
   * device. A `Scene3DRuntime` here would give the main thread a second device and make the loop
   * the third place that knows how to render a scene. The app supplies the same runtime it already
   * uses for export, so preview and export share one renderer — which is the property that makes
   * the exported picture the one the author was looking at.
   */
  readonly render3d?: (nodes: readonly Scene3DNode[]) => Promise<{
    readonly renders: ReadonlyMap<string, Scene3DRender>;
    readonly skipped: readonly SkippedLayer[];
  }>;
  /**
   * Renderer events. The loop must forward these itself: without an
   * `onRendered` subscriber the status can enter `rendering` and never leave it,
   * which then blocks every later frame behind the "already drew this
   * signature" check.
   */
  readonly events?: RendererEvents;
}

export interface PreviewLoop {
  init(canvas: OffscreenCanvas): Promise<void>;
  /**
   * Render a specific frame of a document. Idempotent for identical input.
   *
   * `imagePixels` is passed per call rather than held by the loop: the decoded set
   * changes when the author imports or places an image, and a loop that cached it
   * would render the previous project's pixels after a switch.
   *
   * `textUnavailable` follows the same rule and for the same reason: a font can arrive
   * after the document that needs it (a system-font permission granted late, a package
   * whose `fonts/` folder finished loading), and the frame after that must re-render.
   * The map is font id → the sentence the layer shows, so a missing face names itself
   * rather than drawing an empty frame.
   */
  /**
   * Evaluate and draw one frame.
   *
   * `animated` says whether the playhead is **moving** (playback or scrub) as opposed to
   * settling on a still. It selects the particle draw budget: `draft` while moving, `preview`
   * when still. The default is `false`, so a caller that has not thought about it — a test, a
   * fixture, an export — gets the full preview rather than a silently reduced one.
   */
  present(
    doc: ProjectDocument,
    frame: number,
    imagePixels?: ImagePixelSource,
    textUnavailable?: ReadonlyMap<string, string>,
    animated?: boolean,
    bindingValues?: ReadonlyMap<string, number>,
    /** Parsed models for 3D model objects (R6.5); per call, for the reason `imagePixels` is. */
    models?: Scene3DModelSource,
    /** Decoded environment maps for 3D scenes (R6.7); per call, as `models`. */
    environments?: Scene3DEnvironmentSource,
  ): void;
  /** Render an already-evaluated plan (used by tests and the visual fixtures). */
  presentPlan(plan: RenderPlan, signature: string, frame: number): void;
  resize(width: number, height: number): void;
  refreshStats(): void;
  dispose(): Promise<void>;
  snapshot(): PreviewSnapshot;
}

/** Same entries in the same order (layer, reason and whether it is a note). */
function sameSkips(a: readonly SkippedLayer[], b: readonly SkippedLayer[]): boolean {
  return a.length === b.length && a.every((s, i) => s.layerId === b[i]!.layerId && s.reason === b[i]!.reason && s.drawn === b[i]!.drawn);
}

export function createPreviewLoop(options: PreviewLoopOptions): PreviewLoop {
  const { client, onSnapshot, events } = options;

  /**
   * Graph output cache, owned by the loop rather than the renderer.
   *
   * Signature-keyed: an edit re-executes, a scrub does not. It lives here because the
   * loop is the only thing that both sees every document and outlives a single frame —
   * putting it in the component would re-run a 1080p graph on every React render.
   */
  /** Executed graph outputs by plan signature (R5.1): shared by both evaluations of a 3D frame. */
  const graphFrames = createGraphFrameCache();

  /** `present` calls so far, and the newest one whose frame was published (BUG-47). */
  let presentRequests = 0;
  let newestPublished = 0;

  let snapshot: PreviewSnapshot = {
    status: 'idle',
    diagnostics: null,
    metrics: null,
    lastSignature: null,
    lastFrame: null,
    renderedFrame: null,
    planDiagnostics: [],
    error: null,
    compileMs: 0,
    skippedLayers: [],
  };

  /**
   * Signature → the frame number that produced it, so a `rendered` message can be turned back into
   * "frame N is now on the canvas". Consumed on report.
   */
  const framesBySignature = new Map<string, number>();
  /** Opt-in profiling only (R1.7): signature → end of its `worker-roundtrip` span. Empty when disabled. */
  const roundtripBySignature = new Map<string, () => void>();

  /**
   * The most recent compiled frame, kept so the surface can be refilled after it is
   * cleared.
   *
   * A resize reconfigures the swap chain and wipes the canvas. The document has not
   * changed, so no effect in `Viewport` re-runs and `present` is never called again —
   * which left the viewport **blank until the user touched something**. Measured on
   * the sample project: 1 156 of 225 704 artboard pixels lit after a resize, against
   * 225 704 before it. Replaying this single submission is the whole fix; it is not a
   * cache, because it is dropped the moment a new frame is submitted.
   */
  let lastSubmission: { plan: RenderPlan; signature: string; frame: number } | null = null;

  const publish = (patch: Partial<PreviewSnapshot>): void => {
    snapshot = { ...snapshot, ...patch };
    onSnapshot(snapshot);
  };

  // The client holds this same object and calls the handlers at event time, so
  // assigning here (rather than at construction) lets the loop own the
  // ready/rendered/error transitions without the caller having to forward them.
  if (events) {
    const previousRendered = events.onRendered;
    events.onRendered = (signature, metrics) => {
      /**
       * Resolve the signature back to a frame number.
       *
       * The worker reports the signature it drew, not the frame, because the plan — not the
       * playhead — is what it was given. Records are kept per signature and deleted once
       * reported, so this is O(1) and cannot grow: a scrub that outruns the GPU leaves at most a
       * handful of entries, each consumed by its own `rendered` message.
       *
       * A miss means the record was already consumed (a duplicate `rendered` for a signature we
       * drew twice), so the previous value is kept rather than cleared.
       */
      const endRoundtrip = roundtripBySignature.get(signature);
      if (endRoundtrip) {
        roundtripBySignature.delete(signature);
        endRoundtrip();
      }
      const frameForSignature = framesBySignature.get(signature);
      if (frameForSignature !== undefined) {
        framesBySignature.delete(signature);
        publish({ status: 'ready', metrics, renderedFrame: frameForSignature });
      } else {
        publish({ status: 'ready', metrics });
      }
      previousRendered?.(signature, metrics);
    };
    const previousError = events.onError;
    events.onError = (error) => {
      publish({ status: 'error', error });
      previousError?.(error);
    };
    const previousMetrics = events.onMetrics;
    events.onMetrics = (metrics, diagnostics) => {
      publish({ metrics, diagnostics });
      previousMetrics?.(metrics, diagnostics);
    };
    const previousLost = events.onLost;
    events.onLost = (reason, message) => {
      publish({
        status: 'error',
        error: { code: `DEVICE_LOST_${reason.toUpperCase()}`, message, recoverable: true },
      });
      previousLost?.(reason, message);
    };
  }

  // A resize can arrive before the worker is ready; the worker would refuse it
  // and the surface would stay unsized. Remembering the last request and
  // replaying it on every ready transition keeps the main thread the single
  // authority over surface size.
  let pendingSize: { width: number; height: number } | null = null;

  /**
   * Refill the surface once the worker is able to accept frames.
   *
   * Two transitions can leave the canvas empty even though the document is fine:
   * the worker refusing a frame submitted during initialisation (`NOT_READY`), and a
   * resize reconfiguring the swap chain. Neither changes the document, so no React
   * effect re-runs `present` and nothing used to redraw — the viewport simply stayed
   * blank until the user touched something.
   *
   * Measured on the sample project before this existed: **1 156 of 225 704** artboard
   * pixels lit, with the snapshot reading `ready` and the caption printing a compile
   * time throughout. Only counting pixels could see it.
   */
  const replayLast = (): void => {
    const replay = lastSubmission;
    if (!replay) return;
    if (snapshot.status === 'unavailable' || snapshot.status === 'disposed') return;
    framesBySignature.set(replay.signature, replay.frame);
    client.render(replay.plan, replay.signature);
  };

  const sendPending = (): void => {
    if (pendingSize) client.resize(pendingSize.width, pendingSize.height);
    replayLast();
  };

  return {
    snapshot: () => snapshot,

    async init(canvas) {
      publish({ status: 'initialising', error: null });
      try {
        const diagnostics = await client.init(canvas);
        publish({ status: 'ready', diagnostics });
        sendPending();
        client.requestStats();
      } catch (cause) {
        const error: RendererError =
          typeof cause === 'object' && cause !== null && 'code' in cause
            ? (cause as RendererError)
            : { code: 'INIT_FAILED', message: cause instanceof Error ? cause.message : String(cause), recoverable: false };
        publish({ status: 'unavailable', error });
      }
    },

    present(doc, frame, imagePixels, textUnavailable, animated, bindingValues, models, environments) {
      if (snapshot.status === 'unavailable' || snapshot.status === 'disposed') return;
      const request = ++presentRequests;

      const started = performance.now();
      /**
       * Graphs are evaluated **here**, on the main thread, and their results join the
       * image pixels.
       *
       * The alternative — compiling graph passes into the frame's `RenderPlan` — was
       * built and works, but a layer's graph output has to sit under that layer's
       * transform, opacity, masks and blend, and only the layer compiler knows those.
       * Publishing pixels through the same channel a photo uses means a graph is a
       * *source*, not a second rendering model, and the layer keeps working exactly as
       * it did before a graph was attached.
       *
       * The cost is a graph re-execution only when its signature changes; a scrub
       * through 300 frames of an unchanged graph does zero work here beyond a map
       * lookup.
       */
      /**
       * R5.1: graphs run **per layer, at the layer's frame**, through the evaluator's callback, so a
       * `value.time` node or an animated graph parameter changes the picture frame by frame. The
       * cache is keyed by plan signature, so a graph whose picture cannot change still runs once
       * across a scrub, and the second evaluation of a frame with 3D layers is a cache hit rather
       * than a second graph execution (ARCH-03).
       */
      const renderGraph = createGraphFrameRenderer(doc, graphFrames);
      const graphFrame: GraphFrameRenderer = (request) => profileSpan('graph', () => renderGraph(request));
      const allPixels = imagePixels ?? new Map<string, ImagePixel>();
      /**
       * The options object is assembled by spreading only what exists, because every
       * optional field here is `exactOptionalPropertyTypes`-checked: an explicit
       * `undefined` is a type error, and the evaluator distinguishes "no fonts are
       * missing" (an absent map) from "this map is empty" not at all — but the *caller*
       * passing `undefined` through a spread would fail to compile, which is the useful
       * half of that strictness.
       */
      const evaluateOptions = {
        ...(allPixels.size > 0 ? { imagePixels: allPixels } : {}),
        ...(models && models.size > 0 ? { models } : {}),
        ...(environments && environments.size > 0 ? { environments } : {}),
        // Skip reasons now travel with each graph result (BUG-09 still holds: a failing graph's
        // own sentence reaches the caption whether or not anything else rendered).
        graphFrame,
        ...(textUnavailable === undefined ? {} : { textUnavailable }),
        /**
         * **Draft quality while the loop is running, preview when it is idle.**
         *
         * Scrub and playback are the moments where a dropped frame is visible; a still frame is
         * not, so it gets the full budget. The distinction lives here — at the point where the
         * view decides how much to draw — and nowhere in the document, which is the rule the
         * brief states about particle LOD.
         *
         * It changes only how many instances are drawn. Particle positions are identical in
         * both modes, so a scrub and the still it settles on show the same effect at different
         * densities rather than two different animations.
         */
        evaluationMode: animated === true ? 'draft' : 'preview',
        ...(bindingValues === undefined || bindingValues.size === 0 ? {} : { bindingValues }),
      } as const;

      /**
       * ---- the 3D pass ------------------------------------------------------
       *
       * `present` is the sync entry point every caller already uses, and it has to stay sync: a
       * scrub calls it dozens of times a second and the frame it submits must be the frame the
       * playhead is on. So when a frame contains 3D layers, the first evaluation runs here, the
       * render hands back pixels asynchronously, and the *second* evaluation — the one whose result
       * is actually compiled — happens in the continuation. A frame whose 3D render resolves after
       * the playhead has moved is discarded by signature, so a slow render can drop a preview frame
       * but can never draw a stale one.
       *
       * Absent `render3d`, the first evaluation's own `skipped` list is published and used: the
       * layer is named in the caption instead of vanishing.
       */
      const finish = (
        evaluated: Exclude<ReturnType<typeof evaluateFrame>, { ok: false }>,
        skipped: readonly SkippedLayer[] = evaluated.skipped,
      ): void => {
        /**
         * BUG-47: publish in request order. A 3D frame finishes asynchronously, so two requests can
         * finish out of order — typically the same frame asked for twice, the second time because the
         * parsed models or decoded images arrived. Submitting whichever finished last put the older
         * picture on screen for good (nothing else changes to ask for another frame); in J4 a
         * reloaded model intermittently never appeared. Only results *older than one already
         * published* are dropped, not every superseded one: dropping all but the newest request
         * would starve playback whenever a 3D render takes longer than a frame.
         */
        if (request < newestPublished) return;
        newestPublished = request;
        const compiled = profileSpan('compile', () => compileFrame(evaluated.frame));
        const compileMs = performance.now() - started;

      if (!compiled.ok) {
        publish({
          status: 'error',
          compileMs,
          planDiagnostics: compiled.diagnostics,
          error: {
            code: 'COMPILE_FAILED',
            message: compiled.diagnostics.find((d) => d.severity === 'error')?.message ?? 'The frame could not be compiled.',
            recoverable: true,
          },
        });
        return;
      }

      const signature = compiled.plan.sourceSignature;
      if (signature === snapshot.lastSignature && frame === snapshot.lastFrame) {
        // Nothing changed: do not submit. This is the "avoid unnecessary
        // rendering" requirement, expressed as a signature comparison rather
        // than a timer.
        //
        // BUG-59: the picture is the same, but the notes may not be — a missing font drawn in
        // the face it replaced, say. They are published without a redraw.
        if (!sameSkips(skipped, snapshot.skippedLayers)) publish({ skippedLayers: skipped });
        return;
      }

      publish({
        status: 'rendering',
        compileMs,
        planDiagnostics: compiled.diagnostics,
        lastSignature: signature,
        lastFrame: frame,
        skippedLayers: skipped,
      });
      framesBySignature.set(signature, frame);
      /**
       * Remembered so a resize can redraw without a fresh `present` call.
       *
       * The submission carries no closure over React state — the plan is already
       * compiled and immutable — so holding it is holding exactly what the surface
       * needs to be filled again.
       */
      lastSubmission = { plan: compiled.plan, signature, frame };
      if (isProfilingEnabled()) roundtripBySignature.set(signature, profileBegin('worker-roundtrip'));
      client.render(compiled.plan, signature);
      };

      const first = profileSpan('evaluate', () => evaluateFrame(doc, frame, evaluateOptions));
      if (!first.ok) {
        publish({
          status: 'error',
          error: { code: `EVAL_${first.reason.toUpperCase()}`, message: first.detail, recoverable: true },
        });
        return;
      }

      const scene3dNodes = first.frame.nodes.filter(
        (node): node is Scene3DNode => node.kind === 'scene3d',
      );
      const render3d = options.render3d;
      if (!render3d || scene3dNodes.length === 0) {
        finish(first);
        return;
      }

      const endRender3d = profileBegin('render3d');
      void render3d(scene3dNodes)
        .then((outcome) => {
          endRender3d();
          if (snapshot.status === 'unavailable' || snapshot.status === 'disposed') return;
          /**
           * Re-evaluate with the rendered pixels. The evaluator is pure, so this is a second
           * evaluation of the same frame rather than an incremental patch — the only difference
           * between the two results is `scene3dRenders`.
           */
          const second = profileSpan('evaluate', () =>
            evaluateFrame(doc, frame, {
              ...evaluateOptions,
              ...(outcome.renders.size > 0 ? { scene3dRenders: outcome.renders } : {}),
            }),
          );
          if (!second.ok) {
            publish({
              status: 'error',
              error: { code: `EVAL_${second.reason.toUpperCase()}`, message: second.detail, recoverable: true },
            });
            return;
          }
          /**
           * Merge the runtime's own skip reasons with the evaluator's. The evaluator reports a
           * layer whose pixels are missing but does not know *why* the runtime could not draw it
           * (no adapter, allocation failure, a scene the renderer rejected); the runtime knows why
           * but not which other layers were affected. Neither list alone is the truth.
           */
          // Whole entries, so a note about a drawn layer stays a note (`drawn`, BUG-58).
          const reasons = new Map<string, SkippedLayer>();
          for (const skip of second.skipped) reasons.set(skip.layerId, skip);
          for (const skip of outcome.skipped) reasons.set(skip.layerId, { layerId: skip.layerId, reason: skip.reason });
          finish(second, [...reasons.values()]);
        })
        .catch((cause: unknown) => {
          if (snapshot.status === 'unavailable' || snapshot.status === 'disposed') return;
          /**
           * A 3D render that throws must not take the whole preview down: every 2-D layer in the
           * frame is still drawable. The 3D layers are reported as skipped, the frame renders
           * without them, and the reason is on screen.
           */
          const detail = cause instanceof Error ? cause.message : String(cause);
          const reasons = new Map<string, SkippedLayer>();
          for (const skip of first.skipped) reasons.set(skip.layerId, skip);
          for (const node of scene3dNodes) reasons.set(node.id, { layerId: node.id, reason: `the 3D render failed: ${detail}` });
          finish(first, [...reasons.values()]);
        });

    },

    presentPlan(plan, signature, frame) {
      publish({ status: 'rendering', lastSignature: signature, lastFrame: frame, planDiagnostics: [] });
      framesBySignature.set(signature, frame);
      client.render(plan, signature);
    },

    resize(width, height) {
      pendingSize = { width, height };
      client.resize(width, height);
      /**
       * Resizing reconfigures the swap chain, which **clears the canvas** — and the
       * worker drops its own `lastSignature` for exactly that reason. The dedupe
       * above is a second, independent copy of the same guard, so it has to be
       * dropped at the same moment; otherwise it swallows the resubmission the clear
       * requires and the swap chain presents an empty buffer that is indistinguishable
       * from a scene with nothing in it.
       *
       * Measured before the fix: opening the sample project, then resizing the
       * property dock, left **1 156 of 225 704** artboard pixels lit. The snapshot
       * still read `ready` and the caption still printed a compile time throughout,
       * so nothing but a pixel count could have caught it.
       *
       * Forgetting the signature is not enough on its own — nothing re-runs `present`
       * for an unchanged document, so the loop has to refill the surface itself.
       */
      publish({ lastSignature: null, lastFrame: null });
      replayLast();
    },

    refreshStats() {
      client.requestStats();
    },

    async dispose() {
      // Idempotent: React StrictMode unmounts effects twice, and a second
      // dispose must not reach the worker again — it would terminate a worker
      // that a fresh mount had already replaced.
      if (snapshot.status === 'disposed') return;
      publish({ status: 'disposed' });
      await client.dispose();
    },
  };
}
