> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

> **Checkpoint audit b0213b5 — subsequent work:** The complete audit below is retained as the frozen starting inventory. Read [the current continuation report](../stage12/STAGE12_CONTINUATION_REPORT.md) first for new fixes, current gate decisions and the frozen 20% target. L-3, L-4 and L-8 are now newly closed; the timeout is owner-accepted monitoring, not fixed.

# Stage 12 — all known bugs, errors, problems and fixes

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

> **Stage 12 update, 2026-11-04:** See `../stage12/STAGE12_IMPLEMENTATION_REPORT.md` for S12-01…S12-05 fixes, S12-V1 unresolved browser timeout, and the current evidence. Final unit/type/boundary/build verification: 1479 tests / 85 files. Full browser run: 160 passed / 1 timeout; focused rerun: 4 passed. GPU: 85 actual passes + 6 expected H12 failures. Historical figures below are not current verification.

# MOTIONFORGE — Complete Defect Register: Every Bug, Error and Problem, With Fixes

**Written:** 2026-11-01 (after Stage 11)
**Revised:** 2026-11-02 (Correction Stage 1) — see the change log immediately below.
**Scope:** every defect known in the repository — live, latent, architectural, environmental and
documentary. Nothing is omitted because it is embarrassing or because it is old.
**Status of the codebase at revision (Correction Stage 2, 2026-11-02):** `tsc` clean · unit **1378
passed** (67 files) · e2e **145** (22 files) · gpu **64** (10 files). Earlier figures are kept below
where they are part of a row's history.

**Was at Correction Stage 1:** `tsc` clean · unit **1350 passed** (64 files) · e2e **121
passed** (19 files) · gpu **64 passed** (10 files). **Every live defect below exists in a tree where
all of those pass.**

> ### Correction Stage 3 — viewport repaint defects, fixed and measured
>
> | Register ID | Change | New state |
> |---|---|---|
> | **U-1** — sample text drew nothing until an unrelated interaction | **FIXED.** A *successful* font load wrote into `@mf/text`'s module cache, which no hook observes, so no React state changed and the frame was never re-evaluated; `PreviewLoop`'s signature dedupe then dropped the identical (text-less) node set. `useFontLibrary` now counts successful loads and `Viewport` takes that count as an explicit render trigger. Mutation-verified: removing the prop reproduces `2 layers are not drawn: The text shaped to no glyphs`. | **fixed, test held** |
> | **U-11** *(new, High)* — the first frame after a project opens never reached the canvas | **FIXED.** The first `present` fires while the render worker is still initialising and is refused (`NOT_READY`); nothing re-sent it, because the document had not changed. Measured: **1 156 of 225 704** artboard pixels lit, with the snapshot reading `ready` and the caption printing `compile 106.9ms` throughout — every status signal said the picture was there. `PreviewLoop` now remembers the last compiled submission and replays it when the worker becomes ready. Mutation-verified: deleting the replay returns both tests to 1 156 lit pixels. | **fixed, test held** |
> | **U-12** *(new, Medium)* — a resize left the canvas blank | **FIXED.** `resize()` clears the swap chain, but `PreviewLoop`'s own dedupe still held the signature the worker had just forgotten, so the resubmission the clear requires was swallowed and no `present` re-ran for an unchanged document. The loop now drops its dedupe keys **and** replays the last plan. Covered by the same spec: zooming 33 % → 67 % grows the buffer 634×356 → 960×540 and refills it completely. | **fixed, test held** |
> | **U-9** — light theme leaves the graph pane dark | **NOT A DEFECT. Retracted with a measurement.** Under `data-theme="light"` the grid stroke computes to `rgb(227, 228, 233)` and the pane background to `rgb(250, 250, 250)` — both light. The first screenshot caught the theme mid-transition, before the repaint. Recorded here so the next reader does not chase it. | **retracted** |
>
> ### Correction Stage 2 — the four defects fixed after Stage 1
>
> | Register ID | Change | New state |
> |---|---|---|
> | **C-5** — a failed image upload is dropped silently | **FIXED.** The omission is carried from the executor through `rasterise` and into the export job report, so a frame that lost a layer can no longer be reported as a success. Mutation-verified. | **§5** |
> | **C-6** — opening the 3-D panel hangs a later export | **FIXED.** Cause was structural: the 2-D `Viewport` owns the render worker and the centre stage unmounted it when the panel opened. Both panes now stay mounted. | **§1, C-6** |
> | **C-7** *(new)* — 3-D missing from the 2-D preview and from the export | **FIXED.** One latent bug behind both symptoms: an image cache keyed without a format in front of a format-specific bind group. | **§1, C-7** |
> | **H-3** — text below WCAG AA | **FIXED.** Tokens retuned in both themes, and a real structural bug found underneath: the timeline's tick label was a child of the 1 px `.tick` that painted the hairline behind it. | **§2, H-3** |
> | **H-6** — one audio clip at a time | **FIXED.** Preview now mixes every overlapping clip with the same gains and muting the export uses. | **§2, H-6** |

> ### Correction Stage 1 — what changed in this register
>
> | Register ID | Change | New state |
> |---|---|---|
> | **C-3** — 3-D layer missing from export | **FIXED.** The register's own option 2 implemented (render 3-D in the export path), plus option 1's reporting. Mutation-verified: disabling the 3-D pass makes the new tests fail with 1 colour. | **§5, F-10** |
> | **C-3** — 2-D *preview* half | **Still broken**, and now **stated on screen**: the composition viewport prints `1 layer is not drawn: …`. Separate root cause from the export half; see CS1-7 in the correction report. | **live, High** |
> | **H-6** — one audio clip at a time | **FIXED in Correction Stage 2** (owner decision: mix). Preview and export now agree, and a parity test holds them together. See the Stage 2 table above. | **§2, H-6** |
> | *new* — 3-D viewport never drew | `Viewport3D.tsx` had zero draw calls in 469 lines. Fixed, pixel-tested. | **§5, F-11** |
> | *new* — `Scene3D.background` discarded | The document property was dropped on every render. Found by measuring the drawn viewport; fixed and covered by a seventh golden scene. | **§5, F-12** |
> | *new* — `stats.imageIssues` has no reader | An image layer that fails to upload is dropped silently. Written by `executor.ts`, read by nothing. **FIXED in Correction Stage 2** — see C-5. | **§1, C-5** |
> | *new* — opening the 3-D panel hangs a later export | Reproducible; **not** caused by this correction (verified with the new draw loop disabled). **FIXED in Correction Stage 2** — see C-6. | **§1, C-6** |
>
> Numbering note: this register's `C-n` IDs are the long-standing ones and are unchanged. The
> correction report uses a separate `CS1-n` namespace; its §2 carries the mapping table. Files
> changed during the correction are listed in `CORRECTION_STAGE_1_REPORT.md` §1.

> **A note on this revision's most important finding.** Three defects (C-3, the 3-D viewport, and
> the discarded background) were present when this register was first written, and this register
> listed only the first. The other two were invisible to it for the same reason the test suite
> missed them: nothing drove the product. A register assembled by reading code and running tests
> inherits both their blind spots.

> **Companions:** `PROJECT_BRIEF_FOR_NEWCOMERS.md` (overview), `UI_UX_STRUCTURE_AND_PROBLEMS.md`
> (UI analysis with measured evidence), `REQUIREMENTS_COMPLIANCE_AUDIT.md` (what was required).
>
> **The organising idea.** A defect register that only lists bugs found by tests is a register of
> what the tests happen to look at. This one is organised by *how each defect escaped*, because that
> is the part that generalises. §1–§4 are live defects. §5 is fixed defects, kept because the fix is
> a rule the project now depends on. §6 is the environmental constraints that are not bugs but read
> like them to anyone who tries to reproduce the work.

---

## 1. CRITICAL — defects that lose work, lie, or block a workflow

### C-1 · The status bar's zoom is a hardcoded constant **(FIXED — one source of truth)**

**File:** `apps/motionforge/src/App.tsx:160` · passed at `:1348`
**Symptom:** toolbar shows 33%, status bar shows 50%, simultaneously.
**Cause:** `const [zoomPercent] = useState(50);` — a state variable with no setter. It was a
placeholder and has been frozen through eleven stages.
**Why tests missed it:** no assertion compares two places that display the same quantity. Every test
that exercises zoom reads the toolbar, because that is where the interaction is.
**Fix:**

