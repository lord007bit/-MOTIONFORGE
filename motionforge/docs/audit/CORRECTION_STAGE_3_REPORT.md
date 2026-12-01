> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

# Correction Stage 3 — completion report

**Completed: 2026-11-03, for the owner-confirmed correction scope.**

**14/14 tracked items resolved (100% by unweighted task count).** This comprises **10 implementation fixes, 1 audit correction, 1 final report/scorecard deliverable and 2 owner-confirmed decision closures**. It does **not** mean that GPU particles were implemented or that the entire application is release-complete.

The old U-2–U-5 descriptions were untraceable placeholders. In this turn the owner explicitly approved replacement definitions under **ADR-0008**. The completion count uses those agreed definitions, not invented retroactive closures. H-13 is counted once, even though it appears in two execution-order headings.

## 1. What was completed in this turn

All **six previously unresolved ledger entries** were addressed:

| Item | Result | Evidence |
|---|---|---|
| **H-9 — antialiasing** | **Fixed** in the production 2D compositor. Four-sample targets/coverage, linear-light resolve, analytic masks/fills and tile-invariant triangle sampling. The old environment-block diagnosis was wrong and is retracted. | `../evidence/stage3/H9_COMPLETION.md`; 4 exact GPU comparisons, corrected capability probe, actual UI/PNG test, mutations |
| **U-2 — project-scoped history** | **Fixed.** New project cannot resurrect the old document via Undo/Redo; late gestures cannot replace it. Explicit demo replacement remains undoable. | 3 hook tests, real New Project/Undo test, all audio/demo browser tests |
| **U-3 — failed-save autosave recovery** | **Fixed.** Save/Save As failure restarts protection for the active dirty document after a debounce was skipped during I/O. | 2 timer + actual-journal tests, observed failures and mutations |
| **U-4 — GPU target accounting** | **Fixed.** Destroyed targets release their tracking records; sample counts affect keys and bytes; obsolete scratch sizes are evicted and idle targets can be trimmed after readback. | 2 unit tests, mutation failures, full GPU tiling/lifecycle coverage |
| **U-5 — evidence/audit consistency** | **Corrected.** Invalid MSAA diagnosis, ignored rotation fixture field, cancellation probe premise, undefined scope and non-reproducible score totals corrected. | `../evidence/stage3/U2_U5_COMPLETION.md`; score integrity and fixture mutations |
| **Final report and row-derived scorecard** | **Delivered.** Actual requirement/defect/visual rows and a deterministic generator replace forecast arithmetic. | `CORRECTION_STAGE_3_SCORECARD.md`, `.json`, input rows, `tools/recompute_stage3_scorecard.py` |

The preceding turn's M-7/save-race/copy-reference fixes are not counted as new fixes here.

## 2. Why H-9 was blocked, and what changed

The earlier P57 used fragment-frequency `discard` and incorrectly inferred broken partial-sample resolve from its two-colour result. MSAA does not automatically evaluate an arbitrary fragment predicate separately for each sample.

The corrected native probe measures **[0,64,128,192,255]** on a real triangle edge, with no validation error. Hardware access was therefore not required to fix this workstream. The new implementation explicitly evaluates canonical coverage and resolves in linear light, rather than widening test tolerances.

Measured real user workflow: a rectangle rotated **17.75°** and exported through the application produces a 1920×1080 PNG with **five colours**, including **183 + 34 + 36 = 253 intermediate-colour pixels**. A 64×64 rotated-white-solid fixture has **28 pixels at grey188 and 28 at grey225**, matching the independent reference exactly. Curved-fill fixtures also match at delta 0. Full-frame versus tiled 1080p output: **zero differing pixels, zero seam error**; 4K tiling tests pass.

The correction covers the 2D compositor, not a retrofit of antialiasing into the separate Three-rendered scene texture. No hardware-performance or universal cross-device pixel-identity claim is made. Finite four-sample coverage and existing reference stroke/blur qualifications remain explicit.

## 3. Seven Highs — exact outcome, not “all implemented”

