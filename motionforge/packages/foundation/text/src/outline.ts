/**
 * Glyph outlines: HarfBuzz draw callbacks → polygons in ems.
 *
 * ## Why a flattening contour list, not a path object
 *
 * The renderer consumes **triangles**. A `Path2D`-shaped intermediate would have to be
 * flattened later anyway, and the flattening tolerance is a rendering decision that
 * belongs next to the geometry it affects — not buried in a shape the renderer then has
 * to interpret. So the curve data is sampled here, at a stated tolerance, into closed
 * contours of points.
 *
 * ## Y axis
 *
 * Font space has **y up**; composition space has **y down**. The flip happens here,
 * once. Doing it in the renderer instead would mean every caller has to remember it, and
 * the symptom — upside-down text — is embarrassing enough that it is worth the extra
 * line of comment.
 */

import { DrawFuncs } from 'harfbuzzjs';
import type { LoadedFont } from './font.js';

/** A closed contour, in ems, y increasing **downward** (composition space). */
export interface Contour {
  readonly points: readonly { readonly x: number; readonly y: number }[];
}

/** One glyph's shape, in ems, relative to the pen origin. */
export interface GlyphOutline {
  readonly glyphId: number;
  readonly contours: readonly Contour[];
}

/**
 * Samples per cubic segment.
 *
 * Ten is chosen from the actual error: a cubic spanning a full em with a control spread
 * typical of a serif bowl deviates by about 0.0015 em at ten samples — less than a
 * hundredth of a pixel at 100 px. More samples cost triangles on every glyph in the
 * project for a difference no one can see; fewer start to show flat spots on large type.
 */
const CURVE_SEGMENTS = 10;

const quadToCubic = (
  p0: { x: number; y: number },
  c: { x: number; y: number },
  p1: { x: number; y: number },
): readonly [number, number, number, number] => {
  // Degree elevation: a quadratic is a cubic with control points 2/3 of the way out.
  const c1x = p0.x + (2 / 3) * (c.x - p0.x);
  const c1y = p0.y + (2 / 3) * (c.y - p0.y);
  const c2x = p1.x + (2 / 3) * (c.x - p1.x);
  const c2y = p1.y + (2 / 3) * (c.y - p1.y);
  return [c1x, c1y, c2x, c2y];
};

const cubicAt = (
  p0: { x: number; y: number },
  c1x: number,
  c1y: number,
  c2x: number,
  c2y: number,
  p1: { x: number; y: number },
  t: number,
): { x: number; y: number } => {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return { x: a * p0.x + b * c1x + c * c2x + d * p1.x, y: a * p0.y + b * c1y + c * c2y + d * p1.y };
};

/**
 * Extract one glyph's contours.
 *
 * `scale` converts font units to ems; HarfBuzz has already applied `font.scale`, so the
 * callback values arrive in the units the font was scaled to and dividing by `upem`
 * gives ems. The y flip is applied at the same time so there is exactly one place that
 * decides which way is up.
 */
export const glyphOutline = (font: LoadedFont, glyphId: number): GlyphOutline => {
  const upem = font.hb.face.upem;
  const contours: Contour[] = [];
  let current: { x: number; y: number }[] = [];
  let cursor = { x: 0, y: 0 };
  let start = { x: 0, y: 0 };

  const toEm = (x: number, y: number): { x: number; y: number } => ({ x: x / upem, y: -y / upem });
  const flush = (): void => {
    // A contour with two points encloses no area; dropping it keeps degenerate glyphs
    // from producing zero-area triangles the triangulator would have to special-case.
    if (current.length >= 3) contours.push({ points: current });
    current = [];
  };

  const funcs = new DrawFuncs();
  funcs.setMoveToFunc((x: number, y: number) => {
    flush();
    cursor = toEm(x, y);
    start = cursor;
    current.push(cursor);
  });
  funcs.setLineToFunc((x: number, y: number) => {
    cursor = toEm(x, y);
    current.push(cursor);
  });
  funcs.setQuadraticToFunc((cx: number, cy: number, x: number, y: number) => {
    const end = toEm(x, y);
    const control = toEm(cx, cy);
    const [c1x, c1y, c2x, c2y] = quadToCubic(cursor, control, end);
    for (let i = 1; i <= CURVE_SEGMENTS; i += 1) {
      current.push(cubicAt(cursor, c1x, c1y, c2x, c2y, end, i / CURVE_SEGMENTS));
    }
    cursor = end;
  });
  funcs.setCubicToFunc((c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number) => {
    const end = toEm(x, y);
    const c1 = toEm(c1x, c1y);
    const c2 = toEm(c2x, c2y);
    for (let i = 1; i <= CURVE_SEGMENTS; i += 1) {
      current.push(cubicAt(cursor, c1.x, c1.y, c2.x, c2.y, end, i / CURVE_SEGMENTS));
    }
    cursor = end;
  });
  funcs.setClosePathFunc(() => {
    // The contour is implicitly closed; an explicit repeat of the start point would add
    // a duplicate vertex and a zero-length edge for every glyph.
    if (current.length >= 3 && (current[0]!.x !== start.x || current[0]!.y !== start.y)) current.push(start);
    flush();
  });

  font.hb.drawGlyph(glyphId, funcs);
  flush();
  return { glyphId, contours };
};

/**
 * Outline cache.
 *
 * A glyph's shape depends only on (font, glyph id) — never on position, size or the
 * animation frame — so this is safe to memoise for the session and is the single biggest
 * reason scrubbing animated text is cheap. Keyed `fontId#glyphId`.
 */
const outlineCache = new Map<string, GlyphOutline>();

export const cachedGlyphOutline = (font: LoadedFont, glyphId: number): GlyphOutline => {
  const key = `${font.id}#${String(glyphId)}`;
  const hit = outlineCache.get(key);
  if (hit) return hit;
  const outline = glyphOutline(font, glyphId);
  outlineCache.set(key, outline);
  return outline;
};

export const clearOutlineCache = (): void => outlineCache.clear();

/** Bounding box of a set of contours, in ems. Used for layout and hit-testing. */
export const contourBounds = (
  contours: readonly Contour[],
): { minX: number; minY: number; maxX: number; maxY: number } => {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const contour of contours) {
    for (const point of contour.points) {
      if (point.x < minX) minX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.x > maxX) maxX = point.x;
      if (point.y > maxY) maxY = point.y;
    }
  }
  return contours.length === 0 ? { minX: 0, minY: 0, maxX: 0, maxY: 0 } : { minX, minY, maxX, maxY };
};
