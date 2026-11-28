# Stage 8 — Simulation

> **Retrospective note (added 2026-11-02, Correction Stage 2).** This report was written before
> the acceptance rubric was applied to any stage. Its status line means "the stage's own gate
> checklist had a passing test for each item", not "the feature is user-visible and correct".
> Passes retrospectively (97 functional / 89 visual). The claim "GPU-accelerated" is **not** counted in that score: the shipped path is CPU and the GPU kernel has no production call site.
>
> See `docs/STAGE_REPORTS_RETROSPECTIVE.md` and `docs/audit/ACCEPTANCE_SCORECARD.md`. **The report
> body below is unedited.**


**Status:** complete, with two limitations stated rather than absorbed (§10). S8 gate checklist
at §12.
**Date:** 2026-10-31
**Scope:** a real deterministic particle system — emitters, forces, lifetimes, fixed-step
integration, seeded randomness, CPU-authoritative snapshots — with the four-way package split,
the kernel spec carried as IR data, P4 before any GPU commitment, and authoring in the UI.

---

## 1. What "not a collection of animated sprites" means here

The brief's rejection of "a collection of animated sprites presented as a particle engine" is
a claim about *where the truth lives*. In this implementation a particle is a row in a
structure-of-arrays record — position, velocity, age, lifetime, size, rotation, spin, opacity,
colour, stable id — advanced by a fixed-step integrator under forces the author authored.
(Acceleration is *not* stored: `totalAcceleration` recomputes it from the force fields each
step into a scratch record, so a change to a force cannot leave a stale sum behind.) Nothing draws unless the simulation produced it, and the same frame number produces
the same `ParticleSnapshot` on any machine, in any order, with no clock involved.

The four tests of that claim, and where each is proven:

| Claim | Test |
|---|---|
| Same frame → identical snapshot, always | `tests/unit/sim.test.ts` (determinism, frame independence, out-of-order evaluation) |
| Randomness is seeded and repeatable | `sim.test.ts` (seed repeatability, stream independence) |
| Forces are integrated, not decorated | `sim.test.ts` (each force kind, ordering, falloff) |
| The picture follows the state, not a loop counter | `tools/probe-particles5.mjs` + `tests/unit/particle-render.test.ts` |

---

## 2. Architecture and ownership

```
  document (SIM_LIMITS, emitter + simulation settings)
        │
        ▼
  @mf/sim  ────────────────────────────────  pure, no device, no renderer
   particles.ts  SoA model, stable ids, capacity
   rng.ts        counter-based seeded streams
   forces.ts     force semantics + evaluation order
   simulate.ts   fixed-step integrator, burst/rate emission, checkpoint resume
   snapshot.ts   state → ParticleSnapshot (draw list, identity-preserving)
   evaluate.ts   opacity/lifetime curves, mode-independent state
   kernel-spec.ts  authors ComputeKernelSpec as *data*
   session.ts    checkpoint cache for scrubbing
        │                                   │
        │ CPU snapshot                      │ ComputeKernelSpec (data only)
        ▼                                   ▼
  @mf/eval  buildParticleNode          @mf/ir  kernel.ts  (validation, dispatch math)
        │                                   │
        ▼                                   ▼
  @mf/render (scheduling)             @mf/gpu (device, pooling, dispatch)
        │
        ▼
  reference compositor / GPU rasteriser
```

**Ownership rules, and how they are enforced** — `tools/dependency-cruiser.cjs`:

| Rule | Meaning | Verified by |
|---|---|---|
| `sim-has-no-device` | `@mf/sim` imports no GPU, DOM or device package | rule + a deliberately violating import |
| `gpu-does-not-know-about-particles` | `@mf/gpu` imports no `@mf/sim` | rule + injected import |
| `render-does-not-know-about-particles` | `@mf/render` never re-derives physics | rule + injected import |

Each prohibition was tested by writing a violating import and confirming
`npm run lint:layers` fails, then removing it (`docs/evidence/stage8/boundary-enforcement.txt`).
The current run: **186 modules, 330 dependencies cruised, 0 violations**.

