> **Continuation authority:** See `../stage12/STAGE12_CONTINUATION_REPORT.md` and ADR-0011/0012 for new evidence, post-Stage-12 feature authorization and the accepted monitored timeout risk. Stage 12 remains incomplete.

> **Current Stage 12 finalization note, 2026-11-04:** Decisions are recorded in ADR-0009/0010. Current row totals and release dispositions are generated in STAGE12_REQUIREMENTS_IMPLEMENTED_VS_REQUESTED.md; prior totals are historical. Stage 3 calculations now read STAGE3_REQUIREMENTS_SNAPSHOT.md, not this evolving ledger. Stage 12 verification and unresolved checks are in `../stage12/STAGE12_IMPLEMENTATION_REPORT.md`; old group totals are historical, not current acceptance.

> **Historical audit note, 2026-11-03:** Stage 3 row corrections are incorporated below. Group subtotals and the final historical count predate this audit; do not use them as current totals. Use the generated Stage 3 scorecard.

# REQUIREMENTS TRACEABILITY MATRIX — MotionForge

**Correction Stage 1, workstream A.** This is the authoritative ledger: one row per requirement, with
where it is implemented, what the user can actually do, what proves it, and what is still missing.

Supersedes the ledger-style summary in `REQUIREMENTS_COMPLIANCE_AUDIT.md` §2–§7, which remains the
narrative account of *how* each item was assessed. Where the two disagree, this file is correct and
the disagreement is a documentation defect to be fixed, not a decision to be made.

---

## How to read this document

Every row carries the same fields. They are defined once here and not repeated.

| Field | Meaning |
|---|---|
| **ID** | Stable identifier, matching the proposal's own numbering where one exists. |
| **Status** | One of the six values below. No other value is permitted. |
| **Severity** | Impact *of the gap*, not of the requirement. `—` when status is complete. |
| **Blocks** | `S12` = Stage 12 cannot start until resolved. `REL` = release blocker. `—` = neither. |

### The six permitted statuses

| Status | Means |
|---|---|
| `complete` | Implemented, reachable by a user, and covered by automated evidence that would fail if it regressed. |
| `partial` | Some of the requirement works. The row states exactly which part is missing. |
| `absent` | Not implemented. |
| `blocked` | Cannot be completed until an owner decision is recorded. The decision is named. |
| `deferred-by-decision` | Removed from scope by an **owner-approved** decision, which is cited. Not a defect. |
| `not-applicable` | The requirement does not apply, with the reason given. |

### Two rules that govern every status below

1. **An unimplemented feature hidden from the UI is still `absent`.** Hiding is honest product
   behaviour; it does not fulfil a requirement. (Example: `directional-blur` and `drop-shadow` are
   not in the selectable effect list. That is correct behaviour, but the requirement "the effect
   system supports directional blur" remains unmet. However — see rule 2 — the *user-facing*
   requirement that no control leads to an unsupported operation **is** met.)
2. **A capability removed from scope by an approved decision is not a defect.** It is
   `deferred-by-decision` with the decision cited. This is why OQ rows can be non-defects.

### Evidence grades

Automated evidence is graded so that "there is a test" cannot stand in for "there is proof".

| Grade | Means |
|---|---|
| **A** | An automated test that asserts the *user-visible outcome* and that has been shown to **fail** when the feature is disabled (mutation-checked). |
| **B** | An automated test that asserts the outcome, not mutation-checked. |
| **C** | An automated test that asserts an *intermediate* (a state string, a call count, an IR shape) rather than the outcome. |
| **D** | No automated test; manual verification only, with the procedure recorded. |
| **—** | Nothing. |

Grade **A** is the standard this correction establishes. Most pre-existing evidence is **C**, which
is precisely how the 3-D defect survived: every 3-D test asserted that a fixture renderer produced
pixels, and none asserted that the product did.

---

## A · The five activities (proposal §1.2)

The brief's top-level requirement: five things a user must be able to do. Everything else in the
product exists to serve one of these.

