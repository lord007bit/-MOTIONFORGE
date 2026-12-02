# ADR-0022: Schema v8: imported glTF models as assets and scene objects (R6.5)

Status: **accepted in R6 (2026-12-02)**, subject to the R6 owner sign-off.

## Context

R6.5 imports glTF 2.0 models (`.glb`, or `.gltf` with embedded `data:` buffers) and draws them in
the 3D viewport, the composition preview and export. ADR-0020 moved R6's planned bump to **v8**.

The document needs to say three things:
- an asset is a model;
- what the import measured about it;
- which scene object shows which model.

The renderer needs the parsed geometry and textures, but those must not live in the document.

## Decision

1. **v7 → v8, version only.** All the additions below are optional fields or new enum values.
   - `DocumentAsset.kind` gains `'model'`. Model assets carry `DocumentAsset.model`
     (`DocumentModelMeta`: container, meshes, triangles, materials, textures, bounds), which the
     importer measures from the parsed file. A model has `width`/`height` 0, as audio does.
   - A scene object may have `primitive: 'model'` and then names its asset in `modelAssetId`.
     `'model'` is deliberately **not** in `PRIMITIVE_KINDS`. The primitive pickers list only real
     primitives, and a model object cannot be switched into a box by mistake.
   - Validation:
     - refuses a model asset without metadata, or with a pixel size;
     - refuses a model object that names no asset, an undeclared asset, or a non-model asset
       (BUG-46). This is the rule a layer's image `assetId` already follows.
2. **Parsed data lives outside the document.** The model bytes are stored in the existing byte store
   under the asset id, and travel inside the project package. `useDecodedModels` parses them once
   per session into plain arrays (no three.js objects, so ADR-0006 holds). The same map feeds the
   viewport, the preview and export, so all three draw the same parse.
   - Before the parse finishes, evaluation says so per object: "the model for “…” is not loaded, so
     that object draws nothing". It does not draw a placeholder.
3. **Parsing:**
   - `GLTFLoader` from `three/addons` (MIT, already a dependency through three), so no new
     package.
   - Embedded images are decoded by `decodeImage`, the same decoder image import uses. They are
     uploaded as sRGB (base colour) or linear (normal, roughness) textures.
   - Caps: 32 MB, 500,000 triangles, 256 meshes, 16 textures, 4096 px per texture side.
   - Refused with a sentence:
     - over a cap;
     - not glTF;
     - external buffer or image files (they cannot travel with the project);
     - Draco or meshopt compression, or any other required extension that is not supported.
   - An undecodable texture is dropped with a warning; the mesh still draws.
4. **Environment maps ride the same bump (R6.7).** The HDRI gate was met (ADR-0023), in the same
   stage, so its additions are part of v8 rather than a v9:
   - `DocumentAsset.kind` gains `'environment'`: a Radiance `.hdr` equirectangular map. It needs no
     metadata record; `width`/`height` are the decoded size and `mimeType` is `image/vnd.radiance`.
   - `Scene3D.environment` (optional, may be `null`): `{ assetId, intensity, background }`.
     Intensity is clamped to 0–10 on read.
   - Validation refuses an environment that names no asset, an undeclared asset, or a
     non-environment asset — the BUG-46 rule again.
5. **Placement:**
   - The model goes at the origin, at scale 1, named after the file.
   - *Place* puts it into the selected 3D layer. With none selected, it makes a new 3D layer with
     the model, a key light and a camera.
   - The material and texture controls are hidden for model objects (the file's materials are
     drawn). Opacity still applies and is animatable.

Postponed, as the plan says: animations, skinning and morph targets. Also postponed: the file's
cameras and lights, points and lines, the metalness and occlusion maps, texture transforms and
alpha masking. A model that uses any of them still imports, as its static base shape, and the
import names what was left out.

## Consequences

- A v8 project opened by a v7 build is refused with a version error. Without the bump, a v7
  reader would draw every model object as the default box.
- Fixtures v1–v7 migrate and round-trip. The v7 fixture's golden frames (captured before any R6.5
  change) still match byte for byte.
- R7 should need no bump; if it does, that bump is v9.
