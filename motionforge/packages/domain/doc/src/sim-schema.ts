/**
 * Simulation document schema (Stage 8).
 *
 * ## What is stored and what is computed
 *
 * The document stores the **setup**, never the particles. Storing particle state would make
 * a project file grow with the simulation, make undo restore a snapshot of physics, and make
 * "change the gravity" require rewriting a megabyte of positions. Instead the file records
 * emitters, force fields, a seed and a step size, and the simulation is recomputed on demand
 * from those — which is also what makes an arbitrary frame request deterministic.
 *
 * ## Model classification
 *
 * Every emitter declares `model`:
 *
 * - **`numerical`** — integrated over time with forces; two runs with the same seed agree
 *   step for step, and small parameter changes produce small visual changes.
 * - **`procedural`** — position is a closed-form function of age (no integration). Cheap and
 *   exactly reproducible, and it is what an author often wants for dust or sparkle.
 * - **`stylised`** — deliberately not physical: fixed patterns, stepped timing, no force
 *   fields applied. Declared so that "the particles ignore gravity" is a documented intent
 *   rather than a bug report.
 *
 * The classification is *stored*, not inferred, because it changes what the simulation does
 * and because a reader of the file should be able to tell.
 */

/** How a layer's particles are produced. */
export type SimulationModel = 'numerical' | 'procedural' | 'stylised';

/**
 * Where new particles appear.
 *
 * `point` and `line` are the two shapes that matter for the two common uses (a nozzle and a
 * curtain). `rect` and `ellipse` cover area emitters; `ring` covers the "explosion from a
 * circle" case, which is otherwise awkward to author with four separate line emitters.
 */
export type EmitterShape = 'point' | 'line' | 'rect' | 'ellipse' | 'ring';

export interface EmitterShapeSettings {
  readonly shape: EmitterShape;
  /** Line length, rect width, ellipse radii, ring radius. Ignored for `point`. */
  readonly width: number;
  readonly height: number;
  /** Direction of travel for a `line` emitter, in degrees. */
  readonly angleDeg: number;
  /** Emit only from the outline rather than the interior. */
  readonly hollow: boolean;
}

export interface EmitterSettings {
  readonly shape: EmitterShapeSettings;
  /**
   * Particles per second while emitting.
   *
   * Fractional rates are honoured rather than rounded: a 2.5/s emitter produces a particle on
   * two of every four ticks and three on the fifth, deterministically, because the fractional
   * remainder is carried. Rounding per tick would make 0.5/s emit nothing at all.
   */
  readonly rate: number;
  /** Extra particles released at the start frame and after each `burstInterval`. */
  readonly burst: number;
  /** Frames between bursts; `0` means "only at the start". */
  readonly burstInterval: number;
  /** Base speed in composition pixels per second. */
  readonly speed: number;
  /** Cone half-width around the emission direction, in degrees. 180 = every direction. */
  readonly spreadDeg: number;
  /** Direction of emission in degrees (0 = +x, 90 = +y, which is down in this IR). */
  readonly directionDeg: number;
  /** Lifetime range in seconds; each particle takes a value in [min, max). */
  readonly lifetimeMin: number;
  readonly lifetimeMax: number;
  /** Initial size range, in composition pixels. */
  readonly sizeMin: number;
  readonly sizeMax: number;
  /** Initial spin range, radians per second. */
  readonly spinMin: number;
  readonly spinMax: number;
  readonly color: { readonly r: number; readonly g: number; readonly b: number };
  /** Opacity multiplier applied to every particle. */
  readonly opacity: number;
  /**
   * Capacity, in particles.
   *
   * A hard ceiling, not a hint: emission stops when full and the oldest particles are **not**
   * recycled silently. Recycling the oldest is what makes two emitters at the same rate
   * produce different pictures depending on frame order.
   */
  readonly capacity: number;
  /** Seed for every random decision this emitter makes. */
  readonly seed: number;
  readonly model: SimulationModel;
  /**
   * Trail settings, or `undefined` for no trails.
   *
   * A trail is the particle's own past, reconstructed by evaluating earlier frames of the same
   * pure simulation (see `buildTrails` in the evaluator). Stored per emitter because density
   * is part of the look: a comet wants a long tail and a spark does not.
   *
   * `undefined` rather than a disabled flag, so "this layer has never had trails" and "this
   * layer had trails turned off" render identically and the panel can show a checkbox whose
   * state is the presence of the object.
   */
  readonly trails?: EmitterTrails;
}

export interface EmitterTrails {
  /** Samples retained per particle, 2..16. */
  readonly length: number;
  /** Frames between samples. Larger means a longer, sparser tail for the same sample count. */
  readonly spacingFrames: number;
}

/**
 * A force field.
 *
 * ## Combination rule
 *
 * Forces are **summed** in the order the fields appear in the layer, each evaluated at the
 * particle's position at the start of the step (explicit Euler). Order does not affect the
 * sum mathematically — floating point addition is not associative, so it *does* affect the
 * last bits, and fixing the order is what makes two runs bit-identical. The order is the
 * document's array order, which is stable and user-visible (the panel lists them top to
 * bottom).
 *
 * ## Why falloff is explicit
 *
 * An attraction with no falloff pulls every particle in the composition equally hard, which
 * is almost never what an author means and is a common source of "the whole layer slid off
 * screen". `radius` + `falloff` make the field local by default and global only when asked.
 */
