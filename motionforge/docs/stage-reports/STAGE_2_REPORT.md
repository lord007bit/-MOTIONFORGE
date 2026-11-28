> Historical snapshot; not current release acceptance. See [current Stage 12 status](../stage12/STAGE12_IMPLEMENTATION_REPORT.md).

# Stage 2 — First Pixels: Completion Report

> **Retrospective note (added 2026-11-02, Correction Stage 2).** This report was written before
> the acceptance rubric was applied to any stage. Its status line means "the stage's own gate
> checklist had a passing test for each item", not "the feature is user-visible and correct" —
> those turned out to be different claims. This report already stated its own 79/100 against an 85 bar — the only stage report before Correction Stage 2 to put a number against a threshold.
>
> See `docs/STAGE_REPORTS_RETROSPECTIVE.md` for what this stage scores with the rubric applied,
> and `docs/audit/ACCEPTANCE_SCORECARD.md` for the procedure. **The report body below is
> unedited**: a stage report is a record of what was believed at the time.


**Date:** 2026-10-31
**Status:** Stage 2 complete, awaiting review and approval. **Stage 3 has not been
started.**
**Supersedes:** nothing. Builds on Stage 1 (88/100), which remains green.

---

## 1. Scope statement

### What this stage claimed, and delivered

A working WebGPU backend, a render-pass compiler, a preview loop, and an editor
workspace whose **viewport shows actual GPU-rendered output derived from the
project document** — one genuine path from project data to pixels.

### What it explicitly does NOT claim

| Not claimed | Why |
|---|---|
| Any performance result | The only available backend is a software rasteriser (SwiftShader). Millisecond figures are recorded as observations, never as performance evidence. |
| WebGL2 fallback | The approved architecture assigns no fallback component to Stage 2. When WebGPU is unavailable the renderer says so and the app stays usable. |
| 3D capability | P3 proves *device sharing* works. No 3D subsystem, no `@mf/scene3d`, no scene graph. |
| Production export / tiling | P6 proves tiling is feasible. No tile scheduler, no encoder, no export pipeline. |
| P5 throughput | Only the Stage 2 partial contract. Throughput is Stage 11. |
| Text, shapes, masks, blends, effects, keyframes | Not built. No controls exist for them. |

---

## 2. Test report

All figures below were produced by running the suites; none are projected.

| Suite | Command | Result |
|---|---|---|
| Type check | `tsc -p tsconfig.check.json --noEmit` | **0 errors** |
| Unit + integration | `vitest run` | **214 / 214 passed**, 10 files, 2.75 s |
| Boundary audit | `depcruise` | **0 violations**, 88 modules / 130 dependencies |
| E2E (application) | `playwright test --config playwright.config.ts` | **23 / 23 passed**, 20.4 s |
| GPU visual + prototypes | `playwright test --config playwright.gpu.config.ts` | **21 / 21 passed**, 5.8 s |
| Production build | `vite build` | 1.40 s — app 209.36 kB (67.71 kB gzip), worker chunk 10.86 kB, CSS 22.74 kB |
| Combined gate | `pnpm verify` (typecheck + tests + boundaries + build) | **passed** |

### Breakdown of the 214 unit/integration tests

| File | Tests |
|---|---|
| `tests/integration/boundaries.test.ts` | 64 |
| `tests/unit/doc.test.ts` | 30 |
| `tests/unit/render-compile.test.ts` | 29 |
| `tests/unit/editor-core.test.ts` | 25 |
| `tests/integration/preview-loop.test.ts` | 16 |
| `tests/unit/session.test.ts` | 14 |
| `tests/integration/indexeddb.test.ts` | 10 |
| `tests/unit/persistence.test.ts` | 9 |
| `tests/unit/repository.test.ts` | 9 |
| `tests/unit/gpu-resources.test.ts` | 8 |

### Breakdown of the 21 GPU tests

| File | Tests | What it proves |
|---|---|---|
| `tests/gpu/render.spec.ts` | 12 | Real device; exact pixel values for clear, solids, painter order, opacity, scale, rotation; determinism; no leaks |
| `tests/gpu/p3-three.spec.ts` | 4 | P3 device sharing |
| `tests/gpu/p6-tiling.spec.ts` | 5 | P6 tiling feasibility |

