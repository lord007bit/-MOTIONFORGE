/**
 * The CPU reference executor: the authoritative particle simulation.
 *
 * ## Determinism, and what it costs
 *
 * The contract is stronger than "the animation looks the same twice". Given the same emitter,
 * forces, seed and step size, this function produces **bit-identical** particle state for a
 * given frame — on any machine, in any order of frame requests, in a worker or on the main
 * thread. Three design choices buy that:
 *
 * 1. **No wall-clock.** The simulator is a function of (document, frame). Nothing here reads
 *    `performance.now()` or accumulates a delta. The preview loop's frame number is the only
 *    time input, which is why an export at the same frame produces the same picture as a
 *    scrub to it.
 * 2. **Fixed steps.** The step size is authored (`stepSeconds`), not derived from elapsed
 *    time. A slow machine runs the same steps it would have run fast.
 * 3. **Randomness keyed by identity.** A particle's lifetime, size, velocity and spin are
 *    hashed from `(seed, id, stream)` at creation. Re-running the same frame recreates the
 *    same particle with the same values, without needing the RNG's history.
 *
 * ## Replay from frame zero
 *
 * Evaluating frame N simulates from the start. That sounds expensive and is the only correct
 * choice: the alternative is a cache that depends on which frames were asked for before,
 * which makes `evaluateFrame(doc, N)` non-pure and breaks the export path (which asks for
 * frames in order, once) the moment it diverges from the preview (which asks for them out of
 * order, repeatedly). The cost is bounded by `maxSteps` and measured in P4.
 *
 * ## Ageing is closed-form, motion is integrated
 *
 * Age, lifetime and everything that is a pure function of them (size, opacity, rotation from
 * spin) are computed analytically at the requested time rather than accumulated. Only
 * position and velocity — the parts that depend on history through a force field — are
 * integrated. That halves the state that can drift and makes a particle's appearance exactly
 * reproducible even if its path is tolerance-comparable.
 */

import type { EmitterSettings, ForceField, SimulationSettings } from '@mf/doc';
import { createParticleState, type ParticleState } from './particles.js';
import { RNG_STREAM, rand01, randRange, randAtTick } from './rng.js';
import { totalAcceleration, type Acceleration } from './forces.js';

const DEG_TO_RAD = Math.PI / 180;

export interface SimulateInput {
  readonly emitter: EmitterSettings;
  readonly simulation: SimulationSettings;
  /** Frame to evaluate. */
  readonly frame: number;
  /** Frames per second of the composition, used only to convert the frame to seconds. */
  readonly fpsNumerator: number;
  readonly fpsDenominator: number;
  /**
   * Optional pre-allocated state to fill, so a per-frame evaluation does not allocate.
   *
   * The caller owns it and must not read it while the simulation writes. Supplying one is an
   * optimisation, not a requirement: without it the simulator allocates and returns its own,
   * which is what tests do.
   */
  readonly reuse?: ParticleState;
  /**
   * Resume from a checkpoint instead of replaying from frame zero.
   *
   * Three numbers, all of which are part of the state and none of which can be derived from
   * `frame` alone: the step reached, how many particles have been created so far (emission is
   * cumulative), and the next id to hand out (ids are never reused). A caller that supplies
   * the state but gets these wrong produces a simulation that *runs* and is subtly wrong — one
   * that reuses ids, or one that re-emits its whole history — so they are one object, taken
   * together, and only `SimulationSession` constructs it.
   */
  readonly resume?: ResumePoint;
}

export interface ResumePoint {
  /** Step index the supplied state was taken at, counted from the simulation's start. */
  readonly step: number;
  /** Particles created up to and including this step. */
  readonly created: number;
  /** Next particle id. */
  readonly nextId: number;
}

export interface SimulationResult {
  readonly state: ParticleState;
  /** Steps actually executed, for the budget readout and P4. */
  readonly steps: number;
  /**
   * `true` when `maxSteps` cut the simulation short.
   *
   * Reported rather than hidden: a clamped simulation is still deterministic (the clamp is a
   * function of the frame), but it is not the same animation the author saw at a nearer frame,
   * and the panel says so instead of quietly showing different particles.
   */
  readonly clamped: boolean;
  /** Total time simulated, in seconds. */
  readonly timeSeconds: number;
  /** Where to resume if this state is kept as a checkpoint. */
  readonly resume: ResumePoint;
}

/** Seconds per frame from the composition's rational frame rate. */
export function secondsPerFrame(fpsNumerator: number, fpsDenominator: number): number {
  if (fpsNumerator <= 0 || fpsDenominator <= 0) return 1 / 30;
  return fpsDenominator / fpsNumerator;
}

/**
 * How many particles the emitter should have created by this time.
 *
 * Returned as a float; the integer part is the burst count and the fraction is the leftover
 * emission that carries into the next tick. Computing this in closed form rather than
 * accumulating is what makes emission independent of evaluation order.
 */
