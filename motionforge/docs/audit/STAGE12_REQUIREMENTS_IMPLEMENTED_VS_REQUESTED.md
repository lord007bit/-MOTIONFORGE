> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

> **Checkpoint audit b0213b5 — subsequent work:** The complete audit below is retained as the frozen starting inventory. Read [the current continuation report](../stage12/STAGE12_CONTINUATION_REPORT.md) first for new fixes, current gate decisions and the frozen 20% target. L-3, L-4 and L-8 are now newly closed; the timeout is owner-accepted monitoring, not fixed.

# Stage 12 — requested versus actually implemented

**Audit date: 2026-11-04. Status: current-state audit, not a completed-Stage-12 certificate.**

The owner asked to finish all remaining Stage 12 work and then produce two detailed audits. Substantial additional work and fresh regression are complete, and these files now exist. **The request to complete Stage 12 is not yet fulfilled. Six of nine gates are verified; gates 4, 5 and 9 remain partial.** Stage 13 has not started. The count is not an effort percentage. This document must not be described as a post-completion acceptance report.

## 1. Scope and decisions actually authorised

| Request / constraint | Actual disposition | What this does not mean |
|---|---|---|
| Stage 12 only; no stable rewrite or feature expansion | Existing product hardened; architecture preserved | No Stage 13 audit or project-complete declaration |
| Preserve baseline before edits | Entry commit `70ed09ce973e6d9d75a44603eb17f1d8c9e5f2cf`, tag `stage12-entry-correction3`; independent verified 727-file bundle, 21,245,158 bytes | Generated dependencies/build directories are not a substitute for the source bundle |
| WebGPU required, no fallback | ADR-0009; production unavailable state is explicit; unready renderer cannot enable export | `render-ref` is an independent declared-subset oracle, not a production fallback; `render-soft` is test-only |
| Two GPU devices | Preserved ADR-0005 with separate ownership and target accounting | No one-device claim or universal sum of every GPU allocation |
| CPU particles / H-12 | Preserved ADR-0007 owner deferral; experiment kept outside production exports | Six expected failures are not six successful GPU-particle features |
| E-a selection and established workspace design | Shared selection, six-column/three-row grid, four splitters, named docks and `mf.workspace.layout.v1` retained | No substitute selection model or redesign |
| Chromium-only tested desktop | Owner-approved ADR-0010 | No Firefox/WebKit/mobile/physical-GPU certification; no waiver of accessibility |
| Video-layer release scope delegated to assistant | Deferred import/editing in ADR-0010; S-6 remains absent | Existing video **export** is retained; a schema enum is not video-layer implementation |
| 128 MiB retained encoded-export budget | Explicit owner approval; exact-size file retention, safe refusal, save/clear guidance | Not a bound on total browser/GPU/encoder/Blob memory; older files are not silently discarded |
| Every demonstrated fix needs failing and mutation evidence | Evidence retained for lifecycle, availability, contrast, semantic targets, graph keyboard, retention/delivery and timeline selection | Test setup mistakes and guessed selectors are not counted as product defects |
| Pixel claims require measurements, not adjectives | Quantitative evidence retained below; no tolerance widening | SwiftShader timings are not hardware performance |

## 2. Stage 12 workstream compliance

| Requested work | Actually implemented / verified | Status and remaining work |
|---|---|---|
| Reconcile prompt, architecture and decisions | Minimal prompt diff; ADRs 0005/0007/0008/0009/0010; frozen historical ledger; current corrections | **Complete** for the disclosed decisions; broader product questions remain tracked, not silently decided |
| WebGPU capability detection and unavailable behaviour | Worker/transfer checks, actionable WebGPU-required notice, ready-client publication and export gating | **Complete within tested Chromium scope**; unsupported-browser fault cases use explicit unit doubles, not fabricated physical tests |
| Independent reference / test-only soft renderer | App+package AST ownership/import guards; independent reference comparisons; boundary mutants | **Complete within declared subset**; not universal effect/font/particle parity |
| Device acquisition/recovery and worker failure | Race sharing, terminal disposal, late-init destruction, stale-loss callback protection, pending promise/timer cleanup | **Complete to environment capability**; physical driver resets not verified |
| 3D runtime concurrency/lifecycle | Synchronous outstanding-work reservation, queued task disposal, late renderer-init cleanup | **Complete for tested races**; three observed red tests, green run and baseline mutants |
| Scheduling, cancellation and resources | Bounded outstanding work, cache/target accounting, scratch trimming, release tests; measured P5 | **Implemented, bounded verification**; no universal global allocation budget |
| Retained export memory | 128 MiB encoded-file cap; exact-size copies; per-job deletion/accounting; no loss of existing artifacts on overflow | **Complete for retained encoded bytes**; temporary encoder/Blob memory and OPFS streaming remain outside this cap |
| Export failure truthfulness | Sink exceptions propagate as `io-failed` through queue and runner, never false success | **Complete**; actual red/green and sink-swallow mutant |
| Keyboard and semantic UI corrections | Layers grid semantics; independent timeline buttons; 24px targets; bounded graph Tab; keyboard/two-click connect and disconnect; keyboard timeline key selection/delete | **Fixes complete**, not proof of every keyboard gesture |
| WCAG 2.2 AA applicability | Criterion review, 14 clean axe scans, two-theme contrast, keyboard checks | **Partial**: text-spacing, exhaustive non-text contrast/focus combinations and full curve/timing drag alternatives still require verification/fixes |
| Responsive interface | Desktop suite, 900px drawer, 320×256 CSS viewport navigation/inspector test; document width = 320px | **Partial overall**: no claim that one narrow viewport test proves all controls usable at every zoom. Measurements include offscreen controls after focus-induced vertical scrolling |
| Complete regression | Four explicit batches cover all 168 app tests, no failed batch; 1488 unit/integration tests; types, boundaries, build; GPU suite | **Complete for current automated inventory**; old interrupted/failed attempts are not converted to passes |
| Reliability investigation | 20 unchanged depth repeats and final full-coverage runs passed | **Partial**: historical timeout causality unresolved; no unsupported attribution to driver, infrastructure or unrelated fix |
| Documentation, capability, memory/performance and known issues | This file, companion issues audit, current implementation report, review checklist, generated scores/manifests | **Complete as an accurate current-state account**, not as Stage 12 sign-off |
| Acceptance and Stage 13 readiness | Separate scores calculated, nine gates individually assessed | **Not complete**; do not commence Stage 13 as if Stage 12 has passed |

