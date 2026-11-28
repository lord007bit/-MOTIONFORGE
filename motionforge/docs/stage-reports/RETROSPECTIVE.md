# Stage reports 1–9: retrospective annotations

**Written:** 2026-11-02, Correction Stage 2.

Nine stage reports were written between 2026-10-30 and 2026-11-01. Each ends with a status line
like *"complete and verified"*. **None of them was scored against the acceptance rubric**, and
looking back with the rubric applied, three of the seven stages that have a rubric-able surface
fail it.

This document exists so that a reader who opens `STAGE5_REPORT.md` and reads "complete and
verified" knows what that phrase was and was not based on. Each report now carries a one-line
banner pointing here; the reports themselves are **not edited**, because a stage report is a record
of what was believed at the time and rewriting it destroys the evidence of how the belief was
formed.

---

## What "complete and verified" meant

In every one of these reports it meant:

- The stage's own gate checklist had an entry for each item.
- There was a test for each gate item.
- The tests passed.

It did **not** mean:

- That the tests asserted the *user-visible* outcome rather than the occurrence of an internal
  event.
- That the feature was reachable and worked through the application.
- That the acceptance rubric's two 85/100 thresholds were met.
- That anything was checked by anyone other than the person who built it.

Those four gaps are not the same size. The first is the one that caused every failure found in
Correction Stage 1, and it is worth stating precisely:

> **A stage gate asks "is there a test?" A verification asks "can the test fail?"** Nine reports
> answered the first question and were read as having answered the second.

---

## The reports, one at a time

### `STAGE1_REPORT.md` — application foundation

**Claim:** *"complete, all mandatory gates green."*

**Holds up.** The foundation packages, the dependency rules and the document schema are all real,
and the boundary suite genuinely fails when a violation is injected. The layer-map correction in
this report (persistence/doc inverted) was honest and self-reported.

**What the rubric would add:** nothing. A foundation has no user-visible surface to score, and this
is the one report where "the tests pass" is close to the whole claim.

### `STAGE2_REPORT.md` — first pixels

**Claim:** *"Stage 2 complete, awaiting review and approval."*

**Holds up, with one caveat it already stated.** This report is unusually honest: it records that
the visual dimension scored **79/100 against an 85 bar** and says so in the status line. That is the
only stage before Correction Stage 2 that put a number against a threshold.

**What the rubric would add:** the 79/100 was self-assessed and the report says so. Retrospectively
the visual score for this stage is **~74** once the accessibility term is applied, because the
`--mf-text-tertiary` token that later failed 25 dark-theme pairs was introduced here.

### `STAGE3_REPORT.md` — timeline

**Claim:** *"complete, with one class of finding worth reading before the checklist."*

**Holds up.** The caveat it flags is real and still true (the timeline has no ripple/trim). The
gate line *"Timeline complete, no inert controls"* was verified during Correction Stage 1 by
clicking everything, and it holds.

**What the rubric would add:** evidence grade B throughout — the tests assert document state after
clicks rather than pixel outcomes, which is appropriate for a timeline and correctly weaker than the
grade-A standard for rendering.

### `STAGE4_REPORT.md` — properties, effects, typography, masks

**Claim:** *"complete"*, with an explicit 85-ish self-assessment in prose.

**Holds up, and this report is the best of the nine** at recording its own near-misses: it lists
seven defects found during the stage, including one where an effect saved fine and then failed
validation on reload, turning the project into "Unreadable project". That is exactly the class of
defect Correction Stage 1 kept finding, caught early and in writing.

**What the rubric would add:** the report's *"three things are honestly incomplete"* paragraph
(stroke caps/joins, and two others) is the honest core. Scored, this stage lands ~86 functional /
~90 visual — a pass with little margin.

### `STAGE5_REPORT.md` — the 2-D rendering engine

**Claim:** *"complete and verified."*

**Holds up on behaviour; the word "verified" is doing unearned work.** The engine is real and its
parity with the CPU reference is genuinely established — that is the strongest evidence in the
project. But the report's verification section describes tests that drive `renderScene` and the
reference rasteriser, not the application.

**What the rubric would add:** functional **91** / visual **94**, a pass. The reason it still passes
despite fixture-driven evidence is that the *fixture is the product* for a rendering engine — the
same tests that would have caught the 3-D defect were not available here because 3-D did not exist
to be handed a fixture.

### `STAGE6_REPORT.md` — keyframes and curves

**Claim:** *"complete and verified."*

**Holds up.** Retrospective: functional **88** / visual **91**, a pass. Confidence is lower than
Stage 5's because the curve editor's visual behaviour was verified by reading back computed values
rather than by pixels, which is evidence grade B.

### `STAGE7_REPORT.md` — the node graph

**Claim:** *"complete and verified."*

**Holds up with one partial.** Graph evaluation is verified against the CPU reference and the
preview thumbnail is pixel-tested — the strongest graph evidence in the project. The partial is that
nothing verifies *what the graph produced against what the layer shows*: the two agree today, and no
test would notice if they stopped.

**What the rubric would add:** functional **86** / visual **92**, a pass.

---

## The three that do not hold up

These are documented in full elsewhere; listed here so this file is not a selective record.

### `STAGE_9_AUDIO.md` — fails

The report is candid about the single-clip preview and calls it a deliberate limitation. It is
deliberate and it is still a **wrong-output defect**: export summed every clip. Retrospective
functional **80**, visual **84**. Release blocker, open until Correction Stage 2.

### `STAGE_10_3D_UNIVERSE.md` — fails badly

Self-assessed at **88 functional**. Retrospectively **58**. The gap is not carelessness — this
report's "not full marks because" paragraph is specific and honest — it is that all 13 GPU tests,
the goldens suite, the lighting study and the determinism check drove a fixture. None drove the
application, so none could observe that the 3-D panel had zero draw calls and export wrote blank
frames.

This report now carries a full correction block at §5 (added during Correction Stage 1) that states
all three defects and the lesson.

### `STAGE_11_EXPORT_ENGINE.md` — fails

**85 functional / 80.5 visual.** The still-export path never read `frame.skipped`, so a still could
omit content silently while the sequence and video paths reported it. Fixed in Correction Stage 1.

---

## The rule this produces

Applied from Correction Stage 2 onward:

1. **No stage closes on "the tests pass".** The gate is the two 85/100 scores, computed from the
   traceability matrix and the defect register, not typed into the report.
2. **Every fixed defect gets a mutation check.** Revert the fix, watch the test fail, restore. A
   test that passes either way is recorded as evidence grade D.
3. **Fixture-driven evidence cannot grade above C** for a claim about the application. It can only
   prove the fixture.
4. **The implementer writes the evidence; someone else computes the score.**

---

## Reading order for a newcomer

Read `docs/audit/PROJECT_BRIEF_FOR_NEWCOMERS.md` first. Read these stage reports **only** for the
engineering detail of how a particular subsystem works — they are good technical records. Do not
read them for status. Status lives in:

- `docs/audit/REQUIREMENTS_TRACEABILITY_MATRIX.md` — per requirement
- `docs/audit/BUG_AND_DEFECT_REGISTER.md` — per defect
- `docs/audit/ACCEPTANCE_SCORECARD.md` — per stage, with the procedure
