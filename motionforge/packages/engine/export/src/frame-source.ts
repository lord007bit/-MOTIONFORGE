/**
 * The seam between "what to draw" and "how it is drawn".
 *
 * ## The rule this module exists to make structural
 *
 * The brief's first non-negotiable: export must render **from the canonical project document via
 * the deterministic evaluator**, never capture the live viewport, and never treat the browser's
 * preview clock or `requestAnimationFrame` as the timing authority.
 *
 * That is easy to write and easy to break, because the obvious implementation — "grab the canvas
 * the user is already looking at" — is shorter and looks identical in a screenshot test. So the
 * rule is expressed as a type: everything downstream of this file receives a `FrameSource`, and
 * a `FrameSource` can only produce a frame by evaluating a document at an explicit frame number.
 *
 * There is deliberately **no** `fromViewport` constructor, no `HTMLCanvasElement` in any signature
 * here, and no clock. A future contributor who wants viewport capture has to add a new
 * constructor to this file, where the absence is visible, rather than wire one up quietly at a
 * call site.
 *
 * ## Why the frame geometry lives here too
 *
 * The preview renders at the viewport's CSS size times the device pixel ratio; an export renders at
 * the composition's own size times the export scale. Those must not be confused — a 4K export of a
 * 1080p composition is a scale of 2, and if the renderer read the preview's DPR instead, the export
 * would silently come out at the wrong resolution. So a `FrameSource` states its output size as
 * part of producing a frame, and the renderer is told that size rather than deriving one.
 */
import { evaluateFrame as evaluateFrameFn, type EvaluateOptions } from '@mf/eval';
import type { ProjectDocument } from '@mf/doc';
import type { EvaluatedFrame } from '@mf/ir';

/** An RGBA8 image, row-major, top-left origin, sRGB-encoded. */
export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  /** Four bytes per pixel, `width * height * 4` long. */
  readonly data: Uint8ClampedArray;
  /**
   * Content the rasteriser could not draw into this image, with the reason.
   *
   * Distinct from the evaluator's `skipped`, which reports *unsupported* content. This reports
   * content that was supported and then failed — an image whose texture upload was rejected,
   * for instance. Before Correction Stage 1 the GPU executor collected exactly this into
   * `stats.imageIssues` and nothing read it, so a photo that failed to upload disappeared from
   * an export that still reported success.
   *
   * Optional: a CPU reference rasteriser that cannot fail per-draw simply omits it.
   */
  readonly issues?: readonly string[];
}

/** One frame, ready to be encoded or written. */
export interface RenderedFrame {
  /** Zero-based frame index within the export, not the composition's frame number. */
  readonly index: number;
  /** Composition frame number this was evaluated at. They diverge when a range is exported. */
  readonly compositionFrame: number;
  /** Time in seconds from the start of the exported range. */
  readonly timeSeconds: number;
  readonly image: RgbaImage;
  /** Layers the evaluator deliberately did not draw, with reasons. Carried through to the report. */
  readonly skipped: readonly { readonly layerId: string; readonly reason: string }[];
  /**
   * Content the rasteriser failed to draw, with reasons.
   *
   * Kept separate from `skipped` on purpose: "this layer kind is not supported here" and "this
   * layer failed while being drawn" call for different words in the report and different fixes.
   * Both, however, must reach the operator — that is the whole point.
   */
  readonly imageIssues?: readonly string[];
}

/**
 * A source of frames for an export.
 *
 * Implementations must be:
 *  - **deterministic** — the same `renderFrame(n)` twice yields the same bytes;
 *  - **free of ambient time** — no `Date.now()`, `performance.now()`, `requestAnimationFrame`;
 *  - **bounded** — producing frame `n` must not require holding frames `0..n-1`.
 */
export interface FrameSource {
  /** Total number of frames this source will produce. */
  readonly frameCount: number;
  /** Output size in pixels. Constant for the life of the source. */
  readonly width: number;
  readonly height: number;
  /** Frames per second the sequence is authored at; drives video timestamps, not rendering. */
  readonly fps: number;
  /**
   * Render one frame.
   *
   * `index` is relative to the exported range. Implementations may require sequential access (a
   * stateful GPU renderer might) but must not *require* it unless documented — the video pipeline
   * feeds them in order regardless.
   */
  renderFrame(index: number, signal?: AbortSignal): Promise<RenderedFrame>;
  /**
   * Evaluate one frame without rasterising it.
   *
   * Needed by the tiled path, which must compile the evaluated IR itself to draw a viewport into
   * it. Kept on the interface rather than bolted onto `renderFrame`'s return value because a source
   * that rasterises the whole frame (the ordinary case) has no reason to carry the IR around.
   */
  evaluateFrame(index: number, signal?: AbortSignal): Promise<EvaluatedFrame>;
  /** Release any resources the source acquired. Idempotent. */
  dispose(): void;
}

