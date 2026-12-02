/**
 * Viewport geometry for direct manipulation (R6.1 picking, R6.2 gizmo): cameras, projection, rays,
 * object bounds and the gizmo's screen-space maths. Pure functions over the evaluated scene
 * (`Scene3DNode`), so they are unit-tested without a GPU and agree with what is drawn.
 *
 * ## Conventions (the renderer's, `@mf/scene3d/graph.ts`)
 *
 * - Y up, right-handed; a camera looks down its −Z.
 * - An object's matrix is `T · R · S`, with `R` from Euler angles in **XYZ** order (three's
 *   default), and a child's world matrix is its parent's times its own.
 * - Primitive sizes follow three's geometries: a box is `width × height × depth`; a plane lies in
 *   XY; a cylinder, cone and capsule stand on Y with `length` their height (a capsule adds its
 *   caps); a torus lies in XY.
 * - Matrices are column-major `number[16]`, as three's `Matrix4.elements`.
 *
 * ## Picking
 *
 * A ray from the camera through the pixel is intersected with each visible object in its own
 * space: spheres exactly, every other primitive by its local bounding box. A cylinder is picked
 * slightly beyond its round silhouette, and a torus through its hole; for selection that is the
 * usual trade (it is what most editors do before mesh-level picking), and it keeps picking
 * independent of the GPU. Lights and cameras have no geometry, so they are drawn as screen-space
 * glyphs and picked within `GLYPH_PICK_RADIUS` pixels of where the glyph is drawn; glyphs are on
 * top, so they win over meshes.
 */
import type { Scene3DCameraIr, Scene3DNode, Scene3DObjectIr } from '@mf/ir';

export type V3 = readonly [number, number, number];
export type M4 = readonly number[];
export type Vec2 = readonly [number, number];

const DEG = Math.PI / 180;

/* ---------------------------------------------------------------------------------------------- */
/* Vectors and matrices                                                                            */
/* ---------------------------------------------------------------------------------------------- */

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale3 = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length3 = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a: V3): V3 => {
  const l = length3(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};

export const IDENTITY: M4 = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** Rotation from Euler degrees in XYZ order, as three's `makeRotationFromEuler`. */
export function rotationXYZ(deg: V3): number[] {
  const a = Math.cos(deg[0] * DEG), b = Math.sin(deg[0] * DEG);
  const c = Math.cos(deg[1] * DEG), d = Math.sin(deg[1] * DEG);
  const e = Math.cos(deg[2] * DEG), f = Math.sin(deg[2] * DEG);
  const ae = a * e, af = a * f, be = b * e, bf = b * f;
  return [
    c * e, af + be * d, bf - ae * d, 0,
    -c * f, ae - bf * d, be + af * d, 0,
    d, -b * c, a * c, 0,
    0, 0, 0, 1,
  ];
}

/** `T · R · S`, as three's `Matrix4.compose`. */
export function compose(position: V3, rotationDeg: V3, scaleV: V3): number[] {
  const m = rotationXYZ(rotationDeg);
  for (let i = 0; i < 3; i += 1) { m[i] = m[i]! * scaleV[0]; m[4 + i] = m[4 + i]! * scaleV[1]; m[8 + i] = m[8 + i]! * scaleV[2]; }
  m[12] = position[0]; m[13] = position[1]; m[14] = position[2];
  return m;
}

export function multiply(a: M4, b: M4): number[] {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      let s = 0;
      for (let k = 0; k < 4; k += 1) s += a[k * 4 + row]! * b[col * 4 + k]!;
      out[col * 4 + row] = s;
    }
  }
  return out;
}

/** General 4×4 inverse; `null` when singular (a zero scale). */
export function invert(m: M4): number[] | null {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m as unknown as number[] as [
    number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number,
  ];
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-14) return null;
  const inv = 1 / det;
  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * inv, (a02 * b10 - a01 * b11 - a03 * b09) * inv, (a31 * b05 - a32 * b04 + a33 * b03) * inv, (a22 * b04 - a21 * b05 - a23 * b03) * inv,
    (a12 * b08 - a10 * b11 - a13 * b07) * inv, (a00 * b11 - a02 * b08 + a03 * b07) * inv, (a32 * b02 - a30 * b05 - a33 * b01) * inv, (a20 * b05 - a22 * b02 + a23 * b01) * inv,
    (a10 * b10 - a11 * b08 + a13 * b06) * inv, (a01 * b08 - a00 * b10 - a03 * b06) * inv, (a30 * b04 - a31 * b02 + a33 * b00) * inv, (a21 * b02 - a20 * b04 - a23 * b00) * inv,
    (a11 * b07 - a10 * b09 - a12 * b06) * inv, (a00 * b09 - a01 * b07 + a02 * b06) * inv, (a31 * b01 - a30 * b03 - a32 * b00) * inv, (a20 * b03 - a21 * b01 + a22 * b00) * inv,
  ];
}