**That test found a real problem, and it matters for reading every gate in this report.** The
first two injections *passed* — no failure — because `tsconfig.cruise.json` declared only
**12 of the 27 aliases**, so `@mf/sim`, `@mf/anim`, `@mf/text`, `@mf/render-ref` and the
`@mf/project-store/*` subpaths were unresolvable, and dependency-cruiser skips unresolvable
edges when matching a rule's `to` path. `gpu-does-not-know-about-particles` and
`render-does-not-know-about-particles` could therefore be violated in silence. Three parts of
the fix: the cruise config now carries the complete alias list; a new
`no-unresolved-workspace-alias` rule fails the run on any unresolvable `@mf/*` import; and
deleting an alias again now reports three violations instead of none.

To be precise about the consequence: the *tree* was never wrong — the three previously
invisible edges (`evaluate.ts` → `@mf/anim`, `@mf/sim`, `@mf/text`) are all legal — but the
*guard* was partly decorative, and this is stated rather than quietly repaired.

**`@mf/eval` cannot tell the executors apart.** It consumes `ParticleSnapshot`; whether those
rows came from the CPU integrator or a GPU dispatch is invisible to it. That is what lets the
parity harness compare the two without the renderer participating.

Rationale and rejected alternatives: `docs/architecture/decisions/0004-simulation-split-and-determinism.md`.

---

## 3. P4 — measured before committing to GPU

`docs/evidence/stage8/p4-probe.json`, `p4-swiftshader.txt`, **`p4-reproducibility.txt`**
(three independent runs of the same driver, reported as min..max).

**The adapter is `google/swiftshader` with `isFallback: true`.** SwiftShader is a *software*
implementation of WebGPU: it executes on the CPU. Every number below describes this machine's
software rasteriser and **is not physical GPU performance**. It is reported because the brief
asked for the measurement before any GPU commitment, and the honest result of a software
adapter is still informative — it is a lower bound on what a real adapter would show for the
dispatch, and it says nothing at all about a real adapter's throughput.

Milliseconds per **second of simulated time**, capacity vs cost. The table is one run; the
reproducibility file carries the range across three, and §3.1 explains what is stable in it.

| capacity | CPU full | CPU integrate | CPU snapshot | GPU dispatch | GPU readback | like-for-like | full path | state KB |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 500 | 2.90 | 2.00 | 0.10 | 2.90 | 2.40 | **+3.30** | +2.30 | 28 |
| 2 000 | 9.30 | 7.80 | 0.20 | 5.10 | 2.60 | −0.10 | −1.80 | 111 |
| 5 000 | 21.60 | 21.10 | 0.30 | 8.00 | 2.60 | −10.50 | −11.30 | 278 |
| 10 000 | 42.00 | 40.30 | 0.60 | 14.80 | 3.00 | −22.50 | −24.80 | 557 |
| 20 000 | 86.40 | 84.70 | 1.10 | 28.00 | 3.50 | −53.20 | −56.00 | 1 113 |

Reading it:

- **CPU wins at 500 particles** and is not worth displacing (+1.2 to +3.4 ms for GPU across
  runs).
- **Readback dominates the GPU path at small sizes** — 2.5–3.5 ms per frame from 2 000 particles
  up, essentially flat in capacity (one run measured an unexplained 0.3 ms at 500, so the claim
  is bounded rather than universal), which is why the like-for-like column is worse than the
  dispatch column at low capacity. The design consequence: **leave state resident on the GPU across frames**; a
  dispatch-then-readback design pays the toll every frame.
- **State memory is linear and modest**: 1.1 MB at 20 000 particles, so capacity is bounded by
  arithmetic and not by memory on any plausible machine.

### 3.1 What three runs agree on, and what they do not

`p4-reproducibility.txt`.

**Stable:** GPU like-for-like is ahead by 8.0–10.8 ms at 5 000, 19.6–22.5 ms at 10 000 and
50.1–53.2 ms at 20 000 — no run disagrees about the sign. CPU is ahead at 500 in every run.
State memory is exactly reproducible (28 KB → 1 113 KB).

**Not settled — capacity 2 000.** Like-for-like ranges from **−3.80 to +0.20 ms**: the sign
flips between runs. The crossing is therefore *somewhere around 2 000* and cannot be located
more precisely on this adapter. Saying "the crossing is at 2 000" would claim resolution the
measurement does not have.

