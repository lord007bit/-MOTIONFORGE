> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

# Frozen Stage 12 entry baseline — 2026-11-04

- Commit: `70ed09ce973e6d9d75a44603eb17f1d8c9e5f2cf` (before any Stage 12 source/documentation changes).
- Tag: `stage12-entry-correction3`.
- Files: 727; tracked bytes: 21,245,158.
- Lockfile SHA-256: `78114a118f7ef828efdf4d0a76f59c3afac673d1aa1fd1082e52ef7be2696bd7`.
- Independent rollback bundle: `/home/user/motionforge-baselines/stage12-entry/correction-stage3.bundle`.
- SHA256SUMS, complete per-file manifest and restore-verification log are beside the bundle. A temporary clone was restored and all 727 file hashes verified; the temporary clone was then removed.
- Local Git only: no remote, push, credentials or global Git identity configured.
- Excluded generated dependencies/build/test-results and local tmp/.arena-run scratch. Authoritative source, fonts, golden PNGs, lockfile, documentation and evidence are committed. Machine packages and browser downloads are not a reproducible OS image.

## Starting results

Fresh on this frozen source: `npm run verify` passed **1462 tests / 80 files**, typecheck, dependency checks and build. Log: `../evidence/stage12/stage12-entry-verify.log`.

Inherited, not rerun as entry measurements: Stage 3 GPU **85 actual passes + 6 expected H-12 failures**; browser **90 + 71 = 161 passes** in clean batches. Their raw logs are in the baseline's `docs/evidence/stage3`. The corrected rotation-reference suite has a separate 8-pass log. Scorecard: 85.17599067599068 functional, 94 visual (implementer self-audit).

## Known limitations carried forward

WebGPU only (now explicitly owner-approved); software-GPU evidence is not hardware performance. Two GPU devices under one owner; no universal joint loss handling. GPU particles owner-deferred; CPU state snapshots and zero parity tolerance retained. H-10 depth insertion has documented supported-scope limits. Separate Three-rendered scene texture antialiasing is not upgraded by 2D compositor AA. Resource budgets do not cover every staging/shadow allocation. Video layers and modifier stage absent; broader support/mobile/font-embedding and traceability partials remain. No independent Stage 13 audit yet. Existing >500 kB chunk warning remains. The previous monolithic browser run had a Media-click timeout; final split runs passed without relaxed assertions.

## Restore without discarding current work

```sh
git clone /home/user/motionforge-baselines/stage12-entry/correction-stage3.bundle /home/user/motionforge-restored
cd /home/user/motionforge-restored
git switch --detach stage12-entry-correction3
corepack pnpm install --frozen-lockfile
npm run verify
```

Node v20.20.2; pnpm 9.15.9; Playwright 1.49.1 / Chromium 131.0.6778.33 (1148). This sandbox is Debian 13. Browser binaries and system libraries must be restored separately. The pinned Playwright install-deps command references obsolete distro font packages; listed Chromium shared-library dependencies were instead installed through Debian's packages. Both failed installer and successful library-install logs are retained. No lockfile update was needed.

## Renovation R1 note — where the bundle lives now (decision D4, 2026-11-30)

The `/home/user/motionforge-baselines/` path above no longer exists. The bundle directory was
committed to the repository root as `motionforge-baselines/stage12-entry/` in commit `5ec10bc`
and was **removed from the tree in renovation R1** (a 13.4 MB binary does not belong in the working
tree). It remains recoverable, byte-for-byte, from Git history:

| File | Size (bytes) | SHA-256 |
|---|---|---|
| `correction-stage3.bundle` | 13,454,084 | `7c06f87572e86baf9a62c9fc2390ad6bf345c5cd11f054e7c7a1cfad65c60fd6` |
| `manifest.json` | 127,091 | `73cb031051c65921fdb614d993bdf5f2732b2592893de33fdbfc92a7a4347118` |

Verified in R1: the recovered bundle matches the recorded SHA-256, and `git bundle list-heads`
shows `refs/tags/stage12-entry-correction3` and `refs/heads/main` at
`70ed09ce973e6d9d75a44603eb17f1d8c9e5f2cf`, the entry commit recorded above.

```sh
# From a clone of this repository:
mkdir -p /tmp/stage12-entry
git show 5ec10bc:motionforge-baselines/stage12-entry/correction-stage3.bundle > /tmp/stage12-entry/correction-stage3.bundle
git show 5ec10bc:motionforge-baselines/stage12-entry/manifest.json            > /tmp/stage12-entry/manifest.json
git show 5ec10bc:motionforge-baselines/stage12-entry/SHA256SUMS               > /tmp/stage12-entry/SHA256SUMS
(cd /tmp/stage12-entry && sha256sum -c SHA256SUMS)
git clone /tmp/stage12-entry/correction-stage3.bundle /tmp/motionforge-restored
git -C /tmp/motionforge-restored switch --detach stage12-entry-correction3
```

The restore-verification log that sat beside the bundle is recoverable the same way
(`git show 5ec10bc:motionforge-baselines/stage12-entry/restore-verification.log`).
