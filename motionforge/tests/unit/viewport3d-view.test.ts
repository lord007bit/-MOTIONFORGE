/**
 * R6.1 / R6.2: the viewport's geometry agrees with three, which renders the scene.
 *
 * Every function in `view.ts` is checked against the three.js class that does the same job for the
 * renderer — `Matrix4.compose` with an XYZ `Euler`, `PerspectiveCamera`/`OrthographicCamera`
 * projection, `Object3D.lookAt`, and a `Raycaster` against real geometry — so picking selects what
 * is drawn under the pointer, and the gizmo moves what it is drawn on.
 */
import { describe, expect, it } from 'vitest';
import {
  BoxGeometry, Euler, Matrix4, Mesh, MeshBasicMaterial, Object3D, OrthographicCamera, PerspectiveCamera, Quaternion, Raycaster, SphereGeometry, Vector2, Vector3,
} from 'three';
import type { Scene3DNode } from '@mf/ir';
import {
  compose, editorCameraIr, eulerXYZFromMatrix, lookAt, rotationForDrag, distanceToSegment, gizmoAxes, invert, multiply, pick, project, rayThrough, rotateDrag, scaleDrag, screenAxis, translateDrag, viewOf,
  worldMatrices, EDITOR_CAMERA_ID, type V3,
} from '../../apps/motionforge/src/features/viewport3d/view.js';
import { sceneNodeWithX } from '../support/scene3d-node.js';

const W = 640, H = 360;
const close = (a: readonly number[], b: readonly number[], eps = 1e-6) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, -Math.log10(eps)));

function threeCompose(p: V3, r: V3, s: V3): number[] {
  const q = new Quaternion().setFromEuler(new Euler(r[0] * Math.PI / 180, r[1] * Math.PI / 180, r[2] * Math.PI / 180, 'XYZ'));
  return new Matrix4().compose(new Vector3(...p), q, new Vector3(...s)).elements;
}

/** A node with the given objects and cameras; the rest from the shared fixture. */
function nodeWith(patch: Partial<Scene3DNode>): Scene3DNode {
  return { ...sceneNodeWithX(0), ...patch } as Scene3DNode;
}
const object = (id: string, patch: Record<string, unknown>) => ({ ...sceneNodeWithX(0).objects[0]!, id, ...patch });