**Not stable — absolute CPU cost.** Up to ~40% between runs on the same machine (8.90 vs
15.40 ms at capacity 2 000). This is container CPU noise, not a code change. Every conclusion
above is drawn from ordering and trend; none rests on a single cell.

**Session checkpointing (`p4-session-cache.txt`):** rate 5 000/s, capacity 20 000, lifetime 4 s,
60 steps/s, checkpoint interval 30, 60 forward evaluations — **cold 6 749 ms / 7 080 steps →
warm 355 ms / 236 steps, 19.0× faster, byte-identical output per frame.** This is the answer to
the O(N²) replay problem; see §5.

**Decision recorded:** the CPU executor is authoritative and the default on every tier. There
is no fabricated ceiling and no claim that GPU is inherently better; the GPU path exists, is
measured, and passes parity (§4), but P4 does not support making it the default.

---

## 4. GPU kernel path — parity, and what was actually measured

### 4.1 What exists

`@mf/sim` authors a `ComputeKernelSpec` (`packages/foundation/ir/src/kernel.ts`): buffer
layouts, SoA strides and capacity, read/write sets, dispatch sizing, workgroup constraints,
required resources. It is **data**, validated (`validateKernelSpec`) and versioned v1, with
`dispatchGroupCount` covering the non-divisible tail. `sim.test.ts` asserts a spec for a given
emitter, and that invalid specs are rejected with named reasons.

### 4.2 Measured parity

`docs/evidence/stage8/parity.json`, produced by `node tools/parity.mjs` driving
`apps/motionforge/gpu-fixtures/particle-parity.html`.

| steps | max \|Δy\| | max \|Δvy\| |
|---:|---:|---:|
| 1 | 7.451e-9 | 4.768e-7 |
| 10 | 4.768e-7 | 3.815e-6 |
| 60 | **0** | 3.052e-5 |
| 300 | **0** | 1.221e-4 |

Identical results at 256, 1 024 and 4 096 particles. **Two independent runs of the full sweep
produced bit-identical deltas in all 12 rows** (`parity-reproducibility.txt`) — the
disagreement is a fixed property of the arithmetic, not of machine load, so a parity test
built on it cannot flake. Positions converge to **exact** equality
— both backends execute the same IEEE-754 single-precision sequence — while velocity drifts
as `√n`, which is the signature of `f32` accumulation order differing between a double-based
CPU store and `f32` GPU registers. The tolerances in `packages/engine/sim/src/parity.ts` are
**derived from this table, not chosen to fit it**: position `0` (exact), velocity `1e-3` with
~8× headroom, and a hard refusal to certify runs longer than the 300 steps that were measured.

> **This must not be confused with the 5 px rasterisation bound.** That separate figure
> compares the reference compositor's particle drawing against the GPU rasteriser (|Δx| 1.17,
> |Δy| 2.32 px at frame 30, 500×500 — `particle-render.test.ts`). Kernel arithmetic and
> rasterisation are different claims with different numbers; conflating them would let a
> physics defect hide behind a drawing tolerance.

### 4.3 The limitation, stated plainly

**`@mf/gpu` has no production particle compute kernel.** `packages/platform/gpu/src/` contains
device ownership, pipeline, resources and target pooling, and **no particle dispatch path**.
The parity measurement above used a standalone fixture kernel
(`apps/motionforge/gpu-fixtures/particle-parity-shader.ts`) that reproduces the CPU
integrator's arithmetic and is not shipped code.

Therefore Stage 8 ships **CPU-authoritative**, with:

- the kernel *spec* as validated IR data (shipped, tested),
- the GPU *executor* absent (not shipped, not pretended to exist),
- parity demonstrated for the algorithm on a fixture, which is evidence that the spec is
  implementable and that the CPU reference is matchable — **not** evidence that a shipping
  GPU path exists.

Waiting for the GPU executor before closing Stage 8 was considered and rejected: the brief's
P4 instruction is explicitly to keep CPU where the GPU does not pay, and the measured crossing
near 2 000 particles on a software adapter does not justify building a dispatch path whose
benefit is unmeasured on real hardware. The gate item "GPU path passes parity" is therefore
met **for the kernel algorithm under a fixture**, and the report says so rather than marking it
with an unqualified tick.

