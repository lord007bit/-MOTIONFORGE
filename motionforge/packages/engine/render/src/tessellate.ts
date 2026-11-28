/**
 * Tessellating glyph outlines into triangles that obey the non-zero winding rule.
 *
 * ## Why this module exists
 *
 * A glyph is not a simple polygon. `"e"` is one contour wrapped around a counter, `"B"` is
 * three nested contours whose orientations alternate, `"é"` adds a mark, and `"o"` is a
 * ring. The straightforward thing — fan each contour and emit its triangles — turns every
 * one of those letters into a blob: the fan's spokes cut straight across the counter and
 * fill it in. That is not a subtle artefact; it is what "HarfBuzz shapes this" looked like
 * on screen the first time this path ran, and it is why this file exists.
 *
 * ## The approach, and why this one
 *
 * The reference compositor decides coverage with a **non-zero winding** test over the
 * contour edges, so the GPU path must decide coverage the same way or the two disagree
 * about what a letter is. There are two ways to get there on a plain triangle rasteriser:
 *
 *  1. **Stencil two-pass**: draw front and back faces into a stencil buffer with INCR/DECR,
 *     then draw a covering quad where the stencil is non-zero. Exact, and it is what most
 *     GPU font renderers do — but it needs a stencil attachment, and `DrawCommand` is a
 *     triangle list with one colour. Adding stencil state would mean a new pass kind and a
 *     second renderer, which Stage 6's rule forbids.
 *  2. **Span extraction on the CPU**: walk horizontal scanlines, accumulate winding across
 *     the contour edges, and emit one quad per filled run. Exact under the same rule the
 *     reference uses, no stencil, no extra pass, and the output is ordinary triangles.
 *
 * This module is (2). The cost is CPU work proportional to `rows × edges`; the benefit is
 * that glyph rendering needs no new render concept at all — the same `RasterPass` that
 * draws a rectangle draws a letter.
 *
 * ## Accuracy
 *
 * Vertical edges are exact: spans keep fractional x. Horizontal detail is quantised to one
 * row, so a horizontal stroke edge is accurate to half a composition pixel — the same
 * order as the MSAA the backend already runs. `MAX_ROWS` bounds the work for very large
 * type; beyond it the row step grows and the quantisation coarsens, which is visible only
 * on text taller than the frame.
 */

/** A horizontal run of filled pixels, in composition pixels. */
export interface CoverageSpan {
  /** Top edge of the row, in composition pixels. */
  readonly y0: number;
  /** Bottom edge of the row. */
  readonly y1: number;
  readonly x0: number;
  readonly x1: number;
}

export interface ContourPoint {
  readonly x: number;
  readonly y: number;
}

/**
 * Most rows a glyph run may be sliced into.
 *
 * A 4096-pixel-tall letter would otherwise ask for 4096 scanlines across every edge in the
 * cluster. The cap keeps the worst case bounded; the frame of a 4K render only has 2160
 * rows, so in practice text never reaches it and the quality ceiling is never hit.
 */
const MAX_ROWS = 2048;

interface Edge {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  /** Rows this edge can cross. */
  readonly yMin: number;
  readonly yMax: number;
}

/**
 * Fill runs for a set of closed contours, under the non-zero winding rule.
 *
 * `contours` must already be in the space the spans are wanted in — for the compiler that
 * is composition pixels after the layer transform, so a rotated or scaled layer tessellates
 * correctly without this function knowing anything about transforms.
 *
 * Degenerate contours (fewer than three points, zero height) contribute nothing, which is
 * what makes this safe to hand every contour a font produced.
 */
export function coverageSpans(
  contours: readonly (readonly ContourPoint[])[],
  rowStep = 1,
): readonly CoverageSpan[] {
  const edges: Edge[] = [];
  let yMin = Number.POSITIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;
  let xMin = Number.POSITIVE_INFINITY;
  let xMax = Number.NEGATIVE_INFINITY;

  for (const contour of contours) {
    if (contour.length < 3) continue;
    for (let i = 0; i < contour.length; i += 1) {
      const a = contour[i]!;
      const b = contour[(i + 1) % contour.length]!;
      if (a.y < yMin) yMin = a.y;
      if (a.y > yMax) yMax = a.y;
      if (a.x < xMin) xMin = a.x;
      if (a.x > xMax) xMax = a.x;
      /**
       * Horizontal edges are dropped.
       *
       * A scanline that grazes a horizontal edge crosses it at no isolated point, so it
       * either misses or duplicates the crossing its neighbours already provide. Dropping
       * them is the standard convention and is what keeps the winding count consistent
       * between rows.
       */
      if (a.y === b.y) continue;
      edges.push({
        ax: a.x,
        ay: a.y,
        bx: b.x,
        by: b.y,
        yMin: Math.min(a.y, b.y),
        yMax: Math.max(a.y, b.y),
      });
    }
  }

  if (edges.length === 0 || !Number.isFinite(yMin) || yMax <= yMin) return [];

  const height = yMax - yMin;
  const step = Math.max(rowStep, height / MAX_ROWS);
  const rows = Math.max(1, Math.ceil(height / step));
  const spans: CoverageSpan[] = [];

  /**
   * Crossings are collected per row into a reusable buffer.
   *
   * A page of text is thousands of rows and tens of thousands of edges; allocating a fresh
   * array per row would make the garbage collector the dominant cost of rendering a
   * paragraph. The buffer is truncated rather than reallocated.
   */
  const crossings: { x: number; dir: number }[] = [];

  for (let row = 0; row < rows; row += 1) {
    const y0 = yMin + row * step;
    const y1 = y0 + step;
    // Sample the row's centre line. Sampling at the top edge instead would double-count
    // any vertex that lands exactly on a row boundary.
    const yc = y0 + step / 2;
    crossings.length = 0;

    for (const edge of edges) {
      // Half-open interval on y: a vertex shared by two edges is counted exactly once.
      if (yc < edge.yMin || yc >= edge.yMax) continue;
      const t = (yc - edge.ay) / (edge.by - edge.ay);
      crossings.push({ x: edge.ax + t * (edge.bx - edge.ax), dir: edge.by > edge.ay ? 1 : -1 });
    }
    if (crossings.length < 2) continue;
    crossings.sort((p, q) => p.x - q.x);

    let winding = 0;
    let startX = 0;
    for (const crossing of crossings) {
      const before = winding;
      winding += crossing.dir;
      if (before === 0 && winding !== 0) {
        // Entering ink. Snap the run to the bbox so sub-pixel noise cannot produce a
        // backwards quad.
        startX = Math.max(crossing.x, xMin);
      } else if (before !== 0 && winding === 0) {
        const endX = Math.min(crossing.x, xMax);
        if (endX > startX) spans.push({ y0, y1, x0: startX, x1: endX });
      }
    }
  }

  return spans;
}

/**
 * Emit a span as the six `[x, y]` pairs of two triangles.
 *
 * `project` converts a composition-pixel point to the space the caller wants (the compiler
 * passes a normalised-device-coordinate projector), so this stays independent of the
 * render target's size.
 */
export function spanTriangles(
  span: CoverageSpan,
  project: (x: number, y: number) => readonly [number, number],
  out: number[],
): void {
  const tl = project(span.x0, span.y0);
  const tr = project(span.x1, span.y0);
  const br = project(span.x1, span.y1);
  const bl = project(span.x0, span.y1);
  for (const point of [tl, tr, br, tl, br, bl]) out.push(point[0], point[1]);
}