describe('matrices match three', () => {
  it('compose is T·R·S with XYZ Euler angles, and invert inverts', () => {
    const cases: [V3, V3, V3][] = [[[1, 2, 3], [10, 20, 30], [1, 2, 0.5]], [[-4, 0, 7], [-90, 45, 180], [3, 3, 3]], [[0, 0, 0], [0, 0, 0], [1, 1, 1]]];
    for (const [p, r, s] of cases) {
      const m = compose(p, r, s);
      close(m, threeCompose(p, r, s));
      close(multiply(m, invert(m)!), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    }
  });

  it('a child’s world matrix is its parent’s times its own', () => {
    const objects = [object('a', { position: [1, 0, 0], rotationDeg: [0, 90, 0], scale: [2, 2, 2] }), object('b', { parentId: 'a', position: [0, 0, 1] })];
    const worlds = worldMatrices(objects as never);
    const parent = new Object3D(); parent.position.set(1, 0, 0); parent.rotation.set(0, Math.PI / 2, 0); parent.scale.set(2, 2, 2);
    const child = new Object3D(); child.position.set(0, 0, 1); parent.add(child); parent.updateMatrixWorld(true);
    close(worlds.get('b')!, child.matrixWorld.elements);
  });
});

describe('cameras and projection match three', () => {
  it('the editor camera projects points where a three PerspectiveCamera does', () => {
    const node = nodeWith({ cameras: [editorCameraIr([4, 3, 6], [0.5, 0, 0])], activeCameraId: EDITOR_CAMERA_ID } as never);
    const view = viewOf(node);
    const cam = new PerspectiveCamera(45, W / H, 0.05, 2000);
    cam.position.set(4, 3, 6); cam.lookAt(0.5, 0, 0); cam.updateMatrixWorld(true);
    for (const p of [[0, 0, 0], [1, -1, 0.5], [-2, 1, -3]] as V3[]) {
      const ndc = new Vector3(...p).project(cam);
      const mine = project(view, W, H, p)!;
      expect(mine.x).toBeCloseTo(((ndc.x + 1) / 2) * W, 6);
      expect(mine.y).toBeCloseTo(((1 - ndc.y) / 2) * H, 6);
    }
  });

  it('a rotated orthographic scene camera projects as three’s does; no camera falls back to the default view', () => {
    const node = nodeWith({
      cameras: [{ id: 'top', kind: 'orthographic', fovDeg: 45, orthoHeight: 6, near: 0.1, far: 100, position: [0, 8, 0], rotationDeg: [-90, 0, 0], target: [0, 0, 0] }],
      activeCameraId: 'top',
    } as never);
    const cam = new OrthographicCamera(-6 * (W / H) / 2, 6 * (W / H) / 2, 3, -3, 0.1, 100);
    cam.position.set(0, 8, 0); cam.rotation.set(-Math.PI / 2, 0, 0); cam.updateMatrixWorld(true);
    const p: V3 = [1.5, 0, -2];
    const ndc = new Vector3(...p).project(cam);
    const mine = project(viewOf(node), W, H, p)!;
    expect(mine.x).toBeCloseTo(((ndc.x + 1) / 2) * W, 6);
    expect(mine.y).toBeCloseTo(((1 - ndc.y) / 2) * H, 6);
    // The renderer's fallback: (0, 0, 5) looking at the origin, so the origin is the centre.
    const fallback = project(viewOf(nodeWith({ cameras: [], activeCameraId: null } as never)), W, H, [0, 0, 0])!;
    expect([fallback.x, fallback.y]).toEqual([W / 2, H / 2]);
  });

  it('the ray through a pixel is three’s Raycaster.setFromCamera ray', () => {
    const node = nodeWith({ cameras: [editorCameraIr([3, 2, 5], [0, 0, 0])], activeCameraId: EDITOR_CAMERA_ID } as never);
    const cam = new PerspectiveCamera(45, W / H, 0.05, 2000);
    cam.position.set(3, 2, 5); cam.lookAt(0, 0, 0); cam.updateMatrixWorld(true);
    const ray = new Raycaster(); ray.setFromCamera(new Vector2((100 / W) * 2 - 1, 1 - (50 / H) * 2), cam);
    const mine = rayThrough(viewOf(node), W, H, 100, 50);
    close(mine.origin, ray.ray.origin.toArray());
    close(mine.dir, ray.ray.direction.toArray());
  });
});

describe('picking (R6.1)', () => {
  const view = (pos: V3 = [0, 0, 6]) => ({ cameras: [editorCameraIr(pos, [0, 0, 0])], activeCameraId: EDITOR_CAMERA_ID });

  it('hits what a three Raycaster hits on the same box, rotated and scaled, and misses where it misses', () => {
    const box = object('box', { position: [0.4, -0.2, 0], rotationDeg: [20, 35, 10], scale: [1.5, 0.8, 1], geometry: { ...sceneNodeWithX(0).objects[0]!.geometry, width: 1, height: 1, depth: 1 } });
    const node = nodeWith({ objects: [box], ...view([3, 2, 5]) } as never);
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    mesh.position.set(0.4, -0.2, 0); mesh.rotation.set(20 * Math.PI / 180, 35 * Math.PI / 180, 10 * Math.PI / 180); mesh.scale.set(1.5, 0.8, 1); mesh.updateMatrixWorld(true);
    const cam = new PerspectiveCamera(45, W / H, 0.05, 2000); cam.position.set(3, 2, 5); cam.lookAt(0, 0, 0); cam.updateMatrixWorld(true);
    let agree = 0, hits = 0;
    for (let sx = 0; sx < W; sx += 16) {
      for (let sy = 0; sy < H; sy += 16) {
        const rc = new Raycaster(); rc.setFromCamera(new Vector2((sx / W) * 2 - 1, 1 - (sy / H) * 2), cam);
        const three = rc.intersectObject(mesh).length > 0;
        const mine = pick(node, viewOf(node), W, H, sx, sy) !== null;
        if (three === mine) agree += 1;
        if (three) hits += 1;
      }
    }
    expect(hits).toBeGreaterThan(20);
    expect(agree).toBe((W / 16) * Math.ceil(H / 16));
  });

  it('a sphere is picked exactly: its bounding-box corner is a miss', () => {
    const ball = object('ball', { primitive: 'sphere', geometry: { ...sceneNodeWithX(0).objects[0]!.geometry, radius: 1 } });
    const node = nodeWith({ objects: [ball], ...view() } as never);
    const v = viewOf(node);
    const centre = project(v, W, H, [0, 0, 0])!;
    const corner = project(v, W, H, [0.95, 0.95, 1])!;
    expect(pick(node, v, W, H, centre.x, centre.y)).toEqual({ kind: 'object', id: 'ball' });
    expect(pick(node, v, W, H, corner.x, corner.y)).toBeNull();
    const geo = new SphereGeometry(1); expect(geo.parameters.radius).toBe(1);
  });

  it('the nearest object wins, a hidden one is skipped, and a light glyph wins over a mesh behind it', () => {
    const near = object('near', { position: [0, 0, 1] });
    const far = object('far', { position: [0, 0, -1] });
    const node = nodeWith({ objects: [far, near], ...view() } as never);
    const v = viewOf(node);
    expect(pick(node, v, W, H, W / 2, H / 2)).toEqual({ kind: 'object', id: 'near' });
    const hidden = nodeWith({ objects: [far, { ...near, visible: false }], ...view() } as never);
    expect(pick(hidden, v, W, H, W / 2, H / 2)).toEqual({ kind: 'object', id: 'far' });
    const lit = nodeWith({
      objects: [near],
      lights: [{ id: 'sun', kind: 'point', color: [1, 1, 1], intensity: 1, coneAngleDeg: 30, penumbra: 0, range: 0, position: [0, 0, 2], rotationDeg: [0, 0, 0], castShadow: false, shadowMapSize: 512, shadowBias: 0, shadowNormalBias: 0, visible: true }],
      ...view(),
    } as never);
    expect(pick(lit, v, W, H, W / 2 + 5, H / 2)).toEqual({ kind: 'light', id: 'sun' });
  });

  it('a scene camera is picked by its glyph; the editor camera never is', () => {
    const node = nodeWith({
      objects: [],
      cameras: [editorCameraIr([0, 0, 6], [0, 0, 0]), { id: 'cam', kind: 'perspective', fovDeg: 45, orthoHeight: 5, near: 0.1, far: 100, position: [1, 0, 0], rotationDeg: [0, 0, 0], target: [0, 0, 0] }],
      activeCameraId: EDITOR_CAMERA_ID,
    } as never);
    const v = viewOf(node);
    const at = project(v, W, H, [1, 0, 0])!;
    expect(pick(node, v, W, H, at.x, at.y)).toEqual({ kind: 'camera', id: 'cam' });
    // Seen through a scene camera, the editor camera sits in plain view and is still not a target.
    const through = nodeWith({
      objects: [],
      cameras: [editorCameraIr([0, 0, 0], [0, 0, -1]), { id: 'far', kind: 'perspective', fovDeg: 45, orthoHeight: 5, near: 0.1, far: 100, position: [0, 0, 10], rotationDeg: [0, 0, 0], target: [0, 0, 0] }],
      activeCameraId: 'far',
    } as never);
    expect(pick(through, viewOf(through), W, H, W / 2, H / 2)).toBeNull();
  });
});

describe('gizmo maths (R6.2)', () => {
  const node = nodeWith({ cameras: [editorCameraIr([0, 0, 10], [0, 0, 0])], activeCameraId: EDITOR_CAMERA_ID } as never);
  const v = viewOf(node);

  it('handles are a fixed screen length at any distance', () => {
    const nearAxis = screenAxis(v, W, H, [0, 0, 5], [1, 0, 0])!;
    const farAxis = screenAxis(v, W, H, [0, 0, -50], [1, 0, 0])!;
    const len = (a: typeof nearAxis) => Math.hypot(a.to[0] - a.from[0], a.to[1] - a.from[1]);
    expect(len(nearAxis)).toBeCloseTo(80, 6);
    expect(len(farAxis)).toBeCloseTo(80, 6);
    expect(nearAxis.pxPerUnit).toBeGreaterThan(farAxis.pxPerUnit);
  });

  it('dragging the X handle by its own pixels-per-unit moves one unit; along Y on screen moves nothing', () => {
    const axis = screenAxis(v, W, H, [0, 0, 0], [1, 0, 0])!;
    expect(translateDrag([0, 0, 0], [1, 0, 0], axis, [axis.pxPerUnit, 0], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], false)[0]).toBeCloseTo(1, 6);
    expect(translateDrag([0, 0, 0], [1, 0, 0], axis, [0, 50], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], false)[0]).toBeCloseTo(0, 6);
    // Snapping rounds the move to 0.25.
    expect(translateDrag([0, 0, 0], [1, 0, 0], axis, [axis.pxPerUnit * 0.6, 0], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], true)[0]).toBeCloseTo(0.5, 6);
  });

  it('a world move of a child is converted into its parent’s space', () => {
    const parent = compose([5, 0, 0], [0, 90, 0], [2, 2, 2]);
    const axis = screenAxis(v, W, H, [0, 0, 0], [1, 0, 0])!;
    const local = translateDrag([0, 0, 0], [1, 0, 0], axis, [axis.pxPerUnit, 0], parent, false);
    // Rotating 90° about Y takes the parent's +Z onto world +X, and its scale is 2: half a unit in Z.
    close(local, [0, 0, 0.5]);
  });

  it('local axes follow the rotation, world axes do not', () => {
    const m = compose([0, 0, 0], [0, 0, 90], [3, 1, 1]);
    close(gizmoAxes(m, 'local')[0], [0, 1, 0]);
    close(gizmoAxes(m, 'world')[0], [1, 0, 0]);
  });

  it('rotate sweeps the Euler angle, the sign set by which way the axis faces; snapping to 15°', () => {
    const quarter = rotateDrag([0, 0, 0], 2, [0, 0], [10, 0], [0, -10], true, false);
    expect(quarter[2]).toBeCloseTo(90, 6); // counter-clockwise on screen, Z toward the viewer: +90°
    expect(rotateDrag([0, 0, 0], 2, [0, 0], [10, 0], [0, -10], false, false)[2]).toBeCloseTo(-90, 6);
    // Snapping rounds the swept angle: 11.3° becomes 15°, 5.7° becomes 0°.
    expect(rotateDrag([0, 10, 0], 1, [0, 0], [10, 0], [10, -2], true, true)[1]).toBe(25);
    expect(rotateDrag([0, 10, 0], 1, [0, 0], [10, 0], [10, -1], true, true)[1]).toBe(10);
  });

  it('scale doubles over one handle length, never reaches zero, and snaps to 0.1', () => {
    const axis = screenAxis(v, W, H, [0, 0, 0], [1, 0, 0])!;
    expect(scaleDrag([1, 1, 1], 0, axis, [80, 0], false)).toEqual([2, 1, 1]);
    expect(scaleDrag([1, 1, 1], 0, axis, [-500, 0], false)[0]).toBe(0.01);
    expect(scaleDrag([0.5, 1, 1], 0, axis, [-500, 0], false)[0]).toBe(0.01);
    expect(scaleDrag([1, 2, 3], 'uniform', null, [40, 0], false)).toEqual([1.5, 3, 4.5]);
    expect(scaleDrag([1, 1, 1], 0, axis, [13, 0], true)[0]).toBeCloseTo(1.2, 9);
  });
});