## 3. Exact fresh verification

- `verify-final.log`: **1,488 tests in 89 files passed**, strict typecheck, dependency-cruiser boundaries and production build passed.
- App batches: **54 + 50 + 40 + 24 = 168 passed**, covering the complete current inventory once. Later focused repeats are not added again to this total.
- GPU runner: **91 satisfied expectations = 85 actual successful checks + 6 expected failures** of the deliberately retained H-12 experiment. Zero CPU-position tolerance and snapshots unchanged.
- `production-audit.json`: **0 production advisories**, 28 production dependencies. Not a complete development-toolchain security audit.
- Axe: seven states × two themes = **14 clean scans**. Raw incomplete-rule findings are retained; incomplete is not an automated pass.
- New export unit subset: **35 passed**; cap, sink and warning-token mutations each killed. The timeline-selection mutant is also killed and source restored.
- Final source regression was run **after** the timeline keyboard fix. Subsequent edits are documentation and removal of an unsubstantiated hardware-timing source comment; no application behaviour changed.

Evidence is under `../evidence/stage12/finalization/`. `final-run-results.json` records actual exit codes. Failed interim attempts remain historical; see `TEST_DIAGNOSIS_CORRECTIONS.md` and `RUNTIME_INTERRUPTION.md`.

## 4. Supported / unsupported capabilities

| Capability | Actual release scope |
|---|---|
| Compositor / effects / masks / blends | Implemented supported operations, real WebGPU tests and declared-subset reference comparisons |
| Shapes / images / typography | Implemented; imported fonts/assets are user content. Missing fonts are named and omitted, not drawn using an invented fallback |
| Particle authoring | CPU-authoritative production model; GPU compute experiment deferred |
| Audio | Multi-clip preview/export mixing, per-clip analysis and chunked full-duration analysis; no beat detector |
| 3D | Scene authoring and scoped authored depth insertion into the composition; existing static controls and sampler integration. Full UI 3D keyframe authoring is not verified |
| Video | Existing browser-supported WebM encoding/export, not imported video layers; no verified H.264/AAC/MP4 path in this build |
| Save / package | Local persistence, autosave recovery, packaging and scoped cross-tab protection; not collaborative merging |
| Export retention | 128 MiB encoded artifact cap; safe failed job if exceeded. No automatic eviction and no OPFS streaming |
| Browser / hardware | Chromium 131.0.6778.33 headless with SwiftShader, Debian 13, Node 20.20.2, pnpm 9.15.9, Playwright 1.49.1, axe 4.10.2; ~1982 MiB RAM, no swap |
| Explicitly absent | Video-layer editing, modifier/expression stage, beat detection |
| Explicitly not certified | Cross-browser/mobile behaviour, physical-GPU throughput, arbitrary authored content accessibility, physical device-reset recovery, audible hardware playback |

## 5. Measurements and their limits

- Software WebGPU adapter maximum texture dimension observed: **8192**.
- P5 synthetic workload: 640×360, eight layers, 60 frames, nine draws; round-trip p50 **0.4ms**, p95 **0.7ms**, p99 **2.7ms**. 474 rendered / 521 skipped, peak outstanding **1**, four resources with no per-frame growth and clean shutdown. These are synthetic software results, not general frame-time guarantees.
- Tiled 1080p: 12 tiles; 6,307,840 retained target bytes versus 49,766,400 full allocation (ratio **0.1267489712**). Tiled 4K: 25,182,208 versus 199,065,600 (ratio **0.1265020576**). Zero seam/difference/uncovered pixels in measured fixture, resources released; example 4K PNG **154,798 bytes**.
- 3D colour+depth target cap **64 MiB**: 1080p 16,588,800 bytes; 3840×2160 66,355,200 bytes fits; 4096×2160 70,778,880 bytes refused. This is not a 32MB or universal-device budget claim.
- Authored depth placement: preview red **4096**, green **12288** of 16384; exported red **1024**, green **3072** of 4096; front-placement fixture all green **4096**. The changed insertion position is measured, not inferred from owning a depth buffer.
- Editing viewport fixture: red **58,081**, blue **174,243** pixels. Half-alpha linear-light result **[0,188,188,255]**.
- Antialiasing: four native comparison fixtures max delta **0**, differing pixels **0**. Native red levels **[0,64,128,192,255]** versus discard **[0,255]** and predicate **[0,128,255]**. No tolerance widening; earlier invalid AA diagnoses remain retracted.
- 320px reflow test records `width=320`, `scroll=320`. It does not prove every bounding rectangle remains onscreen or every text-spacing/zoom combination is accessible.

## 6. Current production requirement totals and scores

**44 complete, 8 partial, 3 absent; 55 unique A/S/R rows.** Prototypes, architecture decisions and prerequisite questions are deliberately excluded from this denominator. Partial does not mean fully implemented; an approved deferral does not change absent code into complete code.

Functional **86.98135198/100**, visual **94.00/100**. These are implementer self-audit scores, not independent acceptance. Functional terms: requirements=21.81818182, evidence=17.72727273, reachability=17.43589744, defect_density=15.00000000, silent_failure_freedom=15.00000000.

The functional formula is 25×implementation credit (complete=1, partial=0.5), 25×evidence credit (A/B/C/D=1/.7/.35/.1), 20×UI reachability, max(0,15−3×confirmed open High/Critical), max(0,15−7.5×open silent failures). 34 of 39 UI rows are counted reachable; R policy rows have no extra control requirement. S-22 is conservatively not counted reachable for the claimed full animation workflow. Unknown validation risks are not fabricated as confirmed defect counts; gates 4/5/9 remain open precisely so that this arithmetic cannot hide them.

