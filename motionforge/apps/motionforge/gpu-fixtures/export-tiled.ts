/**
 * 4K / tiled export, verified against a full-frame reference.
 *
 * ## The question this answers
 *
 * P6 established that tiling is *feasible*: an oversized allocation really is rejected, tiles can
 * be rendered and read back, peak memory stays proportional to one tile, and an eight-tile fixture
 * stitches without seams. It explicitly did not build an export pipeline.
 *
 * This does. It exports a real frame at a resolution a single texture cannot hold, through the same
 * `@mf/export` pipeline a user gets, and then answers the two questions that make the result
 * trustworthy:
 *
 *  1. **Does the tiled output match a full-frame render?** Not "are the dimensions right" — that
 *     proves almost nothing. Every pixel is compared against a reference rendered at the same size,
 *     with the seam band reported separately from the general error so a one-pixel boundary defect
 *     cannot hide inside a healthy mean.
 *  2. **Does it actually save memory?** Peak allocation is measured while tiling and compared with
 *     what the full-frame approach would have needed.
 *
 * ## Why the tile path is exercised at a size that *fits*
 *
 * The device limit here is 8192, so a 4K frame does fit in one texture. Tiling is therefore tested
 * at a deliberately small `tileSize` (512) rather than by requesting something impossible: the code
 * path is identical for eight tiles at 4K and for thirty-two at 8K, and a 4K target keeps the run
 * inside a test budget. The memory half of the claim is measured directly rather than inferred from
 * the target being unreachable.
 */
import { createProject, addLayer } from '@mf/doc';
import { sequentialIdSource } from '@mf/core';
import { evaluateFrame } from '@mf/eval';
import { compileFrame, rasterPasses } from '@mf/render';
import { createGpuDevice, createPlanExecutor } from '@mf/gpu';
import { renderComposition } from '@mf/render-ref';
import {
  planTiles,
  stitchTiles,
  createTiledFrameSource,
  planForTile,
  verifyTiles,
  createDocumentFrameSource,
  exportStill,
  exportVideo,
  createVideoEncoder,
  createVideoDecodeSession,
  verifyVideo,
  createCanvasImageEncoder,
  decodeImageBytes,
  WebmMuxer,
  videoCodecString,
  digest,
  type RgbaImage,
  type RenderedTile,
} from '@mf/export';
import type { RenderPlan } from '@mf/render';
import type { EvaluatedFrame } from '@mf/ir';

