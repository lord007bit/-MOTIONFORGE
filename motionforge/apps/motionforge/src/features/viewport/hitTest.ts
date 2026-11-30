/**
 * Viewport hit-testing.
 *
 * Selection must agree with what the user can see, so this module hit-tests the
 * **evaluated IR** — the exact structure the renderer rasterises — rather than
 * re-deriving geometry from the document. A second geometry path in the UI would
 * eventually disagree with the viewport, and the disagreement would be invisible
 * until someone clicked the wrong layer.
 *
 * ## Every layer kind (R2.3, BUG-02)
 *
 * Until R2 only `solid-rect` nodes could be hit, outlined or dragged; a shape, text,
 * image, particle, graph or 3D layer was invisible to the pointer. Each kind now has a
 * **local footprint** — the region it draws in its own coordinate space, before
 * `node.transform` — and one rule turns it into hit-testing and bounds:
 *
 * | Node | Local footprint |
 * |---|---|
 * | `solid-rect`, `image` (incl. graph output) | `rect` |
 * | `shape` | its geometry; containment is the *exact* fill, plus the stroke band |
 * | `text` | `bounds` (union of glyph contours) |
 * | `particle` | `bounds` of the live particles (the emitter's current extent) |
 * | `scene3d` | the flat composited frame, `0,0,width,height` |
 * | `composition-ref` | the nested frame, `0,0,width,height` |
 * | `group` | none of its own — its children are hit individually |
 *
 * Ownership: pure geometry over immutable `@mf/ir` data. It mutates nothing, holds no
 * state, and knows nothing about React.
 */
import {
  applyMat3,
  shapeContains,
  shapeDistance,
  type EvaluatedFrame,
  type IrShapeGeometry,
  type Rect,
  type RenderNode,
  type SolidNode,
} from '@mf/ir';

export interface ViewportTransform {
  /** Composition pixels → device pixels. `zoom` already includes DPR. */
  readonly zoom: number;
  /** Composition-pixel offset of the canvas origin inside the viewport. */
  readonly panX: number;
  readonly panY: number;
  readonly compWidth: number;
  readonly compHeight: number;
}

export interface HitResult {
  /** Document layer id of the topmost hit node, or null for empty space. */
  readonly layerId: string | null;
  /** Composition-space point that was tested, for diagnostics and tests. */
  readonly point: { readonly x: number; readonly y: number };
}

/** Corner order: TL, TR, BR, BL — clockwise, matching painter orientation. */
export interface NodeBounds {
  readonly corners: readonly { readonly x: number; readonly y: number }[];
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

type Point = { readonly x: number; readonly y: number };

/** Axis-aligned local bounds of a shape geometry, including half the stroke. */
function geometryRect(g: IrShapeGeometry, strokeWidth: number): Rect | null {
  const pad = strokeWidth / 2;
  switch (g.kind) {
    case 'rect':
    case 'ellipse':
      return { x: g.x - pad, y: g.y - pad, width: g.width + 2 * pad, height: g.height + 2 * pad };
    case 'line': {
      const half = Math.max(g.width, strokeWidth) / 2;
      const x = Math.min(g.x1, g.x2) - half;
      const y = Math.min(g.y1, g.y2) - half;
      return { x, y, width: Math.abs(g.x2 - g.x1) + 2 * half, height: Math.abs(g.y2 - g.y1) + 2 * half };
    }
    case 'polygon': {
      const r = g.radius + pad;
      return { x: -r, y: -r, width: 2 * r, height: 2 * r };
    }
    case 'path': {
      if (g.points.length === 0) return null;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of g.points) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      return { x: minX - pad, y: minY - pad, width: maxX - minX + 2 * pad, height: maxY - minY + 2 * pad };
    }
    default:
      return null;
  }
}

/**
 * The region a node draws in its own space, or null when it has none (a group, an
 * emitter with no live particles, an unknown kind).
 */
export function localFootprint(node: RenderNode): Rect | null {
  switch (node.kind) {
    case 'solid-rect':
    case 'image':
      return node.rect;
    case 'shape':
      return geometryRect(node.geometry, node.stroke?.width ?? 0);
    case 'text':
      return node.bounds.width > 0 || node.bounds.height > 0 ? node.bounds : null;
    case 'particle':
      return node.count > 0 ? node.bounds : null;
    case 'scene3d':
      // The compiler draws the readback at (0,0)–(rendered.width, rendered.height). A layer whose
      // render has not arrived is still selectable at its target size, so it can be fixed.
      return node.rendered
        ? { x: 0, y: 0, width: node.rendered.width, height: node.rendered.height }
        : { x: 0, y: 0, width: node.width, height: node.height };
    case 'composition-ref':
      return { x: 0, y: 0, width: node.width, height: node.height };
    default:
      return null;
  }
}

