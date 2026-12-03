# R6 results: 3D workspace

Stage R6 of `MotionForge - Audit and Renovation Plan.md` (§8). Completed 2026-12-02 and awaiting the
owner's sign-off. R1–R5 are signed off.

**Base:** branch `arena/97d7295c-motionforge` at `47805e9` (R5 signed off and audited).

**Environment** (same as R5):
- Intel Xeon @ 2.60 GHz, 2 vCPU, shared sandbox;
- Node v20.20.2;
- local browser: Chromium 147 headless with a SwiftShader (software) WebGPU adapter. CI and the
  profiling harness use Playwright's pinned Chromium.

No hardware-GPU numbers are claimed.

## Sub-stages

| Task | What shipped | Commit |
|---|---|---|
| R6.4 | **3D key authoring** through the R4 property registry (`scene3dProperties`): object position, rotation, scale and opacity; light position, rotation and intensity; camera position, rotation, and FOV or ortho height. They get timeline rows, key move, paste, delete and drag; viewport edits key at the playhead. BUG-42 (static opacity ignored). | `3ee6b71` |
| R6.6 | **On-demand viewport:** it draws only when `hashSceneNode` of the render node changes (view camera and size included), coalescing renders. `data-render-count` proves an idle viewport draws nothing. BUG-43 (the 32-bit scene hash collided). | `3ee6b71` |
| R6.1 | **Ray-cast picking** for objects, light glyphs and camera glyphs (`view.ts`, checked against three). Shift adds; the outliner stays in sync. The editor orbit camera renders the viewport. | `3ee6b71` |
| R6.2 | **Gizmo:** screen-space translate / rotate / scale, local or world axes, snapping, one undo entry per drag, Escape cancels. The nudge buttons stay as the keyboard alternative. A custom gizmo, not `TransformControls`: the overlay is DOM, sized in screen space, and needs nothing from the WebGPU renderer. | `3ee6b71` |
| R6.3 | **Texture slots** (base colour, normal, roughness) bound to image assets, with swatches. The viewport evaluates with the same decoded images as preview and export. BUG-44 (textures never reached a material); BUG-50 (library images could not be picked). | `3ee6b71`, final R6 commit |
| R6.5 | **glTF/GLB import**, schema v8 (ADR-0022). Covers:<ul><li>a `'model'` asset kind and a `'model'` primitive;</li><li>`GLTFLoader` from `three/addons`;</li><li>static meshes, PBR materials, embedded textures;</li><li>caps: 32 MB, 500k triangles, 256 meshes, 16 textures, 4096 px;</li><li>refusals with sentences;</li><li>placement from Media or the viewport.</li></ul>Defects: BUG-45 (sRGB on 3D layers), BUG-46, BUG-47, BUG-48. | final R6 commit |
| R6.7 | **HDR environment lighting**, gate met (ADR-0023). Radiance `.hdr` via `HDRLoader` (the current name of `RGBELoader`), PMREM by three's node renderer, intensity, "show as background", and one CC0 fixture. | final R6 commit |
| UX track | Keyboard walkthrough, axe, screenshots (`e2e/ux-r6`). BUG-49 (dialog focus), import button target size, the environment status line. | final R6 commit |

### Design notes

**One decoded asset, three consumers.** A parsed model and a decoded environment map are each held
once, in `useDecodedModels` / `useDecodedEnvironments`. They feed the 3D viewport, the preview and
export through the evaluator's `models` / `environments` options. The evaluator stays a pure
function: an asset it is not given is "not loaded". That is named in the skipped channel, and the
scene hash includes it, so the frame redraws when the asset arrives.

**An asset that is used is declared.** Using a library item writes the item into the document's
asset manifest, in the same undo entry. This covers placing a model, lighting a layer with a map, and,
since BUG-50, picking a library image for a texture slot. The manifest is what a package carries,
and what names a missing file on open.

**Placement.** "Place" on a model adds it to the selected 3D layer, or else creates a 3D layer with
the model, a light and a camera. "Use" on a map lights the selected 3D layer. With no 3D layer
selected it refuses: "Environment maps light 3D layers. Select a 3D layer first."

