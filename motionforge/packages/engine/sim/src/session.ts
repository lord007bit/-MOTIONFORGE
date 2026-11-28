/**
 * A reproducible simulation session: the simulator plus a **checkpoint cache**.
 *
 * ## The problem the P4 prototype exposed
 *
 * `simulateParticles` replays from frame zero on every call. That is what makes it pure — and
 * it is also, measured, ~85 ms at 20 000 particles for a one-second scrub. A preview that
 * evaluated every displayed frame would replay once per frame and grow quadratically over a
 * session. P4 made that visible; this file is the answer.
 *
 * ## Why a cache here does not break purity
 *
 * The contract that matters is **"the same frame evaluates to the same state, whatever was
 * asked for before"**. A checkpoint does not weaken it: the checkpoint is a state produced by
 * the pure path, tagged with the exact configuration that produced it and with its own
 * position in the run (`ResumePoint`). Three rules keep the guarantee:
 *
 * - Continuing from a checkpoint runs the same loop over the same values, so it produces
 *   bit-identical numbers to a cold replay. That is *asserted* — `sim.test.ts` compares
 *   checkpointed and cold results byte for byte at several frames.
 * - Any change to emitter, forces, step, start frame, frame rate or capacity invalidates every
 *   checkpoint (the fingerprint).
 * - A frame earlier than every checkpoint replays cold, because there is nothing to resume.
 *
 * So the cache changes **how much work is done**, never **what the answer is** — the only kind
 * of optimisation a deterministic system may have.
 *
 * ## Why checkpoints are sparse
 *
 * One per frame would be the whole history in memory (57 bytes × particles × frames). One
 * every `checkpointInterval` steps bounds a scrub's replay to that interval. The interval is an
 * option because the right value depends on particle count, and that is exactly what P4
 * measured: at 500 particles a long replay is cheaper than the bookkeeping; at 20 000 it is the
 * difference between a smooth scrub and a slideshow.
 */

import type { EmitterSettings, SimulationSettings } from '@mf/doc';
import type { ParticleState } from './particles.js';
import { createParticleState } from './particles.js';
import { secondsPerFrame, simulateParticles, type ResumePoint, type SimulationResult } from './simulate.js';

export interface SessionOptions {
  readonly emitter: EmitterSettings;
  readonly simulation: SimulationSettings;
  readonly fpsNumerator: number;
  readonly fpsDenominator: number;
  /** Steps between checkpoints. `0` disables the cache, which is what a cold-replay test wants. */
  readonly checkpointInterval?: number;
  /** Maximum checkpoints retained; the oldest are dropped first. */
  readonly maxCheckpoints?: number;
}

interface Checkpoint {
  readonly state: ParticleState;
  readonly resume: ResumePoint;
}

/**
 * A configuration fingerprint.
 *
 * Covers everything that changes the simulation's output. Built as a string because the
 * comparison must be exact and cheap: a structural diff of nested objects every frame would
 * cost more than the replay it is avoiding, and a deep-equality check that misses one field is
 * a stale cache — the one failure mode this whole design must not have.
 */
export function fingerprint(
  emitter: EmitterSettings,
  simulation: SimulationSettings,
  fpsNumerator: number,
  fpsDenominator: number,
): string {
  const forces = simulation.forces
    .map(
      (f) =>
        `${f.id}:${f.kind}:${f.enabled ? 1 : 0}:${f.strength}:${f.directionDeg}:${f.x}:${f.y}:${f.radius}:${f.falloff}:${f.frequency}:${f.evolution}:${f.seed}:${f.linearDamping}`,
    )
    .join(',');
  return [
    emitter.seed,
    emitter.model,
    emitter.rate,
    emitter.burst,
    emitter.burstInterval,
    emitter.speed,
    emitter.spreadDeg,
    emitter.directionDeg,
    emitter.lifetimeMin,
    emitter.lifetimeMax,
    emitter.sizeMin,
    emitter.sizeMax,
    emitter.spinMin,
    emitter.spinMax,
    emitter.capacity,
    emitter.opacity,
    emitter.color.r,
    emitter.color.g,
    emitter.color.b,
    emitter.shape.shape,
    emitter.shape.width,
    emitter.shape.height,
    emitter.shape.angleDeg,
    emitter.shape.hollow ? 1 : 0,
    simulation.stepSeconds,
    simulation.startFrame,
    simulation.maxSteps,
    fpsNumerator,
    fpsDenominator,
    forces,
  ].join('|');
}

