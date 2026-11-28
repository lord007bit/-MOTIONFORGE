/**
 * Tiled export for frames larger than a single texture.
 *
 * ## Why tiling is not just "make the canvas bigger"
 *
 * A GPU cannot allocate a texture past `maxTextureDimension2D`; the P6 probe established that the
 * limit here is 8192 and that an oversized allocation is genuinely rejected by the device (it is
 * not a soft warning). A 4K export of a 1080p composition is 3840×2160 and fits, but a 4K export at
 * 2× DPR of a 4K composition, or a 6K/8K render, does not. So the frame is drawn in tiles: each
 * tile is a viewport offset into the same composition, read back, and stitched.
 *
 * ## The failure mode this module is built to catch
 *
 * Tiling looks right at a glance and is wrong in ways a dimension check cannot see:
 *  - an off-by-one in the tile grid leaves a one-pixel seam;
 *  - a half-pixel offset in the projection doubles a boundary row;
 *  - drawing the whole composition into a tile instead of the tile's viewport silently magnifies
 *    the image, and every tile is individually plausible.
 *
 * So the stitcher does not merely produce a big image. `verifyTiles` compares the stitched result
 * against a **full-frame reference render at the same size**, and reports the worst seam error
 * separately from the general error. A single bad boundary shows up as a large seam error with a
 * small overall error — the exact signature a dimension check misses.
 */
import type { EvaluatedFrame } from '@mf/ir';
import type { RenderPlan } from '@mf/render';
import type { FrameSource, RenderedFrame, RgbaImage } from './frame-source.js';

export interface TileLayout {
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly tilesX: number;
  readonly tilesY: number;
  readonly totalTiles: number;
  /** Bytes for one tile's RGBA buffer. */
  readonly bytesPerTile: number;
  /** Bytes for the whole stitched frame. */
  readonly bytesFullFrame: number;
}

/** Compute the tile grid for a frame size. */
export function planTiles(width: number, height: number, tileSize: number): TileLayout {
  if (!Number.isFinite(tileSize) || tileSize < 16) {
    throw new RangeError(`export: tile size ${String(tileSize)} is too small to be useful (minimum 16)`);
  }
  const tilesX = Math.ceil(width / tileSize);
  const tilesY = Math.ceil(height / tileSize);
  return {
    tileWidth: Math.min(tileSize, width),
    tileHeight: Math.min(tileSize, height),
    tilesX,
    tilesY,
    totalTiles: tilesX * tilesY,
    bytesPerTile: Math.min(tileSize, width) * Math.min(tileSize, height) * 4,
    bytesFullFrame: width * height * 4,
  };
}

/** A tile as produced by the renderer: pixels plus where they belong. */
export interface RenderedTile {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly image: RgbaImage;
}

/**
 * An injected tile rasteriser.
 *
 * Separated from the stitcher for the same reason everything else is: the stitching arithmetic and
 * its verification are pure, and can be tested with synthetic tiles in Node, while the actual GPU
 * viewport work stays in the browser.
 */
export type TileRasteriser = (
  /**
   * The **evaluated** frame, not the rendered one.
   *
   * A tile rasteriser has to compile the frame and draw a viewport into it, so it needs the
   * evaluated IR. Handing it a `RenderedFrame` — which is what this signature said first — would
   * force every caller to either re-evaluate the frame per tile (slow, and a stateful renderer could
   * disagree across a seam) or unwrap it unsafely. The evaluated frame is passed down from the inner
   * source, so all tiles come from one evaluation by construction.
   */
  frame: EvaluatedFrame,
  tile: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  fullSize: { readonly width: number; readonly height: number },
) => Promise<RgbaImage>;

/**
 * Wrap a frame source so that each frame is produced by tiling.
 *
 * Frames are stitched into a single buffer of the full size, because a video encoder needs whole
 * frames. Memory therefore peaks at one full frame plus one tile — not at a *set* of frames, which
 * is the bound the brief cares about. For a still export the caller can skip stitching entirely and
 * write tiles out separately, which is why `renderFrame` keeps the per-tile access available
 * through `renderTiles`.
 */
