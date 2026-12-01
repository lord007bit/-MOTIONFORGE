> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

# Correction Stage 3 — row-derived scorecard

2026-11-03. **Reproducible implementer self-audit, not independent release sign-off.**

Run `python3 tools/recompute_stage3_scorecard.py --check`. The authoritative numeric output is `CORRECTION_STAGE_3_SCORECARD.json`, which includes every input row. `stage3-scorecard.test.ts` rejects stale/manually changed totals; changing the total to 100 was observed failing.

## Method corrections (U-5)

The previous scorecard mixed 80 claimed requirements with 55 graded rows, awarded 20/20 reachability by excluding missing capabilities, and treated the seven Stage 3 Highs as if they were the entire remaining product scope. None is carried forward silently:

- **55 unique graded requirements:** A=7, S=32, R=16. G feasibility gates, P prototypes, OQ decisions and flag rows are not additional shipped requirements.
- **47 complete, 5 partial, 3 absent.** Partial: S-4a, S-26, S-27, S-28, R-7. Absent: A-2n, S-6, S-8a. The broader resource/support/mobile limitations have not been upgraded merely because Stage 3 fixed something adjacent.
- Evidence: **11 A, 39 B, 2 C, 0 D, 3 ungraded**. Weighted total = **39.0**, not a copied forecast.
- UI reachability: **35/39** product-facing rows. The 16 engineering-policy rows are not extra controls. The three absent capabilities and the missing in-app font licence/embedding view are not counted reachable.
- Defects: the seven Stage 3 Highs are resolved by five fixes and two reconfirmed decisions. **S-6 (video layers) remains an unapproved broader High gap** and is counted, not silently deferred. Historical C-5/C-6/C-7 rows are closed; CS1-7 is a closed alias, not another open defect.
- Silent omissions: zero open in the explicit defect-row input. Native rendering limitations and owner-deferred CPU particles are not described as implemented features.

## Functional — independently added from rows

| Term | Calculation | Points |
|---|---|---:|
| Requirements implemented | 25 × (47 + 0.5 × 5) / 55 | 22.500000 |
| Evidence grade | 25 × 39 / 55 | 17.727273 |
| Reachability | 20 × 35 / 39 | 17.948718 |
| Defect density | max(0, 15 − 3 × 1) | 12.000000 |
| Silent-failure freedom | max(0, 15 − 7.5 × 0) | 15.000000 |
| **Total** | Sum of unrounded terms | **85.175991 / 100** |

## Visual — derived from explicit verification rows

Source: `STAGE3_VISUAL_ROWS.json`. These are evidence classifications, not an aesthetic self-rating.

| Term | Row basis | Points |
|---|---|---:|
| Rendered output | 4/5 layer families with product pixel evidence; image import/status evidence is not promoted to a decoded-pixel assertion | 24 |
| Composition | 5 verified families × 5; 3D credit is for the documented supported scope | 25 |
| Colour | Mutation-checked linear-light contract | 20 |
| Degradation | Existing tested omission/capability reporting | 15 |
| Accessibility | 0 contrast failures in both tested themes | 10 |
| **Total** | Sum | **94 / 100** |

## Verdict and limits

Both numerical gates clear 85: **Functional 85.18; Visual 94**. This is not the former “72.66 + expected delta” calculation, and the methodology correction prevents a like-for-like improvement claim against that old total.

The **owner-confirmed Stage 3 correction scope is complete**, including accepted decisions. The **entire product is not thereby release-complete**: video layers, modifier stage, beat-detection row reconciliation, browser/fallback policy, and other matrix partials/owner decisions remain outside this correction closure. H-12 GPU compute is deferred, not implemented. No hardware-performance claim or independent acceptance signature is implied.
