# Model fixtures

Both files are **generated in-house** by `tools/make-model-fixtures.mjs`, from code in this
repository. No third-party asset, scan or texture is included. They carry the repository's licence.
`node tools/make-model-fixtures.mjs --check` rebuilds them and fails if the committed bytes differ.

| File | Contents | Used by |
|---|---|---|
| `textured-crate.glb` | A 1 m cube with an embedded 64×64 orange (235, 120, 20) / blue (30, 70, 200) checker as its base-colour texture, and a red pyramid "roof" (a second mesh and material) at y 0.5. 18 triangles, 2 meshes, 1 texture. | `unit/scene3d-gltf`, `unit/scene3d-model-doc`, GPU `scene3d-model`, e2e J4 |
| `green-triangle.gltf` | One triangle with base colour (0.1, 0.8, 0.2), its buffer embedded as a `data:` URI (the `.gltf` JSON form). | `unit/scene3d-gltf` |

The plan (§R6, testing requirements) asks for fixtures that are "small, licence-clean, created
in-house or CC0". These are in-house. The one CC0 file, the R6.7 environment map, is described in
`tests/fixtures/environments/README.md`.
