> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

# Stage 12 continuation — implementation, acceptance and fix-target accounting

**2026-11-04 · Baseline b0213b5 · Stage 12 NOT complete · Stage 13 not started.**

## Executive status

The owner-authorised order is: **finish Stage 12 → reopen video layers and GPU particles → complete partial features → implement other missing features**. ADR-0011 records this order and preserves exact GPU-particle parity. The later feature phases have **not started**, because Stage 12 still has an open accessibility verification gate.

**Eight of nine Stage 12 gates are verified within the declared environment; gate 5 remains partial.** The owner explicitly accepted the historical isolated software-GPU timeout as a monitored risk (ADR-0012). Its cause remains unknown; it is not described as fixed or counted toward the fix target.

The requested 20% target is **5 newly verified closures out of 24 unique outstanding starting issues**. This continuation closes **L-3, L-4 and L-8: 3/24 = 12.5%**, or three of the five required closures. **The 20% target is not yet met.** Ten demonstrated application defects/subproblems have fixes and killed mutants, but several belong to the same broad accessibility item. They are not counted as ten whole baseline-issue closures.

## Fresh verification on the changed application

| Check | Actual result |
|---|---|
| Unit/integration | **1,492 passed / 91 files** |
| Strict TypeScript, import boundaries, production build | Passed through pinned `corepack pnpm run verify` |
| Complete application inventory | **182 passed** in final batches **54 + 50 + 54 + 24** |
| GPU suite | **85 actual successes + 6 expected experiment failures**; runner reports 91 satisfied expectations |
| Production advisory audit | Zero production advisories; not a dev-toolchain audit |
| Runtime/UI mutation cases | **10/10 killed**, originals restored |
| Documentation/toolchain mutation cases | **3/3 killed**, originals restored |
| New text-spacing/focus scenarios | Six theme/viewport combinations: 1600×1000, 640×480, 320×256, dark and light |
| New numeric curve workflow | Values, interpolation, both tangent coordinates, grouped movement, collision/bounds refusal, undo/redo and canonical field reset verified |

Raw evidence: `../evidence/stage12/continuation/`. The original unanchored batch-1 argument `contrast.spec.ts` also matched four new non-text tests. That 58-pass run is retained as `e2e-batch1-pattern-overlap.log`, **not added to the accepted unique count**. Batch 1 was rerun with anchored exact paths and passed 54 tests. The final four logs cover 182 tests, matching the current inventory.

Software-WebGPU measurements remain software measurements. Particle tolerances/snapshots and pixel thresholds were not relaxed. The old 168-test/1,488-test reports describe checkpoint b0213b5, not this changed tree.

## Implemented application fixes

| ID | Problem demonstrated | Actual change | Red / green / mutation evidence |
|---|---|---|---|
| C12-01 | Curve keys and tangent handles had no tested numeric alternative to dragging | New **Key properties** panel uses the existing command bus, shared selection and NumberField. Select any track/key; edit frame/value/interpolation/tangents; select a track's keys and move them as one undoable operation. Refuse occupied/out-of-range destinations before editing | `key-properties-red.log`; `key-properties-reviewed-green.log`, `key-properties-undo.log`, final suite; `mutation-numeric-key-edit.log` |
| C12-02 | Moving a Bézier key left its absolute tangent frame coordinates behind | Existing `animCommands.moveKeys` translates both tangent frame coordinates by the same delta while preserving values and the original document | `tangent-move-red.log` → `tangent-move-green.log`; `mutation-tangent-translation.log` |
| C12-03 | Five transform curve colours failed 3:1 in light theme; worst **1.604:1** | Theme-specific curve tokens; unchanged dark hues, darker light hues; renderer artwork colours are not changed | `nontext-valid-red.log`, `nontext-contrast-red.json` → final `nontext-contrast.json`; `mutation-curve-contrast.log` |
| C12-04 | Image/number graph-port contrast was **2.527:1 / 2.315:1** on white | Separate theme tokens for image and numeric port graphics | `port-contrast-red.log` / red JSON → final JSON; `mutation-port-contrast.log` |
| C12-05 | Image/number wires were **2.421:1 / 2.218:1** on the light graph | Wire strokes use the same verified theme tokens; numeric dashes retained | `wire-contrast-red.log` / red JSON → final JSON; `mutation-wire-contrast.log` |
| C12-06 | Resize seams blended into adjacent surfaces, e.g. **1.197:1** | A dedicated resize-seam token passes 3:1 against all five tested dock surfaces in both themes; four splitters and layout persistence preserved | `seam-contrast-red.log` / red JSON → final JSON; `mutation-seam-contrast.log` |
| C12-07 | At 320×256, oversized bottom tracks made focusing drawers scroll the fixed File menu to **y = −150.5px** | Short-window dock height is bounded; the bottom dock and rail scroll internally; graph content remains scrollable | Original failing measurement, corrected actual drawer flow, `reflow-fixed-menu-green2.log`; disabling the short-window rule reproduces failure in `mutation-short-window.log` |
| C12-08 | Opening a menu did not focus its items, so advertised arrow-key navigation never reached the menu | Real item focus, enabled-item traversal, Home/End, Enter activation, Escape restoration and Tab exit | `menu-red.log` → `menu-full-green.log`; `mutation-menu-focus.log` |
| C12-09 | Menu positioning could exceed a 320px viewport (measured right edge **454.83px**) and be clipped by parent chrome | Portal-based popup, measured viewport placement, bounded internal scrolling and resize observation; outside clicks and actual actions retained | `menu-red.log` → `menu-full-green.log`; `mutation-menu-position.log` |
| C12-10 | Active menu shortcut opacity reduced light-theme contrast to **3.99:1** | Active shortcuts use full-opacity contrast text | `menu-axe-first.log` → final menu test; `mutation-menu-shortcut-contrast.log` |