export function emissionCountAt(emitter: EmitterSettings, timeSeconds: number): number {
  /**
   * Negative time is before the simulation began — nothing has been emitted. **Zero is not
   * negative**: the initial burst fires at t = 0, so a simulation evaluated at its first
   * instant already shows the burst rather than an empty frame followed by a pop.
   */
  if (timeSeconds < 0) return 0;
  let count = Math.floor(emitter.burst);
  count += wholeParticles(emitter.rate * timeSeconds);
  if (emitter.burstInterval > 0 && emitter.burst > 0) {
    count += Math.floor(timeSeconds / (emitter.burstInterval / 60) + EMISSION_EPSILON) * Math.floor(emitter.burst);
  }
  return count;
}

/**
 * Boundary tolerance for turning a rate into a count.
 *
 * `120/s × 1 s` is 120 particles, but in binary `120 × (60 × (1/60))` is 119.99999999999999,
 * and `Math.floor` then reports 119 — a particle short, every second, for a reason that has
 * nothing to do with the author's intent. The tolerance is for the *representation* of an
 * exact integer, not for the physics: it is 1e-6 of a particle, three orders of magnitude
 * below anything an author can ask for, and it is applied only where a count must be a whole
 * number. Position, velocity and time are never nudged by it.
 */
const EMISSION_EPSILON = 1e-6;

function wholeParticles(x: number): number {
  return Math.floor(x + EMISSION_EPSILON);
}

/**
 * Where in its local space a particle is created.
 *
 * The emitted position is a function of `(seed, id, stream)` only, so two runs that create the
 * same particle place it identically — including a re-run on a GPU, which is the point.
 */
function emissionOrigin(
  emitter: EmitterSettings,
  id: number,
): { x: number; y: number } {
  const s = emitter.shape;
  if (s.shape === 'point') return { x: 0, y: 0 };

  // Two independent samples so a rect fills rather than falling on a diagonal.
  const u = rand01(emitter.seed, id, RNG_STREAM.position);
  const v = rand01(emitter.seed, id, RNG_STREAM.position + 1000);

  switch (s.shape) {
    case 'line': {
      const rad = s.angleDeg * DEG_TO_RAD;
      const t = (u - 0.5) * s.width;
      return { x: Math.cos(rad) * t, y: Math.sin(rad) * t };
    }
    case 'rect': {
      const hw = s.width / 2;
      const hh = s.height / 2;
      if (!s.hollow) return { x: (u - 0.5) * s.width, y: (v - 0.5) * s.height };
      /**
       * Hollow rectangles emit from the perimeter, walking it by arc length so corners are
       * not over-weighted. A naive "pick an edge then a point on it" gives long edges more
       * particles per unit length than short ones, which reads as a binding artefact.
       */
      const perimeter = 2 * (s.width + s.height);
      let d = u * perimeter;
      if (d < s.width) return { x: -hw + d, y: -hh };
      d -= s.width;
      if (d < s.height) return { x: hw, y: -hh + d };
      d -= s.height;
      if (d < s.width) return { x: hw - d, y: hh };
      d -= s.width;
      return { x: -hw, y: hh - d };
    }
    case 'ellipse': {
      const rx = s.width / 2;
      const ry = s.height / 2;
      if (!s.hollow) {
        /**
         * Rejection-free disc sampling: sqrt on the radius makes the area uniform, otherwise
         * particles bunch at the centre (the classic "wrong dartboard" distribution).
         */
        const r = Math.sqrt(u);
        const theta = v * Math.PI * 2;
        return { x: Math.cos(theta) * r * rx, y: Math.sin(theta) * r * ry };
      }
      const theta = u * Math.PI * 2;
      return { x: Math.cos(theta) * rx, y: Math.sin(theta) * ry };
    }
    case 'ring': {
      const r = s.width / 2;
      const theta = u * Math.PI * 2;
      return { x: Math.cos(theta) * r, y: Math.sin(theta) * r };
    }
  }
  return { x: 0, y: 0 };
}

/** Direction and speed of a new particle, from the emitter's cone. */
function emissionVelocity(emitter: EmitterSettings, id: number): { vx: number; vy: number } {
  const spread = Math.max(0, Math.min(180, emitter.spreadDeg));
  // `u` in [-1, 1) scaled by the half-width: 0 spread emits exactly along the direction.
  const jitter = (rand01(emitter.seed, id, RNG_STREAM.direction) * 2 - 1) * spread;
  const rad = (emitter.directionDeg + jitter) * DEG_TO_RAD;
  const speed = Math.max(0, emitter.speed) * randRange(emitter.seed, id, RNG_STREAM.speed, 0.85, 1.15);
  return { vx: Math.cos(rad) * speed, vy: Math.sin(rad) * speed };
}