Visual formula retains the published rubric: rendered-layer pixel evidence 24/30, composition families 25/25, colour 20/20, explicit degradation 15/15, **contrast** 10/10. The last term is not complete WCAG coverage. Image import has intermediate coverage but no promoted decoded-pixel claim, hence the six-point deduction. Old mutation evidence plus fresh unchanged regression revalidate the scoped rows; this is not a claim that every old mutation was rerun today.

Recompute with `python3 tools/recompute_stage12_scorecard.py --check`. Stage 3's historical score remains separate and reads its frozen snapshot. R-14 is now **partial**, as are S-1/S-4/S-22; R-7's app/package guard is implemented. No denominator changes were used to meet the threshold.

## 7. Every partial or absent production requirement — what is missing and how to complete it

### A-2n — *(sub-requirement)* property pipeline includes a modifier stage

**Actual status: absent; evidence grade —.** Tracked as **P-4**. No modifier stack, no expression evaluation. OQ-7 unresolved. Not a Stage 12 blocker because no Stage 12 work depends on it; it **is** a gap against the brief's own pipeline description.

### S-1 — Projects & compositions, multiple per project

**Actual status: partial; evidence grade B.** No composition creation/switch/rename/delete authoring workflow was found in the app. Implement the composition commands and selection/navigation UI, then save/reopen tests.

### S-4 — Text layers with font loading & fallback

**Actual status: partial; evidence grade B.** Missing-font rendering is an explicit omission, not a drawn fallback face. Implement an explicit deterministic fallback-font policy to complete that portion. Font **licensing/embedding** is S-4a.

### S-4a — Font licensing/embedding metadata in exports

**Actual status: partial; evidence grade C.** Licence is recorded and exported; there is no in-app view of it and no block on exporting a non-embeddable face.

### S-6 — Video layers

**Actual status: absent; evidence grade —.** ADR-0010: owner delegated scope selection; video-layer authoring deferred for this release. Implementation is still absent, not fixed. **A `kind: 'video'` schema value is not a video layer.** Do not claim this.

### S-8a — Beat detection

**Actual status: absent; evidence grade —.** Never claimed in-product.

### S-22 — 3-D animation via the one sampler

**Actual status: partial; evidence grade B.** Sampler integration is tested; a complete user-facing 3D keyframe-authoring workflow has not been verified. Add property key controls and round-trip browser tests.

### S-26 — Resource budgets & degradation

**Actual status: partial; evidence grade B.** 96 MiB image cache; 64 MiB colour+depth 3D target budget; sample-count-aware 2D target accounting, scratch-size eviction and explicit trimming. A universal budget for every staging/shadow/all-device allocation is NOT claimed; retain partial.

### S-27 — Browser support statement

**Actual status: partial; evidence grade C.** Only Chromium is tested. ADR-0010 explicitly approves Chromium-only desktop support; Firefox/WebKit/mobile and physical GPU performance remain unverified. ADR-0009 resolves Flag F: WebGPU required, no rendering fallback. Chromium 131 software-WebGPU is freshly tested in Stage 12; other browsers and hardware performance remain unverified.

### S-28 — Mobile/responsive

**Actual status: partial; evidence grade B.** layout-contracts.spec.ts and correction-evidence.spec.ts test desktop/narrow workspaces and drawers. Below 960px remains a constrained desktop-first experience, not a fully designed mobile product.

### R-14 — Accessibility baseline (keyboard, labels, contrast)

**Actual status: partial; evidence grade A.** **Baseline contrast defects fixed in Correction Stage 2** (H-3). Tokens retuned in both themes: worst pair 5.46:1 dark (surface-4) and 4.91:1 light. A live-DOM sweep of 111 text styles reports **0** failures in both themes, with a `checked > 80` guard so an empty sweep cannot pass. The ruler tick structure was also fixed — the label had been a child of the 1 px element that painted the hairline behind it. Several keyboard workflows are verified; complete curve/timing alternatives and all applicable accessibility checks remain unverified. Stage 12 adds pinned axe-core scans across seven states in both themes, fixes targets/structure/menu-warning contrast, and keyboard graph traversal/connections. Baseline checks do not alone constitute full WCAG certification. Previously 25 dark / 10 light failures, worst 3.57:1 / 3.69:1.

The absent modifier/beat capabilities and broader partial product features are not silently implemented by a hardening stage. Only video-layer release deferral, CPU-particle authority and tested browser restriction carry the specific owner decisions cited above. Remaining product-policy questions remain visible in the ledger; they are not newly approved deferrals.

## 8. All 55 production requirements, individually

Each entry preserves the ledger's implementation/evidence fields. “Complete” refers to that row's declared scope, not to every conceivable product capability or universal accessibility conformance.

### A-1 · **Compose**: assemble a composition from layers

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** —
- **Full source ledger record:**

    | A-1 | **Compose**: assemble a composition from layers | §1.2 | `packages/engine/editor-core/src/commands/*`, `apps/.../features/workspace/LayersPanel.tsx` | Add/remove/reorder/group layers, rename, lock, hide | `tests/unit/commands.test.ts`, `tests/e2e/layers.spec.ts` | 120-control inventory | B | `complete` | — | — | — |

### A-2 · **Animate**: keyframe properties over time

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** No modifier/expression stage above the sampler — see A-2n.
- **Full source ledger record:**

    | A-2 | **Animate**: keyframe properties over time | §1.2 | `packages/foundation/anim/src/sampler.ts`, `engine/editor-core` key commands | Keyframe a property, scrub, see interpolation | `tests/unit/anim.test.ts`, `tests/e2e/timeline.spec.ts` | — | B | `complete` | — | — | No modifier/expression stage above the sampler — see A-2n. |

### A-2n · *(sub-requirement)* property pipeline includes a modifier stage

