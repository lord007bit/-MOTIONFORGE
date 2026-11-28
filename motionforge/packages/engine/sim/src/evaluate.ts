/**
 * Particle state → snapshot. The lifetime curves live here, on purpose.
 *
 * ## What "evaluating a particle" means
 *
 * A particle's *appearance* is a function of its normalised age: a fade-in over the first few
 * percent, a fade-out over the last, a size envelope. Those curves are authored per emitter
 * and are the same on both executors — so they are applied **once, here**, and the result is
 * what the renderer sees.
 *
 * If the renderer owned these curves, a GPU path (which has no `age01` in its readback unless
 * it deliberately wrote it) would need a different implementation of the same authoring
 * concept, and the two would drift. One curve implementation, one place.
 *
 * ## Why the fade is not `1 − age`
 *
 * A hard linear fade makes a particle visibly pop into existence at full size and pop out of
 * existence at zero alpha. Both ends read as bugs. The default curve fades in over the first
 * 8 % of life and out over the last 35 %, which is the shape most particle systems converge
 * on because it is what looks like "arriving and leaving".
 */

import type { EmitterSettings } from '@mf/doc';
import type { ParticleState } from './particles.js';
import type { ParticleSnapshot } from './snapshot.js';

/** Fade-in fraction of life. */
export const FADE_IN = 0.08;
/** Fade-out fraction of life. */
export const FADE_OUT = 0.35;

/**
 * Opacity multiplier for a normalised age.
 *
 * Exported because the kernel needs the same curve and the parity test compares against it —
 * one definition, two users, instead of two definitions that agree today.
 */
export function lifetimeOpacity(age01: number): number {
  if (age01 >= 1) return 0;
  if (age01 <= 0) {
    /**
     * A **brand-new particle is barely visible, not invisible.**
     *
     * Returning 0 here looked right on paper — "the fade starts at zero" — and it made a new
     * particle layer draw an empty first frame: the burst exists, its age is exactly 0, its
     * opacity is exactly 0, and `buildSnapshot` correctly skips fully transparent particles.
     * The author sees nothing and concludes the feature is broken.
     *
     * The floor is one frame's worth of the fade ramp (`1 / (FADE_IN · 60)` ≈ 0.21), so the
     * first frame shows the burst at low-but-real opacity and the ramp continues from there.
     * It is a *rendering* floor applied at the very start of life, not a change to the curve:
     * every other age is untouched, and the fade still reaches 0 at the end of life.
     */
    return 1 / (FADE_IN * 60);
  }
  if (age01 < FADE_IN) return age01 / FADE_IN;
  if (age01 > 1 - FADE_OUT) return (1 - age01) / FADE_OUT;
  return 1;
}

/**
 * Size multiplier for a normalised age.
 *
 * Grows slightly over life by default. Shrinking is the common "dust" look and growing is the
 * common "smoke" look; growth was chosen because it is the one that hides the fact that a
 * particle's silhouette is a quad — a shrinking particle ends as a dot, a growing one arrives
 * as one.
 */
export function lifetimeSize(age01: number): number {
  return 0.65 + 0.65 * Math.min(1, Math.max(0, age01));
}

export interface SnapshotBudget {
  /** Hard cap on emitted instances per frame, derived from the render budget. */
  readonly maxInstances: number;
}

/**
 * Build a snapshot from state.
 *
 * Dead slots are skipped, so the arrays are dense at the front and `count` is the boundary.
 * Dense output matters: the renderer can upload `0..count` as one buffer without a compaction
 * pass, and instance index == emitted index, which is what `instanceIndex` maps through.
 */
export function buildSnapshot(
  state: ParticleState,
  emitter: EmitterSettings,
  revision: number,
  budget: SnapshotBudget,
): ParticleSnapshot {
  const capacity = state.alive.length;
  // Allocating per frame is deliberate: the previous snapshot may still be referenced by a
  // render in flight, and reusing buffers here would tear an instance list mid-draw. The
  // allocation is one typed array per property, not one object per particle.
  const out = {
    ids: new Int32Array(capacity),
    x: new Float32Array(capacity),
    y: new Float32Array(capacity),
    size: new Float32Array(capacity),
    rotation: new Float32Array(capacity),
    opacity: new Float32Array(capacity),
    r: new Float32Array(capacity),
    g: new Float32Array(capacity),
    b: new Float32Array(capacity),
    age01: new Float32Array(capacity),
  };

  let n = 0;
  for (let i = 0; i < capacity && n < budget.maxInstances; i += 1) {
    if (!state.alive[i]) continue;
    const age = state.age[i]!;
    const life = state.life[i]!;
    const age01 = life > 0 ? Math.min(1, Math.max(0, age / life)) : 1;
    const fade = lifetimeOpacity(age01);
    if (fade <= 0) continue;

    out.ids[n] = state.ids[i]!;
    out.x[n] = state.x[i]!;
    out.y[n] = state.y[i]!;
    out.size[n] = state.size[i]! * lifetimeSize(age01);
    out.rotation[n] = state.rotation[i]!;
    out.opacity[n] = state.opacity[i]! * fade;
    out.r[n] = state.cr[i]!;
    out.g[n] = state.cg[i]!;
    out.b[n] = state.cb[i]!;
    out.age01[n] = age01;
    n += 1;
  }

  void emitter;
  return {
    ...out,
    count: n,
    capacity,
    revision,
  };
}