describe('rotation start for a look-at camera', () => {
  it('eulerXYZFromMatrix agrees with three, and a camera aimed by its target starts from that aim', () => {
    for (const r of [[10, 20, 30], [-80, 5, 170], [0, 89.9, 0]] as V3[]) {
      const m = compose([0, 0, 0], r, [1, 1, 1]);
      const e = new Euler().setFromRotationMatrix(new Matrix4().fromArray(m), 'XYZ');
      close(eulerXYZFromMatrix(m), [e.x, e.y, e.z].map((v) => v * 180 / Math.PI), 1e-5);
    }
    const cam = { id: 'c', kind: 'perspective', fovDeg: 45, orthoHeight: 5, near: 0.1, far: 100, position: [3, 2, 4], rotationDeg: [0, 0, 0], target: [0, 0, 0] } as const;
    const start = rotationForDrag('camera', cam as never, [0, 0, 0]);
    const three = new PerspectiveCamera(); three.position.set(3, 2, 4); three.lookAt(0, 0, 0);
    close(start, [three.rotation.x, three.rotation.y, three.rotation.z].map((v) => v * 180 / Math.PI), 1e-5);
    // Already rotated, or not a camera: unchanged.
    expect(rotationForDrag('camera', cam as never, [5, 0, 0])).toEqual([5, 0, 0]);
    expect(rotationForDrag('object', undefined, [0, 0, 0])).toEqual([0, 0, 0]);
    close(lookAt([0, 0, 5], [0, 0, 0]), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 5, 1]);
    expect(distanceToSegment([5, 5], [0, 0], [10, 0])).toBe(5);
    expect(distanceToSegment([15, 0], [0, 0], [10, 0])).toBe(5);
  });
});