- **Implementation:** absent. **Evidence grade:** —.
- **UI reachability:** not verified / absent for this claim.
- **Gap or scope note:** Tracked as **P-4**. No modifier stack, no expression evaluation. OQ-7 unresolved. Not a Stage 12 blocker because no Stage 12 work depends on it; it **is** a gap against the brief's own pipeline description.
- **Full source ledger record:**

    | A-2n | *(sub-requirement)* property pipeline includes a modifier stage | Brief §B | **none** | None | none | — | — | `absent` | **Med** | — | Tracked as **P-4**. No modifier stack, no expression evaluation. OQ-7 unresolved. Not a Stage 12 blocker because no Stage 12 work depends on it; it **is** a gap against the brief's own pipeline description. |

### A-3 · **Preview**: see the result before export

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** Draws 2D and supported 3D composition content; A-3n and H-10 evidence cover the integration.
- **Full source ledger record:**

    | A-3 | **Preview**: see the result before export | §1.2 | `renderer/PreviewLoop.ts`, `workers/render.worker.ts`, `workspace/Viewport.tsx` | Playback, scrub, live preview | `tests/e2e/app.spec.ts`, `tests/gpu/render.spec.ts` | Frame-by-frame inspection | B | `complete` | — | — | Draws 2D and supported 3D composition content; A-3n and H-10 evidence cover the integration. |

### A-3n · *(sub-requirement)* preview draws every layer kind it accepts

- **Implementation:** complete. **Evidence grade:** A.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** **Fixed in Correction Stage 2.** `render3d` is wired: a 3-D layer composites into the 2-D preview, and the spec asserts pixels rather than a notice. The Stage 1 notice is gone because the omission is gone.
- **Full source ledger record:**

    | A-3n | *(sub-requirement)* preview draws every layer kind it accepts | Brief §B | `PreviewLoop.present` | Supported 2-D and 3-D layers composited | `tests/e2e/viewport-composition-3d.spec.ts` (asserts composited pixels) | — | **A** | `complete` | **High** | — | **Fixed in Correction Stage 2.** `render3d` is wired: a 3-D layer composites into the 2-D preview, and the spec asserts pixels rather than a notice. The Stage 1 notice is gone because the omission is gone. |

### A-4 · **Export**: produce a file

- **Implementation:** complete. **Evidence grade:** A.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** 3-D now reaches the file: 1 colour → 4 colours, mutation-checked.
- **Full source ledger record:**

    | A-4 | **Export**: produce a file | §1.2 | `engine/export/src/*`, `app/useExport.ts` | PNG still, PNG sequence, WebM video with audio | `tests/gpu/export.spec.ts`, `tests/e2e/export.spec.ts`, `tests/e2e/export-3d.spec.ts` | Downloaded files inspected | **A** | `complete` | — | — | 3-D now reaches the file: 1 colour → 4 colours, mutation-checked. |

### A-5 · **Save/reload**: persist work

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** Recovery restore/decline are tested in persistence.spec.ts; broader recovery policy remains separately tracked by OQ-13.
- **Full source ledger record:**

    | A-5 | **Save/reload**: persist work | §1.2 | `platform/persistence/src/*`, `app/store.ts` | Autosave, manual save, `.mfproj` import/export | `tests/integration/indexeddb.test.ts`, `tests/e2e/persistence.spec.ts` | — | B | `complete` | — | — | Recovery restore/decline are tested in persistence.spec.ts; broader recovery policy remains separately tracked by OQ-13. |

### S-1 · Projects & compositions, multiple per project

- **Implementation:** partial. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** No composition creation/switch/rename/delete authoring workflow was found in the app. Implement the composition commands and selection/navigation UI, then save/reopen tests.
- **Full source ledger record:**

    | S-1 | Projects & compositions, multiple per project | `domain/doc/src/schema.ts`, `engine/project-store` | Create a project with its primary composition; multi-composition schema support | `repository.test.ts`, `app.spec.ts` | B | `partial` | **Med** | — | No composition creation/switch/rename/delete authoring workflow was found in the app. Implement the composition commands and selection/navigation UI, then save/reopen tests. |

### S-2 · Layer model with transform, opacity, blend, masks

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** —
- **Full source ledger record:**

    | S-2 | Layer model with transform, opacity, blend, masks | `foundation/ir/src/scene.ts`, `render/src/compile.ts` | All four reachable in Inspector | `compile.test.ts` (mask/blend cases) | B | `complete` | — | — | — |

### S-3 · Shape layers (rect, ellipse, polygon)

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** —
- **Full source ledger record:**

    | S-3 | Shape layers (rect, ellipse, polygon) | `eval/src/evaluate.ts` shape branch | Toolbar + inspector | `shapes.test.ts`, `workflow.spec.ts` | B | `complete` | — | — | — |

### S-4 · Text layers with font loading & fallback

- **Implementation:** partial. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** Missing-font rendering is an explicit omission, not a drawn fallback face. Implement an explicit deterministic fallback-font policy to complete that portion. Font **licensing/embedding** is S-4a.
- **Full source ledger record:**

    | S-4 | Text layers with font loading & fallback | `eval` text branch, `platform/fonts` | Type text, pick bundled/imported font; missing font is named | `text-layer.spec.ts`, `fonts.test.ts` | B | `partial` | — | — | Missing-font rendering is an explicit omission, not a drawn fallback face. Implement an explicit deterministic fallback-font policy to complete that portion. Font **licensing/embedding** is S-4a. |

### S-4a · Font licensing/embedding metadata in exports

- **Implementation:** partial. **Evidence grade:** C.
- **UI reachability:** not verified / absent for this claim.
- **Gap or scope note:** Licence is recorded and exported; there is no in-app view of it and no block on exporting a non-embeddable face.
- **Full source ledger record:**

    | S-4a | Font licensing/embedding metadata in exports | `project-store` font entries (`licence`, `embedding`, `bytes`) | Package lists font licence and whether embedded | `package.test.ts` | C | `partial` | **Low** | — | Licence is recorded and exported; there is no in-app view of it and no block on exporting a non-embeddable face. |

