# R2 results: critical functionality and correctness

Stage R2 of `MotionForge - Audit and Renovation Plan.md` (§8). Completed 2026-11-30 and awaiting
owner sign-off.

**Base:** branch `arena/97d7295c-motionforge` at `8be3781` (R1 complete).

**Environment** (same as R1):
- Intel Xeon @ 2.60 GHz, 2 vCPU, shared sandbox;
- Node v20.20.2;
- Chromium 131 headless with a SwiftShader WebGPU adapter.

No hardware-GPU numbers are claimed.

## Every R2 defect, with its test

"Mutation" is the result of putting the defect back with the fix in place: the named test must
fail.

| ID | What was wrong | Fix | Test | With fix | Mutation |
|---|---|---|---|---|---|
| BUG-01 | Graph layers were skipped in every export | `renderer/graph-pixels.ts` shared by preview and export (`app/export-runtime.ts` `prepare`) | `unit/export-graph-layers`; `unit/graph-export-parity`; e2e J3 PNG and WebM | 5/5; 1/1; pass, pass | 4 failed; e2e J3 PNG failed |
| BUG-02 | Only solids could be clicked, outlined or dragged | `features/viewport/hitTest.ts` rewritten over the evaluated IR; gizmo pivot; overlay label | `unit/viewport-hit-test-kinds`; e2e J1 (click per kind, keyboard, drag + one undo) | 23/23; pass | 11 failed; exact-first removed → 1 failed; slack always on → 1 failed |
| BUG-03 | Texture cache key sampled 1 byte in 32 | `@mf/ir` `content-key.ts`: producer revision or full 64-bit hash, memoised per buffer | `unit/texture-cache-key`; green-only test in `integration/preview-loop`; `gpu/texture-invalidation` | 4/4; pass; pass | 3 failed; 1 failed |
| BUG-04 | Nodes beyond `maxNodes` dropped silently | skip reason | `unit/evaluator-drop-paths` | 20/20 | 3 failed (with BUG-05) |
| BUG-05 | Effect tracks pushed twice | single push | `unit/evaluator-drop-paths` | (above) | (above) |
| BUG-06/07 | No horizontal timeline scroll; stale visible range | `features/timeline/timeline-viewport.ts`, `TimelineEditor.tsx` | `unit/timeline-viewport`; e2e J8 (×2) | 21/21; pass | ticks from 0 → 1 failed; no end padding → 1 failed |
| BUG-08 | "⌘⇧+Z" labels | global replace in `formatChord` | `unit/format-chord` | 4/4 | 3 failed |
| BUG-09 | Graph skip reasons dropped when no graph produced pixels | always forwarded | `integration/preview-loop` | 17/17 | 1 failed |
| BUG-10 (integrity) | Unclamped bezier handles; silent collision refusal | `setHandle` clamp; solver clamp; warning notice | `unit/keyframe-integrity` | 11/11 | setHandle → 3 failed; solver → 1 failed |
| BUG-14 *(new)* | Evaluator skips never reached the export queue | `frame-source.ts` reads the evaluation's `skipped` | `unit/export-graph-layers` | (above) | (above) |
| BUG-15 *(new)* | CPU graph executor drew gradient as a flat colour and noise as flat white | procedural sources in `graph/src/execute.ts` | `unit/graph-procedural-sources`; `unit/graph-export-parity` | 4/4; 1/1 | 5 failed |
| BUG-16 *(new)* | A drag on a static layer keyed it if any other layer was animated | `animatedPropertiesOf` (per layer) | `unit/keyframe-integrity` | (above) | 1 failed |
| BUG-17 *(new)* | Zero-width kinetic text dropped with no reason | reason added | `unit/evaluator-drop-paths-text-3d` | 4/4 | failed before the fix |
| BUG-18 *(new)* | Every WebM export had shifted colours (BT.601 conversion read as BT.709) | export converts to BT.709 limited-range I420 and tags it | `unit/video-colour-convert`; e2e J3 WebM | 4/4; pass | BT.601 coefficients → 2 failed; e2e failed twice before the fix ("verification-failed … 13.67/255") |
| BUG-19 *(new)* | The first text layer in a session had no outline and couldn't be clicked until the playhead moved (the hit-test evaluation ignored `fontVersion`) | `fontVersion` added to the viewport hit-test evaluation's dependencies | e2e J1 "a new text layer is outlined and clickable without moving the playhead"; J1 click tests now stay on frame 0 except for particles | pass | dependency removed → 2 failed (J1 BUG-19, J1 Text click) |
| UX *(found with BUG-19)* | The selection label followed the UI theme although it is drawn over composition pixels: in light theme it measured 3.6:1 at 11 px, and its halo shrank with zoom | fixed label colours on a dark halo of 3 screen px (`Viewport.module.css`, `SelectionOverlay.tsx`). `contrast.spec` now measures SVG text by its `fill`, its on-screen size and its halo; it had been reading `color` and viewBox-unit sizes | e2e `contrast.spec` | pass (22/22 with `selection.spec`) | old CSS → failed ("Title" 3.6:1, need 4.5) |
| R2.2 | A graph layer's transform did not place its output | schema v4 + migration (ADR-0014) | `unit/graph-layer-migration`; `unit/schema-fixtures` (v1/v2/v3) | 37/37; 10/10 | migration reset removed → 4 failed |
| UX | Skip reasons worded differently in banner, queue and inspector | `features/workspace/skip-presentation.ts` | `unit/skip-presentation` | 5/5 | empty-reason filter removed → 2 failed |