```ts
// coordination store (Flag E), not component state
const zoom = useViewportSelector((s) => s.zoom);
// both surfaces read the same selector
```
**Test to add:** click zoom-in once; assert status text and toolbar text are equal and agree with
the canvas transform.

---

### C-2 · A video export could hang forever at 100% (FIXED in Stage 11, see F-1)

Kept in the critical section because the *class* of defect has not been eliminated project-wide —
see L-2 for the remaining instance. Full write-up at §5.1.

---

### C-3 · Exporting a composition containing a 3D layer produces a file without the 3D layer **(FIXED in Correction Stage 1 — see F-10; the 2-D preview half remains open, see CS1-7)**

**Files:** `apps/motionforge/src/app/export-runtime.ts` (`ExportRuntimeOptions`, no
`scene3dRenders`), `packages/engine/eval/src/evaluate.ts:97` (`scene3dRenders?` accepted but never
supplied by the app's export path)

**Symptom:** a preview shows a 3D scene; the exported PNG/WebM does not. No failure, no warning, no
skipped-layer entry.

**Cause:** the evaluator resolves a 3D layer to an image only if given a pre-rendered
`scene3dRenders` map, because `@mf/scene3d` needs a three.js renderer that lives on the main thread
and owns its own GPU device. The app's export runtime passes `imagePixels` and `textUnavailable` but
not `scene3dRenders`, so the evaluator takes the "no 3D render supplied" branch.

**Why it is critical rather than high:** the failure mode is *silent and plausible*. The exported
frame is not blank — everything else composites correctly — so the file looks like a successful
export of a composition that happens not to have a 3D layer. The operator discovers it after
delivery.

**Fix — three options, in order of honesty:**

1. *(Minimum, 1 hour)* Make it **fail loudly**: if `document` contains any `kind: 'scene3d'` layer
   and `scene3dRenders` is absent, the frame source reports every 3D layer in `skipped` with the
   reason `"a 3D layer needs a rendered scene; export does not yet run the 3D renderer"`. The job
   then completes with a stated gap instead of a silent one. **Do this first, regardless.**
2. *(Correct, ~1 day)* Render 3D frames in the export path: for each frame, ask the viewport's
   three.js renderer for that frame's pixels (the code path exists in
   `features/viewport3d/`), collect into `scene3dRenders`, pass to the evaluator. Costs a
   main-thread render per frame — which is the honest cost of a capability that already works in
   preview.
3. *(Architectural)* Move the 3D renderer into the worker. Blocked by three.js's device sharing
   (ADR-0005); not a small change.

**Test to add:** a composition with one 3D layer and one rect, exported: assert either (a) the file
contains non-background pixels at the 3D layer's bounds, or (b) the job reports a skipped layer
naming that layer. Silently absent is the only forbidden outcome.

---

### C-4 · Six right-dock panels stack into a 2 333 px column with four always-empty **(FIXED — the rule, not the styling)**

Full analysis: `UI_UX_STRUCTURE_AND_PROBLEMS.md` §3.1. Recorded here as a defect, not a preference:
measured content 2 333 px against 932 px of viewport, with 60% of the column occupied by placeholder
sentences for panels that do not apply to the current selection.

**Root cause.** The panels self-render their empty states; the gating lived in `availabilityFor` in
`App.tsx`, and `availabilityFor(null)` returned *everything*. "Nothing is selected" therefore meant
"show every editor", and every editor then said "select a layer".

**Fix.** `InspectorShell` replaced the stack. `availabilityFor` now returns all-false for layer
editors when nothing is selected, and the inspector renders only sections that apply:
`shape|solid|image|group|composition-ref → properties + shape`, `text → properties + typography`,
`particle → properties + particles`, `scene3d → properties + scene`, plus `audio` always last and
collapsed because audio is project-level data.

**Measured after.** Right dock **932 visible / 932 scrollHeight** at 1600×1000 — 0 px of hidden
content, against 1436 before. Sections with nothing selected: **2** (`properties`, `audio`), against
6 with 3 empty. Asserted in `tests/e2e/layout-contracts.spec.ts`.

---

### C-5 · An image layer that fails to upload is dropped from the frame and nothing says so **(FIXED — the omission now reaches the job report)**

**Files:** `packages/platform/gpu/src/executor.ts` — `stats.imageIssues` populated at :1172;
**zero readers anywhere in the repository** (verified by repo-wide grep).

**Symptom:** an image layer whose texture upload fails, or whose draw is rejected, does not appear in
the frame. The export succeeds. The preview looks correct minus that layer. No notice, no skip entry,
no warning.

**Cause:** the executor collects these into a `stats` field that was added for diagnostics and never
consumed. The `skipped` mechanism added elsewhere handles *unsupported* content; this handles
*failed* content, and the two were never joined up.

**Why it is High:** it is the same class as C-3 — a wrong frame reported as a success — just with a
narrower trigger (image upload failure rather than a missing renderer). It is the last remaining
silent-omission channel in the product.

**Fix:** surface `stats.imageIssues` through `RasteriseResult` into the export report alongside
`skipped`, with the same wording discipline. Roughly an afternoon; the plumbing already exists for
`skipped`.

**Test to add:** a frame source whose image deliberately fails to upload must produce a job result
naming that layer. Silently absent is the forbidden outcome.

---

### C-6 · Opening the 3-D panel makes a later export hang forever **(FIXED — the cause was structural, not a lock)**

**Files:** `apps/motionforge/src/features/viewport3d/Viewport3D.tsx`,
`apps/motionforge/src/platform/scene3d-runtime.ts`, interaction with
`apps/motionforge/src/workers/render.worker.ts`.

**Symptom:** open a document containing a 3-D layer, open the 3-D panel, let it draw once, then export.
The export never completes: no download, no `Done`, no error, no timeout in the UI. Reproduced with a
probe that waits 150 s.

**Isolation performed:** re-run with the viewport's draw loop deliberately disabled
(`if (true as boolean) return` at the top of the loop) — **still hangs**. So this is **pre-existing**
and not caused by the draw loop added in Correction Stage 1. What the correction changed is
reachability: the main thread now does GPU work in the same tab as the export worker more often.

**Cause:** unidentified. The panel's `Scene3DRuntime` holds its own `GPUDevice`; the export renders
through the worker's device. Something about the panel having rendered wedges the worker's submission
or the readback. Not yet diagnosed — recorded with a reproduction rather than a guess.

**Why it is High:** it breaks the "edit 3-D, then export" path entirely, which is a normal workflow.
It also blocks the fix to the 2-D preview compositing 3-D (CS1-7), because that fix needs the panel's
runtime to coexist with export.

**Fix:** root cause first. The `mapAsync` deadline added in CS1-8 converts a *readback* hang into a
reported failure; this hang is upstream of that, since `Done` never appears at all.

**Test to add:** open the panel, wait for its first draw, export, assert `Done` within 60 s. This test
is currently red and should be committed red as a known-failing marker.

**RESOLVED.** The "cause unidentified" paragraph above is left in place because it records what was
known at the time, but it was wrong twice over. Two theories were pursued and both were discarded
against evidence: a lock between the two devices, and GPU contention between the panel's adapter and
the worker's. Neither reproduced once the real cause was fixed.

The real cause is a **hosting** problem, not a GPU one. The 2-D `Viewport` is what owns the render
worker, and the centre stage rendered `<Viewport>` only while the 3-D panel was closed. Opening the
panel therefore **unmounted the component that owned the worker**, so the export that ran afterwards
had no renderer to ask for frames — it waited on a worker that had been torn down, which is why no
`Done`, no error and no timeout ever appeared. The hang was the UI dutifully waiting for a component
that no longer existed.

The fix keeps both panes mounted and swaps their visibility instead: `centerStack`/`centerPane` in
`App.tsx` with the half-page rules in `Workspace.module.css`, and `Viewport3D` gaining an
`exportBusy` state so the panel pauses rather than drawing a stale frame while an export borrows the
renderer. `usePreviewLoop.ts` and `RendererClient.ts` were adjusted so the owned client survives the
swap.

**Verified:** `tests/e2e/export-while-3d-open.spec.ts` — 2 tests, both green (export with the panel
open produces a file containing the 3-D content; the panel reports that it is paused instead of
showing a stale frame).

---

### C-7 · 3-D does not composite into the 2-D preview, and exports blank when wired **(FIXED — one latent format bug behind both symptoms)**

