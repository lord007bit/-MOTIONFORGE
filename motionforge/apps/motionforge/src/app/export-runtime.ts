/**
 * The application's export runtime: a `FrameSource` whose pixels come from the render worker.
 *
 * ## Why this file exists at all
 *
 * `@mf/export` deliberately knows nothing about a GPU. It asks for a `FrameSource`, and a
 * `FrameSource` is document + evaluator + `rasterise(frame, size)`. In the fixtures that rasteriser
 * is a one-line call to the CPU compositor, because a fixture's job is to test the pipeline. In the
 * application the pixels must come from the same renderer the user is looking at, or the exported
 * file and the preview are two different products.
 *
 * ## The constraint that shapes every line here
 *
 * **The main thread never owns a `GPUDevice`.** That is the P5 contract (Model B), it is enforced by
 * `tests/integration/boundaries.test.ts`, and it is measured — `PROTOCOL.md` records
 * `devicesOnMain: 0` for the live app. So the app cannot simply call `createGpuDevice` here and draw
 * into a texture of its own. It instead asks the *worker that already owns the device* to draw the
 * plan and hand back the bytes (`'rasterise'` in the protocol).
 *
 * The consequence worth stating: an export competes with the preview for the same device and the
 * same command queue. That is a real cost, and it is the honest one — the alternative is a second
 * device, which doubles memory and breaks the ownership rule the whole architecture is built on.
 * `docs/stage-reports/STAGE_11_EXPORT_ENGINE.md` measures what the competition actually costs.
 *
 * ## Why the pixels are not re-encoded here
 *
 * The worker draws into an `rgba8unorm` target. `PlanExecutor` builds its raster pipeline with
 * `encode: format !== INTERMEDIATE_FORMAT`, so a byte format is written **already sRGB-encoded**, and
 * that includes the clear colour. The bytes arrive ready to put in a PNG. An earlier version of the
 * tiled export path applied `linearToSrgb` on the way out "to be safe" and produced a mean error of
 * 53/255 — the frames were brightened, not subtle. See the comment in `render.worker.ts`'s
 * `rasterise`.
 */
import type { ProjectDocument } from '@mf/doc';
import type { EvaluateOptions, GraphFrameRenderer, ImagePixelSource, Scene3DEnvironmentSource, Scene3DModelSource } from '@mf/eval';
import type { Scene3DNode } from '@mf/ir';
import { compileFrame } from '@mf/render';
import { profileBegin, profileSpan } from '../platform/profiling.js';
import { createGraphFrameCache, createGraphFrameRenderer } from '../renderer/graph-pixels.js';
import {
  createDocumentFrameSource,
  type FrameSource,
  type RgbaImage,
} from '@mf/export';
import type { RendererClient, RasteriseResult } from '../renderer/RendererClient.js';

/**
 * The pixel payload a 3D render hands back.
 *
 * Structural rather than `import type { Scene3DRender } from '@mf/ir'` so that this file stays a
 * consumer of the contract instead of a re-export of it — the same reason `Scene3DRuntime` types
 * its bridge structurally.
 */
export interface Scene3DRenderLike {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly contentHash: string;
}

