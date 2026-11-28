# Stage 3 — three session-safety fixes

Completed 2026-11-03. These are three new fixes in this step, not a recount of H-10's incidental fixes.

## 1. M-7 — competing tabs overwrite saves and autosave recovery

**Fixed.** The application takes a native exclusive Web Lock for each opened project. A guarded storage adapter enforces ownership for project records, journal entries and journal heads, including deletion and replacement import. Reading remains allowed. The competing tab gets a persistent, project-scoped, token-styled alert explaining what is blocked and how to retain local edits via Package project.

Ownership is acquired on open/create, not just at the first write. A tab retains its leases until browser tab/process exit, including when switching projects. This conservative lifetime prevents releasing a lease while asynchronous writes are still in flight. Closing only the project does not release its lease: close the owning browser tab to relinquish it. The second tab's denial is sticky until reload, deliberately preventing a stale in-memory document from silently taking ownership after the first tab exits. No merge or automatic takeover is claimed.

Web Locks are used instead of a BroadcastChannel advisory protocol because the browser supplies atomic exclusion and crash cleanup. On shared IndexedDB storage, missing/failed lock support fails closed with an actionable warning; isolated memory storage does not require cross-tab exclusion. This is browser-origin/profile coordination, not protection against non-cooperating external writers or another device.

Files: `apps/motionforge/src/platform/project-write-guard.ts`, `app/bootstrap.ts`, `features/workspace/ProjectConflictNotice.tsx`, `App.tsx`.

Evidence:
- `tests/unit/project-write-guard.test.ts`: 5 tests cover denied project/journal put/delete/clear, owner recovery chain preservation, unrelated projects, sticky denial, fresh acquisition after release, missing lock API and concurrent same-tab claims.
- `tests/e2e/project-two-tabs.spec.ts`: real built app, two pages in one browser context with shared IndexedDB. Competing tab edits, attempts Save, and waits beyond autosave debounce; exact project/journal records stay unchanged. Owner autosave creates a journal entry. After owner exit, stale tab remains blocked; reload/reopen allows Save.
- Mutation removing write enforcement but retaining locks and visible warning: **2 unit failures / 3 passes**, plus **1 browser failure**. Thus the warning alone cannot satisfy the tests.
- Restored implementation: focused browser **1 pass**, then full browser suite **159 passes**.

## 2. S3-SAVE-RACE — asynchronous completion discards live edits

**Fixed.** Previously Save captured a document, awaited persistence, then unconditionally installed the captured version as clean. An edit during that await was lost; Close or opening another project could also be undone by the stale completion. Save As had the same unconditional adoption problem.

Save now records the starting revision and only installs its saved snapshot when the same project/revision is still current. A changed current document remains dirty. Close and project switches are respected. Save As stores its requested copy but does not replace a concurrently edited/switched live document. Journal writes are serialized; Save drains an in-flight append before clearing the journal, pauses new journal commits while saving, and rechecks the revision after asynchronous clearing. No cancellation of an already successful disk save is claimed.

`tests/unit/session-races.test.ts`: **6 tests** cover newer edits, Close, project switch, concurrent Save As edits, edits during journal clearing, and append-before-clear ordering.

## 3. S3-COPY-REF — Save As and Duplicate break nested compositions

**Fixed.** Composition IDs were regenerated without updating `composition-ref` edges. The clone helper now first builds a complete old-to-new ID map, then remaps both composition IDs and references. The source document and layer/animation IDs remain unchanged.

`tests/unit/session-copy-references.test.ts`: **2 tests** verify Save As and Duplicate, valid source/copy documents, target equality, source immutability and reopening the stored duplicate. An initial fixture lacked required refWidth/refHeight; that failed fixture was corrected and is NOT counted as defect evidence. The final baseline/mutation uses a validated source.

## Failure evidence and restored verification

Restoring the pre-fix session implementation makes **all 8 session regression tests fail**: 6 race cases plus 2 copy-reference cases. Restoring the fixes returns all to green. Raw logs:

- `session-race-copy-mutation.log`
- `m7-mutation-unit.log`
- `m7-mutation-e2e.log`
- `m7-e2e.log`
- `three-final-verify.log`: **75 unit files / 1452 tests passed**, typecheck, layer lint and production build pass.
- `three-final-e2e.log`: **159 browser tests passed**, workers=1.

The build still emits its pre-existing >500 kB chunk-size advisory; no warning threshold was changed. No renderer, pixel tolerance or CPU particle snapshot changed. GPU suite was not rerun in this step; the preceding H-10 baseline remains 80 actual passes plus 6 expected H-12 failures, not a fresh result.

## Progress accounting

M-7 closes one original ledger item. The two new session bugs are recorded separately and do not fabricate closures of U-2–U-5. The existing provisional ledger advances from 7/14 to **8/14 (57.1%)**, comprising **6 fixes + 2 decision closures**, with **1 blocked + 5 pending**. This is unweighted bookkeeping, not a compliance score or effort estimate. U-2–U-5 descriptions have not been located in the authoritative work order/UI audit; their scope mapping must be reconciled before treating this denominator as audited. No final Stage 3 PASS or row-based scorecard is claimed.