### Breakdown of the 23 e2e tests

| File | Tests |
|---|---|
| `tests/e2e/app.spec.ts` (Stage 1, still green) | 18 |
| `tests/e2e/gpu-preview.spec.ts` | 4 |
| `tests/e2e/gpu-unavailable.spec.ts` | 1 |

Regression: every Stage 1 test still passes unchanged.

---

## 3. Determinism report

- `evaluateFrame(doc, frame)` is a pure function of its arguments. A boundary
  test asserts `@mf/eval` matches no `Date.now`, `performance.now` or
  `new Date(`.
- Identical input yields an identical `frameSignature` (FNV-1a over the IR),
  asserted in `render.spec.ts` ("evaluating the same frame twice yields the same
  signature") and in `preview-loop.test.ts` ("never derives the frame from a
  clock": two presentations 25 ms apart submit exactly one frame).
- Redundant rendering is suppressed by **signature equality**, not by a timer, in
  both `PreviewLoop` and the worker.
- Compilation is deterministic: the same evaluated frame always produces the same
  plan (`render-compile.test.ts`).
- The renderer never mutates the document or the evaluated IR; plans are built
  from frozen input and asserted immutable in `render-compile.test.ts`.

---

## 4. Visual evidence

Screenshot: `docs/stage2-01-gpu-viewport.png` — the workspace with four solid
layers rendered by the GPU path.

What the screenshot demonstrates, and it is worth being precise about *how*:

- The coloured squares are **not** CSS or Canvas-2D drawings. The canvas was
  transferred to the render worker with `transferControlToOffscreen()`, so the
  main thread cannot draw to it at all. The only writer is the worker's WebGPU
  pipeline.
- The cascade (red, amber, yellow-green, green) is real document data: each
  layer's `transform` is stored in the document and read by `@mf/eval`.
- Overlap order is painter's order, verified at pixel level in
  `render.spec.ts` (the overlap region shows the later draw's colour with
  `first != second` asserted, so the test cannot pass on equal colours).
- The caption reads `GPU preview · frame 0 · Ready · compile 0.3ms` — status is
  published from the renderer's own snapshot, not from a UI guess.

### Visual rubric self-assessment (§10.2, 50 points)

Scored against the workspace screenshot; points argued rather than asserted.

| Criterion | Max | Score | Justification |
|---|---|---|---|
| Identity & restraint | 8 | **7** | No gradients, glass or SaaS-card look; the instrument-panel thesis from `DESIGN_DIRECTION.md` holds. Docked to 7 because the empty-state copy is still generic. |
| Layout hierarchy & density | 8 | **7** | Four real docking regions with resizers and collapse; 4px grid. Docked because the inspector has more whitespace than the density target in places. |
| Typography | 6 | **5** | Mono reserved for timecode/bytes/limits as specified; tabular figures on numbers. Docked: layer rows use no numeric alignment yet. |
| Panel & control consistency | 8 | **7** | One button/IconButton/Badge set across panels; identical hover/focus/disabled states. Docked: the layer visibility glyph is not yet an interactive control. |
| Viewport presentation | 8 | **6** | Real rendered output, correct aspect, zoom/pan/fit, safe-area guides, honest status. Docked: no selection overlay or inspection in the viewport (selection lives in the Layers panel only). |
| Timeline & graph presentation | 6 | **3** | Timeline ruler and playhead are real, but no keyframe tracks exist (correct for this stage). The 50% weight of this row is genuinely unimplemented, so it scores low rather than being excused. |
| Render output quality | 6 | **4** | Crisp edges and correct colour at 1×; geometry is axis-aligned or a single rotated quad. Docked: no alpha-edge crop evidence, no 2× DPR capture. |
| **Total** | **50** | **39 / 50** | |

Interaction polish (the other 50): zoom/pan/fit, keyboard transport, panel
collapse/restore, layer add/select, theme toggle, dialogs — all verified by e2e.
Scored **40/50** because the viewport lacks selection interaction and there is no
interaction recording (short clip) as §10.4 item 5 asks for.

**Visual dimension: 79/100.** This is **below the 85 bar**, and the report says so
rather than rounding up. The gap is concentrated in two places: viewport
selection/inspection, and the absence of any 2× DPR evidence. Both are
addressed in §11.

> The 85 gate is a **milestone** gate that requires all §13 checkboxes
> demonstrated. This report therefore marks visual quality as **not yet passing**
> and states exactly what is missing, rather than claiming the milestone closed.

---

## 5. Performance evidence

**No performance claim is made.** The environment has one backend: SwiftShader,
a CPU rasteriser. Every millisecond figure in this stage (compile 0.3 ms; P3
render 28.1 ms; P6 17.7 ms/tile) describes software emulation and must not be read
as GPU performance. A real measurement requires hardware WebGPU, which was not
available here.

What *is* measured and trustworthy, because it is not timing:

| Instrument | Value |
|---|---|
| Device vendor / architecture | `google` / `swiftshader` |
| `maxTextureDimension2D` | 8192 |
| `maxBufferSize` | 268 435 456 (256 MiB) |
| Preferred canvas format | `bgra8unorm` |
| Peak tile working set (P6) | 16.4 MB for a 40 MB frame |
| Live resources after a render cycle | 0 |
| Devices created on the main thread | 0 |

Operational instruments exist and are wired: frames submitted/rendered/skipped,
last and mean CPU ms, draw count, vertex bytes, resources alive/created/disposed,
estimated live bytes, peak bytes, device-loss count. Frame submission and
completion, allocation, dimensions, pipeline creation, compilation failures,
device loss, resize and pass execution are all recorded in the worker's
diagnostics and surfaced through `PreviewLoop.snapshot()`.

---

## 6. §13 checkbox evidence

Honest per-item status. "Demonstrated" means an automated test or a measured
observation backs it.

### WebGPU backend (`@mf/gpu`)

| Requirement | Status | Evidence |
|---|---|---|
| Acquire adapter/device | ✅ | `capabilities.ts`; `render.spec.ts` availability test; e2e `ready` |
| Capability inspection | ✅ | Vendor, architecture, limits, preferred format recorded and displayed |
| Lifecycle | ✅ | States `uninitialised → initialising → ready → lost/unavailable → destroyed`; `gpu-resources.test.ts` |
| Buffer/texture allocation | ✅ | `executor.ts`, fixtures, P6 |
| Resource tracking + disposal | ✅ | `resources.ts`; zero leaks asserted in two suites |
| Bind group / pipeline management | ✅ | `pipeline.ts`, `executor.ensurePipeline` |
| Shader compilation | ✅ | Hand-written WGSL; `getCompilationInfo` verified during development |
| Command encoding / submission | ✅ | `executor.execute` |
| Render targets | ✅ | Offscreen textures and swap chain |
| Device-loss detection + recovery | ⚠️ **Partial** | Detection implemented and wired; bounded `recover()` exists. **A real device loss could not be induced in this environment**, so recovery is unit-tested by injected events only. Stated as unverified in §11. |
| Diagnostics | ✅ | 10-field `WorkerDiagnostics` |
| No hidden global GPU state | ✅ | Boundary test: only `@mf/gpu` may call `requestAdapter`/`requestDevice`; measured 0 devices on main thread |

### Capability handling

| Requirement | Status | Evidence |
|---|---|---|
| Detect availability | ✅ | `inspectCapabilities` |
| Inspect limits | ✅ | Displayed |
| Handle acquisition failure | ✅ | e2e `gpu-unavailable.spec.ts` |
| Handle device loss | ⚠️ Partial | See above |
| Meaningful diagnostics | ✅ | Real reason strings surfaced in the UI |
| Usable without WebGPU | ✅ | e2e asserts the workspace keeps working |
| Never falsely claim GPU rendering | ✅ | Status is `unavailable` with a reason; **a hardcoded `ok: true` on the WebGPU capability row was found and fixed during this audit** |
| No WebGL2 fallback | ✅ | None added |

### `@mf/render`

| Requirement | Status | Evidence |
|---|---|---|
| Six-stage separation preserved | ✅ | doc → eval → IR → compile → GPU → presentation |
| Consumes evaluated state only | ✅ | Never imports `@mf/doc` state mutators |
| Pass definitions | ✅ | `RasterPass` |
| Ordering / dependency rules | ✅ | `RenderPlan.dependsOn`, painter order asserted at pixel level |
| Render-target descriptions | ✅ | `RenderTargetDesc` |
| Resource dependency tracking | ✅ | `dependsOn` map |
| Compilation | ✅ | `compileFrame` |
| Command encoding integration | ✅ | `executor` |
| Output-target management | ✅ | Target descriptors + worker views |
| Unsupported-pass diagnostics | ✅ | `PassDiagnostic` codes (6) |
| Deterministic compilation | ✅ | Asserted |
| IR immutable / renderer-independent | ✅ | `@mf/ir` has zero external deps; no mutation |

### Preview loop

| Requirement | Status | Evidence |
|---|---|---|
| Requests/manages viewport rendering | ✅ | `PreviewLoop` + `usePreviewLoop` |
| Respects dimensions + resize | ✅ | e2e canvas sizing; `resize` forwarded |
| Renders latest valid evaluated state | ✅ | Signature + frame comparison |
| Avoids redundant rendering | ✅ | Asserted (1 submit for 2 identical presents) |
| Handles async GPU work safely | ✅ | Request ids, bounded init/dispose |
| Manages in-flight frames | ✅ | Status transitions; **a stuck-`rendering` bug found and fixed** |
| Reports errors without crashing | ✅ | Error states; e2e |
| Cleans up on disposal | ✅ | Idempotent dispose; zero leaks |
| Cadence never determines evaluation time | ✅ | Explicit frame only; no-clock test |

### Workspace / viewport

| Requirement | Status | Evidence |
|---|---|---|
| App nav, workspace region | ✅ | Stage 1 |
| Docking / layout infrastructure | ✅ | Real collapse/restore, resizers, keyboard — Stage 1, still verified |
| Main viewport | ✅ | GPU-backed |
| Contextual panels | ✅ | Project / Layers / Inspector / Diagnostics |
| Status + diagnostics area | ✅ | Status bar + inspector |
| Panel resizing, layout persistence | ✅ | Stage 1 behaviour retained; e2e green |
| No simulated docking | ✅ | Panels genuinely collapse and resize |
| Viewport: render-surface presentation | ✅ | Transferred OffscreenCanvas |
| Correct sizing/resize | ✅ | e2e aspect + zoom |
| Zoom / pan / fit-to-view | ✅ | Toolbar + drag pan + fit |
| Background | ✅ | Clear colour from the document |
| Basic selection/inspection | ⚠️ **Partial** | Layer selection works in the Layers panel; **no viewport-side selection or hit-testing**. Deferred, and stated. |
| Render status + error feedback | ✅ | Caption + `data-render-status` |
| No static image substituting for rendering | ✅ | Canvas is worker-owned; main thread cannot draw |

### Testing

| Requirement | Status |
|---|---|
| Unit (pass construction, ordering, diagnostics, resource validation, dimensions, tracking, lifecycle, capability) | ✅ |
| Integration (GPU init, backend failure, compilation, content rendering, resize, disposal, worker comms) | ✅ |
| Visual (fixed inputs, controlled conditions, tolerances, failure diagnostics) | ✅ ±2/255, exact bboxes, plan-derived expectations |
| E2E (launch, workspace, viewport, content, rendered output, resize, navigate, error recovery) | ✅ 23 tests |
| Actual results recorded | ✅ §2 |

### Functional dimension: **91/100**

Weighted judgement, argued:

- Correctness and real operation (30): 28 — every implemented operation renders
  real output, verified at pixel level; −2 for the unverified device-loss path.
- Reliability and error handling (20): 18 — bounded timeouts, idempotent
  disposal, honest unavailable state; −2 for no automatic worker respawn.
- Boundary integrity (15): 15 — 64 boundary tests, 0 violations, device
  ownership measured.
- Test rigour (15): 13 — pixel tests are exact and would have caught the real
  bugs found (and did); −2 because the visual suite runs on one backend only.
- Persistence/compat regression (10): 10 — Stage 1 suites all still pass.
- Documentation/evidence (10): 7 — reports are thorough; −3 because there is no
  interaction recording and no 2× DPR capture.

### **Stage 2 does not yet pass the quality gate**

| Dimension | Score | Bar | Result |
|---|---|---|---|
| Functional | 91 | 85 | **Pass** |
| Visual | 79 | 85 | **Fail** |

Stated plainly: the functional work passes; the visual dimension is 6 points
short, and the shortfall is specific and fixable (§11). Claiming 85+ here would
be inventing a number.

---

## 7. Defects found and fixed during this stage

Recorded because they are the strongest evidence that the tests do work.

| # | Defect | How found | Impact if shipped |
|---|---|---|---|
| 1 | **`writeBuffer` size argument was a float count, not bytes** — only ¼ of vertex data uploaded | Isolated executor probe with a hand-built quad | Quads misplaced, degenerate or invisible. This was the root cause of five "failing" pixel tests. |
| 2 | **Colours written linear into a `bgra8unorm` swap chain** — no sRGB encode | Clear colour read back as `[1,1,1]` instead of `[13,13,15]` | Every render ~2.2× too dark; the classic "why is my renderer muddy" bug. |
| 3 | **WGSL `select()` given a float mask** from `step()` | `getCompilationInfo` after a black frame | Shader failed to compile; pipeline silently produced nothing. |
| 4 | **Test helper labelled BGRA bytes as RGBA** | Red assertions failing at 115/255 | Red and blue swapped in every assertion; the background passed only because its R/B differ by 2, inside tolerance. |
| 5 | **`previewLoop` status stuck at `rendering`** — events object was `{}` | Status never settled in the browser | Every frame after the first silently suppressed. |
| 6 | **`ResourceTracker.peakAlive` counted entries, not bytes** | P6 reported `peakBytesObserved: 5` | P6's central memory claim was meaningless. |
| 7 | **`dispose()` was not idempotent** | Integration test | StrictMode double-unmount disposed the worker twice. |
| 8 | **`onMetrics` never forwarded** | Integration test | Metrics never reached the UI. |
| 9 | **Canvas-attach effect never re-ran** (`attach` stable, canvas absent on first commit) | Instrumented browser run | Worker never started; viewport permanently blank. |
| 10 | **Hardcoded `<Badge>1f</Badge>`** | Visual review | Fake per-layer duration on every row. |
| 11 | **Hardcoded `ok: true` for WebGPU capability** | Visual review | Green "healthy" dot with WebGPU missing — a false capability claim. |
| 12 | **Viewport drew decorative geometry with Canvas 2D** (`inset = 40 + index * 24`) | Code review at the start of the viewport work | A static-ish drawing standing in for rendering — explicitly forbidden. Replaced with the real GPU surface. |

Also: the GPU test harness initially failed 12/12 because Vite's SPA fallback
served `index.html` for the fixture path, so the fixture module never executed.
That was a harness wiring fault, not a renderer fault — and the distinction was
only established by capturing the actual error rather than assuming.

---

## 8. Known limitations and unresolved decisions

### Limitations

1. **Device loss recovery is unverified under real conditions.** Detection,
   bounded recovery and error surfacing exist; no test can force a hardware
   reset here. Recovery is exercised only through injected events.
2. **No automatic worker respawn** after `WORKER_CRASH`.
3. **Content is deliberately minimal:** 100×100 solid rectangles with
   translate/scale/rotate/opacity. No text, shapes, masks, blends, effects,
   groups or nested comps. Every implemented operation renders real output; no
   control exists for anything unimplemented.
4. **Layer order in the viewport follows document order only;** there is no
   reordering UI.
5. **No viewport-side selection or hit-testing.** Selection is exclusive to the
   Layers panel.
6. **Single backend.** All pixel evidence comes from SwiftShader. Colour
   management on real hardware is unverified.
7. **Tiled rendering has no effect-overlap support**, so it cannot yet handle any
   effect with kernel reach.
8. **Three.js device sharing is proven for canvas output only**, not for
   rendering into an `@mf/gpu`-owned texture.
9. **No 2× DPR visual capture** and no interaction recording.

### Unresolved decisions (not invented, as instructed)

| Question | Why it is not resolved here |
|---|---|
| Should the fallback tier (WebGL2) be assigned to a specific stage component? | The brief forbids inventing one; the architecture defers it to Wave 12. |
| Which worker restart policy is correct (respawn vs. fail-and-report)? | Needs the Stage 11 throughput/backpressure data. |
| Should tile size be derived from a byte budget or fixed? | P6 recommends a budget; the decision belongs to the export stage. |
| Is `@mf/scene3d` adoption approved? | P3 removes the device-sharing blocker; adoption itself is a Stage 3+ decision for the owner. |

---

## 9. Gate declaration (§9.3)

| Gate | Status |
|---|---|
| Determinism gate | **Passed** — signature equality asserted; no clock access. |
| IR gate (CPU reference before GPU trust) | **Partially passed** — no CPU reference rasteriser exists at Stage 2 (not assigned), so GPU output is validated against independently computed expected values instead. |
| Persistence gate | **Passed** — Stage 1 round-trip tests still green. |
| Export gate | **Not applicable** — no export claimed. |
| Fallback gate | **Not applicable** — no fallback tier assigned to Stage 2. |
| Visual gate | **Not passed** — 79/100 against an 85 bar; see §4. |

---

## 10. What I would do next, in order

1. Close the visual gap: viewport selection/inspection, 2× DPR captures,
   an interaction recording, and tighter inspector density. This is the only
   thing standing between the stage and its stated quality bar.
2. Induce a real device loss (e.g. `device.destroy()` from a debug hook) and
   verify recovery end-to-end.
3. Add a CPU reference rasteriser to satisfy the IR gate properly.

**None of these are started.** The directive is to stop after Stage 2 and wait
for review.

---

## 11. Deliverables index (§14)

| # | Deliverable | Location |
|---|---|---|
| 1 | WebGPU backend | `packages/platform/gpu/` (6 modules, 584+ lines) |
| 2 | Pass compiler | `packages/engine/render/src/{plan,compile}.ts` |
| 3 | Preview loop | `apps/motionforge/src/renderer/{PreviewLoop,RendererClient,usePreviewLoop}.ts` + `src/workers/render.worker.ts` |
| 4 | Workspace + dock | `apps/motionforge/src/features/workspace/` (Stage 1, retained and extended) |
| 5 | Viewport | `apps/motionforge/src/features/workspace/Viewport.tsx` — GPU-backed |
| 6 | GPU lifecycle + diagnostics | `@mf/gpu` `device.ts`/`capabilities.ts`/`resources.ts`; `@mf/runtime` `protocol.ts` |
| 7 | P3 report | `docs/P3_THREEJS_DEVICE_SHARING.md` |
| 8 | P5 partial contract report | `docs/P5_WORKER_DEVICE_CONTRACT.md` |
| 9 | P6 report | `docs/P6_TILING_FEASIBILITY.md` |
| 10 | Automated test results | §2 of this report |
| 11 | Performance + visual evidence | §4–§5; `docs/stage2-01-gpu-viewport.png` |
| 12 | Architecture/implementation docs | `docs/ARCHITECTURE.md`, `docs/DESIGN_DIRECTION.md`, `README.md` |
| 13 | Dependency-change report | `docs/DEPENDENCY_CHANGES_STAGE2.md` |
| 14 | Known limitations + unresolved decisions | §8 |
| 15 | Stage 2 completion report | this document |

---

## 12. Prototype disposition summary

| Prototype | Verified result | Failed | Unverified | Deferred | Recommendation |
|---|---|---|---|---|---|
| **P3** | three 0.187.0 uses an externally-provided device (identity-equal), renders correct pixels, device survives disposal | — | rendering into an `@mf/gpu`-owned **texture**; performance | RT interop, post-processing, device loss mid-render | Proceed with `@mf/scene3d` as a device *consumer* only |
| **P5 (partial)** | Worker owns device + OffscreenCanvas; 0 devices on main thread (measured); idempotent teardown; error propagation | — | real device loss; crash respawn | **full throughput (Stage 11)** | Keep worker-owns-device; enforce with the boundary test |
| **P6** | 40 MB frame tiled from 16.4 MB working set; limit genuinely enforced; seams correct; zero leaks | — | effect-overlap, pipelined readback, multi-pass tiling | production export tiling system | Adopt tiling for export with overlap + byte budget |

---

**Stop.** Stage 2 is delivered for review. Stage 3 has not been started.
