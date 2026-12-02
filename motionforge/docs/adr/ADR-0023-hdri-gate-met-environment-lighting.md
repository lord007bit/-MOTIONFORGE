# ADR-0023: The HDRI gate is met; HDR environment lighting ships in R6 (R6.7)

Status: **accepted in R6 (2026-12-02)**, subject to the R6 owner sign-off.

## Context

The plan makes HDRI conditional (§4.2, decision C9): it goes ahead only after glTF import ships
**and** "imported PBR materials are visibly under-lit with the existing lights". R6.7 names the
means: `RGBELoader` plus PMREM from `three/addons`, and a single CC0 (Poly Haven) test file.

R6.5 shipped glTF import, so the first half holds. The second half needed a measurement, not an
impression.

## The measurement

**Scene.** The one the app itself builds when a model is placed: `create3dLayerWithModel`, with its
default directional light (intensity 2 at [3, 5, 4]), its camera, and the default ambient
(0.03, intensity 1). This is GPU fixture case `model-placed`. The fixture's other scenes use their own
brighter key light, so they are not evidence about the defaults.

**Model.** The fixture crate, textured orange (235, 120, 20) and blue. A second case,
`model-placed-metal`, is the same crate with every material set to metalness 1, roughness 0.4. Many
real glTF models are metallic in part.

**Metric.** `orangeLit`: for every pixel in the orange colour band, its linear red divided by the
texture's own linear red. 1 means the surface shows its albedo; 0 means black.

**Threshold.** Set before measuring: a 95th percentile below **0.5** counts as visibly under-lit.

**Result** (SwiftShader, `tests/gpu/scene3d-model.spec.ts`, logged as `HDRI-GATE`):

| Case | orangeLit p50 / p95 | Centre pixel (sRGB) |
|---|---|---|
| Dielectric crate, default light | 0.36 / 0.37 | (149, 77, 28) |
| Metallic crate, default light | 0.07 / 0.09 | (70, 31, 3), nearly black |
| Metallic crate, default light + studio environment | 1.20 / 1.20 (clipped) | (255, 193, 50) |

Both cases without an environment are below the threshold, and the metallic one is far below it.
A metal has no diffuse term: it only reflects its surroundings, and with no environment those
surroundings are black except for one light's highlight. **The gate is met.**

The gate test asserts the "under-lit" side (p95 < 0.5 and < 0.2). If the default lighting is ever
changed to fix this another way, that test fails and this ADR must be revisited.

## Decision

1. **Format: Radiance `.hdr` only.**
   - Decoded by three's `HDRLoader` (MIT; the plan's `RGBELoader`, renamed in r170 with the old
     name kept as an alias), to 32-bit floats. No new package.
   - Refused with a sentence, after reading only the header:
     - OpenEXR;
     - not Radiance;
     - XYZ pixels;
     - a non-standard orientation;
     - not 2:1;
     - wider than 4096 px;
     - over 64 MB;
     - truncated pixel data. three does not catch a short flat file, so the parser checks the
       pixel count itself.
   - Maps wider than 2048 px are halved in linear light, and the import says so.
2. **Document (schema v8, ADR-0022 §4).**
   - An asset of kind `'environment'`.
   - `Scene3D.environment = { assetId, intensity 0–10, background }`.
   - It travels in the package like a model, and a package missing it is refused.
3. **Evaluation.**
   - Decoded maps are supplied by the caller (`EvaluateOptions.environments`), as parsed models
     are. The evaluator stays a pure function.
   - A scene whose map has not decoded yet draws lit by its lights only, and reports "the
     environment map is not loaded, so the scene is lit by its lights only" through the skipped
     channel, so export names it too.
   - The scene hash includes the map id, intensity, background flag and whether it has loaded.
     Without that, a paused preview would keep the frame drawn before the map decoded.
4. **Rendering.**
   - The map becomes a half-float equirectangular `DataTexture`. Half float because `rgba32float`
     is not filterable on WebGPU without an optional feature. Rows are flipped to three's v = 1 at
     +Y.
   - The texture is set as `scene.environment`, with `environmentIntensity`. three's node renderer
     prefilters it (PMREM) per roughness. This answers the plan's "verify WebGPU-renderer
     compatibility first": verified on the shipping `Scene3DRuntime`.
   - "Show as background" also sets `scene.background`, which makes the layer opaque.
   - Up to 4 maps are cached per scene cache, least recently used evicted and disposed.
5. **UI.**
   - Media: "Import HDR environment…", and a *Use* button that lights the selected 3D layer.
   - The 3D scene panel: map selector (or None), intensity, "Show as background", and a status
     line ("Lit by …", "Loading…", or why the map could not be decoded).
   - Every control is one undo entry.
6. **Fixture.** One CC0 file: Poly Haven's *Studio Small 03*, reduced to 256 × 128 (128 KB) by
   `tools/make-hdri-fixture.mjs`, with its provenance in `tests/fixtures/environments/README.md`.

## Evidence

- **Unit:** `tests/unit/scene3d-environment.test.ts`, 27 tests. It covers:
  - decoder refusals and decoding, reduction;
  - schema, validator, commands, evaluator, hash;
  - the scene graph: texture, orientation, background, LRU;
  - the package.
- **GPU:** `tests/gpu/scene3d-model.spec.ts`, 5 new tests:
  - the gate;
  - the metal crate lit by the studio;
  - orientation: a sky-above map lights a matte sphere's top at 0.79 against 0.40 below;
  - background: corner (38, 73, 46, 255) against a transparent clear;
  - not loaded.
- **e2e:** J4 R6.7 journey (`journeys.spec.ts`):
  - a refused file;
  - import;
  - *Use*;
  - the preview's mean brightness rising;
  - the background;
  - undo and redo;
  - save and reload with the map decoded again.

  Run `--repeat-each=3`: 3/3 passed.
- **Mutations:** 19/19 killed:
  - 14 against the unit tests;
  - 3 against the GPU spec: no row flip, environment never set, background never set;
  - 2 against the journey: no decode after reload, hash without the loaded flag.

## Consequences and limits

- **No tone mapping.** Pixels are linear light encoded to sRGB, like every other layer. A bright
  map (the studio fixture peaks near 3,450) clips highlights at intensity 1, visible on the metal
  crate. Intensity is the exposure control. A tone-mapping option would be a new decision.
- **No OpenEXR, no image rotation of the map, no per-object environment.** Postponed.
- **Memory.** A 2048 × 1024 map is 32 MB as floats on the main thread and 16 MB on the GPU.