### S-5 · Image layers, decoded off-thread

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** —
- **Full source ledger record:**

    | S-5 | Image layers, decoded off-thread | `app/useDecodedImages.ts`, `imageCache` | Import, place, transform | `images.test.ts`, `persistence.spec.ts` | B | `complete` | — | — | — |

### S-6 · Video layers

- **Implementation:** absent. **Evidence grade:** —.
- **UI reachability:** not verified / absent for this claim.
- **Gap or scope note:** ADR-0010: owner delegated scope selection; video-layer authoring deferred for this release. Implementation is still absent, not fixed. **A `kind: 'video'` schema value is not a video layer.** Do not claim this.
- **Full source ledger record:**

    | S-6 | Video layers | **none** — `kind: 'video'` exists in schema only | None | none | — | `absent` | **High** | future scope | ADR-0010: owner delegated scope selection; video-layer authoring deferred for this release. Implementation is still absent, not fixed. **A `kind: 'video'` schema value is not a video layer.** Do not claim this. |

### S-7 · Audio import, waveform, playback

- **Implementation:** complete. **Evidence grade:** A.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** **Fixed in Correction Stage 2** (decision: `mix`). Playback was single-source — `activeClip()` returned the first covering clip. `audio-playback.ts` now calls the export mixdown, so overlapping clips sum with the same gains and muting the export uses. Held by `audio-preview-export-parity.test.ts`. Previously: Playback is **single-source**: `activeClip()` returns the first covering clip and one `createBufferSource` is created (`audio-playback.ts:254`). Overlapping clips play one at a time. Export **does** mix all of them (`mixdown`). Preview and export disagree — defect **C-5**.
- **Full source ledger record:**

    | S-7 | Audio import, waveform, playback | `packages/engine/audio/src/*`, `workspace/AudioPanel.tsx` | Import audio, see waveform, hear it during playback | `audio.test.ts`, `audio-layer.spec.ts` | A | `complete` | **High** | — | **Fixed in Correction Stage 2** (decision: `mix`). Playback was single-source — `activeClip()` returned the first covering clip. `audio-playback.ts` now calls the export mixdown, so overlapping clips sum with the same gains and muting the export uses. Held by `audio-preview-export-parity.test.ts`. Previously: Playback is **single-source**: `activeClip()` returns the first covering clip and one `createBufferSource` is created (`audio-playback.ts:254`). Overlapping clips play one at a time. Export **does** mix all of them (`mixdown`). Preview and export disagree — defect **C-5**. |

### S-8 · Audio-driven property binding

- **Implementation:** complete. **Evidence grade:** A.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** H-7/H-8 fixed: full supported audio duration and settings-specific clip bindings; audio-layer.spec.ts, audio-binding tests and mutation evidence in the defect-register Stage 3 amendments. Beat detection is separately tracked by S-8a.
- **Full source ledger record:**

    | S-8 | Audio-driven property binding | `eval` `bindingValues` channel | Map an audio band to a property | `audio-binding.test.ts` | A | `complete` | — | — | H-7/H-8 fixed: full supported audio duration and settings-specific clip bindings; audio-layer.spec.ts, audio-binding tests and mutation evidence in the defect-register Stage 3 amendments. Beat detection is separately tracked by S-8a. |

### S-8a · Beat detection

- **Implementation:** absent. **Evidence grade:** —.
- **UI reachability:** not verified / absent for this claim.
- **Gap or scope note:** Never claimed in-product.
- **Full source ledger record:**

    | S-8a | Beat detection | none | None | none | — | `absent` | Low | — | Never claimed in-product. |

### S-9 · Keyframes & interpolation (linear, bezier, hold)

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** —
- **Full source ledger record:**

    | S-9 | Keyframes & interpolation (linear, bezier, hold) | `foundation/anim/src/sampler.ts` | Pick easing per key | `anim.test.ts` | B | `complete` | — | — | — |

### S-10 · Undo/redo across every command

- **Implementation:** complete. **Evidence grade:** A.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** Project-scoped history, explicit undoable demo replacement, and late-gesture protection: document-history-scope.test.tsx, stage3-final.spec.ts and audio-layer.spec.ts; disabling scope reset fails tests.
- **Full source ledger record:**

    | S-10 | Undo/redo across every command | `engine/editor-core` history | Ctrl+Z/Y, menu | `history.test.ts`, `workflow.spec.ts` | A | `complete` | — | — | Project-scoped history, explicit undoable demo replacement, and late-gesture protection: document-history-scope.test.tsx, stage3-final.spec.ts and audio-layer.spec.ts; disabling scope reset fails tests. |

### S-11 · Inspector reflecting all bindable properties

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** —
- **Full source ledger record:**

    | S-11 | Inspector reflecting all bindable properties | `workspace/InspectorPanel.tsx` | Edit any selected layer property | `stage4-inspector.spec.ts` | B | `complete` | — | — | — |

### S-12 · Timeline with tracks, key markers, scrub

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** —
- **Full source ledger record:**

    | S-12 | Timeline with tracks, key markers, scrub | `workspace/TimelinePanel.tsx` | Scrub, move keys, trim | `timeline.spec.ts` | B | `complete` | — | — | — |

### S-13 · Playback at composition rate

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** —
- **Full source ledger record:**

    | S-13 | Playback at composition rate | `app/usePlayback.ts` | Play/pause/loop, FPS display | `playback.test.ts` | B | `complete` | — | — | — |

### S-14 · Particle system

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** **Do not call it GPU-accelerated.** The production path is CPU. The GPU compute kernel is a tested *prototype*, not a capability.
- **Full source ledger record:**

    | S-14 | Particle system | `packages/engine/sim/src/*`, `eval` particle branch | Add particle layer, tune parameters | `sim` tests, `repro-particles.mjs` (256 colours) | B | `complete` | — | — | **Do not call it GPU-accelerated.** The production path is CPU. The GPU compute kernel is a tested *prototype*, not a capability. |