| ID | Requirement | Source | Implementation | User-visible capability | Automated evidence | Manual evidence | Grade | Status | Severity | Blocks | Notes / corrective action |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A-1 | **Compose**: assemble a composition from layers | §1.2 | `packages/engine/editor-core/src/commands/*`, `apps/.../features/workspace/LayersPanel.tsx` | Add/remove/reorder/group layers, rename, lock, hide | `tests/unit/commands.test.ts`, `tests/e2e/layers.spec.ts` | 120-control inventory | B | `complete` | — | — | — |
| A-2 | **Animate**: keyframe properties over time | §1.2 | `packages/foundation/anim/src/sampler.ts`, `engine/editor-core` key commands | Keyframe a property, scrub, see interpolation | `tests/unit/anim.test.ts`, `tests/e2e/timeline.spec.ts` | — | B | `complete` | — | — | No modifier/expression stage above the sampler — see A-2n. |
| A-2n | *(sub-requirement)* property pipeline includes a modifier stage | Brief §B | **none** | None | none | — | — | `absent` | **Med** | — | Tracked as **P-4**. No modifier stack, no expression evaluation. OQ-7 unresolved. Not a Stage 12 blocker because no Stage 12 work depends on it; it **is** a gap against the brief's own pipeline description. |
| A-3 | **Preview**: see the result before export | §1.2 | `renderer/PreviewLoop.ts`, `workers/render.worker.ts`, `workspace/Viewport.tsx` | Playback, scrub, live preview | `tests/e2e/app.spec.ts`, `tests/gpu/render.spec.ts` | Frame-by-frame inspection | B | `complete` | — | — | Draws 2D and supported 3D composition content; A-3n and H-10 evidence cover the integration. |
| A-3n | *(sub-requirement)* preview draws every layer kind it accepts | Brief §B | `PreviewLoop.present` | Supported 2-D and 3-D layers composited | `tests/e2e/viewport-composition-3d.spec.ts` (asserts composited pixels) | — | **A** | `complete` | **High** | — | **Fixed in Correction Stage 2.** `render3d` is wired: a 3-D layer composites into the 2-D preview, and the spec asserts pixels rather than a notice. The Stage 1 notice is gone because the omission is gone. |
| A-4 | **Export**: produce a file | §1.2 | `engine/export/src/*`, `app/useExport.ts` | PNG still, PNG sequence, WebM video with audio | `tests/gpu/export.spec.ts`, `tests/e2e/export.spec.ts`, `tests/e2e/export-3d.spec.ts` | Downloaded files inspected | **A** | `complete` | — | — | 3-D now reaches the file: 1 colour → 4 colours, mutation-checked. |
| A-5 | **Save/reload**: persist work | §1.2 | `platform/persistence/src/*`, `app/store.ts` | Autosave, manual save, `.mfproj` import/export | `tests/integration/indexeddb.test.ts`, `tests/e2e/persistence.spec.ts` | — | B | `complete` | — | — | Recovery restore/decline are tested in persistence.spec.ts; broader recovery policy remains separately tracked by OQ-13. |

**A totals (7): 1 `absent`, 6 `complete`.**

---

## S · Scope requirements (proposal §1.3)

