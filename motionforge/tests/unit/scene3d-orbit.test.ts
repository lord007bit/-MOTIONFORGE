/**
 * Viewport navigation — the maths behind orbit, pan, dolly and framing.
 *
 * Tested separately from the component because navigation is the part with the actual geometry in
 * it. A React test that dispatched pointer events would prove the handlers are wired; these prove
 * the camera ends up where it should, which is the part that goes wrong quietly.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ORBIT,
  MAX_DISTANCE,
  MIN_DISTANCE,
  VIEW_PRESETS,
  directionFrom,
  dolly,
  frameSphere,
  orbit,
  orbitKey,
  pan,
  positionFrom,
  preset,
  type OrbitState,
} from '../../apps/motionforge/src/features/viewport3d/orbit.js';

const close = (a: number, b: number, tolerance = 1e-9): void => {
  expect(Math.abs(a - b)).toBeLessThan(tolerance);
};

describe('orbit', () => {
  it('changes azimuth and elevation by the drag', () => {
    const next = orbit(DEFAULT_ORBIT, 100, 0);
    close(next.azimuth, DEFAULT_ORBIT.azimuth - 100 * 0.008);
    close(next.elevation, DEFAULT_ORBIT.elevation);
  });

  it('clamps elevation short of the pole', () => {
    /**
     * At exactly ±90° the up vector and the view direction are parallel and the look-at matrix is
     * singular — the view spins or vanishes. The clamp stops a fraction of a degree short, which
     * is what every 3D tool does.
     */
    let state = DEFAULT_ORBIT;
    for (let i = 0; i < 200; i += 1) state = orbit(state, 0, 100);
    expect(state.elevation).toBeLessThan(Math.PI / 2);
    expect(state.elevation).toBeGreaterThan(Math.PI / 2 - 0.01);

    let down = DEFAULT_ORBIT;
    for (let i = 0; i < 200; i += 1) down = orbit(down, 0, -100);
    expect(down.elevation).toBeGreaterThan(-Math.PI / 2);
  });

  it('never moves the target', () => {
    // Orbiting is a rotation about the target; the target is the fixed point by definition.
    const next = orbit({ ...DEFAULT_ORBIT, target: [1, 2, 3] }, 250, -80);
    expect(next.target).toEqual([1, 2, 3]);
  });

  it('keeps the distance between camera and target constant', () => {
    const next = orbit(DEFAULT_ORBIT, 400, 300);
    const p = positionFrom(next);
    const d = Math.hypot(p[0] - next.target[0], p[1] - next.target[1], p[2] - next.target[2]);
    close(d, next.distance, 1e-9);
  });
});

describe('dolly', () => {
  it('is exponential, so every notch is the same ratio', () => {
    /**
     * Linear dolly feels fine at one zoom level and unusable at another — it crawls when close and
     * jumps when far. Exponential gives a constant ratio per notch at every distance, which is how
     * perspective actually behaves.
     */
    const a = dolly(DEFAULT_ORBIT, 100);
    const b = dolly(a, 100);
    const c = dolly(b, 100);
    close(a.distance / DEFAULT_ORBIT.distance, b.distance / a.distance, 1e-9);
    close(b.distance / a.distance, c.distance / b.distance, 1e-9);
  });

  it('clamps at both ends', () => {
    let near: OrbitState = DEFAULT_ORBIT;
    for (let i = 0; i < 400; i += 1) near = dolly(near, -200);
    expect(near.distance).toBe(MIN_DISTANCE);

    let far: OrbitState = DEFAULT_ORBIT;
    for (let i = 0; i < 400; i += 1) far = dolly(far, 200);
    expect(far.distance).toBe(MAX_DISTANCE);
    // Never zero or negative, which would put the camera inside the target.
    expect(near.distance).toBeGreaterThan(0);
  });

  it('zooming in then out returns to the same distance', () => {
    const inThenOut = dolly(dolly(DEFAULT_ORBIT, 150), -150);
    close(inThenOut.distance, DEFAULT_ORBIT.distance, 1e-9);
  });
});

