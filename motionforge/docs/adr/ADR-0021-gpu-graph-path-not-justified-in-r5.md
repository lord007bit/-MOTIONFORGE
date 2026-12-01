# ADR-0021: the GPU graph path is not justified in R5

Status: **accepted in R5 (2026-12-01)**, subject to the R5 owner sign-off.

## Context

R5.6 allows conditional GPU work: wire `packages/engine/graph/src/render-bridge.ts` into
production, so node graphs execute as GPU passes in the render worker instead of on the CPU. This
is ARCH-03. Plan §4.2 lets GPU processing or architecture changes go ahead only when **all three**
conditions are met and recorded in an ADR:

- **(a)** the R1 profiling harness shows the CPU path exceeds its frame budget on a reference
  scene, on SwiftShader **and** on at least one hardware adapter;
- **(b)** there is a CPU↔GPU parity test against `render-ref` within a documented tolerance;
- **(c)** there is a measured improvement after the change.

The R5 numbers are in [PROFILING.md § R5 check](../renovation/PROFILING.md#r5-check-against-the-budgets).
They were measured on the R4 sign-off commit and on R5, one after the other, on the same machine.

## Assessment against the gate

**(a) Not met.** The SwiftShader half of the condition has data, and the data cuts both ways:

- **A still graph meets the budget.** Scene (c) costs 0.2 ms per scrub step, because the per-frame
  graph renderer caches by plan signature. Scrub p95 is 129 ms against the 150 ms budget, with no
  change from R4. The cold execution when a graph is opened or edited is 440 ms (R4: 475 ms). It is
  paid once per edit, not per frame.
- **An animated graph does not meet a frame budget on SwiftShader.** Scene c2 re-executes its
  6-node 1280×720 graph about every frame: 422 ms median per frame and a 579 ms scrub step. R5.1
  made this possible; before R5 a graph could not vary over time.

No hardware adapter is available to this project's test environments: the sandbox and CI both run
SwiftShader. The hardware half of (a) therefore cannot be measured. Plan §4.2 makes it a hard
condition precisely because SwiftShader costs, being a CPU rasteriser, are not evidence of what a
GPU path would gain on a device. On SwiftShader a "GPU" graph runs on the same CPU, so moving the
work there would show nothing about the shipping case.

**(b) Partly in place.** `tests/unit/graph-bridge.test.ts` checks the bridge's pass mapping:
raster, effect, composite, and mask at opacity 1 (R5.3). No pixel-parity test runs a whole graph
through the GPU executor against `render-ref`. That test would be built as part of the change.

**(c) Not measurable.** It depends on (a)'s hardware data.

## Decision

**Do not wire the GPU graph path in R5.** Graphs keep executing on the CPU through
`createGraphFrameRenderer`, the one path preview and export share since R5.1. Keeping one path is
what makes the R5 acceptance criterion "an animated graph param gives identical per-frame preview
and export" hold by construction (J3).

What R5 did about ARCH-03's measurable half:

- **ARCH-03's double evaluation is a cache hit, not a second execution.** When 3D layers exist,
  preview evaluates a frame twice. The second graph lookup finds the same plan signature (time and
  animated values included) and returns the cached image. Scene (c)'s 0.2 ms step is this cache.
- **BUG-13's 32-bit frame signature is now 64-bit**, so the signature that keys the cache cannot
  plausibly collide between two different frames.
- **The graph-time cost is recorded, not hidden.** The harness has an animated scene (c2), and the
  cost is listed under "Known limitations" in the README.

## Consequences

- Scrubbing an animated graph is slow on software rendering (about 0.5 s a step at 720p). Playback
  of such a graph drops frames on SwiftShader. Export is unaffected in correctness, because it
  renders every frame through the same path.
- `render-bridge.ts` stays a tested, unused module. It is kept because it is the starting point if
  the gate is met later; deleting it would discard a mapping that already passes its unit tests.
- `input.layer` stays an explicit skip ([ADR-0019](ADR-0019-input-layer-stays-an-explicit-skip.md)),
  because its feasible route is this same GPU path.

## Revisit when

R8 (performance and QA) runs the harness on a hardware adapter. If scene c2, or a heavier animated
graph scene, exceeds the hardware frame budget there, the gate's (a) is met. Building the
whole-graph parity test (b) and a before/after harness report (c) then becomes the work of that
stage.