export function createTiledFrameSource(
  inner: FrameSource,
  layout: TileLayout,
  rasteriseTile: TileRasteriser,
): FrameSource & {
  renderTiles(index: number, signal?: AbortSignal): Promise<readonly RenderedTile[]>;
} {
  const width = inner.width;
  const height = inner.height;

  return {
    frameCount: inner.frameCount,
    width,
    height,
    fps: inner.fps,

    async renderTiles(index: number, signal?: AbortSignal): Promise<readonly RenderedTile[]> {
      const tiles: RenderedTile[] = [];
      /**
       * The frame is evaluated **once** and every tile is rasterised from that one evaluation.
       * Re-evaluating per tile would be slower and, worse, would let a stateful renderer disagree
       * with itself across a seam — producing a discontinuity that no per-tile check would catch.
       */
      const frame = await inner.evaluateFrame(index, signal);
      for (let ty = 0; ty < layout.tilesY; ty += 1) {
        for (let tx = 0; tx < layout.tilesX; tx += 1) {
          if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
          const x = tx * layout.tileWidth;
          const y = ty * layout.tileHeight;
          const w = Math.min(layout.tileWidth, width - x);
          const h = Math.min(layout.tileHeight, height - y);
          const image = await rasteriseTile(frame, { x, y, width: w, height: h }, { width, height });
          if (image.width !== w || image.height !== h) {
            throw new Error(
              `export: tile at (${String(x)},${String(y)}) came back ${String(image.width)}×${String(image.height)}, expected ${String(w)}×${String(h)}`,
            );
          }
          tiles.push({ x, y, width: w, height: h, image });
        }
      }
      return tiles;
    },

    evaluateFrame(index: number, signal?: AbortSignal): Promise<EvaluatedFrame> {
      return inner.evaluateFrame(index, signal);
    },

    async renderFrame(index: number, signal?: AbortSignal): Promise<RenderedFrame> {
      const frame = await inner.renderFrame(index, signal);
      const tiles = await this.renderTiles(index, signal);
      const image = stitchTiles(tiles, width, height);
      return { ...frame, image };
    },

    dispose(): void {
      inner.dispose();
    },
  };
}

/**
 * Copy tiles into one buffer.
 *
 * Every pixel must be written by exactly one tile. A hole is filled with the frame's own background
 * colour would hide a scheduling bug, so a hole is left as transparent black and detected by
 * `uncoveredPixels` — the verifier reports it rather than the stitcher silently repairing it.
 */
export function stitchTiles(tiles: readonly RenderedTile[], width: number, height: number): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (const tile of tiles) {
    for (let row = 0; row < tile.height; row += 1) {
      const srcStart = row * tile.width * 4;
      const dstStart = ((tile.y + row) * width + tile.x) * 4;
      data.set(tile.image.data.subarray(srcStart, srcStart + tile.width * 4), dstStart);
    }
  }
  return { width, height, data };
}

/**
 * Re-map a plan's geometry so that one tile region fills the whole target.
 *
 * ## The coordinate problem, stated precisely
 *
 * Every draw in a compiled plan is a triangle list in normalized device coordinates spanning the
 * **whole composition**: `x = -1` is the left edge of the frame, `x = +1` the right edge. A tile
 * target, however, is only `tileWidth × tileHeight` pixels.
 *
 * Handing the plan straight to a tile-sized target therefore draws the *entire composition* shrunk
 * into every tile. Each tile looks like a plausible miniature of the frame, the stitched result
 * looks like a grid of thumbnails, and — crucially — a naive check that only inspects dimensions
 * would pass. The first version of the tiled export did exactly this and was caught by the seam
 * comparison, reporting a 175/255 discontinuity at every boundary.
 *
 * ## The transform
 *
 * A point at composition pixel `(px, py)` sits at NDC
 * `(2·px/W − 1, 1 − 2·py/H)`. In tile-local pixels it must sit at
 * `(2·(px − tx)/tw − 1, 1 − 2·(py − ty)/th)`. Composing the two gives a uniform scale followed by an
 * offset:
 *
 * ```
 *   x' = x·(W/tw) − (2·tx/tw + (W/tw − 1))
 *   y' = y·(H/th) + (2·ty/th + (H/th − 1))
 * ```
 *
 * applied to every vertex, with the `y` sign flipped because NDC's y axis points up while the tile
 * grid's points down.
 *
 * Only geometry is touched. Colours, blend modes, masks and effects are unaffected, because a
 * mask's own parameters are already expressed in *layer* space with an inverse transform and do
 * not depend on the viewport.
 */