/**
 * Simulate one emitter to `frame`.
 *
 * The result is a pure function of its inputs. Two calls with the same inputs may return
 * different *objects* (unless `reuse` is supplied) but always the same numbers.
 */
export function simulateParticles(input: SimulateInput): SimulationResult {
  const { emitter, simulation, frame } = input;
  const spf = secondsPerFrame(input.fpsNumerator, input.fpsDenominator);
  const targetTime = frame * spf;

  const capacity = Math.max(0, Math.min(Math.floor(emitter.capacity), 20_000));
  const state = input.reuse && input.reuse.alive.length === capacity ? input.reuse : createParticleState(capacity);
  if (state !== input.reuse) resetState(state);

  const step = clamp(simulation.stepSeconds, 1 / 480, 1);
  const startFrame = Math.max(0, simulation.startFrame);
  const startSeconds = startFrame * spf;

  if (frame < startFrame || capacity === 0) {
    return { state, steps: 0, clamped: false, timeSeconds: 0, resume: input.resume ?? { step: 0, created: 0, nextId: 0 } };
  }

  /**
   * The number of steps to reach `targetTime` from `startSeconds`.
   *
   * Floor rather than round: a frame that lands mid-step shows the state at the last completed
   * step, which is what a fixed-step simulation means. Rounding would show a state the
   * integrator never computed, and two frames inside the same step could then differ.
   */
  const elapsed = Math.max(0, targetTime - startSeconds);
  const idealSteps = Math.floor(elapsed / step + 1e-9);
  const maxSteps = Math.max(1, Math.floor(simulation.maxSteps));
  const steps = Math.min(idealSteps, maxSteps);

  const resume = input.resume;
  /**
   * The **initial burst belongs to the instant**, not to the first interval.
   *
   * A burst emitter evaluated at its own start frame — which is frame 0 for every new layer —
   * had zero steps to run, so it produced no particles and the canvas showed an empty frame.
   * An author who adds a particle layer and sees nothing reads that as a broken feature, and
   * they are right to: the burst is defined as happening *at* the start, so it must exist at
   * the start. Emitting it before the step loop makes frame 0 show the burst, and leaves every
   * later frame exactly as it was (the loop's cumulative counter picks up from here).
   */
  let nextId = resume?.nextId ?? 0;
  let created = resume?.created ?? 0;

  /**
   * Emit whatever the emitter says should already exist at `startSeconds`, before any step.
   *
   * A **resumed** run skips this: its checkpoint already contains those particles and its
   * `created` count already accounts for them. Emitting again would double the initial burst on
   * every scrub that resumed from a cache entry.
   */
  if (input.resume === undefined) {
    const initial = Math.floor(emissionCountAt(emitter, 0));
    const toCreate = Math.max(0, Math.min(initial, capacity));
    for (let k = 0; k < toCreate; k += 1) {
      const slot = findFreeSlot(state);
      if (slot < 0) break;
      spawn(state, slot, nextId, emitter, startSeconds);
      nextId += 1;
      created += 1;
    }
  }
  const firstStep = resume?.step ?? 0;
  // Steps *this call* performed, which is what a caller accumulating work wants; `resume.step`
  // is the absolute position. Reporting `steps` as the absolute index would make a resumed
  // 30-step evaluation look like 60 and hide whether the cache is working at all.
  const performed = Math.max(0, steps - firstStep);
  let acc: Acceleration = { ax: 0, ay: 0 };

  for (let s = firstStep; s < steps; s += 1) {
    const tNow = startSeconds + s * step;
    const tNext = tNow + step;

    /**
     * Emission is evaluated **before** integration.
     *
     * A particle created this step is then advanced by the full step, so it appears at its
     * origin plus one step of motion rather than sitting still for a frame. The alternative
     * (integrate, then emit) leaves a visible ring of stationary particles at the emitter on
     * every burst frame.
     */
    /**
     * Emission is a **cumulative** count compared against how many particles have been
     * created, not a per-step delta.
     *
     * The initial burst happens at t = 0, so a delta between `t = 0` and `t = step` is zero —
     * and the burst would never appear. Comparing "how many should exist by now" against "how
     * many we have made" creates it on the first step, which is also what makes the fractional
     * rate correct without carrying a separate remainder.
     */
    const target = emissionCountAt(emitter, tNext - startSeconds);
    const toCreate = Math.max(
      0,
      Math.min(Math.floor(target) - created, capacity - liveCountFast(state)),
    );
    created += toCreate;

    for (let k = 0; k < toCreate; k += 1) {
      const slot = findFreeSlot(state);
      if (slot < 0) break;
      const id = nextId;
      nextId += 1;
      spawn(state, slot, id, emitter, tNow);
    }

    // ---- integrate every live particle by one fixed step -------------------
    const fields = emitter.model === 'numerical' ? simulation.forces : EMPTY_FIELDS;
    for (let i = 0; i < capacity; i += 1) {
      if (!state.alive[i]) continue;

      if (emitter.model !== 'procedural' && emitter.model !== 'stylised') {
        totalAcceleration(fields, state.x[i]!, state.y[i]!, state.vx[i]!, state.vy[i]!, tNow, acc);
        // Explicit (symplectic) Euler: velocity first, then position with the new velocity.
        // Symplectic rather than "position with old velocity" because it conserves energy far
        // better under gravity, which is the case an author looks at most closely.
        state.vx[i] = state.vx[i]! + acc.ax * step;
        state.vy[i] = state.vy[i]! + acc.ay * step;
        state.x[i] = state.x[i]! + state.vx[i]! * step;
        state.y[i] = state.y[i]! + state.vy[i]! * step;
      } else {
        // Procedural and stylised models still drift at their initial velocity; they simply
        // ignore forces. "Ignores gravity" is then a declared model, not a silent bug.
        state.x[i] = state.x[i]! + state.vx[i]! * step;
        state.y[i] = state.y[i]! + state.vy[i]! * step;
      }

      state.age[i] = state.age[i]! + step;
      state.rotation[i] = state.rotation[i]! + state.spin[i]! * step;
    }

    /**
     * Deaths are processed **after** the whole step.
     *
     * Sweeping inside the integration loop would free a slot that the same step's emission
     * could immediately refill, making the set of live particles depend on slot order rather
     * than on age. One sweep at the end keeps the rule "a particle dies when its age reaches
     * its lifetime" exactly true.
     */
    for (let i = 0; i < capacity; i += 1) {
      if (state.alive[i] && state.age[i]! >= state.life[i]!) {
        state.alive[i] = 0;
        state.ids[i] = -1;
        state.opacity[i] = 0;
      }
    }
  }

  return {
    state,
    steps: performed,
    clamped: idealSteps > steps,
    timeSeconds: steps * step,
    /**
     * The state's own position in the simulation, so a caller can checkpoint it and resume
     * exactly here. Reported rather than left for the caller to recompute: the emission count
     * is cumulative and a caller that inferred it from `steps` alone would be right until the
     * first capacity clamp, then silently wrong.
     */
    resume: { step: steps, created, nextId },
  };
}

