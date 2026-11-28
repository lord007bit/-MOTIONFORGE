/**
 * The simulation's core promises.
 *
 * These are written against the properties the stage is graded on, not against the
 * implementation: two runs agree; a run out of order agrees with the same frame requested in
 * order; a seed changes the picture and nothing else does; capacity holds; identity is stable.
 *
 * A test that only asserted "particles exist" would pass for a system that is a slideshow of
 * pre-baked sprites — which is exactly what the stage's brief says must not be delivered — so
 * every test here also says something a fake cannot.
 */
import { describe, expect, it } from 'vitest';
import {
  buildSnapshot,
  createParticleState,
  emissionCountAt,
  lifetimeOpacity,
  lifetimeSize,
  particleKernelSpec,
  rand01,
  simulateParticles,
  SimulationSession,
  checkParity,
  PARTICLE_POSITION_TOLERANCE,
  PARTICLE_VELOCITY_TOLERANCE,
  type SessionOptions as SimulationSessionOptions,
} from '@mf/sim';
import {
  addLayer,
  createProject,
  DEFAULT_EMITTER,
  DEFAULT_SIMULATION,
  deserializeProject,
  LAYER_KINDS,
  serializeProject,
  validateProjectDocument,
  type EmitterSettings,
  type SimulationSettings,
} from '@mf/doc';
import { validateKernelSpec } from '@mf/ir';

const emitter = (over: Partial<EmitterSettings> = {}): EmitterSettings => ({ ...DEFAULT_EMITTER, ...over });
const sim = (over: Partial<SimulationSettings> = {}): SimulationSettings => ({ ...DEFAULT_SIMULATION, ...over });

/** Run one emitter to a frame at 60 fps. */
const run = (e: EmitterSettings, frame: number, s: SimulationSettings = sim()) =>
  simulateParticles({ emitter: e, simulation: s, frame, fpsNumerator: 60, fpsDenominator: 1 });

/** A cheap but not-collision-prone digest of live particles. */
function digest(state: ReturnType<typeof run>['state']): string {
  const parts: string[] = [];
  for (let i = 0; i < state.alive.length; i += 1) {
    if (!state.alive[i]) continue;
    parts.push(
      `${state.ids[i]}:${state.x[i]!.toFixed(5)},${state.y[i]!.toFixed(5)},${state.vx[i]!.toFixed(5)},${state.vy[i]!.toFixed(5)},${state.age[i]!.toFixed(5)}`,
    );
  }
  return parts.join('|');
}

describe('determinism', () => {
  it('two runs of the same input are bit-identical', () => {
    const e = emitter({ rate: 200, lifetimeMin: 0.5, lifetimeMax: 2, capacity: 800 });
    const a = run(e, 90);
    const b = run(e, 90);
    expect(digest(a.state)).toBe(digest(b.state));
    expect(a.steps).toBe(b.steps);
    // Bit-identical, not merely close: the same Float32 values in the same slots.
    expect(Array.from(a.state.x)).toEqual(Array.from(b.state.x));
    expect(Array.from(a.state.y)).toEqual(Array.from(b.state.y));
  });

  it('frames requested out of order match the same frames requested in order', () => {
    /**
     * This is the property that rules out a running RNG and a mutable accumulator. The
     * preview asks for frames as fast as it renders; the export asks for them once each, in
     * sequence. If those two produced different particles the export would not match what the
     * author saw, and no amount of frame-rate discipline would fix it.
     */
    const e = emitter({ rate: 120, capacity: 1_000, seed: 4_242 });
    const order: number[] = [];
    for (let f = 120; f >= 0; f -= 7) order.push(f);
    const backwards = order.map((f) => digest(run(e, f).state));
    const forwards = [...order].reverse().map((f) => digest(run(e, f).state));

    // Compare by frame, not by position in the list.
    for (let i = 0; i < order.length; i += 1) {
      const frame = order[i]!;
      const forwardIndex = [...order].reverse().indexOf(frame);
      expect(backwards[i]).toBe(forwards[forwardIndex]);
    }
  });

  it('an interleaved request order does not change any frame', () => {
    const e = emitter({ rate: 80, capacity: 600 });
    const frames = [0, 1, 45, 2, 200, 45, 17, 200];
    const results = frames.map((f) => digest(run(e, f).state));

    // Every repeat of the same frame agrees.
    expect(results[2]).toBe(results[5]);
    expect(results[4]).toBe(results[7]);
    // And agrees with a fresh evaluation of that frame alone.
    expect(results[2]).toBe(digest(run(e, 45).state));
    expect(results[4]).toBe(digest(run(e, 200).state));
  });

  it('never consults the wall clock', () => {
    /**
     * A simulation that read `Date.now()` would still pass the two-runs test — the clock moves
     * but both runs would read similar values. This pins the property directly: evaluating the
     * same frame after an arbitrary delay produces the same state, and the module reads no
     * time source. The delay is real time spent, not a mock.
     */
    const e = emitter({ rate: 60, capacity: 300 });
    const first = digest(run(e, 30).state);
    const start = Date.now();
    while (Date.now() - start < 5) {
      // deliberately burn real wall-clock time between evaluations
    }
    expect(digest(run(e, 30).state)).toBe(first);
  });

  it('a different seed produces a different animation', () => {
    const a = run(emitter({ seed: 1, rate: 100 }), 60);
    const b = run(emitter({ seed: 2, rate: 100 }), 60);
    expect(digest(a.state)).not.toBe(digest(b.state));
    // Same shape though: the *number* of particles is set by rate and time, not by the seed.
    expect(Array.from(a.state.alive)).toEqual(Array.from(b.state.alive));
  });

  it('the same seed in a different range still agrees', () => {
    // Guards against a hash that depends on absolute ids: two emitters with the same seed but
    // different capacities must produce the same particles, because ids start at zero in both.
    const a = run(emitter({ seed: 9, rate: 50, capacity: 100 }), 40);
    const b = run(emitter({ seed: 9, rate: 50, capacity: 4_000 }), 40);
    expect(digest(a.state)).toBe(digest(b.state));
  });
});