### S-15 · Node graph as a pixel source

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** —
- **Full source ledger record:**

    | S-15 | Node graph as a pixel source | `packages/engine/graph/src/*`, `features/graph/*` | Build a graph, attach to a layer | `node-graph.spec.ts` | B | `complete` | — | — | — |

### S-16 · Effects pipeline

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** All six catalogue effects have GPU paths, including directional-blur and drop-shadow (H-13); reference-comparison.spec.ts and the full GPU suite. No unsupported effect is presented as available.
- **Full source ledger record:**

    | S-16 | Effects pipeline | `platform/gpu/src/executor.ts` effect ops | Apply effects from a list | `effects.test.ts`, `stage4Commands.ts:103` | B | `complete` | — | — | All six catalogue effects have GPU paths, including directional-blur and drop-shadow (H-13); reference-comparison.spec.ts and the full GPU suite. No unsupported effect is presented as available. |

### S-17 · Masks

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** —
- **Full source ledger record:**

    | S-17 | Masks | `render/src/compile.ts` mask passes | Draw/add a mask to a layer | `mask.test.ts` | B | `complete` | — | — | — |

### S-18 · Blend modes

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** —
- **Full source ledger record:**

    | S-18 | Blend modes | `compile.ts` blend op | Pick a blend mode | `blend.test.ts` | B | `complete` | — | — | — |

### S-19 · Colour authoring (picker, sRGB↔linear)

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** —
- **Full source ledger record:**

    | S-19 | Colour authoring (picker, sRGB↔linear) | `workspace` colour fields, `foundation/core` colour math | Pick colours anywhere | `colour.test.ts` | B | `complete` | — | — | — |

### S-20 · Procedural systems

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** —
- **Full source ledger record:**

    | S-20 | Procedural systems | `engine/graph` nodes | Build procedural content in the graph | `node-graph.spec.ts` | B | `complete` | — | — | — |

### S-21 · 3-D universe

- **Implementation:** complete. **Evidence grade:** A.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** Export: fixed and mutation-verified. 3-D panel: fixed and drawn. 2-D preview compositing is wired; H-10 adds explicitly scoped depth insertion.
- **Full source ledger record:**

    | S-21 | 3-D universe | `packages/engine/scene3d/src/*`, `platform/scene3d-runtime.ts` | Create 3-D layer, edit objects/lights/cameras, see it in the 3-D panel | `scene3d-golden.spec.ts` (9 tests), `viewport3d-draw.spec.ts`, `export-3d.spec.ts` | **A** | `complete` | — | — | Export: fixed and mutation-verified. 3-D panel: fixed and drawn. 2-D preview compositing is wired; H-10 adds explicitly scoped depth insertion. |

### S-22 · 3-D animation via the one sampler

- **Implementation:** partial. **Evidence grade:** B.
- **UI reachability:** not verified / absent for this claim.
- **Gap or scope note:** Sampler integration is tested; a complete user-facing 3D keyframe-authoring workflow has not been verified. Add property key controls and round-trip browser tests.
- **Full source ledger record:**

    | S-22 | 3-D animation via the one sampler | `eval/src/scene3d.ts` `resolveProperty` → `sampleTrack` | Evaluate authored 3D animation tracks; static object transform editing in UI | `scene3d-eval.test.ts` | B | `partial` | **Med** | — | Sampler integration is tested; a complete user-facing 3D keyframe-authoring workflow has not been verified. Add property key controls and round-trip browser tests. |

### S-23 · Export: still, sequence, video

- **Implementation:** complete. **Evidence grade:** A.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** —
- **Full source ledger record:**

    | S-23 | Export: still, sequence, video | `engine/export` | Three export kinds | `export.spec.ts`, `export-tiled.spec.ts` | **A** | `complete` | — | — | — |

### S-24 · Export verification (the file is checked)

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** Verifier reads `skipped` for sequence/video; still path added this correction.
- **Full source ledger record:**

    | S-24 | Export verification (the file is checked) | `engine/verify/src/*` | Export report states verification | `verify` tests + gate | B | `complete` | — | — | Verifier reads `skipped` for sequence/video; still path added this correction. |

### S-25 · Layer effects/masks/blend apply to 3-D layers

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** —
- **Full source ledger record:**

    | S-25 | Layer effects/masks/blend apply to 3-D layers | `eval` passes resolved transform/masks/effects to `buildScene3DNode` | Mask and blend a 3-D layer | `scene3d-composite.test.ts` | B | `complete` | — | — | — |

### S-26 · Resource budgets & degradation

- **Implementation:** partial. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** 96 MiB image cache; 64 MiB colour+depth 3D target budget; sample-count-aware 2D target accounting, scratch-size eviction and explicit trimming. A universal budget for every staging/shadow/all-device allocation is NOT claimed; retain partial.
- **Full source ledger record:**

    | S-26 | Resource budgets & degradation | `imageCache` 96 MB, particle budgets, `evaluationMode` | Draft mode while scrubbing | `gpu-resources.test.ts` | B | `partial` | Low | — | 96 MiB image cache; 64 MiB colour+depth 3D target budget; sample-count-aware 2D target accounting, scratch-size eviction and explicit trimming. A universal budget for every staging/shadow/all-device allocation is NOT claimed; retain partial. |

### S-27 · Browser support statement

- **Implementation:** partial. **Evidence grade:** C.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** Only Chromium is tested. ADR-0010 explicitly approves Chromium-only desktop support; Firefox/WebKit/mobile and physical GPU performance remain unverified. ADR-0009 resolves Flag F: WebGPU required, no rendering fallback. Chromium 131 software-WebGPU is freshly tested in Stage 12; other browsers and hardware performance remain unverified.
- **Full source ledger record:**

    | S-27 | Browser support statement | `platform/capabilities.ts` | Boot-time capability notice | `app.spec.ts` | C | `partial` | **Med** | — | Only Chromium is tested. ADR-0010 explicitly approves Chromium-only desktop support; Firefox/WebKit/mobile and physical GPU performance remain unverified. ADR-0009 resolves Flag F: WebGPU required, no rendering fallback. Chromium 131 software-WebGPU is freshly tested in Stage 12; other browsers and hardware performance remain unverified. |