export const transformPoint = (m: M4, p: V3): V3 => [
  m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!,
  m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!,
  m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!,
];
export const transformDir = (m: M4, d: V3): V3 => [
  m[0]! * d[0] + m[4]! * d[1] + m[8]! * d[2],
  m[1]! * d[0] + m[5]! * d[1] + m[9]! * d[2],
  m[2]! * d[0] + m[6]! * d[1] + m[10]! * d[2],
];
export const translationOf = (m: M4): V3 => [m[12]!, m[13]!, m[14]!];
/** The matrix's three axes with scale removed. */
export const axesOf = (m: M4): [V3, V3, V3] => [normalize([m[0]!, m[1]!, m[2]!]), normalize([m[4]!, m[5]!, m[6]!]), normalize([m[8]!, m[9]!, m[10]!])];

/** A camera matrix at `eye` looking at `target`, as three's `Object3D.lookAt` for a camera. */
export function lookAt(eye: V3, target: V3, up: V3 = [0, 1, 0]): number[] {
  let z = normalize(sub(eye, target));
  if (length3(z) === 0) z = [0, 0, 1];
  let x = normalize(cross(up, z));
  if (length3(x) === 0) x = normalize(cross([0, 0, 1], z)); // looking straight along `up`
  const y = cross(z, x);
  return [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, eye[0], eye[1], eye[2], 1];
}

/* ---------------------------------------------------------------------------------------------- */
/* Cameras                                                                                         */
/* ---------------------------------------------------------------------------------------------- */

export interface ViewCamera {
  readonly kind: 'perspective' | 'orthographic';
  /** Camera-to-world. */
  readonly world: M4;
  readonly fovDeg: number;
  readonly orthoHeight: number;
  readonly near: number;
  readonly far: number;
}

/** The id the viewport gives its editor camera when it injects it into the rendered node. */
export const EDITOR_CAMERA_ID = '__mf-editor-view';

/** The editor's orbit camera as a scene camera, for rendering the viewport through it (R6.1). */
export function editorCameraIr(position: V3, target: V3): Scene3DCameraIr {
  return {
    id: EDITOR_CAMERA_ID,
    kind: 'perspective',
    fovDeg: 45,
    orthoHeight: 5,
    near: 0.05,
    far: 2000,
    position: [position[0], position[1], position[2]],
    rotationDeg: [0, 0, 0],
    target: [target[0], target[1], target[2]],
  } as Scene3DCameraIr;
}

/** The camera the renderer uses for `node` (`resolveCamera` in `@mf/scene3d`). */
export function viewOf(node: Scene3DNode): ViewCamera {
  const active = node.cameras.find((c) => c.id === node.activeCameraId) ?? node.cameras[0] ?? null;
  if (!active) return { kind: 'perspective', world: lookAt([0, 0, 5], [0, 0, 0]), fovDeg: 45, orthoHeight: 5, near: 0.1, far: 1000 };
  const p = active.position as unknown as V3;
  const r = active.rotationDeg as unknown as V3;
  const world = r.every((v) => v === 0) ? lookAt(p, active.target as unknown as V3) : compose(p, r, [1, 1, 1]);
  return { kind: active.kind, world, fovDeg: active.fovDeg, orthoHeight: active.orthoHeight, near: active.near, far: active.far };
}

export interface Projected {
  readonly x: number;
  readonly y: number;
  /** Distance in front of the camera (positive when visible). */
  readonly depth: number;
}