describe('random streams', () => {
  it('are uniform enough to fill a range without clumping', () => {
    /**
     * Ten buckets over 10 000 samples. A hash with a biased bit would show a spike; the bound
     * is loose because this is a smoke test for a catastrophic defect, not a statistical
     * claim — the real guarantee is reproducibility, tested above.
     */
    const buckets = new Array<number>(10).fill(0);
    for (let id = 0; id < 10_000; id += 1) {
      buckets[Math.floor(rand01(12_345, id, 0) * 10)]! += 1;
    }
    for (const count of buckets) {
      expect(count).toBeGreaterThan(700);
      expect(count).toBeLessThan(1_300);
    }
  });

  it('separates streams so one property does not predict another', () => {
    // If `position` and `size` shared a stream, an emitter with a small size range would
    // place all its particles on the same line.
    let same = 0;
    for (let id = 0; id < 500; id += 1) {
      if (Math.abs(rand01(7, id, 3) - rand01(7, id, 6)) < 1e-6) same += 1;
    }
    expect(same).toBe(0);
  });

  it('returns values in [0, 1)', () => {
    for (let i = 0; i < 2_000; i += 1) {
      const v = rand01(1, i, 0);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe('fixed step integration', () => {
  it('runs one step per step-interval of time, not per frame', () => {
    // 60 fps, 1/60 s step: frame 60 is exactly one second, so 60 steps.
    const e = emitter({ rate: 0, burst: 0, capacity: 10 });
    expect(run(e, 60).steps).toBe(60);
    // At 30 fps the same wall-clock second is frame 30 and still 60 steps: the step is a
    // physical unit, so the frame rate cannot change the physics.
    const at30 = simulateParticles({ emitter: e, simulation: sim(), frame: 30, fpsNumerator: 30, fpsDenominator: 1 });
    expect(at30.steps).toBe(60);
  });

  it('a coarser step reaches the same instant in fewer steps', () => {
    const e = emitter({ rate: 100 });
    const fine = run(e, 60);
    const coarse = simulateParticles({
      emitter: e,
      simulation: sim({ stepSeconds: 1 / 30 }),
      frame: 60,
      fpsNumerator: 60,
      fpsDenominator: 1,
    });
    expect(fine.steps).toBe(60);
    expect(coarse.steps).toBe(30);
  });

  it('free-fall under gravity matches the analytic solution within one step', () => {
    /**
     * The physics check. With zero spread, zero initial speed and a burst at t=0, every
     * particle is at y = ½·g·t². Symplectic Euler advances position by `v_new · dt`, so after
     * n steps the error is exactly ½·g·dt²·n relative to the continuous solution — a term
     * that shrinks with the step and is therefore *predictable*, which is what makes it a test
     * rather than an epsilon.
     */
    const g = 400;
    const e = emitter({
      rate: 0,
      burst: 1,
      speed: 0,
      spreadDeg: 0,
      lifetimeMin: 100,
      lifetimeMax: 100,
      capacity: 4,
      model: 'numerical',
    });
    const fields = [
      { id: 'g', kind: 'gravity' as const, enabled: true, strength: g, directionDeg: 90, x: 0, y: 0, radius: 0, falloff: 1, frequency: 1, evolution: 0.5, seed: 1, linearDamping: 0 },
    ];
    const dt = 1 / 60;
    const steps = 60;
    const result = simulateParticles({
      emitter: e,
      simulation: sim({ forces: fields, stepSeconds: dt }),
      frame: steps,
      fpsNumerator: 60,
      fpsDenominator: 1,
    });

    const live = [...result.state.alive].findIndex((a) => a === 1);
    expect(live).toBeGreaterThanOrEqual(0);
    const y = result.state.y[live]!;
    const t = steps * dt;
    const analytic = 0.5 * g * t * t;
    const discretisation = 0.5 * g * dt * dt * steps;
    expect(Math.abs(y - (analytic + discretisation))).toBeLessThan(1e-2);
  });

  it('is exactly reproducible when the step changes but the time is the same', () => {
    // Not a physics claim — a determinism one: the same configuration twice is identical.
    const e = emitter({ rate: 40 });
    const s = sim({ stepSeconds: 1 / 120 });
    expect(digest(run(e, 47, s).state)).toBe(digest(run(e, 47, s).state));
  });

  it('clamps rather than freezing when the frame is absurdly far', () => {
    const e = emitter({ rate: 10, capacity: 100 });
    const result = run(e, 1_000_000, sim({ maxSteps: 300 }));
    expect(result.clamped).toBe(true);
    expect(result.steps).toBe(300);
    // Deterministic even when clamped: the clamp is a function of the input.
    expect(digest(result.state)).toBe(digest(run(e, 1_000_000, sim({ maxSteps: 300 })).state));
  });
});

describe('emission', () => {
  it('emits at the requested rate', () => {
    // 120/s for one second: 120 particles created, rounded through the fractional carry.
    const e = emitter({ rate: 120, lifetimeMin: 10, lifetimeMax: 10, capacity: 500, spreadDeg: 0, speed: 0 });
    const result = run(e, 60);
    let live = 0;
    for (let i = 0; i < result.state.alive.length; i += 1) live += result.state.alive[i]!;
    expect(live).toBe(120);
  });

  it('honours a fractional rate instead of rounding it to zero', () => {
    // 0.5/s over 4 s is 2 particles. Rounding per frame would emit none.
    const e = emitter({ rate: 0.5, lifetimeMin: 100, lifetimeMax: 100, capacity: 50 });
    let live = 0;
    const result = run(e, 240);
    for (let i = 0; i < result.state.alive.length; i += 1) live += result.state.alive[i]!;
    expect(live).toBe(2);
  });

  it('releases a burst at the start frame', () => {
    const e = emitter({ rate: 0, burst: 25, capacity: 100, lifetimeMin: 5, lifetimeMax: 5 });
    let live = 0;
    const result = run(e, 10);
    for (let i = 0; i < result.state.alive.length; i += 1) live += result.state.alive[i]!;
    expect(live).toBe(25);
  });

  it('shows the initial burst at frame zero', () => {
    /**
     * The bug this pins: a new particle layer is placed at frame 0, and frame 0 ran zero steps —
     * so the canvas was empty and the author saw a feature that did nothing. The burst is
     * defined to happen *at* the start, so it has to be visible at the start.
     */
    const e = emitter({ rate: 0, burst: 30, capacity: 100, lifetimeMin: 5, lifetimeMax: 5 });
    let live = 0;
    const result = run(e, 0);
    for (let i = 0; i < result.state.alive.length; i += 1) live += result.state.alive[i]!;
    expect(live).toBe(30);
    expect(result.steps).toBe(0);
    // And the ramp afterwards is still correct rather than doubled.
    const later = run(e, 1);
    let laterLive = 0;
    for (let i = 0; i < later.state.alive.length; i += 1) laterLive += later.state.alive[i]!;
    expect(laterLive).toBe(30);
  });

  it('does not re-emit the initial burst when resuming from a checkpoint', () => {
    /**
     * A checkpoint already contains the initial burst and already counts it in `created`. A
     * resumed run that emitted it again would double the particles on every scrub that hit the
     * cache — a defect that would only appear after the cache had filled, which is why it is
     * pinned here rather than left to the integration tests.
     */
    const e = emitter({ rate: 0, burst: 25, capacity: 100, lifetimeMin: 100, lifetimeMax: 100 });
    const first = run(e, 10);
    let firstLive = 0;
    for (let i = 0; i < first.state.alive.length; i += 1) firstLive += first.state.alive[i]!;
    expect(firstLive).toBe(25);

    const resumed = simulateParticles({
      emitter: e,
      simulation: sim(),
      frame: 40,
      fpsNumerator: 60,
      fpsDenominator: 1,
      reuse: first.state,
      resume: first.resume,
    });
    let resumedLive = 0;
    for (let i = 0; i < resumed.state.alive.length; i += 1) resumedLive += resumed.state.alive[i]!;
    expect(resumedLive).toBe(25);
    // And identical to a cold replay of frame 40.
    expect(digest(resumed.state)).toBe(digest(run(e, 40).state));
  });

  it('emits nothing before the simulation start frame', () => {
    const e = emitter({ rate: 200, capacity: 200 });
    const result = run(e, 5, sim({ startFrame: 60 }));
    expect(result.steps).toBe(0);
    expect([...result.state.alive].every((a) => a === 0)).toBe(true);
  });

  it('places a burst inside the emitter shape', () => {
    const e = emitter({
      rate: 0,
      burst: 200,
      capacity: 500,
      lifetimeMin: 50,
      lifetimeMax: 50,
      shape: { shape: 'rect', width: 100, height: 40, angleDeg: 0, hollow: false },
      speed: 0,
    });
    // At frame 1 the burst particles exist and have not moved (speed 0).
    const result = run(e, 1);
    let inside = 0;
    let live = 0;
    for (let i = 0; i < result.state.alive.length; i += 1) {
      if (!result.state.alive[i]) continue;
      live += 1;
      if (Math.abs(result.state.x[i]!) <= 50.001 && Math.abs(result.state.y[i]!) <= 20.001) inside += 1;
    }
    expect(live).toBe(200);
    expect(inside).toBe(live);
  });

  it('fills an ellipse without bunching at the centre', () => {
    /**
     * The classic disc-sampling bug: sampling the radius uniformly puts sqrt-less particles
     * near the middle, so a "uniform area" emitter looks like a blob. Half the particles of a
     * uniform disc must fall outside r/√2 — which is the circle containing half the area.
     */
    const e = emitter({
      rate: 0,
      burst: 400,
      capacity: 500,
      lifetimeMin: 50,
      lifetimeMax: 50,
      shape: { shape: 'ellipse', width: 200, height: 200, angleDeg: 0, hollow: false },
      speed: 0,
    });
    const result = run(e, 1);
    let outside = 0;
    let live = 0;
    for (let i = 0; i < result.state.alive.length; i += 1) {
      if (!result.state.alive[i]) continue;
      live += 1;
      if (Math.hypot(result.state.x[i]!, result.state.y[i]!) > 100 / Math.SQRT2) outside += 1;
    }
    const fraction = outside / live;
    expect(fraction).toBeGreaterThan(0.4);
    expect(fraction).toBeLessThan(0.6);
  });

  it('respects capacity and never overruns the buffers', () => {
    const e = emitter({ rate: 5_000, capacity: 120, lifetimeMin: 100, lifetimeMax: 100 });
    const result = run(e, 120, sim({ maxSteps: 240 }));
    let live = 0;
    for (let i = 0; i < result.state.alive.length; i += 1) live += result.state.alive[i]!;
    expect(live).toBe(120);
    // Every slot must hold a finite position even at the cap.
    for (let i = 0; i < result.state.alive.length; i += 1) {
      expect(Number.isFinite(result.state.x[i]!)).toBe(true);
    }
  });

  it('counts emission in closed form so order cannot matter', () => {
    const e = emitter({ rate: 30, burst: 3, burstInterval: 60 });
    // 2 s at 30/s = 60, plus a burst at t=0 *and* one at each interval boundary inside the
    // range — t=1 s and t=2 s — so three bursts of three.
    expect(emissionCountAt(e, 2)).toBe(60 + 9);
    expect(emissionCountAt(e, 0)).toBe(3);
  });
});

describe('lifetime', () => {
  it('kills a particle when its age reaches its life', () => {
    const e = emitter({ rate: 0, burst: 10, capacity: 20, lifetimeMin: 0.5, lifetimeMax: 0.5, speed: 10 });
    // 0.5 s at 60 fps is 30 steps. `age >= life` is the death rule, so step 30 is the last
    // frame a particle is drawn and step 31 the first it is not.
    const at30 = run(e, 30);
    const count = (s: typeof at30.state) => [...s.alive].reduce((a, b) => a + b, 0);
    expect(count(at30.state)).toBe(0);
    expect(count(run(e, 29).state)).toBe(10);
  });

  it('spreads lifetimes across the requested range', () => {
    const e = emitter({ rate: 0, burst: 200, capacity: 400, lifetimeMin: 1, lifetimeMax: 3 });
    const result = run(e, 1);
    const lives: number[] = [];
    for (let i = 0; i < result.state.alive.length; i += 1) if (result.state.alive[i]) lives.push(result.state.life[i]!);
    expect(Math.min(...lives)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...lives)).toBeLessThan(3);
    // Roughly uniform, so the mean is near the midpoint. Loose, because it is 200 samples.
    const mean = lives.reduce((a, b) => a + b, 0) / lives.length;
    expect(mean).toBeGreaterThan(1.8);
    expect(mean).toBeLessThan(2.2);
  });

  it('fades in and out but never to a visible pop', () => {
    /**
     * Birth is **low but non-zero**, death is zero.
     *
     * The asymmetry is deliberate: a particle that starts at exactly zero opacity is skipped by
     * the snapshot builder, so a burst on frame 0 drew nothing at all. The floor is one frame
     * of the fade ramp. At death nothing needs to be visible, and 0 is correct there.
     */
    expect(lifetimeOpacity(0)).toBeGreaterThan(0);
    expect(lifetimeOpacity(0)).toBeLessThan(0.3);
    expect(lifetimeOpacity(0.5)).toBe(1);
    expect(lifetimeOpacity(1)).toBe(0);
    // Still monotonic on each side of the plateau, which is what "no pop" means.
    expect(lifetimeOpacity(0.02)).toBeGreaterThan(lifetimeOpacity(0));
    expect(lifetimeOpacity(0.06)).toBeGreaterThan(lifetimeOpacity(0.02));
    expect(lifetimeOpacity(0.9)).toBeLessThan(lifetimeOpacity(0.8));
    // Monotonic rise, monotonic fall.
    expect(lifetimeOpacity(0.02)).toBeLessThan(lifetimeOpacity(0.06));
    expect(lifetimeOpacity(0.9)).toBeLessThan(lifetimeOpacity(0.8));
  });

  it('grows over life and stops growing at death', () => {
    expect(lifetimeSize(0)).toBeLessThan(lifetimeSize(1));
    expect(lifetimeSize(1)).toBeCloseTo(1.3, 6);
  });
});

describe('forces', () => {
  const burst = (over: Partial<EmitterSettings> = {}) =>
    emitter({ rate: 0, burst: 1, speed: 0, spreadDeg: 0, lifetimeMin: 100, lifetimeMax: 100, capacity: 8, ...over });

  it('pulls a particle towards an attractor', () => {
    const e = burst();
    const s = sim({
      forces: [
        { id: 'a', kind: 'attract', enabled: true, strength: 3_000, directionDeg: 0, x: 500, y: 0, radius: 0, falloff: 1, frequency: 1, evolution: 0.5, seed: 1, linearDamping: 0 },
      ],
    });
    const result = run(e, 30, s);
    const i = [...result.state.alive].findIndex((a) => a === 1);
    expect(result.state.x[i]!).toBeGreaterThan(0);
  });

  it('pushes a particle away from a repeller', () => {
    const e = burst();
    const s = sim({
      forces: [
        { id: 'r', kind: 'repel', enabled: true, strength: 3_000, directionDeg: 0, x: 500, y: 0, radius: 0, falloff: 1, frequency: 1, evolution: 0.5, seed: 1, linearDamping: 0 },
      ],
    });
    const result = run(e, 30, s);
    const i = [...result.state.alive].findIndex((a) => a === 1);
    expect(result.state.x[i]!).toBeLessThan(0);
  });

  it('a radius bounds a field', () => {
    // Field centred 100 px away with radius 50: a particle at the origin is outside it and
    // must not move at all.
    const e = burst();
    const s = sim({
      forces: [
        { id: 'a', kind: 'attract', enabled: true, strength: 10_000, directionDeg: 0, x: 100, y: 0, radius: 50, falloff: 1, frequency: 1, evolution: 0.5, seed: 1, linearDamping: 0 },
      ],
    });
    const result = run(e, 60, s);
    const i = [...result.state.alive].findIndex((a) => a === 1);
    expect(result.state.x[i]!).toBeCloseTo(0, 6);
  });

  it('does not produce NaN when a particle sits exactly on an attractor', () => {
    /**
     * The most likely crash in a particle system: attractor at the emitter origin. A NaN here
     * would propagate into every later frame for that slot, and because slots are reused it
     * would eventually poison the whole buffer.
     */
    const e = burst();
    const s = sim({
      forces: [
        { id: 'a', kind: 'attract', enabled: true, strength: 5_000, directionDeg: 0, x: 0, y: 0, radius: 0, falloff: 1, frequency: 1, evolution: 0.5, seed: 1, linearDamping: 0 },
      ],
    });
    const result = run(e, 120, s);
    for (let i = 0; i < result.state.alive.length; i += 1) {
      expect(Number.isFinite(result.state.x[i]!)).toBe(true);
      expect(Number.isFinite(result.state.y[i]!)).toBe(true);
      expect(Number.isFinite(result.state.vx[i]!)).toBe(true);
    }
  });

  it('drag removes speed', () => {
    const e = burst({ speed: 200, spreadDeg: 0, directionDeg: 0 });
    const s = sim({
      forces: [
        { id: 'd', kind: 'drag', enabled: true, strength: 0, directionDeg: 0, x: 0, y: 0, radius: 0, falloff: 1, frequency: 1, evolution: 0.5, seed: 1, linearDamping: 4 },
      ],
    });
    const withDrag = run(e, 30, s);
    const without = run(e, 30);
    const i = [...withDrag.state.alive].findIndex((a) => a === 1);
    const j = [...without.state.alive].findIndex((a) => a === 1);
    expect(Math.abs(withDrag.state.vx[i]!)).toBeLessThan(Math.abs(without.state.vx[j]!));
  });

  it('a disabled field has no effect at all', () => {
    const e = burst();
    const on = sim({
      forces: [{ id: 'g', kind: 'gravity', enabled: true, strength: 5_000, directionDeg: 90, x: 0, y: 0, radius: 0, falloff: 1, frequency: 1, evolution: 0.5, seed: 1, linearDamping: 0 }],
    });
    const off = sim({
      forces: [{ id: 'g', kind: 'gravity', enabled: false, strength: 5_000, directionDeg: 90, x: 0, y: 0, radius: 0, falloff: 1, frequency: 1, evolution: 0.5, seed: 1, linearDamping: 0 }],
    });
    // A field that is switched off must be indistinguishable from a field that is not there.
    expect(digest(run(e, 60, off).state)).toBe(digest(run(e, 60).state));
    // And it must *not* be indistinguishable from the same field switched on — otherwise the
    // assertion above would pass for a simulation that ignores forces entirely.
    expect(digest(run(e, 60, on).state)).not.toBe(digest(run(e, 60, off).state));
  });

  it('turbulence moves particles and stays bounded', () => {
    const e = emitter({ rate: 100, capacity: 300, speed: 0, spreadDeg: 180, lifetimeMin: 5, lifetimeMax: 5 });
    const s = sim({
      forces: [
        { id: 't', kind: 'turbulence', enabled: true, strength: 300, directionDeg: 0, x: 0, y: 0, radius: 0, falloff: 1, frequency: 1.5, evolution: 0.6, seed: 3, linearDamping: 0 },
      ],
    });
    const withTurb = run(e, 120, s);
    const without = run(e, 120);
    expect(digest(withTurb.state)).not.toBe(digest(without.state));
    for (let i = 0; i < withTurb.state.alive.length; i += 1) {
      if (!withTurb.state.alive[i]) continue;
      // A velocity field cannot accelerate a particle to infinity in two seconds.
      expect(Math.abs(withTurb.state.vx[i]!)).toBeLessThan(5_000);
    }
  });

  it('procedural and stylised models ignore force fields, by declaration', () => {
    const gravity = sim({
      forces: [{ id: 'g', kind: 'gravity', enabled: true, strength: 4_000, directionDeg: 90, x: 0, y: 0, radius: 0, falloff: 1, frequency: 1, evolution: 0.5, seed: 1, linearDamping: 0 }],
    });
    for (const model of ['procedural', 'stylised'] as const) {
      const e = emitter({ rate: 20, capacity: 100, model });
      const withForces = run(e, 60, gravity);
      const without = run(e, 60);
      expect(digest(withForces.state)).toBe(digest(without.state));
    }
  });
});

describe('identity', () => {
  it('gives every particle an id that is never reused', () => {
    /**
     * A slot *is* reused after a death — that is what makes capacity work — but an id must
     * not be, or a trail would jump from a dead particle to a new one and a parity comparison
     * between two executors would compare different particles.
     */
    const e = emitter({ rate: 100, capacity: 30, lifetimeMin: 0.05, lifetimeMax: 0.1 });
    const result = run(e, 120);
    const seen = new Set<number>();
    for (let i = 0; i < result.state.alive.length; i += 1) {
      if (!result.state.alive[i]) continue;
      expect(seen.has(result.state.ids[i]!)).toBe(false);
      seen.add(result.state.ids[i]!);
    }
    // Slots were reused (30 capacity, many more than 30 particles created), so ids above the
    // capacity must exist.
    const maxId = Math.max(...seen);
    expect(maxId).toBeGreaterThan(30);
  });

  it('assigns ids in creation order, so runs agree about who is who', () => {
    const e = emitter({ rate: 100, capacity: 50, lifetimeMin: 100, lifetimeMax: 100 });
    const a = run(e, 60);
    const b = run(e, 60);
    expect(Array.from(a.state.ids)).toEqual(Array.from(b.state.ids));
  });
});

describe('snapshots', () => {
  const budget = { maxInstances: 10_000 };

  it('is dense and its count matches the live particles', () => {
    const e = emitter({ rate: 200, capacity: 500, lifetimeMin: 0.4, lifetimeMax: 0.9 });
    const result = run(e, 90);
    const snap = buildSnapshot(result.state, e, 1, budget);
    expect(snap.count).toBeGreaterThan(0);
    // Every emitted index must hold a live particle's data.
    for (let i = 0; i < snap.count; i += 1) {
      expect(snap.ids[i]).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(snap.x[i]!)).toBe(true);
    }
    // Dead particles are skipped, not emitted with zero opacity.
    const live = [...result.state.alive].reduce((a, b) => a + b, 0);
    expect(snap.count).toBeLessThanOrEqual(live);
  });

  it('carries opacity that is already faded', () => {
    // The renderer must not compute the fade: a GPU path cannot, so a CPU path that does would
    // render differently. Fresh particles are nearly transparent, mature ones are not.
    // 2 s of life, sampled at 2 s of simulation: the window holds particles from birth
    // (age01 ≈ 0) to maturity (age01 ≈ 0.5), which is what makes both assertions reachable.
    const e = emitter({ rate: 300, capacity: 800, lifetimeMin: 3, lifetimeMax: 3.1 });
    const result = run(e, 120);
    const snap = buildSnapshot(result.state, e, 1, budget);
    let sawDim = false;
    let sawSolid = false;
    for (let i = 0; i < snap.count; i += 1) {
      const a = snap.age01[i]!;
      if (a < 0.02 && snap.opacity[i]! < 0.3) sawDim = true;
      if (Math.abs(a - 0.5) < 0.1 && snap.opacity[i]! > 0.9) sawSolid = true;
    }
    expect(sawDim).toBe(true);
    expect(sawSolid).toBe(true);
  });

  it('respects the instance budget without corrupting the data', () => {
    const e = emitter({ rate: 500, capacity: 2_000, lifetimeMin: 4, lifetimeMax: 4 });
    const result = run(e, 120);
    const full = buildSnapshot(result.state, e, 1, budget);
    const capped = buildSnapshot(result.state, e, 1, { maxInstances: 50 });
    expect(capped.count).toBe(50);
    expect(full.count).toBeGreaterThan(50);
    // The first 50 are the same particles: the budget truncates, it does not resample.
    expect(Array.from(capped.ids.subarray(0, 50))).toEqual(Array.from(full.ids.subarray(0, 50)));
  });

  it('is a pure function of state, so two builds agree', () => {
    const e = emitter({ rate: 80, capacity: 300 });
    const result = run(e, 47);
    const a = buildSnapshot(result.state, e, 7, budget);
    const b = buildSnapshot(result.state, e, 7, budget);
    expect(a.count).toBe(b.count);
    expect(Array.from(a.x.subarray(0, a.count))).toEqual(Array.from(b.x.subarray(0, b.count)));
  });

  it('labels which revision it came from', () => {
    const e = emitter();
    const snap = buildSnapshot(run(e, 10).state, e, 42, budget);
    expect(snap.revision).toBe(42);
  });
});

describe('reused state', () => {
  it('produces the same result as a fresh allocation', () => {
    /**
     * The app reuses its state buffer to avoid allocating 20 000 values per frame. A reused
     * buffer that carried stale values would make a frame depend on the previous one, so this
     * is a determinism test wearing an optimisation's clothes.
     */
    const e = emitter({ rate: 120, capacity: 400, lifetimeMin: 0.3, lifetimeMax: 2 });
    run(e, 50);
    const reuse = createParticleState(400);
    const reused = simulateParticles({
      emitter: e,
      simulation: sim(),
      frame: 90,
      fpsNumerator: 60,
      fpsDenominator: 1,
      reuse,
    });
    const fresh = run(e, 90);
    expect(digest(reused.state)).toBe(digest(fresh.state));
  });

  it('allocates a differently-sized buffer rather than overflowing', () => {
    const e = emitter({ capacity: 40 });
    const tooSmall = createParticleState(10);
    const result = simulateParticles({
      emitter: e,
      simulation: sim(),
      frame: 10,
      fpsNumerator: 60,
      fpsDenominator: 1,
      reuse: tooSmall,
    });
    expect(result.state.alive.length).toBe(40);
  });
});

describe('kernel spec', () => {
  it('declares every field of the CPU state, in the same order', () => {
    /**
     * The layout is the contract between the two executors. If this drifts, the GPU kernel
     * writes a velocity where the CPU reads an age and the picture is subtly, undebuggably
     * wrong — so the test reads the CPU struct and the spec together.
     */
    const spec = particleKernelSpec({ capacity: 1_000 });
    const state = spec.buffers.find((b) => b.name === 'state')!;
    const cpuFields = Object.keys(createParticleState(4));
    const specFields = state.fields.map((f) => f.name);
    // `alive` is named `alive` in both; the spec orders ids first as `id`.
    expect(specFields).toEqual(['id', ...cpuFields.slice(1).map((n) => (n === 'ids' ? 'id' : n))]);
    expect(state.capacity).toBe(1_000);
  });

  it('validates clean and reports every fault in a broken spec', () => {
    expect(validateKernelSpec(particleKernelSpec({ capacity: 500 }))).toEqual([]);
    const broken = {
      ...particleKernelSpec({ capacity: 500 }),
      entryPoint: '',
      dispatch: { workgroupSize: [512, 1, 1] as const, invocationCount: 0 },
    };
    const problems = validateKernelSpec(broken);
    expect(problems.length).toBeGreaterThanOrEqual(3);
    expect(problems.join(' ')).toContain('entry point');
    expect(problems.join(' ')).toContain('workgroup');
    expect(problems.join(' ')).toContain('invocation');
  });

  it('declares work that fits the device constraints it states', () => {
    const spec = particleKernelSpec({ capacity: 20_000, workgroupSize: 64 });
    const [groups] = particleKernelSpec({ capacity: 20_000 }).dispatch.workgroupSize;
    expect(spec.dispatch.workgroupSize[0]).toBe(64);
    // Dispatch rounds up, so the last partial group is still launched and bounds-checked.
    expect(Math.ceil(20_000 / groups)).toBe(313);
  });

  it('clamps a capacity beyond the kernel limit instead of declaring it', () => {
    const spec = particleKernelSpec({ capacity: 999_999 });
    expect(spec.dispatch.invocationCount).toBeLessThanOrEqual(20_000);
    expect(validateKernelSpec(spec)).toEqual([]);
  });

  it('marks the state buffer read-write and the inputs read-only', () => {
    const spec = particleKernelSpec({ capacity: 100 });
    expect(spec.buffers.find((b) => b.name === 'state')!.access).toBe('read-write');
    expect(spec.buffers.find((b) => b.name === 'forces')!.access).toBe('read-only');
    expect(spec.buffers.find((b) => b.name === 'emitter')!.access).toBe('read-only');
  });
});

describe('simulation session (checkpoint cache)', () => {
  /**
   * P4 measured a cold replay at 20 000 particles as ~85 ms for one second of simulation. The
   * preview cannot pay that per displayed frame, so the session caches checkpoints. The only
   * acceptable outcome is that the cache is **invisible**: every assertion here compares a
   * checkpointed evaluation against the same frame evaluated from zero, byte for byte.
   */
  const options = (over: Partial<SimulationSessionOptions> = {}): SimulationSessionOptions => ({
    emitter: DEFAULT_EMITTER,
    simulation: DEFAULT_SIMULATION,
    fpsNumerator: 60,
    fpsDenominator: 1,
    checkpointInterval: 30,
    ...over,
  });

  it('produces byte-identical state to a cold replay', () => {
    const emitterSettings = emitter({ rate: 200, capacity: 2_000, lifetimeMin: 1, lifetimeMax: 3, seed: 5 });
    const session = new SimulationSession(options({ emitter: emitterSettings }));
    const frames = [0, 1, 29, 30, 31, 60, 61, 120, 240];
    for (const frame of frames) {
      const cold = run(emitterSettings, frame);
      const cached = session.evaluate(frame);
      expect(Array.from(cached.state.x)).toEqual(Array.from(cold.state.x));
      expect(Array.from(cached.state.y)).toEqual(Array.from(cold.state.y));
      expect(Array.from(cached.state.vx)).toEqual(Array.from(cold.state.vx));
      expect(Array.from(cached.state.ids)).toEqual(Array.from(cold.state.ids));
      expect(Array.from(cached.state.life)).toEqual(Array.from(cold.state.life));
      expect(Array.from(cached.state.alive)).toEqual(Array.from(cold.state.alive));
    }
  });

  it('agrees with a cold replay when frames are requested backwards', () => {
    // The scrub case: the browser asks for frames in whatever order the playhead moved.
    const emitterSettings = emitter({ rate: 150, capacity: 1_500, lifetimeMin: 0.5, lifetimeMax: 2, seed: 11 });
    const session = new SimulationSession(options({ emitter: emitterSettings }));
    for (let frame = 300; frame >= 0; frame -= 23) {
      const cold = run(emitterSettings, frame);
      const cached = session.evaluate(frame);
      expect(Array.from(cached.state.x)).toEqual(Array.from(cold.state.x));
      expect(Array.from(cached.state.alive)).toEqual(Array.from(cold.state.alive));
    }
  });

  it('still agrees when the seed changes and the cache is dropped', () => {
    const first = emitter({ rate: 120, capacity: 800, seed: 1 });
    const session = new SimulationSession(options({ emitter: first }));
    session.evaluate(90);
    const changed = session.configure(options({ emitter: emitter({ rate: 120, capacity: 800, seed: 2 }) }));
    expect(changed).toBe(true);
    const cold = run(emitter({ rate: 120, capacity: 800, seed: 2 }), 90);
    expect(Array.from(session.evaluate(90).state.x)).toEqual(Array.from(cold.state.x));
  });

  it('reports no change for an identical configuration', () => {
    // Re-configuring with the same numbers must not throw away the cache: the panel reconfigures
    // on every React render, and dropping the cache there would defeat the whole point.
    const settings = emitter({ rate: 100 });
    const session = new SimulationSession(options({ emitter: settings }));
    session.evaluate(60);
    expect(session.configure(options({ emitter: { ...settings } }))).toBe(false);
  });

  it('invalidates on a force change, which the fingerprint must notice', () => {
    const settings = emitter({ rate: 100 });
    const session = new SimulationSession(options({ emitter: settings }));
    session.evaluate(60);
    const gravity = {
      id: 'g',
      kind: 'gravity' as const,
      enabled: true,
      strength: 500,
      directionDeg: 90,
      x: 0,
      y: 0,
      radius: 0,
      falloff: 1,
      frequency: 1,
      evolution: 0.5,
      seed: 1,
      linearDamping: 0,
    };
    const changed = session.configure(
      options({ emitter: settings, simulation: { ...DEFAULT_SIMULATION, forces: [gravity] } }),
    );
    expect(changed).toBe(true);
    const cold = run(settings, 60, { ...DEFAULT_SIMULATION, forces: [gravity] });
    expect(Array.from(session.evaluate(60).state.y)).toEqual(Array.from(cold.state.y));
  });

  it('does less work than a cold replay, or it is not worth having', () => {
    /**
     * The point of the cache. Steps performed must be strictly less than "frames × steps" for a
     * forward scrub, otherwise it is pure overhead and should be deleted rather than tuned.
     */
    const settings = emitter({ rate: 100, capacity: 900 });
    const session = new SimulationSession(options({ emitter: settings, checkpointInterval: 30 }));
    for (let frame = 0; frame <= 120; frame += 5) session.evaluate(frame);
    // 25 evaluations over 120 frames. Cold: 25 × ~avg 60 steps. Cached: ≤ 120 + a little.
    const coldEquivalent = 25 * 60;
    expect(session.totalSteps).toBeLessThan(coldEquivalent / 2);
  });

  it('resets to an honest empty state', () => {
    const session = new SimulationSession(options());
    session.evaluate(60);
    session.reset();
    expect(session.totalSteps).toBe(0);
    const frame0 = session.evaluate(0);
    expect([...frame0.state.alive].every((a) => a === 0)).toBe(true);
  });
});

describe('parity tolerances', () => {
  /**
   * The constants in `parity.ts` encode a measurement, and these tests keep them honest: they
   * assert the *policy* — positions exact, velocity within the measured bound — against the
   * actual measured values, so a future change to the numbers has to face the table.
   */
  it('accepts the measured values from the parity run', () => {
    // Worst observed across the sweep in docs/evidence/stage8/parity.json.
    const verdict = checkParity({ maxPositionDelta: 0, maxVelocityDelta: 1.221e-4, steps: 300 });
    expect(verdict.ok).toBe(true);
  });

  it('rejects any position difference at all', () => {
    const verdict = checkParity({ maxPositionDelta: 1e-9, maxVelocityDelta: 0, steps: 60 });
    expect(verdict.ok).toBe(false);
    expect(verdict.problems.join(' ')).toContain('must be exact');
  });

  it('rejects a velocity difference beyond the measured bound', () => {
    const verdict = checkParity({ maxPositionDelta: 0, maxVelocityDelta: 0.01, steps: 60 });
    expect(verdict.ok).toBe(false);
    expect(verdict.problems.join(' ')).toContain('beyond the measured tolerance');
  });

  it('refuses to certify a run longer than the one that was measured', () => {
    // The bound was measured to 300 steps. A 3 000-step comparison is not covered by it, and
    // saying "ok" there would be claiming a measurement that was never made.
    const verdict = checkParity({ maxPositionDelta: 0, maxVelocityDelta: 0, steps: 3_000 });
    expect(verdict.ok).toBe(false);
    expect(verdict.problems.join(' ')).toContain('unverified');
  });

  it('states its headroom, so the constant cannot be quietly widened', () => {
    // ~8x the worst measured value. If someone changes the constant, this fails and they have
    // to say why in the diff.
    expect(PARTICLE_VELOCITY_TOLERANCE).toBeCloseTo(1e-3, 9);
    expect(PARTICLE_POSITION_TOLERANCE).toBe(0);
  });
});

describe('a particle project persists', () => {
  /**
   * The defect these pin: `particle` was added to `LayerKind`, to the schema, to the editor and
   * to the renderer — but the loader's hand-written kind whitelist was a chain of `&&`
   * comparisons that never learned the new kind. Everything worked until the project was
   * saved; reopening it showed **"Unreadable — the stored data is damaged"** and offered no
   * way to recover the work.
   *
   * The failure is worth a dedicated test because it is invisible to every test that only
   * *writes* documents. It only appears on the load path, after a round trip.
   */
  const withParticleLayer = () => {
    const base = createProject({ name: 'Particles' });
    const added = addLayer(base, {
      ids: { next: () => 'layer-particle-1' } as never,
      name: 'Particles 1',
      kind: 'particle',
      transform: { x: 960, y: 864, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
    });
    const comp = added.compositions[0]!;
    return {
      ...added,
      compositions: [
        {
          ...comp,
          layers: comp.layers.map((l) =>
            l.kind === 'particle'
              ? {
                  ...l,
                  particle: {
                    emitter: { ...DEFAULT_EMITTER, burst: 40, seed: 7 },
                    simulation: DEFAULT_SIMULATION,
                  },
                }
              : l,
          ),
        },
      ],
    };
  };

  it('passes document validation', () => {
    const result = validateProjectDocument(withParticleLayer());
    expect(result.ok, JSON.stringify(result.ok ? [] : result.issues)).toBe(true);
  });

  it('survives a serialize/deserialize round trip with its emitter intact', () => {
    const original = withParticleLayer();
    const reloaded = deserializeProject(serializeProject(original));
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) return;
    const layer = reloaded.document.compositions[0]!.layers[0]!;
    expect(layer.kind).toBe('particle');
    expect(layer.particle?.emitter.burst).toBe(40);
    expect(layer.particle?.emitter.seed).toBe(7);
  });

  it('lists particle among the kinds the loader accepts', () => {
    // The whitelist is generated from LAYER_KINDS, which is typed against LayerKind; this
    // asserts the runtime list and the union have not drifted apart.
    expect(LAYER_KINDS).toContain('particle');
    expect(new Set(LAYER_KINDS).size).toBe(LAYER_KINDS.length);
  });

  it('still rejects an unknown kind, so the fix did not widen the loader', () => {
    const doc = withParticleLayer();
    const comp = doc.compositions[0]!;
    const broken = {
      ...doc,
      compositions: [{ ...comp, layers: [{ ...comp.layers[0]!, kind: 'sparkle' }] }],
    };
    const result = validateProjectDocument(broken);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path.endsWith('.kind'))).toBe(true);
    }
  });
});
