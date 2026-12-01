# ADR-0016: Reparenting keeps the layer in place; a group's opacity applies once

Status: **accepted in R3 (2026-12-01)**, subject to the R3 owner sign-off.

## Context

R3.4 gives the existing `Layer.parentId` a UI: a **Parent** control in the Inspector, and **Group**
/ **Ungroup** in the Layers panel. Until now no group could be created from the app, so two
questions that had never mattered became user-facing:

1. **What happens to a layer's transform when its parent changes?** The transform is relative to
   the parent group. Changing `parentId` alone makes the layer jump — by the old parent's transform,
   the new parent's inverse, and their anchors.
2. **How does a group's opacity combine with its children's?** Testing ungroup showed it was applied
   twice (BUG-21): the evaluator multiplied every ancestor group's opacity into each child, and both
   renderers *also* composite each group container at the group's own opacity. A group at 50% drew
   its contents at 25%.

## Decision

### 1. Reparenting keeps the layer where it is drawn, at the playhead

Every reparent (Parent control, Group, Ungroup) rewrites the layer's transform so that
`P_new · L′ = P_old · L` at the current frame, i.e. `L′ = M · L` with `M = P_new⁻¹ · P_old`, where
`P` is the parent chain's matrix built exactly as the evaluator builds it (translate · rotate ·
scale · −anchor per level). This is what After Effects and every scene-graph editor do by default;
the jump is never what the user means.

`L′` must be written back as translate / rotate / scale (`Transform2D`), which limits exactness:

- **Static transforms** are exact unless `M · R · S` has shear (a non-uniformly scaled parent with
  a child rotated relative to it). `Transform2D` cannot hold shear; the closest rotation and scale
  are written and the anchor point still lands exactly.
- **Keyframes** are converted with the same `M`, which is exact for every key whenever the parents
  themselves are not animated:
  - When `M` acts on properties independently, each key's value, `restore`, and bezier handles
    (absolute `(frame, value)`) map through `v ↦ k·v + o`, keeping interpolation exactly: rotation
    `+φ` and scale `·k` when `M` is a similarity; position axis by axis when `M` does not rotate.
  - When `M` couples properties (it rotates, so X depends on Y; or it is not a similarity, so
    rotation and scale mix), the coupled tracks are rebuilt at the union of their key frames from
    sampled poses. Exact at every key; bezier keys in a rebuilt group become linear.
- **Exactness is measured, not predicted.** After rewriting, `L′(t)` is compared with `M · L(t)` at
  every key, at quarter points between keys, and just outside the keyed range. Any difference flags
  the edit `approximate`, and the app says so in a notice. A case analysis could miss a case; the
  measurement cannot.
- The layer moves in the stack to the top of its new group's contents, or just above the group it
  left, so a group's contents always follow it contiguously.

Opacity and visibility are **not** compensated on reparent: applying a group's opacity and
visibility to what it contains is the point of putting a layer in it. Ungroup is the exception —
dissolving a group should not change the picture — so it hides the children of a hidden group
(exact) and folds a static group opacity into its children (exact for one child; flagged
`approximate` for several, because a group composites its overlapping children as one picture).
A group's masks, effects, non-normal blend, graph, or animated transform cannot be carried into its
children and are flagged the same way.

Refused with a sentence, never silently ignored: a parent that is not a group, a parent inside the
layer (a cycle — such groups are not even offered), a locked layer or locked parent, a
depth-placed layer or a 3D scene that is a depth target (validation requires both at the top
level), and a zero-scale parent (no inverse).

### 2. A group's opacity applies once, through the container

A child node carries **its own** opacity; the group node carries the group's; the container
composites its children once at that opacity. That is the only arrangement under which overlapping
children blend as one picture (the reason groups are containers at all, per the compositor's own
comment), and it needs no renderer change: both renderers already did their half. The fix is one
line in `evaluate.ts` `resolveLayer`.

## Consequences

- No schema change. `parentId`, `kind: 'group'` and the container IR all existed.
- Any saved project with a translucent group renders **brighter** after this change — correctly:
  it now shows the opacity the user set. No golden or fixture contained a translucent group. The
  only test that encoded the old product (`composition-document.test.ts`) now asserts the group
  node's opacity instead.
- `tests/unit/group-opacity.test.ts` goes document → evaluator → reference renderer, the path the
  renderer's IR-level tests could not see.
- Reparenting while a parent is animated is exact only at the playhead. A "parent inverse matrix"
  (Blender) would avoid that but adds a field every consumer must apply; deferred unless needed.

## References

- `apps/motionforge/src/commands/parentCommands.ts`; `tests/unit/parent-commands.test.ts`
  (measured through `evaluateFrame`, mutation-checked)
- Plan §4 BUG-21, GAP-01; R3.4