**Files:** `packages/platform/gpu/src/image.ts`, `packages/platform/gpu/src/executor.ts`.

**Symptom:** a composition containing a 3-D layer previewed as a blank composition, and once the 3-D
pass was wired into the export path (C-3) the exported file was blank too — in both cases with no
error, a green render status, and a plan that listed the draw. The picture was the only thing missing.

**Why it survived two stages of diagnosis:** it presents exactly like a scheduling problem. The panel
renders fine on its own; the export renders fine without 3-D; together they fight. Two contention
theories were pursued across two correction stages and neither held.

**Cause:** a **format-agnostic cache key in front of a format-specific bind group.** The image pipeline
cached decoded textures by asset, then built *one* `GPUBindGroup` and reused it for every pass. A bind
group is bound to a `GPUTextureView`, and a view's format is fixed at creation. Preview and export
choose different swap-chain and render-target formats, so the second consumer bound a view that did
not match the pipeline layout — and WebGPU, given an incompatible bind group, draws nothing rather
than raising. The draw was submitted, rejected, and reported as a success.

**Fix:** the cache entry carries a bind group **per format**:

```ts
interface ImagePipelineBundle { readonly format: GPUTextureFormat; /* … */ }
interface CachedImage {
  readonly bindGroups: Map<GPUTextureFormat, GPUBindGroup>;
  /* … */
}
ImageCache.bindGroupForEntry(entry, key, pipelineBundle): GPUBindGroup
```

`executor.ts` now resolves the bind group **at the draw site**, per pass, from the bundle that pass is
actually rendering with. Keying the cache by format instead was rejected: it would hold one texture per
format and lose the shared decode, turning a per-asset cost into a per-format one.

**Verified:** `tests/e2e/export-3d.spec.ts` — 2 green (a 3-D-only composition exports that layer's
pixels; a 3-D layer and a shape layer both appear, composited). **Mutation-verified:** reverting to a
single cached bind group makes both fail.

**A test that cannot catch it, recorded so nobody trusts it:** `viewport-composition-3d.spec.ts`
cannot detect this mutation, because the preview path only ever uses one format. Only the export spec
crosses the format boundary, so only the export spec is evidence here. The limitation is stated in
that spec's header.

---

## 2. HIGH — visible defects, unreachable controls, broken invariants

### H-1 · Node-graph empty state overlaps its own panel header **(FIXED — one editor at a time)**

**File:** `apps/motionforge/src/features/graph/NodeGraph.module.css:495` — `.empty { position:
absolute; inset: 0 }`
**Symptom:** two sentences occupy the same pixels (screenshot crop `tmp/crop-overlap.png`).
**Fix:** take `.empty` out of absolute positioning; make `.root` a flex column and let `.empty` fill
the remaining space.
**Test:** `emptyState.getBoundingClientRect()` must not intersect `toolbar.getBoundingClientRect()`.

---

### H-2 · Bottom dock clips the graph panel by 136 px, with `overflow: hidden` **(FIXED — grid shares, not viewport units)**

**Files:** `Workspace.module.css:51` (`.bottomArea { overflow: hidden }`), `:114`
(`clamp(220px, 38vh, 460px)`)
**Measured:** 476 px content in a 340 px dock.
**Fix:** express both children as flex shares of the dock, not absolute heights; add a test asserting
`dock.scrollHeight === dock.clientHeight`.

---

### H-3 · 25 dark-theme and 10 light-theme text styles fail WCAG AA **(FIXED — token retune plus a structural fix the token table could not see)**

**Measured:** worst **3.57:1** (dark), **3.69:1** (light), against a 4.5 requirement.
**Cause:** `--mf-text-tertiary` used for section headings and hints.
**Fix:** raise the tertiary token (`#757782` → ~`#9a9ca8` dark; `#6c6f7a` → ~`#54575f` light), then
add a token-pair unit test so the table cannot regress.
**Note:** this is the single highest-leverage accessibility fix in the project, because the token is
used by every panel heading.

**RESOLVED — and the measured cause was worse than the token.**

The tokens were retuned, in both themes, with the values this register proposed (the light value
settled one step higher than the estimate: `#54575f` was tried and `#5f6269` measured better against
the darkest surface it appears on):

| theme | old | new | worst unit pair | live-DOM failures before → after |
|---|---|---|---|---|
| dark | `#757782` | `#9a9ca8` | 5.46:1 (`surface-4`) | 25 → **0 of 111** |
| light | `#6c6f7a` | `#5f6269` | 4.91:1 (`surface-4`) | 10 → **0 of 111** |

Retuning alone did **not** clear the live DOM — it took the dark theme from 25 failures to 11. The
remaining 11 were a *structural* defect that the token table could never have shown:

**The timeline ruler's tick label was a child of the tick that painted the hairline behind it.**
`TimelineEditor.tsx` rendered `<span className={styles.tickLabel}>` inside `div.tick`, and `.tick`
both positioned the tick and carried `background: var(--mf-border-strong)` — a 1 px-wide element
painting `rgb(58,59,67)` *behind the text it was positioning*. The label's computed backdrop was
therefore the hairline colour, not the ruler's `rgb(25,26,29)`, giving **4.08:1** dark and **3.27:1**
light. Real text, real background, real failure.

An earlier pass concluded these were probe artefacts, on the reasonable ground that a 1 px background
cannot sit under text. A chain dump showed the 1 px element *was* the label's parent, so the ancestor
walk was right and the dismissal was wrong. The lesson is recorded because it generalises: **a
contrast probe that only walks ancestors cannot tell "hairline behind text" from "surface under
text"** — the correct response is to fix the DOM so the walk means something, not to weaken the probe.

**Fix:** `.tick` positions and paints nothing; a sibling `.tickLine` carries the hairline.

```tsx
<div className={styles.tick} style={{ left: … }} data-frame={frame}>
  <span className={styles.tickLine} aria-hidden="true" />
  <span className={styles.tickLabel}>{String(frame)}</span>
</div>
```

**Verified:** `tests/unit/token-contrast.test.ts` (12 assertions on the token pairs, so the table
cannot regress) and `tests/e2e/contrast.spec.ts` (2 tests: a 111-style sweep of the rendered DOM in
both themes, gated on `checked > 80` so a silently-empty sweep cannot pass; plus a ruler-ancestor
regression test that names the cause). **Mutation-verified:** restoring the `.tick` background makes
**both** tests fail, each reporting exactly 11.

---

### H-4 · Below 960 px the inspector is `display: none` with no replacement **(FIXED — a real drawer)**

**File:** `Workspace.module.css:70-79`
**Symptom at 900×700:** left ✗ right ✗, horizontal scrollbar appears, rail buttons do nothing.
**Fix:** rail opens the dock as an overlay sheet below the breakpoint; `Escape` closes.
**Alternative if desktop-only is the honest claim:** state the minimum width; but fix the
`scrollWidth 903 > 900` overflow either way.

---

### H-5 · Two controls named "Export" for two different operations **(FIXED — renamed by what they produce)**

"Export" (Projects panel, writes a `.mfproj`) vs "Export panel" (rail, renders media). The rename
solved the accessibility collision; it did not solve the product ambiguity.
**Fix:** rename operations, not containers — "Save a copy…", "Export media".

---

### H-6 · Audio: only one clip sounds at a time **(FIXED — preview now uses the export's mix)**

**Source:** `docs/stage-reports/STAGE_9_AUDIO.md` §7.1 — stated, not hidden.
**Symptom:** overlapping clips are not mixed; the first covering clip in document order wins.
**Impact:** any composition with two overlapping audio clips plays the wrong sound, and an export
mixed from that bed inherits it.
**Fix:** per-clip gain staging plus a limiter in `audio-mixdown.ts` and the playback path. The
mixdown already sums by frame (`tests/unit/audio-mixdown.test.ts` covers summing, gain and overrun
clipping) — the *playback* path is the one that takes the first clip. Route playback through the
same mixdown function the exporter uses, which also removes a duplicated rule.

**RESOLVED — owner decision: `mix`.** Preview plays all overlapping clips using the same gains and
muting the export uses, so the two paths cannot disagree about what the composition sounds like.

The register's own prescription was followed: playback no longer has a rule of its own. The
per-clip gain staging and the limiter live in `audio-mixdown.ts`, and `audio-playback.ts` calls it
rather than re-deriving it, which is what removes the duplicated rule rather than merely correcting
one copy of it.