**Colour.** three renders linear light. Each 3D layer is encoded to sRGB once, on its way into the
compositor, like every other layer (BUG-45). There is no tone mapping. That is a limit, below, not an
oversight: the compositor works in display-referred sRGB, and a tone mapper would change every
existing 3D golden.

## Every R6 defect, with its test

All of these are in plan §3.1.

| ID | Sev | Defect | Failing-first test | Mutations |
|---|---|---|---|---|
| BUG-42 | Medium | A 3D object's static opacity was ignored (only animated opacity reached the renderer) | `unit/scene3d-registry` | in R6.1–R6.6's 25/25 |
| BUG-43 | Medium | The 32-bit scene hash collided, so the on-demand viewport and the preview's 3D cache could skip a changed scene | `unit/scene3d-hash` | in 25/25 |
| BUG-44 | High | Material textures never reached a material (the cache factory rebuilt it with every slot `null`) | `unit/scene3d-textures` | in 25/25 |
| BUG-45 | High | Every 3D layer reached the screen without its sRGB encoding | GPU `scene3d-model` "BUG-45", `unit/scene3d-runtime-targets` | 2/2 (`runtime-unorm-target`, `port-clear-linear`) |
| BUG-46 | Low | A model object naming no asset, or a missing or non-model one, loaded silently and drew nothing | `unit/scene3d-model-doc` | in R6.5's 10/10 |
| BUG-47 | Medium | A late 3D render replaced a newer preview frame; in J4 a reloaded model intermittently never appeared | `unit/preview-loop-3d-order` | in 10/10 |
| BUG-48 | Medium | A 3D render requested while the runtime was starting was refused, and the refusal stood | `unit/scene3d-export-startup` | 1/1 |
| BUG-49 | Medium | Every modal dialog pulled focus back to its first control whenever the app re-rendered; J4 typed "320180" into Width | `unit/dialog-focus` | 1/1 |
| BUG-50 | Medium | Texture slots offered only images already declared in the document, so an image just imported into Media (as the panel advises) could not be picked | `unit/scene3d-textures` "[BUG-50]", `e2e/ux-r6` walkthrough | 2/2 (command, App wiring) |

**Found and fixed inside new R6.7 code, before it shipped** (not registered as defects):
- three's `HDRLoader` silently returns short pixel data for a truncated flat `.hdr`. The parser
  now checks the pixel count, and says "The .hdr pixel data could not be read (118 of 128 pixels
  present). The file is damaged." (`unit/scene3d-environment`).
- The scene panel's intensity slider stopped at 4 while the schema allows 10. A document with
  intensity 7 would have shown the slider pinned at 4. The slider now uses the schema's maximum,
  `ENVIRONMENT_INTENSITY_MAX`.

**Test gap found while writing this document** (the app was right). `r6-3d-direct` clicked the
camera glyph only *if* it was on screen (`if (await camera.count())`), so camera picking, which the
acceptance criterion names, could have gone unchecked. It is now asserted: the glyph must be on
screen, clicking it selects the camera, and the outliner follows. Mutation: a picker that ignores
cameras is killed (1/1).

**Test defect found while extending J4** (the app was right). The R6.7 journey read the preview as
soon as it said `ready`, plus two agreeing reads. A 3D frame publishes only when its asynchronous 3D
render finishes, so it sometimes measured the previous picture (once, the composition background
before the 3D layer arrived). Each read now polls for the picture it expects, so a defect fails as
a timeout carrying the last measurement. The journey's mutants are still killed (3/3), and it then
passed 3/3 with `--repeat-each=3`.

## Migration report (schema v7 → v8)

ADR-0022. A version-only migration: v8 adds optional fields and two asset kinds, and changes no
existing shape.
- `DocumentAsset.kind` gains `'model'` (with a `model` metadata record) and `'environment'`.
- A scene object may be `primitive: 'model'` with `modelAssetId`.
- `Scene3D.environment` is optional: `{ assetId, intensity 0–10, background }`.
- The v7 fixture (`tests/fixtures/schema/v7-project.json`, goldens `v7@000.png` and `v7@029.png`)
  migrates and renders unchanged (`unit/schema-fixtures`).
- Validation refuses dangling or wrong-kind references for models and environments.
- A package missing a referenced model or map is `MISSING_ASSET`.

