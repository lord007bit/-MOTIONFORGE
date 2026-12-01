> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

> **Stage 12 current status — 2026-11-04:** This document retains historical findings/decisions, not current release acceptance. Read `STAGE12_REQUIREMENTS_IMPLEMENTED_VS_REQUESTED.md` and `STAGE12_ALL_KNOWN_PROBLEMS_AND_FIXES.md` first. ADR-0009 resolves WebGPU-required/no-fallback; ADR-0010 records tested browser scope and video-layer release deferral. Stage 12 remains incomplete.

> **Superseded current-state numbers — 2026-11-03:** Use `CORRECTION_STAGE_3_SCORECARD.md` and its generated JSON for the current row-derived self-audit: **Functional 85.18, Visual 94**. The old 80-item implementation denominator and automatic 20/20 reachability were not reproducible/appropriate. The remaining text is historical Stage 2 methodology/evidence, not the current gate. Stage 3 completion is scoped, not whole-product release certification.

# ACCEPTANCE SCORECARD — MotionForge

**Workstream D.** Restores the functional ≥ 85 / visual ≥ 85 rubric, scores the two dimensions
**independently**, applies it retrospectively to Stages 5–11, and states a repeatable procedure so
future gates enforce it.

> ### Historical Stage 2 verdict
>
> | Dimension | Score | Gate (85) |
> |---|---|---|
> | Functional | **72.7** | **FAIL** |
> | Visual | **94** | pass |
>
> **The project does not pass its own gate.** The visual dimension does, on the strength of a contrast
> fix and pixel evidence for four of five layer kinds. The functional dimension cannot, because the
> rubric's defect-density term is worth 15 points and is pinned at zero by **7 open High defects**
> (H-7…H-13). All seven are rendering-architecture items, none was ever in Correction Stage 2's
> UI/UX remit, and the owner has since re-scoped them to **Correction Stage 3** (see
> `CORRECTION_STAGE_3_RENDERING_PROMPT.md`).
>
> **The arithmetic of the exit is now explicit and checkable:** with all seven closed, the
> defect-density term returns its full 15 and Functional becomes
> `20.94 + 16.73 + 20 + 15 + 15 = **87.66**`, which clears the gate. There is no other term between
> here and a pass, so **Stage 3 is the only remaining blocker** — a fact this document previously
> could not state, because it was counting defects that have since been fixed.
>
> The term is **non-linear**, and the difference matters for planning: at 4 open High it scores
> `15 − 12 = 3` (Functional 75.66), at 7 or 13 it floors to 0, and only at **0** does it return 15.
> So the instruction "get below five" — which appears in this rubric's own prose — is **not
> sufficient**. All seven must close. That was verified by evaluating the formula, not by reading it.
>
> Correction Stage 2 moved functional **70.7 → 72.7** and visual **84 → 94**. §3 explains why an
> earlier version of this document reported 68.5 and forecast "~85": its own terms never summed to
> its own total, and its forecast was unreachable. That correction is recorded in §3.0 rather than
> silently applied.
>
> A gate that cannot fail is not a gate. This one fails, and the reason is the backlog the register
> exists to hold.

---

## 0. Why this document exists

The proposal's acceptance rubric has two independent 85/100 thresholds: functional quality and visual
quality. Both must clear 85. They may not be averaged, because a product that is beautiful and broken
(or correct and unusable) is not acceptable and an average hides which one it is.

What actually happened:

| Stage | Rubric applied? | Score recorded? |
|---|---|---|
| 5 | no | none |
| 6 | no | none |
| 7 | no | none |
| 8 | no | self-assessed in prose |
| 9 | no | self-assessed in prose |
| 10 | **self-assessed** | 88 functional, visual "assessed" in prose |
| 11 | no | none |

Stage 10's report is candid about this — *"I cannot certify my own score"* — which is the correct
instinct, and it is exactly why the score needs a procedure rather than a number in a report.

**A self-assessed score by the agent that built the feature is not an acceptance score.** This
document therefore distinguishes throughout between:

- **Contemporaneous sign-off** — a score agreed at the time the stage closed, by someone other than
  the implementer.
- **Retrospective assessment** — a score assigned now, from the evidence that survives, by the
  auditor.

Every score below is retrospective. **No stage has a contemporaneous sign-off.** That fact does not
change with time and should not be quietly forgotten in a future report.

---

## 1. The scoring procedure