### S-28 · Mobile/responsive

- **Implementation:** partial. **Evidence grade:** B.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** layout-contracts.spec.ts and correction-evidence.spec.ts test desktop/narrow workspaces and drawers. Below 960px remains a constrained desktop-first experience, not a fully designed mobile product.
- **Full source ledger record:**

    | S-28 | Mobile/responsive | `workspace/*.css` media queries | Layout reflows | none | B | `partial` | **Low** | — | layout-contracts.spec.ts and correction-evidence.spec.ts test desktop/narrow workspaces and drawers. Below 960px remains a constrained desktop-first experience, not a fully designed mobile product. |

### S-29 · Antialiasing policy

- **Implementation:** complete. **Evidence grade:** A.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** H-9: validated four-sample 2D raster targets, canonical sample masks, analytic curved-fill/mask coverage and linear-light resolve. Native geometry probe and real UI/PNG tests mutation-checked. Existing 3D scene texture rasterisation is not upgraded by this compositor fix.
- **Full source ledger record:**

    | S-29 | Antialiasing policy | `threeRenderer.ts` `antialias: false`, documented | — | documented in ADR-0005 | A | `complete` | — | — | H-9: validated four-sample 2D raster targets, canonical sample masks, analytic curved-fill/mask coverage and linear-light resolve. Native geometry probe and real UI/PNG tests mutation-checked. Existing 3D scene texture rasterisation is not upgraded by this compositor fix. |

### S-30 · Fallback semantics (what happens when a capability is missing)

- **Implementation:** complete. **Evidence grade:** A.
- **UI reachability:** verified in the row’s implemented scope.
- **Gap or scope note:** This correction closed the last hole: a 3-D layer that cannot be drawn is now named in the export report and in the viewport caption.
- **Full source ledger record:**

    | S-30 | Fallback semantics (what happens when a capability is missing) | `capabilities.ts`, `degradedReasons`, skip channels | Notices, skip reports | `gpu-unavailable.spec.ts`, `viewport3d-draw.spec.ts` | **A** | `complete` | — | — | This correction closed the last hole: a 3-D layer that cannot be drawn is now named in the export report and in the viewport caption. |

### R-1 · No wall-clock frame derivation

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** A tick without a changed frame asks for nothing.
- **Full source ledger record:**

    | R-1 | No wall-clock frame derivation | `PreviewLoop.present(doc, frame, …)`; frame is an argument | `determinism.test.ts` | B | `complete` | A tick without a changed frame asks for nothing. |

### R-2 · Deterministic evaluation

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** —
- **Full source ledger record:**

    | R-2 | Deterministic evaluation | `evaluateFrame(doc, frame)` pure | `scene3d-golden.spec.ts` "identical pixels" | B | `complete` | — |

### R-3 · One GPU device owner

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** Two devices by design: the worker's, and 3-D's. Stage 12 AST boundary guard scans app and package source for direct requestAdapter/requestDevice outside @mf/gpu; a forbidden app acquisition mutation fails.
- **Full source ledger record:**

    | R-3 | One GPU device owner | `workers/render.worker.ts:132` for the preview/export; `scene3d-runtime.ts:130` for 3-D | `boundaries.test.ts`, `release-boundaries.test.ts` (packages and app) | B | `complete` | Two devices by design: the worker's, and 3-D's. Stage 12 AST boundary guard scans app and package source for direct requestAdapter/requestDevice outside @mf/gpu; a forbidden app acquisition mutation fails. |

### R-4 · No `eval` / `new Function`

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** —
- **Full source ledger record:**

    | R-4 | No `eval` / `new Function` | verified by grep + lint | repo-wide | B | `complete` | — |

### R-5 · Strict TypeScript, no `any` escapes in production paths

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** —
- **Full source ledger record:**

    | R-5 | Strict TypeScript, no `any` escapes in production paths | `tsconfig.check.json` | `tsc --noEmit` clean | B | `complete` | — |

### R-6 · Tests must not be weakened to pass

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** Four tests were *strengthened* during this correction; none weakened.
- **Full source ledger record:**

    | R-6 | Tests must not be weakened to pass | process | this document | B | `complete` | Four tests were *strengthened* during this correction; none weakened. |

### R-7 · Every subsystem has a boundary test

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** App GPU ownership and test-renderer imports now covered with a mutation-tested AST guard; import layer checks cover all production packages/apps.
- **Full source ledger record:**

    | R-7 | Every subsystem has a boundary test | `tests/integration/boundaries.test.ts`, `release-boundaries.test.ts`, dependency-cruiser | AST app/package ownership guard plus full import-graph rules | B | `complete` | App GPU ownership and test-renderer imports now covered with a mutation-tested AST guard; import layer checks cover all production packages/apps. |

### R-8 · Errors are reported, never swallowed

- **Implementation:** complete. **Evidence grade:** A.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** **Fixed in Correction Stage 2.** `stats.imageIssues` now reaches the export job report through the worker protocol; a dropped image layer fails the job instead of being reported as success.
- **Full source ledger record:**

    | R-8 | Errors are reported, never swallowed | `skipped` channels, `degradedReasons` | new tests | **A** | `complete` | **Fixed in Correction Stage 2.** `stats.imageIssues` now reaches the export job report through the worker protocol; a dropped image layer fails the job instead of being reported as success. |

### R-9 · Document is the single source of truth

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** —
- **Full source ledger record:**

    | R-9 | Document is the single source of truth | `ProjectDocument`, derived view state | `doc.test.ts` | B | `complete` | — |

### R-10 · No duplicate scene state in a viewport

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** —
- **Full source ledger record:**

    | R-10 | No duplicate scene state in a viewport | `Viewport3D` holds only orbit | `scene3d-layer.spec.ts` | B | `complete` | — |

### R-11 · Every export is verified

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** —
- **Full source ledger record:**

    | R-11 | Every export is verified | `engine/verify` | `verify.test.ts` | B | `complete` | — |