These are scoped fixes, not a blanket WCAG certification. The continuation does not implement video decoding/layers, GPU particles, expression evaluation or beat detection.

## Accessibility evidence and limitations

- The existing seven-state/two-theme full-page axe tests remain enabled, without rule exclusions.
- The new populated-key scan retains a **target-size finding for dense timeline keys**. It is not falsely reported as an automatically clean scan. The test applies the explicit WCAG 2.5.8 **Equivalent** exception only to actual timeline key controls, measures the same-page selector at ≥24×24px, selects the precise flagged key and verifies shared selection. Other violations/targets fail. See `TARGET_SIZE_REVIEW.md` and the raw per-theme findings. No contrast/size threshold was lowered.
- Text-spacing tests apply the actual line-height 1.5, letter-spacing .12em, word-spacing .16em and paragraph spacing 2em overrides. They measure six transform fields, label bounds, actual hit-test visibility, menu bounds and focus restoration across both themes and three viewport sizes.
- A 320-CSS-pixel viewport is a **zoom-equivalent layout test**, not a claim that a physical browser's zoom control or a screen reader was manually exercised.
- The new numeric workflow provides real non-drag operations and undo/redo. It does not automatically establish every gesture alternative elsewhere in the product.

**Remaining gate-5 work:** finish the criterion review for remaining navigation/dragging operations (including canvas navigation, node positioning and pointer alternatives for workspace sizing), verify remaining narrow popup/panel combinations, and repair any demonstrated failure with corresponding regression/mutation evidence. Current source suggests these need review; this report does not invent completed alternatives or mark untested paths compliant. Stage 13 cannot be substituted for unfinished Stage 12 checks.

## Whole starting issues newly closed

### L-3 — report directory inconsistency: closed

Stage 1–7 report bodies and their numbered supplements now have one canonical home in `docs/stage-reports/`; Stage 8–11 already lived there. The retrospective is consolidated there too. Legacy top-level filenames are short forwarding documents, so existing links do not break. Relative Markdown links were rebased and original-content hashes recorded in `REPORT_INDEX.json`; historical claims are explicitly labelled historical rather than rewritten as current success. The dedicated live Stage 12 work directory is documented separately.

Observed red: `report-policy-red.log` (missing canonical index). Green: `documentation-tooling-green.log`. Removing the Stage 1 index record kills the directory test (`mutation-L3-directory.log`).

### L-4 — ambiguous Wave/Stage numbering: closed for active documentation

Active work now uses **Stage** numbers, with a canonical Stage 1–13 scope/index table and a separately prefixed Correction Stage namespace. Wave 0 is explicitly the historical prototype grouping; the obsolete Wave 12 fallback reference is superseded by ADR-0009. Other unavailable wave mappings are explicitly **unmapped and retired**, not invented. The first draft's Stage 3–6 labels were corrected against the original report bodies before closure: Stage 3 animation, Stage 4 composition, Stage 5 portability/recovery, Stage 6 executable graphs.

Observed red: missing numbering guide. Green: report-policy tests. Corrupting Stage 5's mapping kills the guard (`mutation-L4-numbering.log`). No claim of reconstructing an unavailable original wave plan is made.

