/**
 * Transform gizmo geometry.
 *
 * Pure functions: given a selection's bounds and the active tool, produce the
 * handles to draw and the transform delta a drag implies. Keeping the maths out
 * of the component makes pointer mapping through zoom, pan and DPR testable
 * without a browser — which matters because that mapping is where gizmos
 * usually go wrong.
 *
 * These are **not** a second transform system. They produce deltas; the deltas
 * are applied to the canonical document through a command, using the same
 * `Transform2D` the inspector edits.
 */
import type { NodeBounds } from './hitTest.js';

export type GizmoHandleId =
  | 'move' | 'x' | 'y'
  | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
  | 'rotate';

export interface GizmoHandle {
  readonly id: GizmoHandleId;
  /** Position in composition space. */
  readonly x: number;
  readonly y: number;
  readonly kind: 'move' | 'scale' | 'rotate';
}

/** Handle hit radius in **screen** pixels; converted to composition units by the caller. */
export const HANDLE_HIT_PX = 7;

/**
 * Handles for a selection.
 *
 * `zoom` converts screen pixels to composition units so handles stay the same
 * physical size at any zoom — the same rule the selection outline chrome
 * follows.
 */
export function gizmoHandles(
  bounds: NodeBounds,
  tool: 'select' | 'move' | 'scale' | 'rotate',
  zoom: number,
  /** Height of the composition, so handles can be kept inside the artboard. */
  compositionHeight?: number,
): readonly GizmoHandle[] {
  const z = zoom > 0 ? zoom : 1;
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const handles: GizmoHandle[] = [];

  if (tool === 'move' || tool === 'select') {
    handles.push({ id: 'move', x: cx, y: cy, kind: 'move' });
    // Axis constraints: the standard affordance for single-axis dragging.
    // The arm is a *screen* distance, so it is divided by zoom to stay 26px on
    // screen at every zoom level.
    const arm = 26 / z;
    handles.push({ id: 'x', x: bounds.maxX + arm, y: cy, kind: 'move' });
    handles.push({ id: 'y', x: cx, y: bounds.minY - arm, kind: 'move' });
  }

  if (tool === 'scale') {
    handles.push(
      { id: 'nw', x: bounds.minX, y: bounds.minY, kind: 'scale' },
      { id: 'n', x: cx, y: bounds.minY, kind: 'scale' },
      { id: 'ne', x: bounds.maxX, y: bounds.minY, kind: 'scale' },
      { id: 'e', x: bounds.maxX, y: cy, kind: 'scale' },
      { id: 'se', x: bounds.maxX, y: bounds.maxY, kind: 'scale' },
      { id: 's', x: cx, y: bounds.maxY, kind: 'scale' },
      { id: 'sw', x: bounds.minX, y: bounds.maxY, kind: 'scale' },
      { id: 'w', x: bounds.minX, y: cy, kind: 'scale' },
    );
  }

  if (tool === 'rotate') {
    // Rotate handle sits on a tether 28 screen pixels above the bounds.
    //
    // `compositionHeight` is supplied so the handle can be **clamped inside the
    // artboard**. A layer near the top edge would otherwise put its handle
    // outside the composition, where the overlay is clipped and the artboard's
    // pointer handlers never receive the drag. Callers that do not care about
    // clamping (unit tests of the geometry alone) may omit it.
    const tether = 28 / z;
    const raw = bounds.minY - tether;
    const minY = 6 / z;
    const y = compositionHeight !== undefined
      ? Math.min(Math.max(raw, minY), compositionHeight - minY)
      : raw;
    handles.push({ id: 'rotate', x: cx, y, kind: 'rotate' });
  }

  return handles;
}

/** Which handle, if any, is within the hit radius of a composition-space point. */
export function hitGizmo(
  handles: readonly GizmoHandle[],
  point: { x: number; y: number },
  zoom: number,
): GizmoHandle | null {
  const radius = HANDLE_HIT_PX / (zoom > 0 ? zoom : 1);
  let best: GizmoHandle | null = null;
  let bestDist = radius;
  for (const h of handles) {
    const d = Math.hypot(h.x - point.x, h.y - point.y);
    if (d <= bestDist) {
      bestDist = d;
      best = h;
    }
  }
  return best;
}

export interface TransformDelta {
  readonly x: number;
  readonly y: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly rotationDeg: number;
}

export const IDENTITY_DELTA: TransformDelta = Object.freeze({ x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0 });

/** Grid snapping, in composition units. A proposal, configurable. */
export const DEFAULT_SNAP_STEP = 10;

export interface SnapConfig {
  readonly enabled: boolean;
  readonly step: number;
}

export const snapValue = (v: number, cfg: SnapConfig): number =>
  cfg.enabled ? Math.round(v / cfg.step) * cfg.step : v;

/**
 * Translate delta from a pointer move, in composition units.
 *
 * Axis handles constrain motion to one axis; the free handle applies both. Snap
 * is applied to the *total* offset from the drag origin, not accumulated
 * incrementally, so the value cannot drift into a non-grid position after many
 * small moves.
 */
export function translateDelta(
  handle: GizmoHandleId,
  from: { x: number; y: number },
  to: { x: number; y: number },
  snap: SnapConfig,
): TransformDelta {
  let dx = to.x - from.x;
  let dy = to.y - from.y;
  if (handle === 'x') dy = 0;
  if (handle === 'y') dx = 0;
  return {
    ...IDENTITY_DELTA,
    x: snapValue(dx, snap),
    y: snapValue(dy, snap),
  };
}

