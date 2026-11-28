/**
 * Viewport hit-testing.
 *
 * Selection must agree with what the user can see, so this module hit-tests the
 * **evaluated IR** — the exact structure the renderer rasterises — rather than
 * re-deriving geometry from the document. A second geometry path in the UI would
 * eventually disagree with the viewport, and the disagreement would be invisible
 * until someone clicked the wrong layer.
 *
 * Ownership: this is pure geometry over immutable `@mf/ir` data. It mutates
 * nothing, holds no state, and knows nothing about React.
 */
import { applyMat3, type EvaluatedFrame, type SolidNode } from '@mf/ir';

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

/**
 * The four transformed corners of a node, in composition pixels.
 *
 * Rotation is honoured: a rotated rectangle has an axis-aligned bounding box
 * that is larger than the shape itself, so returning corners and letting the
 * caller draw a quad is the only way to outline it truthfully.
 */
export function nodeBounds(node: SolidNode): NodeBounds {
  const { x, y, width, height } = node.rect;
  const local = [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ] as const;
  const corners = local.map((p) => applyMat3(node.transform, p));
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

/** Is `p` (composition pixels) inside the transformed quad? */
export function nodeContainsPoint(node: SolidNode, p: { readonly x: number; readonly y: number }): boolean {
  // Transform the point into the node's local space instead of transforming the
  // quad into world space: inverse-transform + axis-aligned test handles rotation
  // exactly, with no polygon edge cases.
  // `@mf/ir` matrices are column-major 2D affine laid out as [a,b,_,c,d,_,e,f,1],
  // i.e. the standard matrix
  //     | a c e |
  //     | b d f |
  //     | 0 0 1 |
  // Reading m[2] as a row entry here inverts the wrong matrix and every
  // containment test silently flips.
  const m = node.transform.m;
  const a = m[0]!;
  const b = m[1]!;
  const c = m[3]!;
  const d = m[4]!;
  const e = m[6]!;
  const f = m[7]!;
  const det = a * d - b * c;
  // A degenerate transform (zero scale) paints nothing, so it cannot be hit.
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return false;

  const inv = [
    d / det, -b / det, 0,
    -c / det, a / det, 0,
    (c * f - d * e) / det, (b * e - a * f) / det, 1,
  ] as const;
  const local = applyMat3({ m: inv }, p);
  const { x, y, width, height } = node.rect;
  return local.x >= x && local.x <= x + width && local.y >= y && local.y <= y + height;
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

/**
 * Hit-test the frame at a composition-space point.
 *
 * Searches in **reverse painter order** so the topmost visible node wins, which
 * is the same rule the renderer uses to decide what the user is looking at.
 * Hidden layers are absent from the IR by construction, so they cannot be hit —
 * that falls out of using the IR rather than being a separate rule.
 */
export function hitTestFrame(frame: EvaluatedFrame, point: { readonly x: number; readonly y: number }): HitResult {
  for (let i = frame.nodes.length - 1; i >= 0; i -= 1) {
    const node = frame.nodes[i]!;
    if (node.kind !== 'solid-rect') continue;
    if (nodeContainsPoint(node, point)) return { layerId: node.id, point };
  }
  return { layerId: null, point };
}

/** Convenience: CSS pointer position straight to a hit. */
export function hitTestAtPointer(
  frame: EvaluatedFrame,
  cssX: number,
  cssY: number,
  view: ViewportTransform,
): HitResult {
  return hitTestFrame(frame, pointerToComposition(cssX, cssY, view));
}

/** The node for a layer id, if it is present in this frame. */
export function nodeForLayer(frame: EvaluatedFrame, layerId: string | null): SolidNode | null {
  if (!layerId) return null;
  for (const n of frame.nodes) {
    if (n.kind === 'solid-rect' && n.id === layerId) return n;
  }
  return null;
}
