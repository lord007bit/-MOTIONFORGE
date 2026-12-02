# ADR-0024: R6 follow-ups: tone mapping (schema v9), OpenEXR maps and compressed glTF

Status: **accepted (2026-12-02)**, recorded with R7. It closes three of the four known limits R6
shipped with (R6_RESULTS, "Known gaps"). The owner asked that each limit be either completed or
moved to a named stage. The fourth limit, glTF animation, moves to R8 (plan R8.8). The same-session
3D scrub comparison joins R8.4.

## Context

R6 was signed off (PR #5) with these limits:

1. **No tone mapping.** A bright environment map clips highlights. Under the studio fixture
   (peak ≈ 3 450) at intensity 1, 78 % of a white sphere is flat white. Intensity was the only
   control.
2. **Static models only.** No animation, skinning or morph targets. No Draco, meshopt or KTX2.
3. **Radiance `.hdr` only.** No OpenEXR, which is the other common form environment maps are
   distributed in.
4. **3D scrub speed** was compared with the R5 run from the day before, not in the same session.

## Decisions

### F3: tone mapping is a scene setting, schema v9

- **Where it lives.** `Scene3D.toneMapping?: { operator, exposure }` sits on the scene, not on the
  environment. Tone mapping maps all of the scene's light, whatever its source, so a scene lit only
  by bright lights needs it too.
- **Operators.** `none | aces | agx | neutral | reinhard`: three's operators that need no tuning.
  Cineon and custom curves are left out. Exposure is in stops (±10) and is applied as `2^ev`, so
  the slider is perceptually even.
- **Absent and `none` mean the same.** Both draw exactly what v8 drew. The command removes the
  field when the user picks *None*, so a scene that turned tone mapping off saves the same bytes as
  one that never had it. The scene hash treats the two as equal, so the preview does not redraw.
- **What is mapped.** Materials and the environment backdrop are mapped. The solid background
  colour is not: it is a compositing colour, and BUG-45 pinned it to the exact authored bytes. A
  GPU test keeps both rules.
- **How.** three applies `toneMapping` only when it renders to its output (the canvas), never to
  a render target. Every MotionForge 3D render goes into an MF-owned target (viewport, preview and
  export share `Scene3DRuntime`). The bridge therefore renders through three's
  `DirectRenderPipeline` with that target set as the output target. It sets `outputColorSpace` to
  linear, because the `rgba8unorm-srgb` target already encodes (BUG-45). Without that the image
  would be encoded twice: a GPU test checks Reinhard's exact bytes and catches it.
- **Schema v9, version-only migration.** A v8 reader would drop the field and draw a tone-mapped
  scene clipped. That is a misreading, which is the plan's rule for a version change (§6.4), as
  with v6, v7 and v8. A v8 fixture (`tests/fixtures/schema/v8-project.json`) was captured with
  the v8 app, at the R6 sign-off commit, before any v9 change. It has a model asset and object and
  an environment asset with its settings, and its golden frames were taken at that commit. It
  migrates losslessly. **R7.7's per-composition audio therefore becomes v10.**

### F2: OpenEXR environment maps, no new dependency

- **Decoder.** three's `EXRLoader` (MIT, already shipped with `three`). It handles every standard
  compression (none, RLE, ZIPS, ZIP, PIZ, PXR24, B44, B44A, DWAA, DWAB), scanline or tiled,
  half or float, RGB(A) or luminance.
- **Our own header check.** `exr.ts` reads the header before decoding and refuses with a sentence:
  deep data, version ≠ 2, no colour channels, a truncated header, and anything over the caps. It
  also reports what it changed: a multi-part file uses its first part, and non-finite values are
  set to 0.
- **Shared limits.** An EXR goes through the same limits, aspect check and reduction as an `.hdr`.
  To the document it is the same `environment` asset, with `mimeType: image/x-exr`. No schema change.
- **Tested against the reference writer.** The reader is tested against files written by the ASF
  OpenEXR library, not by three, so a row flip that writer and reader share cannot pass.

### F4: Draco and meshopt are decoded; KTX2/Basis stays refused

- **meshopt** (`EXT_meshopt_compression`, with `KHR_mesh_quantization`). three's
  `meshopt_decoder.module.js` (MIT, about 29 KB with its WebAssembly embedded), set on the loader.
- **Draco** (`KHR_draco_mesh_compression`). three's bundled copy of Google's decoder: the glTF
  build, Apache-2.0, 58 KB wrapper and 192 KB `.wasm`.
  - **Why not `DRACOLoader`.** It decodes in workers built from blob URLs and fetches its decoder
    from a path. Neither fits `parseModel`, which is a pure function of the bytes that unit tests
    run in Node.
  - **What we do instead.** `draco.ts` decodes on the calling thread. The app emits the two files
    through Vite and fetches them **on first use** only, so a project with no Draco model never
    downloads them. A failed fetch is not cached.
  - **Licence.** Apache-2.0 is compatible. The notice goes into the R8.7 licence list.
- **No new package.** The decoders are files inside `three`, which is already a dependency, so
  §4.2's one-ADR-per-dependency rule is satisfied by this record.
- **KTX2/Basis textures stay refused.** They need the KTX2 transcoder and a renderer-specific
  upload path, and our textures are decoded to RGBA8 by the app's own decoder. The refusal now
  advises re-exporting with PNG or JPEG textures. It is listed in R8.7's known limitations.
- **BUG-51, found while doing this.** `KHR_texture_transform` was listed as tolerated but silently
  ignored. gltfpack relies on it to undo UV quantization, so its files drew their texture at the
  wrong scale, and hand-authored atlases were wrong too. It is now baked into each mesh's UVs. The
  rotation sign follows the spec's worked example.

## Consequences

- R7.7's schema bump is v9 → v10.
- `parseModel` gains `options.draco`. The app passes its lazy loader. Without one, a Draco file is
  refused with a sentence before the loader runs.
- The R6 capability table now reads:
  - tone mapping: yes;
  - EXR maps: yes;
  - Draco and meshopt: yes;
  - KTX2: no;
  - animation: R8.8.
