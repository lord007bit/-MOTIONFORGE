# ADR-0015: Schema v5 — solid content, layer in/out points, anchor

Status: **accepted in R3 (2026-11-30)**, subject to the R3 owner sign-off.

## Context

R3 is the core editor stage, and three things it needs are missing from the document:

- **Solids have no colour or size of their own (BUG-11).** The evaluator draws every solid as a
  100×100 square coloured by a hue from the layer's *index* in its composition. Reordering a layer
  recolours it, and no solid can be resized or recoloured.
- **Layers have no time range.** Every layer exists for the whole composition, so a layer can't
  appear partway through, and a precomp can't be trimmed (R3.6).
- **Layers have no anchor.** Scale and rotation always pivot about the layer's top-left origin.

R3 takes the stage's one schema bump (§6.4): v4 was used in R2 (ADR-0014), so this is v5.

## Decision

1. **`Layer.solid: { color, width, height }`**, required on solid layers and rejected on others.
   The colour is authored in the project's input space, like every other document colour.
2. **The v4 → v5 migration bakes the old look in (owner decision D9 = A).** Each solid gets the
   colour it was drawn with (hue `index · 47°` at its stored index, groups and other kinds counted)
   and 100×100. The colour is written **in the project's input space**. The old evaluator always
   decoded the hue as sRGB, so a `linear` project stores the already-decoded value. Storing the sRGB
   numbers there would have brightened every migrated solid. `legacySolidColor` in
   `packages/domain/doc/src/solid.ts` is the one definition.
3. **New solids start with the same index colour and 100×100** (`addLayer`), so adding a layer looks
   exactly as before. From then on the colour belongs to the layer and survives reordering.
4. **`Layer.inPoint` / `Layer.outPoint`**: whole frames of the layer's composition, in inclusive and
   out exclusive, both optional (absent = open). Outside the range the evaluator does nothing for
   the layer: no resolution, no simulation, no draw, no skip entry. A group's range removes its
   children. `isLayerActiveAt` is the one definition, shared by the evaluator (preview and export)
   and the timeline.
5. **A particle layer's simulation starts at its in point.** Its first visible frame shows a fresh
   emitter, which is what the untrimmed layer showed at frame 0. Effects and keyframes stay in
   composition time.
6. **`Layer.anchor: { x, y }`**, optional, layer-local pixels. The matrix is
   `T(position) · R · S · T(−anchor)` for every link of the parent chain. Absent or (0, 0)
   multiplies by nothing, so v4 layers are bit-identical. The anchor is static in v5. Animating it
   can be added later without a schema bump, because tracks are keyed by property name.

## Consequences

- **Every v1–v4 fixture migrates to v5 and reproduces the v4 evaluator's frames byte for byte.**
  `tests/fixtures/schema/golden/manifest.json` holds SHA-256 hashes of render-ref output at five
  frames per fixture, captured in commit 542b81c before any v5 change.
- A solid with no `solid` content is now damaged data. The evaluator still falls back to the index
  colour, so evaluation stays total for a document that bypassed validation.
- `@mf/doc` now declares its `@mf/ir` dependency. It already imported `COMPOSITION_LIMITS` from it,
  and a foundation package is allowed by the layering rules. This adds no new external dependency.
- The audio demos (`app/demos.ts`) size solids through `scale` and set an unused `fill`, so they
  still draw the index colour at 100 × scale. Their look is preserved here. Making them use
  `solid` is logged as BUG-20.
- Evidence:
  - `tests/unit/schema-fixtures.test.ts`: v1–v4 open, migrate, round-trip and match all golden
    frames. Solids are baked at their stored index, reordering doesn't recolour, and a linear-input
    project keeps its colour. Mutations caught: a wrong index fails 6 tests, ignoring the input
    space fails 1, and the evaluator ignoring `solid.color` fails 1.
  - `tests/unit/schema-v5.test.ts`: validation, solid size and colour, in/out gating (groups too),
    anchor placement and pivot, and the particle start. Mutations caught: removing the gate fails
    2 tests, applying the anchor outside the TRS fails 1, and ignoring the particle start fails 1.

## Alternatives rejected

- **Optional `solid` with absence meaning "index colour".** That keeps BUG-11 alive for every
  existing project: reordering would still recolour old solids.
- **Recolour old solids to one default (D9 = B).** The owner chose to keep the existing look.
- **In/out as seconds.** Every other time in the document is in whole frames of the owning
  composition, and frame arithmetic stays exact at 29.97 fps (BUG-12).
- **Shift the whole layer's time by its in point.** That is a separate "start time" concept (the
  time a layer's own content begins), which no R3 feature needs. Only the particle simulation,
  which has internal state, starts at the in point.