### R-12 · Offline / local-only, no cloud

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** —
- **Full source ledger record:**

    | R-12 | Offline / local-only, no cloud | repo-wide: no network calls | grep | B | `complete` | — |

### R-13 · Persistence is versioned and migratable

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** —
- **Full source ledger record:**

    | R-13 | Persistence is versioned and migratable | `doc` `schemaVersion`, migrations | `migrations.test.ts` | B | `complete` | — |

### R-14 · Accessibility baseline (keyboard, labels, contrast)

- **Implementation:** partial. **Evidence grade:** A.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** **Baseline contrast defects fixed in Correction Stage 2** (H-3). Tokens retuned in both themes: worst pair 5.46:1 dark (surface-4) and 4.91:1 light. A live-DOM sweep of 111 text styles reports **0** failures in both themes, with a `checked > 80` guard so an empty sweep cannot pass. The ruler tick structure was also fixed — the label had been a child of the 1 px element that painted the hairline behind it. Several keyboard workflows are verified; complete curve/timing alternatives and all applicable accessibility checks remain unverified. Stage 12 adds pinned axe-core scans across seven states in both themes, fixes targets/structure/menu-warning contrast, and keyboard graph traversal/connections. Baseline checks do not alone constitute full WCAG certification. Previously 25 dark / 10 light failures, worst 3.57:1 / 3.69:1.
- **Full source ledger record:**

    | R-14 | Accessibility baseline (keyboard, labels, contrast) | components | contrast measurements | **A** | `partial` | **Baseline contrast defects fixed in Correction Stage 2** (H-3). Tokens retuned in both themes: worst pair 5.46:1 dark (surface-4) and 4.91:1 light. A live-DOM sweep of 111 text styles reports **0** failures in both themes, with a `checked > 80` guard so an empty sweep cannot pass. The ruler tick structure was also fixed — the label had been a child of the 1 px element that painted the hairline behind it. Several keyboard workflows are verified; complete curve/timing alternatives and all applicable accessibility checks remain unverified. Stage 12 adds pinned axe-core scans across seven states in both themes, fixes targets/structure/menu-warning contrast, and keyboard graph traversal/connections. Baseline checks do not alone constitute full WCAG certification. Previously 25 dark / 10 light failures, worst 3.57:1 / 3.69:1. |

### R-15 · Performance claims are measured, never asserted

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** **SwiftShader numbers are not hardware numbers.** They are recorded as software-renderer figures.
- **Full source ledger record:**

    | R-15 | Performance claims are measured, never asserted | `gpu-fixtures/p5-throughput.ts` | P5 report | B | `complete` | **SwiftShader numbers are not hardware numbers.** They are recorded as software-renderer figures. |

### R-16 · No mock data or simulated success in shipped paths

- **Implementation:** complete. **Evidence grade:** B.
- **UI reachability:** operational policy; not a separate UI control.
- **Gap or scope note:** The one place a "fake" exists is in a *test double* (`export-skipped-layers.test.ts`), which is correct.
- **Full source ledger record:**

    | R-16 | No mock data or simulated success in shipped paths | repo-wide | grep, manual read | B | `complete` | The one place a "fake" exists is in a *test double* (`export-skipped-layers.test.ts`), which is correct. |

## 9. Acceptance gates

| Gate | Status | Requirement | Evidence / remaining work |
|---|---|---|---|
| 1 | **verified** | WebGPU-only supported path and explicit unavailable state | Real Chromium ready/unavailable tests; no rendering fallback. |
| 2 | **verified** | Independent oracle and production boundary | AST guards cover app and packages; injected app GPU acquisition mutant killed; production build excludes test renderers. |
| 3 | **verified** | Lifecycle to environment capability | Device/worker tests, actual browser destruction/recreation; controlled race tests are not physical driver resets. |
| 4 | **partial** | No critical rendering/data/export regression | Current suites clean, but original depth-test timeout cause and final risk disposition remain unresolved. No new data loss or critical pixel regression was observed. |
| 5 | **partial** | Applicable accessibility and responsiveness | 14 clean axe scans and keyboard/viewport checks are not complete applicable WCAG verification. See ACCESSIBILITY_REVIEW.md. |
| 6 | **verified** | Separate fresh scores at least 85 | Row-derived functional 86.98135198; visual 94.00. Neither score overrides remaining gates. |
| 7 | **verified** | Required automated checks | 1488 unit/integration tests, strict types, dependency boundaries, build, 168 app tests, 85 actual GPU passes plus 6 expected failures; production audit zero advisories. |
| 8 | **verified** | Accurate current ledger and documentation | Current reports, conservative row downgrades, generated scores, frozen historical Stage 3 snapshot and evidence manifests. Historical documents remain explicitly historical. |
| 9 | **partial** | Final zero unresolved P0/P1 determination | Fixed demonstrated defects have red/green/mutation evidence. Complete accessibility review and close reliability risk triage before making the final zero-P0/P1 declaration. |

## 10. Exact work still required before completion

1. Finish the accessibility checks explicitly left open in `ACCESSIBILITY_REVIEW.md`: text spacing, complete non-text state contrast, focus/overlap/zoom combinations, and keyboard/non-drag equivalents for curve handles and multi-key timing. A code path with only pointer handlers is a reason to test an equivalent workflow, not proof that a keyboard alternative exists. Fix demonstrated failures with red/green/mutation evidence.
2. Finish the historical depth-timeout investigation/risk disposition. Preserve the original trace and successful 20-repeat/final suite evidence. Do not claim unrelated concurrency fixes caused its disappearance. If classified as a noncritical residual risk, record the evidence and rationale explicitly instead of simply deleting the row.
3. Complete final P0/P1 triage, rerun affected suites on the resulting source, regenerate scores/manifests and close each gate individually. Only then can a true post-completion revision of these audits be issued.

No additional authorization is currently required to perform these already-scoped checks. Any new material product decision must be asked in-flow. **Stage 13 remains unstarted and must not be substituted for unfinished Stage 12 checks.**