## Acceptance criteria

| Criterion | Status | Evidence |
|---|---|---|
| Click-select and drag-transform work for objects, lights and cameras; each drag is one undo entry and survives save/reload (J4 extended) | **Met** | `e2e/r6-3d-direct` (5): picking of all three kinds, shift-add, empty-space clear, a drag as one undo entry, save and reload, a light dragged with snapping. J4: pick and drag the imported model, undo and redo. (Camera picking was asserted only conditionally until the final R6 commit; see below.) |
| A sample glTF under the caps imports and renders identically, within tolerance, in the viewport, the composition preview and PNG/WebM export. Oversized or invalid files are rejected with a message | **Met** | See the first list below. |
| Animated 3D properties authored in the UI export correctly (golden frames) | **Met** | J4 keys Position X from the property tree, then compares frames 0 and 10 of the export with the preview. The model moves right in all of them. GPU goldens, which in this repo are measured invariants as in `scene3d-golden`, cover the crate's colour families, coverage and exact emissive pixels. |
| The idle 3D viewport performs no continuous redraw (harness shows zero renders while idle) | **Met** | Harness `idleViewport3d`: **0** viewport renders, 0 preview 3D renders and 0 evaluations over 5 s idle, in scenes (e) and (f) (PROFILING.md § R6 check). `e2e/r6-3d-direct`: the counter stays constant after selection and after a playhead move to an unanimated frame. |
| R6.7, conditional: HDRI only if the §4.2 gate is met | **Gate met, shipped** | See the second list below. |

**glTF import (J4).** Imports the 18-triangle textured crate, then:
- places it, picks it, drags it, animates it;
- preview, viewport, an 11-frame PNG sequence and a WebM agree:
  - orange, blue and red shares within 0.08;
  - centre within 0.02;
  - coverage ratio 0.8–1.25;
- the model survives reload.

"A file that is not a glTF model, or is over a cap": a non-model file and a `.gltf` whose buffer
is a separate file are each refused with a sentence, and nothing is stored. The size, triangle,
mesh and texture-count caps each have their own refusal sentence, tested in `unit/scene3d-gltf`
(a texture over 4096 px is downscaled instead, and the import says so), for example "The model has 18 triangles; the limit is 17. Decimate it and
export again."

**R6.7 gate and environment lighting.** Gate measured in GPU `scene3d-model`:

| Case | orangeLit p95 (threshold 0.5) |
|---|---|
| Imported crate under the app's default light | 0.37 |
| Metallic crate under the default light | 0.09 |
| Metallic crate with the studio map | 1.20 |

The J4 R6.7 journey covers import, *Use*, the preview brightening, the background, undo and redo, reload,
and an exported still that matches the preview.