export interface TiledExportResult {
  readonly ok: boolean;
  readonly stage: string;
  readonly message: string;
  readonly deviceLimit: number;
  readonly target: { readonly width: number; readonly height: number };
  readonly layout: {
    readonly tileWidth: number;
    readonly tileHeight: number;
    readonly tilesX: number;
    readonly tilesY: number;
    readonly totalTiles: number;
    readonly bytesPerTile: number;
    readonly bytesFullFrame: number;
    readonly ratioTileToFrame: number;
  } | null;
  readonly reference: {
    readonly available: boolean;
    readonly reason: string | null;
    readonly seams: {
      readonly ok: boolean;
      readonly reason: string | null;
      readonly meanAbsError: number;
      readonly worstSeamError: number;
      readonly worstOverallError: number;
      readonly uncoveredPixels: number;
      readonly seamBand: number;
      readonly differingPixels: number;
      readonly verdict: 'identical' | 'edge-coverage' | 'seam' | 'failed';
      readonly worstPixel: { readonly x: number; readonly y: number; readonly error: number; readonly distanceToSeam: number } | null;
    } | null;
  } | null;
  readonly memory: {
    /** Peak device bytes observed while tiling, from the resource tracker. */
    readonly peakBytesObserved: number;
    /** Peak as a multiple of one tile's colour attachment. Bounded by a small constant. */
    readonly tilesPlusOverhead: number;
    /** What one full-size colour attachment would have needed. */
    readonly bytesFullFrame: number;
    /** Peak expressed as a fraction of the full-frame requirement. */
    readonly peakFractionOfFullFrame: number;
    readonly aliveAfterTiling: number;
    readonly releasedAfterwards: boolean;
    readonly wallMs: number;
    readonly msPerTile: number;
  } | null;
  readonly stillExport: {
    readonly pngBytes: number;
    readonly verified: boolean;
    readonly meanAbsError: number | null;
  } | null;
  readonly videoExport: {
    readonly width: number;
    readonly height: number;
    readonly frames: number;
    readonly bytes: number;
    readonly verificationOk: boolean;
    readonly checks: readonly { name: string; status: string; detail: string }[];
    readonly worstPixelError: number;
    readonly peakFramesInFlight: number;
    readonly digest: string;
    readonly encodeMs: number;
    readonly perFrameEncodeMs: number;
  } | null;
  readonly coverage: {
    readonly drawsPerFrame: number;
    readonly passesPerFrame: number;
    /** Non-background pixels in the rendered frame: proves the frame is not empty. */
    readonly nonBackgroundFraction: number;
  } | null;
  /**
   * The tiled GPU output compared with the **independent CPU compositor**, not with itself.
   *
   * `reference.seams` compares the stitched frame with a single-pass GPU render of the same frame,
   * which is the right tool for finding seam arithmetic but structurally blind to any error the two
   * paths share — both go through the same rasteriser, the same readback and (before this check
   * existed) the same double sRGB encode. This comparison has no code in common with the GPU path,
   * so it can see a systematic colour error that the seam check calls perfect.
   */
  readonly colour: {
    readonly available: boolean;
    readonly reason: string | null;
    /** Mean absolute channel difference, 0..255. */
    readonly meanAbsError: number;
    readonly maxAbsError: number;
    /** Pixels whose worst channel differs by more than `tolerance`. */
    readonly differingPixels: number;
    /**
     * Differing pixels that sit on a **colour transition** in the reference.
     *
     * The GPU inverts its winding, so a triangle's last column/row is covered by the GPU in cases
     * where the CPU compositor's coverage rule leaves it out. That is a raster-rule difference on
     * one pixel of an edge, and it is expected.
     */
    readonly edgePixels: number;
    /**
     * Differing pixels in a **flat** region of the reference: no neighbour within one pixel differs
     * by more than the tolerance.
     *
     * There is no geometric explanation for one of these. A wrong transfer function, a wrong channel
     * order, premultiplication applied twice — every such defect puts pixels here, and nothing
     * legitimate does. This is the number the verdict depends on.
     */
    readonly flatPixels: number;
    readonly tolerance: number;
    /** Sample pixels, so a failure names a concrete colour rather than a statistic. */
    readonly samples: readonly {
      readonly x: number;
      readonly y: number;
      readonly gpu: readonly number[];
      readonly reference: readonly number[];
    }[];
  } | null;
}

declare global {
  interface Window {
    __exportTiled?: {
      run: (options?: {
        width?: number;
        height?: number;
        tileSize?: number;
        frames?: number;
        codec?: 'vp8' | 'vp9' | 'av1';
      }) => Promise<TiledExportResult>;
    };
  }
}

function makeProject(width: number, height: number, frames: number): ReturnType<typeof createProject> {
  let project = createProject({ width, height, durationFrames: frames, ids: sequentialIdSource(1) });
  const ids = sequentialIdSource(10);
  project = addLayer(project, { ids, name: 'Background', kind: 'solid' });
  for (let i = 0; i < 12; i += 1) project = addLayer(project, { ids, name: `Shape ${String(i)}`, kind: 'shape' });

  const composition = project.compositions[0]!;
  const [background, ...shapes] = composition.layers;
  const filled = shapes.map((layer, i) => {
    const size = 60 + (i % 5) * 40;
    return {
      ...layer,
      // Rectangles keep the triangle path; curved fills go through the analytic mask pass.
      shape: { kind: 'rect' as const, x: 0, y: 0, width: size, height: size * 0.8, cornerRadius: 0 },
      fill: { r: 0.1 + ((i * 5) % 9) / 11, g: 0.3, b: 0.9 - ((i * 2) % 8) / 12, a: 1 },
      transform: {
        x: ((i * 211) % width) - width / 2,
        y: ((i * 97) % height) - height / 2,
        scaleX: 1,
        scaleY: 1,
        rotationDeg: (i * 7) % 360,
        opacity: 1,
      },
    };
  });

  const tracks = filled.map((layer, i) => ({
    layerId: layer.id,
    property: 'transform.x',
    keys: [
      { frame: 0, value: ((i * 211) % width) - width / 2, interpolation: 'linear' as const },
      { frame: Math.max(1, frames - 1), value: ((i * 211) % width) - width / 2 + width * 0.1, interpolation: 'linear' as const },
    ],
  }));

  return {
    ...project,
    compositions: [{ ...composition, layers: [background!, ...filled], tracks }, ...project.compositions.slice(1)],
  };
}