/**
 * Scale delta for a corner or edge handle.
 *
 * Scaling is computed as the ratio of the pointer's distance from the anchor to
 * its original distance, so the opposite edge stays put — the behaviour every
 * editor has and the one users expect. A uniform modifier locks the aspect.
 */
export function scaleDelta(
  handle: GizmoHandleId,
  bounds: NodeBounds,
  from: { x: number; y: number },
  to: { x: number; y: number },
  uniform: boolean,
): TransformDelta {
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;

  // Edge handles (n/s) scale one axis; corner handles scale both.
  const affectsX = handle.includes('e') || handle.includes('w');
  const affectsY = handle.includes('n') || handle.includes('s');

  // Distance from centre measured along the axis being dragged. Using distance
  // rather than absolute position keeps the anchor (centre) fixed.
  const fromDistX = Math.abs(from.x - cx);
  const fromDistY = Math.abs(from.y - cy);
  const toDistX = Math.abs(to.x - cx);
  const toDistY = Math.abs(to.y - cy);

  let sx = affectsX && fromDistX > 1e-6 ? toDistX / fromDistX : 1;
  let sy = affectsY && fromDistY > 1e-6 ? toDistY / fromDistY : 1;

  if (uniform && affectsX && affectsY) {
    const s = Math.max(sx, sy);
    sx = s;
    sy = s;
  }

  // Guard against collapsing to zero or flipping through it: a scale of exactly
  // 0 is unrecoverable by dragging back.
  const clampScale = (s: number): number => (s < 0.01 ? 0.01 : s > 100 ? 100 : s);
  return { ...IDENTITY_DELTA, scaleX: clampScale(sx), scaleY: clampScale(sy) };
}

/**
 * Rotation delta in degrees.
 *
 * Measured as the change in angle from the bounds centre to the pointer. The
 * result is normalised so a full revolution reports 0 rather than 360, which
 * keeps the committed value independent of how far the pointer was swung.
 */
export function rotateDelta(
  bounds: NodeBounds,
  from: { x: number; y: number },
  to: { x: number; y: number },
  snapDegrees: number | null,
): TransformDelta {
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const a0 = Math.atan2(from.y - cy, from.x - cx);
  const a1 = Math.atan2(to.y - cy, to.x - cx);
  let deg = ((a1 - a0) * 180) / Math.PI;
  if (snapDegrees && snapDegrees > 0) deg = Math.round(deg / snapDegrees) * snapDegrees;
  return { ...IDENTITY_DELTA, rotationDeg: deg };
}

export interface PlainTransform {
  readonly x: number;
  readonly y: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly rotationDeg: number;
}

/**
 * Apply a gizmo delta so scale and rotation pivot about `pivot` (composition pixels).
 *
 * `scaleDelta` and `rotateDelta` measure about the selection's centre, and the ghost
 * preview shows the result about the centre — but a layer's own scale and rotation
 * pivot about its origin (top-left for a solid or image). Committing the raw factors
 * therefore moved the layer away from where the preview put it. This solves for the
 * position that keeps the pivot where the user saw it:
 *
 *     M  = T(x, y) · R(θ) · S(sx, sy)          (current)
 *     pₗ = M⁻¹ · pivot                         (pivot in layer space)
 *     M' = T(x', y') · R(θ + dθ) · S(sx·fx, sy·fy)
 *     M' · pₗ = pivot + (dx, dy)  ⇒  (x', y') = pivot + d − R'S' · pₗ
 *
 * Valid for a layer without a parent (whose transform is in composition space). A
 * degenerate current transform falls back to applying the factors directly.
 */
export function applyDeltaAboutPivot(current: PlainTransform, delta: TransformDelta, pivot: { x: number; y: number }): PlainTransform {
  const rad = (d: number): number => (d * Math.PI) / 180;
  const next = {
    scaleX: current.scaleX * delta.scaleX,
    scaleY: current.scaleY * delta.scaleY,
    rotationDeg: current.rotationDeg + delta.rotationDeg,
  };
  const cos = Math.cos(rad(current.rotationDeg));
  const sin = Math.sin(rad(current.rotationDeg));
  if (Math.abs(current.scaleX) < 1e-9 || Math.abs(current.scaleY) < 1e-9) {
    return { x: current.x + delta.x, y: current.y + delta.y, ...next };
  }
  // pₗ = S⁻¹ · R⁻¹ · (pivot − t). Same rotation convention as `mat3FromTRS`
  // (x' = cos·x − sin·y, y' = sin·x + cos·y), checked against it in the tests.
  const px = pivot.x - current.x;
  const py = pivot.y - current.y;
  const lx = (cos * px + sin * py) / current.scaleX;
  const ly = (-sin * px + cos * py) / current.scaleY;
  const c2 = Math.cos(rad(next.rotationDeg));
  const s2 = Math.sin(rad(next.rotationDeg));
  const wx = c2 * lx * next.scaleX - s2 * ly * next.scaleY;
  const wy = s2 * lx * next.scaleX + c2 * ly * next.scaleY;
  return { x: pivot.x + delta.x - wx, y: pivot.y + delta.y - wy, ...next };
}

/**
 * The ghost outline for a pending delta: the selection's corners scaled and rotated
 * about its centre, then translated — the same result `applyDeltaAboutPivot` commits.
 */
export function ghostCorners(bounds: NodeBounds, delta: TransformDelta): { x: number; y: number }[] {
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const r = (delta.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  return bounds.corners.map((c) => {
    const x = (c.x - cx) * delta.scaleX;
    const y = (c.y - cy) * delta.scaleY;
    return { x: cx + cos * x - sin * y + delta.x, y: cy + sin * x + cos * y + delta.y };
  });
}
