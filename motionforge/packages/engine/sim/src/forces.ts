/**
 * Force-field evaluation.
 *
 * Every field answers one question for one particle: **what acceleration does this add?**
 * Position and velocity changes belong to the integrator. Keeping that split means a new
 * field is a new case in one switch and nothing else changes — no bounds checks, no lifetime
 * handling, no buffer knowledge.
 *
 * ## Order and determinism
 *
 * Fields are evaluated in the order they appear in the document and summed into one
 * acceleration vector. That order is fixed and the summation is therefore fixed; two runs
 * produce bit-identical output. Summing in a different order would change the last bits
 * (floating-point addition is not associative) and would break the byte-identical
 * reproducibility the CPU path guarantees.
 *
 * ## Units
 *
 * Distances are composition pixels, time is seconds, so a `strength` is px/s². Turbulence is
 * the exception: it is a *velocity* perturbation scaled per second, because a noise field
 * authored as acceleration feels like the particles are being punched rather than blown.
 */

import type { ForceField } from '@mf/doc';

const DEG_TO_RAD = Math.PI / 180;

export interface Acceleration {
  ax: number;
  ay: number;
}

/** Hard cap on any single field's contribution, so a mistyped strength cannot explode a sim. */
export const MAX_ACCELERATION = 200_000;

/**
 * Distance falloff for a bounded field.
 *
 * `clamp(1 − (d/r)^falloff, 0, 1)`. Choosing a shape rather than exposing a curve is
 * deliberate: a linear falloff and a squared falloff cover the useful range, and a free-form
 * curve would be one more thing that can disagree between the CPU and GPU kernels.
 */
function falloffAt(distance: number, radius: number, falloff: number): number {
  if (radius <= 0) return 1;
  if (distance >= radius) return 0;
  if (falloff <= 0) return 1;
  const t = distance / radius;
  return Math.max(0, 1 - Math.pow(t, falloff));
}

/**
 * Value noise, deterministic in (seed, x, y, t).
 *
 * A hash on the integer lattice with smoothstep interpolation. Chosen over gradient noise for
 * one reason: it is trivial to reproduce in WGSL, where the same hash and the same
 * interpolation produce the same numbers. A Perlin implementation would be twenty more lines
 * on each side and a parity test that fails for reasons nobody can read.
 */