---

## 5. Determinism contract

Full statement: `docs/quality/determinism-policy.md`. Summary:

| Claim | Status | Evidence |
|---|---|---|
| bit-identical (same input → same output, forever) | **claimed** for CPU | `sim.test.ts`, byte-comparison of snapshots |
| tolerance-bounded (CPU vs GPU) | **claimed**, bounded per §4.2 | `parity.ts` + `parity.json` |
| frame-independent (any frame, any order, no history) | **claimed** | out-of-order and random-order evaluation tests |
| reproducible-looking | **refused** | not a claim anyone may make about this system |

The rules that follow from it, enforced in review and by the tests:

1. **No wall clock.** The evaluator takes a frame index and the document's fps; nothing reads
   `Date`, `performance.now()` or a frame delta.
2. **Fixed steps.** `stepSeconds` is a document value; the number of steps to reach frame *F* is
   arithmetic, never accumulated by a preview loop.
3. **Seeded, counter-based randomness.** Each particle's jitter derives from
   `(seed, id, stream)` — not from a stateful generator whose value depends on how many
   particles were drawn before it. This is what makes GPU parity possible at all: a kernel can
   re-derive the same values instead of reading a random buffer.
4. **Explicit transitions.** A particle is emitted, alive or dead; there is no implicit clamping
   that could make a step non-invertible.
5. **Checkpointing is invisible.** `SimulationSession` resumes from a cached state, and
   `sim.test.ts` asserts the resumed result is element-for-element identical to a cold replay.
   A cache that changed a result would be a defect; the test is what makes it a cache.

---

## 6. Implementation inventory

`packages/engine/sim/src/` — 1 666 lines, ten modules:

| Module | Responsibility |
|---|---|
| `particles.ts` | SoA arrays, capacity, stable ids |
| `rng.ts` | counter-based seeded streams |
| `forces.ts` | gravity, directional, attract/repel, drag, turbulence, falloff, order |
| `simulate.ts` | fixed-step integration, rate + burst emission, resume |
| `snapshot.ts` | state → draw list preserving identity |
| `evaluate.ts` | lifetime/opacity curves, mode-independent state |
| `kernel-spec.ts` | authors + validates `ComputeKernelSpec` as data |
| `session.ts` | checkpoint cache |
| `parity.ts` | measured tolerances as code (`checkParity`) |
| `index.ts` | the package's public surface |

Supporting work, by package:

- **`@mf/ir`** — `ParticleNode`/`ParticleTrail` (`RENDER_IR_VERSION = 2`), `ComputeKernelSpec` v1,
  `particleBudget`/`PARTICLE_BUDGET_FRACTION` in `evaluation-mode.ts`.
- **`@mf/doc`** — `sim-schema.ts` (emitter, forces, simulation, `SIM_LIMITS`, defaults),
  validation, and the load-path kind whitelist fix (§9).
- **`@mf/eval`** — `buildParticleNode`, `buildTrails` (`TRAIL_SAMPLES = 8`).
- **`@mf/render` / `render-ref`** — scheduling, `paintParticles`, `stampSquare`, trails.
- **Editor** — `ParticlePanel.tsx` (model, shape, rate, burst, capacity, lifetime, speed, size,
  colour, opacity, seed, step, start frame, forces), `stage4Commands.ts` (three whole-value
  replacements plus add/remove/create), `App.tsx` (layer creation, `animated` threading).
- **Fixtures** — `gpu-fixtures/particle-parity{,-shader,-fixture}.{ts,html}`.

**LOD rule, as implemented:** `App` reads `playback.playing` → `Viewport` `animated` →
`PreviewLoop` `present(..., animated)` → `evaluateFrame(..., { evaluationMode: animated ?
'draft' : 'preview' })` → `particleBudget`. Only the instance count changes; positions never
do. There is **no** LOD field in the document, asserted by an e2e test that inspects the stored
particle object. The panel now *reports* the budget read-only — it previously had the readout
but `App` never passed the prop, so the line was dead code (§9).

---

## 7. Tests and results