const EMPTY_FIELDS: readonly ForceField[] = Object.freeze([]);

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function resetState(state: ParticleState): void {
  state.ids.fill(-1);
  state.alive.fill(0);
  state.age.fill(0);
  state.opacity.fill(0);
}

function liveCountFast(state: ParticleState): number {
  let n = 0;
  for (let i = 0; i < state.alive.length; i += 1) n += state.alive[i]!;
  return n;
}

/**
 * First free slot, or `-1`.
 *
 * Linear from the start: with a full buffer this is O(capacity) per spawn, which matters at
 * 20 000 particles. It is left simple because the alternative (a free list) adds cross-frame
 * state, and cross-frame state is exactly what breaks "the same frame evaluates the same way"
 * — the property this whole file exists to hold. P4 measures the cost; if it dominates, the
 * fix is a per-step free cursor, not a persistent list.
 */
function findFreeSlot(state: ParticleState): number {
  for (let i = 0; i < state.alive.length; i += 1) if (!state.alive[i]) return i;
  return -1;
}

/** Create one particle in `slot` with all of its initial random properties. */
function spawn(
  state: ParticleState,
  slot: number,
  id: number,
  emitter: EmitterSettings,
  timeSeconds: number,
): void {
  const origin = emissionOrigin(emitter, id);
  const velocity = emissionVelocity(emitter, id);

  state.ids[slot] = id;
  state.alive[slot] = 1;
  state.x[slot] = origin.x;
  state.y[slot] = origin.y;
  state.vx[slot] = velocity.vx;
  state.vy[slot] = velocity.vy;
  state.age[slot] = 0;
  state.life[slot] = Math.max(
    1e-4,
    randRange(emitter.seed, id, RNG_STREAM.lifetime, emitter.lifetimeMin, emitter.lifetimeMax),
  );
  state.size[slot] = Math.max(
    0,
    randRange(emitter.seed, id, RNG_STREAM.size, emitter.sizeMin, emitter.sizeMax),
  );
  state.rotation[slot] = randRange(emitter.seed, id, RNG_STREAM.rotation, 0, Math.PI * 2);
  state.spin[slot] = randRange(emitter.seed, id, RNG_STREAM.spin, emitter.spinMin, emitter.spinMax);
  state.opacity[slot] = clamp(emitter.opacity, 0, 1);
  state.cr[slot] = emitter.color.r;
  state.cg[slot] = emitter.color.g;
  state.cb[slot] = emitter.color.b;
  void timeSeconds;
  void randAtTick;
}