/** Project a world point to canvas pixels; `null` behind the camera. */
export function project(view: ViewCamera, width: number, height: number, p: V3): Projected | null {
  const inv = invert(view.world);
  if (!inv) return null;
  const c = transformPoint(inv, p);
  const aspect = height > 0 ? width / height : 1;
  let nx: number, ny: number;
  if (view.kind === 'orthographic') {
    nx = c[0] / ((view.orthoHeight * aspect) / 2);
    ny = c[1] / (view.orthoHeight / 2);
  } else {
    if (-c[2] <= 1e-6) return null;
    const f = 1 / Math.tan((view.fovDeg * DEG) / 2);
    nx = (f / aspect) * (c[0] / -c[2]);
    ny = f * (c[1] / -c[2]);
  }
  return { x: ((nx + 1) / 2) * width, y: ((1 - ny) / 2) * height, depth: -c[2] };
}

export interface Ray { readonly origin: V3; readonly dir: V3 }

/** The ray from the camera through canvas pixel `(sx, sy)`. */
export function rayThrough(view: ViewCamera, width: number, height: number, sx: number, sy: number): Ray {
  const aspect = height > 0 ? width / height : 1;
  const nx = (sx / width) * 2 - 1;
  const ny = 1 - (sy / height) * 2;
  if (view.kind === 'orthographic') {
    const local: V3 = [nx * (view.orthoHeight * aspect) / 2, ny * view.orthoHeight / 2, 0];
    return { origin: transformPoint(view.world, local), dir: normalize(transformDir(view.world, [0, 0, -1])) };
  }
  const t = Math.tan((view.fovDeg * DEG) / 2);
  const dirCam = normalize([nx * t * aspect, ny * t, -1]);
  return { origin: translationOf(view.world), dir: normalize(transformDir(view.world, dirCam)) };
}

/* ---------------------------------------------------------------------------------------------- */
/* Scene geometry                                                                                  */
/* ---------------------------------------------------------------------------------------------- */

/** Every object's world matrix, following `parentId` (cycles are broken by the document reader). */
export function worldMatrices(objects: readonly Scene3DObjectIr[]): Map<string, number[]> {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const out = new Map<string, number[]>();
  const resolve = (o: Scene3DObjectIr, depth: number): number[] => {
    const done = out.get(o.id);
    if (done) return done;
    const local = compose(o.position as unknown as V3, o.rotationDeg as unknown as V3, o.scale as unknown as V3);
    const parent = o.parentId !== null && depth < 64 ? byId.get(o.parentId) : undefined;
    const world = parent ? multiply(resolve(parent, depth + 1), local) : local;
    out.set(o.id, world);
    return world;
  };
  for (const o of objects) resolve(o, 0);
  return out;
}

/** The world matrix of an object's parent (identity for a root object, a light or a camera). */
export function parentWorld(objects: readonly Scene3DObjectIr[], id: string): number[] {
  const o = objects.find((x) => x.id === id);
  if (!o || o.parentId === null) return [...IDENTITY];
  return worldMatrices(objects).get(o.parentId) ?? [...IDENTITY];
}

/** Local-space half extents of a primitive, from its geometry parameters (three's conventions). */
export function halfExtents(o: Pick<Scene3DObjectIr, 'primitive' | 'geometry'>): V3 {
  // The renderer's clamp (`positive` in `@mf/scene3d/geometry.ts`): a missing or non-positive size is 0.001.
  const size = (key: string): number => {
    const v = o.geometry[key];
    return v !== undefined && Number.isFinite(v) && v > 0 ? v : 0.001;
  };
  const g = { width: size('width'), height: size('height'), depth: size('depth'), radius: size('radius'), length: size('length'), tube: size('tube') };
  switch (o.primitive) {
    case 'model': {
      // A model's geometry record is its bounds (R6.5); never thinner than the 0.001 clamp.
      const span = (a: string, b: string): number => {
        const lo = o.geometry[a], hi = o.geometry[b];
        return lo !== undefined && hi !== undefined && Number.isFinite(lo) && Number.isFinite(hi) ? Math.max(0.001, (hi - lo) / 2) : 0.5;
      };
      return [span('minX', 'maxX'), span('minY', 'maxY'), span('minZ', 'maxZ')];
    }
    case 'box': return [g.width / 2, g.height / 2, g.depth / 2];
    case 'sphere': return [g.radius, g.radius, g.radius];
    case 'plane': return [g.width / 2, g.height / 2, 0.001];
    case 'cylinder':
    case 'cone': return [g.radius, g.length / 2, g.radius];
    case 'torus': return [g.radius + g.tube, g.radius + g.tube, g.tube];
    case 'capsule': return [g.radius, g.length / 2 + g.radius, g.radius];
    default: return [0.5, 0.5, 0.5];
  }
}