| Suite | Command | Result |
|---|---|---|
| Typecheck | `npx tsc -p tsconfig.check.json --noEmit` | **clean** |
| Layer rules | `npm run lint:layers` | **186 modules / 330 deps, 0 violations** |
| Unit | `npx vitest run` | **920 / 920 (38 files)** |
| — simulation | `npx vitest run tests/unit/sim.test.ts` | **66** |
| — particle rendering | `npx vitest run tests/unit/particle-render.test.ts` | **16** |
| E2E | `npx playwright test` | **82 / 82 (2.9 min)** |
| — stage 8 authoring | `npx playwright test tests/e2e/particle-layer.spec.ts` | **9 / 9** |
| GPU config | `npx playwright test --config playwright.gpu.config.ts` | **35 / 35 (51.6 s)** |
| Build | `npx vite build --config apps/motionforge/vite.config.ts` | 3.9 s (chunk-size warning only) |

Required areas and where they live: determinism, seed repeatability, fixed step, emission,
lifetime transitions, forces, capacity, identity, snapshots, kernel specs, dispatch sizing,
CPU/GPU parity, resource lifecycle and rendering/trails (`sim.test.ts`,
`particle-render.test.ts`), and save/reload + undo/redo through the real UI
(`particle-layer.spec.ts`). Stages 1–7 regression: the full e2e and unit runs above.

---

## 8. Performance and environment

- **Machine:** container, Chromium via Playwright, adapter `google/swiftshader` (software),
  0 shader-compile errors.
- **P4:** §3. **Session cache:** 19.0× on a forward scrub at 20 000 particles.
- **Compile:** 9.3 ms typical for a particle scene in the probe; 15.4 ms on the e2e route.
- **Budget through pixels**, 500×500, frame 120, rate 400, capacity 400: **draft = 10 272 px,
  final = 23 122 px**, with ids and positions identical across tiers.
- **Not measured:** physical GPU performance, FMA behaviour on a real adapter, and behaviour
  under memory pressure from concurrent GPU targets. Stated here rather than estimated.

---

## 9. Defects found and fixed during Stage 8

Each was found by running the product, not by reading it.

1. **Frame 0 rendered an empty canvas.** Two independent causes, and fixing either alone leaves
   the frame blank: `lifetimeOpacity(0)` returned exactly `0` while `buildSnapshot` correctly
   culls zero-opacity instances; and `DEFAULT_EMITTER.burst` is `0`, so a rate emitter has
   emitted nothing at t=0. Fixed in `evaluate.ts` (birth returns one frame of the fade ramp)
   and in `addNewParticleLayer` (a new layer is created with `burst: 40`). Pinned by
   `sim.test.ts` (lifetime curve) and by the frame-zero and negative-frame tests in
   `particle-render.test.ts`.
2. **A saved particle project was unreadable.** `packages/domain/doc/src/validate.ts` checked
   layer kinds with a hand-written chain of `&&` comparisons that never learned `'particle'`.
   Authoring, rendering and saving all worked; reopening showed **"Unreadable — the stored data
   is damaged"** with no way to recover the work. Replaced with `LAYER_KINDS`, an array typed
   `satisfies readonly LayerKind[]`, plus `isLayerKind`. Pinned by four tests in `sim.test.ts`
   that round-trip a particle document and assert an unknown kind is still rejected.
3. **Two of the three package-boundary rules could be violated invisibly.** The cruise
   TypeScript config carried a hand-maintained subset of the workspace aliases, so imports of
   `@mf/sim`, `@mf/anim` and `@mf/text` did not resolve, and dependency-cruiser silently skips
   unresolvable edges. The tree was never wrong, but the guard was. Fixed by using the complete
   alias list plus a new `no-unresolved-workspace-alias` rule; §2 records the details and
   `boundary-enforcement.txt` the before/after.
4. **The inspector's draw-budget readout was dead code.** `ParticlePanel` rendered
   `particle-budget` only when `props.drawBudget !== undefined`, and `App` never passed it.
   Now wired to the same `particleBudget(mode, capacity)` the evaluator uses, so the number
   shown cannot disagree with what is drawn.

---

## 10. Known limitations

1. **No shipping GPU particle kernel** (§4.3). CPU-authoritative; the fixture kernel is evidence
   about the algorithm, not a product path.
