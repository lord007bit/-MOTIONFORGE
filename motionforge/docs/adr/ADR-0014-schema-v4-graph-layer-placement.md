# ADR-0014: Schema v4 — a graph layer's transform places its output

Status: **accepted in R2 (2026-11-30)**, subject to the R2 owner sign-off.

## Context

R2.2 asks whether a layer whose pixels come from a node graph gets its transform, opacity, masks,
effects and blend mode applied, as `packages/engine/eval/src/evaluate.ts` documented. A test showed
that four of the five applied, but **the transform did not**. The output was always drawn
full-frame at identity, and the layer's `x`, `y`, scale, rotation, parent transform and transform
keyframes were ignored for its own pixels.

R2.3 (BUG-02) needs every visible layer to be selectable and movable with the viewport handles
through the same `Transform2D` command path. A graph layer whose transform had no effect would show
handles that move nothing.

## Decision

1. From schema **v4**, a graph layer's transform places its output exactly as it places an image:
   the output's native size at the layer's position, scale and rotation, under its parent.
2. **The v3 → v4 migration keeps old projects looking the same.** For every layer with a `graphId` it
   resets the inert static `x`, `y`, `scaleX`, `scaleY` and `rotationDeg` to identity, and removes
   their keyframe tracks. Opacity and its track had always applied, so they are kept, and so is
   `parentId`.
3. **Attaching a graph** (`attachGraph`) resets placement in the same undoable edit, so a newly
   attached graph starts full-frame, as before.
4. The plan's schema schedule (§6.4) moves up one version: v5 in R3, v6 in R4, v7 in R6.
   This is R2's only bump.

## Consequences

- One case is not reproduced exactly: a graph layer inside a group whose own transform is not the
  identity now follows the group. The UI has no way to build that arrangement (no parenting UI,
  GAP-01), so it can only come from a hand-edited file.
- Old documents open without a visible change. This follows the migration practice researched for
  D9: never silently change how an existing document renders.
- Evidence:
  - `tests/unit/graph-layer-migration.test.ts`: placement reset, tracks, and rendering identical to v3.
  - `tests/unit/schema-fixtures.test.ts`: v1/v2/v3 fixtures, round-trip, and visual preservation
    at frames 0 and 15; a mutation check fails 4 tests.
  - `tests/unit/viewport-hit-test-kinds.test.ts`: a graph layer is hit and moved like an image.

## Alternatives rejected

- **Keep the transform inert and hide the handles for graph layers.** That leaves one layer kind
  that can't be placed, which is BUG-02 under another name.
- **Apply the transform with no migration.** Every existing graph layer that had a stray transform
  would move or shrink when opened.
