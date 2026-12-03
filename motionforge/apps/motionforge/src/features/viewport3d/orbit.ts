/**
 * Orbit camera navigation — pure math, no DOM, no three.
 *
 * ## The one rule this file enforces
 *
 * Navigation is **not** a persistent transform. Orbiting changes where the *view camera* is, and
 * while the author is looking through the default view camera that is a view preference, not
 * document data. The moment the author picks a real camera object, the camera's transform is
 * document data and must go through a command.
 *
 * That distinction is why this module returns numbers and never mutates a document. The viewport
 * decides which of the two it is talking to; this file cannot accidentally write a transform that
 * should have been undoable, because it has nothing to write to.
 *
 * ## Spherical coordinates, why
 *
 * Orbit is naturally spherical: a target, a distance, and two angles. Storing it as a position
 * vector makes "keep looking at the target while moving" a subtraction and an `atan2` every
 * frame, and lets numerical drift pull the target off-centre. Keeping the orbit itself in
 * spherical form means the camera always looks at what it is orbiting, by construction.
 */

export interface OrbitState {
  /** Point being orbited. */
  readonly target: readonly [number, number, number];
  /** Distance from target. Always positive. */
  readonly distance: number;
  /** Horizontal angle in radians. */
  readonly azimuth: number;
  /** Vertical angle in radians, clamped just short of the poles. */
  readonly elevation: number;
}

/**
 * How close to straight up/down the camera may go.
 *
 * At exactly ±π/2 the camera's up vector and its view direction are parallel, the look-at matrix
 * becomes singular, and the view spins or disappears. Stopping a fraction of a degree short is
 * what every 3D tool does, and the reason is geometric rather than aesthetic.
 */
const POLE_LIMIT = Math.PI / 2 - 0.001;

export const DEFAULT_ORBIT: OrbitState = Object.freeze({
  target: [0, 0, 0] as const,
  distance: 6,
  azimuth: Math.PI / 4,
  elevation: Math.PI / 6,
});

/** Distance limits, so a dolly cannot pass through the target or leave the far plane. */
export const MIN_DISTANCE = 0.05;
export const MAX_DISTANCE = 500;

/** Orbit by a screen-space drag, in pixels. */
export function orbit(state: OrbitState, dxPixels: number, dyPixels: number, radiansPerPixel = 0.008): OrbitState {
  return {
    ...state,
    azimuth: state.azimuth - dxPixels * radiansPerPixel,
    elevation: clamp(state.elevation + dyPixels * radiansPerPixel, -POLE_LIMIT, POLE_LIMIT),
  };
}

/**
 * Pan by a screen-space drag, in pixels.
 *
 * The pan distance is scaled by the orbit distance so that a drag of *n* pixels moves the scene
 * by the same *screen* distance at any zoom level. Without that scaling, panning while zoomed in
 * moves the scene at a glacial pace and panning while zoomed out throws it off-screen — the
 * single most common "the navigation feels broken" report in a 3D editor.
 */
export function pan(
  state: OrbitState,
  dxPixels: number,
  dyPixels: number,
  viewportHeight: number,
  fovDeg: number,
): OrbitState {
  if (viewportHeight <= 0) return state;
  // World units per pixel at the target plane, from the vertical field of view.
  const worldPerPixel = (2 * state.distance * Math.tan((fovDeg * Math.PI) / 360)) / viewportHeight;
  const forward = directionFrom(state);
  // Right and up are derived from the current orientation so panning follows the screen.
  const right: [number, number, number] = [Math.cos(state.azimuth), 0, -Math.sin(state.azimuth)];
  const up: [number, number, number] = cross(right, forward);

  const moveX = -dxPixels * worldPerPixel;
  const moveY = dyPixels * worldPerPixel;
  return {
    ...state,
    target: [
      state.target[0] + right[0] * moveX + up[0] * moveY,
      state.target[1] + right[1] * moveX + up[1] * moveY,
      state.target[2] + right[2] * moveX + up[2] * moveY,
    ],
  };
}

/**
 * Dolly: move closer or further along the view axis.
 *
 * Exponential rather than linear. A linear dolly covers the same world distance per notch, which
 * feels fine at one zoom level and unusable at another — you either crawl when close or jump when
 * far. Scaling by the current distance makes each notch a constant *ratio*, which is how
 * perspective actually behaves and how every trackpad in every 3D tool works.
 */
