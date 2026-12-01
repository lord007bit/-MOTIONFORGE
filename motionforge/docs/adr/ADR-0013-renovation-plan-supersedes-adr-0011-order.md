# ADR-0013: The renovation plan supersedes ADR-0011's implementation order

Status: **owner-approved, 2026-11-30.**

## Context

ADR-0011 (2026-11-04) recorded an owner-authorised order: finish Stage 12, then reopen **video layers** and **GPU particles**,
then complete partial features, then other missing features.

A full repository audit (2026-11-30) found that the editor still lacks basics: layer operations, in/out points, multiple
compositions, horizontal timeline scrolling, and viewport selection for anything other than solids. It also found that existing
features are disconnected, most importantly that node-graph layers are left out of every export. Building video layers or GPU
particles on top of that would add risk without fixing what users hit first.

## Decision

1. **`MotionForge - Audit and Renovation Plan.md` (repository root) is the authoritative implementation plan.** It supersedes
   the ordering in ADR-0011.
2. The renovation runs in eight stages named **R1–R8**:
   - R1: foundation, cleanup, baseline
   - R2: correctness
   - R3: core editor and compositions
   - R4: timeline and animation
   - R5: compositor and VFX
   - R6: 3D
   - R7: media and export
   - R8: cohesion, QA, release

   The "R" prefix avoids colliding with the historical Stage 1–13 / Wave 0–12 numbering. Historical "Stage 13" remains
   reserved as described in `docs/stage-reports/NUMBERING.md`.
3. **Video layers are postponed** until after R8, with the re-entry criteria in the plan's §13.
4. **GPU particle simulation stays deferred** (ADR-0007). It can only be reconsidered under the plan's GPU gate: measured need
   on SwiftShader and on hardware, parity with the CPU reference, and a measured improvement.
5. Each stage ends with an owner sign-off before the next stage starts.

## Consequences

- ADR-0011's 20%-of-open-issues target and Stage 12 assessment remain historical records. They don't govern renovation scope.
- New features enter only through the plan's stages or an owner-approved amendment to the plan.