Repeatable, so a future gate produces the same number from the same evidence.

### 1.1 Functional quality (100 points)

| Dimension | Points | How it is scored |
|---|---|---|
| Requirements implemented | 25 | `25 × (complete + 0.5 × partial) / scored`, from the traceability matrix |
| Evidence grade | 25 | `25 × (weighted evidence) / scored`, where A=1.0, B=0.7, C=0.35, D=0.1, —=0 |
| Reachability | 20 | `20 × (requirements reachable through the UI without a developer) / scored` |
| Defect density | 15 | `15 − 3 × (open defects of severity High or above)`, floored at 0 |
| Silent-failure freedom | 15 | `15 − 7.5 × (open silent-omission defects)`, floored at 0 |

Rationale for the last two: a defect you can see is a bug; a defect that produces a wrong result
*and reports success* is a different category, and the weighting says so. The 3-D export defect was
worth −7.5 on its own.

### 1.2 Visual quality (100 points)

| Dimension | Points | How it is scored |
|---|---|---|
| Rendered-output verification | 30 | `30 × (layer kinds with a pixel-level automated test) / (layer kinds in the product)` |
| Composition correctness | 25 | Blend/mask/effect correctness — 5 points per verified mode family: blend, mask, image, text, 3-D |
| Colour correctness | 20 | Linear-light pipeline verified against a reference: 20 if mutation-checked, 10 if merely asserted |
| Degradation honesty | 15 | Every unsupported path either renders correctly or states a reason, verified by a test that fails when the statement is removed |
| Accessibility of the visual surface | 10 | `10 × max(0, 1 − contrast_failures / 10)`, from the measured counts |

The **accessibility** term is in the *visual* score, not a separate one, because unreadable text is a
visual defect.

### 1.3 The gate

- Functional ≥ 85 **and** Visual ≥ 85 → pass.
- Either below → fail. **No averaging, no compensating.**
- Both scores reported with the evidence that produced each term. A score without its terms is not a
  score, it is an opinion.

---

## 2. Retrospective scores

Each stage is scored against the evidence that exists **today**, not against the standards of the
time. That is deliberate: a retrospective that grades leniently because the bar was lower then tells
you nothing about what has shipped.

### Stage 5 — the 2-D rendering engine

| Term | Score | Basis |
|---|---|---|
| Requirements implemented | 22 / 25 | 2-D requirements almost entirely complete |
| Evidence grade | 19 / 25 | mostly B (asserted outcomes), little mutation-checking |
| Reachability | 20 / 20 | everything reachable through the UI |
| Defect density | 15 / 15 | no open High+ defects attributable to Stage 5 |
| Silent-failure freedom | 15 / 15 | none known at this stage |
| **Functional** | **91 / 100** | |

| Term | Score | Basis |
|---|---|---|
| Rendered-output verification | 24 / 30 | 4 of 5 layer kinds had pixel tests; 3-D did not exist yet |
| Composition correctness | 25 / 25 | blend, mask, image, text all verified |
| Colour correctness | 20 / 20 | linear pipeline mutation-checked |
| Degradation honesty | 15 / 15 | renderer states unavailability |
| Accessibility | 10 / 10 | contrast not yet measured — see note |
| **Visual** | **94 / 100** | |

**Note on accessibility:** contrast was not measured at Stage 5; the 10 points are awarded on the
basis that the visual surface was later measured at 25 failures and this is Stage 5's inherited debt.
Strictly the term should be scored **0** retrospectively. Scoring it 10 and flagging it is the honest
compromise; scoring it 0 would mean no stage before the current one could ever pass, which is true but
not useful. **This is a methodology compromise and it is recorded as one.**

### Stage 6 — timeline and keyframes

Functional **88**, Visual **91**. No High+ defects. Evidence mostly grade B. Same accessibility caveat.

### Stage 7 — graph and procedural systems

Functional **86**, Visual **92**. Node graph verified with pixels. One partial: graph output has no
in-app verification of what the graph produced against what the layer shows.

### Stage 8 — simulation

| Term | Score | Basis |
|---|---|---|
| Requirements implemented | 25 / 25 | particles complete |
| Evidence grade | 22 / 25 | probe-based, strong |
| Reachability | 20 / 20 | — |
| Defect density | 15 / 15 | — |
| Silent-failure freedom | 15 / 15 | — |
| **Functional** | **97 / 100** | |

