# U-2–U-5 — owner-approved replacement scope and completion

2026-11-03. Approval source: ADR-0008. These definitions replace the untraceable placeholders; they do not pretend to recover their original meaning.

## U-2 — project-scoped Undo/Redo

Observed failures: switching projects retained the old Undo stack; finishing an old gesture replaced the newly active project. The history hook now clears history/gestures when the active project changes, also checks inside callbacks before React effects can run, and rejects late cross-project edits.

A full browser run caught an over-broad first fix: loading an audio demo intentionally replaces the document as one undoable action. The final API has explicit `replaceProject: true` for this action; Undo/Redo update the history scope along with that deliberate replacement. Ordinary project navigation still clears history. No general cross-project mutation loophole was added to gesture completion.

Evidence: 3 `document-history-scope.test.tsx` tests; actual New Project/Undo browser assertion; all 16 audio browser tests, including demo undo. Restoring the old hook makes all 3 scope tests fail. Earlier browser mutation also fails the New Project assertion. The initial four audio browser regressions and the passing recheck are preserved in raw logs.

## U-3 — autosave resumes after an asynchronous save failure

If a new dirty project became active during an old save, its debounce could fire while `saving` was true and do nothing. A failed Save only rescheduled the old project; failed Save As did not reschedule at all. The result was an unsaved live project with no pending autosave until another edit.

Both failure paths now schedule protection for the **currently active dirty document**, without replacing it. Fake-timer tests let the initial debounce expire while I/O is pending, inject failure, and assert that the new project's actual journal receives a commit. Real hash I/O is awaited by condition rather than assuming advancing timers completes it.

Both tests fail with the previous implementation and pass restored. This is additional to the successful-save race fixed in the preceding turn, not a recount of it.

## U-4 — GPU target accounting and lifecycle

Destroyed pooled textures were never released from `ResourceTracker`, so live bytes stayed nonzero after disposal. Store the tracking record with each pool entry and release it when the texture is destroyed. Disposal remains idempotent.

For H-9, sample count is part of both pool identity and allocation-byte arithmetic. Four samples cost four times the texel storage. Obsolete idle MSAA scratch sizes are evicted instead of retaining every resize. `trimTargets()` releases idle allocations after readback; in-use leases are not silently destroyed. Tiling fixtures explicitly exercise trimming, and final memory accounting reports the six-sample-equivalent working set (four samples, resolved image and readback), separately from one raw RGBA frame.

Two unit tests cover release/idempotence and sample-aware identity/flags/bytes/reuse. Removing releases makes both fail. Full GPU tiling/lifecycle tests pass. A universal GPU memory budget is not claimed; S-26 remains partial in the row audit.

## U-5 — audit/evidence consistency

- Retracted the invalid “SwiftShader cannot average partial MSAA coverage” diagnosis. Actual triangle edges yield five channel values; fragment-frequency discard is not geometric coverage. H9_COMPLETION.md contains the correction and raw evidence.
- Corrected the old reference fixture's ignored `rotation` field to `rotationDeg`; assert the evaluated rotation matrix. Restoring the typo now fails the comparison. Eight corrected reference-comparison tests pass at unchanged tolerances.
- Corrected the P5 cancellation measurement: the old fixture queued multiple outstanding frames while asserting at most one could complete. It now actually enforces the one-in-flight premise and awaits a FIFO acknowledgement, rather than assuming 2 ms renders/400 ms drain time. This is a probe correction, not a newly claimed production cancellation feature.
- Reconciled U-2–U-5 by explicit owner approval, and reconfirmed both decision closures in flow.
- Recomputed requirement, defect and visual scores from explicit rows. The old “80 scored requirements” and automatic full reachability score are not reused. All rows and the generator are provided. Deliberately changing the derived total to 100 fails the integrity test.
- Corrected traceability notes that still said 3D preview was unwired, effects threw, targets had no budget, or no narrow-width tests existed. Where broader scope still lacks evidence, status remains partial rather than being promoted by prose.

## Final checks and provenance

- 1462 tests / 80 files; typecheck, layer lint and build pass.
- GPU: 85 actual passes + 6 expected H-12 failures; corrected rotation fixture's 8 comparison tests also pass.
- Browser: final clean batches **90 + 71 = 161 passes**, workers=1. The prior full-run timeout and the unchanged seven-test persistence recheck are retained.
- Combined U-2/U-3/U-4 mutation at the first final checkpoint: 6 failures. Expanded final U-2 mutation: 3 failures. H-9 mutation: 4 GPU failures and 1 real PNG browser failure. Score corruption: 1 failure. All mutations restored.

Raw log names are preserved in this directory. No pixel tolerance was increased; CPU particle snapshots remain unchanged. The build's existing >500 kB chunk advisory is still reported, not suppressed.