### L-8 — inconsistent/unpinned verification invocations: closed for maintained tooling

The active Python mutation runners and Stage 8–11 gate executables use `corepack pnpm exec`, anchored by `packageManager: pnpm@9.15.9`. The root verify chain now uses pinned pnpm subcommands rather than mixing npm invocations. Playwright servers and README already use pinned commands. Historical reports retain their dated command transcripts; they are not current instructions.

Observed red: the toolchain guard finds actual unpinned executable invocations. Green: guard, syntax checks, actual Vitest **2.1.8** invocation and full verify. Restoring an unpinned Stage 11 command kills the guard (`mutation-L8-toolchain.log`). This does not claim every historical gate's obsolete acceptance assertions were rerun.

## Complete frozen target ledger

The denominator is immutable for this request, not recalculated to improve the percentage.

| Starting issue | Current disposition | Counts toward new fixes? |
|---|---|---|
| S12-A11Y | Partial; many demonstrated defects fixed, remaining gesture/state review open | No whole-issue closure yet |
| S12-REFLOW | Fixed demonstrated shell/menu defects; remaining popup/panel review open | No whole-issue closure yet |
| S12-V1 | Owner-accepted monitored risk, ADR-0012; cause unknown | **No: deferral is not a fix** |
| S12-INTERRUPTION | Bounded replacement runs succeeded; disappearance cause unknown | No |
| HIST-PARTICLE-FLAKE | Historical event retained; no reproduced cause | No |
| S-1 | Multiple-composition app authoring remains partial | No |
| S-4 | Missing-font fallback rendering remains partial | No |
| S-4a | Licence/embedding UI/policy remains partial | No |
| S-6 | Video-layer implementation authorised after Stage 12; still absent | No |
| A-2n | Modifier/expression pipeline absent | No |
| S-8a | Beat detection absent | No |
| S-22 | Full user-facing 3D animation authoring remains unverified/partial | No |
| S-26 | Universal allocation budgeting partial | No |
| M-12 | Encoded retention cap exists; streaming/OPFS remains absent | No |
| S-27 | Tested browser policy remains Chromium-only; broader support not verified | No |
| S-28 | Responsive desktop support, not full mobile product | No |
| G-6 | Cross-hardware determinism not verified | No |
| P-9 | Export verification remains declared-subset, not universal | No |
| M-11 | Sequence ZIP not implemented | No |
| M-14 | Preview/export resource trade remains | No |
| M-16 | Isolated hardware upload/readback cost unmeasured | No |
| L-3 | Canonical reports/forwards/index implemented and guarded | **Yes** |
| L-4 | Active numbering unambiguous; legacy mappings explicitly bounded | **Yes** |
| L-8 | Maintained executable tooling pinned and guarded | **Yes** |

GPU-particle implementation is also explicitly reopened by ADR-0011, but was an approved deferral rather than an outstanding row in the frozen starting 24-item table. It remains separately tracked and unimplemented; it is not silently added/removed to manipulate the denominator.

## Owner decisions and historical timeout review

ADR-0011 records implementation order and the clarified fix target. ADR-0012 records the owner's explicit **Accept as a monitored risk** choice. The historical trace was inspected in this continuation, not merely cited: reopen completed, the Layers click never resolved, the last captured image showed “Starting GPU…”, and the later screenshot request also failed to complete. Compressed DOM snapshots cannot establish a missing selector by string search. No root cause was invented from these observations.

The accepted risk is carried forward with recurrence diagnostics. It does not excuse a future reproduced hang, data loss, bad pixel result or unrelated defect. No deferred/accepted risk is counted as a fixed issue.

## Acceptance and next implementation boundary

Current machine gates: **1, 2, 3, 4, 6, 7, 8, 9 verified; 5 partial**. Current row-derived scores remain approximately **86.98 functional / 94 visual**, with R-14 still partial. Neither the scores nor the full automated pass closes the accessibility gate.

The original full requested-versus-implemented audit and known-problem narratives are retained as checkpoint b0213b5 provenance, with pointers to this current report. New source/evidence hashes accompany this continuation. Do not rerun the historical audit generator as though its typed checkpoint figures were current.

Before starting the newly authorised video/GPU-particle work: finish gate 5, fix verified residual defects, rerun affected/full checks and refresh the gate/requirements evidence. Then implement the reopened features with their own acceptance tests, without relaxing particle parity or introducing a production rendering fallback. Partial and missing feature implementation follows the owner's specified order. **The complete six-part request is not yet fulfilled, and the 20% target remains unmet.**