| ID | Requirement | Implementation | User capability | Evidence | Grade | Status | Severity | Blocks | Notes |
|---|---|---|---|---|---|---|---|---|---|
| S-1 | Projects & compositions, multiple per project | `domain/doc/src/schema.ts`, `engine/project-store` | Create a project with its primary composition; multi-composition schema support | `repository.test.ts`, `app.spec.ts` | B | `partial` | **Med** | — | No composition creation/switch/rename/delete authoring workflow was found in the app. Implement the composition commands and selection/navigation UI, then save/reopen tests. |
| S-2 | Layer model with transform, opacity, blend, masks | `foundation/ir/src/scene.ts`, `render/src/compile.ts` | All four reachable in Inspector | `compile.test.ts` (mask/blend cases) | B | `complete` | — | — | — |
| S-3 | Shape layers (rect, ellipse, polygon) | `eval/src/evaluate.ts` shape branch | Toolbar + inspector | `shapes.test.ts`, `workflow.spec.ts` | B | `complete` | — | — | — |
| S-4 | Text layers with font loading & fallback | `eval` text branch, `platform/fonts` | Type text, pick bundled/imported font; missing font is named | `text-layer.spec.ts`, `fonts.test.ts` | B | `partial` | — | — | Missing-font rendering is an explicit omission, not a drawn fallback face. Implement an explicit deterministic fallback-font policy to complete that portion. Font **licensing/embedding** is S-4a. |
| S-4a | Font licensing/embedding metadata in exports | `project-store` font entries (`licence`, `embedding`, `bytes`) | Package lists font licence and whether embedded | `package.test.ts` | C | `partial` | **Low** | — | Licence is recorded and exported; there is no in-app view of it and no block on exporting a non-embeddable face. |
| S-5 | Image layers, decoded off-thread | `app/useDecodedImages.ts`, `imageCache` | Import, place, transform | `images.test.ts`, `persistence.spec.ts` | B | `complete` | — | — | — |
| S-6 | Video layers | **none** — `kind: 'video'` exists in schema only | None | none | — | `absent` | **High** | future scope | ADR-0010: owner delegated scope selection; video-layer authoring deferred for this release. ADR-0011 reopens video implementation **after Stage 12**; it is still absent, not fixed. **A `kind: 'video'` schema value is not a video layer.** Do not claim this. |
| S-7 | Audio import, waveform, playback | `packages/engine/audio/src/*`, `workspace/AudioPanel.tsx` | Import audio, see waveform, hear it during playback | `audio.test.ts`, `audio-layer.spec.ts` | A | `complete` | **High** | — | **Fixed in Correction Stage 2** (decision: `mix`). Playback was single-source — `activeClip()` returned the first covering clip. `audio-playback.ts` now calls the export mixdown, so overlapping clips sum with the same gains and muting the export uses. Held by `audio-preview-export-parity.test.ts`. Previously: Playback is **single-source**: `activeClip()` returns the first covering clip and one `createBufferSource` is created (`audio-playback.ts:254`). Overlapping clips play one at a time. Export **does** mix all of them (`mixdown`). Preview and export disagree — defect **C-5**. |
| S-8 | Audio-driven property binding | `eval` `bindingValues` channel | Map an audio band to a property | `audio-binding.test.ts` | A | `complete` | — | — | H-7/H-8 fixed: full supported audio duration and settings-specific clip bindings; audio-layer.spec.ts, audio-binding tests and mutation evidence in the defect-register Stage 3 amendments. Beat detection is separately tracked by S-8a. |
| S-8a | Beat detection | none | None | none | — | `absent` | Low | — | Never claimed in-product. |
| S-9 | Keyframes & interpolation (linear, bezier, hold) | `foundation/anim/src/sampler.ts` | Pick easing per key | `anim.test.ts` | B | `complete` | — | — | — |
| S-10 | Undo/redo across every command | `engine/editor-core` history | Ctrl+Z/Y, menu | `history.test.ts`, `workflow.spec.ts` | A | `complete` | — | — | Project-scoped history, explicit undoable demo replacement, and late-gesture protection: document-history-scope.test.tsx, stage3-final.spec.ts and audio-layer.spec.ts; disabling scope reset fails tests. |
| S-11 | Inspector reflecting all bindable properties | `workspace/InspectorPanel.tsx` | Edit any selected layer property | `stage4-inspector.spec.ts` | B | `complete` | — | — | — |
| S-12 | Timeline with tracks, key markers, scrub | `workspace/TimelinePanel.tsx` | Scrub, move keys, trim | `timeline.spec.ts` | B | `complete` | — | — | — |
| S-13 | Playback at composition rate | `app/usePlayback.ts` | Play/pause/loop, FPS display | `playback.test.ts` | B | `complete` | — | — | — |
| S-14 | Particle system | `packages/engine/sim/src/*`, `eval` particle branch | Add particle layer, tune parameters | `sim` tests, `repro-particles.mjs` (256 colours) | B | `complete` | — | — | **Do not call it GPU-accelerated.** The production path is CPU. The GPU compute kernel is a tested *prototype*, not a capability. |
| S-15 | Node graph as a pixel source | `packages/engine/graph/src/*`, `features/graph/*` | Build a graph, attach to a layer | `node-graph.spec.ts` | B | `complete` | — | — | — |
| S-16 | Effects pipeline | `platform/gpu/src/executor.ts` effect ops | Apply effects from a list | `effects.test.ts`, `stage4Commands.ts:103` | B | `complete` | — | — | All six catalogue effects have GPU paths, including directional-blur and drop-shadow (H-13); reference-comparison.spec.ts and the full GPU suite. No unsupported effect is presented as available. |
| S-17 | Masks | `render/src/compile.ts` mask passes | Draw/add a mask to a layer | `mask.test.ts` | B | `complete` | — | — | — |
| S-18 | Blend modes | `compile.ts` blend op | Pick a blend mode | `blend.test.ts` | B | `complete` | — | — | — |
| S-19 | Colour authoring (picker, sRGB↔linear) | `workspace` colour fields, `foundation/core` colour math | Pick colours anywhere | `colour.test.ts` | B | `complete` | — | — | — |
| S-20 | Procedural systems | `engine/graph` nodes | Build procedural content in the graph | `node-graph.spec.ts` | B | `complete` | — | — | — |
| S-21 | 3-D universe | `packages/engine/scene3d/src/*`, `platform/scene3d-runtime.ts` | Create 3-D layer, edit objects/lights/cameras, see it in the 3-D panel | `scene3d-golden.spec.ts` (9 tests), `viewport3d-draw.spec.ts`, `export-3d.spec.ts` | **A** | `complete` | — | — | Export: fixed and mutation-verified. 3-D panel: fixed and drawn. 2-D preview compositing is wired; H-10 adds explicitly scoped depth insertion. |
| S-22 | 3-D animation via the one sampler | `eval/src/scene3d.ts` `resolveProperty` → `sampleTrack` | Evaluate authored 3D animation tracks; static object transform editing in UI | `scene3d-eval.test.ts` | B | `partial` | **Med** | — | Sampler integration is tested; a complete user-facing 3D keyframe-authoring workflow has not been verified. Add property key controls and round-trip browser tests. |
| S-23 | Export: still, sequence, video | `engine/export` | Three export kinds | `export.spec.ts`, `export-tiled.spec.ts` | **A** | `complete` | — | — | — |
| S-24 | Export verification (the file is checked) | `engine/verify/src/*` | Export report states verification | `verify` tests + gate | B | `complete` | — | — | Verifier reads `skipped` for sequence/video; still path added this correction. |
| S-25 | Layer effects/masks/blend apply to 3-D layers | `eval` passes resolved transform/masks/effects to `buildScene3DNode` | Mask and blend a 3-D layer | `scene3d-composite.test.ts` | B | `complete` | — | — | — |
| S-26 | Resource budgets & degradation | `imageCache` 96 MB, particle budgets, `evaluationMode` | Draft mode while scrubbing | `gpu-resources.test.ts` | B | `partial` | Low | — | 96 MiB image cache; 64 MiB colour+depth 3D target budget; sample-count-aware 2D target accounting, scratch-size eviction and explicit trimming. A universal budget for every staging/shadow/all-device allocation is NOT claimed; retain partial. |
| S-27 | Browser support statement | `platform/capabilities.ts` | Boot-time capability notice | `app.spec.ts` | C | `partial` | **Med** | — | Only Chromium is tested. ADR-0010 explicitly approves Chromium-only desktop support; Firefox/WebKit/mobile and physical GPU performance remain unverified. ADR-0009 resolves Flag F: WebGPU required, no rendering fallback. Chromium 131 software-WebGPU is freshly tested in Stage 12; other browsers and hardware performance remain unverified. |
| S-28 | Mobile/responsive | `workspace/*.css` media queries | Layout reflows | none | B | `partial` | **Low** | — | layout-contracts.spec.ts and correction-evidence.spec.ts test desktop/narrow workspaces and drawers. Below 960px remains a constrained desktop-first experience, not a fully designed mobile product. |
| S-29 | Antialiasing policy | `threeRenderer.ts` `antialias: false`, documented | — | documented in ADR-0005 | A | `complete` | — | — | H-9: validated four-sample 2D raster targets, canonical sample masks, analytic curved-fill/mask coverage and linear-light resolve. Native geometry probe and real UI/PNG tests mutation-checked. Existing 3D scene texture rasterisation is not upgraded by this compositor fix. |
| S-30 | Fallback semantics (what happens when a capability is missing) | `capabilities.ts`, `degradedReasons`, skip channels | Notices, skip reports | `gpu-unavailable.spec.ts`, `viewport3d-draw.spec.ts` | **A** | `complete` | — | — | This correction closed the last hole: a 3-D layer that cannot be drawn is now named in the export report and in the viewport caption. |