/**
 * The local-space centre of an object's bounding box. The origin for every primitive (they are
 * built centred); the middle of the bounds for a model, whose pivot is wherever the file put it.
 */
export function boxCentre(o: Pick<Scene3DObjectIr, 'primitive' | 'geometry'>): V3 {
  if (o.primitive !== 'model') return [0, 0, 0];
  const mid = (a: string, b: string): number => {
    const lo = o.geometry[a], hi = o.geometry[b];
    return lo !== undefined && hi !== undefined && Number.isFinite(lo) && Number.isFinite(hi) ? (lo + hi) / 2 : 0;
  };
  return [mid('minX', 'maxX'), mid('minY', 'maxY'), mid('minZ', 'maxZ')];
}

/** The eight world-space corners of an object's local bounding box (for the selection outline). */
export function boxCorners(world: M4, half: V3, centre: V3 = [0, 0, 0]): V3[] {
  const out: V3[] = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) out.push(transformPoint(world, [centre[0] + sx * half[0], centre[1] + sy * half[1], centre[2] + sz * half[2]]));
  return out;
}
/** Index pairs of a box's twelve edges in `boxCorners` order. */
export const BOX_EDGES: readonly (readonly [number, number])[] = Object.freeze([
  [0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7],
]);

function hitBox(o: V3, d: V3, half: V3): number | null {
  let tMin = -Infinity, tMax = Infinity;
  for (let i = 0; i < 3; i += 1) {
    if (Math.abs(d[i]!) < 1e-12) {
      if (o[i]! < -half[i]! || o[i]! > half[i]!) return null;
      continue;
    }
    let t1 = (-half[i]! - o[i]!) / d[i]!, t2 = (half[i]! - o[i]!) / d[i]!;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }
  if (tMax < 0) return null;
  return tMin >= 0 ? tMin : tMax;
}

function hitSphere(o: V3, d: V3, r: number): number | null {
  const a = dot(d, d), b = 2 * dot(o, d), c = dot(o, o) - r * r;
  const disc = b * b - 4 * a * c;
  if (disc < 0 || a === 0) return null;
  const s = Math.sqrt(disc);
  const t1 = (-b - s) / (2 * a), t2 = (-b + s) / (2 * a);
  if (t2 < 0) return null;
  return t1 >= 0 ? t1 : t2;
}

/**
 * Distance along `ray` to object `o` with world matrix `world`, or `null` for a miss. The ray is
 * taken into the object's space without renormalising, so the parameter is the world one.
 */
export function hitObject(ray: Ray, o: Pick<Scene3DObjectIr, 'primitive' | 'geometry'>, world: M4): number | null {
  const inv = invert(world);
  if (!inv) return null;
  const c = boxCentre(o);
  const p = transformPoint(inv, ray.origin);
  const lo: V3 = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
  const ld = transformDir(inv, ray.dir);
  return o.primitive === 'sphere' ? hitSphere(lo, ld, halfExtents(o)[0]) : hitBox(lo, ld, halfExtents(o));
}

export interface PickTarget { readonly kind: 'object' | 'light' | 'camera'; readonly id: string }

/** Glyphs for lights and cameras are picked within this many CSS pixels of their centre. */
export const GLYPH_PICK_RADIUS = 14;

/**
 * What is under canvas pixel `(sx, sy)`: a light or camera glyph first, then the nearest visible
 * object along the ray. `width`/`height` are the canvas's CSS size, the space `sx`/`sy` are in.
 * The editor camera itself is not a target.
 */
export function pick(node: Scene3DNode, view: ViewCamera, width: number, height: number, sx: number, sy: number): PickTarget | null {
  let best: { target: PickTarget; d: number } | null = null;
  const glyphs: { kind: 'light' | 'camera'; id: string; position: V3 }[] = [
    ...node.lights.filter((l) => l.visible).map((l) => ({ kind: 'light' as const, id: l.id, position: l.position as unknown as V3 })),
    ...node.cameras.filter((c) => c.id !== EDITOR_CAMERA_ID).map((c) => ({ kind: 'camera' as const, id: c.id, position: c.position as unknown as V3 })),
  ];
  for (const g of glyphs) {
    const p = project(view, width, height, g.position);
    if (!p) continue;
    const d = Math.hypot(p.x - sx, p.y - sy);
    if (d <= GLYPH_PICK_RADIUS && (!best || d < best.d)) best = { target: { kind: g.kind, id: g.id }, d };
  }
  if (best) return best.target;
  const ray = rayThrough(view, width, height, sx, sy);
  const worlds = worldMatrices(node.objects);
  let nearest: { id: string; t: number } | null = null;
  for (const o of node.objects) {
    if (!o.visible) continue;
    const t = hitObject(ray, o, worlds.get(o.id)!);
    if (t !== null && (!nearest || t < nearest.t)) nearest = { id: o.id, t };
  }
  return nearest ? { kind: 'object', id: nearest.id } : null;
}

