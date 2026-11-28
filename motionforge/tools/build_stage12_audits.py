"""Build detailed current-state audits from the ledger and retained historical register."""
import sys
if '--historical-b0213' not in sys.argv:
    raise SystemExit('Historical checkpoint generator: current continuation is maintained in docs/stage12/STAGE12_CONTINUATION_REPORT.md. Rebuild this old audit only on its checkpoint tree with --historical-b0213.')
from pathlib import Path
import json,re
root=Path(__file__).resolve().parents[1]; audit=root/'docs/audit'; stage=root/'docs/stage12'; evidence=root/'docs/evidence/stage12/finalization'
score=json.loads((stage/'STAGE12_SCORECARD.json').read_text())
gates=[(1,'verified','WebGPU-only supported path and explicit unavailable state','Real Chromium ready/unavailable tests; no rendering fallback.'),(2,'verified','Independent oracle and production boundary','AST guards cover app and packages; injected app GPU acquisition mutant killed; production build excludes test renderers.'),(3,'verified','Lifecycle to environment capability','Device/worker tests, actual browser destruction/recreation; controlled race tests are not physical driver resets.'),(4,'partial','No critical rendering/data/export regression','Current suites clean, but original depth-test timeout cause and final risk disposition remain unresolved. No new data loss or critical pixel regression was observed.'),(5,'partial','Applicable accessibility and responsiveness','14 clean axe scans and keyboard/viewport checks are not complete applicable WCAG verification. See ACCESSIBILITY_REVIEW.md.'),(6,'verified','Separate fresh scores at least 85','Row-derived functional %.8f; visual %.2f. Neither score overrides remaining gates.'%(score['functional_total'],score['visual_total'])),(7,'verified','Required automated checks','1488 unit/integration tests, strict types, dependency boundaries, build, 168 app tests, 85 actual GPU passes plus 6 expected failures; production audit zero advisories.'),(8,'verified','Accurate current ledger and documentation','Current reports, conservative row downgrades, generated scores, frozen historical Stage 3 snapshot and evidence manifests. Historical documents remain explicitly historical.'),(9,'partial','Final zero unresolved P0/P1 determination','Fixed demonstrated defects have red/green/mutation evidence. Complete accessibility review and close reliability risk triage before making the final zero-P0/P1 declaration.')]
gatejson={'verified_gates':[n for n,s,*_ in gates if s=='verified'],'partial_gates':[n for n,s,*_ in gates if s=='partial'],'pending_gates':[],'verified_count':sum(s=='verified' for _,s,*_ in gates),'remaining_count':sum(s!='verified' for _,s,*_ in gates),'effort_percentage':None,'complete':False,'stage13_started':False,'gates':[dict(id=n,status=s,requirement=r,evidence=e) for n,s,r,e in gates]}
(stage/'ACCEPTANCE_GATES.json').write_text(json.dumps(gatejson,indent=2)+'\n')
gatetable='| Gate | Status | Requirement | Evidence / remaining work |\n|---|---|---|---|\n'+''.join(f'| {n} | **{s}** | {r} | {e} |\n' for n,s,r,e in gates)
intro='''# Stage 12 — requested versus actually implemented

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

'''
intro+=f"**{score['counts']['complete']} complete, {score['counts']['partial']} partial, {score['counts']['absent']} absent; 55 unique A/S/R rows.** Prototypes, architecture decisions and prerequisite questions are deliberately excluded from this denominator. Partial does not mean fully implemented; an approved deferral does not change absent code into complete code.\n\n"
intro+=f"Functional **{score['functional_total']:.8f}/100**, visual **{score['visual_total']:.2f}/100**. These are implementer self-audit scores, not independent acceptance. Functional terms: "+', '.join(f'{k}={v:.8f}' for k,v in score['functional_terms'].items())+'.\n\n'
intro+='''The functional formula is 25×implementation credit (complete=1, partial=0.5), 25×evidence credit (A/B/C/D=1/.7/.35/.1), 20×UI reachability, max(0,15−3×confirmed open High/Critical), max(0,15−7.5×open silent failures). 34 of 39 UI rows are counted reachable; R policy rows have no extra control requirement. S-22 is conservatively not counted reachable for the claimed full animation workflow. Unknown validation risks are not fabricated as confirmed defect counts; gates 4/5/9 remain open precisely so that this arithmetic cannot hide them.

Visual formula retains the published rubric: rendered-layer pixel evidence 24/30, composition families 25/25, colour 20/20, explicit degradation 15/15, **contrast** 10/10. The last term is not complete WCAG coverage. Image import has intermediate coverage but no promoted decoded-pixel claim, hence the six-point deduction. Old mutation evidence plus fresh unchanged regression revalidate the scoped rows; this is not a claim that every old mutation was rerun today.

Recompute with `python3 tools/recompute_stage12_scorecard.py --check`. Stage 3's historical score remains separate and reads its frozen snapshot. R-14 is now **partial**, as are S-1/S-4/S-22; R-7's app/package guard is implemented. No denominator changes were used to meet the threshold.

## 7. Every partial or absent production requirement — what is missing and how to complete it

'''
for r in score['rows']:
 if r['status']!='complete':intro+=f"### {r['id']} — {r['requirement']}\n\n**Actual status: {r['status']}; evidence grade {r['grade']}.** {r['notes']}\n\n"