2. **Parity measured on SwiftShader only.** No physical-adapter measurement; FMA rounding on a
   real GPU is unmeasured and could be looser than `f32` register accumulation. The velocity
   bound has 8× headroom for this, and the bound is deliberately not widened pre-emptively.
3. **Cold scrubbing is linear in frame number.** Checking the last frame of a long composition
   pays for the replay; checkpointing softens it (19×) but does not remove it.
4. **Trails cost `TRAIL_SAMPLES` extra evaluations per frame** — a real multiplier, not free.
5. **Turbulence is a fixed noise field, not a fluid solve.** It is classified `procedural`, and
   the panel says so; no claim is made beyond what the code does.
6. **Particle LOD changes instance count only**, so a draft preview can look sparser than a
   final render of the same frame. This is intended, documented, and asserted.

---

## 11. Git diff summary

**Not a git repository** — `git status` reports no repository, so there is no commit or diff to
cite. Changes are the files listed in §6 plus `docs/quality/determinism-policy.md`,
`docs/architecture/decisions/0004-simulation-split-and-determinism.md`,
`docs/evidence/stage8/` and `tools/{parity,probe-particles5,probe-persistence}.mjs`.

---

## 12. S8 acceptance checklist

| Gate item | Status | Evidence |
|---|---|---|
| Split implemented (`@mf/sim` / `@mf/ir` / `@mf/gpu` / `@mf/render`) | **met** | §2, three cruiser rules each proven to fail on an injected violation, 0 violations, 0 unresolved aliases |
| P4 reproducible, honest budgets | **met** | §3, `p4-probe.json`, `p4-session-cache.txt` |
| CPU sim deterministic | **met** | §5, `sim.test.ts` determinism/order tests |
| UI works — every control mutates real data | **met** | 9/9 `particle-layer.spec.ts` incl. undo and save/reload |
| Forces and lifetimes work | **met** | `sim.test.ts`; visible as the plume in §13 |
| Kernel specs respect boundaries | **met** | `kernel.ts` validation, `sim.test.ts` |
| GPU path passes parity | **met for the kernel algorithm on a fixture** — no shipping dispatch path; stated in §4.3, not ticked silently | `parity.json`, `parity.ts` |
| Budgets honest, no fabricated ceilings | **met** | §3, §10; CPU kept where GPU does not pay |
| Render/memory lifecycle | **met** | `particle-render.test.ts`, GPU 35/35 |
| All regressions | **met** | 920 unit, 82 e2e, 35 GPU, tsc clean, 0 layer violations |

**Verdict: Stage 8 is complete as a CPU-authoritative simulation with a validated kernel spec
and measured parity evidence. The GPU executor is not built, and the gate item is recorded as
partially met rather than waved through.**

Gate run, as one command (`node tools/s8-gate.mjs`, output in
`docs/evidence/stage8/s8-gate.txt`):

```
PASS  typecheck                8.9s  exit 0
PASS  layer rules              3.5s  186 modules, 330 dependencies cruised
PASS  unit suites             21.7s  Tests  920 passed (920)
PASS  e2e suites             177.3s  82 passed (2.9m)
PASS  gpu suites              52.8s  35 passed (52.1s)
PASS  production build         4.9s  built in 4.33s
overall: PASS
```

Measured separately because they need a server: P4 reproducibility
(`p4-reproducibility.txt`), CPU/GPU parity (`parity.json`, `parity-reproducibility.txt`),
particles in the running app (`app-particles.txt`), particle persistence (`persistence.txt`).

---

## 13. Visual evidence

- `docs/evidence/stage8/particles-f{0,30,60,90,150}.png` — the plume in the running app at
  those frames, taken through the author's own route.
- `docs/evidence/stage8/app-particles.txt` — the lit-pixel and centroid table behind them:
  ink 4 → 355 → 495 → 501 → 485 px, x-centroid within 3 px of centre, y rising 285 → 238.
- `docs/evidence/stage8/persistence-{library,reopened}.png` and `persistence.txt` — a particle
  project saved, reloaded and reopened with a structurally identical emitter, no "Unreadable"
  banner, 0 console errors.
