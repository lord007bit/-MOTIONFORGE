# Model fixtures

The three uncompressed files are **generated in-house** by `tools/make-model-fixtures.mjs`, from code in this
repository; the two compressed ones are the in-house crate passed through the standard tools (below). No third-party asset, scan or texture is included. They carry the repository's licence.
`node tools/make-model-fixtures.mjs --check` rebuilds them and fails if the committed bytes differ.

| File | Contents | Used by |
|---|---|---|
| `textured-crate.glb` | A 1 m cube with an embedded 64×64 orange (235, 120, 20) / blue (30, 70, 200) checker as its base-colour texture, and a red pyramid "roof" (a second mesh and material) at y 0.5. 18 triangles, 2 meshes, 1 texture. | `unit/scene3d-gltf`, `unit/scene3d-model-doc`, GPU `scene3d-model`, e2e J4 |
| `animated-rig.glb` | R8.8: everything glTF animation does, small enough to check by hand. An orange 0.4 × 2 m column skinned to two joints (Rig, Elbow at y 1), a blue 0.6 m square "Flag" with one morph target, and two clips: **Bend** (2 s, LINEAR: the elbow turns 0° → 90° → 0° about Z, the flag rises 0.5 → 1.1 m) and **Wave** (1 s: a CUBICSPLINE morph weight, a STEP translation of the root). Passes the Khronos glTF validator with no errors or warnings. | `unit/scene3d-animation`, `unit/scene3d-animation-doc`, e2e `r8-animation` |
| `green-triangle.gltf` | One triangle with base colour (0.1, 0.8, 0.2), its buffer embedded as a `data:` URI (the `.gltf` JSON form). | `unit/scene3d-gltf` |
| `textured-crate-draco.glb` | The crate, Draco-compressed (R6 follow-up F4): `gltf-pipeline -d` (gltf-pipeline 4.3.1, Draco encoder defaults: 14-bit positions, 10-bit normals, 12-bit UVs). 2 648 bytes. SHA-256 `79784731…65779`. | `unit/scene3d-gltf-compressed`, GPU `scene3d-model` (F4), e2e J4 (F4) |
| `textured-crate-meshopt.glb` | The crate, meshopt-compressed and quantized (F4): `gltfpack -cc -kn -km` (gltfpack 1.3.0). Quantized UVs come back through `KHR_texture_transform` (scale ≈ 16), which is what BUG-51 was about. 3 364 bytes. SHA-256 `8b94b816…cc843`. | same |

The plan (§R6, testing requirements) asks for fixtures that are "small, licence-clean, created
in-house or CC0". These are in-house. The one CC0 file, the R6.7 environment map, is described in
`tests/fixtures/environments/README.md`.

## Compressed variants (F4)

Regenerate from the committed crate (needs npm; not in CI):

    npx -y -p gltf-pipeline@4.3.1 gltf-pipeline -i tests/fixtures/models/textured-crate.glb -o tests/fixtures/models/textured-crate-draco.glb -d
    npx -y -p gltfpack@1.3.0 gltfpack -i tests/fixtures/models/textured-crate.glb -o tests/fixtures/models/textured-crate-meshopt.glb -cc -kn -km

gltfpack's output is byte-for-byte reproducible; gltf-pipeline's Draco output can differ by a few
bytes between runs (its encoder is not deterministic), so the tests assert on what the file
decodes to — the same triangles and textured surface as the uncompressed crate — never on its bytes.
The tools are only used to make the files; neither is a dependency of the app.
