# Stage 4 entry baseline

Recorded before any Stage 4 code was written, by running the commands rather than
reading previous reports.

| Check | Result |
|---|---|
`npx tsc -p tsconfig.check.json --noEmit` | 0 errors |
`npx vitest run` | 424 passed / 424, 19 files |
`npx playwright test` | 41 passed / 41 |
`npx playwright test --config playwright.gpu.config.ts` | 34 passed / 34 |
`npx depcruise --config tools/dependency-cruiser.cjs apps packages` | no violations, 118 modules, 185 deps |
`npm run build` | success, 83.69 kB JS gzip |

## Source control

`git rev-parse` fails: **there is no git repository in this workspace.** A commit
hash cannot be recorded because none exists. The baseline is therefore the file
tree itself plus the results above. Every "git diff summary" in Stage 4/5 reports
is replaced by an explicit file-level change inventory, and that substitution is
stated wherever it applies rather than being papered over.

## Verified implementation state (read, not assumed)

- `@mf/ir` is at `RENDER_IR_VERSION = 1` with a single node type,
  `SolidNode` (`kind: 'solid-rect'`), and an `EvaluatedFrame` holding a flat
  `nodes` array. **No shape, mask, effect, group or nesting concept exists.**
- `@mf/render` compiles one raster pass of NDC triangles, one target, a single
  `dependsOn` entry. `DrawCommand` carries 6 vertices + a premultiplied colour.
  **No second pass, no blend state, no offscreen target.**
- `@mf/gpu` has one pipeline (`QUAD_WGSL`), one vertex buffer, no bind groups, no
  render targets beyond the swap-chain target view. Blend is fixed in
  `createRasterPipeline`.
- `@mf/doc` is schema **v2**: `Layer { id, name, kind: 'solid'|'text'|'shape',
  visible, locked, transform }`, `Composition { id, name, settings, layers,
  tracks }`, `ProjectDocument { kind, schemaVersion, id, createdAt, updatedAt,
  name, compositions }`. `kind: 'shape'` exists but **renders nothing**: the
  evaluator drops every layer whose kind is not `solid`.
- `@mf/eval` maps layers 1:1 to `SolidNode`s with a hard-coded 100×100 rect and a
  hue derived from layer index.
- `@mf/persistence` stores **opaque strings** under opaque keys, one keyspace
  (`records`). No asset bytes, no journal, no metadata/document split.
- `@mf/project-store` has `list/open/save/remove/readRaw`. **No save-as,
  duplicate, delete-with-confirmation, autosave or recovery.**
- Colour: linear premultiplied is already the documented IR contract and the
  shader encodes to sRGB once. There is **no `ColorConfig`, no document colour
  property, and no output-transform configuration**. The Stage 3 report records an
  open limitation (§9.2) about encode-then-premultiply ordering.

## Existing reusable functionality (kept, not rewritten)

`@mf/anim` (sole animation authority), `@mf/editor-core` command bus + undo,
coordination layer, timeline, graph editor, gizmos, `@mf/render-ref` reference
oracle, golden harness (`tests/golden/png.ts`, manifest pattern), persistence
adapter interface, boundary tests, and every Stage 1–3 test.