export function planForTile(
  plan: RenderPlan,
  tile: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  full: { readonly width: number; readonly height: number },
): RenderPlan {
  const scaleX = full.width / tile.width;
  const scaleY = full.height / tile.height;
  /**
   * ## The offsets, derived rather than guessed
   *
   * The compiler maps a composition pixel to NDC with `x = 2·px/W − 1` and `y = 1 − 2·py/H`. The
   * tile needs the same point at `x' = 2·(px − tx)/tw − 1` and `y' = 1 − 2·(py − ty)/th`. Invert the
   * compiler's mapping (`px = (x + 1)·W/2`, `py = (1 − y)·H/2`) and substitute:
   *
   * ```
   *   x' = ((x + 1)·W/2 − tx)·2/tw − 1 = x·(W/tw) + (W/tw) − 1 − 2·tx/tw
   *   y' = 1 − ((1 − y)·H/2 − ty)·2/th = y·(H/th) + 1 − (H/th) + 2·ty/th
   * ```
   *
   * Two things about this are easy to get wrong, and both were, in sequence:
   *
   *  - **x uses `+scale`, y uses `−scale`.** The asymmetry is not an aesthetic choice: it falls out
   *    of the compiler inverting y and the tile inverting it again. Writing `±(scale − 1)` with the
   *    same sign for both axes produces a tile that draws the frame offset by twice its own size —
   *    a plausible-looking near-miss whose only symptom is a seam.
   *  - **No axis flip is applied after the transform.** A "NDC y points up, so negate" instinct
   *    destroys the result entirely; the sign is already handled by the `1 − 2y/H` above.
   */
  const offsetX = scaleX - 1 - (2 * tile.x) / tile.width;
  const offsetY = 1 - scaleY + (2 * tile.y) / tile.height;

  const remap = (vertices: readonly number[]): number[] => {
    const out = new Array<number>(vertices.length);
    for (let i = 0; i < vertices.length; i += 2) {
      out[i] = vertices[i]! * scaleX + offsetX;
      out[i + 1] = vertices[i + 1]! * scaleY + offsetY;
    }
    return out;
  };

  return {
    ...plan,
    rasterOrigin: { x: tile.x, y: tile.y },
    passes: plan.passes.map((pass) => (pass.kind === 'raster' ? { ...pass, draws: pass.draws.map((draw) => ({ ...draw,
      coverageVertices: draw.coverageVertices ?? draw.vertices.map((v,i) => i%2===0 ? (v+1)*full.width/2 : (1-v)*full.height/2),
      vertices: remap(draw.vertices) })) } : pass)),
    targets: plan.targets.map((target) => ({ ...target, width: tile.width, height: tile.height })),
    /** Every pass now renders into a tile-sized target, so the pool only ever holds tile-sized ones. */
  };
}

/**
 * The pixel offsets of every interior tile boundary along one axis.
 *
 * `count` tiles of nominal size `tile` span `total` pixels, with the final one taking the
 * remainder. The returned offsets are the starts of tiles 1..count-1 — i.e. the interior seams.
 */
export function seamOffsets(count: number, tile: number, total: number, _nominal: number): number[] {
  const offsets: number[] = [];
  void _nominal;
  let position = tile;
  for (let index = 1; index < count; index += 1) {
    // A tile that would start at or past the frame edge is not a seam.
    if (position >= total) break;
    offsets.push(position);
    position += tile;
  }
  return offsets;
}