export class SimulationSession {
  private options: SessionOptions;
  private revision = 0;
  private config: string;
  private checkpoints: Checkpoint[] = [];
  /** Steps performed since construction, for the budget readout and the report's numbers. */
  private stepsPerformed = 0;

  constructor(options: SessionOptions) {
    this.options = options;
    this.config = fingerprint(options.emitter, options.simulation, options.fpsNumerator, options.fpsDenominator);
  }

  /**
   * Change the configuration; every checkpoint is dropped when anything relevant changed.
   *
   * Returns whether the cache was invalidated, so a caller can decide to redraw. Always
   * invalidating would be correct but would also make the preview rebuild particles on every
   * keystroke of an unrelated field, which reads as a glitch.
   */
  configure(next: SessionOptions): boolean {
    const config = fingerprint(next.emitter, next.simulation, next.fpsNumerator, next.fpsDenominator);
    const previous = this.config;
    this.options = next;
    if (config === previous) return false;
    this.config = config;
    this.checkpoints = [];
    this.revision += 1;
    return true;
  }

  /** Bumped whenever the configuration changed, for render invalidation. */
  get revisionForRender(): number {
    return this.revision;
  }

  /** Total steps executed since construction. Used to show whether the cache is working. */
  get totalSteps(): number {
    return this.stepsPerformed;
  }

  /** Discard history, keeping the configuration. This is the panel's "reset". */
  reset(): void {
    this.checkpoints = [];
    this.stepsPerformed = 0;
    this.revision += 1;
  }

  /**
   * Evaluate a frame, continuing from the nearest checkpoint when possible.
   *
   * The result is identical to a cold replay of the same frame — asserted by test — and the
   * only observable difference is how long it took.
   */
  evaluate(frame: number): SimulationResult {
    const { emitter, simulation, fpsNumerator, fpsDenominator } = this.options;
    const targetStep = this.stepFor(frame);

    if (frame < Math.max(0, simulation.startFrame)) {
      const state = createParticleState(this.capacity());
      return { state, steps: 0, clamped: false, timeSeconds: 0, resume: { step: 0, created: 0, nextId: 0 } };
    }

    const nearest = this.nearestCheckpoint(targetStep);
    if (nearest === null) {
      const cold = simulateParticles({ emitter, simulation, frame, fpsNumerator, fpsDenominator });
      this.stepsPerformed += cold.steps;
      this.maybeCheckpoint(cold, targetStep);
      return cold;
    }

    if (nearest.resume.step >= targetStep) {
      // A checkpoint at or past the target: replay cold rather than trying to rewind. There is
      // no reverse integrator, and inventing one would be a second implementation of the
      // physics that could disagree with the first.
      const cold = simulateParticles({ emitter, simulation, frame, fpsNumerator, fpsDenominator });
      this.stepsPerformed += cold.steps;
      return cold;
    }

    /**
     * Resume: run the same simulator over the remaining steps.
     *
     * Two details, both of which the first version got wrong and a byte-comparison test caught:
     *
     * - **The frame passed is absolute**, not the remaining count. The simulator derives every
     *   emission instant from `frame × secondsPerFrame`, so a relative frame would restart the
     *   emitter's clock at the checkpoint and re-emit the whole history into the copied state.
     * - **`startFrame` is 0**, because the original configuration's start offset was already
     *   consumed reaching the checkpoint; carrying it would subtract it twice.
     *
     * `resume.step` then tells the loop where to begin, so the steps run are exactly the ones
     * between the checkpoint and the target — over the same absolute time the cold path uses.
     */
    const spf = secondsPerFrame(fpsNumerator, fpsDenominator);
    const step = Math.max(1 / 480, Math.min(1, simulation.stepSeconds));
    const reuse = createParticleState(this.capacity());
    copyState(nearest.state, reuse);

    const resumed = simulateParticles({
      emitter,
      simulation: { ...simulation, startFrame: 0 },
      frame: (targetStep * step) / spf,
      fpsNumerator,
      fpsDenominator,
      reuse,
      resume: nearest.resume,
    });
    this.stepsPerformed += resumed.steps;
    this.maybeCheckpoint(resumed, targetStep);
    return resumed;
  }

