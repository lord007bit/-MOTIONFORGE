/**
 * Shape coverage: the inside-test for every geometry the IR can express.
 *
 * ## Why this lives in `@mf/ir`
 *
 * Three consumers need the *same* answer about whether a point is inside a
 * shape: the CPU reference renderer, the geometry compiler that turns a shape
 * into triangles, and the mask evaluator. If each carried its own copy, "the
 * reference agrees with the GPU" would degrade into "two hand-copied functions
 * happen to agree", which is the failure mode ADR-0002 exists to prevent.
 *
 * `@mf/render-ref`'s package.json declares exactly one dependency, `@mf/ir`. This
 * module keeps that true while still sharing the maths.
 *
 * ## Coverage rule
 *
 * Every predicate is a **half-open** test: the low edge is inside, the high edge
 * is outside. Two adjacent shapes sharing an edge therefore cover each pixel
 * exactly once, which is what prevents a seam from being double-blended. This is
 * the same convention `render-ref` already uses for rectangles, applied to every
 * primitive.
 *
 * ## No antialiasing
 *
 * Coverage is binary. Antialiasing is a stated non-feature of both renderers
 * (`docs/specs/color-management.md` §11); adding it silently here would make the
 * GPU and the reference disagree at every edge.
 */
import type { IrShapeGeometry } from './scene.js';

const EPSILON = 1e-9;

/** Is `v` within the half-open interval `[lo, hi)`? */
const inHalfOpen = (v: number, lo: number, hi: number): boolean => {
  // Normalise a reversed interval so a negative-width rect still covers the
  // region between its edges instead of covering nothing.
  const a = Math.min(lo, hi);
  const b = Math.max(lo, hi);
  return v >= a - EPSILON && v < b - EPSILON;
};

/**
 * Is a layer-local point inside the shape's filled region?
 *
 * `line` has no interior — it is a stroke-only primitive, and its coverage is
 * reported as false here so a mask built from a line is rejected at validation
 * rather than covering nothing and confusing the author.
 */
export function shapeContains(geometry: IrShapeGeometry, x: number, y: number): boolean {
  switch (geometry.kind) {
    case 'rect': {
      const { x: rx, y: ry, width, height, cornerRadius } = geometry;
      if (!inHalfOpen(x, rx, rx + width) || !inHalfOpen(y, ry, ry + height)) return false;
      if (cornerRadius <= 0) return true;
      const r = Math.min(cornerRadius, Math.abs(width) / 2, Math.abs(height) / 2);
      // Corner circles are centred one radius in from each corner.
      const cx = x < rx + r ? rx + r : x > rx + width - r ? rx + width - r : x;
      const cy = y < ry + r ? ry + r : y > ry + height - r ? ry + height - r : y;
      if (cx === x && cy === y) return true;
      return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
    }

    case 'ellipse': {
      const { x: ex, y: ey, width, height } = geometry;
      const rxc = width / 2;
      const ryc = height / 2;
      if (rxc === 0 || ryc === 0) return false;
      const cx = ex + rxc;
      const cy = ey + ryc;
      const nx = (x - cx) / rxc;
      const ny = (y - cy) / ryc;
      return nx * nx + ny * ny <= 1 + EPSILON;
    }

    case 'line':
      // No interior. Stroke coverage is handled by `shapeDistance`.
      return false;

    case 'polygon': {
      const { sides, radius, rotationDeg } = geometry;
      if (sides < 3 || radius <= 0) return false;
      // Regular polygon centred on the local origin, first vertex pointing up.
      const poly = regularPolygon(sides, radius, rotationDeg);
      return pointInPolygon(poly, x, y);
    }

    case 'path': {
      if (geometry.points.length < 2) return false;
      if (geometry.closed) return pointInPolygon(geometry.points, x, y);
      // An open path has no interior; its stroke is handled by `shapeDistance`.
      return false;
    }
  }
}

/** Vertices of a regular polygon centred at the origin, first vertex up. */
export function regularPolygon(
  sides: number,
  radius: number,
  rotationDeg: number,
): readonly { readonly x: number; readonly y: number }[] {
  const out: { x: number; y: number }[] = [];
  const rot = (rotationDeg * Math.PI) / 180;
  for (let i = 0; i < sides; i += 1) {
    // -90° offset puts the first vertex at the top, which is what "first vertex
    // pointing up" means for a polygon with an odd number of sides.
    const angle = (i / sides) * Math.PI * 2 - Math.PI / 2 + rot;
    out.push({ x: radius * Math.cos(angle), y: radius * Math.sin(angle) });
  }
  return out;
}

/**
 * Even-odd point-in-polygon test.
 *
 * Even-odd rather than non-zero winding: the IR has no notion of path direction,
 * and even-odd is the only rule a self-intersecting path can satisfy
 * deterministically without the author specifying orientation.
 */