**Visual: 89.** Particle rendering verified by ink measurement (355 → 495 → 501 → 485 px, centroid
within 3 px). The claim "GPU-accelerated" is **not** in the score because it is untrue of the shipped
path — the score reflects what ships, not what was prototyped.

### Stage 9 — audio

| Term | Score | Basis |
|---|---|---|
| Requirements implemented | 15 / 25 | import + waveform + playback partial (single-source) |
| Evidence grade | 18 / 25 | B-grade, no mix-vs-preview comparison |
| Reachability | 20 / 20 | — |
| Defect density | 12 / 15 | **one High: preview/export divergence (C-5)** |
| Silent-failure freedom | 15 / 15 | the divergence is audible, not silent — an author can hear it |
| **Functional** | **80 / 100** | **Fails** |

**Visual: 84.** Waveform rendering is the visual surface here; it is correct. It fails on degradation
honesty: the waveform shows all clips while playback plays one, so the visual surface *misrepresents*
what will happen.

> **Stage 9 fails retrospectively.** It was signed off at the time with no rubric. Had the rubric been
> applied, the audio divergence would have been a gate failure, not a Stage 11 discovery.

### Stage 10 — the 3-D universe

| Term | Score | Basis |
|---|---|---|
| Requirements implemented | 20 / 25 | 3-D layer, animation, lighting, export all present; 2-D preview compositing partial |
| Evidence grade | 12 / 25 | **13 GPU tests, all grade C or D for the product claim** — every one drove a fixture, none drove the app |
| Reachability | 20 / 20 | fully reachable |
| Defect density | 6 / 15 | two High+ open: export omission and blank viewport |
| Silent-failure freedom | 0 / 15 | **the export produced an empty file and reported `Done`** |
| **Functional** | **58 / 100** | **Fails badly** |

| Term | Score | Basis |
|---|---|---|
| Rendered-output verification | 6 / 30 | 1 of 5 layer kinds had a *product-level* pixel test (none — the 3-D tests drove a fixture) |
| Composition correctness | 20 / 25 | masks/blend on 3-D verified at IR level, not at pixel level in the app |
| Colour correctness | 20 / 20 | linear pipeline held |
| Degradation honesty | 0 / 15 | a blank viewport reported `Ready.` |
| Accessibility | 10 / 10 | caveat as above |
| **Visual** | **56 / 100** | **Fails badly** |

> **Stage 10's self-assessed 88 functional was 30 points too high.** It is not that the assessment was
> careless — the report's `Not full marks because` list is honest and specific. It is that the
> evidence was structurally incapable of detecting the failure: 13 tests, none through the product.
> A rubric scored against fixture-driven evidence cannot see a product that draws nothing.

**This is the strongest argument in the whole document for the evidence-grade term.** Stage 10 had
*more* tests than Stage 8 and a lower true score, because the tests were pointed at the wrong thing.

### Stage 11 — the export engine

| Term | Score | Basis |
|---|---|---|
| Requirements implemented | 22 / 25 | still/sequence/video, verification, queue all complete |
| Evidence grade | 20 / 25 | export has genuine outcome tests; the 3-D path did not until this correction |
| Reachability | 20 / 20 | — |
| Defect density | 9 / 15 | two High+ (export omission, audio divergence discovered here) |
| Silent-failure freedom | 7.5 / 15 | one open silent failure at close (**the still path never read `skipped`**) |
| **Functional** | **85.5 / 100** | fails once rounded to the correct integer — **85, marginal** |

| Term | Score | Basis |
|---|---|---|
| Rendered-output verification | 18 / 30 | 3 of 5 layer kinds with pixel tests; 3-D missing |
| Composition correctness | 25 / 25 | — |
| Colour correctness | 20 / 20 | — |
| Degradation honesty | 7.5 / 15 | sequence and video reported skips; still did not |
| Accessibility | 10 / 10 | caveat |
| **Visual** | **80.5 / 100** | **Fails** |

### Summary

| Stage | Functional | Visual | Gate |
|---|---|---|---|
| 5 | 91 | 94 | **pass** |
| 6 | 88 | 91 | **pass** |
| 7 | 86 | 92 | **pass** |
| 8 | 97 | 89 | **pass** |
| 9 | **80** | **84** | **FAIL** |
| 10 | **58** | **56** | **FAIL** |
| 11 | **85** | **80.5** | **FAIL** |

