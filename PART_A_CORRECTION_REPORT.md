# PART A — Pre-Implementation Documentation Correction

**Date:** 2026-10-30 · **Type:** documentation only · **Status:** complete and verified

## Files modified

| File | Location | Before | After |
|---|---|---|---|
| `SKILL_APPLICATION_PLAN.md` | `/home/user/.skills/` | 72,979 B | 74,783 B |
| `ARCHITECTURE_REVIEW_FLAGS.md` | `/home/user/.skills/` | 44,924 B | 46,477 B |

No other file was touched. `MOTIONFORGE_architecture_proposal.md` remains byte-identical
(`sha256 fd6ef658…4c35e`, 119,032 B).

## Sections modified

### `SKILL_APPLICATION_PLAN.md`

| Section | Wording corrected |
|---|---|
| **§7.4 A — opening claim** | `"P3 does not depend on the completed P5."` → `"P3 and P5 are independent in both directions; the link is a preferred measurement condition only."` |
| **§7.4 A — the absolute sentence** | `"P5's throughput measurement must *include* a 3D-composited frame"` → a 3D-composited frame is the **preferred** measurement condition; P5 **benefits from** P3 but does **not** require it; if P3 is unavailable P5 **may measure the available rendering path** and **must explicitly disclose that the measurement did not cover the 3D-composited workload**; **no hard dependency in either direction**. |
| **§7.4 A — relationship table**, row *P5's relationship to P3* | `"Reverse and optional: … should include a 3D frame"` → `"Soft and optional, not a prerequisite … P5 can execute without P3"`, with the fallback-measurement and disclosure rule stated. |
| **§7.4 A — relationship table**, row *P3's inputs* | Added `"P3 is fully independent and executes in the Stage 2–3 window"`. |
| **§11.1 (new)** | Follow-up correction log — 4 entries plus an explicit "unchanged" list. |

### `ARCHITECTURE_REVIEW_FLAGS.md`

| Section | Wording corrected |
|---|---|
| **Prototype gate table**, P5 row | Dependency cell was `"P1, P2; benefits from **P3**"` → `"P1, P2. **Not** P3 — P5 may run without it and must disclose a non-3D measurement"`; "What it answers" now names the 3D-composited frame as the **preferred** measurement condition. |
| **Prototype gate table**, P3 row | `"Nothing from P5"` → `"Nothing from P5 — independent … P3 is **not** a prerequisite for executing P5"`. |
| **Numbered note 1** under the table | Rewritten: independence in both directions, the soft/preferred relationship, the permitted fallback measurement, and the mandatory disclosure. |
| **Correction log (new sub-section)** | 5 entries plus an explicit "unchanged" list. |

## Verification gate

| # | Condition | Result |
|---|---|---|
| 1 | Both documents contain consistent P3/P5 wording | ✅ same three propositions in both: independent both ways · preferred-not-required · disclose a non-3D measurement |
| 2 | P3 remains independent of P5 | ✅ P3 row: "Nothing from P5 — independent"; `@mf/gpu` (Stage 2) is its only input |
| 3 | P5 can execute without P3 | ✅ P5 row: "**Not** P3 … may run without it" |
| 4 | Fallback measurement and disclosure requirement explicit | ✅ stated in §7.4 sentence, §7.4 table, flags note 1, and both logs |
| 5 | No accidental change to other prototype assignments or stage dependencies | ✅ all 11 prototype rows re-read: P1/P2/P7 Stage 1 · P6 Stage 2 · P8 Stage 6 · P9/P10(a)/P10(b) Stage 7 · P4 Stage 8 · P3 Stage 10 gate · P5 two gates · P5b Stage 11 — unchanged from the approved third pass |

`grep -c "it is why P3 is scheduled in the first wave" MOTIONFORGE_architecture_proposal.md` → `1`, so the quoted
justification for P3's early execution remains verbatim-accurate (quotation rule upheld).

## What did **not** change

The P3/P5 execution schedule (P3 executes Stage 2–3, gates Stage 10; P5 partial Stage 2, complete Stage 11);
every other prototype assignment, gate and dependency; flag severities; the twelve provisional stages; all 25 skill
classifications; file arithmetic (454 + 6 + 5 = 465); licensing and provenance records; the G1–G16 gap analysis.
No prototype, dependency, stage, approval decision or architecture change was introduced. **P5b, P10(a) and P10(b)
remain proposed and unapproved.**
