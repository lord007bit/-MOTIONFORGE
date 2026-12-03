# ADR-0026: glTF animation, skinning and morph targets (R8.8, schema v11)

Status: **accepted (2026-12-03)**, R8.8. Rescoped from R6 (ADR-0024 §"Static models only").

## Context

Through R7 an imported model was drawn in its stored shape. The import parsed and then dropped
the file's animations, skins and morph targets, and listed them as left out. The plan (R8.8)
asks for one clip per model object, with speed, offset and loop. It must cover node TRS,
skinning and morph targets; caps must be refused with a sentence; and **the pose must be a pure
function of the document**, so the preview, the 3D viewport and every export draw the same
frame.

## Decision

1. **Poses are computed on the CPU, in float64, by our own code** (`packages/engine/scene3d/src/animation.ts`).
   We do not use three.js's `AnimationMixer`, `SkinnedMesh` or GPU morphing. The mixer holds
   time as state and advances by deltas, so a scrubbed frame would depend on the frames
   visited before it. Our function takes `(model, clip, time)` and returns the world matrix of
   each mesh, plus deformed positions and normals for skinned or morphed meshes. It is tested
   against hand-computed values for all three glTF interpolations: LINEAR (with spherical
   rotation on the shorter arc), STEP, and CUBICSPLINE (tangents scaled by the key interval).
2. **Skinned vertices end in model space.** The skinned mesh's own matrix is then the identity,
   as glTF specifies (a skinned mesh ignores its node transform). A morphed or skinned object
   owns its deformed `BufferGeometry` and updates it in place; when it returns to rest, the
   shared, cached geometry is used again. The cache never holds a deformed copy.
3. **Clip time comes from the document.**
   `time = (layerFrame − offsetFrames) × fpsDenominator × speed / fpsNumerator`, where
   `layerFrame` is the composition frame minus the layer's `startFrame`. With `loop`, the time
   wraps into `[0, duration)`, backwards too. Without it, the time is held at the clip's ends.
   This happens in `@mf/eval` (`modelClipTime`), so the IR carries `{ clip, time }`. The pose is
   then a function of the IR. The time and clip are part of the 3D layer's content hash, so a
   paused preview redraws when they change.
4. **Schema v11** adds an optional `SceneObject.animation: { clip, speed, offsetFrames, loop }`,
   on model objects only:
   - `clip` is an index into the file's animations, 0–1023;
   - |`speed`| ≤ 10, and a negative speed plays backwards;
   - |`offsetFrames`| ≤ 10⁶.

   The v10 → v11 migration only changes the version number. A pre-v11 project has no
   `animation`, so its models are drawn at rest exactly as before. The v10 schema fixture and
   its goldens, captured before any v11 change, check this.
   - **Load:** validation is strict, with one sentence per field.
   - **Scene reader:** repairs what it can (it clamps speed and offset) and drops what it cannot
     (a clip that is not an index), saying "drawn at rest".
   - **Missing clip:** when the clip is not in the model, the object is drawn at rest, and the
     evaluator says so in the skipped notes.
5. **Caps**, refused at import with a sentence: 128 joints per skin, 16 morph targets per mesh.
   For example: "A skin in the model has N joints; the limit is 128. Simplify its skeleton and
   export again."
6. **UI.** The 3D viewport's model inspector has an Animation group:
   - a clip select listing the file's clips by name and length, plus "None (at rest)";
   - speed, a "start at frame" offset, and loop.

   All are keyboard-operable. The clip select and the loop box are native controls; speed and
   "start at frame" are `@mf/ui`'s `NumberField` (since R8.1, BUG-67: they first committed on
   every keystroke, one undo entry per character). One `setModelAnimation` command
   changes them; it clamps values to the schema's limits and is undoable.

## Consequences

- CPU skinning costs O(vertices × 4 joints) per changed frame and object. Caching by
  `clip@time` means a paused or repeated frame costs nothing. This was not measured on large
  rigs. The caps bound the joint count, but the 500k-triangle model cap still applies to the
  vertex count. R8.4 (performance) owns any measurement.
- A clip that animates a node no mesh depends on has no visible effect. Cameras and lights
  in the file are still not imported.
- **Fixture:** `tests/fixtures/models/animated-rig.glb` is generated in-house and passes the
  Khronos validator with no errors or warnings. It covers a skin, a morph target and all three
  interpolations.
- **Tests:**
  - `tests/unit/scene3d-animation*.test.ts`, `tests/unit/model-animation-fields.test.tsx` and
    `tests/unit/scene3d-hash.test.ts`;
  - `tests/e2e/r8-animation.spec.ts`: the preview at frames 0, 15 and 30, a backwards scrub,
    and the PNG ZIP export compared with the preview at the same three frames.
  - `tests/gpu/scene3d-model.spec.ts` ("R8.8: glTF animation goldens"): golden centroids at
    frames 0, 15 and 30 through the shipping runtime. Frame 30 is byte-identical whether it is
    rendered first or after other frames. The loop's frame 60 is byte-identical to frame 0, and
    so is the same object with no clip (a pre-R8.8 project).
- **Mutation checks:** 25 of 25 mutations were killed, after two fixture blind spots were fixed
  (see `docs/renovation/R8_RESULTS.md`). The e2e also kills the "hash ignores the pose"
  mutation.