/** The local→composition matrix of a node, when it has one. */
function transformOf(node: RenderNode): { readonly m: readonly number[] } | null {
  return 'transform' in node && node.transform ? node.transform : null;
}

function boundsOfRect(rect: Rect, transform: { readonly m: readonly number[] }): NodeBounds {
  const { x, y, width, height } = rect;
  const local = [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ] as const;
  const corners = local.map((p) => applyMat3(transform as never, p));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x > maxX) maxX = c.x;
    if (c.y > maxY) maxY = c.y;
  }
  return { corners, minX, minY, maxX, maxY };
}

/**
 * The four transformed corners of a node's footprint, in composition pixels.
 *
 * Rotation is honoured: a rotated rectangle has an axis-aligned bounding box
 * that is larger than the shape itself, so returning corners and letting the
 * caller draw a quad is the only way to outline it truthfully.
 */
export function nodeBounds(node: SolidNode): NodeBounds;
export function nodeBounds(node: RenderNode): NodeBounds | null;
export function nodeBounds(node: RenderNode): NodeBounds | null {
  const rect = localFootprint(node);
  const transform = transformOf(node);
  if (!rect || !transform) return null;
  return boundsOfRect(rect, transform);
}

/** Inverse of a 2D affine `@mf/ir` matrix, or null when it is degenerate. */
function invert(transform: { readonly m: readonly number[] }): { readonly m: readonly number[] } | null {
  // `@mf/ir` matrices are column-major 2D affine laid out as [a,b,_,c,d,_,e,f,1],
  // i.e. the standard matrix
  //     | a c e |
  //     | b d f |
  //     | 0 0 1 |
  // Reading m[2] as a row entry here inverts the wrong matrix and every
  // containment test silently flips.
  const m = transform.m;
  const a = m[0]!;
  const b = m[1]!;
  const c = m[3]!;
  const d = m[4]!;
  const e = m[6]!;
  const f = m[7]!;
  const det = a * d - b * c;
  // A degenerate transform (zero scale) paints nothing, so it cannot be hit.
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return {
    m: [
      d / det, -b / det, 0,
      -c / det, a / det, 0,
      (c * f - d * e) / det, (b * e - a * f) / det, 1,
    ],
  };
}

/**
 * Is `p` (composition pixels) inside the node?
 *
 * The point is transformed into the node's local space instead of transforming the
 * footprint into world space: inverse-transform + local test handles rotation and
 * scale exactly, with no polygon edge cases. `tolerance` (composition pixels,
 * measured locally) widens thin targets such as a 1 px line.
 */
export function nodeContainsPoint(node: RenderNode, p: Point, tolerance = 0): boolean {
  const transform = transformOf(node);
  if (!transform) return false;
  const inv = invert(transform);
  if (!inv) return false;
  const local = applyMat3(inv as never, p);

  /**
   * Slack is for targets that are hard to hit: lines, stroke-only outlines, and anything that is
   * small on screen. A large filled area has an edge the user can see, and slack around it would
   * let a click on empty canvas (or on the layer underneath) select it.
   */
  if (tolerance > 0 && !needsSlack(node, tolerance)) tolerance = 0;

  if (node.kind === 'shape') {
    if (node.fill && shapeContains(node.geometry, local.x, local.y)) return true;
    const band = (node.stroke?.width ?? 0) / 2 + tolerance;
    // Open lines and paths have no interior; their stroke *is* the shape.
    const lineLike = node.geometry.kind === 'line' || (node.geometry.kind === 'path' && !node.geometry.closed);
    const reach = lineLike ? Math.max(band, (node.geometry.kind === 'line' ? node.geometry.width / 2 : 0) + tolerance) : band;
    return reach > 0 && Math.abs(shapeDistance(node.geometry, local.x, local.y)) <= reach;
  }

  const rect = localFootprint(node);
  if (!rect) return false;
  return (
    local.x >= rect.x - tolerance &&
    local.x <= rect.x + rect.width + tolerance &&
    local.y >= rect.y - tolerance &&
    local.y <= rect.y + rect.height + tolerance
  );
}