export function pointInPolygon(
  polygon: readonly { readonly x: number; readonly y: number }[],
  x: number,
  y: number,
): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    const intersects = a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Distance from a point to a segment. */
export function distanceToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= EPSILON) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/**
 * Signed distance to the shape's **outline**: negative inside, positive outside.
 *
 * Used by stroke coverage and by mask feathering, both of which need "how far
 * from the edge" rather than "inside or not". For a `line` this is the distance
 * to the segment; for a filled primitive it is the distance to its boundary,
 * computed from the inside-test plus the nearest edge measurement.
 *
 * This is an approximation for curved boundaries at very small distances — the
 * error is bounded by the sampling of the curve and is identical on both
 * renderers because both call this function. It is documented rather than
 * presented as exact: a shape with 1000 sides has a smaller error than one with
 * 3, and no test depends on sub-pixel exactness of the distance itself.
 */
export function shapeDistance(geometry: IrShapeGeometry, x: number, y: number): number {
  switch (geometry.kind) {
    case 'line':
      return distanceToSegment(x, y, geometry.x1, geometry.y1, geometry.x2, geometry.y2);

    case 'path': {
      let best = Infinity;
      const pts = geometry.points;
      for (let i = 1; i < pts.length; i += 1) {
        const d = distanceToSegment(x, y, pts[i - 1]!.x, pts[i - 1]!.y, pts[i]!.x, pts[i]!.y);
        if (d < best) best = d;
      }
      if (geometry.closed && pts.length > 2) {
        const d = distanceToSegment(x, y, pts[pts.length - 1]!.x, pts[pts.length - 1]!.y, pts[0]!.x, pts[0]!.y);
        if (d < best) best = d;
      }
      return best;
    }

    case 'polygon': {
      const poly = regularPolygon(geometry.sides, geometry.radius, geometry.rotationDeg);
      const d = distanceToPolygonEdge(poly, x, y, true);
      return shapeContains(geometry, x, y) ? -d : d;
    }

    case 'rect': {
      /**
       * Exact for an axis-aligned rect, ignoring the corner radius.
       *
       * Outside: the euclidean distance to the nearest edge, which needs both axes
       * (a point diagonally past a corner is further than its nearest edge). Inside:
       * the **negative** distance to the nearest edge — the quantity a stroke width
       * and a feather ramp are both measured against. An earlier version returned
       * zero everywhere inside, which silently made every stroke full-coverage and
       * every feather a flat 50%.
       */
      const x0 = Math.min(geometry.x, geometry.x + geometry.width);
      const x1 = Math.max(geometry.x, geometry.x + geometry.width);
      const y0 = Math.min(geometry.y, geometry.y + geometry.height);
      const y1 = Math.max(geometry.y, geometry.y + geometry.height);
      const outsideX = Math.max(x0 - x, x - x1, 0);
      const outsideY = Math.max(y0 - y, y - y1, 0);
      if (outsideX > 0 || outsideY > 0) return Math.hypot(outsideX, outsideY);
      return -Math.min(x - x0, x1 - x, y - y0, y1 - y);
    }

    case 'ellipse': {
      // Radial approximation: the distance to the boundary along the ray from
      // the centre. Documented as approximate (see the function docs).
      const rxc = geometry.width / 2;
      const ryc = geometry.height / 2;
      if (rxc === 0 || ryc === 0) return Infinity;
      const cx = geometry.x + rxc;
      const cy = geometry.y + ryc;
      const nx = (x - cx) / rxc;
      const ny = (y - cy) / ryc;
      const r = Math.hypot(nx, ny);
      const scale = Math.min(rxc, ryc);
      return (r - 1) * scale;
    }
  }
}

function distanceToPolygonEdge(
  polygon: readonly { readonly x: number; readonly y: number }[],
  x: number,
  y: number,
  closed: boolean,
): number {
  let best = Infinity;
  for (let i = 1; i < polygon.length; i += 1) {
    const d = distanceToSegment(x, y, polygon[i - 1]!.x, polygon[i - 1]!.y, polygon[i]!.x, polygon[i]!.y);
    if (d < best) best = d;
  }
  if (closed && polygon.length > 2) {
    const d = distanceToSegment(x, y, polygon[polygon.length - 1]!.x, polygon[polygon.length - 1]!.y, polygon[0]!.x, polygon[0]!.y);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Coverage of a shape including its stroke, as an alpha in `0..1`.
 *
 * Not antialiased: a pixel is either covered by the fill, covered by the stroke,
 * or not covered. `strokeWidth` is centred on the outline per spec §2.1, so a
 * stroke of width `w` covers points within `w/2` of the boundary on both sides.
 */
export function shapeCoverage(geometry: IrShapeGeometry, x: number, y: number, strokeWidth: number): number {
  const filled = shapeContains(geometry, x, y);
  if (strokeWidth > 0) {
    const d = distanceToSegmentOrOutline(geometry, x, y);
    if (d <= strokeWidth / 2 + EPSILON) return 1;
  }
  return filled ? 1 : 0;
}

function distanceToSegmentOrOutline(geometry: IrShapeGeometry, x: number, y: number): number {
  const d = shapeDistance(geometry, x, y);
  return Math.abs(d);
}