**Verified:** `tests/unit/audio-playback.test.ts` (23), `tests/unit/audio-preview-export-parity.test.ts`
(8 — the test that holds the two paths together, so a future divergence fails here rather than in a
listener's ear), and `tests/unit/audio-mixdown.test.ts`.

**A second, identical bug found while fixing this one:** `muted` was forwarded to the exporter and
**omitted** from the preview's `sync` payload, so a muted clip was silent on export and audible on
preview. Same class of defect — a divergence hiding in an argument list — found only because the
parity test was written to compare the two paths rather than to check each against a constant.

---

### H-7 · Audio analysis stops at 120 s while import allows 600 s

**Source:** `STAGE_9_AUDIO.md` §7.9. The grid holds its last value past the limit.
**Impact:** a 4-minute track has 2 minutes of correct reactivity and 2 minutes of frozen values —
which looks like a broken binding, not a limit.
**Fix:** either raise the analysis limit (a cost/time decision) or make the panel state the cut-off
**at the point of binding**, not only in the report.

---

### H-8 · Analysis is one grid per *asset*, so two clips of the same asset share settings

**Source:** `STAGE_9_AUDIO.md` §7.2. Bindings name an asset, not a clip.
**Impact:** trimming or re-analysing one clip silently changes the other.
**Fix:** key the grid by `(assetId, settingsHash)`; the panel already knows the settings.

---

### H-9 · No antialiasing anywhere in the renderer

**Source:** `STAGE2_CLOSURE_REPORT.md` §9. Neither the GPU pipeline (no MSAA) nor the CPU reference
has it. Edges are hard in both, so comparisons are exact — a virtue for testing, a defect for
output.
**Impact:** exported stills have jagged edges. This is visible in the export evidence: a rotated
rectangle's edge produces 8 differing pixels in the tiled comparison for exactly this reason.
**Fix:** MSAA on the GPU pipeline, and a coverage-model decision in `render-ref` so the reference
stays honest (`subset.ts` already records that adding MSAA forces this decision).
**Do not** treat the current exactness as evidence of quality — the Stage 2 remediation report says
this explicitly and it is right.

---

### H-10 · No depth-aware compositing for 3D

**Source:** `STAGE_10_3D_UNIVERSE.md` §6.1. The 3D result reaches the compositor as flat RGBA, so 2D
layers cannot interleave with 3D geometry by depth.
**Impact:** a 2D layer can only be entirely in front of or behind a 3D scene — never between two 3D
objects.
**Fix:** P3a proved a depth texture can be attached and read back; the compositor needs a
depth-aware blend path. Substantial; correctly deferred, and correctly *not claimed*.

---

### H-11 · A second `GPUDevice` exists (main-thread 3D viewport)

**Source:** `STAGE_10_3D_UNIVERSE.md` §6.3, ADR-0005 §4. `GPUDevice` cannot cross threads, so the
3D viewport creates its own; `@mf/gpu` owns both.
**Impact:** two limit sets, two loss events, no joint memory accounting. A device lost in one does
not inform the other.
**Fix:** none that is small. Recorded so that "one device" claims are read as "one owner, two
devices". Any memory budget work must account for both.

---

### H-12 · `@mf/gpu` has no production particle compute kernel

**Source:** `STAGE_8_SIMULATION.md` §4.3. Parity was measured with a standalone fixture kernel; the
production path is CPU-only.
**Impact:** particles are CPU-simulated at every frame in the app. The budget controls
(`particleBudget('draft'|'preview')`) bound it, but there is no GPU acceleration.
**Fix:** wire the fixture kernel into `@mf/gpu`'s dispatch path and record parity against the CPU
snapshots that already exist as tests.

### H-13 · Effect coverage differs between GPU and CPU reference

**File:** `packages/platform/gpu/src/executor.ts:1028-1035`
**Symptom:** directional blur and drop shadow are not implemented as shaders; the GPU path **throws**
with `Effect "..." is not implemented on the GPU path; the CPU reference supports it.`
**Impact:** this is honest (it fails rather than lying) but it means a composition using those
effects renders in the reference and fails in the app. Since the *app* is the GPU path, a user
selecting drop shadow gets an error, not an effect.
**Fix:** implement the two missing shaders, then add them to `EFFECT_CATALOGUE`.

> **Correction (2026-11-02, Correction Stage 2).** This entry previously ended "until then, disable
> those effects in the UI with the reason (currently they are selectable)". **That was false.**
> `EFFECT_CATALOGUE` (`stage4Commands.ts:103–148`) contains exactly **four** types — gaussian blur,
> brightness/contrast, hue/saturation and levels. `directional-blur` and `drop-shadow` are not in it,
> and `Stage4Panel` builds its add-effect buttons from that array, so **there is no control that can
> select either one.** The standing rule "no control may look functional while doing nothing" is
> therefore met here, and has been since Stage 4.
>
> The mistake was reading the IR's supported-type union as the UI's catalogue. Recorded rather than
> silently edited because it changed a *severity judgement*: the UI half of this defect never
> existed, and the remaining work is purely "write two shaders and register them".

## 3. MEDIUM — friction, inconsistency, latent risk

| ID | Defect | Where | Fix |
| --- | --- | --- | --- |
| M-1 | ~~No drag-to-scrub or arrow-key increment on numeric fields~~ **(FIXED — Correction Stage 2)** | Inspector, all panels | `NumberField` in `@mf/ui` is mounted on all six transform fields: scrub with a 3 px dead zone, `↑`/`↓` ±1, `Shift` ×10, `Alt` ×0.1, and **exactly one undo entry per completed drag** (`number-field.spec.ts` 5/5) |
| M-2 | ~~Bottom dock has no resize handle~~ **(FIXED — Correction Stage 2)** | `Workspace.module.css` | A fourth `Splitter` writes `--bottom-h`; all four handles are now genuinely hittable at `1×932` (they were `1×0` before, present in the DOM and impossible to hit) |
| M-3 | ~~Focus order crosses docks in DOM order~~ **(FIXED — Correction Stage 2, after being reported fixed and not being)** | `App.tsx` region order | The bottom dock's subtree was moved ahead of the right dock's in `App.tsx`; CSS placement was already correct, the **DOM** was not. `layout-contracts.spec.ts` now reads the assembled page, asserts no positive `tabindex`, and requires the first focusable per dock to run **rail → left → centre → bottom → right** |
| M-4 | ~~Layer rows have no type icon, no inline visibility toggle, no colour~~ **(FIXED — Correction Stage 2)** | `LayersPanel.tsx` | Kind glyph on the same 16-unit grid as every other icon, `--mf-kind-*` colour shared with the inspector's identity row, inline visibility button, and distinct hover / selected / **focus-visible** states |
| M-5 | ~~Status bar says `Frame 0`, timeline says `0 / 299`~~ **(FIXED)** | `StatusBar.tsx` | Both report the **last** frame (`duration − 1`), so the number a user checks in one place is the number beside it |
| M-6 | ~~Notices float over the timeline, unbounded stacking~~ **(FIXED — by construction)** | `App.tsx` notice slot | The store holds **one** `notice`, not an array, so stacking is impossible rather than capped; it is anchored inside the centre column, so it can cover neither the inspector nor the timeline. `pointer-events: none` on the container keeps the panel beneath it clickable |
| M-7 | No autosave conflict handling — two tabs overwrite each other | Stage 1 limitation, still true; no `BroadcastChannel` anywhere | Lock or merge via `BroadcastChannel`; at minimum warn on focus |
| M-8 | Terrain: a missing font renders nothing but is *named* | `useFontLibrary` limitation | Correct behaviour; the limit is that the fallback is not drawn — record only |
| M-9 | Text shaping: complex scripts handled by the bundled shaper only | `STAGE_7_REPORT` | Extend the font set; state per-script support |
| M-10 | ~~No test that a crash recovers~~ **(PARTLY FIXED — the recovery test exists)** · the multi-tab guard is still absent, and is tracked as **M-7** | `project-store/session.ts` | **The crash-recovery test exists** in `persistence.spec.ts`: it autosaves two layers, `page.reload()`s without saving, reopens the project, asserts the banner names **2 layers**, restores, and asserts the restored document is **dirty** — plus a second test proving *declining* keeps the saved version and the offer does not return. That is the requirement, met. What remains is M-7 |
| M-11 | Sequence export delivers N staggered downloads, no ZIP | `useExport.ts` | Documented decision; a ZIP writer would hide that it is a directory of files |
| M-12 | Sequence export holds delivered files in memory for the session | `onFile` sink | Move to OPFS writes — the sink exists for exactly this |
| M-13 | ~~Mixdown resamples nearest-neighbour~~ **(FIXED — Correction Stage 2)** | `audio-mixdown.ts` `sampleChannel` | **Fixed with linear interpolation.** The old code *argued for* nearest-neighbour on the grounds that unfiltered linear "is not obviously better" — that reasoning was wrong: nearest is a zero-order hold with up to half a sample of timing error on **every** output regardless of ratio. Linear bounds it at a quarter sample for one multiply-add. The remaining, much smaller limitation (not band-limited) is now stated in the code. Mutation-verified: a ramp mixed 44.1→48 kHz yields **1 081** fractional outputs with the fix and **0** with the old line restored, and `audio-mixdown.test.ts` asserts the former |
| M-14 | Export competes with preview for one device | Design consequence of P5/Model B | Honest trade; document the responsiveness cost |
| M-15 | 3D viewport re-renders the whole scene every frame; no dirty-region or on-demand rendering | `STAGE_10` §6.8 | On-demand render keyed by document signature (the 2D preview loop already does this) |
| M-16 | 3D textures are CPU-uploaded from IR pixels, cost unmeasured | `STAGE_10` §6.7 | Measure before optimising |
| M-17 *(found and fixed in Correction Stage 2)* | **A debug probe was left in the export hot path.** `render.worker.ts` emitted a `PROBEW` `console.warn` on **every** rasterised frame of every export, serialising the plan's pass list and the image-issue array into the string. Worker `console.warn` is dropped by the browser, so it was invisible in normal use — it cost work and produced nothing | `apps/motionforge/src/workers/render.worker.ts:302` | **Removed.** Found by a repo-wide sweep for debug markers, not by any test: no test can see it, because the output never reaches the page console. Recorded so the sweep is repeated before a release |

---

## 4. LOW — polish and documentation debt

| ID | Problem | Fix |
| --- | --- | --- |
| L-1 | ~~`README.md` is stale by nine stages~~ **(FIXED — Correction Stage 2)**. It claimed 1 327 unit / 117 e2e when the tree had 1 378 / 145, and its status line still said "under correction". | Counts corrected and the status line updated. **The underlying nit is not fixed**: the numbers are still typed into prose, so they will drift again. Deriving them from the gate scripts is the durable fix, and it is still open |
| L-2 | `docs/ARCHITECTURE.md:3` says "Stage 1 implemented and verified; Stage 2 …" — also stale | Same fix |
| L-3 | Stage reports use two different directory conventions (`docs/STAGE5_REPORT.md` vs `docs/stage-reports/STAGE_8_SIMULATION.md`) | Consolidate into `docs/stage-reports/` |
| L-4 | Two stage-numbering systems coexist: the wave plan (Wave 0–12) and the stage plan (Stage 1–12). They do not map 1:1 (Wave 0 is prototypes, Stages 1–11 are built). | One numbering; state the mapping table |
| L-5 | `.skills/` guidance is referenced by the README as living in the parent directory — it is outside the repository and not versioned with it | Vendor a provenance copy or remove the reference |
| L-6 | ~~`zzshot.png` (100 KB) sits in the repo root~~ **(FIXED — Correction Stage 2)** — an unreferenced 1280×720 leftover, confirmed to have no reference anywhere in the tree | Moved to `docs/evidence/legacy/zzshot-1280x720.png` rather than deleted: it is 100 KB of evidence of *something* and costs nothing to keep out of the root |
| L-7 | `test-results/` and `tmp/` are not in `.gitignore` (no `.git` exists, so this is latent) | Add before any VCS init |
| L-8 | `pnpm-lock.yaml` exists but the project runs on `npx`/`npm` in practice (all scripts use `npx`) | Pick one; the README says `corepack pnpm`, the gate scripts say `npx` |

---

## 5. Fixed defects — kept because each one is now a rule the project depends on

### F-1 · Video export hang at 100% (Stage 11)

`verifyVideo` awaited one promise per decoded frame; `VideoDecoder` may hold frames until flushed;
nothing flushed. One run in three hung with no file, no failure, no cancellation. Fixed with flush +
submit-then-flush-then-collect + a 5 s per-frame deadline + a 20 s drain timeout + 4 regression tests
and a gate claim. **Full write-up: `STAGE_11_EXPORT_ENGINE.md` §4.8.** The generalisable rule: *a
verification step must never be able to make a job unkillable.*

### F-2 · Tiled export 53/255 too bright on every pixel, with all tests green (Stage 11)

`linearToSrgb` applied to an already-encoded readback. The seam check compared the path with itself,
so it reported `identical` while looking at a brightened image. Fixed by removing the conversion and
by comparing against `@mf/render-ref` — an independent CPU implementation. **Rule: a test that shares
code with the thing it checks cannot find a systematic error.**

### F-3 · A whole tile displaced by one pixel passed the seam check (Stage 11)

The classifier required differences on both sides of a boundary; an inward-shifted tile differs on
one side at each edge. Fixed with `seamDensity = differing / longestBoundary` and controls in both
directions. **Rule: a classifier needs a control in each direction.**

### F-4 · `peakAlive` measured bytes-ever-allocated, not peak live (Stage 11)

Tracker records were never released. Fixed in `finally`; 4K peak is now 25.3% of a full frame.
**Rule: a memory measurement that never releases is measuring the test, not the code.**

### F-5 · "Video + audio" produced a silent video (Stage 11)

`withAudio` was accepted and dropped. Fixed by passing `audioCodec` and by failing a job whose bed
cannot be produced. **Rule: a requested capability that cannot be delivered is a failure, not a
default.**

### F-6 · Save offered bytes that were never stored (Stage 11)

`addArtifact` is metadata only; nothing filled the byte sink. Fixed with `deliverFile` as a separate
channel. **Rule: metadata and payload are different lifetimes — keep them in different structures.**

### F-7 · Two controls sharing an accessible name (Stage 11)

Resolved by renaming the rail entry to "Export panel". **Rule: this is now the precedent — resolve an
accessible-name collision by renaming, never by positional selection in a test.**

### F-8 · A rail control silently shadowed an existing one and broke two earlier stages' suites (Stage 11)

The Stage 5 and Stage 7 suites began clicking the new button. Found only by running the *full* suite,
not the new file. **Rule: adding a control is a change to every earlier test that selects by name.**

### F-9 · `linearToSrgb` / gradient / colour-space defects in earlier stages

See `docs/specs/color-management.md` for the once-only rule and the mechanism that enforces it.

---

### F-10 · 3-D content reached no exported file (was C-3) — fixed in Correction Stage 1

**Symptom:** a composition with a 3-D layer exported a 1920×1080 PNG containing **one colour** across
2 073 600 pixels and reported `Done — 353 ms`.

**Root cause, four layers deep.** (1) Evaluation resolved the `scene3d` node with `rendered: null` and
compiled a plan with no 3-D pass. (2) The export frame source had no way to render 3-D before
compiling, since 3-D needs a main-thread renderer. (3) `readTarget` in `threeRenderer.ts` read
`renderTarget.textures[0]`, a **three wrapper object rather than a `GPUTexture`**, so the handoff
failed four frames down as `Failed to convert value to 'GPUTexture'`. (4) `runStill` never reported
`frame.skipped`, so the failure could not reach the user even once it was detected.

**Fix.** A `prepare(frame, index)` hook on the frame source permitting a second evaluation after the
caller has rendered 3-D from the first pass's IR; `export-runtime.ts` implements it; `readTarget` uses
an `ownedTextures` map recorded at attach time; `runStill` reports skips.

**Verification.** `tests/e2e/export-3d.spec.ts`, 2 tests. `Done — 803 ms`, 42.1 kB, **4 distinct
colours**, **84 100 cube pixels**. Composited with a 2-D rect: **5 colours** including 9 600 px of the
rect — so 3-D composites rather than replaces. **Mutation-verified:** disabling the 3-D pass makes both
tests fail with `Received: 1`.

---

### F-11 · The 3-D viewport never drew anything (new)

**Symptom:** the 3-D panel showed a CSS grid and the status line `Ready.` in every build.

**Root cause:** `Viewport3D.tsx` — 469 lines including a `ResizeObserver`, orbit controls, a gizmo and a
status line — contained **zero draw calls**. `renderLayers` had no call site anywhere in the repository.

**Fix:** a rAF draw loop that evaluates the frame, renders via `Scene3DRuntime.renderLayers` at the
canvas's own buffer size, and blits with `putImageData`, with an explicit draw-state
(`empty` / `drawn` / `unavailable`) so the caption cannot say `Ready` over an undrawn canvas.

**Verification.** `tests/e2e/viewport3d-draw.spec.ts`, 2 tests, checking the canvas's **own pixel
data** rather than a state string. Measured on a 400 406 px canvas: 381 500 background, **18 906 px of
cube** across 3 face shades. **Mutation-verified.**

---

### F-12 · `Scene3D.background` was discarded on every render path (new)

**Symptom:** a document with an opaque `[0,0,0,1]` scene background produced alpha 0 in **381 500 of
400 406** pixels.

**Root cause:** `graph.ts` sets `scene.background = null` with the comment *"cleared via the renderer's
clear colour, so alpha survives"* — and **nothing ever set that clear colour**. A document property
with a schema default and a UI control was dropped silently on every render.

**Fix:** `Scene3DRendererLike` gains optional `setClearColor`; `renderScene` applies `ir.background`,
converting linear-light without a second transfer.

**Verification.** A **seventh golden scene** with an opaque, deliberately non-default background
(`[0.18, 0.42, 0.66, 1]`) asserting coverage > 0.99. **Mutation-verified.**

**Why six golden scenes missed it:** every one was built by a factory defaulting `background` to
`[0,0,0,0]` — the single value indistinguishable from a target that was never cleared. The evidence
base shared one blind spot, and it was the blind spot that hid the defect.

---

## 6. Environmental constraints that look like bugs

These are not defects and cannot be fixed by code. They are listed because anyone reproducing this
work will hit them and conclude the code is broken.

| Constraint | Consequence | What to do |
| --- | --- | --- |
| **SwiftShader only** — no hardware GPU in the build environment | every timing is software; p50 101.7 ms at 720p for the 3D frame path. No performance claim is legitimate. | Re-measure on hardware before any perf statement |
| **No H.264 / AAC encoder** in this Chromium build | no MP4 path can be verified, so none is written | The panel names the absence; do not "add MP4 support" without a browser that has it |
| **No Opus decoder** (encoder exists) | A/V sync is verified at container level only — not sample-accurate | Stated in the check's own docs; needs a decoder to go further |
| **Headless audio** — Web Audio calls are instrumented, nothing is heard | audible output on real hardware is unverified | A suspended-context silence bug would show as `ctx.state === 'suspended'` |
| **Real device loss cannot be induced** | recovery is unit-tested through injected events only | Do not claim hardware-reset recovery |
| **`reuseExistingServer: !CI`** with a built bundle on `:4173` | a stale `vite preview` serves old code and makes correct edits look broken | Kill the preview and rebuild before every e2e run |
| **`pkill -f "vite preview"` kills its own shell** (the pattern matches the `pkill` command line) | command exits −1 with empty output | Use `pkill -f "vite previe[w]"` |
| **Playwright `getByText` inside a collapsed `<details>` is "hidden"** | assertion fails on content that exists | Click the summary first |
| **Firefox and WebKit are untested** — `playwright.config.ts` has no `projects` array | the compatibility requirement is Chrome-only in practice | Add browser projects, or state Chromium-only |
| **Back-to-back e2e → GPU runs on this sandbox can collide** | one GPU run took 11.6 min against a 1.7 min baseline and produced a single failure; re-run alone, 64/64 in 1.7 min | Kill any preview server and wait before starting the next suite. A slow suite is the signal, not the failure |
| **No `axe` dependency** | the brief's automated accessibility category is unrun | Add `@axe-core/playwright`; the token-pair test covers contrast only |
| **One unresolved e2e flake, observed once in 5 full runs** | `particle-layer.spec.ts:139` (force-field add/edit/remove, a pure document-state test) failed once in a full 121-test run and then passed 5/5 in isolation and 3/3 in full runs | Not diagnosed. It touches no GPU path and no code changed in Correction Stage 2 near it, so the likeliest reading is contention on the shared preview server. **Recorded rather than dismissed** — a flake that is never written down becomes a legend. If it recurs, capture the trace before re-running |

---

## 7. Prioritised fix order

If the next block of work were purely defect repair, this is the order and the reasoning:

*(Revised 2026-11-02 after Correction Stage 1. Completed items are struck through rather than
deleted, so the order still shows what was done and what it cost.)*

| Order | Item | Effort | State |
| --- | --- | --- | --- |
| ~~1~~ | ~~**C-3 step 1** — 3D layers reported as skipped in export~~ | ~~1 h~~ | **DONE** — and superseded: 3-D now *renders* into export rather than being reported as missing. |
| **1** | **H-6 — audio.** Preview plays one clip, export mixes all. | 1 day | **Release blocker.** The single wrong-output defect remaining. Needs decision D-5. |
| **2** | **C-5 (new)** — surface `stats.imageIssues` in the export report | ½ day | Last silent-omission channel. Plumbing already exists for `skipped`. |
| **3** | **C-6 (new)** — root-cause the panel→export hang | ? | Blocks the 2-D preview fix (CS1-7) and the "edit 3-D then export" workflow. Unknown cost until diagnosed. |
| **4** | **C-1** — delete the hardcoded zoom | 4 lines | Two numbers on screen disagree; one is a lie. |
| **5** | **H-3** — contrast tokens + pair test | 2 h | 25 dark / 10 light failures, one token, plus a guard. **Worth +10 on the visual score.** |
| **6** | **H-1** — node-graph overlap | 10 lines | First thing a new user sees in the bottom right. |
| **7** | **H-2** — bottom dock clipping | 30 min | Content is currently unreadable and unreachable. |
| **8** | **C-4** — filter the right dock by selection kind | 1 day | The single biggest usability gain available. |
| **9** | **H-4** — drawer below 960 px | 60 lines | Removes a hard "no inspector" cliff. |
| **10** | **H-8** — grid per (asset, settings) | ½ day | Analysis settings leak between clips of the same asset. |
| **11** | **M-10** — crash-recovery test | ½ day | Autosave exists but is unproven end to end. Needs decision D-7. |
| **12** | **H-9** — MSAA + reference coverage decision | 2 days | Genuine output-quality gap; needs a decision, not just code. |
| ~~13~~ | ~~**C-3 step 2** — 3D in export~~ | ~~1 day~~ | **DONE** (F-10). |
| ~~14~~ | ~~**L-1..L-8** — documentation and repo hygiene~~ | ~~2 h~~ | **PARTLY DONE** — `README.md` and `ARCHITECTURE.md` status/package claims corrected 2026-11-02; `ARCHITECTURE.md`'s subsystem narrative is still Stage 2. |
| **13 (new)** | **CS1-7** — composite 3-D into the 2-D preview | 1 day *after* C-6 | Currently blocked. The viewport states the omission, so this is an improvement, not a lie. |

**Reading the order:** items 1–3 are the ones that produce *wrong output the author cannot see or
hear*. Everything below them is quality or friction. That distinction is the reason this list is
ordered the way it is rather than by effort.

---

## 8. How to verify any fix in this register

```bash
npx tsc -p tsconfig.check.json --noEmit          # types
npx vitest run                                    # 1350 unit, 64 files
npx vite build --config apps/motionforge/vite.config.ts   # e2e now rebuilds itself
npx playwright test --config playwright.config.ts # 121 e2e, 19 files
npx playwright test --config playwright.gpu.config.ts     # 64 gpu, 10 files
node tools/s11-gate.mjs                           # 22 gate checks
```

**A fix is not done until the defect has a test that fails without it.** Every item in §5 was closed
that way, and the two defects that took longest to find (§5.1, §5.2) were both found *after* a green
full run — by running the suites a second time, and by comparing against an independent
implementation. Neither was found by reading the code.

> ### Correction Stage 3 — the viewport draw-scale defect (U-13, High)
>
> | Register ID | Change | New state |
> |---|---|---|
> | **U-13** *(new, High)* — the composition was drawn into the top-left corner of the canvas | **FIXED.** The closing composite samples its source target full-frame. The shader mapped destination pixels to source pixels **1:1** and bounded the read by the source's own dimensions, so a canvas smaller than the composition sampled only the top-left corner of the 1920×1080 frame. The sample's card sits at (960, 540) and vanished at every zoom below 100 %. Measured: **0** lit pixels at 33 % and 67 %, **9 612** at 100 % — 100 % being the only zoom at which canvas size equals composition size, which is why it survived every earlier check. Fixed by giving the composite an explicit source-pixels-per-destination-pixel factor computed from the surface it actually writes. Mutation-verified: forcing the factor to 1 returns 0 lit pixels at 33 %. | **fixed, test held** |
>
> **How this was missed, recorded because the method matters more than the bug.** Three separate measurement errors each produced a confident wrong answer before the real one:
>
> 1. The GPU fixture's `pixels` field holds **seven sampled probe points**, not the frame. Counting "painted pixels" in it reported `1 painted pixel` for a fully-rendered scene. The whole-frame statistic (`differentFromBackground`) now exists because of it: the sample measures **202 792** on the GPU and **202 792** on the CPU reference — an exact match that proved the executor was never at fault.
> 2. A "non-black" threshold of 30 counted the composition's own background (`0D0D0F`) as ink, making a blank frame score 225 704 of 225 704.
> 3. Counting "bright" pixels in a screenshot measured the **editor chrome** around the artboard, not the artboard.
>
> The lesson is the same in all three: a pixel claim must name the region it measured, and a fixture must expose a whole-frame statistic or the test cannot see extent.

> ### Correction Stage 3 — R.2 effect parity (H-13)
>
> | Register ID | Change | New state |
> |---|---|---|
> | **H-13** — `directional-blur` and `drop-shadow` render on the CPU but not on the GPU | **FIXED.** Two new WGSL shaders (`DIRECTIONAL_BLUR_WGSL`, `DROP_SHADOW_WGSL`), two dispatch branches ahead of the separable-blur path, and both effects added to `EFFECT_CATALOGUE` so the controls finally exist. Mutation-verified: disabling the dispatch branch makes both tests time out at `data-render-status`, because the executor refuses an effect it has no shader for — it never silently no-ops. | **§1, R.2 — fixed** |
>
> **Both effects match the CPU reference by construction, not by tolerance:**
>
> - `directional-blur` uses `directionalBlurSamples(length)` and a centred span of `−length/2 … +length/2` with **nearest** sampling, which is the reference's `directionalBlur` loop restated in WGSL. No interpolation was introduced, because interpolation would make the two paths differ by a resampling error that no tolerance could justify.
> - `drop-shadow` builds its kernel with `gaussianKernel(radius / 3, maxBlurRadius)` — the reference's exact call, including the sigma convention — reads the silhouette from **alpha** rather than from blurred colour (a green object must cast a grey shadow), and composites `source over shadow` in premultiplied space.
>
> **A test that could not fail, found and fixed.** The first version of `effect-parity.spec.ts` counted "lit" pixels. Both effects passed it *unchanged* while working correctly: a directional blur softens an edge without moving pixels across a brightness threshold, and a drop shadow is dark, so it adds no lit pixels at all. The assertion is now a per-pixel FNV-1a checksum of the canvas plus an ink count for the failure message. A metric that cannot see a change is not evidence that there was none.

> ### Correction Stage 3 — H-9 (MSAA) and the composite-scale regression it exposed
>
> | Register ID | Change | New state |
> |---|---|---|
> | **H-9** — no antialiasing anywhere in the renderer | **BLOCKED BY ENVIRONMENT.** The CPU reference side was built and worked; the GPU side **cannot be verified on this backend**. See the probe evidence below. All MSAA code was reverted rather than shipped unverified. | **blocked — environment** |
> | **NEW · composite sampled `place.zw` as a size, not a scale** | **FIXED.** Introduced by the H-9 revert itself (a stale `pipeline.ts` backup was restored over the R.2 uniform contract) and caught by the parity suite. See below. | **fixed, mutation-verified** |
>
> #### H-9: why it cannot be closed here
>
> SwiftShader accepts `sampleCount: 4` and resolves a **fully covered** draw correctly, so the resolve machinery exists. It does **not** average **partial** coverage:
>
> - **P57** — 4× MSAA target, one triangle that `discard`s everything on one side of a diagonal, so the covered pixels are half covered. `storeOp: 'discard'` and `'store'` both produce a resolved frame holding exactly **2 distinct colours** (`0,0,255` / `255,0,0`). A correct 4× resolve must produce a third, halfway colour on the diagonal. It does not.
> - **P54** — the same setup with a **full-coverage** draw resolves to the expected `0,0,255,255`. So the defect is specifically sub-sample averaging, below the shader.
> - **P53** — distinct colours per side, GPU vs CPU reference, on curved fills: `polygon` **gpu 2 / ref 5**, `ellipse` **gpu 2 / ref 5**, `closed path` **gpu 2 / ref 5**. The GPU produced no intermediate coverage at all.
>
> A GPU↔CPU edge-parity test therefore **cannot pass on this backend**, and widening the tolerance to make it pass is forbidden by the work order — the hard edge *is* the defect. The CPU reference antialiasing was written, measured (**rotated card `distinct=2` → `distinct=17`**) and then reverted with the rest, so nothing unverified ships.
>
> **Consequence, stated plainly:** H-9 remains open. Exported stills still have hard edges. Closing it needs hardware-backed WebGPU to verify against, not more code.
>
> #### The regression the revert introduced, and the real defect underneath it
>
> Restoring a pre-R.2 `pipeline.ts` backup silently reverted `COMPOSITE_WGSL` to the version that treats `place.zw` as the source's **size**. The executor had kept the R.2 contract, which writes a **scale** (source pixels per destination pixel). The two numbers coincide only at 1:1.
>
> The symptom was precise and was misread twice: the GPU frame was `0,0,0,0` at **15 359 of 15 360 pixels**, and every case needing an offscreen target failed while both plain-rectangle cases — the only ones drawn straight to the surface with no intermediate — passed at delta 0. At 1:1 the shader's bounds test was `local.x < 1.0`, so exactly **one** destination pixel read the source and every other pixel returned the backdrop.
>
> Nothing reported an error: the shader compiles, the pipeline builds, the bindings validate, `execute` returns `ok: true`. It was found by forcing every offscreen target's clear colour to opaque magenta and counting the result — **1 pixel of magenta**, where a full-frame clear must paint 24 000. That measurement, not any code reading, is what identified it.
>
> **Fix:** sample by the scale the executor writes, `local = (px − place.xy) * place.zw`, and drop the size bound that the scale makes meaningless. Mutation-verified: restoring the size interpretation reproduces **3 failed / 5 passed** with the identical `15 359/15 360` signature; restoring the fix returns **8 passed**.
>
> **All 23 reference-comparison cases now agree**, 18 of them at a max channel delta of **0**; `line stroke` stays at its declared 242 exclusion and the two blur cases at delta 1.

> ### Correction Stage 3 — H-7 and H-8 as shipped: a silent no-op that all three suites missed
>
> | Register ID | Change | New state |
> |---|---|---|
> | **H-8** — analysis is one grid per *asset*, so two clips of one asset share settings | **FIXED, then found to have introduced a worse defect — now FIXED again.** | **fixed, mutation-verified** |
> | **H-7** — analysis stops at 120 s while import allows 600 s | **FIXED** (analysis limit raised to the import limit). One e2e test still asserted the old limit and was corrected. | **fixed** |
>
> **H-8 was fixed in the grid cache and left half-fixed in the lookup.** `rebuildGrids` correctly began keying every grid by `gridKeyFor(assetId, analysis)` → `"assetId#fft/hop/bands/min/max"`, and the panel correctly resolved bindings through that key. But `bindingOverrides` — the function that actually feeds the renderer — still did `grids.get(binding.feature.audioAssetId)`. No such key exists, so **every binding missed, reported `no-grid`, and was skipped**.
>
> This is precisely the class the work order forbids: **a control that looks functional while doing nothing.** The binding stayed in the document, the analysis panel showed a grid and its controls kept responding, undo/redo worked, and the picture was unaffected. Three suites were green on it — unit tests exercised `bindingOverrides` with a hand-built map keyed by bare `assetId`, which is the old shape and therefore never hit the bug; the e2e that would have caught it was the only one asserting a *pixel* consequence, and it failed, and had been treated as noise.
>
> **Fix:** a `gridFor(feature)` resolver applying one rule in one place — `analysisKey` if the binding recorded one, else any grid for the asset (bare key first, then `assetId#…`), so a caller with the older asset-keyed map still works. The `AudioFeatureRef.analysisKey` field already existed for this; it was simply never read on the render path.
>
> **Evidence.** Before: `boundQuiet = 74` against `unboundQuiet = 74` — identical, so the binding had no effect. After: the quiet frame is measurably dimmer than its own unbound baseline. Mutation-verified twice over: reverting the lookup to the bare asset id returns **3 failed / 13 passed** in `audio-layer.spec.ts` and **2 failed / 28 passed** in the new unit tests.
>
> **H-7's test was asserting the bug that was fixed.** Raising `maxAnalysisSeconds` from 120 s to 600 s means a 150 s file is analysed to 149.99 s of 150 s and correctly reports **no** truncation — but the e2e test still required the warning to say `first 120.0s`. It now imports the **longest file the importer accepts** (600 s) and requires that none of it is missing: the same boundary, asserted from the correct side. With the shipped limits (`maxAudioSeconds` == `maxAnalysisSeconds` == 600) no importable file can reach the truncation warning at all, so it is retained as a guard rather than exercised; that is recorded here instead of being faked in a test.

## Correction Stage 3 — H-12 deferred by owner decision

**H-12: DEFERRED-BY-DECISION, NOT FIXED.** Owner explicitly selected “Defer H-12; retain CPU simulation” on 2026-11-03. Decision: [ADR-0007](../adr/ADR-0007-particle-compute-deferral.md).

General f32 experiment failed six exact-position scenarios. Controlled 256-record one-step probe: 1/60 gives 5 CPU/GPU mismatches, 0 GPU/separate-f32 mismatches; 1/64 gives 0 CPU/GPU mismatches. CPU reference and zero position tolerance unchanged. Experiment removed from production GPU package/export and retained under gpu-fixtures. CPU remains the app path. No score uplift claimed.

Comparator and preflight fixes mutation-verified (8 and 6 failing cases respectively); full units 1425 passed before relocation. These validate experimental tooling, not H-12 feature completion. Raw evidence and remaining requirements: `docs/evidence/stage3/H12_WIP.md`.

## Correction Stage 3 — H-10 capability gate; ordinary 3D depth prerequisite repaired

**H-10 remains OPEN.** Fragment partition capability proved on the production Three bridge with real GPU readback, but no authored 2D depth-placement path exists yet. Evidence: `docs/evidence/stage3/H10_CAPABILITY.md`.

Prerequisite defect FIXED + mutation-verified: the bridge disabled depthBuffer despite requesting depth, registered a Three wrapper instead of native depth, and the runtime requested depth only for shadows. Forced far-last submission rendered 4096 blue pixels instead of 3072 blue + 1024 red. Native depth32float registration + depth enabled restored the expected counts; depth-disable mutation failed the depth-order test. Resource reservation now counts RGBA8 + depth32float; bridge attachment release precedes color destruction. Ownership/accounting mutation failed all 4 target-ownership tests.

Partition evidence: far blue 4096, near red 1024/transparent 3072; single straddling mesh splits 2048/2048; clipping-disable mutation failed 3 tests. Full verify passed (1429 unit tests), GPU 70 actual passes + 6 expected H-12 failures, E2E 156 passed. No H-10 score improvement claimed.

## Correction Stage 3 — H-10 FIXED in supported authored-insertion scope

Supersedes the capability-only OPEN entry above. A persisted screen-aligned depth placement now reaches production evaluation, 3D partition rendering, GPU composition, selection-scoped inspector, undo/save/reload, preview and PNG export. Unsupported scene settings are visibly refused; restrictions are stated in the inspector. Evidence: `docs/evidence/stage3/H10_COMPLETION.md`.

Required measurement: 64×64 composition with 2D green layer between red near / blue far objects → red 1024 + green 3072; move plane in front without reordering layers → green 4096; exactly 1024 changed pixels. App preview at 128×128 → red 4096 + green 12288; downloaded PNG reproduces 64×64 counts. All six implemented blend modes match CPU blend oracle. Authored-placement mutation yields 7 failures / 1 pass.

Additional repaired defects: scene3d image isolation (half-alpha backdrop lost), scene3d frame signatures (same-frame edits suppressed), NumberField double Enter/blur commits (Undo appeared inert), runtime target-pin lifecycle, and partition leakage into 3D editing viewport. Each mutation verified; see completion evidence for exact counts.

Latest checks: 1439 unit tests, typecheck, layer lint/build; GPU 80 actual passes + 6 expected H-12 failures; 158 e2e passes. H-9 remains blocked and H-12 remains owner-deferred. This is NOT a final Stage 3 PASS declaration.

## Correction Stage 3 session-safety update — 2026-11-03

This update supersedes the earlier M-7 OPEN wording, including the M-10 cross-reference.

| ID | Current status | Correction and proof |
| --- | --- | --- |
| M-7 | **FIXED** | Native exclusive per-project Web Locks; guarded project/journal writes and deletion; persistent competing-tab warning. Sticky denial until reload, ownership until owning tab exits. 5 unit tests + real two-page shared-IDB browser test. Enforcement mutation: 2 unit failures, 1 browser failure. |
| S3-SAVE-RACE | **FIXED** (newly reproduced) | Async Save/Save As unconditionally replaced newer live state. Revision-aware adoption, journal serialization/draining, recheck after clear. 6 tests fail with old implementation, pass restored. |
| S3-COPY-REF | **FIXED** (newly reproduced) | Save As/Duplicate reissued composition IDs without remapping nesting edges. Graph-wide ID remap; valid source/copies and reopened duplicate verified. 2 tests fail with old implementation, pass restored. |

Detailed scope, limitations, fixture corrections and raw evidence: `docs/evidence/stage3/SESSION_SAFETY_COMPLETION.md`. Final verify: 1452 unit tests; browser: 159 passes. These fixes do not close H-9, implement deferred H-12, or establish definitions for the interim U-2–U-5 placeholders.

## Final Correction Stage 3 amendment — 2026-11-03

This supersedes the earlier H-9 “blocked by environment” entry. That entry's P57 fragment-frequency discard probe did **not** measure geometric MSAA coverage; its conclusion was invalid. Corrected triangle coverage measures channel values **0,64,128,192,255** without validation errors.

| Item | Current outcome | Proof |
|---|---|---|
| H-9 | **FIXED**, production 2D compositor scope | Four-sample canonical coverage, analytic fills/masks, linear-light resolve, capability probe. Exact 4-case GPU/oracle agreement; real rotated UI PNG has 253 intermediate-colour pixels. Tiled 1080p has zero differing pixels/seam error. `H9_COMPLETION.md`. |
| H-11 | Decision closure **reconfirmed by owner** | Explicit “Confirm two-device design”, ADR-0005. |
| H-12 | CPU/GPU deferral **reconfirmed by owner** | Explicit “Confirm CPU / defer GPU”, ADR-0007. Never counted implemented. |
| U-2 | **FIXED**, definition approved under ADR-0008 | Project-scoped undo/redo and stale-gesture rejection; explicit demo replacement remains undoable. 3 final hook tests, real browser mutation, audio/demo regression suite. |
| U-3 | **FIXED**, ADR-0008 | Failed Save/Save As restarts autosave for the active dirty document after skipped debounce. 2 actual-journal tests fail when reverted. |
| U-4 | **FIXED**, ADR-0008 | Pool tracking records released on destruction; sample-count-aware accounting and scratch lifecycle. 2 unit failures when release is removed; GPU memory/tiling assertions pass. |
| U-5 | **CORRECTED**, ADR-0008 | Invalid MSAA diagnosis, ignored rotation fixture field, cancellation probe assumptions, undefined placeholders and score totals corrected. Rotation/score mutations fail. |

Final report: `CORRECTION_STAGE_3_REPORT.md`; row-derived self-audit: Functional **85.18**, Visual **94**. **1462 unit/integration/golden tests**, **85 actual GPU passes + 6 expected H-12 failures**, **161 browser passes in clean batches (90+71)**. Whole-suite failures encountered and corrected/rechecked remain in raw evidence. Pixel tolerances and particle snapshots unchanged. The broader S-6 video-layer High is still counted open; global release readiness is not implied by scoped Stage 3 completion.