export interface DocumentFrameSourceOptions {
  readonly document: ProjectDocument;
  readonly compositionId?: string;
  /**
   * First composition frame of the range. Defaults to 0.
   *
   * `frameCount` frames are produced starting here, so a 30-frame export from frame 120 is a
   * sub-range of the composition, not a re-timed copy of it. That matters: re-timing would make
   * the exported motion differ from the preview.
   */
  readonly startFrame?: number;
  /** Number of frames to produce. Defaults to the composition's duration. */
  readonly frameCount?: number;
  /** Output scale relative to the composition's own size. 1 = native, 2 = 4K from 1080p. */
  readonly scale?: number;
  /** Extra evaluator inputs (decoded images, 3D renders, font failures, binding values). */
  readonly evaluate?: Omit<EvaluateOptions, 'compositionId'>;
  /**
   * The actual drawing function.
   *
   * Injected rather than imported so that this package does not depend on a GPU: the browser
   * passes a WebGPU renderer, Node tests pass the CPU reference renderer, and both produce the
   * same pixels for the same evaluated frame (that equivalence is what Stage 2's parity suite
   * established). A source that could only work with one renderer would make the export path
   * untestable headlessly.
   */
  readonly rasterise: (frame: EvaluatedFrame, size: { readonly width: number; readonly height: number }) => RgbaImage | Promise<RgbaImage>;
  /**
   * Supplied by the caller to add inputs that can only be produced *after* a first evaluation.
   *
   * ## Why a hook rather than an option
   *
   * Some inputs to evaluation are pixels that must themselves be produced from the evaluated frame.
   * A 3D layer is the case that forced this: the evaluator resolves a `scene3d` layer into IR —
   * objects, lights, cameras, all animated — and *that IR* is what a renderer needs in order to draw
   * the scene. So the sequence is evaluate → render the 3D IR → evaluate again with those pixels
   * available. There is no way to supply them before the first evaluation, because the caller does
   * not know what to render until the frame has been resolved.
   *
   * Without this hook the only options were (a) export 3D layers as nothing, which is what the code
   * did and what measurement caught: a 1920×1080 PNG of a composition containing a 3D layer
   * contained **one colour**, 2 073 600 px of background, with the job reporting `Done`; or (b) let
   * `@mf/export` know what a 3D scene is, which would put a GPU dependency inside the one package
   * that is deliberately GPU-free.
   *
   * The hook keeps that boundary: `@mf/export` passes the frame and gets back extra
   * `EvaluateOptions`, and it has no idea what is in them. `undefined` means "nothing to add,
   * use the first pass" — so a composition with no 3D layer costs nothing, not even a second
   * evaluation.
   */
  readonly prepare?: (
    frame: EvaluatedFrame,
    index: number,
  ) => Promise<Omit<EvaluateOptions, 'compositionId'> | null> | Omit<EvaluateOptions, 'compositionId'> | null;
}

/**
 * The only frame source an export may use: evaluate the document, then rasterise.
 *
 * Note the order and note what is *not* here — the rasteriser receives an `EvaluatedFrame` and a
 * size, nothing else. It cannot read a document, cannot read a clock, and cannot ask the browser
 * what time it is.
 */
