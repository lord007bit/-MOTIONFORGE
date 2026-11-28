# ADR-0004 — Simulation split and the determinism contract

- **Status:** accepted (Stage 8)
- **Supersedes:** the "CPU executor" placeholder in Flag C / P4 of
  `ARCHITECTURE_REVIEW_FLAGS.md`
- **Related:** ADR-0002 (renderer separation), `docs/quality/determinism-policy.md`

## Context

Flag C asked whether the particle system should be a GPU compute feature. P4 was written to
answer that with measurements instead of assumption, and it turned up two things the proposal
had not separated:

1. **The simulation is a numerical model, not a rendering technique.** Emitters, forces,
   lifetimes, integration and seeded randomness have no GPU in them, and putting them in the
   GPU package would make it impossible to test them without a device — or to run them at all
   on a machine whose adapter is unavailable.
2. **A frame evaluation that replays from frame zero is O(N²) over a session.** P4 measured
   ~85 ms at 20 000 particles for one simulated second. A preview evaluating each displayed
   frame would spend its budget re-deriving history.

## Decision

### 1. The four-way split, implemented literally

| Package | Owns | Must not |
|---|---|---|
| `@mf/sim` | emitter model, particle model, forces, lifetime, fixed-step integration, seeded RNG, CPU execution, `ParticleSnapshot` | import `@mf/gpu`, a renderer, or a device API |
| `@mf/ir` | `ComputeKernelSpec` — buffer layouts, access, dispatch sizing, requirements — as **data** | know about particles specifically |
| `@mf/gpu` | WGSL kernels, device ownership, buffer pooling, dispatch | import `@mf/sim` |
| `@mf/render` | scheduling; consumes `ParticleNode` | import `@mf/sim`; re-derive physics |

The two prohibitions are enforced by `tools/dependency-cruiser.cjs` rules `sim-has-no-device`,
`gpu-does-not-know-about-particles` and `render-does-not-know-about-particles`, each verified to
fail on a deliberately introduced import.

### 2. The CPU executor is authoritative

Deterministic, bit-identical, frame-independent. A GPU executor must match it within the
tolerances in `docs/quality/determinism-policy.md` §4.3 — positions **exactly**, velocity within
`1e-3`.

### 3. Checkpoints, not accumulated state

`SimulationSession` caches checkpoint states every *N* steps and resumes from the nearest one
behind the requested frame. It is permitted because it is provably invisible: the same frame
produces byte-identical output whether it was reached by replay or by resume, asserted element
by element. It is **not** permitted to keep cross-frame mutable state that a result depends on —
that is the thing frame-independence forbids.

Measured effect: 19× on a forward scrub at 20 000 particles.

### 4. LOD lives in `EvaluationMode`

`particleBudget(mode, capacity)` reduces how many instances a view draws. It changes no particle
position. It is never stored in a document, so two people opening one file see the same effect
and preview quality never dirties the project.

## Consequences

- **Accepted:** the CPU path is the reference and the fallback. On a machine with no working
  adapter — or one where P4 shows GPU is not worth it — particles still run.
- **Accepted:** a GPU executor must re-derive the same random values from `(seed, id, stream)`
  rather than reading a random buffer. That constrains the kernel, and it is what makes parity
  possible at all.
- **Accepted:** replay cost on a cold scrub. Bounded by `maxSteps` and mitigated by checkpoints;
  a cold scrub to a distant frame is still linear in frame number.
- **Rejected:** storing particle state in the document. It would grow the file with the
  simulation and make undo restore physics.
- **Not established:** parity on physical GPU hardware. The measurement was made on SwiftShader,
  which is a CPU implementation of WebGPU. Re-measuring on a real adapter is an open item, and
  the report says so rather than presenting software results as hardware performance.