export function dolly(state: OrbitState, delta: number): OrbitState {
  const factor = Math.exp(delta * 0.002);
  return { ...state, distance: clamp(state.distance * factor, MIN_DISTANCE, MAX_DISTANCE) };
}

/** One keyboard orbit step (R8.2): 15°. */
const KEY_ORBIT_RAD = (15 * Math.PI) / 180;
/** One keyboard zoom step: the same ratio as one 100-unit wheel notch. */
const KEY_DOLLY = 100;

/**
 * The keyboard alternative to orbit, pan and dolly (R8.2; WCAG 2.2 SC 2.1.1 and 2.5.7).
 *
 * On the focused 3D canvas: arrows orbit by 15°, Shift+arrows pan by a tenth of the view height
 * (the view moves the way the arrow points), `+` / `=` zoom in and `-` / `_` zoom out by one
 * wheel notch. Built on the same functions the pointer uses, so a key and a drag can never
 * disagree about the geometry. Any other key returns `null`, so the canvas leaves Tab, Escape and
 * the application's shortcuts alone.
 */
export function orbitKey(state: OrbitState, key: string, shift: boolean, viewportHeight: number, fovDeg = 45): OrbitState | null {
  const step = viewportHeight / 10;
  switch (key) {
    case 'ArrowLeft': return shift ? pan(state, step, 0, viewportHeight, fovDeg) : orbit(state, -1, 0, KEY_ORBIT_RAD);
    case 'ArrowRight': return shift ? pan(state, -step, 0, viewportHeight, fovDeg) : orbit(state, 1, 0, KEY_ORBIT_RAD);
    case 'ArrowUp': return shift ? pan(state, 0, step, viewportHeight, fovDeg) : orbit(state, 0, 1, KEY_ORBIT_RAD);
    case 'ArrowDown': return shift ? pan(state, 0, -step, viewportHeight, fovDeg) : orbit(state, 0, -1, KEY_ORBIT_RAD);
    case '+': case '=': return dolly(state, -KEY_DOLLY);
    case '-': case '_': return dolly(state, KEY_DOLLY);
    default: return null;
  }
}

/** The camera position implied by an orbit state. */
export function positionFrom(state: OrbitState): [number, number, number] {
  const cosE = Math.cos(state.elevation);
  return [
    state.target[0] + state.distance * cosE * Math.sin(state.azimuth),
    state.target[1] + state.distance * Math.sin(state.elevation),
    state.target[2] + state.distance * cosE * Math.cos(state.azimuth),
  ];
}

/** Unit vector from the camera toward the target. */
export function directionFrom(state: OrbitState): [number, number, number] {
  const cosE = Math.cos(state.elevation);
  return [-cosE * Math.sin(state.azimuth), -Math.sin(state.elevation), -cosE * Math.cos(state.azimuth)];
}

/** Frame the orbit on a bounding sphere, so "focus selection" has one definition. */
export function frameSphere(
  state: OrbitState,
  centre: readonly [number, number, number],
  radius: number,
  fovDeg: number,
): OrbitState {
  /**
   * Fit the sphere in the vertical field of view with a 10% margin. Using the *smaller* of the
   * two FOV fits vertically and horizontally, but the horizontal FOV is not known here; the
   * caller passes the vertical one and the margin absorbs the difference for wide viewports.
   */
  const safeRadius = Math.max(radius, 0.001);
  const fit = safeRadius / Math.sin((fovDeg * Math.PI) / 360);
  return {
    ...state,
    target: [centre[0], centre[1], centre[2]],
    distance: clamp(fit * 1.1, MIN_DISTANCE, MAX_DISTANCE),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function cross(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/**
 * The four standard view presets.
 *
 * Each is just an orbit state, so switching views is the same operation as dragging — there is no
 * second navigation model that could disagree with the first.
 */
export const VIEW_PRESETS = {
  front: { azimuth: 0, elevation: 0 },
  right: { azimuth: Math.PI / 2, elevation: 0 },
  top: { azimuth: Math.PI / 4, elevation: POLE_LIMIT },
  perspective: { azimuth: Math.PI / 4, elevation: Math.PI / 6 },
} as const;

export type ViewPresetName = keyof typeof VIEW_PRESETS;

export function preset(state: OrbitState, name: ViewPresetName): OrbitState {
  const p = VIEW_PRESETS[name];
  return { ...state, azimuth: p.azimuth, elevation: p.elevation };
}
