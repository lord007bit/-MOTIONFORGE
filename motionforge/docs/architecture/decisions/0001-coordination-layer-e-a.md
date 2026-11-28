# ADR-0001: Adopt a typed feature-coordination layer with one authoritative selection slice

- **Status:** Accepted
- **Date:** 2026-10-31
- **Deciders:** Project owner (approval recorded 2026-10-31); implementing engineer
- **Tags:** state-management, coordination, boundaries, selection

## Context

MotionForge separates persistent project truth from ephemeral interaction state.
The canonical project document (`@mf/project-store`, `@mf/doc`) is authoritative
for saved data. Stage 1 and Stage 2 kept interaction state — the current
selection, zoom, pan — in React component state inside `App.tsx`, threaded to
children as props.

That was adequate while the editor had one animation preview and a single
selected layer. Stage 3 adds four editing surfaces that must agree in real time:
the timeline, the graph editor, the viewport and the Inspector. They share a
playhead, a selection, an active tool and an in-flight drag. Three requirements
make prop-drilling untenable:

1. **Shared playhead.** The timeline and graph editor must show the same frame.
   A second playhead authority is a forbidden outcome of the architecture.
2. **Undo grouping.** One completed interaction must produce exactly one undo
   entry. Dragging 40 keyframes cannot emit 40 commands.
3. **High-frequency isolation.** A pointer move during a drag must not
   re-render every panel. At Stage 2 the whole workspace re-rendered on any
   state change, which is acceptable at one layer and not at one hundred keys.

`ARCHITECTURE_REVIEW_FLAGS.md` flagged this as Flag E and reserved one
sub-decision for the owner: **how selection itself is represented.**

## Options considered

### Option 1 — Keep interaction state in component state (E-b by default)

Continue with `useState` in the workspace components and synchronise the
surfaces with callbacks.

- **Pros:** No new layer; nothing to migrate.
- **Cons:** Three surfaces each holding a selection is three authorities. Every
  new surface multiplies the synchronisation code and the drift surface. Undo
  grouping has nowhere to accumulate. There is no natural point at which a drag
  "session" exists, so "one undo per interaction" cannot be expressed at all.
- **Cost / risk:** Low to start, and it is precisely the cost that compounds:
  every Stage 3 feature would be built on a foundation the architecture forbids.

### Option 2 — One authoritative selection slice with derived per-surface views (E-a) — **SELECTED**

A typed coordination layer at `apps/motionforge/src/app/coordination/` owns
ephemeral state in slices. Selection is **one** slice holding an anchor plus
metadata. Each surface derives what it displays from that single source. The
layer also owns the active tool, hover, drag sessions, playhead, per-surface
navigation state and keyboard routing. Document mutations still go through
commands; the layer never holds document data.

- **Pros:** One selection authority means surfaces cannot disagree — the
  inconsistency is structurally impossible rather than merely tested for.
  Derivation is free to cache, so per-surface performance is tunable without
  introducing a second truth. Drag sessions give undo grouping a home: open a
  session, mutate transiently, commit one command on release. Subscription
  granularity isolates high-frequency state.
- **Cons:** A new architectural component with its own conventions. Contributors
  must learn that "select" is an intent, not a `setState`.
- **Cost / risk:** Moderate and front-loaded. Every Stage 3 surface depends on
  it, so getting it wrong is expensive — which is why the owner decided it
  rather than the implementer.

### Option 3 — Per-surface selection sets kept in sync (E-b)

Each surface keeps its own selection set; a synchroniser mirrors changes.

- **Pros:** Each surface can hold an independent multi-selection without a
  mapping step.
- **Cons:** Requires explicit synchronisation, which is the origin of "two
  things look selected" and "the Inspector is editing a layer the viewport does
  not show" defects. Every surface pair becomes a bidirectional sync obligation.

### Option 4 — Do nothing / defer

Stage 3 proceeds on component state.

- **What breaks:** The shared playhead has no home, so it would be duplicated and
  drift. Undo grouping stays inexpressible. High-frequency isolation is
  impossible, so keyframe dragging would re-render the workspace per pointer
  move. Stage 3's own acceptance criteria (one undo per interaction, synced
  selection across surfaces) could not be met.

## Decision

**We will adopt a typed feature-coordination layer at
`apps/motionforge/src/app/coordination/`, with one authoritative selection slice
(E-a) and derived per-surface views. The canonical project document remains the
sole authority for persistent data, and all persistent mutations continue to go
through commands.**

This follows `state-and-data` (separate ephemeral from durable state; one
authority per fact) and `clean-architecture` (the coordination layer is an
application-layer concern and depends inward; it never owns document data).
E-b was rejected because the two-authority arrangement it requires is the exact
class of defect the architecture's "no second playhead authority" rule exists to
prevent.

The owner reserved and then made the selection-representation choice:
**E-a is approved; E-b is not selected.**

## Consequences

- **Positive:** Selection consistency across timeline, graph, viewport and
  Inspector is structural, not maintained by hand. One interaction → one undo
  entry becomes expressible. Subscription isolation keeps pointer moves cheap.
  The playhead has exactly one owner.
- **Negative / accepted trade-offs:** New layer with conventions to learn.
  Reducer/selector discipline is required — a component that keeps a shadow copy
  of selection reintroduces the second authority the layer exists to remove.
- **Follow-up:** Coordination tests must include a guard that no component holds
  selection state outside the layer. Document data must be asserted absent from
  the coordination layer. Revisit if a surface needs an independent multi-select
  that cannot be derived (not currently anticipated).

## Compliance

Enforced by:

- `tests/unit/coordination-*.test.ts` — shared selection, anchor behaviour,
  derived surface views, drag lifecycle, cancellation, undo grouping, keyboard
  routing, and high-frequency isolation.
- A dependency-boundary check: `coordination/` may not import the document store
  or issue document mutations directly, only intents that resolve to commands.
- A structural test asserting the coordination layer holds no project document
  value.