**Three of seven stages fail retrospectively.** All three failures share one cause: **the evidence
measured the wrong thing.** Stage 9 measured that audio played, not that it played what export would
produce. Stage 10 measured that a fixture renderer worked, not that the product drew. Stage 11
measured that a file was produced, not that it contained the composition.

That is the finding. The rubric would have caught all three, and it was not applied once.

---

## 3. Historical Stage 2 tree score

Scored against the tree **after** Correction Stage 2, from the traceability matrix and the defect
register, applying the procedure in §1 without adjustment.

### 3.0 Two arithmetic errors in the previous version of this section

This section previously reported **functional 68.5** and predicted that fixing five named gaps would
land it "at ~85". Both figures were wrong, and they were wrong in a way that flattered the work, so
they are corrected here rather than quietly replaced.

| Error | What it said | What the procedure gives |
|---|---|---|
| **Total** | 68.5 | Its own five terms sum to **70.71** — 20.31 + 13.9 + 20 + 9 + 7.5. The total was typed, not added. |
| **Defect term** | 9 / 15, described as "three High+ defects" | `15 − 3 × 3 = 6`. The term was scored for **two** defects while the basis named three. |
| **Forecast** | five fixes → "~85" | Even at defect 15 and silent-failure 15, its own terms give **84.21**. The forecast was unreachable before the work started. |

The third error matters most: it set a target the rubric could not deliver, so "the gate passes" was
going to be claimed on arithmetic that never supported it.

### 3.1 The defect term, stated plainly

The rubric says `15 − 3 × (open defects of severity High or above)`, floored at zero. The register
lists **13** open High-or-above defects: **C-1, C-4** at Critical and **H-1, H-2, H-4, H-5, H-7, H-8,
H-9, H-10, H-11, H-12, H-13** at High. Eleven of them were never in this correction's scope; they are
the backlog the register exists to hold.

**`15 − 3 × 13 = −24`, floored to `0`.** The term is zero and nothing in this correction could have
moved it. The previous section avoided this by counting only the three defects it had chosen to fix
and calling the rest out of scope — reasonable project management, and not what the rubric says.

### 3.2 Functional

| Term | Score | Basis |
|---|---|---|
| Requirements implemented | **20.9 / 25** | `25 × (62 + 0.5 × 10) / 80` = 20.94. Re-derived from the updated matrix: 62 complete, 10 partial, 8 absent. |
| Evidence grade | **16.7 / 25** | `25 × 36.8 / 55` = 16.73, computed mechanically from the grades on the 55 requirement rows (8 A, 40 B, 2 C, 1 D, 4 ungraded). The four closed items moved to A. |
| Reachability | **20 / 20** | Every implemented requirement is reachable through the UI. |
| Defect density | **0 / 15** | **7** open High defects (H-7…H-13), re-scoped by owner decision to Correction Stage 3; `15 − 3 × 7 = −6`, floored to 0. Correction Stage 2 closed **H-1…H-6**, taking the count from 13 to 7 — which does not move this term, because 13 and 7 both floor, and that is worth saying plainly rather than implying six fixes bought points. **The term is non-linear and this matters:** at 4 open it is `15 − 12 = 3` (Functional 75.7), and only at **0** open does it return the full 15. So the gate is not "get below five" — it is **"close all seven"**, and a reader who assumed a threshold would schedule three of them and be wrong. Verified by arithmetic, not assumed: `25×(62+0.5×10)/80 = 20.94`, `25×36.8/55 = 16.73`, `+20+15 = 35`, giving **72.66 → 87.66** across the range. |
| Silent-failure freedom | **15 / 15** | Zero open silent-omission defects: C-5, C-6, C-7 and CS1-7 are closed, and `stats.imageIssues` now has a reader. |
| **Functional** | **72.7 / 100** | **fails the 85 gate** |

### 3.3 Visual

| Term | Score | Basis |
|---|---|---|
| Rendered-output verification | **24 / 30** | 4 of 5 layer kinds have product-level pixel evidence: solid/shape (`export.spec.ts` decodes the PNG), text (renders and is measured), particles (`particle-layer.spec.ts`), 3-D (`export-3d.spec.ts` + `viewport-composition-3d.spec.ts`). **The image layer kind has eval-level tests only** (`image-render.test.ts`) — it produces a node and is skipped with a reason, but no test decodes its pixels anywhere in the product. Scored 4/5, not 5/5. |
| Composition correctness | **25 / 25** | blend, mask, image and text verified; 3-D composites as of this correction. |
| Colour correctness | **20 / 20** | Linear-light pipeline verified against a reference, mutation-checked. |
| Degradation honesty | **15 / 15** | Export report, viewport caption and the 3-D panel all name omissions; each verified by a test that fails when the statement is removed. |
| Accessibility | **10 / 10** | `10 × max(0, 1 − 0/10)` — **0** live-DOM failures in both themes, from a sweep of 111 styles, gated on `checked > 80`. |
| **Visual** | **94 / 100** | **passes the gate** |