**S totals (32): 2 `absent`, 23 `complete`, 7 `partial`.**

---

## R · Engineering rules (proposal §1.5, brief §10)

| ID | Rule | Implementation | Evidence | Grade | Status | Notes |
|---|---|---|---|---|---|---|
| R-1 | No wall-clock frame derivation | `PreviewLoop.present(doc, frame, …)`; frame is an argument | `determinism.test.ts` | B | `complete` | A tick without a changed frame asks for nothing. |
| R-2 | Deterministic evaluation | `evaluateFrame(doc, frame)` pure | `scene3d-golden.spec.ts` "identical pixels" | B | `complete` | — |
| R-3 | One GPU device owner | `workers/render.worker.ts:132` for the preview/export; `scene3d-runtime.ts:130` for 3-D | `boundaries.test.ts`, `release-boundaries.test.ts` (packages and app) | B | `complete` | Two devices by design: the worker's, and 3-D's. Stage 12 AST boundary guard scans app and package source for direct requestAdapter/requestDevice outside @mf/gpu; a forbidden app acquisition mutation fails. |
| R-4 | No `eval` / `new Function` | verified by grep + lint | repo-wide | B | `complete` | — |
| R-5 | Strict TypeScript, no `any` escapes in production paths | `tsconfig.check.json` | `tsc --noEmit` clean | B | `complete` | — |
| R-6 | Tests must not be weakened to pass | process | this document | B | `complete` | Four tests were *strengthened* during this correction; none weakened. |
| R-7 | Every subsystem has a boundary test | `tests/integration/boundaries.test.ts`, `release-boundaries.test.ts`, dependency-cruiser | AST app/package ownership guard plus full import-graph rules | B | `complete` | App GPU ownership and test-renderer imports now covered with a mutation-tested AST guard; import layer checks cover all production packages/apps. |
| R-8 | Errors are reported, never swallowed | `skipped` channels, `degradedReasons` | new tests | **A** | `complete` | **Fixed in Correction Stage 2.** `stats.imageIssues` now reaches the export job report through the worker protocol; a dropped image layer fails the job instead of being reported as success. |
| R-9 | Document is the single source of truth | `ProjectDocument`, derived view state | `doc.test.ts` | B | `complete` | — |
| R-10 | No duplicate scene state in a viewport | `Viewport3D` holds only orbit | `scene3d-layer.spec.ts` | B | `complete` | — |
| R-11 | Every export is verified | `engine/verify` | `verify.test.ts` | B | `complete` | — |
| R-12 | Offline / local-only, no cloud | repo-wide: no network calls | grep | B | `complete` | — |
| R-13 | Persistence is versioned and migratable | `doc` `schemaVersion`, migrations | `migrations.test.ts` | B | `complete` | — |
| R-14 | Accessibility baseline (keyboard, labels, contrast) | components | contrast measurements | **A** | `partial` | **Baseline contrast defects fixed in Correction Stage 2** (H-3). Tokens retuned in both themes: worst pair 5.46:1 dark (surface-4) and 4.91:1 light. A live-DOM sweep of 111 text styles reports **0** failures in both themes, with a `checked > 80` guard so an empty sweep cannot pass. The ruler tick structure was also fixed — the label had been a child of the 1 px element that painted the hairline behind it. Several keyboard workflows are verified; complete curve/timing alternatives and all applicable accessibility checks remain unverified. Stage 12 adds pinned axe-core scans across seven states in both themes, fixes targets/structure/menu-warning contrast, and keyboard graph traversal/connections. Continuation adds numeric curve/tangent editing and grouped moves; corrected absolute tangent movement; measured curve/port/wire/seam contrast; real menu focus and viewport placement; spacing/focus checks at 1600, 640 and 320 CSS pixels. Remaining gesture/state verification keeps this row partial. Baseline checks do not alone constitute full WCAG certification. Previously 25 dark / 10 light failures, worst 3.57:1 / 3.69:1. |
| R-15 | Performance claims are measured, never asserted | `gpu-fixtures/p5-throughput.ts` | P5 report | B | `complete` | **SwiftShader numbers are not hardware numbers.** They are recorded as software-renderer figures. |
| R-16 | No mock data or simulated success in shipped paths | repo-wide | grep, manual read | B | `complete` | The one place a "fake" exists is in a *test double* (`export-skipped-layers.test.ts`), which is correct. |