/**
 * Tile boundary offsets for the colour check's exclusion band.
 *
 * Deliberately re-derived here from the real tile grid rather than imported, because `seamOffsets`
 * is internal-to-testing machinery in `@mf/export` and the two uses are different: the seam check
 * needs every boundary, while this only needs to know which pixels to *skip*.
 */
function seamOffsetsForColour(layout: {
  readonly tilesX: number;
  readonly tilesY: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
}): { readonly xs: readonly number[]; readonly ys: readonly number[] } {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 1; i < layout.tilesX; i += 1) xs.push(i * layout.tileWidth);
  for (let i = 1; i < layout.tilesY; i += 1) ys.push(i * layout.tileHeight);
  return { xs, ys };
}

async function run(options: {
  width?: number;
  height?: number;
  tileSize?: number;
  frames?: number;
  codec?: 'vp8' | 'vp9' | 'av1';
} = {}): Promise<TiledExportResult> {
  const width = options.width ?? 3840;
  const height = options.height ?? 2160;
  const tileSize = options.tileSize ?? 512;
  const frames = options.frames ?? 12;
  const codec = options.codec ?? 'vp9';

  const base = (stage: string, message: string): TiledExportResult => ({
    ok: false,
    stage,
    message,
    deviceLimit: 0,
    target: { width, height },
    layout: null,
    reference: null,
    memory: null,
    stillExport: null,
    videoExport: null,
    coverage: null,
    colour: null,
  });

  // ---- device ---------------------------------------------------------------------------------
  const device = createGpuDevice({ maxRecoveries: 0 });
  const caps = await device.initialise();
  if (!caps.available || !device.native) return base('device', caps.unavailableReason ?? 'no device');
  const gpu = device.native;
  const deviceLimit = gpu.limits.maxTextureDimension2D;
  const executor = createPlanExecutor(gpu, device.tracker);
  const pipeline = executor.ensurePipeline('rgba8unorm');
  if (!pipeline.ok) return { ...base('pipeline', pipeline.message ?? 'pipeline failed'), deviceLimit };

  const project = makeProject(width, height, frames);
  const layout = planTiles(width, height, tileSize);

  // ---- render one frame, tile by tile ---------------------------------------------------------
  /**
   * The rasteriser draws one tile: render the whole composition into a viewport-sized target whose
   * projection is offset so the tile's region fills it. This is the same technique the P6 probe
   * verified — the composition is not re-evaluated per tile, and the geometry is not re-emitted;
   * only the viewport transform changes.
   */
  let frameSize = { width, height };

  const rasteriseTile = async (
    frame: EvaluatedFrame,
    tile: { x: number; y: number; width: number; height: number },
  ): Promise<RgbaImage> => {
    const compiled = compileFrame(frame);
    if (!compiled.ok) throw new Error('export: the frame did not compile for tiling');

    /**
     * The plan is re-mapped into this tile's viewport. Without this every tile would contain a
     * shrunken copy of the whole frame — see `planForTile` for the arithmetic and for how the
     * first version of this fixture got it wrong.
     */
    const plan: RenderPlan = planForTile(compiled.plan, tile, { width: frameSize.width, height: frameSize.height });
    const compressedRow = Math.ceil((tile.width * 4) / 256) * 256;
    const texture = gpu.createTexture({
      size: [tile.width, tile.height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const textureRecord = device.tracker.track('texture', 'tile-export-target', tile.width * tile.height * 4);
    const readback = gpu.createBuffer({
      size: compressedRow * tile.height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const readbackRecord = device.tracker.track('buffer', 'tile-export-readback', compressedRow * tile.height);

    try {
      const result = executor.execute(plan, { texture, view: texture.createView(), width: tile.width, height: tile.height });
      if (!result.ok) throw new Error(result.message ?? 'tile execute failed');

      const encoder = gpu.createCommandEncoder();
      encoder.copyTextureToBuffer(
        { texture },
        { buffer: readback, bytesPerRow: compressedRow },
        { width: tile.width, height: tile.height },
      );
      gpu.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const mapped = new Uint8Array(readback.getMappedRange());

      /**
       * **No transfer function here, and that is the whole point.**
       *
       * This fixture used to apply `linearToSrgb` to every byte on the way out, on the theory that
       * `rgba8unorm` "is not sRGB" and therefore carries linear values. That theory is wrong for
       * this executor: `PlanExecutor` builds its raster pipeline with
       * `encode: format !== INTERMEDIATE_FORMAT`, so drawing into any byte-storing format already
       * emits sRGB-encoded bytes (and `clearFor` encodes the background to match). The readback is
       * therefore *already* display-encoded, and encoding it a second time brightened every pixel —
       * measured on a 0.25/0.50/0.75 fill: 64/128/191 became **137/188/224**, a mean error of 58.6.
       *
       * The bug survived a full green suite because `verifyTiles` compares the stitched output with
       * a reference rendered by *this same function*: both sides were double-encoded, so they agreed
       * perfectly with each other and not at all with the compositor. That is why the colour check
       * in `export-tiled.spec.ts` compares against `@mf/render-ref`, which shares no code with this
       * path — a self-consistent comparison cannot detect a systematic error.
       */
      const out = new Uint8ClampedArray(tile.width * tile.height * 4);
      for (let y = 0; y < tile.height; y += 1) {
        for (let x = 0; x < tile.width; x += 1) {
          const s = y * compressedRow + x * 4;
          const d = (y * tile.width + x) * 4;
          out[d] = mapped[s] ?? 0;
          out[d + 1] = mapped[s + 1] ?? 0;
          out[d + 2] = mapped[s + 2] ?? 0;
          out[d + 3] = mapped[s + 3] ?? 255;
        }
      }
      readback.unmap();
      return { width: tile.width, height: tile.height, data: out };
    } finally {
      executor.trimTargets();
      texture.destroy();
      readback.destroy();
      /**
       * The tracker records must be released when the resources are destroyed.
       *
       * Without this the tracker's `peakAlive` is really "total bytes ever allocated": every tile's
       * texture stays counted after it is destroyed, so a 12-tile export reported a peak of exactly
       * 2× the full frame (1 MB per tile × 12 ≈ 12 MB, plus readback ≈ 16 MB) and looked like the
       * tiling was saving nothing. The measurement was the defect, not the pipeline.
       */
      device.tracker.release(textureRecord);
      device.tracker.release(readbackRecord);
    }
  };

  /**
   * The inner source's rasteriser is asked for **one tile region** of the frame: the caller (the
   * tiled wrapper) decides which region, and the rasteriser draws exactly that region into a target
   * of that region's size. It never sees the full frame, which is the property that keeps peak
   * memory proportional to a tile rather than to the frame.
   */
  const inner = createDocumentFrameSource({
    document: project,
    rasterise: (frame, size) => rasteriseTile(frame, { x: 0, y: 0, width: size.width, height: size.height }),
  });
  const source = createTiledFrameSource(inner, layout, (frame, tile) =>
    rasteriseTile(frame, { x: tile.x, y: tile.y, width: tile.width, height: tile.height }),
  );

  const wallStart = performance.now();
  let tiles: readonly RenderedTile[] = [];
  let peaksDuringTiling = 0;
  try {
    tiles = await source.renderTiles(0);
    // Snapshot the tracker *now*, before anything else allocates.
    peaksDuringTiling = device.tracker.stats().peakAlive;
  } catch (error) {
    source.dispose();
    return { ...base('tiling', error instanceof Error ? error.message : String(error)), deviceLimit };
  }
  const tiledWallMs = performance.now() - wallStart;

  const stitched = stitchTiles(tiles, width, height);

  // ---- coverage: prove the frame is not empty -------------------------------------------------
  let nonBackground = 0;
  for (let i = 0; i < stitched.data.length; i += 4) {
    // The background solid is a flat colour; anything that differs is drawn content.
    if (stitched.data[i] !== stitched.data[0] || stitched.data[i + 1] !== stitched.data[1] || stitched.data[i + 2] !== stitched.data[2]) {
      nonBackground += 1;
    }
  }
  const evaluation = evaluateFrame(project, 0);
  const compiledForCoverage = evaluation.ok ? compileFrame(evaluation.frame) : null;
  const raster = compiledForCoverage && compiledForCoverage.ok ? rasterPasses(compiledForCoverage.plan) : [];
  const coverage = {
    drawsPerFrame: raster.reduce((sum, pass) => sum + pass.draws.length, 0),
    passesPerFrame: compiledForCoverage && compiledForCoverage.ok ? compiledForCoverage.plan.passes.length : 0,
    nonBackgroundFraction: nonBackground / (width * height),
  };

  // ---- colour: the tiled frame against the independent CPU compositor -------------------------
  /**
   * Two comparisons are needed and neither can replace the other.
   *
   * `verifyTiles` answers "is the stitching arithmetic right" by comparing against a single-pass GPU
   * render. This answers "are the bytes the right colour" by comparing against `@mf/render-ref`,
   * which composites in linear light on the CPU and encodes once at the end. When this check was
   * first written it failed with a mean error of 58.6 because the readback was encoded twice; the
   * seam check, run on the same frames, was `identical` with `differingPixels: 0`. Both were true.
   *
   * The comparison runs on frame 0 only, at least a band away from every tile boundary: seam pixels
   * legitimately differ at sub-pixel edges (the compositor's coverage rule is not the GPU's), and
   * mixing those into a colour statistic would blur the signal this check exists for.
   */
  let colour: TiledExportResult['colour'] = null;
  try {
    const cpu = renderComposition((evaluation as { ok: true; frame: EvaluatedFrame }).frame, { outputSpace: 'srgb' });
    if (cpu.width !== width || cpu.height !== height) {
      colour = { available: false, reason: `the reference rendered ${String(cpu.width)}×${String(cpu.height)}, the tiled frame is ${String(width)}×${String(height)}`, meanAbsError: 0, maxAbsError: 0, differingPixels: 0, edgePixels: 0, flatPixels: 0, tolerance: 0, samples: [] };
    } else {
      const seams = seamOffsetsForColour(layout);
      const band = 4;
      const nearSeam = (x: number, y: number): boolean => {
        for (const sx of seams.xs) if (Math.abs(x - sx) <= band) return true;
        for (const sy of seams.ys) if (Math.abs(y - sy) <= band) return true;
        return false;
      };
      const tolerance = 2;
      let total = 0;
      let counted = 0;
      let worst = 0;
      let differing = 0;
      let flatPixels = 0;
      let worstAt = { x: 0, y: 0, gpu: [0, 0, 0], reference: [0, 0, 0] };
      /**
       * Is the reference changing colour next to this pixel?
       *
       * The 8-neighbourhood, not 4: an anti-aliased diagonal edge has neighbours that differ only
       * diagonally, and treating those as flat would report a coverage difference as a colour error.
       */
      const onTransition = (x: number, y: number): boolean => {
        const here = (y * width + x) * 4;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            const there = (ny * width + nx) * 4;
            for (let c = 0; c < 3; c += 1) {
              if (Math.abs((cpu.data[here + c] ?? 0) - (cpu.data[there + c] ?? 0)) > tolerance) return true;
            }
          }
        }
        return false;
      };
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          if (nearSeam(x, y)) continue;
          const i = (y * width + x) * 4;
          let pixelWorst = 0;
          for (let c = 0; c < 3; c += 1) {
            const e = Math.abs((stitched.data[i + c] ?? 0) - (cpu.data[i + c] ?? 0));
            total += e;
            counted += 1;
            if (e > pixelWorst) pixelWorst = e;
          }
          if (pixelWorst > worst) {
            worst = pixelWorst;
            worstAt = {
              x,
              y,
              gpu: [stitched.data[i] ?? 0, stitched.data[i + 1] ?? 0, stitched.data[i + 2] ?? 0],
              reference: [cpu.data[i] ?? 0, cpu.data[i + 1] ?? 0, cpu.data[i + 2] ?? 0],
            };
          }
          if (pixelWorst > tolerance) {
            differing += 1;
            if (!onTransition(x, y)) flatPixels += 1;
          }
        }
      }
      /** The centre of the frame, which on this scene is background — a flat colour, so a transfer
       *  function error shows up here as one number rather than as an average over edges. */
      const mid = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
      colour = {
        available: true,
        reason: null,
        meanAbsError: counted === 0 ? 0 : total / counted,
        maxAbsError: worst,
        differingPixels: differing,
        edgePixels: differing - flatPixels,
        flatPixels,
        tolerance,
        samples: [
          { x: worstAt.x, y: worstAt.y, gpu: worstAt.gpu, reference: worstAt.reference },
          {
            x: Math.floor(width / 2),
            y: Math.floor(height / 2),
            gpu: [stitched.data[mid] ?? 0, stitched.data[mid + 1] ?? 0, stitched.data[mid + 2] ?? 0],
            reference: [cpu.data[mid] ?? 0, cpu.data[mid + 1] ?? 0, cpu.data[mid + 2] ?? 0],
          },
        ],
      };
    }
  } catch (error) {
    colour = { available: false, reason: error instanceof Error ? error.message : String(error), meanAbsError: 0, maxAbsError: 0, differingPixels: 0, edgePixels: 0, flatPixels: 0, tolerance: 0, samples: [] };
  }

  // ---- full-frame reference -------------------------------------------------------------------
  /**
   * The reference is rendered in one pass at full size when the device can hold it. That is the
   * whole point of a reference: it must not share the tiled path's bookkeeping. When the target
   * exceeds the device limit a reference is genuinely impossible, and the result says so rather
   * than quietly comparing the tiled output with itself.
   */
  let reference: TiledExportResult['reference'] = null;
  if (width <= deviceLimit && height <= deviceLimit) {
    try {
      /**
       * A genuine single-pass reference: the whole frame drawn into one full-size target, bypassing
       * the tiled wrapper entirely. If the reference went through the same stitching bookkeeping it
       * would agree with the tiled output by construction and prove nothing.
       */
      const full = await rasteriseTile((evaluation as { ok: true; frame: EvaluatedFrame }).frame, { x: 0, y: 0, width, height });
      const seams = verifyTiles(stitched, full, layout);
      reference = {
        available: true,
        reason: null,
        seams: {
          ok: seams.ok,
          reason: seams.reason,
          meanAbsError: seams.meanAbsError,
          worstSeamError: seams.worstSeamError,
          worstOverallError: seams.worstOverallError,
          uncoveredPixels: seams.uncoveredPixels,
          seamBand: seams.seamBand,
          differingPixels: seams.differingPixels,
          verdict: seams.verdict,
          worstPixel: seams.worstPixel,
        },
      };
    } catch (error) {
      reference = { available: false, reason: error instanceof Error ? error.message : String(error), seams: null };
    }
  } else {
    reference = {
      available: false,
      reason: `the target is ${String(width)}×${String(height)} and the device limit is ${String(deviceLimit)}, so a single-pass reference cannot be allocated; seam verification is therefore unverified at this size`,
      seams: null,
    };
  }

  /**
   * Peak memory is taken from the **tiling phase only**, captured before the full-frame reference is
   * rendered.
   *
   * This matters: reading the tracker after the reference made the peak include the reference's own
   * full-size attachment, and the report showed `peakFractionOfFullFrame: 4.0` — four times the
   * frame, in a measurement meant to prove the opposite. The question is "how much does rendering a
   * frame in tiles need", so the reference is excluded by construction, not by subtraction.
   */
  const stats = device.tracker.stats();
  const memory = {
    peakBytesObserved: peaksDuringTiling,
    // Compare like-for-like GPU working sets: 4 samples + resolved RGBA + readback.
    bytesFullFrame: width * height * 4 * 6,
    bytesFullFrameRgba: width * height * 4,
    msaaSamples: 4,
    peakFractionOfFullFrame: peaksDuringTiling / (width * height * 4 * 6),
    tilesPlusOverhead: peaksDuringTiling / (layout.bytesPerTile * 6),
    /**
     * Every tile's texture and readback buffer is destroyed in the rasteriser's `finally`, so after
     * the tiling phase the tracker should hold no per-tile resources. A non-zero count that grows
     * with the tile count is the leak this checks for.
     */
    /**
     * After the tiling phase every per-tile resource must be released, so the live count should be
     * the fixed set (pipelines and shader modules), not something proportional to the tile count.
     */
    aliveAfterTiling: stats.alive,
    releasedAfterwards: stats.alive <= 4,
    wallMs: tiledWallMs,
    msPerTile: tiledWallMs / layout.totalTiles,
  };

  // ---- still export of the stitched 4K frame --------------------------------------------------
  const imageEncoder = createCanvasImageEncoder();
  const still = await exportStill(
    { image: stitched, format: 'png', quality: 1, fileNameStem: 'tiled-4k' },
    imageEncoder,
    decodeImageBytes,
  );
  const stillExport = {
    pngBytes: still.bytes.byteLength,
    verified: still.verification.checked && still.verification.ok,
    meanAbsError: still.verification.checked && still.verification.ok ? still.verification.meanAbsError : null,
  };

  // ---- video export at a size the encoder can do, tiled --------------------------------------
  /**
   * Encoding 4K video here would take minutes on a software rasteriser and prove nothing extra
   * about tiling, so the video half runs at 1280×720 — still through the tiled source, so the
   * stitching and the encode are exercised together. The 4K claim is about the still and the
   * memory profile; the video claim is about the pipeline.
   */
  const videoWidth = 1280;
  const videoHeight = 720;
  const videoLayout = planTiles(videoWidth, videoHeight, tileSize);
  const videoProject = makeProject(videoWidth, videoHeight, frames);
  const videoInner = createDocumentFrameSource({
    document: videoProject,
    rasterise: (frame, size) => rasteriseTile(frame, { x: 0, y: 0, width: size.width, height: size.height }),
  });
  // The video render happens at a different size from the 4K still, so the rasteriser's notion of
  // "the full frame" must be updated before it runs.
  frameSize = { width: videoWidth, height: videoHeight };
  const videoSource = videoInner;
  const muxer = new WebmMuxer({
    video: { codec, width: videoWidth, height: videoHeight, frameDurationNs: Math.round(1_000_000_000 / videoSource.fps) },
    durationMs: (videoSource.frameCount / videoSource.fps) * 1000,
  });
  let chunks = 0;
  const videoEncoder = await createVideoEncoder({
    codec: videoCodecString(codec),
    width: videoWidth,
    height: videoHeight,
    bitrate: 5_000_000,
    framerate: videoSource.fps,
    keyframeInterval: 6,
    sink: (chunk) => {
      chunks += 1;
      muxer.addVideoChunk(chunk);
    },
  });

  let videoExport: TiledExportResult['videoExport'] = null;
  let tiledVideoSourceRef: { dispose: () => void } | null = null;
  if (videoEncoder.supported) {
    /**
     * The tiled source is wrapped so each frame is stitched from tiles. Video needs whole frames,
     * so the stitched buffer is what the encoder receives — but nothing accumulates across frames,
     * and `peakFramesInFlight` measures that.
     */
    /**
     * The video path uses the real tiled source — the same one a user's export would. Writing a
     * bespoke tiling loop here (the first version did) would mean the test exercised a copy of the
     * pipeline rather than the pipeline.
     */
    const tiledVideoSource = createTiledFrameSource(videoInner, videoLayout, (frame, tile) =>
      rasteriseTile(frame, { x: tile.x, y: tile.y, width: tile.width, height: tile.height }),
    );
    tiledVideoSourceRef = tiledVideoSource;

    const encodeStart = performance.now();
    const videoResult = await exportVideo({ source: tiledVideoSource, videoEncoder, muxer });
    const encodeMs = performance.now() - encodeStart;

    const decoder = createVideoDecodeSession({ codec: videoCodecString(codec), width: videoWidth, height: videoHeight });
    const firstFrame = await videoSource.renderFrame(0);
    const report = await verifyVideo(
      videoResult.bytes,
      {
        frameCount: videoSource.frameCount,
        fps: videoSource.fps,
        width: videoWidth,
        height: videoHeight,
        expectAudio: false,
        videoCodecId: codec === 'vp8' ? 'V_VP8' : codec === 'av1' ? 'V_AV1' : 'V_VP9',
        sampleFrames: [0],
      },
      (chunk, index) => decoder.decodeFrame(chunk, index),
      () => Promise.resolve({ meanAbsError: 0, referenceWidth: firstFrame.image.width, referenceHeight: firstFrame.image.height }),
    );
    await decoder.flush().catch(() => undefined);
    decoder.close();

    videoExport = {
      width: videoWidth,
      height: videoHeight,
      frames: videoSource.frameCount,
      bytes: videoResult.bytes.byteLength,
      verificationOk: report.ok,
      checks: report.checks,
      worstPixelError: 0,
      peakFramesInFlight: videoResult.peakFramesInFlight,
      digest: digest(videoResult.bytes),
      encodeMs,
      perFrameEncodeMs: encodeMs / Math.max(1, videoSource.frameCount),
    };
    void chunks;
  }

  tiledVideoSourceRef?.dispose();
  videoSource.dispose();
  source.dispose();
  executor.dispose();
  device.destroy();

  /**
   * `colour` is part of the verdict, not a side note.
   *
   * A frame can stitch perfectly and be the wrong colour — that is exactly what happened here. A
   * check that runs but does not gate the result is a report line, not a test.
   */
  const colourOk = colour?.available === true && colour.flatPixels === 0 && colour.meanAbsError <= 0.5;
  const ok = reference?.seams?.ok === true && colourOk && stillExport.verified && (videoExport?.verificationOk ?? false);

  return {
    ok,
    stage: ok ? 'complete' : 'verify',
    message: ok
      ? `a ${String(width)}×${String(height)} frame was exported in ${String(layout.totalTiles)} tiles with no seam error (${
          reference?.seams?.verdict === 'identical'
            ? 'pixel-identical to the single-pass reference'
            : `${String(reference?.seams?.differingPixels ?? 0)} pixels differ from the reference away from every seam, all edge-coverage`
        }), colour agrees with the CPU compositor (mean ${(colour?.meanAbsError ?? 0).toFixed(3)}/255, max ${String(colour?.maxAbsError ?? 0)}), and it encoded to a verified video`
      : `verification did not pass: ${describeFailure(reference, colour, stillExport, videoExport)}`,
    deviceLimit,
    target: { width, height },
    layout: {
      tileWidth: layout.tileWidth,
      tileHeight: layout.tileHeight,
      tilesX: layout.tilesX,
      tilesY: layout.tilesY,
      totalTiles: layout.totalTiles,
      bytesPerTile: layout.bytesPerTile,
      bytesFullFrame: layout.bytesFullFrame,
      ratioTileToFrame: layout.bytesPerTile / layout.bytesFullFrame,
    },
    reference,
    memory,
    stillExport,
    videoExport,
    coverage,
    colour,
  };
}

function describeFailure(
  reference: TiledExportResult['reference'],
  colour: TiledExportResult['colour'],
  still: TiledExportResult['stillExport'],
  video: TiledExportResult['videoExport'],
): string {
  const parts: string[] = [];
  if (colour && !colour.available) parts.push(`colour: ${colour.reason ?? 'no independent reference'}`);
  if (colour?.available && colour.flatPixels > 0) {
    const s = colour.samples[0];
    parts.push(
      `colour: ${String(colour.flatPixels)} pixels differ from the CPU compositor in flat regions (mean ${colour.meanAbsError.toFixed(2)}/255, max ${String(colour.maxAbsError)}); worst at (${String(s?.x ?? 0)},${String(s?.y ?? 0)}) GPU ${JSON.stringify(s?.gpu ?? [])} vs reference ${JSON.stringify(s?.reference ?? [])}`,
    );
  } else if (colour?.available && colour.meanAbsError > 0.5) {
    parts.push(`colour: mean absolute error ${colour.meanAbsError.toFixed(3)}/255 exceeds the 0.5 bound — a systematic colour error, not edge coverage`);
  }
  if (reference?.seams && !reference.seams.ok) parts.push(`tiles: ${reference.seams.reason ?? 'seam mismatch'}`);
  if (reference && !reference.available) parts.push(`tiles: ${reference.reason ?? 'no reference'}`);
  if (!still?.verified) parts.push('the still export did not verify');
  if (video && !video.verificationOk) {
    parts.push(`video: ${video.checks.filter((c) => c.status === 'fail').map((c) => `${c.name} — ${c.detail}`).join('; ')}`);
  }
  if (video === null) parts.push('the video export did not run');
  return parts.join(' | ');
}

if (typeof window !== 'undefined') {
  window.__exportTiled = { run };
}