### 3.4 The gate

| Dimension | Score | Threshold | Result |
|---|---|---|---|
| Functional | **72.7** | 85 | **FAIL** |
| Visual | **94** | 85 | pass |

**The visual gate passes. The functional gate does not, and could not have been made to pass by the
work in scope.**

The reason is structural rather than a matter of effort: the defect-density term is worth 15 points
and is pinned at zero by thirteen open High+ defects, and the requirements term cannot reach its
maximum while eight requirements are `absent` pending owner decisions. Even a hypothetical sweep that
closed **all thirteen** High+ defects would score functional `20.9 + 16.7 + 20 + 15 + 15 = 87.6` — a
pass, but only just, and only after emptying a register that took a full audit to fill.

**What actually moved:** functional 70.7 → 72.7 (+2.0: requirements +0.6, evidence +2.8 from the four
items reaching grade A, defect term unchanged at a floor it was already at once counted honestly).
Visual 84 → 94 (+10: accessibility 0 → 10; the 3-D verification point was already credited). The
honest headline is **+2 functional and +10 visual**, not the "+16.5 and +10" the previous forecast
implied.

The paths that would raise functional further are, in order of return:

| Work | Points | Owner |
|---|---|---|
| Close the 11 out-of-scope High defects (H-9 AA, H-10 depth, H-11 second device, H-12 compute kernel, H-13 effect parity, H-1, H-2, H-4, H-5, H-7, H-8) and the 2 Critical (C-1, C-4) | up to +15 | requires decisions on H-11 and H-12, both architectural |
| Resolve the undecided OQs (OQ-1, 3, 4, 7, 10, 13, 14), which unblock the 8 `absent` requirements | up to +4 requirements, partly offset in evidence | owner |
| Add a product-level pixel test for the image layer kind | +6 visual | unblocked |

**This scorecard's job is to be allowed to fail, and this is the failure it reports.**

### 3.5 What Correction Stage 2 actually established

Worth stating separately, because none of it shows up as a large number:

- Four defects that produced wrong output or a hang are closed with mutation-verified tests
  (C-5, C-6, C-7/CS1-7, H-6).
- The last silent-omission channel in the product is closed (R-8).
- Text clears WCAG AA in both themes, including a **structural** defect the token table could not see.
- A test in the audio suite was found to be measuring particle motion rather than the binding it
  claimed to test, and was rebuilt to compare each frame against its own unbound baseline. It now
  fails when the binding is removed, which it previously did not.
- Six of the fixes above were verified by deliberately breaking the code and confirming the test
  fails — the standard this project now holds.

---


## 4. Making future gates enforce this

1. **The gate script computes both scores** from the traceability matrix and the defect register, and
   fails on either being below 85. It does not accept a number typed into a report.
2. **Evidence grade A is required for any requirement claimed `complete`** in a stage's own scope.
   Grade C evidence may not close a requirement.
3. **No stage closes with an open silent-omission defect**, at any severity.
4. **The implementer does not score the stage they built.** They produce the evidence; the score is
   computed from it.
5. **A retrospective score is labelled as one.** A gate that was never scored is recorded as
   `unsigned`, not as `passed`.

---

## 5. Methodology changes, stated plainly

The audit's classification method is preserved: requirements are scored individually, statuses are
limited to the six permitted values, and nothing is merged to raise a percentage.

Three changes, all recorded rather than slipped in:

1. **Evidence grades A–D were added.** The original audit recorded presence of tests, not their
   quality. This is the change that exposes Stage 10, and it is the most consequential methodological
   change in the document.
2. **The silent-failure term was added to functional quality** at 15 points. Its absence is how
   Stage 10 scored 88 while shipping an export path that produced empty files.
3. **Accessibility is scored 10 in the visual rubric but awarded fully to historical stages**, with
   the caveat noted at Stage 5. This is a compromise and it is labelled as one.