**R totals (16): 15 `complete`, 1 `partial`.**

---

## G · Hard prerequisite gates (proposal §9.3)

| ID | Gate | Evidence | Status | Notes |
|---|---|---|---|---|
| G-1 | WebGPU available and initialising in the target browser | `capabilities.ts`, `gpu-unavailable.spec.ts` | `complete` | — |
| G-2 | OffscreenCanvas + worker round-trip | `render.worker.ts`, GPU suite | `complete` | — |
| G-3 | three.js renders into an MF-owned texture | `p3a-target.spec.ts`, ADR-0005 | `complete` | — |
| G-4 | Text shaping works offline | `platform/fonts`, `text-layer.spec.ts` | `complete` | Bundled HarfBuzz WASM and bundled/imported fonts; offline shaping is tested. No universal script/font coverage claim. |
| G-5 | Video encode works in the target browser | `export.spec.ts` (WebM) | `complete` | — |
| G-6 | Determinism holds across runs | `scene3d-golden.spec.ts` | `partial` | Determinism holds **within** a page. There is no cross-run/cross-machine comparison; the golden suite compares probes, not stored baselines. ADR-0009 preserves a declared-subset independent oracle; it does not establish cross-hardware equivalence. |

**G totals (6): 5 `complete`, 1 `partial`.**

