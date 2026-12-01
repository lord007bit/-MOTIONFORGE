# ADR-0011 — Owner-authorised implementation order and fix target

Status: owner-approved, 2026-11-04. **Implementation order superseded by ADR-0013 (2026-11-30)**; retained as a historical record.

The owner explicitly requested: finish Stage 12; then reopen the previously deferred **video layers and GPU particles**; then complete partially implemented features; then other missing features. This supersedes treating those two deferrals as permanent exclusions from subsequent implementation work. It does not describe either feature as implemented, authorize a rendering fallback, relax exact particle parity, or start Stage 13.

Stage 12 is still assessed against its previously approved implemented capability scope. New features begin after that stage closes and need their own regression/acceptance evidence. Stage 13 remains the separately authorised independent audit, not a new name for feature implementation.

The owner separately selected **20% of unique outstanding issues**, not 20% of historical already-fixed entries. The starting audit has 19 open-work rows; splitting five non-alias pairs yields 24 unique outstanding issues. `../stage12/OPEN_ISSUE_TARGET.json` freezes the IDs and baseline b0213b5. Required new verified closures: ceil(24×0.20) = **5**. Aliases M-8/S-4 and OQ-9/S-4a are not counted twice. New sub-fixes do not each count as closure of the broad accessibility item; accepted deferrals are not counted as fixes.
