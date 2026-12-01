> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

# Audit index — current and historical authority

## Current Stage 12 (2026-11-04; not complete)

1. [Requested versus implemented](STAGE12_REQUIREMENTS_IMPLEMENTED_VS_REQUESTED.md): all 55 production rows, partial/absent reasons, workstreams, decisions and measured results.
2. [All known problems and fixes](STAGE12_ALL_KNOWN_PROBLEMS_AND_FIXES.md): current issue dispositions, evidence, environment/test errors and full historical narratives.
3. [Requirements traceability matrix](REQUIREMENTS_TRACEABILITY_MATRIX.md): current row-level source. Current generated totals supersede old historical group prose.
4. [Implementation and acceptance report](../stage12/STAGE12_IMPLEMENTATION_REPORT.md), [accessibility review](../stage12/ACCESSIBILITY_REVIEW.md), `../stage12/STAGE12_SCORECARD.json`, `../stage12/ACCEPTANCE_GATES.json`.

**Stage 12 is not complete and Stage 13 has not started.** Score thresholds and passing tests do not replace remaining gates. Current dispositions override historical “open”, blocker and count statements below.

## Historical sources

- Correction Stage 1/2/3 reports describe those revisions, not current release acceptance.
- `BUG_AND_DEFECT_REGISTER.md` preserves detailed original diagnoses and amendments. Current closure/deferral status is in the new problems audit.
- `ACCEPTANCE_SCORECARD.md`, original compliance audits and UI analysis are historical snapshots.
- `CORRECTION_STAGE_3_SCORECARD.json` remains reproducible from `STAGE3_REQUIREMENTS_SNAPSHOT.md`; `tools/recompute_stage3_scorecard.py --check` does not reinterpret the current ledger.
- `OWNER_DECISION_PACKET.md` is the original question packet. ADR-0005/0007/0008/0009/0010 and the current requirements audit record decisions actually taken. The old Flag F blocker is resolved, not still awaiting an answer.
- `PROJECT_BRIEF_FOR_NEWCOMERS.md` describes the product concept; current support/limitations are governed by the Stage 12 capability matrix.

Sources are kept rather than rewritten to make earlier mistakes disappear. Neither mixed “80 item” historical totals nor archived test counts are current production counts.