  /** The step index a frame evaluates to, using the same arithmetic as the simulator. */
  private stepFor(frame: number): number {
    const { simulation, fpsNumerator, fpsDenominator } = this.options;
    const spf = secondsPerFrame(fpsNumerator, fpsDenominator);
    const step = Math.max(1 / 480, Math.min(1, simulation.stepSeconds));
    const startSeconds = Math.max(0, simulation.startFrame) * spf;
    const elapsed = Math.max(0, frame * spf - startSeconds);
    return Math.min(
      Math.max(0, Math.floor(elapsed / step + 1e-9)),
      Math.max(1, Math.floor(simulation.maxSteps)),
    );
  }

  private capacity(): number {
    return Math.max(0, Math.min(Math.floor(this.options.emitter.capacity), 20_000));
  }

  private nearestCheckpoint(step: number): Checkpoint | null {
    let best: Checkpoint | null = null;
    for (const cp of this.checkpoints) {
      if (cp.resume.step <= step && (best === null || cp.resume.step > best.resume.step)) best = cp;
    }
    return best;
  }

  /**
   * Record a checkpoint, in **buckets**.
   *
   * The first version only kept states whose step was an exact multiple of the interval. The
   * preview asks for whatever frames the playhead lands on, so that condition almost never
   * held and the cache stayed empty — a cache that never caches. Storing the newest state per
   * `interval`-sized bucket instead means any forward scrub fills the buckets it passes
   * through, and a later scrub resumes from the closest one behind it.
   *
   * Within a bucket the latest state wins: continuing from a state 29 steps ahead of the
   * bucket's start is strictly better than continuing from the start, and both are valid
   * resume points.
   */
  private maybeCheckpoint(result: SimulationResult, targetStep: number): void {
    const interval = this.options.checkpointInterval ?? 0;
    if (interval <= 0 || result.clamped) return;
    const step = result.resume.step;
    if (step <= 0) return;

    const bucket = Math.floor(step / interval) * interval;
    const existing = this.checkpoints.findIndex((c) => Math.floor(c.resume.step / interval) * interval === bucket);
    if (existing >= 0) {
      // Keep the later state within the bucket; never regress.
      if (this.checkpoints[existing]!.resume.step >= step) return;
      this.checkpoints.splice(existing, 1);
    }

    const copy = createParticleState(this.capacity());
    copyState(result.state, copy);
    this.checkpoints.push({ state: copy, resume: result.resume });
    this.checkpoints.sort((a, b) => a.resume.step - b.resume.step);
    const max = Math.max(1, this.options.maxCheckpoints ?? 8);
    while (this.checkpoints.length > max) this.checkpoints.shift();
    void targetStep;
  }
}

function copyState(from: ParticleState, to: ParticleState): void {
  to.ids.set(from.ids);
  to.x.set(from.x);
  to.y.set(from.y);
  to.vx.set(from.vx);
  to.vy.set(from.vy);
  to.age.set(from.age);
  to.life.set(from.life);
  to.size.set(from.size);
  to.rotation.set(from.rotation);
  to.spin.set(from.spin);
  to.opacity.set(from.opacity);
  to.cr.set(from.cr);
  to.cg.set(from.cg);
  to.cb.set(from.cb);
  to.alive.set(from.alive);
}