export type ForceKind = 'gravity' | 'directional' | 'attract' | 'repel' | 'drag' | 'turbulence';

export interface ForceField {
  readonly id: string;
  readonly kind: ForceKind;
  readonly enabled: boolean;
  /** Strength. Units depend on kind; the panel labels them. */
  readonly strength: number;
  /** Direction for `directional` and `gravity`, in degrees. */
  readonly directionDeg: number;
  /** Field centre for `attract`, `repel` and `turbulence`, in composition pixels. */
  readonly x: number;
  readonly y: number;
  /** Radius of influence in pixels; `0` means unbounded. */
  readonly radius: number;
  /**
   * How strength decays with distance, as `f = clamp(1 − (d/radius)^falloff, 0, 1)`.
   *
   * `1` is linear, `2` is quadratic and matches inverse-square-ish intuition, `0` is a hard
   * edge (full strength inside, nothing outside).
   */
  readonly falloff: number;
  /** `turbulence` only: spatial frequency, in cycles per 100 px. */
  readonly frequency: number;
  /** `turbulence` only: how fast the field evolves, in cycles per second. */
  readonly evolution: number;
  /** `turbulence` only: independent seed, so two fields do not move together. */
  readonly seed: number;
  /** Speed selector for `drag`: fraction of velocity removed per second. */
  readonly linearDamping: number;
}

export interface SimulationSettings {
  /** Fixed timestep in seconds. The simulation never uses a variable step. */
  readonly stepSeconds: number;
  /** Force fields, applied in array order. */
  readonly forces: readonly ForceField[];
  /**
   * Frame at which the simulation starts.
   *
   * Before this frame the emitter produces nothing, which is what lets an author place a burst
   * at frame 40 without a keyframe trick.
   */
  readonly startFrame: number;
  /**
   * Highest number of simulation steps a single frame evaluation may run.
   *
   * The safety valve: requesting frame 100 000 must not attempt 100 000 steps. Beyond this
   * bound the simulation reports that it clamped rather than freezing the tab — an honest
   * degradation a test can assert.
   */
  readonly maxSteps: number;
}

/** Document limits; validation and the UI both read these. */
export const SIM_LIMITS = Object.freeze({
  maxCapacity: 20_000,
  maxRate: 5_000,
  maxBurst: 5_000,
  maxLifetimeSeconds: 600,
  maxSpeed: 20_000,
  maxForces: 16,
  maxSteps: 20_000,
  minStepSeconds: 1 / 480,
  maxStepSeconds: 1,
  maxSize: 4_096,
  maxRadius: 20_000,
});

export const DEFAULT_FORCES: readonly ForceField[] = Object.freeze([]);

export const DEFAULT_SIMULATION: SimulationSettings = Object.freeze({
  /**
   * 1/60 s.
   *
   * One step per frame at 60 fps, which is the rate the preview runs at, so a scrub advances
   * the simulation once per frame in the common case. It is *not* tied to the document's fps:
   * a 24 fps project still simulates at 60 Hz because the step is a physical time unit, and
   * tying it to the frame rate would make the same project simulate differently at a
   * different frame rate — the definition of a non-deterministic system.
   */
  stepSeconds: 1 / 60,
  forces: DEFAULT_FORCES,
  startFrame: 0,
  maxSteps: 1_200,
});

export const DEFAULT_EMITTER: EmitterSettings = Object.freeze({
  shape: Object.freeze({ shape: 'point', width: 100, height: 100, angleDeg: 0, hollow: false }),
  rate: 60,
  burst: 0,
  burstInterval: 0,
  speed: 120,
  spreadDeg: 20,
  directionDeg: 270,
  lifetimeMin: 1,
  lifetimeMax: 2.5,
  sizeMin: 4,
  sizeMax: 10,
  spinMin: -1,
  spinMax: 1,
  color: Object.freeze({ r: 1, g: 1, b: 1 }),
  opacity: 1,
  capacity: 2_000,
  seed: 1,
  model: 'numerical',
});

/** A force field with neutral values, for the "add a field" command. */
export function defaultForceField(kind: ForceKind, id: string): ForceField {
  const common = {
    id,
    kind,
    enabled: true,
    radius: 0,
    falloff: 1,
    frequency: 1,
    evolution: 0.5,
    seed: 7,
    linearDamping: 0,
  };
  switch (kind) {
    case 'gravity':
      // Down, at 400 px/s²: about one screen height per second at the default frame size.
      return { ...common, strength: 400, directionDeg: 90, x: 0, y: 0 };
    case 'directional':
      return { ...common, strength: 300, directionDeg: 0, x: 0, y: 0 };
    case 'attract':
      return { ...common, strength: 800, directionDeg: 0, x: 960, y: 540, radius: 600, falloff: 2 };
    case 'repel':
      return { ...common, strength: 800, directionDeg: 0, x: 960, y: 540, radius: 600, falloff: 2 };
    case 'drag':
      return { ...common, strength: 0, directionDeg: 0, x: 0, y: 0, linearDamping: 1.5 };
    case 'turbulence':
      return { ...common, strength: 200, directionDeg: 0, x: 960, y: 540, radius: 700, falloff: 1, frequency: 1.5, evolution: 0.6, seed: 7 };
  }
}
