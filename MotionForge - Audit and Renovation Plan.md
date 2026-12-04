# MotionForge: Audit and Renovation Plan

| Field | Value |
|---|---|
| Status | **COMPLETED.** R1–R8 done (R1–R7 merged: R6 in PR #5, R7 with R8.8, R8.3 and R8.5 in PR #6; the rest of R8 in PR #7). Release candidate **1.0.0-rc.1**. Decisions D1–D9 resolved; **D10–D13 open for the owner** (§15): the SC 2.5.7 exceptions, a hardware-adapter measurement, a licence for MotionForge, and the `v1.0.0-rc.1` tag. Stage reports: [R1](motionforge/docs/renovation/R1_BASELINE.md), [R2](motionforge/docs/renovation/R2_RESULTS.md), [R3](motionforge/docs/renovation/R3_RESULTS.md), [R4](motionforge/docs/renovation/R4_RESULTS.md), [R5](motionforge/docs/renovation/R5_RESULTS.md), [R6](motionforge/docs/renovation/R6_RESULTS.md), [R7](motionforge/docs/renovation/R7_RESULTS.md), [R8](motionforge/docs/renovation/R8_RESULTS.md); [performance report](motionforge/docs/renovation/PERFORMANCE_REPORT.md); [UX inventory](motionforge/docs/renovation/UX_INVENTORY.md). |
| Authority | The single authoritative plan for the MotionForge renovation. Where it conflicts with an earlier planning document (§16), this document wins. |
| Audited revision | `main` @ `5ec10bcc4e93600f5005414d12da3fdf66711038` (single commit, clean tree) |
| Audit method | *(The audit itself, 2026-11.)* Read-only code inspection. No dependencies installed, no tests run, nothing measured. Every finding is labelled **Confirmed** (established by reading the code path) or **Suspected** (needs a reproduction). |
| Stage naming | Renovation stages are named **R1–R8** so they don't collide with the historical Stage 1–13 / Wave 0–12 numbering in `motionforge/docs/stage-reports/NUMBERING.md` (historical "Stage 13" is reserved there for an independent audit). |
| Date | 2026-11-30 |

---

## Contents

1. Executive summary
2. Repository and architecture summary
3. Key findings
4. Owner decisions incorporated
5. Corrections made to the original audit plan
6. Renovation principles and cross-cutting rules
7. Stage overview and dependency graph
8. Renovation stages R1–R8 (detailed)
9. Repository cleanup plan
10. Testing and verification strategy
11. Performance profiling protocol
12. External resources and dependency decisions
13. Postponed and rejected scope (with re-entry criteria)
14. Risk register
15. Decisions still requiring owner approval
16. Relationship to existing documentation
17. Appendix: evidence index

---

## 1. Executive summary

MotionForge is a WebGPU, Chromium-only, browser-based motion-graphics, compositing and 3D application. It's a pnpm monorepo in `motionforge/`: one React app and 19 packages, about 69k lines of source plus about 31k lines of tests.

**The engine is strong; the editor is incomplete.**

The engine core is well designed and should be preserved:
- rational-time animation;
- the deterministic evaluator;
- the render-plan compiler;
- the worker-owned WebGPU executor;
- persistence with journal, recovery and multi-tab guard;
- undo history;
- the export runner with verification.

The weaknesses fall into three groups:

1. **Disconnected subsystems.** Several features are built but not wired end to end:
   - Node-graph layers are **left out of every export**.
   - The GPU graph path has no production caller.
   - Graphs have no time input.
   - `composition-ref` layers exist in the schema but there's no way to make or switch compositions.
   - Material texture IDs exist with no UI.
2. **Missing editor basics:**
   - No layer delete, duplicate, reorder or rename.
   - No in/out points and no anchor point.
   - Solid colour and size are hard-coded.
   - Viewport selection and transform handles **only work for solid layers**.
   - The timeline cannot scroll horizontally.
   - Only properties that already have keys appear in the timeline.
3. **Hygiene and truthfulness:**
   - No CI.
   - Both READMEs are stale (one understates, one lists already-fixed defects as open).
   - The repository root holds about 114 logs, outdated source snapshots and screenshots, plus a 13 MB git bundle.
   - Sandbox home directories and 38 empty `trial` files are tracked.
   - Some tests write into tracked documentation.

**Plan in one line:** establish a verified baseline and clean the repo (R1), repair correctness (R2), complete the core editor (R3) and timeline (R4), then extend compositing/VFX (R5), 3D (R6) and export (R7), and finish with cohesion, QA and release readiness (R8). UI/UX work runs inside every stage.

---

## 2. Repository and architecture summary

| Area | Summary |
|---|---|
| Product root | `motionforge/` (pnpm@9.15.9 via corepack, Node 20 per `.nvmrc`). The repository root holds historical documents and clutter. |
| App | `motionforge/apps/motionforge/src` (about 23k lines). `App.tsx` is 2,001 lines. Render worker: `workers/render.worker.ts`. Preview: `renderer/PreviewLoop.ts`. |
| Packages | foundation: `core`, `ir`, `text` · domain: `doc` · platform: `persistence`, `gpu`, `runtime` · engine: `anim`, `audio`, `editor-core`, `eval`, `export`, `graph`, `project-store`, `render`, `render-ref`, `scene3d`, `sim` · authoring: `ui` |
| Pipeline | Document (schema v3 with migrations; v4 since R2, ADR-0014) → `@mf/eval` per-frame IR → `@mf/render/compile.ts` render plan → worker → `@mf/gpu` executor. 3D is rendered by `three/webgpu`, read back, and composited as an image. Export uses the same compile/worker path and an in-house WebM/EBML muxer. |
| Layering | Enforced by `tools/dependency-cruiser.cjs` and `tests/integration/*boundaries*.test.ts` |
| Tests | 82 unit, 10 integration, 38 e2e, 15 GPU, plus golden, perf and evidence suites, all under `motionforge/tests`. GPU suites run on SwiftShader. **There is no CI.** |
| Stack | React 18.3.1, Vite 6.3.5, TS 5.7.2, Vitest 2.1.8, Playwright 1.49.1, three ^0.187. Everything is exact-pinned except three and @types/three. |

**Keep as-is (strengths):**
- the `anim` rational time model;
- the `eval`/`render` separation;
- the GPU executor and device lifecycle;
- the `render-ref` CPU reference for parity testing;
- `editor-core` command bus and history (limit 200);
- persistence: journal, autosave, recovery, Web Locks write guard;
- export verification and tiled export;
- the product's habit of reporting skipped content honestly instead of hiding it.

---

## 3. Key findings

### 3.1 Findings that drive the plan

| ID | Sev | Finding | Status | Evidence | Stage |
|---|---|---|---|---|---|
| BUG-01 | Critical | Graph layers are skipped in every export. The export passes only decoded image pixels; the evaluator then reports "graph produced no image". | Confirmed → **fixed in R2** (`unit/export-graph-layers`, e2e J3 PNG/WebM; see `R2_RESULTS.md`) | `App.tsx:182`; `app/export-runtime.ts:141–166` (`prepare` only supplies `scene3dRenders`); `eval/src/evaluate.ts:872–885` | R2 |
| BUG-02 | High | Viewport hit-testing, hover and transform handles only consider `solid-rect` nodes. Shape, text, image, particle, graph and 3D layers can't be clicked or dragged. | Confirmed → **fixed in R2** (`unit/viewport-hit-test-kinds`, e2e J1; see `R2_RESULTS.md`) | `features/viewport/hitTest.ts:127–152`; `features/workspace/Viewport.tsx:305–424`; `tests/e2e/selection.spec.ts` uses solids only | R2 |
| BUG-03 | High | Texture cache key is `assetId:contentHash`. The hash reads 1 byte in 32, i.e. only the red byte of every 8th pixel. Graph/image changes that only touch other bytes reuse a **stale texture**. | Suspected (high confidence) → **fixed in R2** (`unit/texture-cache-key`, `gpu/texture-invalidation`; see `R2_RESULTS.md`) | `render/src/compile.ts:335–345`; `gpu/src/executor.ts:594,673,914`; `render/src/plan.ts` comment wrongly says SHA-256 | R2 |
| BUG-04 | Medium | Nodes beyond `IR_LIMITS.maxNodes` are dropped without a skip reason. | Confirmed → **fixed in R2** (`unit/evaluator-drop-paths`; see `R2_RESULTS.md`) | `eval/src/evaluate.ts` | R2 |
| BUG-05 | Low–Med | Effect tracks are pushed twice during evaluation. | Confirmed (impact unmeasured) → **fixed in R2** (`unit/evaluator-drop-paths`; see `R2_RESULTS.md`) | `eval/src/evaluate.ts` | R2 |
| BUG-06 | High | Timeline has no horizontal scroll. `setTimelineScroll` is never dispatched and overflow is hidden, so zooming in hides later frames. | Confirmed → **fixed in R2** (`unit/timeline-viewport`, e2e J8; see `R2_RESULTS.md`) | `features/timeline/TimelineEditor.tsx` | R2 |
| BUG-07 | Medium | Timeline `visibleFrames` goes stale on resize. | Confirmed → **fixed in R2** (`unit/timeline-viewport`, e2e J8; see `R2_RESULTS.md`) | `TimelineEditor.tsx` | R2 |
| BUG-08 | Low | Shortcut labels render as "⌘⇧+Z" (non-global replace in `formatChord`). | Confirmed → **fixed in R2** (`unit/format-chord`; see `R2_RESULTS.md`) | `commands/registry.ts` | R2 |
| BUG-09 | Low–Med | Graph skip reasons are dropped when no graph produced pixels. | Suspected → **fixed in R2** (`integration/preview-loop`; see `R2_RESULTS.md`) | `renderer/PreviewLoop.ts` (`graphReasons` only passed when `allPixels.size > 0`) | R2 |
| BUG-10 | Medium | Bezier handles unclamped (`setHandle`); `moveKeys` silently refuses collisions; dragging a key moves only that key's track. | Confirmed → **partly fixed in R2** (refused key moves; `unit/keyframe-integrity`). **Multi-track drag fixed in R4.6**: a drag moves every selected key across tracks and layers as one undo entry with relative timing kept (`unit/timeline-multikey`, `e2e/r4-timeline-keys`) | `commands/animCommands.ts`, `TimelineEditor.tsx` | R2 (integrity) / R4 (multi-track) |
| BUG-11 | Medium | Solid layers are a fixed 100×100 rectangle coloured by **layer index**, so reordering would recolour them. | Confirmed → **fixed in R3.3** (schema v5 solid `{ color, width, height }`, migration bakes the old look; editable in the Inspector since R3.5; see `R3_RESULTS.md`) | `eval/src/evaluate.ts:985–989` | R3 |
| BUG-12 | Low | Composition-ref time mapping uses float fps (possible drift at 29.97). | Suspected → confirmed by test, **fixed in R3.6**: exact rational floor `⌊f·pd·cn/(pn·cd)⌋` (`unit/precomp-engine`, e2e J2 precomp at 29.97 in 30; see `R3_RESULTS.md`) | `eval` `mapFrame` | R3 |
| BUG-13 | Low | 32-bit FNV `frameSignature` is used to skip renders; a collision would leave a stale preview frame. | **Fixed in R5**: confirmed by a birthday search — one solid at (128, 489) and at (307, 4) shared signature `8a072634` at frame 0. The signature is now 64-bit (two lanes); test `frame-signature.test.ts` | `ir/src/scene.ts`, `ir/src/content-key.ts` | R5 |
| BUG-14 | Medium | Evaluator skip reasons never reached the export queue: `createDocumentFrameSource.renderFrame` read `skipped` from the `EvaluatedFrame`, which has no such field, so a dropped layer finished as plain `Done`. *(Found in R2.)* | Confirmed, **fixed in R2** | `export/src/frame-source.ts`; `tests/unit/export-graph-layers.test.ts` | R2 |
| BUG-15 | High | The CPU graph executor drew `source.gradient` as a flat end colour and `source.noise` as flat white, because `rasterDraw` ignores draw geometry and ids. Graphs run only on the CPU, so preview, node thumbnails and export all showed it. *(Found by the R2 J3 parity test.)* | Confirmed, **fixed in R2** | `graph/src/execute.ts`; `tests/unit/graph-procedural-sources.test.ts` | R2 |
| BUG-16 | Medium | A viewport drag decided which properties to key from **every** layer's tracks, so dragging a static layer wrote keyframes whenever any other layer was animated. *(Found in R2.)* | Confirmed, **fixed in R2** | `App.tsx` `commitTransform` → `animatedPropertiesOf` (`commands/animCommands.ts`); `tests/unit/keyframe-integrity.test.ts` | R2 |
| BUG-17 | Low | A text layer with zero-width content (`hiddenByKinetic`) was dropped with no skip reason. *(Found in R2.)* | Confirmed, **fixed in R2** | `eval/src/evaluate.ts`; `tests/unit/evaluator-drop-paths-text-3d.test.ts` | R2 |
| BUG-18 | High | Every WebM export had shifted colours. The encoder received `RGBA` frames, which Chromium converts with BT.601, while decoders (including Chromium's `<video>` and `VideoDecoder`) read VP8/VP9 as BT.709. Pure green decoded as (0, 215, 1), and the export's own verifier rejected full-frame saturated content (mean error 13.67/255 > 12) after a 3-minute render. *(Found by the R2 J3 WebM decode-back.)* | Confirmed (measured in Chromium 131), **fixed in R2**: the export converts to BT.709 limited-range I420 itself and tags the frame | `export/src/encoders.ts`, `export/src/colour-convert.ts`; `tests/unit/video-colour-convert.test.ts`, e2e J3 WebM | R2 |
| BUG-19 | Medium | A text layer whose font face registered after it was first evaluated drew correctly but had no selection outline, couldn't be clicked, and showed no skip reason until the playhead moved. The render effect re-ran on `fontVersion`, but the viewport's hit-test evaluation didn't. In a fresh session this affects the first text layer. *(Found by the R2 UX capture; J1 had hidden it by moving the playhead to frame 30 for every kind.)* | Confirmed, **fixed in R2**: `fontVersion` added to the hit-test evaluation's dependencies | `features/workspace/Viewport.tsx`; e2e J1 "a new text layer is outlined and clickable without moving the playhead" | R2 |
| BUG-20 | Low | The audio demos size their solids through `scale` (a "360×360" solid is the 100×100 square at scale 360, so 36 000 px) and set a `fill` that solids never read, so they draw the index colour. Found in R3.3; their look is preserved by the v5 migration. | Confirmed, **fixed in R3.5**: the demos set `solid` content (own size and colour, centre anchor) and keep `scale` a multiplier around 1 | `apps/motionforge/src/app/demos.ts` `solid()`; `tests/unit/audio-demos.test.ts` | R3.5 |
| BUG-21 | High | A group's opacity was applied twice: the evaluator multiplied it into every child (`Resolved.opacity` was the chain product) *and* both renderers composited the group container at the group's own opacity, so a group at 50% drew its contents at 25% (measured: 138 vs 188 on a 13 background, reference renderer). The renderers' own tests build children by hand at opacity 1, so only going through the evaluator shows it. Groups had no UI until R3.4, which made it user-facing. *(Found while testing R3.4 ungroup.)* | Confirmed, **fixed in R3.4**: a child carries its own opacity; inheritance happens once, by nesting | `eval/src/evaluate.ts` `resolveLayer`; `tests/unit/group-opacity.test.ts` (document → evaluator → reference renderer) | R3.4 |
| BUG-22 | Low | A new solid's undo entry was labelled with the *project's* name ("Add Untitled Project"): `createSolidLayer` read `next.name` from the returned document. Invisible until R3.2 put undo labels in the Edit menu. | Confirmed, **fixed in R3.4** | `commands/layerCommands.ts` `createSolidLayer`; `layer-commands.test.ts` | R3.4 |
| BUG-23 | High | A `composition-ref` layer's placement was ignored: the evaluator drew the nested composition at the host origin, unscaled, whatever the layer's position, scale, rotation or `refWidth`/`refHeight`, and nothing clipped it to the precomp's bounds. Invisible until R3.6, because nothing in the UI could make a precomp. *(Found while testing R3.6.)* | Confirmed, **fixed in R3.6**: the placement is folded into the nested layers' world transforms and drawing is clipped to the composition's rectangle | `eval/src/evaluate.ts` composition-ref branch; `tests/unit/precomp-engine.test.ts`; e2e J2 | R3.6 |
| BUG-24 | Medium | The reference renderer applied a container's masks in identity space while the GPU path applied them through the container's transform, so a masked, transformed group or precomp clipped differently in the two. *(Found with BUG-23.)* | Confirmed, **fixed in R3.6** | `render-ref/src/compositor.ts`; `tests/unit/precomp-engine.test.ts` | R3.6 |
| BUG-25 | High | A finished **image sequence** export could never be saved: the export queue showed a Save button only for jobs with exactly one file, so a sequence (N files) finished as "Done" with no way to get the frames out of the browser, although `useExport` already saved N files. Present since the first commit; no test had saved a sequence. *(Found by the R3 J2 journey.)* | Confirmed, **fixed in R3**: "Save" for one file, "Save N files" for a sequence | `features/workspace/ExportPanel.tsx`; `tests/unit/export-panel.test.tsx`; e2e J2 | R3 |
| BUG-26 | Low | `animCommands` read and wrote a property's static value as `transform.<second path segment>`. For an effect parameter (`effect.fx-1.radius`) removing the last key wrote a junk `transform["fx-1"]` field and never restored the parameter, and a keyed edit recorded 0 as the value to restore. *(Found in R4.1.)* | Confirmed, **fixed in R4.1**: static values go through the property registry | `commands/animCommands.ts`; `tests/unit/property-registry.test.ts` | R4 |
| BUG-27 | Medium (latent) | The validator accepted only letters in track paths, but effect and mask ids are generated as `fx-1` / `mask-1`: a project with a track on an effect parameter failed validation on its next load ("damaged or incomplete"). No UI could key an effect parameter yet, so no user hit it; R4.2's stopwatches would have. *(Found in R4.1.)* | Confirmed, **fixed in R4.1** | `doc/src/validate.ts`; `tests/unit/property-registry.test.ts` | R4 |
| BUG-28 | Medium (latent) | Registry ranges were wider than the validator in three places: mask size and polygon radius allowed 0 (the validator rejects a mask that "covers nothing"), and Levels Input black/white could cross (`inHigh` must exceed `inLow`). An edit inside the editor's range saved a project that then failed to load. The Levels case was reachable from the existing effects panel; the other two only from R4.2's property tree. *(Found in R4.6 by the new registry↔validator agreement test.)* | Confirmed, **fixed in R4.6**: minimums 1; cross-parameter `below`/`above` rule in the effect catalogue, enforced by both editors | `anim/src/registry.ts`, `commands/stage4Commands.ts`, `commands/propertyCommands.ts`; `tests/unit/property-ranges.test.ts` | R4 |
| BUG-29 | Low | The R4.2 property tree labelled every field with its full path ("Transform Position X") although the row sits under its group heading, so in the Inspector's default width every label wrapped onto two lines and the tree read as a column of broken words. *(Found in R4.4 by a new readability check in `inspector-layout.spec.ts`; the same R4.2 change also made that spec's transform-label assertion fail in CI run 46622045285.)* | Confirmed, **fixed in R4.4**: visible label is the property ("Position X"); the input keeps the full accessible name via a new `ariaLabel` on `NumberField` / `Vec2Field` | `PropertyTree.tsx`, `ui/NumberField.tsx`, `ui/Vec2Field.tsx`; `tests/e2e/inspector-layout.spec.ts`, `tests/unit/number-field.test.tsx` | R4 |
| BUG-30 | Medium | Three of the four transport buttons (go to start, step forward, go to end) were Unicode media glyphs (⏮ ⏵ ⏭) and drew **nothing** on a system without a font carrying them — the Linux CI image among them: named for assistive technology, blank for everyone else. *(Found in R4.5 from a screenshot.)* | Confirmed, **fixed in R4.5**: inline SVG icons for every transport button | `timeline/TransportIcons.tsx`; `tests/e2e/r4-work-area.spec.ts` (BUG-30) | R4 |
| BUG-31 | Medium | Scrubbing a heavy project was slow because of the **graph editor**, not the timeline rows: on every playhead step it re-sampled every curve it shows at every visible frame (with no layer active, all of them — 600 curves × 300 frames at 200 layers) and re-rendered all its keys, because the app shell re-renders each step. Also quadratic per-step work in the timeline (each layer's tracks rebuilt by scanning all tracks) and in Key properties (layer-name and selection lookups). 200 layers: 305 ms per step, 104 long tasks up to 280 ms. *(Found in R4 by the timeline-performance check the plan's risk list asks for.)* | Confirmed, **fixed in R4**: curves memoised on tracks / view box / size; graph editor memoised with stable callbacks; the playhead read by two leaf components; per-layer tracks memoised; set lookups. 200 layers: 161 ms per step (1-layer floor here: 35 ms), 12 long tasks up to 71 ms | `graph/GraphEditor.tsx`, `timeline/TimelineEditor.tsx`, `graph/KeyframeControls.tsx`, `App.tsx`; `tests/unit/graph-scrub-cost.test.tsx`; `tests/e2e/r4-timeline-perf.spec.ts` (measurement) | R4 |
| BUG-32 | Medium | Text and particle nodes were not part of the frame signature: `signatureOfNode` had no branch for them and returned `unknown:<kind>:<id>`. A text colour, size or content edit (or any particle change) on a paused frame produced the same signature, so the preview and the worker skipped the frame and kept showing the old picture. | **Fixed in R5**: both kinds are signed field by field (contours and instance arrays hashed); test `frame-signature.test.ts` | `ir/src/scene.ts` | R5 |
| BUG-33 | Medium | The GPU path ignored **effect opacity** (the effect mix, spec §5.1) for every effect: the colour shader received it and never read it, and the blur, directional-blur and drop-shadow shaders never received it. An effect at 50% rendered at 100% in preview and GPU export while the CPU reference mixed it. Every GPU parity case ran at opacity 1, so nothing compared it. | **Fixed in R5**: every effect shader mixes with its input; a partially opaque separable blur keeps its input in a scratch target (`EffectPass.mixSource`); parity cases at 50% for all six effects | `gpu/src/pipeline.ts`, `gpu/src/executor.ts`, `render/src/compile.ts` | R5 |
| BUG-34 | Medium | The GPU **directional blur** disagreed with the reference by up to 56/255 over 816 px: it sampled from the pixel centre (`fragCoord`, x + 0.5) where the reference samples from the pixel index, which with a non-integer step lands on the neighbouring texel; it also used WGSL `round` (half to even) where the reference uses `Math.round`. Directional blur and drop shadow had no GPU parity case at all. | **Fixed in R5**: the shader uses the reference's grid and rounding; parity cases for both effects, including exact half-pixel offsets | `gpu/src/pipeline.ts`, `gpu/src/executor.ts` | R5 |
| BUG-35 | High | The GPU executor gave every pass that uploads storage data (mask points, blur and shadow kernels) **the same storage buffer at offset 0**. All passes of a frame are recorded into one command encoder and submitted once, and `queue.writeBuffer` runs before that submit, so every pass read the **last** pass's data: a layer with two blurs of different radii was off the reference by 209/255; two polygon masks in one frame both used the second one's points. A buffer grown mid-frame was destroyed under bind groups already recorded. No parity case had two such passes in one frame. | **Fixed in R5**: one storage buffer per pass, released when the next frame starts; parity cases `storage: …` (two blurs, blur then shadow, two polygon masks) | `gpu/src/executor.ts` | R5 |
| BUG-36 | Medium | **Mask modes disagreed between the renderers.** The spec and the reference started coverage at 1 for every chain, so a lone `add` mask (the UI's default mode) did nothing in the reference while the GPU clipped to it; and the GPU applied every `add` as a multiply, so `add, add` showed the intersection instead of the union. No parity case used `add`. | **Fixed in R5**: spec §3.1 amended (coverage starts at 0 when the first mask is `add`, the shared compositor convention); the GPU expresses a later `add` as a union through the unmasked layer (`MaskPass.unmaskedSource`); `mask-modes.test.ts` and three exact parity cases | `render-ref/src/compositor.ts`, `render/src/compile.ts`, `gpu/src/pipeline.ts`, `gpu/src/executor.ts`, `docs/specs/effects-and-blending.md` | R5 |
| BUG-37 | High | **Stale preview after editing a solid's effects, masks or blend, or anything inside a group or precomp.** The preview skips a frame whose signature equals the last one at the same frame, and the worker skips a plan whose signature it last drew; the solid signature ignored masks, effects and blend, and a container signed only its child *count* (`frame.nodes` is the top level of the tree, so children entered the signature nowhere else). Found while extending the signature for R5.3 mattes. | **Fixed in R5**: solids sign masks, effects and non-default blend (absent ones leave a v1 signature unchanged); containers sign every child recursively; 6 tests in `frame-signature.test.ts`, 5/5 mutants killed | `ir/src/scene.ts` | R5 |
| BUG-38 | Medium | **Text and particle layers could not reach their masks, effects or track mattes.** The renderer supports all three on every 2D layer kind, but the inspector offered the *Effects and masks* section only to shape, solid, image, group and precomp layers (`availabilityFor`), so on a text or particle layer they existed in the model and nowhere in the UI. *(Found in R5 while extending J5 to a text layer.)* | **Fixed in R5**: the section is offered for every 2D kind except 3D scenes; shape-only rows explain themselves on other kinds; `inspector-availability.test.ts` (2/2 mutants killed), J5 e2e | `workspace/InspectorShell.tsx` | R5 |
| BUG-39 | Low | **Effect-stack and track-matte controls were below the WCAG 2.2 AA target size.** The effect rows' move / remove / enable buttons were 18×18 px and the inspector's selects about 20 px tall, so axe `target-size` (SC 2.5.8) failed as soon as a layer had an effect. No earlier axe scan included a populated effect stack. *(Found by the R5 UX-track axe scan.)* | **Fixed in R5**: 24 px icon buttons and a 24 px minimum select height; `e2e/ux-r5` axe scan (both themes), 2/2 CSS mutants killed | `workspace/Panels.module.css` | R5 |
| BUG-40 | Medium | **Graph-parameter tracks were not registry properties.** `graph.<node>.<param>` tracks (R5.1) were keyed from the node inspector, but every command that asks the property registry ignored them: a graph colour key could not be moved, eased or deleted from the timeline, moving the layer left its graph keys behind, paste skipped them, and timeline rows showed the raw path. *(Found by the R5 post-sign-off audit.)* | **Fixed (R5 audit)**: `commands/layerProperties.ts` resolves a layer's properties as the registry plus its graph's animatable parameters, used by every key, paste, layer-time and typed-track command, the value sampler, the node inspector and the timeline label; `unit/graph-param-registry` (8 tests, 3 fail without the fix), 9/9 mutants killed | `commands/typedTrackCommands.ts`, `keyCommands.ts`, `TimelineEditor.tsx` | R5 |
| BUG-41 | Low | **Effect and particle sliders were below the WCAG 2.2 AA target size** (3 px tall). No axe state had an effect body open. *(Found by the R5 audit's new axe state.)* | **Fixed (R5 audit)**: 24 px slider height; `e2e/ux-r5` axe state `effect-body-presets`, 1/1 CSS mutant killed | `workspace/Panels.module.css` | R5 |
| BUG-42 | Medium | **A 3D object's static opacity was ignored.** The evaluator rendered opacity 1 unless the opacity was animated; the authored value (the base colour's alpha) never reached the renderer. *(Found while making opacity keyable, R6.4.)* | **Fixed (R6)**: the evaluator uses `baseColor[3]` when no track overrides it; `unit/scene3d-registry` (BUG-42 block) | `eval/src/scene3d.ts` | R6 |
| BUG-43 | Medium | **The 3D scene hash was 32 bits and collided**, so the on-demand viewport (R6.6) and the preview's 3D cache could skip a changed scene. | **Fixed (R6)**: `hashString64`, the frame signature's hash (BUG-13); `unit/scene3d-hash` | `platform/scene3d-runtime.ts` (`hashSceneNode`) | R6 |
| BUG-44 | High | **Material textures never reached a material.** The cache factory created the material before the texture was uploaded and dropped the binding, so every textured object drew untextured, in all three renderers. *(Found by the first R6.3 test.)* | **Fixed (R6)**: textures are uploaded before the material is retained; `unit/scene3d-textures` (4 fail without the fix), GPU `scene3d-model` textured box | `scene3d/src/graph.ts` | R6 |
| BUG-45 | High | **Every 3D layer reached the screen without its sRGB encoding.** three renders linear light. The runtime's `rgba8unorm` target stored those values unencoded, and the viewport and the compositor both treat the readback as sRGB bytes (the `Scene3DRender` contract). Result: 3D layers were darker and more saturated than authored in the viewport, the preview and every export. A linear 0.2 grey showed as 51, not 124; the crate's orange showed (77, 19, 3). The background was also passed to three as if it were sRGB, so it was decoded twice. *(Found by J4's colour check, R6.5.)* | **Fixed (R6)**: `rgba8unorm-srgb` targets (encoded once, on write); the background is encoded before `setClearColor`. GPU `scene3d-model` exact-colour scene (centre 255,51,0 → 255,124,0); `unit/scene3d-runtime-targets`; `unit/scene3d-graph` (2 fail without the fix); J4; mutations 2/2 | `platform/scene3d-runtime.ts`, `scene3d/src/port.ts` | R6 |
| BUG-46 | Low | **A model object with no asset, or one naming a missing or non-model asset, loaded without complaint** and drew nothing. Only the evaluator's "not loaded" note showed it, and that reads as "still loading". | **Fixed (R6)**: the document validator refuses it, naming the object, as it does a layer's undeclared `assetId`; `unit/scene3d-model-doc` (fails without the fix); mutations 2/2 | `doc/src/validate.ts` | R6 |
| BUG-47 | Medium | **A late 3D render could replace a newer preview frame.** Each `present` call starts an asynchronous 3D render, and each one submitted its frame when it finished. When the same frame was requested again (because the models or images had just arrived), the two could finish out of order, and the older picture stayed on screen for good. *(Found by J4 after a reload.)* | **Fixed (R6)**: results are published in request order; a result older than one already published is dropped (dropping every superseded request would starve playback). `unit/preview-loop-3d-order` (fails without the fix); mutations 2/2 | `renderer/PreviewLoop.ts` | R6 |
| BUG-48 | Medium | **A 3D render requested while the runtime was starting was refused** ("the 3D renderer is not ready"). Only the first caller awaited start-up. In the preview that answer stood until something else changed, so a reloaded 3D layer could stay undrawn. *(Found by J4 after a reload, once BUG-47 was fixed.)* | **Fixed (R6)**: every caller awaits a starting runtime; `unit/scene3d-export-startup` (fails without the fix); mutation 1/1 | `app/scene3d-export.ts` | R6 |
| BUG-49 | Medium | **Every modal dialog pulled focus back to its first control whenever the app re-rendered.** The dialog's focus effect depended on `onClose`, and every caller passes an inline arrow, so each render (render status, a decode finishing, autosave) re-ran it: focus went back to the opener, then to the first control. Typing in a later field could land in the first one; J4 saw composition width "320180". *(Found by J4's R6.7 journey, where a decode finishes while the settings dialog is open.)* | **Fixed (R6)**: the dialog reads the latest `onClose` from a ref and moves focus only when it opens; `unit/dialog-focus` (fails without the fix); mutation 1/1 | `packages/authoring/ui/src/components/Dialog.tsx` | R6 |
| BUG-50 | Medium | **Texture slots offered only images already declared in the document**, so an image just imported into Media (as the panel advises) could not be picked for a material. *(Found in R6.)* | Confirmed, **fixed in R6**: the slot lists the media library too and declares the image on use | `commands/scene3dCommands.ts`, `App.tsx`; `unit/scene3d-textures` "[BUG-50]", `e2e/ux-r6` | R6 |
| BUG-51 | Medium | **`KHR_texture_transform` was accepted but silently ignored on model import.** gltfpack (and other quantizing tools) rely on it to scale integer UVs back to the image, so such a file drew its texture at the wrong scale (about 16× for the crate), with no warning; hand-made texture atlases were wrong the same way. *(Found in the R6 follow-up F4 while testing meshopt files.)* | Confirmed, **fixed (F4)**: the transform is baked into each mesh's UVs (spec order T·R·S, the rotation sign of the spec's worked example); maps of one material that disagree, or a transform that selects a second UV set, are reported | `packages/engine/scene3d/src/gltf.ts`; `unit/scene3d-gltf-compressed` "BUG-51", GPU `scene3d-model` "F4" | R6 follow-up |
| BUG-52 | High | **Long high-resolution sequence exports lost the GPU device part-way.** Each frame created two new 1920 × 1080 `OffscreenCanvas`es (PNG encode, then decode for verification). Chromium backs a 2D canvas with GPU-process memory that is reclaimed only on garbage collection, so the GPU process grew ~17 MB per frame (measured, empty composition) until SwiftShader lost the device near frame 190; the job then failed verification (correctly, but no 300-frame 1080p sequence could be exported). *(Found in R7 by the 300-frame 1080p ZIP acceptance test.)* | Confirmed, **fixed in R7**: one reusable canvas per role, CPU-backed (`willReadFrequently`), resized only when the size changes; decode draws with `copy`. GPU process flat at ~235 MB over 300 frames; the export is also ~2.4× faster | `packages/engine/export/src/platform.ts`; `unit/export-canvas-reuse` "[BUG-52]", `e2e/r7-export` (300-frame 1080p ZIP) | R7 |
| BUG-53 | Low | **A still was named with a meaningless sequence index after its frame.** `runStill` built `still-<composition>-<frame>` and then passed it through `sequenceFileName(…, 0, 1)`, which appends an index: `still-<id>-0000-0000.png`. Harmless-looking while every still was frame 0; once R7.5 let a still be any frame, frame 12 was saved as `…-0012-0000.png`, which reads as two frames. *(Present since the first upload; found in R7 by the keyboard walkthrough in `e2e/ux-r7`.)* | Confirmed, **fixed in R7**: the stem is the composition and the frame (`still-<id>-0012.png`), padded to four digits and never truncated | `packages/engine/export/src/runner.ts`; `unit/export-still-name` "[BUG-53]", `e2e/ux-r7` keyboard walkthrough, J2 still at frame 5 (now checks the whole suffix) | R7 |
| BUG-54 | Low | **Export queue rows carried `aria-selected` with no role that allows it** (axe `aria-allowed-attr`, critical). The attribute was used to highlight the running job; on a plain row it is invalid ARIA and assistive technology may ignore or misreport it. *(Present before R7; found by the R7 axe scan of the export dialog and queue, both themes.)* | Confirmed, **fixed in R7**: the running job is marked `aria-current="true"` (valid on any element), styled the same | `features/workspace/ExportPanel.tsx`, `Panels.module.css`; `unit/export-panel` "(BUG-54)", `e2e/ux-r7` axe | R7 |
| BUG-55 | Low | **The export panel's text buttons were drawn in a fixed 24 × 24 px icon box.** Every text button in the panel ("Clear finished", "Save", "Cancel", "Dismiss", and R7's "Playhead", "Save as preset", "Delete preset …") used `.layerToggle`, the layer row's icon-button class, so the text spilled out of its own button: "Clear finished" wrapped onto two lines over the queue, and "Save as preset" ran past the panel edge. *(The four queue buttons present before R7; found in R7 by the UX screenshots at 1440 and 900 px.)* | Confirmed, **fixed in R7**: they are the shared `Button` (small), with a 24 px minimum target and no wrapping | `features/workspace/ExportPanel.tsx`, `Panels.module.css` (`.textButton`); `unit/export-panel` "(BUG-55)", `e2e/ux-r7` (every text button holds its text, is ≥ 24 px tall and ends inside the panel, at 1440 and 900 px) | R7 |
| BUG-56 | Medium | **Every finished export was copied on its way into the store of finished files**, so it briefly needed twice its size; an in-memory ZIP needed three times (its chunks, the joined archive, and this copy). `createExportArtifactStore.append` copied each file (`bytes.slice()`) to avoid pinning a large buffer behind a small view, which also copied every whole buffer a runner handed over. *(Present since the first upload; found in R7 by the R7.6 memory harness: a 95.6 MiB in-memory archive peaked 296 MiB above the baseline.)* | Confirmed, **fixed in R7**: a file that owns its whole buffer is taken over (`deliverFile` hands ownership to the sink); a view into a larger buffer is still copied. The ZIP join also drops each chunk as soon as it is copied | `apps/motionforge/src/app/export-artifacts.ts`, `packages/engine/export/src/runner.ts`; `unit/export-artifacts` "(BUG-56)", `perf-browser/export-memory` | R7 |
| BUG-57 | Low | **The Audio panel's number fields could fall under the 24 px target size.** Their height came from the font alone: 24 px with the local fonts, 21 px with CI's (axe `target-size`, serious, on `audio-clip-start`, `audio-clip-gain`, `audio-hop-size`, `audio-band-count`). *(Present before R7; found in R7 by the CI run of the R7 axe scan, run 46930427283, the first CI scan of the Audio panel with a clip selected.)* | Confirmed, **fixed in R7**: the fields have a 24 px minimum height of their own. A first fix applied the rule to every parameter row and pushed a force-field row's controls over its Remove button (caught by `e2e/particle-layer`), so it is scoped to these fields | `features/workspace/AudioPanel.tsx`, `Panels.module.css` (`.fieldInput`); `e2e/ux-r7` "(BUG-57)" (computed min-height and measured height), axe | R7 |
| BUG-58 | Low | **A note about a layer that is drawn was called an omission.** The evaluator reports notes and omissions in one `skipped` list. The viewport caption headed every entry "N layers are not drawn", and the inspector prefixed it "Not drawn on this frame". So an environment map still decoding ("lit by its lights only", R6.7), a model that is not loaded on a layer whose other objects draw, and R8.8's missing clip ("shown at rest") all told the user that a visible layer was not drawn. *(Present since R6.7; found in R8 while adding R8.3's font-substitution note, which would have been the fourth.)* | Confirmed, **fixed in R8**: entries for drawn layers carry `drawn: true`. The caption lists omissions and notes separately ("1 layer is not drawn — …. 1 note — …"). The inspector says "On this frame: …" for a note, and the preview loop's merge with the 3D runtime keeps the flag | `eval/src/evaluate.ts` (`SkippedLayer`), `features/workspace/skip-presentation.ts`, `renderer/PreviewLoop.ts`; `unit/skip-presentation`, `unit/preview-loop-3d-order` "(BUG-58)", `unit/scene3d-animation-doc`, `e2e/text-layer` (R8.3) | R8 |
| BUG-59 | Low | **A frame whose picture did not change kept the previous frame's notes.** The preview loop skips a frame whose compiled signature is unchanged, and it returned before publishing that evaluation's `skipped` list. A change that alters the notes but not the pixels left the caption stale, in both directions. *(Present since the signature skip (Stage 3); found in R8 by R8.3's e2e. A Noto Sans text layer pointed at a missing font draws the same glyphs, because the fallback is Noto Sans, so its note never appeared.)* | Confirmed, **fixed in R8**: an unchanged frame publishes its notes when they differ, without a redraw | `renderer/PreviewLoop.ts` (`sameSkips`); `unit/preview-loop-notes` (fails without the fix: the caption stays empty), `e2e/text-layer` | R8 |
| BUG-60 | Medium | **An animated model's preview did not follow the playhead.** The 3D layer's content hash is part of the preview's frame signature (BUG-43), and the first R8.8 build did not include the model's clip and clip time in it. Moving the playhead changed the pose but not the signature, so the preview loop skipped the frame and kept showing the previous pose. *(Introduced and found during R8.8 development, before any commit; recorded because the signature skip silently hides it, and `e2e/r8-animation` plus `unit/scene3d-hash` now guard it.)* | Confirmed, **fixed in R8.8**: the hash signs `[clip, time]` for each animated object; the same pose hashes the same, so a paused frame is still skipped | `platform/scene3d-runtime.ts` (`hashSceneNode`); `unit/scene3d-hash` "(R8.8)" (BUG-60), `e2e/r8-animation`; mutation "hash ignores the pose" killed by both | R8 |
| BUG-61 | Medium | **At 320 px wide, controls were clipped off screen** (SC 1.4.10 Reflow). The drawer header actions, the transport, "Package project", the empty-composition card, the playhead slider, "Add layer" and the drawer's right edge were cut by the app shell, which clips. A person at 400 % zoom on a 1280 px screen could not reach them. *(Present since Stage 12's reflow pass, which checked the page did not scroll sideways but not that each control stayed on screen; found by R8.2's measured 320 px test.)* | Confirmed, **fixed in R8.2**: the top bar wraps and stays pinned to the top, the status bar wraps, the drawers fit between the rail and the edge, and below 520 px the shell is a vertical page (the stage keeps 260 px and the timeline dock 540 px) that scrolls vertically and never sideways, instead of a fixed frame that clips | `Workspace.module.css`, `TopBar.module.css`, `StatusBar.module.css`, `Viewport.module.css`, `styles/global.css`; `e2e/r8-reflow` (10 tests); mutations 7/7 killed | R8 |
| BUG-62 | Low | **A drawer opened 44 px to the right of the rail**, so its right edge ran off a 320 px screen. It was an absolutely positioned grid item with a `grid-column`, whose `left` is measured from its grid area, not the container. *(Present since Stage 12; found by R8.2.)* | Confirmed, **fixed in R8.2**: the drawer is positioned from the container | `Workspace.module.css`; `e2e/r8-reflow` "the … drawer loses no control" | R8 |
| BUG-63 | Medium | **3D viewport navigation was pointer-only** (SC 2.1.1 Keyboard). Orbit, pan and dolly needed a mouse drag or a wheel. *(Present since R6; found by R8.2's keyboard audit.)* | Confirmed, **fixed in R8.2**: with the 3D viewport focused, arrows orbit, Shift+arrows pan, `+` / `-` dolly and `0` resets the view. The keys move only the editor's navigation view, never the scene camera | `features/viewport3d/orbit.ts` (`orbitKey`), `Viewport3D.tsx`; `unit/scene3d-orbit`, `e2e/r8-keyboard`; mutations 6/6 killed | R8 |
| BUG-64 | Low | **The keyboard shortcuts dialog could not be scrolled from the keyboard.** Its body overflowed in short windows and had no focusable element, so a keyboard user could not read the rest of the list. *(Present since Stage 12; found by R8.2.)* | Confirmed, **fixed in R8.2**: a shared `Dialog` whose body overflows makes the body a focusable, labelled region. A body that fits is not a tab stop | `packages/authoring/ui/src/components/Dialog.tsx` (`scrolls`, with a ResizeObserver guard for jsdom); `e2e/r8-keyboard` "dialog body"; mutations 2/2 killed | R8 |
| BUG-65 | Medium | **At 320 px, "fit" fell back to 12.5 % and the 2D canvas had no keyboard pan or zoom.** The fit snapped down to the zoom ladder, which stops at 12.5 %, too large to fit a 1080p frame in a 320 px stage, so the frame was cut. Pan and zoom were pointer or wheel only (SC 2.1.1). *(Present since Stage 12; found by R8.2.)* | Confirmed, **fixed in R8.2**: fit uses the exact fitting zoom when the ladder has nothing small enough. With the 2D view focused, arrows pan 40 px (Shift 160 px), `+` / `-` step the zoom and `0` refits | `features/workspace/Viewport.tsx` (`ZOOM_STEPS`, `zoomBy`, `onWrapKeyDown`); `e2e/r8-keyboard`; mutations 5/5 killed | R8 |
| BUG-66 | Low | **Some targets were under 24 × 24 CSS px** (SC 2.5.8 Target size (minimum)): the notice dismiss button (20 px), the graph header controls (19 and 21 px), "Frame selected" / "Fit" (21 px), the current-frame field (21 px) and the shared number field (22 px). *(Present before R8; found by R8.2's measured target-size test.)* | Confirmed, **fixed in R8.2**: each is 24 px from its own style. The 12 px timeline scrollbar is kept under the criterion's "equivalent" exception (the Current frame field scrolls the view to any frame, and Zoom to fit shows all of it). A 24 px scrollbar was tried and dropped: in short docks it took the room the track rows need | `ui.css`, `Graph.module.css`, `Timeline.module.css`, `Workspace.module.css`; `e2e/r8-wcag` (target size, and "the timeline scrollbar's equivalent"); mutations 5/5 killed | R8 |
| BUG-67 | Medium | **Five inspector panels and the node graph's parameter inspector had numeric fields of their own, with different behaviour.** The Particle panel, the model's Animation fields, the Effects panel and the node graph's number parameters committed on every keystroke, so one typed value was several undo entries. The effect sliders recorded one undo entry per drag step. The Text panel's fields clamped while typing, so 0.5 could not be typed into Leading (min 0.1): the "0" became 0.1. The Audio, layer timing, Text and Effects fields lacked arrow-key steps, label scrub and Escape. *(Present since each panel was added, Stages 4–8 and R6–R8.8; found by R8.1's component survey.)* | Confirmed, **fixed in R8.1**: every numeric field that edits the document is `@mf/ui`'s `NumberField` (commit on Enter or blur, clamp on commit, arrows, scrub, Escape). An effect slider drag is one undo gesture. Draft forms checked on Apply (Composition settings, the export form) and the Current frame field (navigation, not an edit) keep native number inputs | `ParticlePanel.tsx`, `graph/NodeGraphEditor.tsx`, `ModelAnimationFields.tsx`, `AudioPanel.tsx`, `LayerTimingFields.tsx`, `TextPanel.tsx`, `EffectsPanel.tsx`, `App.tsx` (`effectsGesture`); `e2e/r8-cohesion` (5 tests), `unit/model-animation-fields`, `unit/graph-param-ui` "(R8.1, BUG-67)"; mutations 4/4 killed | R8 |
| BUG-68 | Low | **The inspector's key–value values were cut off with an ellipsis** (SC 1.4.12 Text spacing): under the criterion's spacing (line height 1.5, paragraph 2 em, letter 0.12 em, word 0.16 em) the Modified timestamp no longer fit and the end of it could not be read anywhere else. *(Present before R8; found by R8.2's measured text-spacing test.)* | Confirmed, **fixed in R8.2**: `.kv dd` values wrap (`white-space: normal; overflow-wrap: anywhere`) instead of truncating | `Panels.module.css`; `e2e/r8-wcag` "the criterion's text spacing cuts off no text"; mutation 1/1 killed (`tmp/mut/r8-a11y-2.json`) | R8 |
| BUG-69 | Low | **An informational notice faded after 5 s with no way to keep it** (SC 2.2.1 Timing adjustable). Errors stayed, but a success or info notice could vanish before a slow reader finished it, and the R8.2 checklist said "no time limits". *(Present before R8; found by R8 while checking UX-07.)* | Confirmed, **fixed in R8**: Appearance → Preferences → "Keep notifications until I dismiss them" turns the fade off (the SC's "turn off" option), stored per browser | `store.ts`, `config.ts`, `InspectorPanel.tsx` (`DiagnosticsPanel`); `e2e/r8-ux` "BUG-69"; mutation 1/1 killed | R8 |
| BUG-70 | Low | **A control scrolled into view could stop flush with the window's edge, cutting off its focus ring** (SC 2.4.11). With fractional layout (the SC 1.4.12 spacing) and whole-pixel scroll offsets, a transform field at 320 × 256 ended at 255.5 px locally and 256.5 px in CI. *(Exposed by R8.2's page-scrolling 320 px layout; found by CI on `5bc0537`, `stage12-spacing-focus`.)* | Confirmed, **fixed in R8**: focusable controls have `scroll-margin-block: 8px`, so focus and scrollIntoView stop 8 px short of the edge | `global.css`; `e2e/r8-ux` "BUG-70" (ring fully inside), `e2e/stage12-spacing-focus`; mutation 1/1 killed | R8 |
| BUG-71 | Low | **"Add node" put the first node above the visible graph canvas, under the toolbar** when the canvas was shorter than two card rows (≈ 248 px), so the toolbar covered its output port. The 2 × 4 grid was also off-centre (88 px right, 14 px high) despite its comment. At the pre-R8 default (a 245 px canvas) the first node was already 2 px hidden. *(Exposed by R8's UX-06 layout change; found by `e2e/node-graph` and `stage12-keyboard`.)* | Confirmed, **fixed in R8**: placement is one pure function, `toolbarNodePosition`, which centres the block and never starts it above or left of the view; a row that does not fit goes below | `editor-state.ts`, `NodeGraphEditor.tsx`; `unit/graph-toolbar-placement` (11; 7 failed on the old arithmetic) | R8 |
| BUG-72 | Low | **`motionforge/.nvmrc` said `node 20`, which `nvm use` cannot read.** GitHub's setup-node accepts that form (it also reads asdf's `.tool-versions` syntax), so CI stayed green, but `nvm use` in `motionforge/` answered "You need to run `nvm install`" with Node 20 installed. Present since the first upload. *(Found while writing the setup guide, D11.)* | Confirmed, **fixed in R8**: the file holds `20` | `.nvmrc`; `unit/toolchain-pins` (2; both failed on `node 20`); checked with nvm 0.41.0 (`nvm use`: exit 3 before, "Now using node v20.20.2" after) | R8 |
| BUG-73 | Medium | **The production build carried none of the third-party licence texts, and the About dialog described "Stage 1".** `THIRD_PARTY_NOTICES.md` listed MIT, Apache-2.0 and OFL-1.1 components, but `dist/` held only the React and three.js banners that minification keeps: no text for harfbuzzjs, HarfBuzz, meshoptimizer or Draco (Apache-2.0 §4(a) asks for a copy of the licence), and none of the Unicode data HarfBuzz compiles in. About still said "Stage 1 — application foundation" and that animation, effects, text, audio and 3D were "not present yet", and `e2e/app` required that wording. *(Found while writing the licence guide, D12.)* | Confirmed, **fixed in R8**: a Vite plugin writes every licence text and the notices index into `dist/licenses/` (and serves them in dev); About is current and links them; three texts no package ships are kept in `motionforge/licenses/` | `vite-plugins/licenceNotices.ts`, `Dialogs.tsx`, `THIRD_PARTY_NOTICES.md`; `unit/licence-notices` (3; 2 failed before the plugin was wired and the index updated), `e2e/app` About test (fetches every listed file from the built app) | R8 |
| GAP-01 | High | No layer delete, duplicate, reorder, rename or clipboard. `setLayerLocked` is never called from the UI. No parenting UI. | Confirmed → **fixed in R3.2/R3.4** (see `R3_RESULTS.md`) | `commands/registry.ts` (20 commands, none for layers) | R3 |
| GAP-02 | High | No layer in/out points or trim; no 2D anchor point. | Confirmed → **schema and evaluator fixed in R3.3**, anchor editable in the Inspector (R3); in/out **trim editing** is timeline work and moves to R4 (see `R3_RESULTS.md`) | `doc/src/schema.ts` | R3 |
| GAP-03 | High | Single composition only. `primaryComposition` is used 21 times and writes go to `compositions[0]`, so `composition-ref` is unusable from the UI. | Confirmed → **fixed in R3.1/R3.5–R3.7** (active composition, composition management, precomps, export picks the composition; see `R3_RESULTS.md`) | grep of `primaryComposition` | R3 |
| GAP-04 | High | Timeline rows only exist for properties that already have keys; there's no stopwatch/add-key; no loop, work area, markers or step-back (`useTransport` ignores `rangeEnd`). | Confirmed | `TimelineEditor.tsx`, `useTransport.ts` | R4 |
| GAP-05 | Medium | Colours, mask geometry/feather, text size and graph parameters can't be animated (scalar tracks only). | Confirmed → **fixed**: R4 (typed tracks, registry properties) and **R5.1** (graph parameters, ADR-0018) | `anim/src/*`, `eval` | R4/R5 |
| GAP-06 | Medium | Graphs have no time input; graphs using `input.layer` are skipped in preview. | Confirmed → time input and per-frame evaluation **fixed in R5.1**; `input.layer` stays an explicit, named skip (**R5.2 decision, ADR-0019**) | `renderer/graph-pixels.ts`, `graph/src/registry.ts` | R5 |
| GAP-07 | Medium | No track mattes, glow, gradient or generator effects. | Confirmed → **fixed in R5.3/R5.4**: four matte modes; glow, gradient ramp, fill, tint (schema v7, ADR-0020) | `doc/src/schema.ts` (`EffectType`, 6 values) | R5 |
| GAP-08 | High | 3D: no ray-cast picking; objects move only by ± nudge buttons; no texture UI; no model import. | Confirmed | `features/viewport3d/Viewport3D.tsx:391–576`; `Scene3DPanel` | R6 |
| GAP-10 | Medium | Audio clips belong to the project, not a composition, and are timed against the first composition. Exporting another composition mixes the same clips at that composition's frame rate and length. *(Found in R3; owner decision at R3 sign-off: acceptable only because it is scheduled.)* | Confirmed | `app/store.ts` `rebuildGrids`; `features/workspace/AudioPanel.tsx` | R7 |
| GAP-09 | High | Export: WebM only. Sequences arrive as N separate downloads (M-11). | Confirmed | `export/src/jobs.ts`, `capabilities.ts`, `app/useExport.ts:401–432` | R7 |
| ARCH-01 | Medium | The app imports 7 workspace packages it doesn't declare (they resolve via Vite/TS aliases only). | Confirmed | `apps/motionforge/package.json` vs imports | R1 |
| ARCH-02 | High | `App.tsx` is a 2,001-line god component with orphaned JSDoc around lines 455–700. | Confirmed | — | R3 (incremental) |
| ARCH-03 | Medium | GPU graph bridge (`graph/src/render-bridge.ts`) has no production caller; preview evaluates graphs on the CPU every frame, twice when 3D layers exist. | Confirmed → **R5**: the per-frame renderer caches by plan signature, so the second evaluation after a 3D render is a cache hit (no re-execution); the GPU bridge stays unwired, as the §4.2 gate is not met (**ADR-0021**) | `tests/unit/graph-bridge.test.ts` is the only user; `PreviewLoop.ts` | R5 (gated) |
| ARCH-04 | Low | Duplicate `@mf/text` alias in `vite.config.ts`; product files named after project stages (`Stage4Panel.tsx`, `stage4Commands.ts`). | Confirmed → alias fixed in R1; stage-named files **renamed in R5.7** | — | R1 / R5 |
| TEST-01 | Medium | E2E/GPU specs write screenshots and JSON into tracked `docs/evidence/**`. | Confirmed | `tests/e2e/correction-evidence.spec.ts:41+`, `stage12-*.spec.ts`, `tests/gpu/scene3d-golden.spec.ts` | R1 |
| TEST-02 | Medium | 47 `waitForTimeout` calls across 15 e2e files (flake risk; one known flake in `export.spec.ts`). | Confirmed | `tests/e2e` | R1–R8 (as touched) |
| TEST-03 | High | No CI configuration of any kind. | Confirmed | no `.github/` | R1 |
| DOC-01 | Medium | Root `README.md` is the original Phase-0 brief, not a product README. | Confirmed | `README.md` | R1 |
| DOC-02 | Medium | `motionforge/README.md` lists as broken things that are fixed: 3D in preview, multi-clip audio, directional blur / drop shadow on GPU, C-5/6/7/9. Its "What works today" still describes Stage 1. | Confirmed | `platform/audio-playback.ts:173–249`; `Viewport.tsx:90,182`; `gpu/src/executor.ts` ~1095–1120; `docs/audit/CORRECTION_STAGE_1_REPORT.md:15–16,96–99` | R1 |
| DOC-03 | Low | `docs/ARCHITECTURE.md` is stale: says schema v1 (actual v3), test counts 64/19/10 (actual 82/38/15), "no depth-aware compositing" (H-10 fixed), "no keyframes/graph". | Confirmed | `docs/ARCHITECTURE.md:500–520` | R1 |

### 3.2 README requirements vs implementation (condensed)

| Capability | Status |
|---|---|
| Project save/load, autosave, crash recovery, multi-tab guard | Fully implemented |
| Undo/redo | Fully implemented |
| WebGPU rendering (Chromium) | Fully implemented; evidence is SwiftShader only |
| Keyframes (linear, hold, bezier, stepped) | Functional but incomplete (scalars only; no add-key UI) |
| Timeline | Significant limitations |
| Layer editing | Partial (no layer operations) |
| Node compositor | Functional in preview; **broken in export** |
| Effects (6) | Functional; small catalogue |
| Masks | Partial (not animatable) |
| Text, kinetic presets | Functional (no fallback face) |
| Particles | Functional, CPU only |
| Audio (multi-clip mix, bindings) | Functional (README is stale) |
| 3D primitives, lights, cameras, depth placement | Functional (manipulation and import missing). **R6:** picking, drag gizmo, 3D key authoring, texture slots, glTF/GLB import and HDR environment lighting shipped (README 3D row; `R6_RESULTS.md`) |
| Multiple compositions / precomps | UI missing |
| Video layers | Placeholder (schema value only) — **postponed** |
| Expressions, beat detection | Missing — **postponed** |
| Export | PNG/JPEG still and sequence, WebM. MP4 and ZIP missing (approved, R7) |
| Firefox/Safari | Out of scope — **postponed** |

Undocumented but implemented: depth placement (H-10), kinetic text presets, audio-to-property bindings, tiled export, export verification, multi-tab write guard.

---

## 4. Owner decisions incorporated

### 4.1 Approved (included in the plan)

| Decision | Where |
|---|---|
| Repository cleanup, dedup, organisation (preserving assets, tests, history, functionality) | R1, §9 |
| Fix broken, incomplete and disconnected functionality before major new features | R2 |
| Repair node-graph integration with rendering and export | R2 (export), R5 (time, layer input, GPU-gated) |
| Selection, direct manipulation, layer management, essential workflows | R2 (selection), R3 |
| Major timeline and animation improvements | R4 |
| Composition management and nested compositions/precomps | R3 |
| Compositor, VFX and effects expansion | R5 |
| 3D workspace, manipulation tools, model import | R6 |
| Export improvements including **MP4** and **ZIP image sequences** | R7 |
| UI/UX renovation in **every** stage | §6.2, a UX track per stage |
| Testing, profiling, documentation, final QA | §10, §11, R8, and every stage's checkpoint |

### 4.2 Conditional (allowed only when justified; gate defined)

| Item | Gate (all conditions must be met and recorded in an ADR) |
|---|---|
| GPU processing or architecture changes (GPU graph path, zero-copy transfers, GPU particles) | (a) The R1 profiling harness shows the CPU path exceeds its frame budget on a reference scene, on SwiftShader **and** at least one hardware adapter. (b) A CPU↔GPU parity test against `render-ref` within a documented tolerance. (c) A measured improvement after the change. |
| New libraries, frameworks, dependencies, GitHub resources | Written justification: the problem, why an in-house solution or the existing dependencies (three addons, Web APIs) are insufficient, bundle size, licence, maintenance status. One ADR per dependency. |
| HDRI / environment lighting | Only after glTF import ships (R6) **and** imported PBR materials are visibly under-lit with the existing lights. One small CC0 test asset only; no asset packs. **Met in R6** (measured: an imported crate under the default light shows 36 % of its albedo, a metallic one 9 %): shipped as R6.7, ADR-0023. |
| Additional effects beyond the R5 core set | Each must have a concrete use case, a GPU implementation, a `render-ref` parity test and an e2e that reaches it from the UI. |
| Major architectural refactoring | Only incremental extraction tied to a feature that needs it. No big-bang rewrite of `App.tsx` or any package. Behaviour-preserving moves land separately from feature changes. |

### 4.3 Postponed (moved out of the renovation)

Video layers · expressions / modifier stack · audio beat detection · Lottie import/export · expanded browser support (Firefox, Safari, mobile) · GPU particle simulation · alpha-channel video · shape path morphing and trim paths · particle over-life curves and animated simulation parameters. Details and re-entry criteria are in §13. *(glTF animation/skinning was on this list until 2026-12-02; at the owner's request it moved into the renovation as R8.8.)*

---

## 5. Corrections made to the original audit plan

| # | Original recommendation | Correction | Reason |
|---|---|---|---|
| C1 | Stage 7 included video layers (FEAT-20) | **Removed; postponed** | Owner direction. XL scope (decode, cache, timing, memory) and no editor-basics dependency on it. Supersedes the ordering in `docs/adr/ADR-0011-post-stage12-feature-work.md` (see D5). |
| C2 | MP4 through Mediabunny as the default route | **Spike first, then decide** between an in-house ISO-BMFF muxer (mirrors the existing in-house EBML/WebM muxer) and Mediabunny (MPL-2.0) | Dependency policy. The project already owns a muxer and a reader; an MP4 writer for a fixed track layout is bounded work. |
| C3 | Implied H.264/AAC MP4 | **MP4 container first; codec chosen by capability detection.** H.264/AAC when the browser can encode them, otherwise AV1 or VP9 with Opus in MP4. | `docs/ARCHITECTURE.md:510` records that the target (open-source Chromium/Playwright) build has no H.264 encoder. AAC encoding through WebCodecs is unavailable on desktop Linux and in builds without proprietary codecs. |
| C4 | ZIP sequences through fflate | **In-house STORE-method ZIP writer** (CRC32, local headers, central directory). fflate is a fallback only. | PNG and JPEG data is already compressed, so DEFLATE adds little. A STORE writer is small and avoids a dependency. |
| C5 | `App.tsx` decomposition as a standalone foundational refactor | **Incremental**: extract only what R3 features need (layer commands, active-composition context) | Conditional-approval rule on major refactors. |
| C6 | GPU graph execution scheduled in Stage 5 | **Gated** (§4.2). CPU remains the reference. | No measurements exist. |
| C7 | Effects list (glow, gradient, noise, curves, trim paths, shape gradients) | **R5 core set: track mattes, glow, gradient ramp, fill/tint.** Others are conditional or postponed. | Keep R5 manageable; mattes have the highest workflow value. |
| C8 | Particle colour/size over life in 3D stage | **Postponed** | Not core to the approved scope; touches simulation determinism. |
| C9 | HDRI as a planned item | **Conditional** (gate in §4.2); gate met and shipped in R6.7 (ADR-0023) | Owner direction. |
| C10 | Timeline scroll fix in the timeline stage | **Moved to R2** | It's a correctness defect that blocks editing long compositions. |
| C11 | UI/UX renovation only in the final stage | **A UX track in every stage**; R8 does cohesion only | Owner direction. |
| C12 | Profiling only in Stage 5 | **Harness in R1**, used by every later stage; final validation in R8 | Measurements are needed before any optimisation or GPU decision. |
| C13 | Multiple schema bumps scattered across stages | **At most one schema version bump per stage**, each with a migration and fixtures for every prior version (§6.4) | Limits migration risk. |
| C14 | Solid schema change could alter existing projects | The migration **bakes the current index-derived colour and 100×100 size** into each existing solid | Preserves the look of existing projects. |
| C15 | Generic "8 stages" with stage numbers 1–8 | **R1–R8 naming** | Avoids colliding with historical Stage 1–13 numbering. |
| C16 | Delete `docs/STAGE*_REPORT.md` stubs | **Keep** (required by `tests/integration/report-policy.test.ts`) unless that test and `REPORT_INDEX.json` change together | Reference check. |
| C17 | Mask path animation in the timeline stage | **Parametric masks only** (rect/ellipse/polygon parameters, feather). Free-path morphing is postponed. | Path morphing needs point-correspondence work. |

---

## 6. Renovation principles and cross-cutting rules

### 6.1 General principles

1. **Repair before extend.** No new major feature starts until R2 is accepted.
2. **Preserve what works.** No rewrites of the engine packages; changes go through the existing command bus, evaluator, compiler and executor.
3. **Evidence over assertion.** Every acceptance claim cites a test, measurement or artifact. Nothing is marked done without a failing-then-passing test, or a mutation check where practical.
4. **Honest degradation stays.** Unsupported content keeps producing visible skip reasons; silent drops are defects.
5. **Small, reviewable changes.** Behaviour-preserving moves land separately from functional changes.

### 6.2 UX track (present in every stage)

Each stage defines a UX track: affordances, keyboard access, empty/error states, consistency with tokens and `@mf/ui`. Each stage's checkpoint includes:
- updated screenshot baselines (light and dark, at 1440, 1024 and 900 px) for the surfaces it touched;
- an axe scan of new or changed surfaces;
- a keyboard-only walkthrough of every new workflow.

R8 performs only the cross-product cohesion pass.

### 6.3 Dependency policy

- **Default answer is no.** Use Web APIs, the existing dependencies (React, three and its `three/addons`) or in-house code first.
- Every new runtime dependency needs an ADR in `motionforge/docs/adr/` (problem, alternatives, licence, size, maintenance, removal plan) and an exact version pin.
- Planned candidates (both conditional): **Mediabunny** (R7 MP4, only if the spike rejects in-house) and **fflate** (R7, only if the in-house ZIP writer fails its acceptance tests). No other new dependency is planned.

### 6.4 Schema policy

- At most one `ProjectDocument` schema version bump per stage.
- Each bump ships with:
  - a migration;
  - fixture projects for **every** prior version (v1, v2, v3, …);
  - round-trip tests (load → save → load equality);
  - a visual-preservation test (an old project renders identically after migration).
- Planned bumps:
  - **v4 in R2** (taken; ADR-0014): graph-layer placement. R2.2 found that a graph layer's transform did not apply, and R2.3 needs it to.
  - **v5 in R3**: in/out, anchor, solid properties, compositions UI fields.
  - **v6 in R4**: typed tracks, markers, work area.
  - **v7 in R5** (taken; ADR-0020): track mattes, the glow / gradient-ramp / fill / tint effects and a second effect colour. Version-only migration.
  - **v8 in R6** (was "v7 in R6" before ADR-0020): model assets and objects, texture bindings.
  - R7 should need no bump; if one is required, it's the stage's single bump.

### 6.5 GPU and performance policy

No optimisation, GPU migration or "faster" claim without numbers from the §11 protocol. SwiftShader numbers are labelled as such; hardware numbers name the adapter.

### 6.6 Documentation policy

Each stage updates `motionforge/README.md` (capability tables), `docs/ARCHITECTURE.md` (affected sections) and its stage section of this document. Test counts are not typed into prose; CI output is the source of truth.

---

## 7. Stage overview and dependency graph

| Stage | Name | Primary outcome | Depends on |
|---|---|---|---|
| **R1** | Foundation, cleanup and baseline verification | CI, measured baseline, clean repo, truthful docs, profiling harness | — |
| **R2** | Critical functionality and correctness | Graph export, selection for every layer kind, texture-cache correctness, timeline scroll, no silent drops | R1 |
| **R3** | Core editor and composition workflow | Layer operations, in/out, anchor, solid properties, parenting, compositions and precomps | R2 |
| **R4** | Timeline and animation renovation | Full property timeline, typed tracks, layer bars, work area/loop/markers, multi-key editing, easing | R3 |
| **R5** | Compositor and VFX | Graph time and animatable parameters, layer input, track mattes, core effects; GPU work if gated | R2, R4 |
| **R6** | 3D workspace renovation | Picking, drag gizmo, texture UI, 3D key authoring, glTF import, on-demand rendering | R3, R4 |
| **R7** | Media and export | MP4, ZIP sequences, capability matrix, export range/presets, sequence memory | R3, R4 (range), R1 (CI) |
| **R8** | UI/UX cohesion, final QA, performance validation, release readiness | Consistent UI, a11y closure, full regression, perf report, final docs | R1–R7 |

```
R1 ──► R2 ──► R3 ──► R4 ──┬──► R5 ──┐
                          ├──► R6 ──┼──► R8
                          └──► R7 ──┘
```

R5, R6 and R7 are independent of one another after R4 and can run in any order or overlap if resourcing allows. The order given is the recommended one.

---

## 8. Renovation stages (detailed)

Each stage ends with a **completion checkpoint**:
- all acceptance criteria met;
- CI green;
- docs updated;
- screenshot baselines refreshed;
- a stage report appended to §8 of this document;
- **owner sign-off before the next stage starts.**

---

### R1 — Foundation, cleanup and baseline verification

> **Status (2026-11-30): implemented and signed off.** Results, deviations and open items: `motionforge/docs/renovation/R1_BASELINE.md`.

**Objective.** Make the repository clean, reproducible and truthful, and measure the current state, **without changing application behaviour**.

**Findings addressed.** TEST-01, TEST-03, ARCH-01, ARCH-04 (alias), DOC-01..03, the cleanup items in §9.

**Tasks**

| ID | Task |
|---|---|
| R1.1 | Install with the pinned toolchain (`corepack pnpm install --frozen-lockfile`) and install the pinned Playwright Chromium. Run `verify`, the e2e suite and the GPU suite. Record exact results, durations and environment in `motionforge/docs/renovation/R1_BASELINE.md`. Triage failures; don't fix product code here unless a failure blocks the baseline. |
| R1.2 | Add CI (GitHub Actions; see D7). Per PR: typecheck, unit and integration tests, `lint:layers`, build. On the main branch or nightly: e2e and GPU (SwiftShader) with trace artifacts. Pin Node 20 and corepack pnpm 9.15.9. |
| R1.3 | Test hygiene: evidence-writing specs write to `test-results/` by default; writing into `docs/evidence/**` only happens with an explicit `MF_CAPTURE_EVIDENCE=1`. Goal: `git status` is clean after a full run. |
| R1.4 | Repository cleanup per §9: archive what is cited, delete what is unreferenced, untrack ignored paths, extend `.gitignore`. |
| R1.5 | Declare every imported `@mf/*` workspace package in `apps/motionforge/package.json`; remove the duplicate `@mf/text` alias; update the root `package.json` description ("Stage 1 foundation"). Lockfile changes are limited to workspace links. |
| R1.6 | Documentation truth pass. Replace the root `README.md` with a short pointer (to `motionforge/README.md` and this document) and move the Phase-0 brief, unchanged, to `docs/archive/PHASE0_BRIEF.md`. Rewrite the `motionforge/README.md` capability tables from the §3.2 matrix (each row cites a file or test). Correct the stale items in `docs/ARCHITECTURE.md`. Add a "historical, see master plan" banner to `docs/audit/*` and `docs/stage12/*` without altering their content. Fix stale code comments (`stage4Commands.ts:96`, the bezier step count, the `plan.ts` hash description). |
| R1.7 | Profiling harness (§11): opt-in `performance.mark`/`measure` instrumentation around evaluate, compile, worker post, execute, readback and encode; a scripted set of reference scenes; JSON output. Record a baseline on SwiftShader and, if available, one hardware adapter. Set provisional frame budgets. |
| R1.8 | Golden-journey scaffolding (§10.2): add journeys J1–J8 as specs. Journeys that exercise known defects are marked `test.fail()` with the defect ID, so R2 turns them green deliberately. |

**UX track.** Capture screenshot baselines of every panel and state (light/dark, three widths) and a UX inventory (panel list, controls, known issues from `docs/audit/UI_UX_STRUCTURE_AND_PROBLEMS.md`). These become the reference for every later stage.

**Dependencies.** None. Requires D2 (install permission) and D7 (CI host).

**Acceptance criteria**
- CI runs on PRs and is green, or every failing test is listed in `R1_BASELINE.md` with an owner decision (fix in R2, or quarantine with an issue reference).
- `git status` is clean after full unit, e2e and GPU runs.
- Built bundle behaviour is unchanged: all tests that passed at baseline still pass; the screenshot baseline matches the pre-cleanup capture.
- No file listed in §9 as "keep" was removed; the report-policy and toolchain-policy tests pass.
- `pnpm install --frozen-lockfile` succeeds from a clean clone; typecheck passes with declared dependencies.
- Profiling harness produces a JSON report for every reference scene.

**Testing requirements.** Full existing suite. A new CI smoke check that a fresh clone builds.

**Completion checkpoint.** Baseline report, cleanup manifest (what moved where), CI link, profiling baseline, owner sign-off.

**Risks.** Baseline reveals failures (triage, don't hide). Cleanup breaks a document link (link check in CI).

---

### R2 — Critical functionality and correctness

> **Status (2026-11-30): implemented and signed off.** Results, deviations and open items: `motionforge/docs/renovation/R2_RESULTS.md`.

**Objective.** Make existing features produce correct, consistent output in preview and export, and make every visible layer directly selectable. No new features.

**Findings addressed.** BUG-01..10 (BUG-10: integrity half), DOC-02 follow-up.

**Tasks**

| ID | Task |
|---|---|
| R2.1 | **Graph layers in export (BUG-01).** Move graph pixel evaluation into a module shared by preview and export. Have the export frame source's `prepare` step supply `graph:<id>` pixels for the frame being exported, alongside the existing 3D renders. The same skip reasons apply in both paths. |
| R2.2 | Verify graph output placement. `evaluate.ts:867–905` says transform, opacity, masks, effects and blend apply to graph output. Confirm with a test; fix if any of them is not applied. |
| R2.3 | **Selection for every layer kind (BUG-02).** Bounds and hit-testing for `shape`, `text`, `image`, `particle` (emitter bounds), graph and 3D (flat composited bounds) nodes. The transform handles operate on each of them through the same `Transform2D` command path. Hover outline, label and keyboard selection are consistent. |
| R2.4 | **Texture cache correctness (BUG-03).** First write a failing test (a graph output changing only the green channel keeps the cache key). Then replace the sampled hash with a content-correct key. Preferred: a revision/identity issued by the pixel producer (image decode, graph evaluation). Fallback: a full-buffer hash computed once per produced buffer, not per frame. Fix the `plan.ts` documentation. Measure the cost with the R1 harness. |
| R2.5 | Silent-drop and duplication fixes: a skip reason when `maxNodes` is exceeded (BUG-04); remove the duplicate effect-track push (BUG-05); always forward graph skip reasons (BUG-09); fix `formatChord` (BUG-08). |
| R2.6 | **Timeline scroll and resize (BUG-06/07).** Horizontal scroll (wheel, shift-wheel, scrollbar, keyboard), playhead follow during playback, recompute `visibleFrames` on resize. |
| R2.7 | **Keyframe integrity (BUG-10, partial).** Clamp bezier handle time to [0, 1] within the segment; give visible feedback (status notice) when a key move collides instead of silently refusing. Multi-track drag stays in R4. |
| R2.8 | README and ARCHITECTURE updates for every behaviour corrected here. |

**UX track.** Selection affordances for every layer kind (outline, handles, cursor feedback). Make skip-reason presentation consistent across the viewport banner, the export queue and the inspector. Timeline scrollbar and zoom-to-fit control.

**Dependencies.** R1 (CI, baseline, harness, journey scaffolding).

**Acceptance criteria**
- J3 (graph → preview → PNG and WebM export) passes: exported frames match preview within the tolerance documented in the test, for at least one graph using every node category the CPU evaluator supports.
- J1 passes: every layer kind can be selected by clicking the canvas and moved, scaled and rotated with the handles; each drag is one undo entry.
- The green-only-change texture test passes; reverting the fix makes it fail (mutation check).
- No evaluator path drops a node without a skip reason (unit test per path).
- A 10-minute composition at maximum zoom can reach and edit its final frame (J8).
- R1 profiling scenes show no regression beyond the documented noise band.

**Testing requirements.** New unit tests per bug; e2e J1, J3, J8; GPU spec for texture invalidation; export decode-back check for the graph layer.

**Completion checkpoint.** Every R2 defect closed with a test link; `test.fail()` markers for these defects removed; owner sign-off.

**Risks.** Graph evaluation cost during export (measure; acceptable because export is offline). Full hashing cost (prefer producer revisions).

---

### R3 — Core editor and composition workflow

> **Status (2026-11-30): implemented and signed off.** Results, deviations and open items: `motionforge/docs/renovation/R3_RESULTS.md`. Owner decisions at sign-off: per-composition audio is scheduled as R7.7; the J1 export-position and J7 crash-recovery journeys move to R8.5.

**Objective.** Provide the layer and composition workflow every motion-graphics user expects.

**Findings addressed.** GAP-01..03, BUG-11, BUG-12, ARCH-02 (incremental).

**Tasks**

| ID | Task |
|---|---|
| R3.1 | **Incremental extraction from `App.tsx`**: move layer actions into `commands/layerCommands.ts` and introduce an active-composition context. Behaviour-preserving PR first, verified by the full suite and screenshot baselines. Remove the orphaned JSDoc. |
| R3.2 | **Layer operations** through the command bus (one undo entry each): delete, duplicate, reorder (drag and keyboard shortcuts), rename (inline), lock/unlock (wire `setLayerLocked`), show/hide, copy/paste within a project. Multi-select in the Layers panel. |
| R3.3 | **Schema v5** (one bump, §6.4; v4 was taken by R2, ADR-0014): layer `inPoint`/`outPoint`; 2D `anchor`; solid `{ color, width, height }`. The migration bakes the current index colour and 100×100 size into existing solids (C14). The evaluator respects in/out (a layer outside its range is not drawn and not simulated). |
| R3.4 | **Parenting UI** (pick-whip or dropdown) for the existing `parentId`, with cycle prevention and transform-preserving reparent. |
| R3.5 | **Composition management**: create, rename, duplicate, delete, settings (size, fps as a rational, duration, background). Replace the 21 `primaryComposition` uses with the active composition. |
| R3.6 | **Precomps**: "Precompose selected layers", placing a composition as a `composition-ref` layer, double-click to enter, breadcrumb navigation, a cycle guard. Fix `mapFrame` to rational time (BUG-12). |
| R3.7 | Export dialog picks the composition (`ExportSettings.compositionId` already exists). |

**UX track.**
- Layers panel: context menu, inline rename, drag reorder with an insertion indicator, lock and visibility toggles, multi-select.
- Composition tabs and breadcrumb; composition settings dialog.
- Inspector fields for anchor and solid colour/size, built on `@mf/ui` with a new `ColorField` and `Vec2Field` as needed.

**Dependencies.** R2.

**Acceptance criteria**
- Every layer operation is undoable as one entry, survives save/reload, and is reachable by mouse and keyboard.
- v1–v4 fixture projects (`tests/fixtures/schema/`) migrate to v5 and render pixel-identically to their pre-migration golden frames.
- A layer with in/out points is absent outside its range in preview and export.
- A user can precompose layers, animate inside the precomp, nest it in another composition, and export the outer composition with correct timing (including a 29.97 fps nesting case).
- Reparenting preserves world transform; cycles are rejected with a message.

**Testing requirements.** Unit tests (commands, migration, rational time mapping); e2e J2 (extended with precomp); a new e2e for layer operations and composition management; golden frames for migrated fixtures.

**Completion checkpoint.** Migration report; updated screenshots; owner sign-off.

**Risks.** Migration defects (fixtures for every version; journal backup before migrating). The scope of the `primaryComposition` replacement (mechanical, covered by e2e).

---

### R4 — Timeline and animation renovation

> **Status (2026-11-30): complete and signed off by the owner** — results and coverage: `motionforge/docs/renovation/R4_RESULTS.md`, `R4_PROPERTY_COVERAGE.md`. R4.1 done (property registry; BUG-26, BUG-27). R4.3 done (schema v6: typed colour/vec2 tracks, layer time offset, markers, work area — ADR-0017; v5 fixture migrates losslessly). R4.2 done (property tree in the Inspector: every registry property animatable and keyable, coverage report `docs/renovation/R4_PROPERTY_COVERAGE.md` — 91/91; edits of animated properties key them from every panel). R4.6 done (multi-key editing: shift and marquee selection across tracks, multi-track drag as one undo entry — BUG-10 closed; Alt+←/→ nudge, Ctrl+C/V paste at playhead, Ctrl+A, Delete; typed tracks shown in the timeline; snapping to keys, markers, playhead and work area; BUG-28 fixed). R4.4 done (layer bars: drag to move with keys and time offset, edge handles trim in/out, Ctrl+drag slips a precomp's content; keyboard Alt+←/→, Alt+[ / Alt+], Ctrl+Alt+←/→; Inspector Timing section with In / Out / Content-start fields — GAP-02 trim editing closed; BUG-29 fixed). R4.5 done (work area and markers drawn in a strip under the ruler: B / N set the work area at the playhead, drag or Alt+←/→ to slide and resize; M adds a marker, J / K jump, drag or Alt+←/→ moves, F2 renames; playback plays, stops and loops (L) within the work area; step back / forward; export can use the work area as its range, files named by composition frame — J8 completed; BUG-30 fixed). R4.7 done (ten easing presets — linear, ease in / out / in-out, strong cubic variants, Anticipate, Overshoot, hold — applied to selected keys' segments as one undo entry from the graph editor or F9; graph Value / Speed views and Frame selected (F); numeric key and handle entry in Key properties; bezier solver gets a Newton step with bisection fallback, goldens unchanged). UX track: command palette (F1) with the keyboard map of every panel. Timeline-performance risk measured at 1 / 50 / 200 layers: the cost was the graph editor (BUG-31, fixed), not timeline rows, so rows are not virtualised.

**Objective.** A complete, professional timeline and an animation system that covers the properties users expect to animate.

**Findings addressed.** GAP-04, GAP-05 (non-graph part), BUG-10 (multi-track).

**Tasks**

| ID | Task |
|---|---|
| R4.1 | **Property registry**: one source describing every animatable property (path, type, label, range, unit, default). Timeline rows, inspector stopwatches and evaluator sampling read from it. |
| R4.2 | **Stopwatch / add-key** on every animatable property, from the inspector and the timeline. Timeline rows for all properties, grouped in twirl-downs; option to show only animated properties. |
| R4.3 | **Typed tracks** (schema v6): colour (interpolated in linear light, matching the renderer's colour handling) and vec2 tracks in `@mf/anim`. Enable animation of solid/shape/text colour, text size, mask parametric geometry and feather (C17), and effect colour parameters. |
| R4.4 | **Layer bars** with trim handles bound to R3's in/out; slip and move layers in time. Moving a layer in time needs a layer start offset (schema v6, with R4.3); for a `composition-ref` layer that is the precomp's time offset, which R3 left out of the schema. |
| R4.5 | **Transport**: work area (start/end), loop playback within it, step back and forward, go to start/end, composition markers (add, rename, jump). `useTransport` honours the range. |
| R4.6 | **Multi-key editing**: marquee and shift selection across tracks, drag across tracks together, copy/paste keys, delete, nudge by frame, snapping to keys, markers, playhead and work area. |
| R4.7 | **Easing**: presets (linear, ease in/out/in-out, plus a few named curves) applied to selected keys; graph-editor improvements (value and speed views, frame selection, numeric handle entry). The bezier solver gets a Newton refinement step, ported as reference from `bezier-easing` (MIT); no dependency. |

**UX track.** Timeline redesign: row density, twirl-downs, a key glyph per interpolation type, a selection model consistent with the Layers panel, a keyboard map shown in the command palette, and a timeline keyboard workflow equivalent to every drag operation (supports S12-A11Y).

**Dependencies.** R3 (in/out, compositions).

**Acceptance criteria**
- Every property in the registry can be keyed from the UI; a property-coverage test fails if a registry entry is not reachable from the UI.
- Colour animation exports with the same values as preview (golden frames at 3 frames).
- Work area and loop are respected by playback; export can use the work area as its range.
- Dragging multiple keys across tracks is one undo entry and preserves their relative timing.
- v5 fixtures migrate to v6 losslessly.
- Every timeline drag action has a keyboard equivalent, covered by e2e.

**Testing requirements.** `anim` unit and property tests (typed interpolation, easing monotonicity); e2e J2 and J8 extended; a timeline keyboard e2e; golden frames for colour animation.

**Completion checkpoint.** Coverage report of animatable properties; owner sign-off.

**Risks.** Typed-track scope creep (limit to colour and vec2). Timeline rendering performance with many rows (virtualise rows if the harness shows a need).

---

### R5 — Compositor and VFX

> **Status (2026-12-02): complete and signed off by the owner** — results: `motionforge/docs/renovation/R5_RESULTS.md`. R5.1 done (`value.time` node; graph parameters keyed as tracks on the host layer, ADR-0018; preview and export share one per-frame CPU graph renderer, so J3's animated parameter is identical in both). R5.2: `input.layer` keeps its explicit skip (ADR-0019). R5.3 done (track mattes: alpha, alpha inverted, luma, luma inverted; schema v7, ADR-0020; GPU↔`render-ref` parity). R5.4 done (glow, gradient ramp, fill, tint with GPU passes, `render-ref`, parity, goldens and UI e2e; effect presets). R5.5 done (stopwatches in the node inspector; *View on canvas*, preview only). R5.6: not justified, the §4.2 gate is not met (ADR-0021, harness numbers in `PROFILING.md` § R5 check); the 64-bit signature (BUG-13) and the signature cache are in. R5.7 done (pure rename). Defects fixed: BUG-13, BUG-32 to BUG-39. UX track: keyboard walkthrough, axe 0 violations (both themes), screenshots at 1440 / 1024 / 900 px in `docs/evidence/renovation/r5-ux/`. **Signed off by the owner (2026-12-02)** on condition that nothing was skipped; the post-sign-off audit (`R5_RESULTS.md` § Post-sign-off audit) found and finished three non-deferred items: BUG-40 (graph-parameter tracks in the registry), presets per effect (UX track) and BUG-41 (slider target size).

**Objective.** Make node graphs and effects fully integrated, animatable and more capable, within the conditional-approval rules.

**Findings addressed.** GAP-05 (graph part), GAP-06, GAP-07, ARCH-03 (gated), ARCH-04 (stage-named files), BUG-13.

**Tasks**

| ID | Task |
|---|---|
| R5.1 | **Graph time**: a `time`/`frame` input node, and graph parameters animatable through R4's typed tracks. Preview and export evaluate graphs per frame. |
| R5.2 | **`input.layer` support**: a graph can consume another layer's rendered pixels, with a dependency order and cycle guard, in preview and export. If this proves infeasible on the CPU path within budget, keep the explicit skip and record the decision. |
| R5.3 | **Track mattes**: alpha, alpha-inverted, luma, luma-inverted, in GPU executor and `render-ref` with a parity test. |
| R5.4 | **Core effect additions**: glow, gradient ramp (generator), fill/tint. Each has a GPU pass, a `render-ref` implementation, a parity test and UI reachability. Any further effects follow the §4.2 gate. |
| R5.5 | **Graph editor UX**: a parameter panel using the property registry, an option to show the selected node's output on the canvas, clearer error states. |
| R5.6 | **Conditional GPU work** (only if the §4.2 gate is met using harness data): wire `graph/src/render-bridge.ts` for supported node subsets with CPU fallback; transferable buffers for ImageOp pixels; avoid the double graph evaluation when 3D exists; a stronger frame signature (BUG-13) if collision risk is shown relevant. If the gate is not met, record "not justified" in an ADR and leave the CPU path. |
| R5.7 | Rename stage-named files (`Stage4Panel.tsx` → effects panel naming, `stage4Commands.ts` → effect commands) as a pure move. |

**UX track.** Effect stack UI (reorder, enable/disable, presets per effect), matte selection in the layer row, a consistent node-graph visual language, empty and error states.

**Dependencies.** R2 (correct graph export, cache), R4 (typed tracks).

**Acceptance criteria**
- An animated graph parameter changes the output per frame identically in preview and export (J3 extended).
- Every matte mode passes GPU↔`render-ref` parity within the documented tolerance and is reachable from the UI.
- Each new effect has parity, golden and UI e2e coverage.
- Any GPU change has a before/after harness report showing improvement and parity; otherwise an ADR records why it was not done.

**Testing requirements.** Unit (graph compile and time), GPU parity specs, golden frames, e2e J3 and J5 extended.

**Completion checkpoint.** Effects catalogue table updated in the README; profiling report; owner sign-off.

**Risks.** `input.layer` dependency ordering (explicit DAG and cycle guard). GPU parity drift (CPU reference remains authoritative).

---

### R6 — 3D workspace renovation

> **Status (2026-12-02): signed off (PR #5, merged as `27e9e8e`)** — results: `motionforge/docs/renovation/R6_RESULTS.md`. R6.1 done (ray-cast picking of objects, light and camera glyphs; shift adds; outliner in sync). R6.2 done (custom screen-space gizmo: translate / rotate / scale, local / world, snapping, one undo entry per drag; nudge buttons as the keyboard path). R6.3 done (base-colour / normal / roughness texture slots from project and media-library images; BUG-44, BUG-50). R6.4 done (3D properties in the registry: keyable from the property tree, timeline and viewport; BUG-42). R6.5 done (glTF/GLB import, schema v8, ADR-0022; caps and refusal sentences; viewport, preview, PNG and WebM agree in J4; BUG-45 to BUG-48). R6.6 done (on-demand viewport; harness: 0 renders while idle; BUG-43). R6.7: **gate met and shipped** (ADR-0023: an imported crate under the default light shows 36 % of its albedo, a metallic one 9 %; Radiance `.hdr` environment lighting with intensity and background; one CC0 fixture). UX track: keyboard walkthrough, axe 0 violations (both themes), screenshots at 1440 / 1024 / 900 px in `docs/evidence/renovation/r6-ux/`; BUG-49 (dialog focus) and the import buttons' target size fixed. Defects fixed: BUG-42 to BUG-50.
>
> **R6 follow-ups (after sign-off, at the owner's request; ADR-0024).** Each limit R6 shipped with was either completed or moved to a named stage. **F2** OpenEXR environment maps (three's `EXRLoader`, own header checks, tested against reference-library files). **F3** tone mapping: ACES / AgX / Neutral / Reinhard plus exposure, per scene, **schema v9**. **F4** Draco and meshopt model compression, decoded on the calling thread, plus BUG-51 (`KHR_texture_transform`). Moved: glTF animation/skinning/morph targets → **R8.8**; the same-session 3D scrub comparison → **R8.4**. Still refused: KTX2/Basis textures (R8.7 known limitations).

**Objective.** Make 3D scenes directly manipulable, animatable from the UI and able to use imported models.

**Findings addressed.** GAP-08, S-22 (3D key authoring), M-15 (continuous 3D redraw).

**Tasks**

| ID | Task |
|---|---|
| R6.1 | **Ray-cast picking** in `Viewport3D` (click to select object, light or camera; shift to add). Orbit navigation remains on drag in empty space and with modifiers. |
| R6.2 | **Drag gizmo** (translate, rotate, scale; local/world; snapping), one undo entry per drag. Keep the nudge buttons as the keyboard-accessible alternative. Use three's `TransformControls` from `three/addons` only if it works with the WebGPU renderer; otherwise build a small custom gizmo. |
| R6.3 | **Texture assignment UI** binding image assets to the existing material texture IDs; preview and export parity. |
| R6.4 | **3D key authoring** through the R4 property registry (position, rotation, scale, material opacity, light intensity, camera fov/ortho height). |
| R6.5 | **glTF/GLB import** (schema v7): model asset kind and model scene object; `GLTFLoader` from `three/addons` (MIT, no new package). Static meshes, PBR materials and embedded textures; file size and triangle caps; validation with clear errors; bytes in the existing byte store. The model renders in both the viewport and the export renderer. Animations and skinning are postponed. |
| R6.6 | **On-demand 3D viewport rendering** keyed by a scene signature (M-15), measured with the harness. |
| R6.7 | **Conditional HDRI** (only if the §4.2 gate is met): `RGBELoader` plus PMREM from `three/addons`, a single CC0 (Poly Haven) test file in fixtures. *(R6: gate met and shipped, ADR-0023.)* |

**UX track.** Selection highlight, gizmo handles sized in screen space, an outliner/hierarchy list synced with viewport selection, import progress and errors, material panel with texture slots.

**Dependencies.** R3 (layers/compositions), R4 (registry, typed tracks).

**Acceptance criteria**
- Click-select and drag-transform work for objects, lights and cameras; each drag is one undo entry and survives save/reload (J4 extended).
- A sample glTF under the caps imports and renders identically, within tolerance, in the viewport, the composition preview and PNG/WebM export. Oversized or invalid files are rejected with a message.
- Animated 3D properties authored in the UI export correctly (golden frames).
- The idle 3D viewport performs no continuous redraw (harness shows zero renders while idle).

**Testing requirements.** GPU golden for imported model and textures; e2e J4; fixture glTF files (small, licence-clean, created in-house or CC0).

**Completion checkpoint.** 3D capability table updated; owner sign-off.

**Risks.** Addon compatibility with `three/webgpu` (spike in R6.2/R6.5 first). Memory from large models (caps).

---

### R7 — Media and export

> **Status (2026-12-02): complete, signed off by the owner** — results: `motionforge/docs/renovation/R7_RESULTS.md`. R7.1 done (capability matrix from `isConfigSupported` per container and codec; unavailable options disabled with the browser's reason). R7.2 done (spike measured; ADR-0025 keeps an in-house ISO-BMFF muxer: 7.2 kB gzip with its reader against Mediabunny's 35 kB, MPL-2.0). R7.3 done (MP4: H.264, AV1 or VP9 by capability; AAC when encodable, else Opus with an edit list; every MP4 decoded back before it is offered; H.264 is encodable in the CI Chromium, AAC is not and is covered by stubs; branded Chrome unverified, D7). R7.4 done (in-house STORE ZIP with CRC-32, ZIP64 only when needed; streamed through the save picker, else in memory under the 128 MiB cap with the limit sentence; a 300-frame 1080p archive passes `unzip -t`). R7.5 done (whole composition, work area or custom range; a still of any frame; built-in and per-project presets, schema v10). R7.6 done (streamed ZIP frames go to the picked file as they are made; budget in ADR-0025, measured on 1 800 frames at 1080p: 2.3 MiB retained, no growth from the first half to the second, 89.9 MiB peak working set; in memory 207 MiB peak for a 94 MiB archive after BUG-56; BUG-52 found and fixed on the way; completed after sign-off review: separate-file sequences also stream, into a picked folder, each file read back before the next). R7.7 done (schema v10: every clip belongs to a composition, the migration gives existing clips to the first; a composition plays and exports its own clips and its precomps' at their placement; a v9 project mixes byte-identically). UX track: export dialog and queue redesign, *Save* / *Open* actions (Open added at completion: a finished still or video in a new tab), keyboard walkthrough, axe 0 violations (4 states × both themes), screenshots at 1440 / 1024 / 900 px in `docs/evidence/renovation/r7-ux/`. Defects fixed: BUG-52 to BUG-57.

**Objective.** Add MP4 and ZIP sequence export and make export range and options match the editor.

**Findings addressed.** GAP-09, GAP-10 (per-composition audio), M-11, M-12 (sequence memory).

**Tasks**

| ID | Task |
|---|---|
| R7.1 | **Capability matrix**: probe `VideoEncoder`/`AudioEncoder.isConfigSupported` per codec and container at runtime and show the result in the export dialog (unavailable options disabled, with a reason). |
| R7.2 | **MP4 route spike and ADR** (D3): in-house ISO-BMFF muxer (fragmented or faststart; one video and one audio track) vs Mediabunny (MPL-2.0). Criteria: correctness on the decode-back test, bundle size, maintenance, code ownership. |
| R7.3 | **MP4 export**: codec chosen by capability. H.264 + AAC when encodable; otherwise AV1 or VP9 + Opus in MP4 (C3). Verification reads the file back (extend the existing reader pattern) and checks frame count, timing and the first and last frames. |
| R7.4 | **ZIP image sequences**: in-house STORE-method writer (C4) with CRC32. Stream to disk through the File System Access save picker where available; otherwise build in memory under the existing export cap with a clear limit message. ZIP64 only if required by the size or entry limits chosen. |
| R7.5 | **Export range and presets**: whole composition, work area (R4) or custom range; a still exports a chosen frame (today it always renders frame 0); presets (web 1080p, social square, PNG-sequence master), stored per project. |
| R7.7 | **Per-composition audio** (GAP-10): audio clips belong to a composition (schema bump to **v10**, since v9 went to the F3 tone mapping; migration assigns existing clips to the first composition, so current projects sound the same); the Audio panel edits the active composition's clips; export mixes the exported composition's clips; a precomp's audio is mixed into its host at its placement in time. |
| R7.6 | **Sequence memory** (M-12): hand finished files to the sink immediately (OPFS or picker stream) instead of retaining them for the session; measure peak memory with the harness. |

**UX track.** Export dialog redesign (format, codec, range, preset, capability notes); queue item states and errors; download/open actions.

**Dependencies.** R3 (composition selection), R4 (work area), R1 (CI).

**Acceptance criteria**
- MP4 export plays in the target Chromium build and passes read-back verification for each codec the build supports. H.264 is verified on a branded-Chrome job if that job exists (D7); otherwise its absence is stated.
- A ZIP of a 300-frame 1080p PNG sequence opens in standard unzip tools; the CRC of each entry is verified in a test.
- Export of the work-area range produces exactly the expected frame count and timestamps.
- Peak memory for a 60 s 1080p sequence export stays within the documented budget (harness).
- Exporting a composition mixes only that composition's audio (and its precomps'), timed to it; a project from before R7.7 exports with the same audio as before (J6 extended).

**Testing requirements.** Unit (ZIP structure, CRC, muxer boxes), e2e J5 and J6 extended to MP4 and ZIP, capability-detection tests with stubbed encoders (both supported and unsupported).

**Completion checkpoint.** Export capability table; ADR for the MP4 route; owner sign-off.

**Risks.** Codec availability differs by build and platform (capability detection; WebM stays the default). Large ZIPs (streaming route; explicit limits).

---

### R8 — UI/UX cohesion, final testing, performance validation and release readiness

**Objective.** Unify the product experience, close accessibility work, validate performance and prepare a release.

**Findings addressed.** S12-A11Y, S12-REFLOW, M-8/S-4 (font fallback), L-3/L-4 (docs numbering), CLEAN-11 (docs consolidation), TEST-02 (remaining timer waits).

**Tasks**

| ID | Task |
|---|---|
| R8.1 | **Cohesion pass**: consolidate repeated panel patterns into `@mf/ui` (only components used at least twice). Consistent spacing, typography, icons and focus states; light/dark parity. |
| R8.2 | **Accessibility closure**: WCAG 2.2 AA criteria review with measured tests; reflow at 320 px for all controls; keyboard alternatives for every pointer workflow added in R2–R7. |
| R8.3 | **Font fallback** (conditional asset): a subset of Noto Sans (OFL-1.1) as the deterministic fallback face, licence file included. |
| R8.4 | **Performance validation**: run the full harness on SwiftShader and at least one hardware adapter; compare to R1 budgets; publish `docs/renovation/PERFORMANCE_REPORT.md` with adapters named. Includes the **same-session 3D scrub comparison** R6 could not make: scenes (e) and (f) built and measured at the R5 sign-off commit and at the current commit in one session on one host, alternating runs, with the delta and its noise band reported (R6 compared against the previous day's R5 run). |
| R8.5 | **Full regression**: unit, integration, e2e journeys J1–J8, GPU, golden, perf; remove remaining `waitForTimeout` calls in favour of condition waits; run each suite 3× to detect flakes. Includes the two journey steps assigned here at R3 sign-off: J1 "every layer kind is exported where the viewport handles put it" and J7 "crash recovery and two-tab guard" as one journey. |
| R8.6 | **Documentation consolidation**: final `motionforge/README.md`, `docs/ARCHITECTURE.md`, a short user guide, CHANGELOG; mark this plan "Completed" with links to stage reports; historical docs remain archived. |
| R8.7 | **Release checklist**: version bump, licence notices for any adopted dependency and asset, a supported-browser statement (Chromium desktop, WebGPU required), known limitations list. |
| R8.8 | **glTF animation** (moved from §4.3 at the owner's request, 2026-12-02): play a model's animation clips — node TRS channels, skinning and morph targets — in the viewport, preview and export, driven by the layer's time. One clip per model object, chosen in the material/model panel, with speed, offset and loop; a schema bump for the clip fields. Caps: joints per skin and morph targets per mesh; anything over them is refused with a sentence. Deterministic evaluation: the pose at frame *n* is a pure function of the document, so preview and export agree frame for frame. **Acceptance:** an animated skinned fixture (in-house) exports a PNG sequence matching the preview at 3 frames (golden); scrubbing is frame-accurate; a pre-R8.8 project renders unchanged. |

**UX track.** This stage is the UX track. Final screenshot baselines become the release reference.

**Dependencies.** R1–R7.

**Acceptance criteria**
- All journeys green 3× consecutively in CI.
- Accessibility criteria checklist closed, or every exception documented with an owner decision.
- Performance report shows every reference scene within budget, or exceptions are documented with a decision.
- README and ARCHITECTURE match the code (spot-checked against the §3.2 matrix successor).
- No open P0/P1 defects.

**Testing requirements.** Everything in §10.

**Completion checkpoint.** Release candidate tag (owner-approved), final reports, plan marked complete.

**Status: Completed** (R8.8, R8.3, R8.5 merged in PR #6; R8.1, R8.2, R8.4, R8.6, R8.7 and the UX track in PR #7). Results: [`R8_RESULTS.md`](motionforge/docs/renovation/R8_RESULTS.md), [`PERFORMANCE_REPORT.md`](motionforge/docs/renovation/PERFORMANCE_REPORT.md), release reference screenshots [`r8-ux/`](motionforge/docs/evidence/renovation/r8-ux/). The release candidate is 1.0.0-rc.1; its tag waits for the owner (D13), as do D10–D12.

**Risks.** Accessibility findings that require redesign (the UX tracks in earlier stages mitigate this).

---

## 9. Repository cleanup plan (executed in R1.4)

Reference checks were done with `git grep` during the audit. "Archive" means `git mv` into `docs/archive/root-history/` (history is preserved either way).

| ID | Path(s) | Disposition | Reference / constraint |
|---|---|---|---|
| CLEAN-01 | Root `*.log` (about 114 files) | **Archive** the logs cited by docs; **delete** the rest (D9) | Some are cited as evidence in stage docs; run a link check before and after |
| CLEAN-02 | Root before/after source snapshots: `h10-*`, `u2/u3/u4-*`, `threeRenderer-*`, `scene3d-runtime-depth-fixed.ts`, `session-three-*`, `depth-*`, `particle-compute-*`, `msaa-probe-copy.ts`, `ref-compare-*`, `m7-guard-fixed.ts`, `stage12-mutations.py` | **Delete** | Not compiled (outside workspace globs). Three are byte-identical to live files (`ref-compare-final.ts`, `h10-number-fixed.tsx`, `m7-guard-fixed.ts`); the rest are outdated. Mentioned only in `docs/stage12/BASELINE.md` and `STAGE12_PROGRESS_CHECKPOINT_1.md`, which become historical |
| CLEAN-03 | `h9-start/`, `stage3-final-fixed/`, `docs-tmp/` | **Delete** (or archive `docs-tmp/` if it contains unique prose) | Same as above |
| CLEAN-04 | `motionforge-baselines/stage12-entry/` (13 MB bundle, manifest) | **Remove from the tree; keep the bundle outside the repo (release asset)** (D4) | Check `tools/recompute_stage12_scorecard.py` and stage-12 docs first |
| CLEAN-05 | `.config/chromium/**`, `.pki/nssdb/**`, `.sudo_as_admin_successful` | **Delete; add to `.gitignore`** | Sandbox home leftovers; no references |
| CLEAN-06 | 38 one-byte `trial` files (each is just a newline) | **Delete** | No references |
| CLEAN-07 | `motionforge/test-results/`, `motionforge/tmp/` | **Untrack** (`git rm --cached`) | Already in `.gitignore` |
| CLEAN-08 | `motionforge/tools/probe-particles{,2,3,4}.mjs` | **Delete** (keep `probe-particles5.mjs`) | Referenced only by evidence manifests. `toolchain-policy.test.ts` requires more than 10 tool scripts; 19 remain |
| CLEAN-09 | Root screenshots (`shot-*`, `timeline-*`, `*-proof.png`, `label-z0.png`), `stage3-score-*.json` | **Archive** | Link check |
| CLEAN-10 | `motionforge/docs/STAGE{1..7}_REPORT.md` forwarding stubs | **Keep** | Required by `tests/integration/report-policy.test.ts` |
| CLEAN-11 | Overlapping `docs/audit/*` and `docs/stage12/*` | **Keep and banner as historical in R1**; consolidate in R8 | Several files are written or read by tests (`docs/evidence/stage12/**`) |
| CLEAN-12 | Root historical docs (`MOTIONFORGE_architecture_proposal.md`, `DEPENDENCY_RESOLUTION_REPORT.md`, `OWNER_DECISION_REQUEST.md`, `PART_A_CORRECTION_REPORT.md`) | **Archive** to `docs/archive/` | Preserve content |
| — | `motionforge/docs/evidence/**` | **Keep** | Evidence base; some tests write to or read from it |

Verification for every cleanup step: typecheck, all tests, build, link check, `git status` clean, and a cleanup manifest committed with the change.

---

## 10. Testing and verification strategy

### 10.1 Layers of testing

| Layer | Scope | When |
|---|---|---|
| Unit (Vitest) | Pure logic: anim, eval, compile, commands, migrations, ZIP/MP4 structures | Every PR (CI) |
| Integration | Boundaries, persistence, preview loop, report and toolchain policy | Every PR |
| E2E (Playwright, Chromium) | Golden journeys, per-feature specs | Main branch and nightly; locally per stage |
| GPU (SwiftShader) | Pixel parity, golden frames, device lifecycle | Main branch and nightly |
| Perf harness | Reference scenes, budgets | Per stage; full run in R8; hardware where available |

### 10.2 Golden journeys (each asserts document state, canvas pixels and the exported artifact)

| ID | Journey |
|---|---|
| J1 | Create project → add every layer kind → select and transform each in the viewport → save/reload |
| J2 | Keyframe transform, colour and opacity → scrub → precomp → export PNG sequence → per-frame pixel check |
| J3 | Graph layer → edit and animate parameters → preview → PNG/WebM/MP4 export parity |
| J4 | 3D layer → pick, gizmo, animate, import glTF → preview and export |
| J5 | Text, mask, effect stack and track matte → export WebM and MP4 → decode back |
| J6 | Multi-clip audio → export → mixdown parity |
| J7 | Crash recovery and two-tab guard |
| J8 | Long composition timeline: zoom, scroll, edit the last frame, work-area export |

### 10.3 Rules

- Every bug fix ships with a test that fails without the fix; mutation-check critical fixes.
- New waits use conditions, not timers.
- Tests never write into tracked paths by default.
- Flaky tests are quarantined with an issue reference, never silently retried.

---

## 11. Performance profiling protocol

1. **Instrumentation** (R1.7): opt-in marks for evaluate, graph evaluation, compile, structured-clone size, worker round-trip, GPU execute (with the `timestamp-query` feature when available), 3D render and readback, encode and mux.
2. **Reference scenes**: (a) 20 solids and shapes with animation; (b) 3 text layers with kinetic presets; (c) a graph-heavy layer; (d) a particle emitter at capacity; (e) a 3D scene with shadows; (f) mixed production-like composition; (g) 60 s 1080p export.
3. **Environments**: SwiftShader (CI, labelled); at least one hardware adapter (name, driver and browser version recorded).
4. **Metrics**: median and p95 frame time per phase; dropped preview frames; worker message bytes per frame; export frames per second; peak JS heap and GPU memory where observable.
5. **Budgets**: set in R1 from measurements and **adopted by the owner's delegation (2026-11-30)**. Details in `motionforge/docs/renovation/PROFILING.md`:
   - 2D scrub step p95 ≤ 150 ms (SwiftShader);
   - evaluate and compile, each p95 ≤ 16 ms;
   - 3D and cold graph: no regression beyond the noise band;
   - a median regression over 25 % in two consecutive runs blocks stage acceptance.
6. **Tools**: Chrome performance panel and tracing; WebGPU Inspector (MIT; developer tool only, not shipped).

---

## 12. External resources and dependency decisions

| Resource | Licence (verified) | Use | Decision |
|---|---|---|---|
| three.js addons (`GLTFLoader`, `TransformControls`, `RGBELoader`) — github.com/mrdoob/three.js | MIT | R6 model import, gizmo, conditional HDRI | **Adopt** (existing dependency; verify WebGPU-renderer compatibility first). R6: `GLTFLoader` and `HDRLoader` (`RGBELoader`'s current name) adopted and verified on the WebGPU runtime; the gizmo is custom (screen-space), so `TransformControls` is not used. |
| Mediabunny — github.com/Vanilagy/mediabunny | MPL-2.0 | R7 MP4 muxing | **Conditional** (only if the R7.2 spike rejects in-house) |
| fflate — github.com/101arrowz/fflate | MIT | R7 ZIP | **Fallback only** (in-house STORE writer preferred) |
| bezier-easing — github.com/gre/bezier-easing | MIT | R4 solver reference | **Reference only** (no dependency) |
| Theatre.js — github.com/theatre-js/theatre | Core Apache-2.0; studio AGPL-3.0 | R4 timeline UX reference | **Reference only** (do not copy studio code) |
| Motion Canvas — github.com/motion-canvas/motion-canvas | MIT | Timeline and audio-sync ideas | **Reference only** |
| WebGPU Inspector — github.com/brendan-duncan/webgpu_inspector | MIT | Profiling and debugging | **Adopt as a developer tool** (not shipped) |
| anthropics/skills `webapp-testing` | Apache-2.0 (skill `LICENSE.txt`) | Agent-driven exploratory QA patterns | **Reference only** |
| Noto Sans — github.com/notofonts | OFL-1.1 | R8 fallback font subset | **Conditional asset** (one subset file) |
| Poly Haven HDRI — polyhaven.com | CC0 | R6 HDRI test fixture | **Conditional asset** (one small file, only if the gate is met). R6: gate met; one file, *Studio Small 03* reduced to 256 × 128 (128 KB), provenance in `motionforge/tests/fixtures/environments/README.md`. |
| Remotion | Source-available; company licence for 4+ staff | — | **Reject** (licence and architecture mismatch) |
| React Flow / xyflow | — | — | **Reject** (the in-house graph editor is capable) |
| lottie-web | MIT | — | **Postponed** with Lottie scope |

---

## 13. Postponed and rejected scope

| Item | Status | Reason | Re-entry criteria |
|---|---|---|---|
| Video layers | **Postponed** (supersedes ADR-0011 ordering; D5) | XL: decode, frame cache, timing, memory, export; not needed for the editor basics | R8 complete; an owner scope decision; a design note covering decode via WebCodecs, cache budget and seek accuracy tests |
| Expressions / modifier stack | Postponed | Needs language and sandbox decisions (OQ-1/OQ-7) | Owner-approved design; R4 property registry in place |
| Audio beat detection | Postponed | Low priority vs core workflow | Defined detector with timing and false-positive tests |
| Lottie import/export | Postponed | Large mapping surface, partial fidelity | Clear user demand and a defined feature subset |
| Firefox / Safari / mobile | Postponed | WebGPU-only release (ADR-0009/0010) | Owner decision plus a CI browser project and hardware evidence |
| GPU particle simulation | Postponed (ADR-0007; H-12) | No measured need | §4.2 GPU gate met with particle scene data |
| Alpha-channel video | Postponed | Codec and player support varies | After R7 MP4/WebM stable; owner request |
| glTF animation/skinning | **Moved into the renovation as R8.8** (2026-12-02, owner request) | Was: beyond static import | — |
| Shape trim paths, path morphing | Postponed | Point-correspondence and tessellation work | After R5; owner prioritisation |
| Particle over-life curves, animated emitter parameters | Postponed | Determinism and scope | After R5; owner prioritisation |
| Additional effects beyond the R5 core set | Conditional | §4.2 gate | Use case plus parity plus UI reachability |
| WebGL2/CPU fallback for users | Not in scope (open decision D-1 in `docs/audit/OWNER_DECISION_PACKET.md`) | WebGPU-required release | Owner decision |
| Remotion, React Flow adoption | Rejected | See §12 | — |

---

## 14. Risk register

| Risk | Likelihood | Impact | Mitigation | Stage |
|---|---|---|---|---|
| Baseline suite fails after install | Medium | High | Triage in R1; quarantine with issue references; no hidden retries | R1 |
| Cleanup removes cited evidence | Low | Medium | Reference checks (§9), link check, archive instead of delete when cited | R1 |
| Schema migrations corrupt or change projects | Low–Med | Critical | §6.4 policy, fixtures per version, visual preservation tests, journal backup | R3, R4, R6 |
| `App.tsx` extraction regresses behaviour | Medium | High | Behaviour-preserving PRs gated by full e2e and screenshots | R3 |
| Graph export slows exports | Medium | Low | Measure; export is offline; optimise only with data | R2 |
| Content-correct hashing costs time | Medium | Medium | Producer revisions preferred; hash once per buffer | R2 |
| Typed tracks expand scope | Medium | Medium | Limit to colour and vec2 | R4 |
| `three/addons` incompatible with the WebGPU renderer | Medium | Medium | Spike first; custom gizmo fallback | R6 |
| MP4 codec availability varies | High | Medium | Capability detection; WebM remains default; honest UI | R7 |
| Large ZIP sequences exhaust memory | Medium | Medium | Streaming route, explicit caps | R7 |
| SwiftShader evidence hides hardware issues | High | Medium | Hardware adapter runs in the harness | R1, R8 |
| Docs drift again | High | Low | Per-stage doc updates; no typed test counts | All |
| Scope creep across stages | Medium | High | Owner sign-off per stage; §13 re-entry criteria | All |

---

## 15. Decisions still requiring owner approval

**Resolved 2026-11-30.** D1–D9 have all been answered by the owner (D3, D4 and D9 delegated). D10–D13, raised by R8, are open (below).

| ID | Decision | Outcome |
|---|---|---|
| D1 | This file's name contained a colon, which Windows can't check out. | **Renamed** to `MotionForge - Audit and Renovation Plan.md`. Done in R1. |
| D2 | Install dependencies with the pinned lockfile and the pinned Playwright Chromium. No upgrades. | **Approved.** Frozen install used in R1. The lockfile change adds only importer entries for already-resolved packages. |
| D3 | MP4 route: in-house ISO-BMFF muxer or Mediabunny (MPL-2.0); is H.264/AAC a hard requirement? | **Delegated.** Spike in R7.2, then an ADR. MP4 with AV1/VP9 + Opus is acceptable where H.264/AAC can't be encoded. |
| D4 | What to do with `motionforge-baselines/stage12-entry/` (13 MB bundle). | **Removed from the tree in R1.** Recoverable from commit `5ec10bc`. SHA-256 and restore steps are in `motionforge/docs/stage12/BASELINE.md`, and the recovery was verified. |
| D5 | This plan supersedes the implementation order in ADR-0011. | **Confirmed.** ADR-0013 written; ADR-0011 marked superseded. |
| D6 | Stage naming. | **Confirmed: R1–R8.** |
| D7 | CI host. | **GitHub Actions with SwiftShader** (`.github/workflows/ci.yml`). No hardware-GPU runner, so hardware-gated work stays deferred. H.264 paths are tested with codec stubs. |
| D8 | Root logs. | **13 cited logs archived** to `motionforge/docs/archive/root-history/logs/`; the rest deleted (recoverable from `5ec10bc`). |
| D9 | When solids get their own colour and size (R3.3), existing solids either keep today's index-derived colour and 100×100 size (C14, recommended) or switch to the new defaults. | **Delegated, then decided: A (keep).** Existing solids keep their exact colour and 100×100 size, which are baked into the document in R3.3; new solids get the new defaults. Research (After Effects Solid Settings, Resolve Fusion Background, document-migration practice) is in the explainer: `motionforge/docs/renovation/D9_EXPLAINER.html`. |

**Open at R8 completion (2026-12-03).** R8 leaves four items that only the owner can close. None blocks the work in the tree; each blocks the final release tag:

| ID | Decision | Recommendation |
|---|---|---|
| D10 | Approve the four WCAG SC 2.5.7 (Dragging movements) exceptions: the 2D view's free pan offset, the 3D view's free orbit angle, a graph node's exact position, a dock's exact size. Each has a keyboard path (so SC 2.1.1 is met) and a single-pointer alternative for the common case. | Approve: none of the four changes the document except the node position, which has no visual meaning. Details: [`R8_RESULTS.md`](motionforge/docs/renovation/R8_RESULTS.md#r82--wcag-22-aa-checklist). |
| D11 | Hardware-adapter performance. Every measurement is SwiftShader (D7); plan §11.5 sets hardware targets when a hardware adapter is measured. | Run `corepack pnpm run perf:profile:hardware -- --chrome --headed` twice on a machine with a hardware WebGPU adapter (it refuses a software adapter) and record it in [`PERFORMANCE_REPORT.md`](motionforge/docs/renovation/PERFORMANCE_REPORT.md); set targets from it. Step by step, from cloning onwards: [`SETUP_AND_GPU_PERFORMANCE_GUIDE.md`](motionforge/docs/SETUP_AND_GPU_PERFORMANCE_GUIDE.md). |
| D12 | A licence for MotionForge itself. The repository declares none; third-party notices are in [`THIRD_PARTY_NOTICES.md`](motionforge/THIRD_PARTY_NOTICES.md) (MIT, Apache-2.0 for Draco, OFL-1.1 for Noto) and their texts ship in `dist/licenses/` (BUG-73). | Choose before any public release. Every common licence is compatible with the shipped dependencies except GPL-2.0-only (Draco is Apache-2.0). Recommended: Apache-2.0, unless the goal is to sell MotionForge or forbid closed forks. Families, compatibility, India-specific notes and how to apply it: [`LICENSE_GUIDE.md`](motionforge/docs/LICENSE_GUIDE.md). |
| D13 | Tag the release candidate `v1.0.0-rc.1` after reviewing R8. | Tag the merge commit of PR #7, the last R8 pull request. |

---

## 16. Relationship to existing documentation

- **This document is authoritative** for renovation scope, order and acceptance. It supersedes the planning content (not the evidence) of:
  - root `README.md` (Phase-0 brief);
  - root `MOTIONFORGE_architecture_proposal.md`, `OWNER_DECISION_REQUEST.md`, `PART_A_CORRECTION_REPORT.md`, `DEPENDENCY_RESOLUTION_REPORT.md`;
  - `motionforge/docs/audit/*` planning and priority sections;
  - `motionforge/docs/stage12/CONTINUATION_WORK_ORDER.md` and similar work orders;
  - the implementation order in `motionforge/docs/adr/ADR-0011-post-stage12-feature-work.md` (once D5 is confirmed).
- **Preserved, not deleted:** all defect narratives, evidence (`docs/evidence/**`), stage reports (`docs/stage-reports/**`), ADRs and scorecards. They are historical records and are cited from here.
- **Updated in R1:** `motionforge/README.md`, `docs/ARCHITECTURE.md`, and historical banners on superseded planning documents. **No existing document was modified while creating this plan.**
- Open items from `docs/audit/STAGE12_ALL_KNOWN_PROBLEMS_AND_FIXES.md` §1 are mapped as follows:

| Historical item | Mapped to |
|---|---|
| S12-A11Y, S12-REFLOW | R8.2 (plus UX tracks) |
| S-1 | R3.5/R3.6 |
| S-4/M-8 | R8.3 |
| S-22 | R6.4 |
| S-26/M-12 | R7.6 and §11 |
| M-11 | R7.4 |
| M-14/M-16 | §11 |
| M-15 | R6.6 |
| L-3/L-4 | R1.6/R8.6 |
| L-8 | R1.2 |
| S-6, A-2n, S-8a, S-27/S-28 | §13 (postponed) |
| S12-V1, HIST-PARTICLE-FLAKE | Monitored in R1 baseline and R8.5 flake runs |

---

## 17. Appendix: evidence index

| Topic | Location |
|---|---|
| Graph export gap | `apps/motionforge/src/App.tsx:182`; `apps/motionforge/src/app/export-runtime.ts:141–166`; `packages/engine/eval/src/evaluate.ts:864–905`; `packages/engine/export/src/frame-source.ts:240–268` |
| Graph pixel key | `apps/motionforge/src/renderer/graph-pixels.ts:44` (`graph:<id>`) |
| GPU graph bridge unused | `packages/engine/graph/src/render-bridge.ts`; only caller `tests/unit/graph-bridge.test.ts` |
| Hit-test limited to solids | `apps/motionforge/src/features/viewport/hitTest.ts:127–152`; `features/workspace/Viewport.tsx:305–424` |
| Sampled image hash | `packages/engine/render/src/compile.ts:325–345, 728`; `packages/platform/gpu/src/executor.ts:594, 673, 914` |
| Solid defaults | `packages/engine/eval/src/evaluate.ts:985–989` |
| 3D viewport interaction | `apps/motionforge/src/features/viewport3d/Viewport3D.tsx:391–432` (orbit only), `434–576` (nudge buttons) |
| 3D readback | `apps/motionforge/src/features/viewport3d/threeRenderer.ts:199–237` |
| Multi-clip audio works | `apps/motionforge/src/platform/audio-playback.ts:78–249` |
| 3D in preview works | `apps/motionforge/src/features/workspace/Viewport.tsx:85–90, 182`; `tests/e2e/viewport-composition-3d.spec.ts` |
| Export formats | `packages/engine/export/src/jobs.ts` (`png`/`jpeg`/`webm`); `capabilities.ts:27–69`; in-house muxer `webm.ts`, `ebml.ts`, `webm-read.ts` |
| MP4 limitation note | `motionforge/docs/ARCHITECTURE.md:510` |
| Sequence downloads | `apps/motionforge/src/app/useExport.ts:401–432` |
| History limit | `apps/motionforge/src/commands/useDocumentHistory.ts` (`historyLimit: 200`) |
| Autosave | `apps/motionforge/src/app/config.ts:18` (1,200 ms); `packages/engine/project-store/src/recovery.ts`; `packages/platform/persistence/src/journal.ts:54` (2 MiB) |
| Particle schema | `packages/domain/doc/src/sim-schema.ts` |
| Effects, masks, blend modes | `packages/domain/doc/src/schema.ts:195–235` |
| Report-policy constraint | `motionforge/tests/integration/report-policy.test.ts` |
| Toolchain-policy constraint | `motionforge/tests/integration/toolchain-policy.test.ts` |
| Tests writing tracked evidence | `tests/e2e/correction-evidence.spec.ts:41–100`; `tests/e2e/stage12-*.spec.ts`; `tests/gpu/scene3d-golden.spec.ts` |
| Historical open-work inventory | `motionforge/docs/audit/STAGE12_ALL_KNOWN_PROBLEMS_AND_FIXES.md` §1 |
| Superseded implementation order | `motionforge/docs/adr/ADR-0011-post-stage12-feature-work.md` |