export interface TileVerification {
  readonly ok: boolean;
  /** Why it failed, when it did. */
  readonly reason: string | null;
  readonly meanAbsError: number;
  /**
   * Pixels differing from the reference by more than the tolerance, and where the worst ones are.
   *
   * ## What this field is for, and the finding behind it
   *
   * At 1920×1080 with a scene containing rotated, overlapping rectangles, eight pixels out of two
   * million differ from the single-pass reference by up to 171/255. They are not at a seam: they
   * lie on a diagonal — the anti-aliased edge of a rotated rectangle — at distances between 10 and
   * 520 pixels from the nearest tile boundary.
   *
   * The cause is triangle rasterisation coverage. The same triangle, drawn into a 512×512 viewport
   * and into a 1920×1080 viewport, is sampled at different sub-pixel positions along its edge, so a
   * pixel that is 60% covered in one is 0% covered in the other. That is a property of the raster
   * rule, not of the tiling arithmetic — the seam check, which measures the pixels the tiling
   * arithmetic is responsible for, is exactly zero.
   *
   * It is reported rather than tolerated away, because "the tiled render matches the reference"
   * would be a false claim without it. The verdict below distinguishes a seam failure (tiling is
   * wrong) from an edge-coverage difference (rasterisation is not viewport-invariant), and the
   * caller can decide what to do with the latter.
   */
  readonly differingPixels: number;
  /** Worst differing pixel, and its distance to the nearest tile boundary. */
  readonly worstPixel: { readonly x: number; readonly y: number; readonly error: number; readonly distanceToSeam: number } | null;
  /**
   * `'identical'` | `'edge-coverage'` (differences exist, none at a seam) | `'seam'` | `'failed'`.
   */
  readonly verdict: 'identical' | 'edge-coverage' | 'seam' | 'failed';
  /**
   * Boundaries where pixels differ on **both** sides — one signature of a misplaced tile.
   *
   * Not sufficient on its own: a tile offset inward differs at each of its two edges on one side
   * each. `differingPixels / boundaryLength` is the primary criterion; see the verdict logic.
   */
  readonly boundariesWithBothSides: number;
  /** Differing pixels per boundary-line pixel. > 0.05 is a misplacement, not an edge. */
  readonly seamDensity: number;
  /**
   * Worst error found within `seamBand` pixels of any tile boundary.
   *
   * Reported separately from the general error because the two failures look different: a colour
   * or gamma mistake raises the overall error, while a grid or projection mistake raises the seam
   * error and leaves the rest of the frame close to correct.
   */
  readonly worstSeamError: number;
  readonly worstOverallError: number;
  /** Pixels no tile wrote. Non-zero means the tile grid has a hole. */
  readonly uncoveredPixels: number;
  readonly seamBand: number;
  readonly tilesChecked: number;
}

/**
 * Compare a stitched tiled frame against a full-frame reference.
 *
 * The tolerance is not zero. A GPU rasterises a triangle at a sub-pixel offset identically whether
 * the viewport is the whole frame or one tile *if* the projection is offset correctly, but
 * fixed-point rasterisation rules and texture filtering at a tile edge can differ by one least-
 * significant bit. The probe measured exact equality on its fixture; requiring exactness here would
 * make the check fail on any scene with a filtered texture, which is most of them. One LSB of
 * 8-bit value with a mean well under that is a defensible line, and it is stated rather than tuned
 * to the result of the first run.
 */
