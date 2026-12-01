> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

# Stage 12 implementation report — progress, not completion

**Date:** 2026-11-04 · **Stage 13:** not started · **Release sign-off:** withheld.

## Executive result

Preserved and restore-verified the entry baseline before implementation. Recorded the owner's WebGPU-only/no-fallback approval in ADR-0009 and reconciled the conflicting Stage 12 prompt without reopening two-device ownership, CPU particles or selection E-a. Hardened five areas with observed failing checks and mutation evidence.

**Three of nine acceptance gates are verified within the declared environment. Six remain partial or pending.** This is an unweighted gate count, **not** an estimate that one-third of implementation effort is complete. Stage 12 has substantial working coverage, but the outstanding audit and reliability work prevents completion.

## 1. Reproducible baseline and scope

- Entry commit: `70ed09ce973e6d9d75a44603eb17f1d8c9e5f2cf`; tag `stage12-entry-correction3`.
- Scope/baseline documentation checkpoint: `e4cf234`.
- 727 tracked files, 21,245,158 bytes; independent bundle and per-file manifest at `/home/user/motionforge-baselines/stage12-entry/`. All restored hashes verified before changes.
- Fresh unchanged entry: **1462 unit tests / 80 files**, typecheck, dependency boundaries and build passed.
- `pnpm-lock.yaml` unchanged: SHA-256 `78114a118f7ef828efdf4d0a76f59c3afac673d1aa1fd1082e52ef7be2696bd7`.
- Restore instructions and limitations: [BASELINE.md](BASELINE.md).
- *(R1 note, 2026-11-30: the bundle directory is no longer on disk; it is recoverable from commit `5ec10bc` with SHA-256 `7c06f875…5c60fd6` — see [BASELINE.md](BASELINE.md#renovation-r1-note--where-the-bundle-lives-now-decision-d4-2026-11-30).)*
- Reconciled prompt and exact reconciliation diff: [STAGE12_IMPLEMENTATION_PROMPT.md](STAGE12_IMPLEMENTATION_PROMPT.md), `STAGE12_PROMPT_CHANGES.diff`. WebGL2 implementation/parity is replaced only by the approved WebGPU-required gate; independent-oracle wording is restricted to its declared subset; duplicated Correction Stage 2 prerequisite is corrected to Stage 3.

## 2. Fix register and observed failure evidence

All evidence paths below are relative to `../evidence/stage12/`.

| ID | Defect and implementation | Regression evidence |
|---|---|---|
| S12-01 | Device acquisition races: share concurrent requests/recovery, make destroy terminal, destroy late candidates and candidates whose probe throws, ignore replaced-device loss callbacks, invalidate capabilities on loss | Six new tests fail before the fix and pass after it. `lifecycle-policy-red.log`, `lifecycle-policy-green.log`; baseline-reversion mutation fails all six |
| S12-02 | Worker lifecycle: reject pending init/readback on crash, error response, loss and disposal; clear timers and abort listeners on settlement; catch synchronous post failures; coalesce bounded disposal | Five new tests fail before the fix and pass after it. Same red/green logs; baseline-reversion mutation fails all five |
| S12-03 | Capability reporting incorrectly required WebGL2 and allocated an unused context; missing worker/canvas transfer could throw out of the editor | WebGPU/OffscreenCanvas requirements replace WebGL2; diagnostics distinguish API exposure from usability; hook catches unsupported transfer/worker creation. Two policy tests plus one hook test observed failing; `canvas-gate-red.log`; all three killed by baseline reversion |
| S12-04 | An unready renderer was published for export; encoding support alone enabled media-export creation; unavailable caption lacked no-fallback guidance | Publish only a ready/rendering client with ready diagnostics; withdraw on failure/teardown; disable export creation and state why; actionable caption. Real no-adapter browser red/green logs. Separate mutations publishing an unavailable client and forcing export enabled each fail the browser assertion |
| S12-05 | Contrast audit confused points with CSS pixels, treating smaller text as large | Correct thresholds to normal 24 CSS px / bold 14×96/72 CSS px. Two observed failing numeric checks; third guard binds the browser audit to the corrected expression. Reverting thresholds kills all three. Both theme checks pass after correction |

Mutation evidence: `mutation-summary.json`, `mutation-unit-baseline-reversion.log` (**14 failures**), `mutation-publish-unavailable-client.log` (**1 failure**), `mutation-enable-export-without-renderer.log` (**1 failure**), `mutation-contrast-threshold.log` (**3 failures**). All mutants restored before final verification. Pixel thresholds, CPU particle snapshots and zero particle-position tolerance were not changed.

Device-race tests use controlled fake devices to establish ordering. They are **not real driver-reset tests**. Browser lifecycle evidence is described separately below.

## 3. Capability and supported-feature matrix

| Capability / path | This release | Fresh evidence / limit |
|---|---|---|
| WebGPU composition, masks/effects/blends, image/text/CPU-particle authoring, 3D scene texture integration | Existing supported scope retained | Unit suite, GPU suite, browser regression; not blanket support for absent requirements |
| WebGPU API exposed but adapter unavailable | Explicit unavailable state; editing retained; media-export creation disabled | Real Chromium launch without Vulkan; no patched navigator global |
| Missing Worker or OffscreenCanvas transfer | Explicit unavailable state, no thrown editor teardown | jsdom capability fault test only; real unsupported-browser coverage outstanding |
| WebGL2 / CPU production renderer | **Not shipped**, no automatic selection | ADR-0009, boot probe and dependency boundaries |
| render-ref | Independent test oracle for its declared subset | Reference unit/boundary checks and eight GPU reference comparisons; not full effects/text/particle parity |
| render-soft | Test-only; not production fallback | Dependency boundary checks; production build |
| Media encoding | Only combinations reported supported by browser probes; additionally requires ready renderer | Browser export tests, no-adapter disabled-control test |
| GPU particles | Deferred by owner; production remains CPU | ADR-0007; six expected GPU experiment failures remain |
| Depth insertion | Previously approved scoped path | Fresh preview/export measurements below; not universal depth-compositing support |
| Browser support | Tested Chromium 131.0.6778.33, headless software WebGPU | No new Firefox, WebKit, Safari, mobile or physical-GPU certification |

## 4. Lifecycle, scheduling and resources

Fresh GPU suite includes deliberate **real GPUDevice destruction**, reacquisition, rebuilt resources and pixel readback; bounded recovery failure; worker termination/replacement and successful subsequent rendering. This proves those deliberate lifecycle paths, not a physical GPU reset, OS removal or a broken replacement adapter.

The application client now settles pending requests immediately on worker failure/disposal instead of waiting for the 120-second raster timeout. Success, abort and timeout settlement remove listeners. Shutdown still has a two-second bound. WebGPU cannot retract already-submitted commands: cancellation discards the result and prevents requesting the next tile, not instantaneous device-command cancellation.

ADR-0005's two devices remain. Coordinated loss of the two roles, full staging/shadow/global allocation accounting, prolonged loss/restore soak and physical-driver failure remain unverified. Do not infer universal cleanup from the fixture's tracked resource counts.

## 5. Performance and memory — software measurements only

Environment: Debian 13 sandbox, Node 20.20.2, pnpm 9.15.9, Playwright 1.49.1, Chromium build 1148. Browser fixture user-agent may include Windows through Desktop Chrome emulation; host is Debian. Launch uses Vulkan/SwiftShader, with GPU vendor `google`, architecture `swiftshader`, max texture dimension 8192.

Raw measurements: `gpu-full.log` and extracted `measurements.json`. The fixture's `hardwareAcceleration: hardware or unknown` string does **not** override the explicit software classification.

| Measurement | Observed value / exact scope |
|---|---|
| P5 640×360, 8-layer fixture | 60 frames; round-trip p50 0.400 ms, p95 0.700 ms, p99 2.700 ms; protocol/fixture round trips, not physical GPU completion timings |
| Backpressure | Peak outstanding 1; 474 submitted/rendered; 521 signature skips |
| Cancellation | 13 frames before cancellation, 1 after; stopped |
| Worker replacement | Replacement rendered 5 frames without page reload |
| Tracked cleanup | 4 resources alive before disposal; no per-frame tracked growth; clean shutdown/device destruction reported |
| 1920×1080 tiled AA | 12 tiles; 6,307,840 B peak vs 49,766,400 B like-for-like full-AA estimate; fraction 0.1267489712; raw RGBA frame 8,294,400 B is a separate denominator |
| 3840×2160 tiled AA | 12 tiles; 25,182,208 B peak vs 199,065,600 B full-AA estimate; fraction 0.1265020576 |
| Tile equality | Both sizes: 0 differing pixels, 0 worst seam error, 0 uncovered pixels; three fixed tracked resources after tiling, subsequently released |

No new performance SLA, physical-GPU FPS claim or arbitrary threshold is introduced. Existing 64 MiB 3D-target budget remains; budgets do not represent all process/GPU allocations.

## 6. Accessibility and responsive verification

Fresh browser checks passed for keyboard splitter operation, visual/tab order, selection-scoped inspector, drawer reachability, number fields, layout clipping and contrast in both themes. After correcting the contrast threshold units, both contrast tests passed again (`depth-contrast-recheck.log`).

Fresh screenshots and layout table are in `screenshots/`. The existing capture spec writes to its historical directory; outputs were copied to Stage 12 and the historical tracked images restored from the entry baseline.

| Viewport | Centre width | Horizontal overflow |
|---|---:|---|
| 1600×1000 | 1008 px | none in measured fixture |
| 1440×900 | 848 px | none |
| 1280×800 | 688 px | none |
| 1100×700 | 508 px | none |
| 1024×768 | 432 px | none |

900×700 drawer-open/closed screenshots are also captured. Existing layout storage key, 6×3 grid, four splitters, named landmarks, Add layer path and Package project… / Export media labels remain unchanged.

**Not WCAG 2.2 AA certification:** this contrast scanner samples visible direct-text nodes, excludes text below 10 px and approximates background composition. It does not cover every applicable criterion, non-text contrast, screen-reader announcements, all focus-obscuring cases, 200/400% zoom or all target sizes. Complete a criterion-by-criterion applicability/evidence checklist and independent/manual accessibility review before gate 5 closes.

## 7. Regression and pixel evidence

| Run | Result |
|---|---|
| Final `npm run verify` | **1479 tests / 85 files passed**, typecheck, dependency boundary checks, production build passed (`verify-final.log`) |
| Frozen dependency restore | Passed; lock unchanged |
| Production dependency advisory check | `pnpm audit --prod --json`: **0 advisories**, 28 reported production dependencies; not a dev-toolchain security audit |
| Full GPU run | **85 actual passes + 6 expected H12 failures = 91 satisfied runner expectations** (`gpu-full.log`) |
| Full browser run | **160 passed, 1 timed out** in 16.8 minutes (`e2e-full.log`); not a clean monolithic pass |
| Focused depth + corrected-contrast rerun | **4 passed**, no depth assertion/timeout relaxation (`depth-contrast-recheck.log`) |
| Inherited score integrity | Row-derived calculation checked; production grades/totals unchanged. Documentation-only source-hash linkage regenerated after ledger decision updates |

Fresh UI PNG: 1920×1080, five RGBA colours: background `(13,13,15,255)` 2,063,874 pixels; fill `(217,115,51,255)` 9,473; edge colours `(159,84,38,255)` 183, `(117,60,28,255)` 34 and `(191,101,45,255)` 36. **253 measured edge pixels**, not an adjective-based antialiasing claim.

Fresh depth rerun: preview red 4,096 / green 12,288 of 16,384 pixels; exported 64×64 PNG red 1,024 / green 3,072. Separate 3D editing viewport red 58,081 / blue 174,243 pixels. The depth test checks the difference between the inserted plane's positions, not merely presence of a depth buffer.

### Open reliability investigation S12-V1

The full-run depth test timed out at `seed()`'s Layers-panel click after reopening the project, before the 3D pixel assertion. A screenshot attempt also failed to finish during teardown; trace retained as `depth-timeout-trace.zip`. Both depth tests passed unchanged in the focused rerun. **Root cause is unresolved**: do not classify this as proven infrastructure flakiness, a fixed application defect, or a passing full run. Reproduce under bounded repeated/batched runs, inspect responsiveness and loss/initialisation events, fix any demonstrated defect with red/mutation evidence, then obtain a clean full-coverage regression. Severity and release impact need triage; release gates remain withheld while that is unresolved.

## 8. Functional and visual scorecards

Separate row-derived historical figures remain **functional 85.17599067599068 / visual 94.0**. They are implementer self-audit figures with unchanged 55 A/S/R rows: 47 complete, 5 partial, 3 absent; 35/39 UI-reachable; defect-density term floored at zero. The broader S-6 video High gap remains open.

`STAGE12_SCORECARD.json` records these as **provisional inherited baselines, not accepted fresh Stage 12 scores**. GPU/browser runs revalidate substantial evidence, but the timeout investigation, criterion coverage and evidence-to-row review are unfinished. Do not close gate 6 merely because inherited numbers exceed 85. Refresh both complete scorecards against final Stage 12 evidence and defects, using the same disclosed arithmetic; neither baseline copying nor threshold weakening is permitted.

## 9. Acceptance gates and remaining work

| Gate | State | Remaining condition |
|---|---|---|
| 1. WebGPU-only supported path / explicit unavailable state | **Verified, declared Chromium scope** | Broader browsers are not claimed |
| 2. Independent oracle / no shipped software fallback | **Verified** | Keep declared exclusions and dependency boundaries |
| 3. Device/worker lifecycle, to environment capability | **Verified, bounded scope** | Mock ordering and real deliberate destruction distinguished; physical driver resets not verified |
| 4. No critical rendering/data/export regression | **Partial** | Resolve S12-V1 and finish regression-risk triage; focused pass is not root-cause closure |
| 5. Applicable accessibility and responsiveness | **Partial** | Complete WCAG 2.2 AA applicability, manual/focus/zoom/non-text evidence; existing viewport checks passed |
| 6. Separate fresh functional/visual scores ≥85 | **Pending** | Evidence-to-row refresh and final score calculation, not inherited-score sign-off |
| 7. Required automated checks/dependencies/build | **Partial** | Unit/type/boundary/build/prod-audit passed; obtain clean full-coverage browser regression and resolve timeout |
| 8. Accurate requirements/docs/evidence | **Partial** | Current decision and fix ledger updated; complete broader ledger/ADR cross-check, final evidence inventory and capability limits review |
| 9. No unresolved Stage 12 P0/P1 | **Pending** | Complete severity/impact triage, especially S12-V1, and establish final zero-unresolved evidence |

**Remaining: six gates need work or final verification.** Priority order: (1) investigate the reopen timeout and establish clean repeatable regression; (2) finish lifecycle/budget edge and browser-policy evidence review without silently broadening claims; (3) complete accessibility applicability/manual checks; (4) reconcile remaining requirement/defect rows and refresh both scores; (5) final all-checks run and acceptance inventory.

Known carried-forward product limits: video layers, modifier stage and beat analysis absent; font licensing UI, global allocation accounting, mobile/browser policy and some boundaries partial. GPU particles remain deferred-by-decision, not fixed. Do not introduce those absent features during Stage 12 without authorization. A subsequent Stage 13 auditor must independently challenge the final evidence, scopes, scores, unsupported-feature disclosures and open-defect decisions. **That audit has not started.**