/* ---------------------------------------------------------------------------------------------- */
/* Gizmo                                                                                            */
/* ---------------------------------------------------------------------------------------------- */

/** Handle length in CSS pixels: the gizmo is sized in screen space, whatever the distance. */
export const GIZMO_PX = 80;

export interface ScreenAxis {
  /** Projected origin and the end of a `GIZMO_PX`-long handle. */
  readonly from: Vec2;
  readonly to: Vec2;
  /** Unit screen direction of the axis. */
  readonly unit: Vec2;
  /** Pixels per world unit along the axis at the origin; 0 when the axis points at the camera. */
  readonly pxPerUnit: number;
}

/** How a world axis through `origin` looks on screen. */
export function screenAxis(view: ViewCamera, width: number, height: number, origin: V3, axis: V3): ScreenAxis | null {
  const a = project(view, width, height, origin);
  if (!a) return null;
  // A short step keeps the projection linear enough near the origin.
  const step = 0.01 * Math.max(1e-3, a.depth);
  const b = project(view, width, height, add(origin, scale3(axis, step)));
  if (!b) return null;
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return { from: [a.x, a.y], to: [a.x, a.y], unit: [0, 0], pxPerUnit: 0 };
  const unit: Vec2 = [dx / len, dy / len];
  return { from: [a.x, a.y], to: [a.x + unit[0] * GIZMO_PX, a.y + unit[1] * GIZMO_PX], unit, pxPerUnit: len / step };
}

export type GizmoSpace = 'local' | 'world';

/** The gizmo's three axes for a target with world matrix `world`. */
export function gizmoAxes(world: M4, space: GizmoSpace): [V3, V3, V3] {
  return space === 'world' ? [[1, 0, 0], [0, 1, 0], [0, 0, 1]] : axesOf(world);
}

export const SNAP = Object.freeze({ translate: 0.25, rotateDeg: 15, scale: 0.1 });
const snapTo = (v: number, step: number) => Math.round(v / step) * step;

/**
 * A translate drag: the pointer moved `delta` CSS pixels while dragging the handle of world axis
 * `axis`. Returns the new local position. The movement is the drag projected on the handle,
 * converted to world units at the target, then into the parent's space.
 */
export function translateDrag(
  start: V3, axis: V3, screen: ScreenAxis, delta: Vec2, parent: M4, snap: boolean,
): [number, number, number] {
  if (screen.pxPerUnit === 0) return [start[0], start[1], start[2]];
  let amount = (delta[0] * screen.unit[0] + delta[1] * screen.unit[1]) / screen.pxPerUnit;
  if (snap) amount = snapTo(amount, SNAP.translate);
  const worldDelta = scale3(axis, amount);
  const inv = invert(parent) ?? [...IDENTITY];
  const local = transformDir(inv, worldDelta);
  return [start[0] + local[0], start[1] + local[1], start[2] + local[2]];
}

/**
 * A rotate drag on ring `index` (X, Y or Z): the Euler angle changes by the angle the pointer swept
 * around the gizmo's centre, clockwise or not depending on whether the axis faces the camera.
 * The rings edit the Euler angles directly, so a ring is exact for a single-axis rotation; it is
 * what the nudge buttons and the numeric fields edit too.
 */