export interface ExportRuntimeOptions {
  /** The worker client that owns the device. */
  readonly renderer: RendererClient;
  /** Decoded image assets, in the form the evaluator accepts. */
  readonly imagePixels?: ImagePixelSource;
  /** Parsed 3D models (R6.5), so model objects export as they preview. */
  readonly models?: Scene3DModelSource;
  /** Decoded environment maps (R6.7), so a lit scene exports as it previews. */
  readonly environments?: Scene3DEnvironmentSource;
  /** Font ids that could not be loaded, so the evaluator can report them rather than draw nothing. */
  readonly textUnavailable?: ReadonlyMap<string, string>;
  /**
   * Bindings already resolved to numbers for a frame.
   *
   * Absent for export on purpose: a binding reads a feature grid baked at import time, so an export
   * is a pure function of `(document, frame)`. Sound is for the human listening; it never reaches
   * the encoder. Passing playback values in here would make an exported file depend on when it was
   * exported.
   */
  readonly bindingValues?: ReadonlyMap<string, number>;
  /**
   * Renders the 3D layers of an evaluated frame to pixels.
   *
   * Supplied by the app, which owns the only object that can do it (`Scene3DRuntime`, which holds a
   * three.js bridge and its own GPU device — ADR-0005 §4). `@mf/export` never sees this type's
   * insides; it passes IR nodes in and gets pixels back.
   *
   * Absent means "this caller cannot render 3D". The export then still **reports** every 3D layer
   * as skipped, with a reason, rather than producing a file that silently lacks them. That is the
   * behaviour an earlier version had by accident — with worse consequences, because the evaluator
   * said nothing at all and a still came out as pure background under a `Done`.
   */
  readonly render3d?: (nodes: readonly Scene3DNode[]) => Promise<{
    readonly renders: ReadonlyMap<string, Scene3DRenderLike>;
    readonly skipped: readonly { readonly layerId: string; readonly reason: string }[];
  }>;
}

/**
 * Build a frame source that renders through the app's worker.
 *
 * `scale` is relative to the composition's own size, so a 4K export of a 1080p composition is
 * `scale: 2` — not a different document and not a re-timed range.
 */
