# ADR-0019: `input.layer` stays an explicit skip in R5

Status: **accepted in R5 (2026-11-30)**, subject to the R5 owner sign-off.

## Context

R5.2 asks for `input.layer` support: a graph consumes a layer's rendered pixels, in dependency
order and with a cycle guard, in preview and export. The plan adds: *"If this proves infeasible on
the CPU path within budget, keep the explicit skip and record the decision."*

Graphs execute on the CPU (`@mf/graph` `executeGraph`) on the main thread, before the render plan
is compiled. Layers are rasterised by the GPU executor in the render worker. To give a graph a
layer's pixels, one of three things must happen:

1. **Rasterise the source layer on the CPU.** The only CPU rasteriser in the repository is
   `@mf/render-ref`. ADR-0002 scopes it to tests, because it is the parity oracle: shipping it in
   the product makes the oracle part of what it checks, and a renderer bug would then pass parity
   by construction.
2. **Round-trip through the GPU.** Compile and execute the source layer in the worker, read it
   back, send it to the main thread, execute the graph and send the result back, all within one
   frame. On SwiftShader one 1080p read-back plus a cold graph execution is already hundreds of
   milliseconds (see below). The frame's plan would also depend on an asynchronous result,
   which breaks the synchronous `evaluateFrame` → `compileFrame` contract that preview and export
   share.
3. **Execute the graph on the GPU**, so the layer's texture feeds the graph's passes directly. This
   is the `render-bridge.ts` path, i.e. R5.6, which is gated by §4.2 and not justified in R5
   (ADR-0021).

## Decision

Keep the explicit skip for R5. A graph containing an `input.layer` node renders nothing, and the
layer reports, by name:

> This graph reads its layer through a Layer Input node, which the live preview cannot provide
> yet. Graphs built from sources, not Layer Input, render normally.

This holds in preview, in export (through the shared `createGraphFrameRenderer`) and in the
skipped-layers list. A graph without `input.layer` (sources, generators, `value.time`, track
mattes via `composite.mask` on generated images) is unaffected.

Budget evidence (R1/R5 harness, SwiftShader, 2 vCPU; `PROFILING.md`):

- a cold 6-node graph at 1280×720 costs about 350–420 ms in Node, against a 16 ms evaluate budget;
- option 2 adds a read-back and two structured clones of a 1080p RGBA image (8.3 MB each way) per
  frame on top of that.

Option 1 conflicts with ADR-0002. Option 2 is over budget by an order of magnitude on the only
adapter available, and would also need an asynchronous evaluation contract. Option 3 is R5.6.

## Consequences

- Layer-consuming graphs remain a documented limitation (README effects catalogue, the
  `effects-and-blending` spec and the in-app reason).
- The cases that motivated R5.2, "a layer seen through another layer's shape" and "an effect
  applied to a layer", are now covered without graphs: **track mattes** (R5.3) and the **v7
  effect stack** (R5.4) on every 2D layer kind, including text and particles (BUG-38).
- Revisit together with R5.6: once a hardware adapter is measured and the GPU graph path is
  justified, `input.layer` becomes a texture binding inside the worker, and the DAG and cycle guard
  belong to the render plan (layer → graph → layer), not to the CPU path.