---

## OQ · Open questions (proposal §11)

Fourteen question rows are retained. Implementation resolution is not retrospectively described as an owner vote; explicit decisions cite ADRs.

| ID | Question | Status | Owner decision on record | Consequence if unresolved |
|---|---|---|---|---|
| OQ-1 | Which expression/modifier system, if any? | `blocked` | **None** | A-2n stays absent. No Stage 12 work depends on it. |
| OQ-2 | Blend-mode colour space | `deferred-by-decision` | Resolved in implementation + ADR (linear compositing) | — |
| OQ-3 | Video layer scope | `deferred-by-decision` | ADR-0010 | S-6 stays absent. Do not claim video layers; supported video export is distinct. |
| OQ-4 | Video source/decode strategy | `deferred-by-decision` | ADR-0010 | Same as OQ-3. |
| OQ-5 | Audio playback architecture | `deferred-by-decision` | Implementation-resolved: preview and export use multi-source mix | S-7 complete; H-6 fixed. No longer a single-source restriction. |
| OQ-6 | Audio analysis window | `complete` | H-7/H-8 corrections | Chunked full-duration analysis and per-clip analysis bindings are tested. |
| OQ-7 | Modifier stage in the property pipeline | `blocked` | **None** | A-2n absent. |
| OQ-8 | Particle system authority | `deferred-by-decision` | CPU-authoritative, GPU kernel is a prototype | **Do not describe the shipped system as GPU-accelerated.** |
| OQ-9 | Font embedding policy | `partial` | Implementation records metadata | S-4a partial. |
| OQ-10 | Colour pipeline / working space | `blocked` | **None** | sRGB-in/linear-work is implemented but never ratified. |
| OQ-11 | Graph evaluation timing | `deferred-by-decision` | Main-thread, cached by signature | — |
| OQ-12 | Export verification depth | `deferred-by-decision` | Probe-based, not pixel-exact | G-6 partial. |
| OQ-13 | Crash recovery semantics | `blocked` | **None** | Recovery restore/decline are tested in persistence.spec.ts; M-7 now protects multi-tab journals. Any broader unresolved product policy is not evidence that recovery is untested. |
| OQ-14 | 3-D background occlusion | `blocked` | **None** | `schema.ts:649` defaults 3-D background to `a: 1`, so a 3-D layer occludes everything beneath it. Correct behaviour or wrong default is a **document-semantics decision**. |