/** True when `node` is thin or small enough, relative to `tolerance`, to deserve pointer slack. */
function needsSlack(node: RenderNode, tolerance: number): boolean {
  if (node.kind === 'shape') {
    const g = node.geometry;
    if (!node.fill || g.kind === 'line' || (g.kind === 'path' && !g.closed)) return true;
  }
  const b = nodeBounds(node);
  if (!b) return false;
  // Under two slack widths across (8 CSS px with the viewport's 4 px slack) a target is genuinely
  // hard to hit; a 13 px solid at 13 % zoom is not, and must keep exact edges.
  return Math.min(b.maxX - b.minX, b.maxY - b.minY) < tolerance * 2;
}

/**
 * Convert a pointer position (CSS pixels relative to the canvas element) into
 * composition pixels.
 *
 * `zoom` is the composition→CSS scale, so division maps back. Pan is subtracted
 * before scaling because pan is expressed in CSS pixels.
 */
export function pointerToComposition(
  cssX: number,
  cssY: number,
  view: ViewportTransform,
): { x: number; y: number } {
  const zoom = view.zoom > 0 ? view.zoom : 1;
  return { x: (cssX - view.panX) / zoom, y: (cssY - view.panY) / zoom };
}

/** Topmost hit in `nodes`, in reverse painter order, descending into groups. */
function hitNodes(nodes: readonly RenderNode[], point: Point, tolerance: number): string | null {
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const node = nodes[i]!;
    if (node.kind === 'group') {
      // A group has no footprint of its own; its children are the document layers
      // the user can see and pick. (Composition references are *not* descended: their
      // children belong to another composition and are not layers of this one.)
      const child = hitNodes(node.children, point, tolerance);
      if (child) return child;
      continue;
    }
    if (nodeContainsPoint(node, point, tolerance)) return node.id;
  }
  return null;
}

/**
 * Hit-test the frame at a composition-space point.
 *
 * Searches in **reverse painter order** so the topmost visible node wins, which
 * is the same rule the renderer uses to decide what the user is looking at.
 * Hidden layers are absent from the IR by construction, so they cannot be hit —
 * that falls out of using the IR rather than being a separate rule.
 */
export function hitTestFrame(frame: EvaluatedFrame, point: Point, tolerance = 0): HitResult {
  /**
   * Exact first, slack second. Slack exists so a 1 px line or a small glyph can be picked; it must
   * never let a near miss on the topmost layer beat a direct hit on the layer under the pointer,
   * which is what a single pass with tolerance did when two layers nearly touch.
   */
  const exact = hitNodes(frame.nodes, point, 0);
  if (exact !== null || tolerance <= 0) return { layerId: exact, point };
  return { layerId: hitNodes(frame.nodes, point, tolerance), point };
}

/**
 * Convenience: CSS pointer position straight to a hit. Thin targets get a few CSS
 * pixels of slack, converted to composition pixels so it feels the same at any zoom.
 */
export function hitTestAtPointer(
  frame: EvaluatedFrame,
  cssX: number,
  cssY: number,
  view: ViewportTransform,
  slackCssPx = 0,
): HitResult {
  const zoom = view.zoom > 0 ? view.zoom : 1;
  return hitTestFrame(frame, pointerToComposition(cssX, cssY, view), slackCssPx / zoom);
}

/** The node for a layer id, if it is present (and selectable) in this frame. */
export function nodeForLayer(frame: EvaluatedFrame, layerId: string | null): RenderNode | null {
  if (!layerId) return null;
  const find = (nodes: readonly RenderNode[]): RenderNode | null => {
    for (const n of nodes) {
      if (n.id === layerId) return n;
      if (n.kind === 'group') {
        const inner = find(n.children);
        if (inner) return inner;
      }
    }
    return null;
  };
  return find(frame.nodes);
}

/** Human label for the kind of a selected node, for the hover/selection caption. */
export function nodeKindLabel(node: RenderNode): string {
  switch (node.kind) {
    case 'solid-rect': return 'Solid';
    case 'shape': return 'Shape';
    case 'image': return node.assetId.startsWith('graph:') ? 'Graph' : 'Image';
    case 'text': return 'Text';
    case 'particle': return 'Particles';
    case 'scene3d': return '3D scene';
    case 'composition-ref': return 'Composition';
    case 'group': return 'Group';
    default: return 'Layer';
  }
}