BUG-14 to BUG-19 were found during R2 and are recorded in plan §3.1. The R2 `test.fail` marker for
BUG-02 was removed. The only `test.fail` left in the journeys is GAP-01 (layer delete, R3).

## Acceptance criteria

| Criterion | Result |
|---|---|
| **J3**: graph → preview → PNG and WebM export within a documented tolerance, using every CPU node category | **Met.** `unit/graph-export-parity` runs one graph with all 7 categories (source, value, transform, colour, filter, composite, output; `input.layer` excluded until GAP-06) through the preview path and the export frame source: **byte-identical** (tolerance 0). In the browser, e2e J3 compares the GPU preview with the decoded PNG (**±6** per channel) and checks the decoded WebM (**±24**; measured (0, 255, 11) for (0, 255, 0)) |
| **J1**: click-select every kind; move, scale and rotate; one undo per drag | **Met.** e2e J1: click per kind (solid, rectangle, ellipse, text, particles, 3D), keyboard selection for every kind, drag with a single undo. Hit-testing for image, graph and composition is unit-tested (`viewport-hit-test-kinds`) |
| Green-only texture test passes; mutation fails | **Met** (table above) |
| No evaluator path drops a node without a reason | **Met.** One test per path in `evaluator-drop-paths` and `evaluator-drop-paths-text-3d` |
| **J8**: 10-minute composition at max zoom reaches and edits its last frame | **Met** (e2e J8) |
| No profiling regression beyond noise | **Met** (below) |
| GPU spec for texture invalidation; export decode-back for the graph layer | **Met.** `gpu/texture-invalidation.spec.ts`; e2e J3 PNG and WebM |

## Verification

| Check | Result |
|---|---|
| Typecheck (`tsc -p tsconfig.check.json`) | clean |
| `lint:layers` | 0 violations (271 modules, 522 dependencies) |
| Unit and integration (Node 20.20.2) | **1622/1622** (107 files) |
| E2E (Chromium 131, SwiftShader) | **196 passed, 1 failed, 19 skipped** (216, 14.6 min, final code). The failure is `remediation-recording` (local ffmpeg; passes in CI). The 3 extra skips are the R2 capture specs, which run only with `MF_CAPTURE_EVIDENCE=1`. **CI (run 46504975733, a093c9d): 197 passed, 0 failed, 19 skipped; GPU 92/92; verify job green** |
| GPU suite (`test:gpu`) | **92/92** (R1: 91; +1 texture invalidation) |
| `check-links` | 19 files, 0 broken |
| Perf profile | 7/7, see below |

## Performance