describe('pan', () => {
  it('moves the target, not the camera orientation', () => {
    const next = pan(DEFAULT_ORBIT, 50, 50, 600, 45);
    expect(next.azimuth).toBe(DEFAULT_ORBIT.azimuth);
    expect(next.elevation).toBe(DEFAULT_ORBIT.elevation);
    expect(next.target).not.toEqual(DEFAULT_ORBIT.target);
  });

  it('scales with distance so a drag feels the same at every zoom', () => {
    /**
     * The most common "navigation feels broken" report in a 3D editor: pan drops off a cliff when
     * zoomed in. The world distance moved must be proportional to orbit distance.
     */
    const near = pan({ ...DEFAULT_ORBIT, distance: 2 }, 100, 0, 600, 45);
    const far = pan({ ...DEFAULT_ORBIT, distance: 20 }, 100, 0, 600, 45);

    const nearMove = Math.hypot(
      near.target[0] - DEFAULT_ORBIT.target[0],
      near.target[1] - DEFAULT_ORBIT.target[1],
      near.target[2] - DEFAULT_ORBIT.target[2],
    );
    const farMove = Math.hypot(
      far.target[0] - DEFAULT_ORBIT.target[0],
      far.target[1] - DEFAULT_ORBIT.target[1],
      far.target[2] - DEFAULT_ORBIT.target[2],
    );
    // Ten times the distance, ten times the world movement — a tenfold ratio.
    close(farMove / nearMove, 10, 1e-6);
  });

  it('ignores a zero-height viewport instead of dividing by it', () => {
    // A viewport that has not been laid out yet reports height 0; panning must be inert, not NaN.
    const next = pan(DEFAULT_ORBIT, 50, 50, 0, 45);
    expect(next.target).toEqual(DEFAULT_ORBIT.target);
  });

  it('pans perpendicular to the view direction', () => {
    /**
     * A pan that moved along the view axis would zoom, not pan. The movement must be orthogonal to
     * the forward vector.
     */
    const next = pan(DEFAULT_ORBIT, 80, 0, 600, 45);
    const forward = directionFrom(DEFAULT_ORBIT);
    const move = [
      next.target[0] - DEFAULT_ORBIT.target[0],
      next.target[1] - DEFAULT_ORBIT.target[1],
      next.target[2] - DEFAULT_ORBIT.target[2],
    ];
    const dot = move[0]! * forward[0] + move[1]! * forward[1] + move[2]! * forward[2];
    expect(Math.abs(dot)).toBeLessThan(1e-9);
  });
});

describe('frame sphere', () => {
  it('moves the target to the sphere centre', () => {
    const next = frameSphere(DEFAULT_ORBIT, [5, -2, 1], 2, 45);
    expect(next.target).toEqual([5, -2, 1]);
  });

  it('fits the sphere in the vertical field of view', () => {
    // Distance from the sphere centre must be at least the radius / sin(halfFov), with margin.
    const radius = 3;
    const fov = 45;
    const next = frameSphere(DEFAULT_ORBIT, [0, 0, 0], radius, fov);
    const minimum = radius / Math.sin((fov * Math.PI) / 360);
    expect(next.distance).toBeGreaterThanOrEqual(minimum);
    // ...and not absurdly far.
    expect(next.distance).toBeLessThan(minimum * 2);
  });

  it('handles a zero-radius object without producing zero distance', () => {
    const next = frameSphere(DEFAULT_ORBIT, [0, 0, 0], 0, 45);
    expect(next.distance).toBeGreaterThan(0);
    expect(Number.isFinite(next.distance)).toBe(true);
  });
});

describe('view presets', () => {
  it('has the four standard views', () => {
    expect(Object.keys(VIEW_PRESETS).sort()).toEqual(['front', 'perspective', 'right', 'top']);
  });

  it('keeps the distance and target when switching view', () => {
    const state = { ...DEFAULT_ORBIT, distance: 12, target: [1, 1, 1] as const };
    const front = preset(state, 'front');
    expect(front.distance).toBe(12);
    expect(front.target).toEqual([1, 1, 1]);
    // Front view looks down -Z, so azimuth 0.
    close(front.azimuth, 0);
    close(front.elevation, 0);
  });

  it('puts the camera on the +X axis for the right view', () => {
    const right = preset(DEFAULT_ORBIT, 'right');
    const p = positionFrom(right);
    // Azimuth π/2 with zero elevation is straight down +X.
    expect(p[0]).toBeGreaterThan(0);
    close(p[1], right.target[1], 1e-9);
    close(p[2], right.target[2], 1e-9);
  });
});