export function createDocumentFrameSource(options: DocumentFrameSourceOptions): FrameSource {
  const { document, rasterise } = options;
  const composition = options.compositionId
    ? document.compositions.find((c) => (c.id as string) === options.compositionId)
    : document.compositions[0];

  if (!composition) {
    /**
     * A source with no frames rather than a throw: the caller is building a queue of jobs from a
     * possibly-incomplete document, and refusing at construction would take down the whole queue
     * for one bad project. `frameCount === 0` makes the job fail in the report where the operator
     * can read why.
     */
    return emptySource(0, 0);
  }

  const scale = options.scale ?? 1;
  const startFrame = options.startFrame ?? 0;
  const settings = composition.settings;
  const width = Math.max(1, Math.round(settings.width * scale));
  const height = Math.max(1, Math.round(settings.height * scale));
  /**
   * FPS is stored as a rational pair so NTSC rates (30000/1001) stay exact. Collapsing it to a
   * float here would accumulate a rounding error of roughly one frame every eleven minutes, which
   * is the kind of drift that shows up as an audio-video sync complaint and is very hard to trace
   * back. The exact ratio is kept, and only the final timestamp conversion rounds.
   */
  const fps = settings.fpsNumerator / settings.fpsDenominator;
  const total = options.frameCount ?? Math.max(0, settings.durationFrames);

  let disposed = false;

  type Skip = { readonly layerId: string; readonly reason: string };
  /**
   * Evaluate one exported frame and keep the evaluator's `skipped` list with it. When `prepare`
   * supplies extra inputs, the skips of the **second** pass are the true ones: a layer the first
   * pass could not draw (3D without pixels) is drawn by the second.
   */
  const evaluateWithSkips = async (
    index: number,
    signal?: AbortSignal,
  ): Promise<{ frame: EvaluatedFrame; skipped: readonly Skip[] }> => {
    if (disposed) throw new Error('export: frame source was disposed');
    if (index < 0 || index >= total) {
      throw new RangeError(`export: frame ${String(index)} is outside the exported range 0..${String(total - 1)}`);
    }
    if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');

    const compositionFrame = startFrame + index;
    const evaluateOptions = {
      ...options.evaluate,
      compositionId: composition.id as string,
    };
    const outcome = evaluateFrameFn(document, compositionFrame, evaluateOptions);

    /**
     * A failed evaluation is surfaced, not papered over with a blank frame. An export full of
     * black frames that "succeeded" is exactly the dishonesty the brief forbids.
     */
    if (!outcome.ok) {
      throw new Error(`export: frame ${String(compositionFrame)} did not evaluate (${outcome.reason}): ${outcome.detail}`);
    }

    if (!options.prepare) return { frame: outcome.frame, skipped: reportable(outcome.skipped) };

    /**
     * Second pass, only when the caller says it has something to add.
     *
     * A `null` return is the common case — no 3D layer in this composition — and it must cost
     * nothing beyond the call, so the prepared option map is checked for emptiness rather than
     * assumed non-empty.
     */
    const extra = await options.prepare(outcome.frame, index);
    if (extra === null || Object.keys(extra).length === 0) return { frame: outcome.frame, skipped: reportable(outcome.skipped) };

    const prepared = evaluateFrameFn(document, compositionFrame, { ...evaluateOptions, ...extra });
    if (!prepared.ok) {
      throw new Error(
        `export: frame ${String(compositionFrame)} failed to evaluate once its extra inputs were supplied (${prepared.reason}): ${prepared.detail}`,
      );
    }
    return { frame: prepared.frame, skipped: reportable(prepared.skipped) };
  };

  return {
    frameCount: Math.max(0, total),
    width,
    height,
    fps,

    async evaluateFrame(index: number, signal?: AbortSignal): Promise<EvaluatedFrame> {
      return (await evaluateWithSkips(index, signal)).frame;
    },

    async renderFrame(index: number, signal?: AbortSignal): Promise<RenderedFrame> {
      /**
       * `skipped` comes from the evaluation that produced the pixels. An earlier version read it
       * off the `EvaluatedFrame`, which has no such field, so every evaluator skip reason (a missing
       * font, a graph that produced nothing) was dropped here and the export said `Done` over a
       * missing layer (BUG-14). The 3D omission check in the runner hid this for 3D layers only.
       */
      const { frame: evaluated, skipped } = await evaluateWithSkips(index, signal);
      const image = await rasterise(evaluated, { width, height });
      return {
        index,
        compositionFrame: startFrame + index,
        /**
         * Derived from the frame index and the rational rate, never from elapsed wall-clock time.
         * The evaluator already computed an exact `timeSeconds` from the composition frame; this
         * field is the time *within the exported range*, which is what the encoder timestamps.
         */
        timeSeconds: index / fps,
        image,
        skipped,
        ...(image.issues === undefined || image.issues.length === 0 ? {} : { imageIssues: image.issues }),
      };
    },

    dispose(): void {
      disposed = true;
    },
  };
}

function emptySource(width: number, height: number): FrameSource {
  return {
    frameCount: 0,
    width,
    height,
    fps: 30,
    renderFrame() {
      return Promise.reject(new Error('export: there is no composition to render'));
    },
    evaluateFrame() {
      return Promise.reject(new Error('export: there is no composition to render'));
    },
    dispose() {
      /* nothing to release */
    },
  };
}

/**
 * An empty reason is the evaluator's "nothing to draw yet, and that is fine" (a particle emitter
 * before its first particle). It is not an omission, so it is not reported as one.
 */
function reportable(
  skipped: readonly { readonly layerId: string; readonly reason: string }[],
): readonly { readonly layerId: string; readonly reason: string }[] {
  return skipped.every((s) => s.reason.length > 0) ? skipped : skipped.filter((s) => s.reason.length > 0);
}