function hashLattice(seed: number, ix: number, iy: number, it: number): number {
  let h = (seed | 0) ^ Math.imul(ix | 0, 0x9e3779b9);
  h = (h ^ Math.imul(iy | 0, 0x85ebca6b)) | 0;
  h = (h ^ Math.imul(it | 0, 0xc2b2ae35)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x27d4eb2d) | 0;
  h = (h ^ (h >>> 15)) | 0;
  return (h >>> 0) / 4294967296;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Value noise in `[-1, 1]` at 3D position (x, y, t). */
export function noise3(seed: number, x: number, y: number, t: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const it = Math.floor(t);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const ft = smooth(t - it);
  const c000 = hashLattice(seed, ix, iy, it);
  const c100 = hashLattice(seed, ix + 1, iy, it);
  const c010 = hashLattice(seed, ix, iy + 1, it);
  const c110 = hashLattice(seed, ix + 1, iy + 1, it);
  const c001 = hashLattice(seed, ix, iy, it + 1);
  const c101 = hashLattice(seed, ix + 1, iy, it + 1);
  const c011 = hashLattice(seed, ix, iy + 1, it + 1);
  const c111 = hashLattice(seed, ix + 1, iy + 1, it + 1);
  const x00 = c000 + (c100 - c000) * fx;
  const x10 = c010 + (c110 - c010) * fx;
  const x01 = c001 + (c101 - c001) * fx;
  const x11 = c011 + (c111 - c011) * fx;
  const y0 = x00 + (x10 - x00) * fy;
  const y1 = x01 + (x11 - x01) * fy;
  return (y0 + (y1 - y0) * ft) * 2 - 1;
}

/**
 * Add one field's acceleration to `out` at a particle's position and time.
 *
 * Pure: reads `field`, writes `out`. No allocation, no state, which is what lets the
 * integrator run it tens of thousands of times per frame without touching the heap.
 */
export function applyForceField(
  field: ForceField,
  px: number,
  py: number,
  vx: number,
  vy: number,
  timeSeconds: number,
  out: Acceleration,
): void {
  if (!field.enabled) return;
  const strength = clampAcceleration(field.strength);

  switch (field.kind) {
    case 'gravity':
    case 'directional': {
      /**
       * Gravity is a directional force whose direction is stored in degrees, and emitting
       * from "+y down" matches the IR's y-down convention. Both cases are identical
       * arithmetic; they differ only in what the panel calls them and what default angle is
       * chosen, which is why they share a branch.
       */
      const rad = field.directionDeg * DEG_TO_RAD;
      const f = falloffAt(Math.hypot(px - field.x, py - field.y), field.radius, field.falloff);
      if (f === 0) return;
      out.ax += Math.cos(rad) * strength * f;
      out.ay += Math.sin(rad) * strength * f;
      return;
    }
    case 'attract':
    case 'repel': {
      const dx = field.x - px;
      const dy = field.y - py;
      const d = Math.hypot(dx, dy);
      /**
       * A particle exactly at the centre gets no force rather than a NaN.
       *
       * Dividing by zero here is the most likely crash in a particle system — an attractor
       * placed at the emitter's origin hits it on the first frame — and `NaN` in the arrays
       * poisons every later frame for every particle that shared the buffer.
       */
      if (d < 1e-6) return;
      const f = falloffAt(d, field.radius, field.falloff);
      if (f === 0) return;
      const sign = field.kind === 'attract' ? 1 : -1;
      out.ax += (dx / d) * strength * f * sign;
      out.ay += (dy / d) * strength * f * sign;
      return;
    }
    case 'drag': {
      /**
       * Drag is a velocity term, not an acceleration: it removes a fraction of velocity per
       * second, which is why it needs `vx`/`vy`. Applied here rather than in the integrator
       * so the force list stays the single description of the forces.
       */
      const f = falloffAt(Math.hypot(px - field.x, py - field.y), field.radius, field.falloff);
      if (f === 0) return;
      const k = Math.max(0, field.linearDamping) * f;
      out.ax -= vx * k;
      out.ay -= vy * k;
      return;
    }
    case 'turbulence': {
      const f = falloffAt(Math.hypot(px - field.x, py - field.y), field.radius, field.falloff);
      if (f === 0) return;
      /**
       * Two decorrelated noise samples, one per axis, offset so the field is not separable.
       *
       * The result is a **velocity** perturbation (see the header): `strength` is px/s of
       * sideways drift at full amplitude, added to the acceleration as `(target − v) × k` so
       * it behaves like air pushing rather than an impulse.
       */
      const scale = field.frequency / 100;
      const t = timeSeconds * field.evolution;
      const nx = noise3(field.seed, px * scale, py * scale, t);
      const ny = noise3(field.seed ^ 0x5bf03635, px * scale + 31.7, py * scale - 17.3, t);
      const k = strength * f * 0.02;
      out.ax += (nx * strength - vx) * k * 1;
      out.ay += (ny * strength - vy) * k * 1;
      return;
    }
  }
}

function clampAcceleration(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(-MAX_ACCELERATION, Math.min(MAX_ACCELERATION, v));
}

/** Sum every enabled field's acceleration for one particle. */
export function totalAcceleration(
  fields: readonly ForceField[],
  px: number,
  py: number,
  vx: number,
  vy: number,
  timeSeconds: number,
  out: Acceleration,
): void {
  out.ax = 0;
  out.ay = 0;
  for (const field of fields) applyForceField(field, px, py, vx, vy, timeSeconds, out);
}