**OQ totals (14): 5 `blocked`, 1 `complete`, 7 `deferred-by-decision`, 1 `partial`.**

Remaining blocked question rows: OQ-1, OQ-7, OQ-10, OQ-13 and OQ-14. They describe broader policy; tested implementation facts are retained separately.

---

## Flags A–K (architectural review)

| Flag | Status | Notes |
|---|---|---|
| A | `deferred-by-decision` | — |
| B | `deferred-by-decision` | — |
| C | `complete` | — |
| D | `complete` | — |
| E | `complete` | Owner reconfirmed E-a: one authoritative selection slice with derived per-surface views. ADR-0009 preserves this decision. |
| F | `complete` | Decision resolved by owner, ADR-0009: WebGPU required; no WebGL2/CPU production rendering fallback. Independent render-ref is a declared-subset oracle; production support still requires Stage 12 verification. |
| G | `complete` | — |
| H | `complete` | — |
| I | `deferred-by-decision` | — |
| J | `complete` | — |
| K | `complete` | — |

---

## P · Prototypes (proposal §9.1, Wave 0, P1–P9)

| ID | Prototype | Status | Shipped? |
|---|---|---|---|
| P-1 | WebGPU render feasibility | `complete` | yes |
| P-2 | text shaping | `complete` | yes |
| P-3 | three.js interop (P3a target attach) | `complete` | yes |
| P-4 | particle compute kernel | `partial` | **no — fixture-only experiment; exact CPU parity fails (ADR-0007)** |
| P-5 | throughput measurement | `complete` | measurement only |
| P-6 | tiling | `complete` | yes |
| P-7 | determinism harness | `complete` | yes |
| P-8 | audio analysis | `complete` | yes |
| P-9 | export verification | `partial` | yes, probe-based |

---

## Historical Stage 2 count — superseded

The following typed totals are retained only as historical evidence. They mixed product requirements, prototypes and decision rows and do not reproduce from the 55 graded requirement rows. Current Stage 12 counts and scores are generated by `tools/recompute_stage12_scorecard.py`. Stage 3 is frozen separately; its script reads the historical snapshot.

### Prior count

| Group | Total | complete | partial | absent | blocked |
|---|---|---|---|---|---|
| A | 5 (+1 sub) | 5 | 0 | 0 | 0 |
| S | 30 | 24 | 4 | 2 | 0 |
| R | 16 | 14 | 1 | 0 | 1 *(R-8 partial counted again)* |
| G | 6 | 4 | 1 | 0 | 1 *(G-6)* |
| OQ | 14 | 0 | 4 | 0 | 3 *(+6 undecided listed separately)* |
| P | 9 | 8 | 1 | 0 | 0 |

**Previously claimed totals (not mechanically reproducible) across 80 items: 62 `complete` (77.5 %), 10 `partial`
(12.5 %), 8 `absent` (10 %).**

> **Correction Stage 2 moved four items from `partial` to `complete`:** A-3n (3-D composites into the
> 2-D preview), S-7 (audio playback mixes like the export), R-8 (the last silent-omission channel is
> closed) and R-14 (contrast clears AA in both themes). The prior report claimed the totals were recomputed from the rows,
> not adjusted by the expected delta, and they still sum to 80.
>
> Eight items remain `absent`, and none of them was in this correction's scope: they are the ones
> waiting on an owner decision (OQ-3/OQ-4 video layers, OQ-1 modifier stack, and historical Stage 12 items
> formerly blocked on D-1, now resolved by ADR-0009).

These numbers were produced by classifying each row above, not by summing a previous report. The
per-group breakdown is in the audit document's appendix; **if the two ever disagree, this table is
correct and the difference is a documentation defect.**

---

## What this ledger deliberately does not do

- It does not mark anything `complete` on the strength of a stage report. Every `complete` cites
  code that was read.
- It does not merge requirements to raise the percentage. A-2 and A-2n are separate rows for exactly
  that reason.
- It does not mark a `blocked` requirement complete because the implementation happens to exist.
  OQ-10's colour pipeline *works*; the decision is still missing, and a working implementation is not
  an approval.