These are SwiftShader numbers (median / p95, ms) after all R2 changes, compared with the R1
baseline in `PROFILING.md`.

| Scene | Scrub step R1 → R2 | Browser evaluate p95 | Browser compile p95 | Notes |
|---|---|---|---|---|
| a solids/shapes | 49/70 → 55/81 | 1.8 | 2.3 | +12 % median, within the 25 % noise band |
| b text | 60/145 → 35/68 | 3.6 | 7.1 | |
| c graph | 18/34 → 14/34 | 0.1 | 0.3 | CPU graph 419 → 345 ms median, cold open 545 → 406 ms, now including real noise generation (BUG-15) |
| d particles | 50/90 → 36/62 | 8.2 | 11 | |
| e 3D shadows | 1550/1620 → 870/958 | 0.3 | 0.5 | 3D is dominated by the shared machine's load |
| f mixed | 3731/3975 → 2039/2204 | 2.7 | 7.8 | |

- **Budgets** (adopted, plan §11.5):
  - 2D scrub p95 ≤ 150 ms: met (worst 81);
  - evaluate and compile p95 ≤ 16 ms: met (worst 11);
  - no median regression over 25 %: met.
- **Content-key hash (BUG-03):** a 1920×1080 buffer hashes in 5.5–6.3 ms median (max 11.4) the
  first time and about 0.002 ms when memoised. It is paid once per produced buffer, not per frame.
- **I420 conversion (BUG-18):** about 10.5 ms median per 1080p frame, against roughly 600 ms per
  exported frame on SwiftShader.
- **Graph export cost** (plan risk): graphs are evaluated once per export, because graphs have no
  time input until GAP-06. A 300-frame 1080p VP9 export with a full-frame graph layer took about
  3.4 minutes.

## UX changes

- **Viewport:** every kind gets a hover outline with a kind label (Solid, Shape, Text, Particles,
  3D scene, Composition, Group). Handles pivot about the selection centre, and a ghost previews the
  result during a drag.
- **Timeline:** custom scrollbar, Fit (zoom to fit), Ctrl/⌘+wheel zoom about the pointer,
  Shift+wheel and keyboard scrolling, and the view follows the playhead during playback.
- **Feedback:** a refused key move raises a warning naming the frames.
- **Skip reasons:** one wording everywhere, `“Layer”: reason`; the viewport banner lists up to three
  layers, then "and K more".

### Screenshots

Captured with `MF_CAPTURE_EVIDENCE=1 … ux-r2.spec.ts` (R2 states) and `MF_UX_STAGE=r2 … ux-baseline.spec.ts`
(the R1 grid, recaptured next to it). Everything is in
[`docs/evidence/renovation/r2-ux/`](../evidence/renovation/r2-ux/); compare with `r1-ux/` by file name.

| State | File |
|---|---|
| A text layer selected by clicking it, with outline, kind label and handles (BUG-02, BUG-19) | `r2-viewport-text-selected.jpg` |
| Timeline at maximum zoom, scrolled to frame 299 with the scrollbar (BUG-06/07) | `r2-timeline-scrolled-to-end.jpg` |
| One skip reason with the same words in the viewport banner, graph panel and inspector | `r2-skip-reason-consistent.jpg` |
| The R1 grid: 2 themes × 3 widths × 5 panels + first run | `{dark,light}-*.jpg` (32) |

These captures also surfaced BUG-19 and a new UX item, UX-12: the frame field clips three-digit
frames, so "299" shows as "29" (R8).

## Known gaps and limits (not R2 defects)

- `remediation-recording.spec.ts` can't run locally: Playwright's ffmpeg isn't in this sandbox.
  It passes in CI (run 46455785187).
- Hit-testing for image, graph and composition-ref layers is covered by unit tests, not by e2e:
  the UI can't create an image without a file picker, or a composition-ref at all (GAP-03).
- Multi-track key drag stays in R4 (BUG-10, second half).
- The WebM container still writes no Colour element. Decoders' default interpretation (BT.709) now
  matches the samples, so none is needed today; R7 should write one when MP4 lands.
