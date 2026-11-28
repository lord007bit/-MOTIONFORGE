# Determinism policy

What the renderer promises to reproduce, what it does not, and why. Every number here is
measured, and each one names the test or evidence file that produced it.

This document exists because "deterministic" is used to mean at least four different things in
graphics code, and a project that does not say which one it means cannot tell a bug from a
platform difference. The policy is written **per subsystem**, because the answer genuinely
differs: a particle simulation and a blur pass do not have the same reproducibility story, and
pretending they do would force one of them to lie.

---

## 1. The four claims, defined

| Term | Meaning | Testable as |
|---|---|---|
| **Bit-identical** | The same inputs produce byte-equal output, every run, every machine with the same architecture. | `toEqual` on typed arrays |
| **Tolerance-bounded** | Outputs agree within a stated numeric bound, and the bound is derived from measurement, not chosen. | `abs(a − b) ≤ tolerance` |
| **Frame-independent** | The result for frame *N* does not depend on which frames were evaluated before it. | Evaluate out of order, compare |
| **Reproducible-looking** | No claim. Visual inspection only. | — |

The fourth row exists so that it can be *refused*. A subsystem claiming it would be claiming
nothing while sounding like a promise.

---

## 2. Summary

| Subsystem | Claim | Evidence |
|---|---|---|
| CPU particle simulation | **bit-identical** | `tests/unit/sim.test.ts` — two runs compared element by element |
| CPU particle simulation, out-of-order frames | **frame-independent** | `sim.test.ts` — backwards and interleaved request orders |
| Checkpoint cache | **bit-identical to cold replay** | `sim.test.ts` — cache vs. replay, every array |
| GPU particle kernel vs. CPU | **tolerance-bounded**, positions exact | `docs/evidence/stage8/parity.json` |
| Document save → load → save | **bit-identical** | `tests/unit/package.test.ts` |
| Stage 2 renderer, same device | **bit-identical** | `tests/unit/render-golden.test.ts` |
| Stage 2 renderer, CPU reference vs. GPU | **tolerance-bounded** | see §5, ADR-0002 |
| Text shaping | **bit-identical** (same font bytes) | `tests/evidence/p9-shaping.test.ts` |
| Export | **frame-independent** | export evaluates each frame once, in order |

---

## 3. The particle simulation

### 3.1 Why it can be bit-identical

Five properties, each enforced by construction rather than by hope:

1. **No wall clock.** Nothing in `@mf/sim` reads `Date.now`, `performance.now` or a frame delta.
   Time enters as `frame × secondsPerFrame`, and `secondsPerFrame` comes from the composition's
   rational frame rate. `sim.test.ts` → `"never consults the wall clock"` evaluates the same
   frame across a real 5 ms delay and compares.
2. **Fixed steps.** The step size is authored (`SimulationSettings.stepSeconds`), never derived
   from elapsed time. A machine running at 10 fps runs the same steps as one at 120 fps.
3. **Randomness keyed by identity.** Every random value is a hash of `(seed, particleId,
   stream)` — see `packages/engine/sim/src/rng.ts`. There is no running generator whose state
   depends on how many particles were created before. This is what makes frame-independent
   evaluation possible at all.
4. **Deterministic iteration.** Slots are scanned in index order; forces are summed in document
   order; deaths are swept after the whole step.
5. **`Float32Array` throughout.** Matching the GPU's storage width means the only remaining
   difference between the two executors is *operation order*, not precision.

### 3.2 The measured consequence

Two runs of the same emitter, seed, forces and frame produce **byte-identical** state. The test
compares every element of `x`, `y`, `vx`, `ids`, `life` and `alive`, not a digest.

### 3.3 What the checkpoint cache does and does not change

The cache (`packages/engine/sim/src/session.ts`) stores states produced by the pure path and
resumes from them. It changes **how much work is done**, never **what the answer is**: the test
`"produces byte-identical state to a cold replay"` compares nine frames, including frames on
either side of a checkpoint, element by element.

Measured effect on a 60-frame forward scrub at 20 000 particles: **6 749 ms → 355 ms (19×)**,
`docs/evidence/stage8/p4-session-cache.txt`.

### 3.4 Bounds

- `maxSteps` (default 1 200) caps the work one evaluation may do. Beyond it the result is
  **clamped** — still deterministic, and reported as `clamped: true` rather than silently
  differing from what a nearer frame showed.
- `capacity` is a hard ceiling. Emission stops when full; the oldest particles are **not**
  recycled, because recycling makes the live set depend on frame order.

---

## 4. CPU/GPU parity for the particle kernel

### 4.1 The measurement

`docs/evidence/stage8/parity.json`, produced by `tools/parity.mjs` against
`apps/motionforge/gpu-fixtures/particle-parity.ts`. Both executors advance the same initial
state through the same one-field integration (gravity, symplectic Euler) for the same number of
steps and are compared particle by particle.

| Particles | Steps | max &#124;Δy&#124; | max &#124;Δvy&#124; |
|---|---|---|---|
| 256 | 1 | 7.45e-9 | 4.77e-7 |
| 256 | 10 | 4.77e-7 | 3.82e-6 |
| 256 | 60 | **0** | 3.05e-5 |
| 256 | 300 | **0** | 1.22e-4 |
| 1024 | 300 | **0** | 1.22e-4 |
| 4096 | 300 | **0** | 1.22e-4 |