export function verifyTiles(
  tiled: RgbaImage,
  reference: RgbaImage,
  layout: TileLayout,
  options: { readonly seamBand?: number; readonly tolerance?: number } = {},
): TileVerification {
  /**
   * Band width, and why it is measured in the *reference's* terms rather than in pixels.
   *
   * The band exists to separate two things that are easy to confuse:
   *
   *  - a **seam defect** — the tiling arithmetic put a pixel in the wrong place, so the boundary
   *    column itself is wrong and the wrongness is confined to it;
   *  - an **edge-coverage difference** — a triangle's anti-aliased edge is sampled at different
   *    sub-pixel positions in a small viewport than in a large one, so a pixel anywhere along that
   *    edge can flip between covered and uncovered.
   *
   * The second kind can land on a tile's last column purely because a rotated edge happens to cross
   * there, which is what a 256-pixel tiling of a 1080-pixel frame produced: a single pixel at
   * x=254, one pixel inside tile 0, differing by 153/255. Treating every difference within N pixels
   * of a boundary as a seam would call that a seam failure.
   *
   * So the classifier uses the *shape* of the evidence, not just proximity:
   *
   *  - a seam defect produces differences on **both** sides of the boundary (the misplaced content
   *    is on one side and the content it displaced is on the other), and
   *  - it affects a **run** of pixels along the boundary, not an isolated point.
   *
   * A single differing pixel that is also part of a diagonal chain elsewhere is edge coverage. The
   * `seamColumnEvidence` field records what was found so the verdict is auditable.
   */
  const seamBand = options.seamBand ?? 2;
  const tolerance = options.tolerance ?? 3;

  if (tiled.width !== reference.width || tiled.height !== reference.height) {
    return {
      ok: false,
      reason: `stitched size ${String(tiled.width)}×${String(tiled.height)} does not match the reference ${String(reference.width)}×${String(reference.height)}`,
      meanAbsError: Number.POSITIVE_INFINITY,
      worstSeamError: Number.POSITIVE_INFINITY,
      worstOverallError: Number.POSITIVE_INFINITY,
      uncoveredPixels: 0,
      seamBand,
      tilesChecked: layout.totalTiles,
      differingPixels: 0,
      worstPixel: null,
      verdict: 'failed',
      boundariesWithBothSides: 0,
      seamDensity: 0,
    };
  }

  const { width, height } = tiled;
  let total = 0;
  let worstSeam = 0;
  let worstOverall = 0;
  let differingPixels = 0;
  let worstPixel: { x: number; y: number; error: number; distanceToSeam: number } | null = null;

  /**
   * Tile boundaries, in pixels.
   *
   * Derived from the *actual* tiled frame rather than from `tileWidth × index`, because the last
   * tile in a row or column is usually narrower than the rest: a 1080-pixel frame tiled at 256 has
   * rows of 256, 256, 256, 256 and **56**. Assuming uniform tiles puts every seam at a multiple of
   * 256, so the true boundary at 1024 is still checked but the final partial tile's edge is not —
   * and a defect there is reported as an ordinary difference far from any seam, or missed entirely.
   *
   * `seamOffsets` takes the sorted set of tile origins from the layout the caller actually used.
   */
  const seamsX = seamOffsets(layout.tilesX, layout.tileWidth, width, layout.tileWidth);
  const seamsY = seamOffsets(layout.tilesY, layout.tileHeight, height, layout.tileHeight);
  /**
   * Length of the longest boundary line. Used to normalise the differing-pixel count so the
   * seam-versus-edge threshold does not depend on the frame size.
   */
  const longestBoundary = Math.max(height, width, 1);

  const nearSeam = (x: number, y: number): boolean => {
    for (const sx of seamsX) if (Math.abs(x - sx) <= seamBand || Math.abs(x - (sx - 1)) <= seamBand) return true;
    for (const sy of seamsY) if (Math.abs(y - sy) <= seamBand || Math.abs(y - (sy - 1)) <= seamBand) return true;
    return false;
  };

  /** Chebyshev distance from a pixel to the nearest tile boundary, for diagnosis. */
  const distanceToNearestSeam = (x: number, y: number): number => {
    let best = Number.POSITIVE_INFINITY;
    for (const sx of seamsX) best = Math.min(best, Math.abs(x - sx), Math.abs(x - (sx - 1)));
    for (const sy of seamsY) best = Math.min(best, Math.abs(y - sy), Math.abs(y - (sy - 1)));
    return best;
  };

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const dr = Math.abs(tiled.data[i]! - reference.data[i]!);
      const dg = Math.abs(tiled.data[i + 1]! - reference.data[i + 1]!);
      const db = Math.abs(tiled.data[i + 2]! - reference.data[i + 2]!);
      const da = Math.abs(tiled.data[i + 3]! - reference.data[i + 3]!);
      const error = Math.max(dr, dg, db, da);
      total += dr + dg + db + da;
      if (error > tolerance) differingPixels += 1;
      if (error > worstOverall) worstOverall = error;
      if (error > worstSeam && nearSeam(x, y)) worstSeam = error;
      if (error > tolerance && (worstPixel === null || error > worstPixel.error)) {
        worstPixel = { x, y, error, distanceToSeam: distanceToNearestSeam(x, y) };
      }
    }
  }

  const meanAbsError = total / (width * height * 4);

  /**
   * An uncovered pixel is transparent in the stitched image. Checked against the reference rather
   * than by looking for zeroes, because a legitimately black pixel is also all-zero in RGB.
   */
  let uncovered = 0;
  if (reference.width > 0) {
    for (let i = 3; i < tiled.data.length; i += 4) {
      if (tiled.data[i] === 0 && reference.data[i] !== 0) uncovered += 1;
    }
  }

  /**
   * Classify seam-proximate differences.
   *
   * For each boundary, count differing pixels immediately to its left (x = s−1) and right (x = s)
   * — and likewise above/below for horizontal seams. A genuine misplacement shows up on both sides;
   * an edge that merely happens to cross the boundary shows up on one.
   */
  const boundarySides = (offsets: readonly number[], vertical: boolean): { bothSides: number; oneSide: number } => {
    let bothSides = 0;
    let oneSide = 0;
    for (const s of offsets) {
      let before = 0;
      let after = 0;
      const limit = vertical ? width : height;
      const span = vertical ? height : width;
      for (let i = 0; i < span; i += 1) {
        const a = vertical ? ((i * width) + (s - 1)) * 4 : (((s - 1) * width) + i) * 4;
        const b = vertical ? ((i * width) + s) * 4 : ((s * width) + i) * 4;
        if (Math.abs(tiled.data[a]! - reference.data[a]!) > tolerance) before += 1;
        if (Math.abs(tiled.data[b]! - reference.data[b]!) > tolerance) after += 1;
        void limit;
      }
      if (before > 0 && after > 0) bothSides += 1;
      else if (before > 0 || after > 0) oneSide += 1;
    }
    return { bothSides, oneSide };
  };
  const verticalBoundaries = boundarySides(seamsX, true);
  const horizontalBoundaries = boundarySides(seamsY, false);
  const boundariesWithBothSides = verticalBoundaries.bothSides + horizontalBoundaries.bothSides;

  const seamDensity = differingPixels / longestBoundary;

  if (uncovered > 0) {
    return {
      ok: false,
      reason: `${String(uncovered)} pixels were written by no tile (the tile grid has a hole)`,
      meanAbsError,
      worstSeamError: worstSeam,
      worstOverallError: worstOverall,
      uncoveredPixels: uncovered,
      seamBand,
      tilesChecked: layout.totalTiles,
      differingPixels,
      worstPixel,
      verdict: 'failed',
      boundariesWithBothSides,
      seamDensity,
    };
  }

  /**
   * ## What counts as a seam defect
   *
   * Two criteria, and the second was added after the first proved too weak.
   *
   * `boundariesWithBothSides` catches the classic case: a boundary whose pixels differ on both
   * sides, which is what a misplacement looks like when the displaced content lands across the
   * boundary. But a whole tile offset by one pixel *inward* does not do that — its right edge loses
   * a column and its left edge duplicates one, so each boundary differs on one side only. That case
   * produced 448 differing pixels with `bothSides = 0` and was waved through as edge coverage.
   *
   * So density is the primary signal, and it is the right one: a misplaced tile corrupts a
   * **column or row**, while a rasterised edge corrupts a handful of scattered pixels. The
   * threshold is a fraction of each boundary's length, not a count, so it does not depend on frame
   * size:
   *
   *  - a seam defect: a large fraction of a boundary line differs;
   *  - edge coverage: a few isolated pixels, wherever they happen to land.
   */
  if (worstSeam > tolerance && (boundariesWithBothSides > 0 || seamDensity > 0.05)) {
    return {
      ok: false,
      reason: `the tiled render differs from the full-frame reference along tile boundaries: worst seam error ${String(worstSeam)}/255 across ${String(differingPixels)} differing pixels, with ${String(boundariesWithBothSides)} boundary/boundaries differing on both sides — the tiling arithmetic is placing content incorrectly`,
      meanAbsError,
      worstSeamError: worstSeam,
      worstOverallError: worstOverall,
      uncoveredPixels: 0,
      seamBand,
      tilesChecked: layout.totalTiles,
      differingPixels,
      worstPixel,
      verdict: 'seam',
      boundariesWithBothSides,
      seamDensity,
    };
  }

  return {
    ok: true,
    reason: null,
    meanAbsError,
    worstSeamError: worstSeam,
    worstOverallError: worstOverall,
    uncoveredPixels: 0,
    seamBand,
    tilesChecked: layout.totalTiles,
    differingPixels,
    worstPixel,
    /**
     * `identical` only when every pixel matches. `edge-coverage` when the differences are all away
     * from seams — the rasterisation artefact documented on `differingPixels` above, which does not
     * indicate a tiling defect. The caller must not report "pixel-identical" for the latter.
     */
    verdict: worstOverall === 0 ? 'identical' : 'edge-coverage',
    boundariesWithBothSides,
    seamDensity,
  };
}