export function rotateDrag(
  start: V3, index: 0 | 1 | 2, centre: Vec2, from: Vec2, to: Vec2, axisFacesCamera: boolean, snap: boolean,
): [number, number, number] {
  const a0 = Math.atan2(from[1] - centre[1], from[0] - centre[0]);
  const a1 = Math.atan2(to[1] - centre[1], to[0] - centre[0]);
  let swept = (a1 - a0) / DEG;
  while (swept > 180) swept -= 360;
  while (swept < -180) swept += 360;
  // Screen Y points down, so a counter-clockwise turn on screen is a negative atan2 change.
  let deltaDeg = axisFacesCamera ? -swept : swept;
  if (snap) deltaDeg = snapTo(deltaDeg, SNAP.rotateDeg);
  const out: [number, number, number] = [start[0], start[1], start[2]];
  out[index] = start[index] + deltaDeg;
  return out;
}

/**
 * A scale drag. On an axis handle the scale along it grows with the drag along the handle (one
 * handle length doubles it); on the centre handle every axis scales together with the drag to the
 * right or up. Scale never goes below 0.01, and snapping rounds the result to 0.1.
 */
export function scaleDrag(start: V3, index: 0 | 1 | 2 | 'uniform', screen: ScreenAxis | null, delta: Vec2, snap: boolean): [number, number, number] {
  const along = index === 'uniform' || !screen ? (delta[0] - delta[1]) / GIZMO_PX : (delta[0] * screen.unit[0] + delta[1] * screen.unit[1]) / GIZMO_PX;
  const factor = Math.max(0.01, 1 + along);
  const apply = (v: number) => {
    const s = Math.max(0.01, v * factor);
    return snap ? Math.max(0.1, snapTo(s, SNAP.scale)) : s;
  };
  if (index === 'uniform') return [apply(start[0]), apply(start[1]), apply(start[2])];
  const out: [number, number, number] = [start[0], start[1], start[2]];
  out[index] = apply(start[index]);
  return out;
}

/** Points of the ring for axis `index` around `origin` (in the frame `axes`), projected. */
export function ringPoints(view: ViewCamera, width: number, height: number, origin: V3, axes: readonly [V3, V3, V3], index: 0 | 1 | 2, radiusPx: number): Vec2[] {
  const screen = screenAxis(view, width, height, origin, axes[(index + 1) % 3]!);
  const ppu = screen && screen.pxPerUnit > 0 ? screen.pxPerUnit : 1;
  const r = radiusPx / ppu;
  const u = axes[(index + 1) % 3]!, v = axes[(index + 2) % 3]!;
  const out: Vec2[] = [];
  for (let i = 0; i <= 48; i += 1) {
    const t = (i / 48) * Math.PI * 2;
    const p = project(view, width, height, add(origin, add(scale3(u, Math.cos(t) * r), scale3(v, Math.sin(t) * r))));
    if (p) out.push([p.x, p.y]);
  }
  return out;
}

/** Euler degrees (XYZ order) of a matrix's rotation, as three's `Euler.setFromRotationMatrix`. */
export function eulerXYZFromMatrix(m: M4): [number, number, number] {
  const [x, y, z] = axesOf(m);
  const m11 = x[0], m12 = y[0], m13 = z[0], m22 = y[1], m23 = z[1], m32 = y[2], m33 = z[2];
  const ry = Math.asin(Math.min(1, Math.max(-1, m13)));
  const toDeg = (r: number) => r / DEG;
  if (Math.abs(m13) < 0.9999999) return [toDeg(Math.atan2(-m23, m33)), toDeg(ry), toDeg(Math.atan2(-m12, m11))];
  return [toDeg(Math.atan2(m32, m22)), toDeg(ry), 0];
}

/**
 * The rotation a target should start a rotate drag from. A camera that is aimed by its `target`
 * (all-zero rotation, see `cameraFromIr`) gets the Euler angles of that aim, so the first rotate
 * does not snap it to face down −Z.
 */
export function rotationForDrag(kind: PickTarget['kind'], cameraIr: Scene3DCameraIr | undefined, rotationDeg: V3): [number, number, number] {
  if (kind === 'camera' && cameraIr && rotationDeg.every((v) => v === 0)) {
    return eulerXYZFromMatrix(lookAt(cameraIr.position as unknown as V3, cameraIr.target as unknown as V3));
  }
  return [rotationDeg[0], rotationDeg[1], rotationDeg[2]];
}

/** Distance in pixels from point `p` to the segment `a`–`b`. */
export function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Distance in pixels from `p` to a polyline. */
export function distanceToPolyline(p: Vec2, points: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 1; i < points.length; i += 1) best = Math.min(best, distanceToSegment(p, points[i - 1]!, points[i]!));
  return best;
}