### 4.2 Reading these numbers honestly

- **Position agrees exactly** once the state has run for more than a few steps. That is not a
  trick: `y += vy·dt` at these magnitudes lands on the same `f32` in both runtimes, because both
  perform the identical sequence of IEEE-754 single-precision operations.
- **Velocity drifts by up to 1.2e-4 after 300 steps** (0.002 % of a 5 m/s velocity). The cause
  is accumulated `f32` addition order: the CPU accumulates in JavaScript doubles and stores to
  `f32` each step, the GPU accumulates in `f32` registers. This is the *only* mechanism that can
  produce a difference here, and it grows like √n — 300 steps is 5 √300 ≈ 87× the single-step
  error, which is what the table shows.
- The 5e-7 figure at one step is the resolution of `f32` near 5.0 (`2^-24 · 8 ≈ 4.8e-7`). It is
  **not** an integration error and is not reduced by a better kernel.

### 4.3 The tolerance this sets

`PARTICLE_POSITION_TOLERANCE = 0` (exact) and `PARTICLE_VELOCITY_TOLERANCE = 1e-3`, valid to
`PARITY_MEASURED_MAX_STEPS = 300` simulated steps — the longest run that was actually measured.
These come from the table above with roughly 8× headroom over the worst observed value, and they
are the numbers a future GPU executor must meet.

Both constants live in `packages/engine/sim/src/parity.ts` with `checkParity`, so a comparison
is judged by code rather than by whoever is reading the report. Three properties of that are
deliberate:

- **`checkParity` refuses runs longer than 300 steps** rather than extrapolating. The velocity
  residual grows as `√n`; asserting a bound at 3 000 steps would be claiming a measurement that
  was never made, and the function says `unverified` instead.
- **Position gets no tolerance at all.** It measured exactly 0 and it is the value the viewer
  sees; a tolerance there would let a transposed axis or a dropped step hide.
- **`sim.test.ts` pins the constants themselves**, so widening one to make a red test go green
  fails a test and has to be argued for in the diff.

An earlier revision of this section said "under 1 000 steps". That was never measured — the
sweep stopped at 300 — and the discrepancy between a document and its evidence is exactly the
kind of thing this policy exists to prevent.

**No epsilon may be added to make a failing comparison pass** — a failure beyond these bounds is
a defect in one of the two executors, and the correct response is to find which, not to widen
the bound.

### 4.4 What this measurement does *not* establish

The adapter that produced it is **SwiftShader** — a CPU implementation of WebGPU. It proves the
*kernel arithmetic* agrees with the reference. It says nothing about whether a physical GPU will
agree to the same bounds: a different GPU may use fused multiply-add, which changes rounding,
and the parity test would then need re-measuring on that hardware. That is an open item, stated
here rather than assumed away.

---

## 5. The renderer

The Stage 2 renderer's determinism story is unchanged by this stage and is recorded in
`docs/architecture/decisions/0002-renderer-separation.md`: identical input frames produce
identical draw lists and identical pixels **on the same device**, and the CPU reference
compositor agrees with the GPU path within the tolerance that ADR states.

Particles add one rule to it: the `ParticleNode` reaching the renderer is **finished data** —
positions, sizes, rotations and already-faded opacities. The renderer performs no simulation,
consults no clock, and cannot re-derive a fade. Both renderers consume the same node, which is
what makes their agreement about particles a question of rasterisation rather than of physics.

---

## 6. Documents and exports

- **Save → load → save is bit-identical.** `buildPackage` declares its one non-deterministic
  field (`createdAt`) and fixes everything else: entry order, ZIP timestamps, JSON key order.
  Two exports of an unchanged project differ only in that field.
- **Export is frame-independent.** The export path evaluates each frame once, in order, with
  `evaluationMode: 'final'`. Because the simulation is a pure function of (document, frame), the
  exported frame *N* is the same picture the preview showed at frame *N* — the thing that would
  be false if the simulation accumulated state across frames.
- **LOD is not in the file.** How many particles a view draws is derived from `EvaluationMode`
  at render time. A stored LOD would make the same project render differently for two people,
  and would make a preview-quality change dirty the document.

---

## 7. Rules for adding a subsystem

A new animated or generated subsystem must state which of §1's four claims it makes, and:

1. It reads **no wall clock**. Time enters as a frame number.
2. It keeps **no cross-frame mutable state** that a result depends on. A cache is allowed only
   if it can prove it is invisible (§3.3).
3. Any randomness is a **pure function of (seed, identity)**, not a running stream.
4. Any tolerance it needs is **measured and written down here**, with the test that produced it.
5. Its tests evaluate frames **out of order** and compare against in-order evaluation.
6. Any boundary it relies on is **proven to fail when violated**, not merely declared.
   A dependency rule whose violation has never been observed to fail may not be enforcing
   anything: in Stage 8, two of the three package-boundary rules could be broken in silence
   because the cruise config was missing the aliases that would have resolved the imports
   (`docs/evidence/stage8/boundary-enforcement.txt`). The same reasoning applies to a tolerance
   whose failure path has never been exercised, and to a "read-only" report line that no caller
   populates.
