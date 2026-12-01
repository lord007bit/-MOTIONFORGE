> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

# REQUIREMENTS_COMPLIANCE_AUDIT — revalidation

**Workstream A, deliverable 2.** This file revalidates the original compliance audit against the
tree **after** Correction Stage 1's fixes. It does not restate the audit; it records what changed,
what did not, and every place the original was wrong.

Read alongside `REQUIREMENTS_COMPLIANCE_AUDIT.md` (the original) and
`REQUIREMENTS_TRACEABILITY_MATRIX.md` (the authoritative per-requirement ledger). Where the three
disagree, the matrix is correct.

> **Correction Stage 2 status.** This revalidation is a snapshot of the tree **after Stage 1** and is
> preserved as such. The matrix has since moved four items from `partial` to `complete` — A-3n, S-7,
> R-8 and R-14 — taking the totals from **58 complete / 14 partial / 8 absent** to **62 / 10 / 8**.
> Those four closures are recorded, with their evidence, in the matrix and in
> `BUG_AND_DEFECT_REGISTER.md`; they are not re-scored here, because restating a ledger in a second
> place is how two documents come to disagree.

---

## 1. What was revalidated, and how

Every requirement in the original audit was re-checked against the code, not against the previous
report. The method was:

1. Read the implementation for the requirement.
2. Reproduce the claimed behaviour through the product where a product claim is involved.
3. Look for a test that would fail if the behaviour regressed, and **break the code deliberately to
   confirm it does**.
4. Reclassify.

Step 3 is the one that was missing from the original audit's predecessors and it is the one that
matters. Several requirements that were `complete` had tests that asserted a state string while the
underlying behaviour was broken.

---

## 2. Corrections to the original audit

The original audit was substantially accurate about *what exists*. It was wrong about three things,
all in the same direction: it trusted evidence that could not have detected the failure.

### 2.1 The 3-D export defect was not recorded

The original audit marked 3-D export as working, because `renderLayers` existed, the golden suite was
green, and export completed. It did not check whether the exported file contained anything.

Measured: a composition with one 3-D layer exported a 1920×1080 PNG containing **one colour** across
2 073 600 pixels and reported `Done`.

The audit also did not catch that `Viewport3D.tsx` had **zero draw calls** in 469 lines, so the
3-D panel was blank in every build.

**Classification change: S-21 `complete` → `absent` at the time of audit, now `complete`.**

### 2.2 The evidence-quality dimension was not assessed

The original audit recorded *whether a test exists*. It did not record whether the test asserts the
user-visible outcome. This is why a subsystem with 13 passing GPU tests could draw nothing in the
product: every one of those tests drove `renderScene` from a fixture.

**Classification change:** added a graded evidence column (A–D) and re-graded every requirement.

### 2.3 One silent-failure channel was not identified

`packages/platform/gpu/src/executor.ts` populates `stats.imageIssues` when an image cannot be uploaded
or drawn. **Nothing in the repository reads it.** An image layer that fails to upload is dropped from
the frame and nothing says so.

The original audit did not catch this because it looked for *thrown* errors and *skipped* lists, not
for data written into a field nobody consumes.

**New defect: C-5.**

---

## 3. Original claims that hold up

These were checked and found correct. They are recorded so a future reader knows they were tested,
not assumed.

| Claim | Verified by |
|---|---|
| No `eval` / `new Function` anywhere | repo-wide grep, zero hits |
| Evaluation is deterministic for a given `(document, frame)` | re-ran the golden determinism check |
| The preview never derives a frame from a clock | read `PreviewLoop.present`; frame is an argument throughout |
| One GPU device for preview and export | `workers/render.worker.ts:132` is the only preview/export device |
| Particles are CPU-authoritative | read `@mf/sim`; the GPU kernel has no production call site |
| No selectable effect leads to an unsupported operation | `EFFECT_CATALOGUE` (`stage4Commands.ts:103`) carries 4 types, all implemented |
| Undo/redo covers every command | every command returns a new document; history is central |
| Export verification actually reads the frames | `engine/verify` decodes and probes the produced file |
| The app is offline-only | no network calls in any package or the app |

---

## 4. Requirement-by-requirement changes since the original audit

Only rows whose classification changed. Unchanged rows are in the matrix.

| ID | Was | Now | Why |
|---|---|---|---|
| S-21 (3-D universe) | `complete` | `complete` | Was **not** complete; the audit was wrong. Fixed during this correction: export now carries 3-D pixels, the 3-D panel draws, the 2-D preview states its omission. |
| A-4 (export) | `complete` | `complete` | Was **not** complete for 3-D content. Fixed. |
| S-24 (export verification) | `complete` | `complete` | Still path now reports skips; was the one export kind that could omit content silently. |
| S-30 (fallback semantics) | `complete` | `complete` | Was **not** complete: a layer that could not be drawn produced no statement on any surface. Now stated in the export report and both viewports. |
| S-7 (audio) | `partial` | `partial` | Unchanged status, but the severity is now **High** and it is a named release blocker (C-5). The original audit under-rated it. |
| S-16 (effects) | `partial` | `partial` | Unchanged. The original was right that no misleading control exists; the requirement itself is still unmet for two effect types. |
| S-27 (browser support) | `partial` | `partial` | Unchanged, but now linked to Flag F explicitly. |
| A-3 (preview) | `complete` | `complete` | The *activity* is complete. A new sub-row A-3n records that 3-D does not composite into it. |
| R-8 (errors reported) | `complete` | `partial` | Was **wrong**. Three silent channels existed; two closed, one open (C-5). |
| OQ-14 | not listed | `blocked` | **New.** Discovered during this correction: the 3-D background default makes a 3-D layer occlude everything beneath it. A document-semantics decision nobody had recorded. |

---

## 5. The compliance picture now

**80 scored requirements: 58 complete (72.5 %), 14 partial (17.5 %), 8 absent (10 %).**

This is unchanged from the mechanically-derived figure in the original audit, but that is a
coincidence of offsetting errors, not a re-derivation of the same answer:

- The original marked 3-D export complete when it was not (−1 complete).
- The original marked R-8 complete when it was not (−1 complete).
- The original had no row for A-3n (new partial, no effect on the complete count).
- Two previously-absent items were closed: the still-path skip report and the 3-D panel draw loop are
  both parts of requirements that were already counted complete, so closing them adds no new
  `complete` rows — it makes existing `complete` rows true.

**The percentage was right and the classification underneath it was wrong on two rows.** That is
worth recording: a number that does not move is not evidence that the analysis was sound.

---

## 6. What remains unsupported and must not be claimed

Stated as prohibitions because the failure mode is a claim, not a bug.

| Do not claim | Because |
|---|---|
| Video layers | `kind: 'video'` is a schema value. No decode, no preview, no export. |
| GPU-accelerated particles | The shipped path is CPU. A GPU kernel exists and is tested; it has no production call site. |
| Hardware performance figures | All measurements are SwiftShader. They describe a software rasteriser on a synthetic workload. |
| 3-D in the composition preview | It does not composite there. The viewport states this. |
| Expression-driven animation | No modifier stage, no expression system. |
| Multi-clip audio preview | Overlapping clips play one at a time. Export mixes. |
| Firefox / Safari support | Untested. No Playwright project runs them. |
| Beat detection | Absent. |
| Full WCAG AA conformance | 25 dark-mode and 10 light-mode contrast failures measured. |
| "Acceptance gate passed" for Stages 5–11 | None was scored contemporaneously. Three fail retrospectively. |
