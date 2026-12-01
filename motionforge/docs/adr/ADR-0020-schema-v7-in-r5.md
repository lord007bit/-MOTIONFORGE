# ADR-0020: Schema v7 lands in R5 (track mattes and the R5 effects); R6 moves to v8

Status: **accepted in R5 (2026-11-30)**, subject to the R5 owner sign-off.

## Context

Plan §6.4 planned *"v7 in R6: model assets and objects, texture bindings"* and said *"R5 and R7
should need no bump; if one is required, it's the stage's single bump."*

R5.3 and R5.4 need document fields that v6 cannot express:

- **Track mattes:** a layer refers to another layer whose alpha or luma (normal or inverted) masks
  it. v6 has no field for this, and a matte is a relation between two layers, so it is not an
  effect parameter.
- **Effects** `glow`, `gradient-ramp`, `fill` and `tint`: new `EffectType` enum values. A v6
  validator rejects an unknown type, so a v7 project opened by a v6 build would fail loudly (as it
  should), and a v6 project cannot contain them.
- **A second effect colour** (`Effect.secondaryColor`) for the ramp end and the tint "map white
  to" colour. Option params such as the ramp `shape` are ordinary numeric params and need no
  schema field.

Graph parameter animation (R5.1, ADR-0018) needs **no** schema change.

## Decision

1. **R5 takes the stage's single bump: v6 → v7.**
   - `Layer.matte?: { layerId, mode: 'alpha' | 'alpha-inverted' | 'luma' | 'luma-inverted' }`.
   - The four effect types are added to the enum, and `Effect.secondaryColor?` is added.
   - Validation rejects a matte that points at itself, or at a layer that is not in the same
     composition.
2. **The migration only bumps the version.** Every addition is optional or a new enum value, and
   its absence means exactly what it meant in v6. `schema-fixtures.test.ts` asserts that the
   migrated v6 fixture equals the original apart from `schemaVersion`. The fixture
   (`tests/fixtures/schema/v6-project.json`, with a graph layer, typed tracks, parenting, a precomp,
   masks and effects) renders byte-identically to the golden frames captured with the **v6**
   evaluator at e49110a, before any R5 change. Fixtures v1–v6 all migrate and round-trip.
3. **R6's planned bump becomes v8**, still one bump in R6. Plan §6.4 is updated to say so.

Alternative rejected: **defer mattes and the new effects to avoid a bump.** Mattes and the R5
effect set are R5's core deliverables (GAP-07), so deferring them would defer R5 itself. Folding
them into R6's bump would put two unrelated feature sets in one migration and break "one bump per
stage" in spirit if not in letter.

## Consequences

- A v7 project opened in a pre-R5 build is refused by the validator with a version error, never
  half-loaded.
- R7 should still need no bump. If it does, that bump is v9.