intro+='''The absent modifier/beat capabilities and broader partial product features are not silently implemented by a hardening stage. Only video-layer release deferral, CPU-particle authority and tested browser restriction carry the specific owner decisions cited above. Remaining product-policy questions remain visible in the ledger; they are not newly approved deferrals.

## 8. All 55 production requirements, individually

Each entry preserves the ledger's implementation/evidence fields. “Complete” refers to that row's declared scope, not to every conceivable product capability or universal accessibility conformance.

'''
for r in score['rows']:
 intro+=f"### {r['id']} · {r['requirement']}\n\n- **Implementation:** {r['status']}. **Evidence grade:** {r['grade']}.\n- **UI reachability:** {('operational policy; not a separate UI control' if r['ui_reachable'] is None else 'verified in the row’s implemented scope' if r['ui_reachable'] else 'not verified / absent for this claim')}.\n- **Gap or scope note:** {r['notes']}\n- **Full source ledger record:**\n\n    {r['ledger_row']}\n\n"
intro+='## 9. Acceptance gates\n\n'+gatetable+'''
## 10. Exact work still required before completion

1. Finish the accessibility checks explicitly left open in `ACCESSIBILITY_REVIEW.md`: text spacing, complete non-text state contrast, focus/overlap/zoom combinations, and keyboard/non-drag equivalents for curve handles and multi-key timing. A code path with only pointer handlers is a reason to test an equivalent workflow, not proof that a keyboard alternative exists. Fix demonstrated failures with red/green/mutation evidence.
2. Finish the historical depth-timeout investigation/risk disposition. Preserve the original trace and successful 20-repeat/final suite evidence. Do not claim unrelated concurrency fixes caused its disappearance. If classified as a noncritical residual risk, record the evidence and rationale explicitly instead of simply deleting the row.
3. Complete final P0/P1 triage, rerun affected suites on the resulting source, regenerate scores/manifests and close each gate individually. Only then can a true post-completion revision of these audits be issued.

No additional authorization is currently required to perform these already-scoped checks. Any new material product decision must be asked in-flow. **Stage 13 remains unstarted and must not be substituted for unfinished Stage 12 checks.**
'''
(audit/'STAGE12_REQUIREMENTS_IMPLEMENTED_VS_REQUESTED.md').write_text(intro)
implementation='''# Stage 12 implementation report — current audited state

**2026-11-04 · Stage 12 incomplete · Stage 13 not started · release sign-off withheld.**

Fresh verification: **1488 unit/integration tests / 89 files**, strict typecheck, dependency boundaries and production build passed. Application suite: **168/168** in four complete batches (**54+50+40+24**). GPU: **85 actual successful checks + 6 expected H-12 experiment failures**, displayed by Playwright as 91 passed. Production dependency audit: **zero advisories / 28 dependencies**.

The previous progress report is preserved in `STAGE12_PROGRESS_CHECKPOINT_1.md`; its counts and open decisions are historical, not current results.

## Main deliverables

1. [Detailed requested-versus-implemented audit](../audit/STAGE12_REQUIREMENTS_IMPLEMENTED_VS_REQUESTED.md) — all 55 production rows, absent/partial reasons, Stage 12 workstreams, decisions, capability matrix, measurements and remaining work.
2. [All known problems and fixes](../audit/STAGE12_ALL_KNOWN_PROBLEMS_AND_FIXES.md) — current triage, new fixes and proofs, historical issue dispositions, environment/test errors, regression prevention and unresolved causes.
3. [Accessibility review](ACCESSIBILITY_REVIEW.md) — criteria and remaining verification gaps.
4. `STAGE12_SCORECARD.json`, `ACCEPTANCE_GATES.json`, `../evidence/stage12/finalization/FINAL_FILE_MANIFEST.json` and raw logs.

## Scores and gates

'''+f"Functional **{score['functional_total']:.8f}**, visual **{score['visual_total']:.2f}**. Both exceed 85, but that does not close other gates. Current ledger: **44 complete / 8 partial / 3 absent**. Scores are reproducible implementer assessments, not independent certification.\n\n"+gatetable+'''
**Six verified; three partial. No effort-completion percentage is implied.**

## New hardening beyond the first checkpoint

- Pinned axe 4.10.2; corrected Layers/timeline structure and target sizes; active-menu/light-warning contrast. Fourteen clean theme/state scans.
- Graph Tab no longer traps focus; ports can connect using keyboard or two clicks, and connections can be disconnected by keyboard. Real keyboard focus visibility verified.
- Timeline keys now select on keyboard-generated click, then delete using the shared key selection; mouse dragging remains unchanged. Observed red, green and disabled-handler mutation retained.
- 3D runtime concurrency/dispose/late-init races hardened and mutation-checked.
- Approved 128 MiB exact-size encoded artifact retention; overflow rejects the new delivery without discarding earlier files. Sink failures propagate as `io-failed`, not successful jobs.
- Current requirements corrected conservatively. Stage 3 calculation now uses a frozen historical snapshot. README and current report pointers no longer publish obsolete blocker/count claims.

## Evidence discipline

Final logs and machine exit results are in `../evidence/stage12/finalization/`. The full batch run happened after the final application code change. Source and lock hashes are captured in the final manifest; its own hash is intentionally not self-included. The independent entry bundle and `BASELINE.md` remain the rollback source. `stage12-progress-1` is the earlier checkpoint, not the final audited tree.

The 320px test's earlier failures used a closed drawer or incorrect names, not a proven product defect. The initial focus-style assertion measured pointer modality; corrected keyboard traversal passes. Both corrections are disclosed in `TEST_DIAGNOSIS_CORRECTIONS.md`. The **timeline Enter failure was real** and has an actual code fix.

The interrupted long browser run, historical depth timeout and historical particle-state flake are not reclassified as successes or attributed to infrastructure without proof. New full coverage is clean; unexplained historical causality remains a stated limitation.

## Remaining completion work

Finish accessibility criterion verification and any resulting fixes; finish the historical reliability risk disposition; complete final P0/P1 triage and rerun affected checks. No blanket AA certification, physical-GPU performance claim, all-browser support claim or “no undiscovered bugs” guarantee is made. Stage 12 and the overall project are not declared complete.
'''
(stage/'STAGE12_IMPLEMENTATION_REPORT.md').write_text(implementation)
problems='''# Stage 12 — all known bugs, errors, problems and fixes

**2026-11-04 · Current audited snapshot. Stage 12 is NOT complete.**

This inventories known/audited product defects, test/evidence mistakes, limitations and remaining validation work. It does **not** guarantee that no undiscovered bugs exist. “Fixed” means a specific issue has supporting implementation/evidence, not that an entire subsystem is flawless. Original historical records are preserved in Appendix A so no earlier issue disappears merely because a summary is rewritten.

## 1. Current release decision and open-work inventory

The complete automated inventory is green, but **gates 4, 5 and 9 remain partial**. Stage 13 has not started. No new confirmed critical data-loss/pixel/export regression was observed in the final suites; final zero-unresolved-P0/P1 acceptance is nevertheless withheld.

| ID | Current status / priority | Problem, impact and actual evidence | Required next action |
|---|---|---|---|
| S12-A11Y | **Open acceptance blocker; validation coverage gap** | Fourteen axe scans cannot verify all applicable AA criteria. Text spacing, all non-text contrast states, focus/zoom overlaps and complete curve-handle/multi-key timing keyboard and non-drag alternatives remain unverified. R-14 downgraded to partial. | Finish criteria review with measured tests; reproduce and fix actual failures with mutants. Do not call a pointer-only handler a keyboard alternative without testing an equivalent workflow. |
| S12-REFLOW | **Open broader verification** | 320×256 test passes navigation/inspector and horizontal document width, not every control. Raw metrics include controls vertically offscreen after focus-induced scrolling. | Verify pointer/keyboard access to remaining controls, menus and text under reflow/spacing. No CSS defect was established by the original absent-welcome screenshot. |
| S12-V1 | **Unresolved cause; acceptance risk triage incomplete** | Original full-run depth test timed out clicking Layers after reopen, before pixel assertions; teardown screenshot also stalled. Twenty unchanged focused repeats and current full suites pass. | Preserve trace, capture state/resource/events if reproduced; explicitly justify any residual-risk classification. Do not claim a causal fix or proven infrastructure flake. |
| S12-INTERRUPTION | **Environment/process event, cause unknown** | Long browser run disappeared after 33 successes; later handle was missing and generated tool/browser/build files were absent. OOM counters observed zero. | Record only 33 partial observations, not a complete pass. Restore pinned tools; bounded complete batches now provide replacement evidence. No unsupported OOM diagnosis. |
| HIST-PARTICLE-FLAKE | **Historical unexplained event, monitor** | Particle force-field document-state case failed once historically, then passed isolated/full reruns; current suite passes. | Retain history; if recurrence, capture trace before rerun. Shared-server contention was a hypothesis, not established cause. |
| S-1 | **Partial, medium product gap** | Schema/store allow multiple compositions, but complete app composition creation/switch/rename/delete workflow is missing. | Implement authoring/navigation commands and save/reopen tests in authorised product scope. |
| S-4 / M-8 | **Partial, visible limitation** | Missing font is named and its text omitted; no deterministic drawn fallback face. | Specify fallback policy and implement visibly tested substitution; retain explicit notice until then. |
| S-4a / OQ-9 | **Partial, low/policy gap** | Font licence/embedding metadata travels in packages; no in-app licence view or comprehensive non-embeddable-face enforcement. | Resolve policy, expose metadata and test allowed/blocked export cases. Metadata alone is not enforcement. |
| S-6 | **Absent; owner-delegated release deferral** | No imported video-layer editing despite schema enum. ADR-0010 records delegated scope decision. | Future authorised implementation needs decode/timing/cache/lifecycle/UI/export tests. Existing video export is unaffected. |
| A-2n | **Absent, medium broader product gap** | No modifier/expression stage above animation sampler. OQ-1/OQ-7 unresolved; not newly approved away. | Obtain system/scope decision before implementing. Not a hidden completed Stage 12 feature. |
| S-8a | **Absent, low broader product gap** | Audio spectrum/envelope analysis is not beat detection. | Implement a defined detector and timing/false-positive tests only when in scope. |
| S-22 | **Partial, medium validation/authoring gap** | One sampler evaluates authored 3D tracks, but complete user-facing 3D key authoring was not verified; editing viewport is not proof of animated composition output. | Add/review property key controls and user-driven save/reopen/playback tests. |
| S-26 / M-12 | **Partial global memory coverage** | Encoded retention is now capped, image/target/scratch budgets exist; total encoder/Blob/staging/shadow/all-device memory is not universally bounded. OPFS streaming absent. | Profile actual allocations before expanding budgets; add explicit accounting or streaming if required. Never call 128 MiB the browser-memory ceiling. |
| S-27 / S-28 | **Approved restricted browser scope; broader capability partial** | Chromium desktop tested; no cross-browser/mobile/physical GPU certification. Responsive checks do not establish a fully designed mobile product. | Maintain explicit support statement. New support promises require actual browser/hardware evidence and approval where material. |
| G-6 / P-9 | **Partial verification breadth** | Determinism/reference checks cover declared fixtures/subsets, not arbitrary projects across hardware or every codec output pixel. | Expand oracle/golden/round-trip verification without pretending unsupported renderers implement full parity. |
| M-11 | **Known workflow limitation** | Sequence exports are individual artifacts/downloads, not ZIP archive creation. | Keep explicit UI/docs; archive packaging is not silently promised. |
| M-14 / M-16 | **Performance trade / incomplete profiling** | Preview and export share compositor resources; 3D pixel upload/readback costs are not separately quantified on hardware. | Measure before optimizing or making throughput claims. Cancellation/coalescing checks remain required. |
| L-3 / L-4 | **Low documentation debt** | Historical stage-report directory and wave/stage numbering conventions still coexist. | Keep stable links and explicit historical labels; do not invent a 1:1 numbering map. Consolidation is not claimed completed. |
| L-8 | **Partially improved tooling consistency** | Current README and Playwright server commands use pinned corepack pnpm; old historical tool/report commands may still say npx/npm. | Use pinned dependencies for reproductions. An unpinned npx download is not acceptable regression evidence. |

## 2. New Stage 12 defects fixed, with exact proof routes

Evidence root: `../evidence/stage12/`; current finalization evidence is its `finalization/` subdirectory.

| ID | Defect and root cause | Actual fix | Observed failure / green / mutation |
|---|---|---|---|
| S12-01 | Concurrent device acquisition/recovery and stale callbacks could leak or revive disposed ownership | Shared acquisition, terminal destroy, candidate cleanup and generation-aware loss handling | `lifecycle-policy-red.log` → green; baseline-reversion mutant kills six device tests |
| S12-02 | Worker crash/loss/dispose left pending operations, timers or listeners | Reject and clean every pending operation; catch synchronous post errors; bounded/coalesced disposal | Five worker red tests → green; baseline mutant killed |
| S12-03 | WebGL2 requirement/unused context contradicted approved WebGPU-only release; worker transfer could throw through editor | WebGPU/worker/transfer capability checks and caught unsupported setup | Policy + hook red tests; `canvas-gate-red.log`; baseline mutants |
| S12-04 | Export could be enabled with an unready renderer; unavailable notice lacked the required explanation | Publish only ready client, withdraw on teardown/failure, disable media export and explain no fallback | Real no-adapter browser red/green; publishing-unready and forced-enable mutants each killed |
| S12-05 | Contrast checker confused points and CSS pixels, underchecking small text | Correct 24 CSS-px normal / 14×96/72 bold thresholds | Numeric red tests + browser-expression guard; threshold mutant kills three |
| S12-06 | 3D outstanding-work reservation happened too late; disposal and late initialization raced | Reserve synchronously, reject queued work after dispose, destroy late renderer initialization | `finalization/scene3d-lock-red.log` and `scene3d-dispose-red.log`; three lifecycle tests green; `mutation-3d-lifecycle.log` killed |
| S12-07 | Invalid nested listbox options and nested interactive timeline semantics; undersized targets | Layers grid/rows/gridcells, independent timeline disclosure/select buttons, 24px controls/hitboxes in measured surfaces | Initial/expanded axe JSON red → final 14 clean scans; `mutation-accessibility.log` killed; workflow regression retained |
| S12-08 | Graph canvas trapped Tab/Shift+Tab; port wiring required drag | Bounded/native focus traversal; focusable keyboard/two-click port connection; keyboard disconnect | Valid keyboard/ports red logs → green; trap mutation killed; graph suite remains green |
| S12-09 | Active node-menu contrast and light warning text failed AA | Use active soft-accent treatment; warning token #895b08 replaces #a8720f | Populated light scan measured old **4.13:1**; clean final scans; warning-token mutant reproduces contrast failures |
| S12-10 | Encoded export artifacts retained without a session cap; subarrays could retain oversized backing buffers | Approved 134,217,728-byte budget; exact-size copy; refuse overflow before retaining; delete accounting | `artifact-budget-red.log` / `export-budget-green.log`; 4 artifact tests, cap mutant killed |
| S12-11 | Export sink exceptions were swallowed, so delivery/cap failure could report success | `FileDeliveryError`; queue and runner preserve `io-failed` | **Pinned** `sink-red-valid.log` proves succeeded-versus-failed defect; 31 export-job tests green; sink-swallow mutant killed. `sink-red.log` was a tool-resolution error, not proof |
| S12-12 | Ownership guard inspected too narrow a source scope | AST checks include application and package source, GPU acquisition ownership and test-renderer production boundaries | Guard green; injected direct application GPU acquisition killed by `mutation-app-boundary.log` |
| S12-13 | Focused timeline key ignored Enter/Space because selection existed only on pointer-down | Keyboard-generated click dispatches shared selection in collapsed and expanded rows; pointer drag remains unchanged | `timeline-keyboard-red.log` fails selected=false; green selection/Delete + full workflow; disabled-handler mutant fails; final complete suite clean |
| S12-DOC | Stale requirements, browser/feature decisions, impossible historical totals and unsubstantiated hardware comment | Downgrade actual partial rows; update current scope; freeze Stage 3 input; generate Stage 12 arithmetic; remove unsupported “few milliseconds on hardware” comment | Row/score integrity checks and preserved baseline comparison; no claim of a new runtime performance fix |

Where one correction has several historical aliases, it is counted once. Tests proving ordering with fake devices are labelled unit tests, not hardware-reset experiments. Older fixes retain their historical mutation evidence; not every old mutant was rerun in this finalization.

## 3. Historical issue disposition map — authoritative current interpretation

Appendix A contains the original detailed problem/fix narratives. This current map supersedes any older “open” or “live” text in that archival appendix.

| IDs | Current state | What changed / remains |
|---|---|---|
| C-1 | Fixed | Status zoom comes from authoritative viewport state |
| C-2 = F-1 | Fixed | Video encoder/muxer completion no longer hangs at 100% |
| C-3 = F-10 | Fixed, scoped | 3D export path draws measured pixels; preview half is C-7/CS1-7, not a second still-open C-3 |
| C-4 | Fixed | Selection-scoped right dock replaces stacking unrelated panels |
| C-5 | Fixed | Image upload/render omissions propagate to visible/export failure reporting |
| C-6 | Fixed | Keeping both panes mounted prevents 3D panel navigation from destroying the composition worker |
| C-7 = CS1-7 | Fixed | Format-aware image-cache/bind-group path restores 3D in preview/export |
| H-1 / H-2 | Fixed | One editor at a time; bottom-dock grid allocation instead of overflowing viewport-height panels |
| H-3 | Original failures fixed; broader R-14 partial | Theme tokens and ruler structure corrected; Stage 12 finds/fixes additional menu/warning/target issues. Never equate old contrast closure with complete WCAG |
| H-4 | Fixed in tested drawer scope | Inspector has real narrow-layout opener and Escape close; broader 320px/spacing verification still limited |
| H-5 | Fixed | Distinguish “Package project…” from “Export media”; one Add layer creation path retained |
| H-6 | Fixed | Preview mixes overlapping audio with matching gains/mute rules |
| H-7 | Fixed | Chunked analysis covers supported full-duration audio instead of 120s truncation |
| H-8 | Fixed | Analysis settings bind per clip, not one shared configuration per asset |
| H-9 | Fixed in measured native GPU scope | Actual multisample geometry coverage and linear-light composition; independent fixture/pixel comparisons and disabled-AA mutants. Invalid earlier diagnoses retracted |
| H-10 | Fixed in supported authored-insertion scope | Measured 2D-between-3D placement differs from in-front placement; preserved capability gate. Not universal depth compositing |
| H-11 | Decision-closed, not removed | Owner approved two devices, ADR-0005; ownership and target budgets explicit |
| H-12 | Owner-deferred, **not fixed** | CPU production authority, ADR-0007; exact GPU parity experiment fails and stays outside production exports |
| H-13 | Fixed within declared oracle subset | Covered supported effects and comparisons; unsupported paths disclosed. No universal CPU/GPU effect parity claim |
| M-1 | Fixed | Shared NumberField provides typing/arrows/scrubbing and one undo per completed gesture |
| M-2 / M-3 | Fixed | Four hittable splitters and corrected DOM focus order across docks |
| M-4 / M-5 / M-6 | Fixed | Layer identity/visibility controls; consistent last-frame indexing; bounded anchored notice rather than unbounded overlays |
| M-7 | Fixed in scoped fail-closed tab protection | Session-safe journal ownership prevents silent competing-tab writes; not collaborative merge support |
| M-8 / M-9 | Limitations remain | Named missing font is not a drawn fallback; supported shaping/font set is not every script/font |
| M-10 | Tested recovery present | Restore/decline persistence tests exist; broader policy is not evidence that crash recovery is untested |
| M-11 | Limitation remains | No sequence ZIP wrapper |
| M-12 | Hardened, not globally solved | Approved encoded-retention cap prevents unbounded held files; OPFS/temporary allocations remain unimplemented/unbounded by this cap |
| M-13 | Fixed interpolation defect; residual limitation | Linear resampling replaces nearest neighbour; not a band-limited resampler |
| M-14 | Design trade remains | Shared compositor scheduling can trade preview responsiveness for export |
| M-15 | Historical description stale | Current 3D viewport uses edit/orbit/resize-driven effects, not a perpetual RAF scene loop. This is source reconciliation, not a newly measured hardware-speed fix |
| M-16 | Profiling limitation remains | CPU texture upload/readback hardware cost not isolated/measured |
| M-17 | Fixed | Removed per-export-frame debug probe/log work; keep future hot-path sweeps |
| L-1 / L-2 | Current docs corrected | README points to versioned current results; architecture status updated. Historical reports keep their dated results |
| L-3 / L-4 | Low debt remains | Report-path and wave/stage naming conventions not comprehensively consolidated |
| L-5 | Current README corrected | Removed unusable parent `.skills` provenance dependency; no external skill code was copied |
| L-6 | Fixed | Root screenshot archived under evidence rather than silently deleted |
| L-7 | Fixed | Git exists; test-results, temporary/batch output and generated directories ignored |
| L-8 | Partial improvement | Pinned current instructions/server invocations; historical scripts are not all rewritten |
| F-2 / F-3 / F-4 | Fixed | Tiled linear-light brightness, one-pixel seam sensitivity and live-peak allocation accounting |
| F-5 / F-6 / F-7 / F-8 | Fixed | Audio muxing, actually retained save bytes, unique accessible names and non-shadowing rail controls |
| F-9 | Fixed, scoped | Linear/sRGB/gradient pipeline corrections; retain exact colour fixtures |
| F-11 / F-12 | Fixed | 3D viewport actually draws pixels; scene background is not dropped |
| U-1 / U-11 / U-12 | Fixed | Font-load render invalidation; replay last plan after worker becomes ready; resize invalidates dedupe/replays cleared canvas |
| U-9 | Retracted, not a product fix | Measured light graph background/grid are light; prior screenshot was an invalid diagnosis |
| U-13 | Fixed in Stage 3 ledger | GPU draw-zero path corrected; not conflated with the separate first-frame replay issue |
| U-2 / U-3 / U-4 / U-5 | Owner-defined corrections complete | ADR-0008: project-scoped history; failed-save autosave recovery; target allocation/release accounting; evidence consistency. Old undefined placeholders are not retroactively claimed fixed |

## 4. Errors in tests, tools, measurements and prior reporting

| Error / misleading inference | Correction and prevention |
|---|---|
| Calling an interrupted run a full pass | Run disappeared after 33 successes; retained as incomplete. Four fresh bounded batches cover the full inventory and record individual exits |
| Unpinned `npx vitest` downloaded 4.1.12 | Tool-resolution failure excluded from red-test proof. Pinned 2.1.8 rerun genuinely reproduced sink false success |
| Missing Chromium after environment restoration | Browser-install error is environment failure, not application regression; pinned Chromium build 1148 restored |
| Debian 13 install-deps used obsolete font package names | Restore explicit available browser libraries; record environment rather than pretending browser tests ran |
| Stale Layers role=option selectors | Product intentionally uses valid grid/row semantics. Scope Layers rows, but use named Timeline selection buttons where that was the actual target |
| Reflow test initially omitted opening Project drawer | Closed narrow drawer did not prove inaccessible welcome controls. Then two guessed labels also failed. Actual `Project` and `Show inspector` navigation passes without CSS change |
| Programmatic focus in pointer modality used to judge focus-visible | Actual Tab/Shift+Tab traversal shows visible focus. No CSS “fix” was needed or claimed |
| Mutation detector missed ANSI-formatted expectation | Strip ANSI before matching; actual warning mutation failed with 4.13:1 contrast. Rerun confirms all three mutants killed |
| Initial checkpoint commit lacked Git author identity | No commit was produced; a mistakenly created tag was removed before retrying with explicit agent identity. Not an application regression. |
| Shell `; tail` can hide failed command exit | Final Python batch driver records each subprocess exit; summary command exit alone is not the result |
| Fixture arithmetic and pixel claims previously mismatched | Keep original retractions for P35/P38, pixel arrays/lit counts, two-colour rotation probe, P61v1 and wrong mask target. Assert the measured quantity before interpreting renderer failure |
| Invalid H-9 MSAA/SwiftShader blame | Rejected as unsupported. Independent native coverage fixtures and exact comparisons establish scoped AA; no tolerance widening |
| Clearing target map before releasing resources | Historical accounting/leak correction retained; verify actual live bytes and cleanup, not an empty map alone |
| Treating 4K 3D colour+depth as fitting 32MB | Correct arithmetic: 66,355,200 bytes at 3840×2160; 64MiB target cap, not 32MB |
| Typed historical score totals / double-counted H-13 | Frozen Stage 3 input and row-derived Stage 12 script; unique requirement denominator; defect-density floor at zero |
| Schema enum or sampler test sold as complete UI feature | Video remains absent; multi-composition/fallback/3D animation UI and broad accessibility downgraded conservatively |
| Unsupported physical-GPU latency comment | Removed “few milliseconds” claim; physical hardware latency remains unmeasured |

## 5. Environmental limits and honest user-visible behaviour

- SwiftShader is a software renderer. No physical-GPU timing, cross-hardware determinism or real driver-reset claim.
- Ready/unavailable browser paths are real Chromium runs. Missing transfer APIs and precise lifecycle ordering use labelled test doubles. A deliberate software-device destruction is not an induced hardware failure.
- Chromium build lacks a verified H.264/AAC/MP4 encode path; no fake-working MP4 control is promised. Audio decoder availability limits sample-level A/V verification; container-level timing is not audible proof.
- Headless audio tests verify scheduling/mix state, not that a person heard correct output through a real device.
- Fonts/scripts outside the bundled/imported supported set can fail shaping; failure is named. Font licensing metadata is not legal/compliance enforcement.
- The 128MiB export cap accounts retained encoded files only; copies, transient encoders, browser allocations and GPU resources have separate lifetimes. Excess delivery must fail visibly and preserve old files.
- Stale preview servers can serve stale bundles. Use pinned tools and current build; do not turn fixture/tool failures into implementation claims.
- Dependency audit result covers production dependencies at run time; a zero-advisory result is not proof of no vulnerabilities.

## 6. Regression prevention and remaining completion procedure

1. Preserve final manifest/checkpoint and entry rollback before further edits.
2. Reproduce each remaining accessibility failure using actual controls and meaningful assertions; test setup errors must be labelled as such. Add equivalent controls only where necessary, without a stable architecture rewrite.
3. For actual code defects: preserve failing test, fix, run targeted green, disable/revert the fix to kill a mutant, restore source, run affected and complete inventories.
4. Finish S12-V1 risk disposition without inventing causality; keep the original trace and all failed/successful runs.
5. Recompute requirements/scores from rows, rerun types/boundaries/build/dependency checks, refresh evidence hashes, and individually close gates 4/5/9 before declaring Stage 12 complete.

The owner has already authorised Stage 12 hardening. No further approval is currently necessary for these checks. Any material new product scope or budget change must be asked in-flow. This is not an invitation to start Stage 13 early.

## Appendix A — complete historical defect narratives (archived, not current triage)

**Provenance:** `BUG_AND_DEFECT_REGISTER.md` before this audit's new current-pointer header. The source predates current Stage 12 closure and contains superseded “open”, “live”, “no axe” and old test-count statements. The current disposition map above takes precedence. Keeping the full narrative preserves each original symptom, fix strategy, code pointer and evidence warning; it does not re-open fixed aliases or adopt old false diagnoses.

---

'''
# Preserve the original register verbatim as evidence, not as the current status authority.
register=(audit/'BUG_AND_DEFECT_REGISTER.md').read_text()
if register.startswith('> **Stage 12 current status'):
 register=register.split('\n\n',1)[1]
(audit/'STAGE12_ALL_KNOWN_PROBLEMS_AND_FIXES.md').write_text(problems+register)
