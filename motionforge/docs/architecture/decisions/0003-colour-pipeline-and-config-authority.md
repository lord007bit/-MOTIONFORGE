# ADR-0003: Adopt a linear-light working space with a document-owned ColourConfig

- **Status:** Accepted
- **Date:** 2026-10-31
- **Deciders:** Project owner (OQ-2 option (b) and Flag K approved); implementing engineer
- **Tags:** colour, rendering, configuration, reproducibility, boundaries

## Context

Stage 1–3 shipped a colour pipeline that was correct but **implicit**. The IR
stores linear premultiplied RGBA, the GPU shader encodes to sRGB once, and
`render-ref` implements the same convention. Nothing wrote down *why*, nothing
named the working space as a decision, and nothing prevented the next feature
from inventing a different convention.

That was survivable while the renderer drew solid rectangles. It stops being
survivable at Stage 4 for one concrete reason: **blur and blend are where colour
space stops being cosmetic.** Averaging two encoded values is not averaging
light; multiplying two encoded values is not multiplying light. An effect stack
built on encoded arithmetic produces plausible-looking output that is wrong by a
non-constant amount, cannot be matched by an independent implementation, and
cannot be fixed later without invalidating every stored baseline. The pipeline
had to be specified before the first effect was written, not after.

Two owner decisions were outstanding and are now approved:

- **OQ-2 option (b)** — linear-light working space, float intermediate
  representation, sRGB/Rec.709 output transform, optional OCIO-style configuration
  capability without a mandatory OCIO dependency.
- **Flag K** — configuration authority: `ColorConfig` is project-document data;
  preview quality and backend tier are session data; particle LOD is derived at
  render time.

`docs/specs/color-management.md` is the normative statement. This ADR records the
decision and the alternatives that were rejected.

## Options considered

### Option 1 — Keep the implicit Stage 1–3 convention (do nothing)

Continue with linear IR and an sRGB encode at output, but do not write it down,
do not name it, and do not make it configurable.

- **Pros:** Zero work. Nothing changes. Existing baselines stay valid.
- **Cons:** Every Stage 4 effect becomes a chance to guess. The convention is
  enforced only by the two implementations happening to agree, which is exactly
  the self-consistency trap ADR-0002 was written to escape. There is no place to
  record "a blur averages linear light" that a reviewer or a future contributor
  will find.
- **Cost / risk:** The risk is unbounded: the first effect written in encoded
  space makes every subsequent comparison baseline wrong, and the fix requires
  re-baselining everything.

### Option 2 — Display-referred sRGB as the working space

Treat compositing as 8-bit sRGB arithmetic, as an image editor from the 1990s
would.

- **Pros:** Simple. Familiar. Directly matches what a texture file contains.
  Cheaper on memory, and every blend mode has a well-known encoded-space
  formula that designers are used to.
- **Cons:** Blur darkens. Multiply and screen behave unlike light. Additive
  effects clip asymmetrically. Two independent implementations will disagree at
  gradient midpoints unless both are wrong in identical ways — which forfeits
  ADR-0002's entire purpose. It also makes the "float where appropriate"
  requirement of OQ-2 impossible to honour.
- **Cost / risk:** Cheapest to build, most expensive to live with; it would have
  to be undone at Stage 10 (3D) in any case.

### Option 3 — Linear-light working space with a document-owned config (chosen)

- **Pros:** Compositing is physical arithmetic. Blur, blend and grade are
  well-defined and independently testable. Matches the IR contract already
  shipped, so the change is specification and configuration rather than a
  rewrite. Makes reproduction across machines a document property.
- **Cons:** Requires a conversion at the boundary in both directions, a float
  intermediate (more memory), and an explicit answer for the premultiply/encode
  ordering. Adds a schema field.
- **Cost / risk:** Low. The linear path already exists and is already tested.

### Option 4 — Full OCIO dependency from the start

- **Pros:** Industry-standard transform authoring.
- **Cons:** A large dependency for a v1 that supports exactly three spaces, and
  it would make the colour authority a third-party library configuration file
  rather than a project property — the opposite of the reproducibility Flag K
  asks for.
- **Cost / risk:** Not rejected on principle; deferred by owner decision. The
  registry in Option 3 is the seam that allows it later.

## Decision

**We will keep linear-light as the working space, state it normatively in
`docs/specs/color-management.md`, make the output transform explicit and
once-only, and move the colour configuration into the project document as
`ProjectDocument.settings.colorConfig`, seeded from an application default.**

Reasoning:

- **Clean architecture (dependency direction).** The transfer functions live in
  `@mf/ir`, the contract layer that both renderers already import. Putting them
  anywhere else creates a second copy, which is precisely how two renderers come
  to disagree about brightness.
- **Reproducibility over convenience (Flag K).** A colour setting changes what
  the image looks like, so it is a property of the *project*. Preview quality and
  backend tier change how fast it renders, so they are properties of the
  *session*. This rule is applied once and mechanically, rather than per-setting.
- **Option 1 ruled out** because undocumented convention is not architecture.
- **Option 2 ruled out** because it makes independent verification meaningless.
- **Option 4 ruled out for v1** because a mandatory OCIO dependency contradicts
  "optional capability", and because it would place colour authority outside the
  document.

The premultiplication question is decided **inside** this ADR rather than left to
whoever writes the shader: encode the un-premultiplied colour, then re-apply
alpha. It is the specification both renderers implement. Its known deviation from
a full linear composite (127/255 vs ≈188/255 for 50 % white over black) is
recorded in the spec §3.2 with numbers, and changing it is explicitly reserved to
the owner.

## Consequences

- **Positive:** Blur, blend and grade now have one defensible definition. An
  independent CPU reference can be checked against the GPU with a stated reason
  for any difference. Reproducibility across machines becomes a document
  property instead of an environment property. The "output transform applied
  twice" class of bug is testable, and tested.
- **Negative / accepted trade-offs:** A schema field was added (v3), so a
  migration is required and old projects must load through it. The encode-then-
  alpha limitation is now officially part of the contract rather than an
  undocumented artefact, which means fixing it later requires an owner decision
  and a re-baseline. Float intermediates cost memory in the reference path.
- **Follow-up:** Display P3, HDR output and OCIO `.config` loading are all
  deliberately rejected in v1 with typed validation errors. Tone mapping is
  declared as `'none'` and rejected if set otherwise, so no component can claim a
  capability it does not have.

## Compliance

| Rule | Enforced by |
|---|---|
| Data channels are never transformed | `tests/unit/colour-pipeline.test.ts` |
| Output transform applied exactly once | `tests/unit/colour-pipeline.test.ts` (double-encode is a ~40-level error on mid-grey) |
| `ColorConfig` is document data and survives save/load | `tests/unit/colour-config.test.ts`, persistence round-trip tests |
| Invalid space / bit depth / tone map rejected with a path | `tests/unit/colour-config.test.ts` |
| Session settings never enter the document | `tests/integration/boundaries.test.ts` (source scan for session state on the document) |
| No effect applies a transfer function | source scan in `tests/unit/colour-pipeline.test.ts` |
| GPU ↔ reference agreement per blend mode | `tests/gpu/reference-comparison.spec.ts` |
| Colour functions exist in exactly one module | dependency-cruiser: no package may import `linearToSrgb` from anywhere but `@mf/ir` |