**Testing requirements** (plan: "GPU golden for imported model and textures; e2e J4; fixture glTF
files, small, licence-clean, created in-house or CC0"):
- **unit:**
  - R6.1–R6.4, R6.6: `scene3d-registry` 10, `scene3d-hash` 3, `viewport3d-view` 16, `scene3d-textures` 9;
  - R6.5: `scene3d-gltf` 20, `scene3d-model-doc` 14, `preview-loop-3d-order` 2,
    `scene3d-export-startup` 1, `scene3d-runtime-targets` 7;
  - R6.7: `scene3d-environment` 27;
  - BUG-49: `dialog-focus` 4.
- **GPU:** `gpu/scene3d-model`, 10 tests on the shipping `Scene3DRuntime`:
  - the crate with its texture and second mesh;
  - the transform on top of the model;
  - not loaded;
  - BUG-45 exact colours;
  - a texture on a primitive;
  - the HDRI gate;
  - four R6.7 cases.
- **e2e:**
  - J4: the glTF journey, refusals, and the R6.7 journey;
  - `r6-3d-direct` (5);
  - `ux-r6` (walkthrough, axe, screenshots).
- **Fixtures:**
  - `tests/fixtures/models/`: two in-house models, generated by `tools/make-model-fixtures.mjs`;
  - `tests/fixtures/environments/`: one CC0 map (Poly Haven *Studio Small 03*, 256 × 128), from
    `tools/make-hdri-fixture.mjs`.

  Both tools have a `--check` mode that runs in the pre-push list. Provenance is in each
  directory's README.

## Verification

Final local run, on the final R6 code:

| Check | Result |
|---|---|
| `tsc -p tsconfig.check.json` | clean |
| `lint:layers` (dependency-cruiser) | no violations |
| `vitest run` | **148 files, 2166 tests passed** |
| `vite build` | built |
| Stage-3 / Stage-12 scorecard `--check` | rc 0 / rc 0 |
| `make-model-fixtures --check`, `make-hdri-fixture --check` | match |
| `check-links` | 0 broken links |

**Full Playwright suite** on the final code: 278 tests; **244 passed, 30 skipped, 4 failed**. The
four are the known local-only failures: `gpu-unavailable`, `remediation-recording` and the two
`persistence` stage-5 image tests. These depend on this host's GPU-adapter and timing behaviour, and
pass in CI (R5_RESULTS lists the same four). `ux-r6`, `r6-3d-direct`, all of J4 (including the R6.7
journey with its export step) and the R6.5 refusals pass.

**GPU suite** on the final code: 104 tests; **100 passed, 4 failed**. The four are `render.spec.ts`
cases that also fail on this host on the unmodified code (checked during R6; environmental, and
they pass in CI). `scene3d-model` 10/10, `scene3d-golden`, the reference comparison and `p5-throughput`
(22 s) pass.

**Mutation checks** (every bug fix and new rule):

| Area | Result |
|---|---|
| R6.1–R6.4, R6.6, BUG-42–44 (commit `3ee6b71`) | 25/25 |
| R6.5: model in the graph, embedded base texture (GPU and unit), BUG-45 target and clear | 5/5, re-run on the final code |
| R6.5: BUG-46, BUG-47, BUG-48, caps | 5/5 |
| R6.7 unit: evaluator map and note, hash, graph flip / background / environment / intensity, validator kind, package reference, truncation, aspect, schema clamp, command clamp, LRU | 14/14 |
| R6.7 GPU: no row flip, environment never set, background never set | 3/3 |
| R6.7 e2e: no decode after reload, hash without the loaded flag, export without the maps | 3/3 |
| R6.1 camera picking (assertion made unconditional) | 1/1 |
| BUG-49 | 1/1 |
| BUG-50: command ignores the library, App does not pass it | 2/2 |
| Import buttons' target size | 1/1 with height and gap both removed. Removing only the 24 px height **survives**: the 4 px gap alone satisfies WCAG 2.5.8 through its spacing exception. Both are kept, and the CSS says either suffices. |

**CI**:
- R6.5, R6.7 and the UX track (`29f0679`, `[ci browser]`): run
  [46853252504](https://github.com/lord007bit/-MOTIONFORGE/actions/runs/46853252504), **green**.
  Both jobs passed: typecheck, unit, layers, build, scorecards and links; then the E2E and GPU
  (SwiftShader) suites, which include `ux-r6`, `r6-3d-direct`, J4 and `scene3d-model`. The
  per-test counts are not quoted: the job log could not be downloaded from this sandbox.
- R6.1–R6.4 and R6.6 (`3ee6b71`, `[ci browser]`): run
  [46809285862](https://github.com/lord007bit/-MOTIONFORGE/actions/runs/46809285862), green.

## Performance (plan §4.2, R6.6)

PROFILING.md § R6 check.
- **Idle 3D viewport:** zero renders in (e) and (f). This is a new harness step,
  `idleViewport3d`, measured for every reference scene with a 3D layer.
- **3D scrub:** (e) 1595 / 1735 ms median / p95, (f) 3902 / 4079 ms. Both are inside the 8 % noise
  band against R5's recorded run. The R5 run was the day before, not the same hour, so read this as
  "no regression visible", not as a measured delta.
- **Environment maps:** 2048 × 1024 at most after reduction. That is 32 MB as floats on the main
  thread and 16 MB as a half-float texture, with up to 4 cached per scene cache.

## UX changes

UX-track items from the plan (selection highlight, gizmo handles sized in screen space, outliner in
sync, import progress and errors, material panel with texture slots), plus R6.7's controls:
- **Viewport:**
  - picking draws the selection highlight;
  - the gizmo is a DOM overlay at a fixed screen size;
  - the outliner (Scene hierarchy) and the viewport share one selection;
  - nudge buttons (`translate X plus` and so on) are the keyboard path for every gizmo mode.
- **Import:**
  - each kind has a button: "Import image…", "Import 3D model…", "Import HDR environment…";
  - each import says "Imported “name”." or "“name” was not imported." with the reason;
  - the media rows show what was measured ("3D model · 18 triangles · 2 meshes",
    "HDR environment · 256×128");
  - the three buttons are now 24 px and spaced. They failed axe `target-size` side by side.
- **Materials:**
  - a primitive's panel has base-colour, normal and roughness slots, each listing the project's
    images and, since BUG-50, the media library's;
  - a model says its materials come from its file, with triangle, mesh and texture counts.
- **Environment** (scene panel):
  - map selector or None, intensity 0–10, "Show as background";
  - a status line: "Lit by …", "Loading the environment map…", or why the map is not lighting the
    scene;
  - the line is `role="status"`, so the change is announced. It is now inset under the controls; it
    was flush against the next heading.
- **Dialogs:** focus stays where the user put it while the app re-renders (BUG-49).

**Keyboard-only walkthrough** (`e2e/ux-r6`, every step after file choice from the keyboard):
1. *Place* the model from Media; *Use* the studio map on its layer.
2. Raise the intensity one step with →; toggle *Show as background* with Space.
3. Open the viewport; select the model in the outliner with Enter.
4. Nudge X+; switch to rotate.
5. Add a box; pick the imported image in its base-colour slot with ↓. The image is declared in the
   project.

**axe** (WCAG 2 A/AA, 2.1 AA, 2.2 AA): **0 violations** in both themes across three states:
- `media-3d-assets`;
- `environment-controls`;
- `viewport-3d-selection`, with the box's texture slots open.

The first scan found the import buttons' target size (fixed). It also caught a row action button
mid-fade (120 ms hover transition). That is a measurement artefact, and the capture now moves the
pointer away first. Report: `axe-r6.json`.

### Screenshots

`docs/evidence/renovation/r6-ux/`, captured by `tests/e2e/ux-r6.spec.ts` with
`MF_CAPTURE_EVIDENCE=1`. There are 18 images: three states, at 1440, 1024 and 900 px, in dark and
light. Names follow `r6-<state>-<width>-<theme>.jpg`.

| State | What it shows |
|---|---|
| `media-3d-assets` | The Media panel with a model, an environment map and an image, and the import buttons |
| `environment-controls` | The scene panel: map, intensity, background, and "Lit by studio.hdr." |
| `viewport-3d-selection` | The 3D viewport with a textured box selected: gizmo, outliner, material panel and texture slots |

At 900 px the Layers panel and the inspector are overlays. The capture opens them from the rail
with the keyboard; the viewport toggle and the scene panel live in the inspector.

## Known gaps and limits (not R6 defects)

After sign-off the owner asked for each of the first four limits below to be either completed or
moved to a named stage. Their outcomes are in **R6 follow-ups** below and in ADR-0024.

- ~~**No tone mapping.**~~ **Done (F3).** A bright map clipped highlights at intensity 1: the studio
  fixture peaks near 3,450, and 78 % of a white sphere under it rendered flat white.
- **Models are static.** ~~No Draco or meshopt~~ (**done, F4**). Animations, skinning and morph
  targets → **R8.8**. KTX2/Basis textures stay refused, with advice; listed for R8.7.
- **Environment maps:** ~~Radiance `.hdr` only~~ (**OpenEXR done, F2**). Still equirectangular 2:1,
  no rotation, one per 3D layer.
- **3D scrub** was compared against the previous day's R5 run → the same-session comparison is
  part of **R8.4**.
- **Section headings in the scene panel** (Environment, Lights, Cameras) sit flush left of the
  inset rows. This styling predates R6, and is left for the R8 polish pass.
- **The viewport toggle** is in the inspector. At narrow widths that is behind the rail's "Show
  inspector" button: reachable, one step further away.

## R6 follow-ups (after sign-off; ADR-0024)

| ID | What | Tests (failing first) | Mutations |
|---|---|---|---|
| F2 | **OpenEXR environment maps.** three's `EXRLoader`, behind our own header check (`exr.ts`). Refused with a sentence: deep data, version ≠ 2, no colour channels, truncated header, over the caps. Reported: multi-part (first part used), non-finite values (set to 0). Same limits, aspect check and reduction as `.hdr`; same asset kind, `image/x-exr`; no schema change. Media rows say “HDR environment · OpenEXR · W×H”. | `unit/scene3d-environment-exr` (8 reference-library files + the studio `.exr`, which matches the `.hdr` within 2 × 10⁻³); GPU `scene3d-model` “F2” (the EXR lights the metal crate like the `.hdr`, centre within 3 levels); e2e J4 R6.7 journey (imports `studio.exr`) | 7/7 |
| F3 | **Tone mapping**, schema **v9**. `Scene3D.toneMapping { operator: none/aces/agx/neutral/reinhard, exposure: ±10 EV }`; Environment section has *Tone mapping* and *Exposure*. Materials and the environment backdrop are mapped; the solid background colour is not. Rendered through three's `DirectRenderPipeline` into the app's own target, encoded once. | `unit/scene3d-tone-mapping` (schema, command, evaluator, hash, render port); `unit/schema-fixtures` (new v8 fixture captured at `38986f4`, lossless v8→v9); GPU `scene3d-model` “F3” (below); e2e J4 R6.7 journey (ACES changes the preview, −2 EV darkens it, the exported still matches the tone-mapped preview) | 9/9 |
| F4 | **Draco and meshopt** model compression. meshopt: three's decoder. Draco: three's bundled Google decoder, run on the calling thread (`draco.ts`), its two files fetched on first use only. KTX2/Basis still refused, with texture-specific advice. **BUG-51**: `KHR_texture_transform` baked into UVs. | `unit/scene3d-gltf-compressed` (Draco and meshopt crates have the uncompressed crate's textured surface; `.gltf` + fallback buffer; spec transform example; warnings); GPU `scene3d-model` “F4” (both crates draw with the plain crate's colour shares within 3 points); e2e J4 “[F4]” (import through Media, production build) | 9/9 |

**F3 measured** (SwiftShader, white sphere with roughness 0.35, lit only by the studio map at intensity 1;
logged as `TONE-MAPPING`):

| Curve | Pixels clipped to white | Mean linear luminance | Centre |
|---|---|---|---|
| none | 77.8 % | 0.937 | 255, 255, 255 |
| ACES | 0.3 % | 0.813 | 237, 239, 241 |
| AgX | 0 % | 0.663 | 216, 220, 222 |
| Neutral | 0 % | 0.820 | 231, 243, 250 |
| Reinhard | 0 % | 0.580 | 204, 208, 211 |
| ACES −2 EV | 0 % | 0.436 | 182, 188, 192 |

Exact check: Reinhard maps the emissive (1, 0.2, 0) to linear (0.5, 0.167, 0), which is
(188, 113, 0) encoded once. That is the measured value. Without the bridge's linear output setting,
the image is encoded twice and reads (248, 200, 99): that mutant is caught.

**Mutations** (`/tmp/mut/f{2,3,4}.json`; each find matches exactly once):
- **F2:** no row flip, non-finite values kept, deep data accepted, channel check removed,
  panorama rule skipped, multi-part note dropped, fixture without the 256/255 scale.
- **F3:** render port ignores the curve, evaluator emits `none`, hash ignores exposure, *None*
  keeps the field, no clamp, v8→v9 migration not version-only, linear exposure, double sRGB
  encode, plain render. The double-encode mutant survived at first: the solid background is not
  mapped, so the first GPU tests could not see it. The exact Reinhard case was added to catch it.
- **F4:** transform ignored, rotation sign flipped, v not flipped, a second-UV-set transform
  applied, `.gltf` meshopt views not renumbered, no Draco guard, Draco index not read, no meshopt
  decoder, fallback buffer refused. A tenth mutant, collapsing a meshopt fallback buffer, survived.
  It turned out to be equivalent: three never reads the fallback. The code it guarded was removed,
  not kept untested.