export function createAppFrameSource(
  document: ProjectDocument,
  options: ExportRuntimeOptions & {
    readonly compositionId?: string;
    readonly scale?: number;
    readonly startFrame?: number;
    readonly frameCount?: number;
  },
): FrameSource {
  /**
   * The preview worker. Export borrows it rather than creating a second device — see the
   * `ExportRuntimeOptions.renderer` doc for why one renderer is a correctness requirement and not
   * just a resource saving.
   */
  const renderer = options.renderer;

  /**
   * Graph layers (R2.1, BUG-01).
   *
   * The export used to receive decoded image pixels only, so every graph-driven layer evaluated to
   * "produced no image" and exported as nothing. The graph pixels now come from the **same module
   * the preview uses** (`renderer/graph-pixels.ts`), with the same skip reasons.
   *
   * R5.1: graphs have time, so they run **per frame, per layer**, through the evaluator's callback
   * — the same renderer the preview builds, so the two agree frame by frame (J3). The cache is
   * keyed by plan signature: a graph whose picture cannot change runs once per export, as before.
   */
  const renderGraph = createGraphFrameRenderer(document, createGraphFrameCache());
  const graphFrame: GraphFrameRenderer = (request) => profileSpan('graph', () => renderGraph(request));
  const imagePixels: ImagePixelSource | undefined = options.imagePixels;

  const evaluateOptions: Omit<EvaluateOptions, 'compositionId'> = {
    ...(imagePixels === undefined ? {} : { imagePixels }),
    ...(options.models === undefined ? {} : { models: options.models }),
    ...(options.environments === undefined ? {} : { environments: options.environments }),
    graphFrame,
    ...(options.textUnavailable === undefined ? {} : { textUnavailable: options.textUnavailable }),
    ...(options.bindingValues === undefined ? {} : { bindingValues: options.bindingValues }),
  };

  return createDocumentFrameSource({
    document,
    ...(options.compositionId === undefined ? {} : { compositionId: options.compositionId }),
    ...(options.scale === undefined ? {} : { scale: options.scale }),
    ...(options.startFrame === undefined ? {} : { startFrame: options.startFrame }),
    ...(options.frameCount === undefined ? {} : { frameCount: options.frameCount }),
    evaluate: evaluateOptions,
    /**
     * Render the 3D layers of this frame, then evaluate again with their pixels available.
     *
     * The evaluator resolves a `scene3d` layer into IR — objects, lights, cameras, animated — and
     * *that IR* is what draws the scene. So 3D pixels cannot be supplied before the first
     * evaluation; the caller does not know what to render until the frame is resolved. This hook is
     * the one place that ordering is expressed.
     *
     * When the composition has no 3D layer at all, this returns `null` and the export pays nothing
     * — not a second evaluation, not a device query. That matters: a 300-frame export that
     * re-evaluated every frame twice for a composition with no 3D content would cost real time for
     * a capability it never used.
     */
    prepare: async (frame) => {
      const render3d = options.render3d;
      if (!render3d) return null;

      const nodes = frame.nodes.filter((node): node is Scene3DNode => node.kind === 'scene3d');
      if (nodes.length === 0) return null;

      const outcome = await render3d(nodes);
      if (outcome.renders.size === 0) {
        /**
         * Nothing rendered — the runtime is not ready, or every layer failed. Return `null` rather
         * than an empty map so the second evaluation is skipped; the layers will be reported as
         * skipped by the evaluator, which is the honest outcome and the one the export verifier
         * already understands.
         */
        return null;
      }

      /**
       * Keyed by layer id, which is what `Scene3DEvalOptions.renders` expects — the evaluator
       * attaches the entry to `Scene3DNode.rendered`, and the compiler then treats the layer as an
       * ordinary image. That is the whole 3D→2D seam.
       */
      const scene3dRenders = outcome.renders as unknown as ReadonlyMap<string, never>;
      return { scene3dRenders } as Omit<EvaluateOptions, 'compositionId'>;
    },
    /**
     * The rasteriser. Compile, hand the plan to the worker, reinterpret the returned buffer as an
     * image.
     *
     * Compilation happens **on the main thread** even though the drawing happens in the worker. It
     * could be moved, but the plan is a pure function of the evaluated frame and compiling it here
     * means a compile error is reported against the frame that caused it, in this file, rather than
     * as a worker error string several layers away. The cost is one structured clone per frame.
     */
    rasterise: withRasteriseProfile(async (frame, size) => {
      const compiled = compileFrame(frame);
      if (!compiled.ok) {
        const detail = compiled.diagnostics.find((d) => d.severity === 'error')?.message ?? 'the frame did not compile';
        throw new Error(`export: frame could not be compiled — ${detail}`);
      }
      if (!renderer) {
        throw new Error('export: there is no renderer to draw with; the preview worker is not running.');
      }
      if (size.width < 1 || size.height < 1) {
        throw new Error(`export: invalid raster size ${String(size.width)}×${String(size.height)}`);
      }
      const result: RasteriseResult = await renderer.rasterise(compiled.plan, size.width, size.height);
      if (!result.ok || result.pixels === null) {
        throw new Error(`export: the renderer did not produce pixels — ${result.error ?? 'unknown reason'}`);
      }
      if (result.width !== size.width || result.height !== size.height) {
        /**
         * A size mismatch is checked rather than trusted. `png.ts` would happily encode a
         * differently-sized buffer and every downstream check would describe the wrong frame.
         */
        throw new Error(
          `export: the renderer returned ${String(result.width)}×${String(result.height)}, expected ${String(size.width)}×${String(size.height)}`,
        );
      }
      const image: RgbaImage = {
        width: result.width,
        height: result.height,
        data: new Uint8ClampedArray(result.pixels.buffer, result.pixels.byteOffset, result.pixels.byteLength),
        /**
         * Carried, not discarded.
         *
         * The executor reports an image layer it could not upload or draw here. Before this,
         * nothing in the product read the field, so the layer simply was not in the frame and
         * the job reported success — the last silent-omission channel in the build.
         */
        ...(result.imageIssues.length === 0 ? {} : { issues: result.imageIssues }),
      };
      return image;
    }),
  });
}

/**
 * Wrap the export rasteriser in an opt-in `export-rasterise` profiling span (R1.7).
 * With profiling disabled this adds one no-op call per frame and changes nothing else.
 */
function withRasteriseProfile<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args: A) => {
    const end = profileBegin('export-rasterise');
    try {
      return await fn(...args);
    } finally {
      end();
    }
  };
}
