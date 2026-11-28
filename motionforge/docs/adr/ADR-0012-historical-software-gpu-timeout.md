# ADR-0012 — Historical software-GPU timeout retained as a monitored risk

Status: **owner-approved monitored-risk acceptance**, 2026-11-04.

## Evidence and uncertainty

The original retained Playwright trace reaches a successful project reopen, followed by a Layers-panel click that never resolves. The last captured frame shows the composition caption “Starting GPU…”. The trace does not establish whether application code, Chromium, the software-GPU implementation or resource contention caused the failure. The failed screenshot during teardown is consistent with unresponsiveness, but is not a root-cause diagnosis. Compressed DOM snapshot references are not evidence that the button was absent.

Twenty unchanged focused repetitions and subsequent complete regression batches passed. No pixel tolerance or timeout was relaxed. This does **not** prove a causal fix. Raw trace, extracted records and the last captured frame remain under `../evidence/stage12/` and `../evidence/stage12/continuation/`.

## Owner decision

The owner was offered “Keep it blocking” or “Accept as a monitored risk,” with explicit disclosure that the cause was unknown and that no fix would be claimed. The owner selected **Accept as a monitored risk**.

The isolated, unreproduced software-GPU hang is therefore explicitly deferred from blocking this Stage 12 acceptance, subject to all other gates. It is **not fixed**, not classified as proven infrastructure flakiness, and not counted toward the requested 20% fix target.

## Required recurrence handling

On recurrence preserve trace, screenshot availability, browser/process logs, adapter/capability state, last worker request and resource counters before retrying. Reopen the blocker if evidence shows a reproducible application hang, data loss or rendering/export failure. Do not use this decision to accept a different or reproducible critical defect.
