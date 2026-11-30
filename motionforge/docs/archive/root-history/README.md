# Root history archive

Created in renovation stage **R1** (see `MotionForge - Audit and Renovation Plan.md`, §9). The repository root used to hold
historical planning documents, agent run logs, before/after source snapshots and screenshots. This directory preserves the
items that are still cited by the documentation. Everything else was removed from the tree. **Nothing is lost:** every removed
file is still in git history at commit `5ec10bcc4e93600f5005414d12da3fdf66711038` and can be restored with
`git show 5ec10bc:<path> > <path>`.

Historical documents often cite these files by their **old root path** (for example `/home/user/h10-final-verify.log` or a bare
`h10-final-verify.log`). The mapping below resolves those citations. The historical documents themselves were not rewritten.

## Moved here (still cited)

| Old root path | New location | Cited by |
|---|---|---|
| `README.md` (Phase-0 brief) | `PHASE0_BRIEF.md` | the original project brief; the root `README.md` is now a short pointer |
| `MOTIONFORGE_architecture_proposal.md` | `docs/` | `docs/architecture/ARCHITECTURE_REVIEW_FLAGS.md`, `DEPENDENCY_RESOLUTION_REPORT.md`, `PART_A_CORRECTION_REPORT.md` |
| `DEPENDENCY_RESOLUTION_REPORT.md` | `docs/` | historical |
| `OWNER_DECISION_REQUEST.md` | `docs/` | `docs/audit/REQUIREMENTS_COMPLIANCE_AUDIT.md` |
| `PART_A_CORRECTION_REPORT.md` | `docs/` | `docs/stage-reports/STAGE_1_REPORT.md` |
| `stage3-traceability-before.md`, `stage3-e2e-part{1,2}-files.txt` | `docs/` | stage-3 evidence |
| `h10-*.log`, `h9-*.log`, `m7-*.log`, `three-final-*.log`, `stage12-entry-verify.log` (13 logs) | `logs/` | `docs/evidence/stage3/H10_COMPLETION.md`, `SESSION_SAFETY_COMPLETION.md` and related evidence notes |
| `shot-*.png`, `timeline-*.png`, `*-proof.png`, `label-z0.png` | `screenshots/` | probe scripts in `tools/probes/` (which regenerate them) and stage reports |
| `docs-tmp/*.png` | `screenshots/docs-tmp/` | re-captures of `docs/evidence/dpr-*.png` (not byte-identical, so kept) |
| `stage3-score-fixed.json`, `stage3-score-recomputed.json` | `scores/` | stage-3 scorecard history |

## Removed from the tree (recoverable from git history)

- **101 uncited run logs** (`*.log` in the old root, not referenced by any document).
- **Before/after source snapshots**: `h10-*.ts(x)`, `u2/u3/u4-*.ts`, `threeRenderer-*.ts`, `scene3d-runtime-depth-fixed.ts`,
  `session-*.ts`, `depth-partition-fixed.ts`, `particle-compute-*.ts`, `ref-compare-*.ts`, `m7-guard-fixed.ts`,
  `msaa-probe-copy.ts`, `stage12-mutations.py`, and the directories `h9-start/` and `stage3-final-fixed/`. None was compiled
  or imported. Three were byte-identical to live source; the rest were outdated copies.
- **`motionforge-baselines/stage12-entry/`** (13 MB git bundle plus manifest). It was a rollback bundle for tag
  `stage12-entry-correction3` (commit `70ed09ce…`). No test or tool reads it. Restore it with
  `git show 5ec10bc:motionforge-baselines/stage12-entry/correction-stage3.bundle > correction-stage3.bundle`.
- **Sandbox home leftovers**: `.config/chromium/`, `.pki/nssdb/`, `.sudo_as_admin_successful`.
- **38 one-byte `trial` files** (each contained just a newline) scattered through the tree.
- **`motionforge/tools/probe-particles{,2,3,4}.mjs`**, superseded by `probe-particles5.mjs`.
- **`motionforge/test-results/` and `motionforge/tmp/`** were untracked (they were already listed in `.gitignore`).