describe('position and direction are consistent', () => {
  it('direction points from the camera to the target', () => {
    for (const state of [
      DEFAULT_ORBIT,
      orbit(DEFAULT_ORBIT, 120, 40),
      preset(DEFAULT_ORBIT, 'top'),
      { ...DEFAULT_ORBIT, target: [2, -1, 4] as const, distance: 3 },
    ]) {
      const p = positionFrom(state);
      const d = directionFrom(state);
      const toTarget: [number, number, number] = [
        state.target[0] - p[0],
        state.target[1] - p[1],
        state.target[2] - p[2],
      ];
      const length = Math.hypot(toTarget[0], toTarget[1], toTarget[2]);
      close(d[0], toTarget[0] / length, 1e-9);
      close(d[1], toTarget[1] / length, 1e-9);
      close(d[2], toTarget[2] / length, 1e-9);
    }
  });
});

/**
 * R8.2 (WCAG 2.2 SC 2.1.1 Keyboard, 2.5.7 Dragging Movements): orbit, pan and zoom were drag and
 * wheel only. On the focused 3D canvas, arrows orbit 15°, Shift+arrows pan a tenth of the view,
 * and + / − zoom by the same ratio as a wheel notch. Other keys are not navigation (null), so the
 * canvas does not swallow Tab, Escape or the app's shortcuts.
 */
describe('keyboard navigation of the 3D view (R8.2)', () => {
  const s = DEFAULT_ORBIT;
  const deg = (r: number) => (r * 180) / Math.PI;

  it('arrows orbit by 15 degrees, left/right around and up/down over', () => {
    expect(deg(orbitKey(s, 'ArrowLeft', false, 400)!.azimuth - s.azimuth)).toBeCloseTo(15, 6);
    expect(deg(orbitKey(s, 'ArrowRight', false, 400)!.azimuth - s.azimuth)).toBeCloseTo(-15, 6);
    expect(deg(orbitKey(s, 'ArrowUp', false, 400)!.elevation - s.elevation)).toBeCloseTo(15, 6);
    expect(deg(orbitKey(s, 'ArrowDown', false, 400)!.elevation - s.elevation)).toBeCloseTo(-15, 6);
    expect(orbitKey(s, 'ArrowLeft', false, 400)!.distance).toBe(s.distance);
  });

  it('elevation stops short of the poles however often Up is pressed', () => {
    let state = s;
    for (let i = 0; i < 20; i += 1) state = orbitKey(state, 'ArrowUp', false, 400)!;
    expect(state.elevation).toBeLessThan(Math.PI / 2);
    expect(state.elevation).toBeGreaterThan(Math.PI / 2 - 0.01);
  });

  it('Shift+arrows pan the target by a tenth of the view height; the angles stay', () => {
    const moved = orbitKey(s, 'ArrowRight', true, 400)!;
    expect(moved.azimuth).toBe(s.azimuth);
    expect(moved.elevation).toBe(s.elevation);
    const shift = Math.hypot(...moved.target.map((v, i) => v - s.target[i]!));
    const viewHeightWorld = 2 * s.distance * Math.tan((45 * Math.PI) / 360);
    expect(shift).toBeCloseTo(viewHeightWorld / 10, 6);
    // Left and right are opposite.
    const back = orbitKey(moved, 'ArrowLeft', true, 400)!;
    back.target.forEach((v, i) => { expect(v).toBeCloseTo(s.target[i]!, 9); });
  });

  it('+ and − zoom in and out by one wheel notch, and undo each other', () => {
    const closer = orbitKey(s, '+', false, 400)!;
    const further = orbitKey(s, '-', false, 400)!;
    expect(closer.distance).toBeLessThan(s.distance);
    expect(further.distance).toBeGreaterThan(s.distance);
    expect(orbitKey(closer, '-', false, 400)!.distance).toBeCloseTo(s.distance, 9);
    expect(orbitKey(s, '=', false, 400)!.distance).toBe(closer.distance); // + without Shift
    expect(closer.distance).toBeCloseTo(dolly(s, -100).distance, 9);
  });

  it('other keys are not navigation', () => {
    for (const key of ['Tab', 'Escape', 'Enter', 'a', ' ', 'Delete']) expect(orbitKey(s, key, false, 400)).toBeNull();
  });
});
