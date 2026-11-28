# Owner Decision Required — Flags E and F

**Date:** 2026-10-31
**Status:** Part A remediation is complete except §4. **Part B (Stage 3) has not
been started.** Two architecture flags are still unresolved and both block
implementation. This document states precisely what is undecided, why it cannot
be decided by the implementing engineer, and what each option costs.

Neither flag has been approved, and no decision has been invented. The repository
contains no ADR directory, no decision record, and no mention of either flag
outside `ARCHITECTURE_REVIEW_FLAGS.md`. The proposal's §11 open questions
(OQ-1…OQ-14) cover neither. Approval is therefore **absent**, not merely
unrecorded.

---

## Flag E — Feature coordination contract

**Location:** `ARCHITECTURE_REVIEW_FLAGS.md` L231–283; route at L281 reads
*"Owner decision required"*.

**Blocks:** all of Stage 3 — §9 timeline, §10 animation, §11 graph editor, §12
viewport manipulation, and the coordination tests in §15.

### What is undecided

Whether the application gets a typed session layer at
`apps/motionforge/src/app/coordination/`, **separate from the document**, holding
ephemeral interaction state: typed slices, selectors and hooks, explicit intents,
drag sessions, one undo per interaction, with high-frequency state isolated so a
pointer move does not re-render every panel.

The document stays the source of truth and all document changes still go through
commands. The question is where *interaction* state lives — the playhead, the
current selection, in-flight drags, hover, the active tool, zoom/pan.

That state has no home today. `App.tsx` holds it in component state, which is
why selection is currently a prop drilled through three surfaces. That is
survivable for one selected layer and a single-frame preview. It is not
survivable for Stage 3, where the playhead must be shared between the timeline
and the graph editor, a drag must produce exactly one undo entry, and pointer
moves must not re-render the whole workspace.

### The sub-decision that is explicitly reserved

**How selection is represented.** Two candidate shapes:

| Option | Shape | Consequence |
|---|---|---|
| **E-a** | One selection slice holding an *anchor* plus derived per-surface views | One authority; every surface reads the same state; selection can only be made consistent, never drift. Needs a mapping when a surface wants its own focus. |
| **E-b** | Per-surface selection sets kept in sync | Each surface can hold an independent multi-selection; requires explicit synchronisation, which is where drift and "two things look selected" bugs come from. |

The brief states this choice is owner-decided. **It has not been chosen, and this
engineer has not chosen it.** Everything downstream — the timeline's multi-select,
the graph editor's curve selection, the viewport's gizmo targets, and what "one
undo per interaction" means for a multi-key drag — depends on it.

### What is needed to proceed

1. Approval (or rejection) of the coordination layer as an architectural
   component.
2. A decision on selection representation: **E-a** or **E-b**.

Nothing will be implemented until both are recorded.

---

## Flag F — CPU renderer semantics

**Location:** `ARCHITECTURE_REVIEW_FLAGS.md` L285–333; route at L331 reads
*"Owner decision required"*.

**Blocks:** Part A §4, and the whole of Stage 3 §13 (golden suite).

### What is undecided

Two separate questions:

**(a) The three-way split.** The proposal names three contracts:

| Contract | Purpose | Constraint |
|---|---|---|
| **A — `render-ref`** | Independent CPU oracle: correctness over speed | Must be a genuine second implementation, outside the user bundle. A wrapper that calls the GPU renderer is **not** a reference and would make every golden test circular. |
| **B — `render-soft`** | Degraded but interactive fallback, clearly labelled | Not the oracle. Serves users without a working GPU. Must never be presented as authoritative. |
| **C — GPU backends** | The real renderer | Per-backend tolerances, since software and hardware rasterisation differ. |

**(b) Whether tier C ships a usable degraded renderer at all** — that is, whether
`render-soft` is a shipped feature or a test-only device.

### Why this cannot be inferred

The golden suite's entire validity rests on it. If there is no independent
oracle, a golden test can only prove the renderer is *self-consistent* — that it
still produces what it produced last time — which is exactly what a rendering bug
also produces after its baseline is accepted. The proposal is explicit that
"the node graph must actually execute" is provable in CI only because a CPU
reference exists.

Writing a CPU rasteriser is a substantial, mostly-mechanical piece of work. Its
*contract* is a decision, though: what it is allowed to be, where it may live,
and what tolerance it holds other backends to. This engineer will not invent
tier-C policy, will not merge `render-ref` with `render-soft`, and has not
started the golden suite, because per-backend tolerance policy is the same
decision.

### What is needed to proceed

1. Approval (or rejection) of the three-way split as specified.
2. Whether tier C ships a usable degraded renderer, or `render-soft` stays
   test-only.
3. If approved: confirmation that `render-ref` must be functionally independent
   of `@mf/gpu` — the reading above — since that is what makes it an oracle.

---

## What happens when these are answered

**If both are approved as written**, implementation proceeds in this order:
coordination layer (Flag E, after the selection representation is chosen) →
timeline → animation → graph editor → viewport manipulation → CPU reference
(Flag F) → golden suite → performance measurement → full verification.

**If either is rejected or deferred**, Stage 3 cannot proceed as specified and
the scope needs revisiting with the owner. The remediation work in Part A stands
regardless: it is complete, tested, and independent of both decisions.

## Current state, for the record

| Item | Status |
|---|---|
| Part A 2A — selection / hit-testing | Implemented, verified |
| Part A 2B — visibility control | Implemented, verified |
| Part A 2C — Inspector density | Implemented, verified |
| Part A 2D — DPR evidence + alpha-edge crop | Implemented, verified; AA absence documented |
| Part A 2E — interaction recording | Recorded, assertions passing |
| Part A 2F — rubric re-score | **89/100 visual**, 91/100 functional |
| Part A §3 — device-loss recovery | Implemented, verified; hardware resets **not** claimed |
| Part A §4 — CPU reference | **BLOCKED — Flag F** |
| Part B — Stage 3 | **BLOCKED — Flags E and F** |
