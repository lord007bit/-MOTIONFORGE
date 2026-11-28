# ADR-0007 — Defer H-12; retain authoritative CPU particle simulation

Status: **Accepted by owner**, 2026-11-03.

## Decision and source

In response to the explicit choice “Defer H-12; retain CPU simulation”, the owner selected `defer`. The offered scope was: record deferral, remove the unshipped experiment from production exports, preserve evidence, and proceed to H-10 design-first work. Do not claim H-12 fixed.

Retain CPU simulation for preview/export. Do not relax parity tolerances or alter CPU snapshots. H-12 is deferred-by-decision, not fixed. No scorecard uplift is claimed here.

## Why

The attempted general WGSL kernel fails all six exact-position scenarios. A controlled one-step constant-velocity probe (256 records) isolates ordinary f32 upload and intermediate rounding: at 1/60, five CPU/GPU position mismatches; GPU matches separately rounded f32 multiply/add on all 256. At exactly representable 1/64 this probe has zero mismatches. Matching Float32 storage does not make JS double-intermediate and WGSL arithmetic equivalent. Force functions add further precision questions.

Evidence and raw measurements: `docs/evidence/stage3/H12_WIP.md`, `h12-precision.log`, `h12-compute-gpu-hardened.log`.

## Containment

- Experiment moved from `packages/platform/gpu/src` to `apps/motionforge/gpu-fixtures/particle-compute-experiment.ts`.
- No export from `@mf/gpu`; application evaluation remains CPU-only. No additional production GPU device.
- Fixture and focused unit tests import the experiment directly.
- Six exact-parity GPU tests remain with unchanged numeric assertions and explicit Playwright expected-failure annotations citing this ADR. They are not six parity passes. Unexpected success requires review, not automatic closure.
- Precision/capability/budget probes remain ordinary tests. Budget probe verifies actual compute dispatch count plus pure draw-budget values, not GPU app rendering.

## Reopening criteria

Prove exact parity against unchanged CPU state/snapshots, including identities, emission/death, all relevant fields and supported forces. Validate explicit fallback, shared device ownership, allocation lifecycle and actual rendered draft/preview budgets. Any higher-precision emulation needs its own measured correctness and performance case. No speculative GPU path or inert control may be presented as available.

### Owner reconfirmation — 2026-11-03

During the final Stage 3 correction turn the owner was explicitly offered **Confirm CPU / defer GPU** versus **Reopen GPU compute**, and selected **Confirm CPU / defer GPU**. This reaffirms the earlier decision. CPU simulation, particle snapshots and zero position tolerance remain unchanged; the six expected GPU-parity failures are not implementation passes.