| High | Outcome | What changed / proof |
|---|---|---|
| H-7 | **Fixed** | Analysis covers the supported import duration; 600-second boundary is tested and over-limit input is refused. Audio UI/browser coverage and register evidence. |
| H-8 | **Fixed** | Settings-specific analysis lookup keeps clips of the same asset independently configurable; binding/lookup mutations fail. |
| H-9 | **Fixed** | Four-sample compositor coverage, capability validation, linear resolve, independent coverage/storage oracle and real PNG evidence; see above. |
| H-10 | **Fixed in supported authored-insertion scope** | One ungrouped screen-aligned 2D source between near/far opaque 3D objects. 1024/4096 pixels change between between/front placements; all six blend modes, alpha, undo, reload and PNG export verified. Unsupported configurations are refused. `H10_COMPLETION.md`. |
| H-11 | **Decision closed, reconfirmed this turn** | Owner selected **Confirm two-device design**. Keep documented/budgeted two-device ownership, ADR-0005. Not a single-device implementation; joint device-loss recovery and universal allocation budgeting are not claimed. |
| H-12 | **Owner-deferred, reconfirmed this turn** | Owner selected **Confirm CPU / defer GPU**. ADR-0007; authoritative CPU simulation retained. Six exact GPU parity scenarios remain expected failures. No particle snapshot or zero-tolerance change. |
| H-13 | **Fixed** | Directional blur and drop shadow render through the GPU path and catalogue; parity and mutation evidence recorded in the register, current reference suite passes. |

**7/7 Highs resolved by fix or accepted decision: 5 fixed + 2 decisions.** H-9 is no longer environment-blocked.

## 4. Complete ledger

| Item | Final status |
|---|---|
| U-13 — GPU draws=0 | Fixed |
| H-7 | Fixed |
| H-8 | Fixed |
| H-9 | Fixed, documented compositor scope |
| H-10 | Fixed, documented insertion scope |
| H-11 | Owner-confirmed decision closure, ADR-0005 |
| H-12 | Owner-confirmed deferral, ADR-0007 |
| H-13 | Fixed |
| M-7 — multi-tab save/autosave ownership | Fixed; competing tab writes blocked with persistent warning |
| U-2 — history scope (ADR-0008) | Fixed |
| U-3 — failed-save autosave recovery (ADR-0008) | Fixed |
| U-4 — target accounting (ADR-0008) | Fixed |
| U-5 — evidence consistency (ADR-0008) | Corrected |
| Final report/row-based scorecard | Delivered |

**Progress: previous provisional 8/14 → owner-reconciled 14/14.** No remaining pending item in this agreed ledger. This is task completion, not an effort estimate or a 100% product-compliance claim.

## 5. Final verification, including the failures encountered

- **1462 tests passed across 80 files**; typecheck, layer-boundary lint and production build pass.
- **GPU: 85 actual passes + 6 expected H-12 failures**. Runner reports 91 successful expectations, not 91 parity passes. The corrected real-rotation reference fixture additionally passed its unchanged 8-test comparison suite.
- **Browser: 161 passes in two clean batches (90 + 71), workers=1.** No timeout increase or assertion relaxation.
- Mutations: U-2/U-3/U-4 combined checkpoint **6 failures**; expanded final U-2 **3 failures**; disabled AA **4 GPU failures**; disabled AA/history **2 browser failures**; ignored rotation field **1 comparison failure**; corrupted score total **1 failure**. All restored.
- A first full browser run exposed four demo/audio regressions in the initial history fix; these were repaired, not reclassified. A later full run had one Media-click timeout. The unchanged persistence file passed on recheck, and both final full-coverage batches pass. Raw failing runs remain in evidence.
- Golden image coverage baseline version changed explicitly for H-9. **Particle CPU snapshots and all existing pixel tolerances remain unchanged.**
- Existing >500 kB build chunk advisory remains visible.

Raw logs and measured limitations: `../evidence/stage3/H9_COMPLETION.md`, `U2_U5_COMPLETION.md`, and the named logs alongside them.

## 6. Row-derived score and what remains outside this stage

**Functional: 85.18 / 100. Visual: 94 / 100.** Both numerical gates clear 85 under the corrected, explicit row methodology. This is an implementer self-audit, not independent acceptance certification.

The old “80 scored requirements” total was not reproducible. Current production/engineering rows: **55 = 47 complete + 5 partial + 3 absent**. Evidence and UI reachability are independently recomputed. `defect_density = max(0, 15 − 3 × open Highs)` is floored at zero. **S-6/video layers remains a broader unapproved High gap and is counted**, despite being outside the seven rendering Highs.

This stage closure is **not a whole-product release declaration**. Still outside its completed scope: absent video layers and modifier stage; the beat-detection traceability gap; resource-budget coverage beyond the measured targets; browser/fallback/support decisions; font-embedding UI policy; remaining mobile and boundary-audit partials. Existing 3D scene-raster antialiasing and cross-device output/performance are not newly promised. H-12 remains deferred, not shipped GPU compute.

No new owner authorization is required to retain the completed Stage 3 scope. Reopening deferred GPU particles, collapsing the two devices or extending scope to the broader release gaps requires a separate explicit decision.
