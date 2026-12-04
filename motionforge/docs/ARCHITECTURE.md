# MOTIONFORGE — Architecture

**Status:** Stages 1–12 implemented; **renovation stages R1–R8 complete** under
`../../MotionForge - Audit and Renovation Plan.md` (ADR-0013); version 1.0.0-rc.1. WebGPU-only (ADR-0009) ·
**Schema:** project document **v11** (migrations v1→…→v11 registered in `packages/domain/doc/src/migrate.ts`)
**Last updated:** R8.6 documentation pass (2026-12-03), checked against the code: the document shape, the migration
chain, the package list and §9. Sections that describe an earlier stage are marked as historical; per-stage changes are
in `docs/renovation/R{1..8}_*.md` and ADR-0014 to ADR-0026.

**Revised 2026-11-02 (Correction Stage 2)** to describe Stages 2–11 rather than Stage 2 alone.
The substantive additions are §1's render path and second-device section, §2's layer-kind table
and the eight subsystem packages, the preview/export audio section, and §9. Sections marked
*(corrected 2026-11-02)* were factually wrong and say what they used to claim.

Where this document and `docs/audit/REQUIREMENTS_TRACEABILITY_MATRIX.md` disagree, the matrix is
authoritative: it is per-requirement and was built from measurements.

This document describes what actually exists in the repository, not an aspiration. Where
something is deliberately absent, it says so.

---

## 1. Layered model

The Phase 0 proposal defines a five-layer, headless-core architecture with a strict
downward-only dependency rule (§3.1). Stage 1 materialises the packages that have real
responsibilities and leaves the rest for later stages.

```
L4  AUTHORING     apps/motionforge  ·  @mf/ui
L3  ENGINE        @mf/project-store · @mf/editor-core · @mf/eval · @mf/render
L2  DOMAIN        @mf/doc
L1  PLATFORM      @mf/persistence (storage)  ·  @mf/gpu (the sole WebGPU device owner)
                  @mf/runtime (worker protocol contracts)
L0  FOUNDATION    @mf/core  ·  @mf/ir (types-only, zero external dependencies)
```

`@mf/ir` sits at L0 rather than L3 so that `@mf/eval` and `@mf/render` — both L3 — can
share the IR contracts without creating an engine→engine dependency edge.

| Package | Layer | Responsibility | Depends on |
|---|---|---|---|
| `@mf/core` | L0 | Result type, branded ids, typed errors, event channel | — |
| `@mf/persistence` | L1 | Opaque record storage behind an adapter interface | `@mf/core` |
| `@mf/doc` | L2 | Canonical project document, validation, migration, serialization | `@mf/core` |
| `@mf/project-store` | L3 | Project repository and session lifecycle | `@mf/core`, `@mf/doc`, `@mf/persistence` |
| `@mf/editor-core` | L3 | Selection, commands, undo/redo, drag sessions, playhead | `@mf/core`, `@mf/doc` |
| `@mf/ir` | L0 | Render IR: geometry, linear premultiplied colour, scene types, limits, frame signature | — (no external deps) |
| `@mf/gpu` | L1 | WebGPU device lifecycle, capabilities, pipelines, executor, resource tracking | `@mf/core`, `@mf/ir`, `@mf/render` |
| `@mf/runtime` | L1 | Worker/message protocol contracts shared by main thread and worker | `@mf/core` |
| `@mf/eval` | L3 | Deterministic `evaluateFrame(doc, frame)` → IR. Pure; no clock, random or DOM | `@mf/core`, `@mf/doc`, `@mf/ir` |
| `@mf/render` | L3 | Pass compilation: evaluated IR → `RenderPlan` (draw commands, targets, diagnostics) | `@mf/core`, `@mf/ir` |
| `@mf/ui` | L4 | Design-system components and stylesheet | `@mf/core` |
| `apps/motionforge` | L4 | Shell, features, wiring, platform adapters, render worker | all of the above |

**Nineteen of the twenty-three proposed packages exist** *(corrected 2026-11-02; this paragraph
said "eleven" and was five stages out of date)*.

| Layer | Packages |
|---|---|
| `packages/foundation` | `@mf/core`, `@mf/ir`, `@mf/text` |
| `packages/domain` | `@mf/doc` |
| `packages/platform` | `@mf/persistence`, `@mf/gpu`, `@mf/runtime` |
| `packages/engine` | `@mf/anim`, `@mf/audio`, `@mf/editor-core`, `@mf/eval`, `@mf/export`, `@mf/graph`, `@mf/project-store`, `@mf/render`, `@mf/render-ref`, `@mf/scene3d`, `@mf/sim` |
| `packages/authoring` | `@mf/ui` |

Four proposed packages do not exist: `math`, `scene`, `assets`, `vfx`. Where their responsibilities
actually live, verified against the tree:

| Proposed | Real location |
|---|---|
| `math` | `@mf/ir/geometry.ts` (vector/geometry types) and `@mf/anim/time.ts` (interpolation) |
| `scene` | `@mf/ir/scene.ts` |
| `assets` | `@mf/project-store/assets.ts`, `image-format.ts` |
| `vfx` | the op union in `@mf/render/plan.ts` (`blur`, `directional-blur`, `drop-shadow`, …) |

None was created as an empty shell: a package with no working responsibility is noise in the
dependency graph and would fake completeness. See `docs/STAGE1_REPORT.md` §4. Whether the four
should eventually be split out is an open architectural question, not a defect.

### The render path, as built (Stages 2–11)

Two consumers share one pipeline: the **preview** (interactive, canvas-sized, 2-D plus 3-D) and
**export** (deterministic, composition-sized, plus encoding and verification). They diverge at the
last step only.

```
project document (v3)
   │  @mf/eval.evaluateFrame(doc, frame)          pure function of (doc, frame) — no clock, no random
   ▼
evaluated IR (nodes in paint order, plus `skipped[]` with reasons)
   │  ┌─ @mf/anim      resolve tracks → property values at (frame)
   │  ├─ @mf/graph     execute effect DAGs → pixel sources, when a layer has a graph
   │  ├─ @mf/sim       step particles deterministically from a seed → geometry
   │  ├─ @mf/text      shape runs → glyph outlines
   │  └─ @mf/scene3d   build/update scene → render to texture → read back RGBA
   │                                               (main thread; see "the second device")
   ▼  second evaluation with those pixels supplied
@mf/render.compileFrame(ir) → RenderPlan (targets · passes · draws · diagnostics)
   │
   ├─────────────── PREVIEW ───────────────┐        └──────────── EXPORT ────────────┐
   ▼                                        │        ▼                                 │
postMessage → render worker                 │   @mf/export.frame-source               │
@mf/gpu executor → OffscreenCanvas          │   (evaluate → rasterise per frame)       │
  swap chain (bgra8unorm)                   │        │                                │
   ▼                                        │        ▼                                │
present straight to the canvas              │   worker.rasterise → rgba8unorm texture  │
                                            │        │  copyTextureToBuffer → mapAsync │
                                            │        ▼                                │
                                            │   PNG / JPEG / PNG sequence / WebM      │
                                            │        │                                │
                                            │        ▼                                │
                                            │   @mf/export.verify — decode the         │
                                            │   produced file and check it             │
                                            └──────────────────────────────────────────┘
```

**Why the two-pass evaluation.** A 3-D layer resolves to IR — objects, lights, cameras, animated —
and *that IR* is what a renderer needs in order to draw. The pixels cannot exist before the
evaluation that describes the scene. So `frame-source` exposes a `prepare(frame, index)` hook: the
caller renders 3-D from the first pass, returns `scene3dRenders`, and the frame is evaluated a
second time with them supplied. `null` means "nothing to add", so a composition with no 3-D layer
pays nothing — not even a second evaluation.

**Determinism, and where it is enforced.** `evaluateFrame` is pure: it takes the document and a
frame number and returns IR. The preview and export call the *same* function, so there is one
evaluation pipeline rather than two that must agree. Export additionally never reads a clock — a
frame's `timeSeconds` is `index / fps`, derived from the frame index and the rational rate.

### The second device, stated plainly

`GPUDevice` cannot cross threads, and three's `WebGPURenderer` must run on the same thread as the
compositor that reads its output. So the 3-D runtime creates **its own** device on the main thread
while the preview/export worker owns another. ADR-0005 accepts this deliberately.

The prohibition the brief states is "no second *owner*", and that holds: `@mf/gpu`'s
`createGpuDevice` is still the only code that calls `requestDevice`, and both devices are created
and destroyed by it. What exists is two `GpuDevice` instances with one owner, in two threads that
cannot share one. The cost is real — a second set of limits, a second loss event, memory the two
cannot account for jointly — and it is why:

- **the composition preview and export own separate 3-D runtimes.** The runtime's own contract says
  callers rendering at different sizes should own separate runtimes; sharing one made them fight
  over a single target cache.
- **the 3-D viewport releases its device while a job runs.** Two live devices on a software
  rasteriser starve the export's readback.

### Enforcement, verified

The rule is enforced two ways, and **both were tested by injecting real violations**:

1. **`tools/dependency-cruiser.cjs`** — layer rules with explicit `from` paths.
   Verified: `domain → engine` fails; `foundation → domain` fails; clean tree passes.
2. **`tests/integration/boundaries.test.ts`** — 33 assertions over source text, catching what
   the import graph cannot: `react` imports, `document`/`window`/`navigator` globals,
   `localStorage`, `requestAnimationFrame`, GPU APIs.
   Verified: injecting `import { useState } from 'react'` into `@mf/doc` fails 2 assertions;
   injecting a `document.getElementById` call into `@mf/core` fails 3.

> **Correction recorded during this stage.** The first version of the dependency-cruiser config
> used a `module:` rule key that does not exist and an empty `from: {}` matcher. It reported
> "no violations" while a real `domain → engine` import was present. The rules were rewritten
> against the resolved `to.path` and re-verified by injection. The flaw is documented here
> because a linter that silently passes is worse than no linter.

---

## 2. Canonical project document

`@mf/doc` is the single source of truth for creative project data. It is plain data — no React,
no DOM, no storage, no GPU.

```
ProjectDocument
├── kind            "motionforge.project"
├── schemaVersion   11
├── id              ProjectId (branded)
├── createdAt / updatedAt   ISO-8601
├── name            string
├── settings        colorConfig (working space, v3)
├── assets[]        image / video / audio / model (v8) / environment manifest entries
├── audio           { clips[], bindings[] }  — each clip belongs to a composition (v10)
├── graphs[]        visual-effect graphs, each a node DAG
├── exportPresets[] per-project export settings (v10)
└── compositions[]
    ├── id, name
    ├── settings    width, height, fpsNumerator/Denominator, durationFrames, background
    ├── tracks[]    scalar keyframe tracks, addressed by property path (registry, R4)
    ├── typedTracks[]  colour / vec2 tracks (v6)
    ├── markers[], workArea   (v6)
    └── layers[]
        ├── id, name, kind, visible, locked, blend, parentId
        ├── transform  x, y, scaleX, scaleY, rotationDeg, opacity; anchor (v5)
        ├── inPoint / outPoint / startFrame   (v5, v6)
        ├── masks[]    shape + mode + feather + invert
        ├── effects[]  effect stack
        ├── matte      track matte: source layer + alpha/luma mode (v7)
        └── kind payload — see the table below
```

Fonts are not a document field: a text layer names its face, and `@mf/project-store`'s `fonts.ts` works out which faces a
project needs and embeds their bytes in a `.mfproj` package according to each face's embedding permission.

*(Corrected 2026-11-02: this diagram described a Stage 2 document containing only
`solid | text | shape`. Nine stages of schema followed; the kinds below are the tree as built.)*

### Layer kinds, and what each one actually needs

| Kind | Payload | Rendered by |
|---|---|---|
| `solid` | colour, width, height (v5, ADR-0015) | raster pass |
| `text` | content, font, size, tracking, leading, alignment, fill/stroke, kinetic preset | shaped in `@mf/text`, then raster |
| `shape` | rect / ellipse / line / polygon / path | raster pass |
| `group` | none: children point at it with `parentId` (R3.4, ADR-0016) | composite pass (own target) |
| `composition-ref` | composition id | nested evaluation |
| `image` | asset id, fit, native size | image pass (textured quad) |
| `particle` | emitter, forces, seed, draw budget | `@mf/sim` → raster |
| `scene3d` | objects (primitives and imported models, each with an optional animation clip, v8/v11), lights, cameras, ambient, environment map, tone mapping (v9), background, shadows | `@mf/scene3d` → **image pass**, exactly like a bitmap |
| any 2D kind with `graphId` | a node graph whose output replaces the layer's pixels, placed by the layer transform (v4, ADR-0014) | `@mf/graph` on the CPU → image pass |

The last row is the whole 3-D integration strategy, and it is worth stating plainly: **a 3-D layer
is an ordinary layer.** It has a 2-D transform, opacity, masks, blend mode and a place in the paint
order, and its objects are animated through 3-D track paths rather than the 2-D transform tracks.
The scene is rendered to a texture and then handed to the existing compositor as an image. There is
no second compositor.

> **A correction to this document's own history.** Until Correction Stage 2 the 3-D image never
> actually reached the compositor in two of the three places it was supposed to — export and the
> composition preview — and the *reason* recorded here for two stages was wrong. See
> `docs/audit/CORRECTION_STAGE_2_REPORT.md`. The short version: `@mf/gpu`'s image cache stored one
> `bindGroup` per texture, created against one pipeline's layout, while a `bgra8unorm` canvas and
> an `rgba8unorm` offscreen target need different ones. The draw was submitted with the wrong bind
> group; WebGPU validated it and wrote nothing.

Design decisions and their reasons:

| Decision | Reason |
|---|---|
| Documents are **deep-frozen** | An accidental mutation anywhere fails loudly instead of silently corrupting shared state. |
| Ids are **branded types** | A `LayerId` cannot be passed where a `CompositionId` is expected — a class of bug tests usually miss. |
| Frame rate is a **rational pair** | `30000/1001` is a real broadcast rate; storing `29.97` loses frames over long durations. |
| Serialization **sorts keys** | Saved files are diffable and hashes reproducible. Canonical order is imposed at the boundary only. |
| Deserialization **never throws** | Untrusted input returns a typed error with issue paths, so the UI can explain what is wrong. |
| A **newer** schema version is refused | Trying to migrate forwards is guessing; the honest answer is "update the app". |

### Migration infrastructure

`migrateToCurrent` walks a registered chain of pure `N → N+1` functions, re-stamps the version
after each step, and refuses gaps, backwards moves and future documents. Ten migrations are
registered, v1→v2 through v10→v11:

| Step | Change | Stage, ADR |
|---|---|---|
| v1→v2 | an empty `tracks` list on every composition | historical (Stages 1–12) |
| v2→v3 | the project colour configuration and the layer/effect fields used by composition | historical (Stages 1–12) |
| v3→v4 | a graph layer's transform places its output; the inert placement is reset so projects render unchanged | R2, ADR-0014 |
| v4→v5 | each solid's index-derived colour and 100×100 size baked into the layer (D9) | R3, ADR-0015 |
| v5→v6 | version only: colour/vec2 tracks, markers, work area, layer time offset | R4, ADR-0017 |
| v6→v7 | version only: track mattes and the R5 effects | R5, ADR-0020 |
| v7→v8 | version only: model assets and model objects | R6, ADR-0022 |
| v8→v9 | version only: scene tone mapping and exposure | R6 follow-up, ADR-0024 |
| v9→v10 | every audio clip assigned to the first composition; export presets | R7 |
| v10→v11 | version only: a model object's animation clip | R8.8, ADR-0026 |

The chain, the runner and the guards exist so that a new version cannot become an ad-hoc `if` inside the save path.
Tested: chain walking, missing step, throwing step, future document; and fixture projects for every prior version
(`tests/fixtures/schema/v{1..10}-project.json`) that must open, round-trip and render pixel-identically
(`tests/unit/schema-fixtures.test.ts`).

### The subsystem packages, added in Stages 3–11

Each is a package rather than a folder because each has a boundary worth enforcing. The rule in
every case: **the package that computes something cannot own a device or a clock.**

| Package | Responsibility | The boundary it holds |
|---|---|---|
| `@mf/anim` | Keyframe tracks, interpolation, easing, per-property resolution at a frame | Pure function of `(tracks, frame, fps)`. Never advances a playhead — it is *asked* for a value. |
| `@mf/graph` | Visual-effect graph: node DAG, evaluation to pixel buffers | Executes on the CPU, which is the only path the app uses: `renderer/graph-pixels.ts` for preview **and** export, and `preview.ts` for node thumbnails. The GPU bridge (`render-bridge.ts`) is tested but has no production call site. Procedural sources (gradient, noise) are generated from the draws the compiler emits (BUG-15, R2). Does not know what a layer is. |
| `@mf/sim` | Particle simulation: emitter, forces, integration, seeded | **Deterministic from a seed and a step index.** The GPU compute kernel exists and is tested; it has **no production call site** — the shipped path is CPU, so no "GPU-accelerated particles" claim is made anywhere. |
| `@mf/text` | Font loading, shaping, glyph outlines, kinetic presets | Owns font bytes and their embedding policy. Never substitutes a face silently: since R8.3 a face that is not available on this machine is drawn in the bundled Noto Sans and named as a note in the inspector, the viewport and the export queue (before R8.3 it was skipped). |
| `@mf/audio` | Decode metadata, offline FFT, feature grids, bindings | Analysis is **offline and deterministic** — baked once from samples, never from a live audio device. Playback is not in this package. |
| `@mf/scene3d` | three.js scene graph, geometry/material caches, glTF/GLB parsing with Draco and meshopt (ADR-0022, ADR-0024), HDR/EXR decoding, animation sampling and skinning (`animation.ts`, ADR-0026) | **Owns the three.js scene objects** (ADR-0006) but imports no renderer; the app's `features/viewport3d/threeRenderer.ts` is the single bridge to three's `WebGPURenderer`, enforced by `tests/integration/release-boundaries.test.ts`. A pose is a pure function of the frame. Knows nothing about compositions. |
| `@mf/render-ref` | CPU reference rasteriser | The equivalence oracle: it must produce the same pixels as the GPU path for the same IR, which is what makes the export path testable headlessly. |
| `@mf/export` | Job model, queue, frame source, tiling, encoders, in-house WebM and MP4 muxers and readers (ADR-0025), the ZIP writer, capability probing, read-back verification | **Contains no GPU dependency.** `rasterise` is injected, so the browser passes WebGPU and Node tests pass the reference renderer. |

### The three seams that matter

**1. Evaluation is one function, called by everyone.** `evaluateFrame(doc, frame, options)` returns
IR. The preview calls it, export calls it, the 3-D viewport calls it — the same function, so the
viewport cannot drift from what an export produces. A second builder in a component is the defect
this prevents.

**2. `@mf/export` does not know about GPUs.** `createDocumentFrameSource` takes a `rasterise`
callback. That is why the whole export path — tiling, encoding, muxing, verification — runs in Node
against the CPU reference, and why a GPU failure shows up as an injected test rather than a
manually-observed one.

**3. Audio never enters evaluation or export's render path.** Bindings read a baked feature grid.
The `AudioContext`, the decoded samples and the clock live in `apps/motionforge/src/platform/audio-playback.ts`,
which is imported by the app and by nothing in `packages/`.

### Preview and export audio: one mix

For most of its life the preview played **one clip at a time** (`activeClip`, first match in
document order) while an export **summed every clip** (`mixdown`). Both were well tested in
isolation; neither test could see the disagreement, and one of them asserted the single-clip
behaviour as *correct*.

Corrected 2026-11-02 by making the adapter mix: one `AudioBufferSourceNode` per sounding clip, each
with its own `GainNode`, summed at the destination — the same arithmetic `mixdown` performs
sample-by-sample. Muted clips are excluded on both sides rather than mixed at zero. There is no
limiter on either side, so loud overlapping clips can clip; that is stated in both files rather than
half-fixed in one.

`tests/unit/audio-preview-export-parity.test.ts` states the property directly: **the set of clips
the preview sounds equals the set of clips the export mixes.** A per-side test can drift; a parity
test cannot.

### Behaviour corrected in R2 (2026-11-30)

Each rule below is enforced by a test, named in brackets. The defect it closes is listed in the
renovation plan (§3.1).

**Graph layers in export (BUG-01, BUG-14).** `renderer/graph-pixels.ts` is the one module that turns
document graphs into `graph:<id>` pixels. The preview loop and the export frame source
(`app/export-runtime.ts` `prepare`) both call it, so a graph that can't run gives the same skip
reason in both. The export frame source now forwards the evaluator's own skip reasons too; before
R2 it read a field that doesn't exist, and a dropped layer finished as plain `Done`.
[`tests/unit/export-graph-layers.test.ts`, `tests/unit/graph-export-parity.test.ts`, e2e J3]

**Graph-layer placement (schema v4).** A graph layer's transform places its output exactly as it
places an image: native size, layer transform, parent transform. Opacity, masks, effects and blend
mode applied before R2 and still do. [`tests/unit/graph-layer-migration.test.ts`, ADR-0014]

**Texture cache key (BUG-03).** The GPU executor caches image textures by `assetId:contentHash`.
`contentHash` used to sample one byte in 32, so a change confined to the green channel reused a
stale texture. It is now `pixelContentKey` (`@mf/ir` `content-key.ts`):
- `r:<revision>` when the producer issues a revision;
- otherwise `h:<64-bit two-lane hash of every byte>:<w>x<h>`, computed once per buffer object and
  memoised in a `WeakMap`.

The memo is sound only if no producer mutates a buffer after publishing it. The R2 audit found
none that do:
- image decode (`project-store` `decodeImage`) returns a fresh `getImageData` buffer per decode;
- the scene3d readback (`threeRenderer.ts`), the renderer client and the material texture copy all
  allocate fresh arrays;
- graph pixels are a new encoding per execution;
- export rasteriser output is never fed back in as a texture. [`tests/unit/texture-cache-key.test.ts`, `tests/gpu/texture-invalidation.spec.ts`]

**Hit-testing (BUG-02).** `features/viewport/hitTest.ts` tests the evaluated IR (what is actually
drawn), not the document.
- Footprints:
  - rect and image: their rect;
  - shape: its geometry plus half the stroke;
  - text: its laid-out bounds;
  - particle: emitter bounds while particles exist;
  - scene3d: the rendered footprint;
  - composition-ref: its frame.
- Groups are transparent: their children are hit individually.
- Order is reverse painter order. An **exact** pass runs first. Only if it misses does a pass with
  4 CSS px of slack (converted to composition pixels) run, and slack applies only to targets that
  are hard to hit: unfilled shapes, lines, open paths, or anything thinner than twice the slack.
  So a near miss on the top layer never steals a direct hit on the layer underneath.
- Scale and rotate pivot about the selection's bounds centre, for every kind, through the same
  `Transform2D` commit. A drag keys only properties that are animated **on that layer** (BUG-16).
[`tests/unit/viewport-hit-test-kinds.test.ts`, `tests/unit/gizmo.test.ts`, e2e J1]

**Timeline viewport (BUG-06/07).** `features/timeline/timeline-viewport.ts` holds the pure maths.
- Scroll is the fractional frame at the lane's left edge, clamped so the last frame plus 48 px of
  padding can reach the right edge.
- The visible range is measured with a `ResizeObserver`.
- Wheel:
  - vertical scrolls the layer list (over the ruler it scrolls time);
  - horizontal or Shift+wheel scrolls time;
  - Ctrl/⌘+wheel (or a pinch) zooms about the pointer.
- Keyboard: arrows, PageUp/PageDown, Home and End.
- Playback pages the view to follow the playhead. Zoom-to-fit and the scrollbar share the same
  clamps.
[`tests/unit/timeline-viewport.test.ts`, e2e J8]

**Keyframe integrity (BUG-10, partial).**
- `setHandle` clamps a handle's time to its own segment and keeps its value.
- The bezier solver clamps handles stored out of range too, so the curve stays a function of time.
  Unclamped, it jumped by up to about 49 units within a quarter frame.
- A key move that would land on an existing key is still refused, but now raises a warning notice
  naming the frames.
[`tests/unit/keyframe-integrity.test.ts`]

**Skip presentation.** `features/workspace/skip-presentation.ts` is the only formatter.
- Empty reasons are dropped (a particle emitter before its start frame is not a fault).
- Layers are named as `“Name”: reason`.
- The viewport banner shows at most three, then "and K more".
- The inspector reads `Not drawn on this frame: <reason>`.
- The export queue uses the same text.
[`tests/unit/skip-presentation.test.ts`]

**Fonts and the selection evaluation (BUG-19).** The viewport evaluates every frame twice: the
worker renders it, and the main thread evaluates it again for hit-testing and the selection outline.
Both must re-run when `fontVersion` changes (a font face finished loading), because nothing else in
their inputs changes. Otherwise a text layer evaluated before its face arrived is drawn but can't be
selected.

**Video colour (BUG-18).** The encoder is given BT.709 limited-range **I420** that the export
converts itself (`export/src/colour-convert.ts`, about 10 ms per 1080p frame), tagged with that
colour space. It is never given `RGBA`, because Chromium converts RGBA with BT.601 while decoders
read VP8/VP9 as BT.709, which shifted every saturated colour: pure green decoded as (0, 215, 1).
[`tests/unit/video-colour-convert.test.ts`, e2e J3 WebM]

**Evaluator drop paths (BUG-04/05, BUG-17).** Every path that drops a node reports a reason,
including exceeding `IR_LIMITS.maxNodes` and zero-width kinetic text. Effect tracks are pushed
once. [`tests/unit/evaluator-drop-paths.test.ts`, `tests/unit/evaluator-drop-paths-text-3d.test.ts`]

---

## 3. Persistence and lifecycle

Two layers, deliberately separate:

```
ProjectSession (L3)   dirty tracking, last-saved, save/load intent
      ↓
ProjectRepository (L3)  "a record with this key shape is a project"
      ↓
StorageAdapter (L2)     opaque key → string bytes. Parses nothing.
```

`@mf/persistence` (L1) **never** imports `@mf/doc` (L2) — the dependency points downward. It stores strings and knows nothing about
projects, compositions or layers. `@mf/project-store` gives those strings document meaning.
This is what makes the storage backend replaceable and the domain testable without storage.

| Adapter | Entry point | When used |
|---|---|---|
| IndexedDB | `@mf/persistence/indexeddb` | Normal operation |
| Memory | `@mf/persistence` | Tests, and degraded mode when IDB is blocked |

**Degraded mode is an explicit state**, not a surprise: boot probes IndexedDB, falls back to
memory, and the shell reports "changes will not survive a reload" in the viewport and status bar.

### Unsaved-change tracking

The session holds a discriminated-union state — `empty | loading | ready | error` — with
`status` as the single discriminant. A consumer therefore cannot observe an impossible
combination such as "loading and ready and errored". On a failed save the document **stays
dirty**: a failed save must never look like success. Tested.

---

## 4. Platform boundaries

Every browser API that the foundation depends on sits behind an adapter in the app layer:

| Concern | Adapter | File |
|---|---|---|
| IndexedDB | StorageAdapter | `packages/platform/persistence/src/indexeddb.ts` |
| `localStorage` | PreferencePort / ThemePort | `apps/motionforge/src/platform/*.ts` |
| Capability detection | `probeCapabilities()` | `apps/motionforge/src/platform/capabilities.ts` |
| Theme application | `applyTheme()` | `apps/motionforge/src/platform/theme.ts` |

No module claims to be headless while touching a browser global. The boundary suite (§1) proves
it by inspection, and the Node-environment test run proves the core executes without a DOM.

**Not yet present, by design:** image/audio decoding adapters, `AudioContext`/`OfflineAudioContext`,
and the GPU device boundary. Those arrive with the stages that need them (audio Stage 5, GPU Stage 2).
Creating them now would be empty scaffolding.

---

## 5. Coordination contracts

`@mf/editor-core` holds the application-level infrastructure later stages build on. It knows
nothing about layers or compositions — it operates on whatever state type the caller supplies.

| Contract | Shape | Stage 1 status |
|---|---|---|
| Selection | `{kind, id}[]`, replace/additive, event channel | Implemented and used by the layer panel |
| Commands | registered `{id, label, run, enabled}`, typed results | Implemented, unit-tested |
| Undo/redo | entries hold `before`/`after`; the **current** state is authoritative on undo | Implemented, unit-tested |
| Transactions | grouped into one undo entry, captured at the outermost begin | Implemented, unit-tested |
| Drag sessions | origin → delta, commit/cancel, one undo entry per gesture | Implemented, unit-tested |
| Playhead | **separate store**, never in the document, never in wide context | Implemented and driving the transport |

The playhead separation is a performance decision from the proposal (§3.1; `state-and-data`:
"context holds only low-frequency values"). A 60 Hz value in React context re-renders the tree;
it lives in its own store and is read through subscription.

---

## 6. Application shell

```
┌─────────────────────────────────────────────────────────────┐
│ TopBar: brand · File/View/Help · project identity · actions │
├────┬──────────────┬───────────────────────┬─────────────────┤
│Rail│ Left dock    │ Main: composition     │ Right dock      │
│    │ (Projects /  │       stage           │ (Inspector)     │
│    │  Layers /    │                       │                 │
│    │  Appearance) │                       │                 │
│    ├──────────────┴───────────────────────┤                 │
│    │ Bottom dock: transport + timeline    │                 │
├────┴──────────────────────────────────────┴─────────────────┤
│ StatusBar: status · storage · frame · zoom · theme           │
└─────────────────────────────────────────────────────────────┘
```

CSS Grid with three collapsible regions. Collapsing sets a grid track to zero and unmounts that
panel without remounting the centre — the composition stage keeps its canvas and zoom.

**Bottom dock sizes (R8, UX-06).** The dock is a grid of timeline, seam and graph editor
(`Workspace.module.css` `.bottomStack`). The timeline's minimum is three whole layer rows (163 px,
with a 2 px gap above the timeline scrollbar for SC 2.5.8 spacing) beside the curve editor and two
(138 px) beside the node graph editor (`data-graph-kind="node"`),
whose canvas keeps a 200 px floor. The default dock height comes from the window
(`defaultBottomHeight` in `useWorkspaceLayout.ts`): 372 px up to a 720 px window, then growing 1 : 1
to 401 px. A saved layout keeps its own sizes; **View → Reset panel layout** returns to these
defaults. `unit/workspace-layout-defaults` reads the CSS to keep the two in step.

**Build output.** Besides the app, `vite build` writes the third-party licence texts and the notices
index into `dist/licenses/` (`apps/motionforge/vite-plugins/licenceNotices.ts`, BUG-73); the dev
server serves the same files. About links to `licenses/THIRD_PARTY_NOTICES.txt`.

**Every visible control performs a real action.** Verified by an e2e test that clicks the
theme toggle, zoom controls, rail navigation and save button and asserts observable effects,
plus a test asserting that controls which should be disabled (Save with no project) actually are.

Present and working: project library, layer list with add, inspector readout, transport
(play/pause/seek), zoom/fit, theme toggle, panel toggling, menus with keyboard navigation,
dialogs, toasts, status bar.

*(Historical — Stage 2 snapshot. All of the following have since been built; see the renovation plan §3.)*
Deliberately absent at Stage 2 — and **not** presented as working: keyframe tracks, curve editing, node
graph, compositor, particle controls, audio meters, 3D viewport. The timeline shows real layers
and states in the UI that keyframe tracks arrive in Stage 3.

---

## 7. Design system

A single token file (`apps/motionforge/src/styles/tokens.css`) is the only place a colour,
spacing value, radius, duration or font is defined. `@mf/ui` consumes those names; nothing
hardcodes a literal.

Direction: a dark, low-chroma production surface where **colour means state**, never decoration.
Elevation is expressed by surface steps and 1px borders rather than blurred cards — the way
compositing and editing tools carry structure.

| Axis | Values |
|---|---|
| Surface ramp | 6 steps (`surface-0…4`, `sunken`) + `viewport-surround` |
| Text | 4 levels, measured contrast (below) |
| Accent | one cool blue, plus soft/border/hover variants |
| State | success / warning / danger, each with text and background variants |
| Spacing | 8-step scale on a 4 px base — **8 distinct values in use, measured** |
| Radii | 3 steps (3/5/7 px) — **3 distinct values in use, measured** |
| Type | Inter with system fallback; SF Mono for numerics |
| Motion | two durations + one easing; fully disabled under `prefers-reduced-motion` |

**Measured contrast** — both from the token values (`tests/unit/token-contrast.test.ts`) and from
the **rendered DOM** of the running application (`tests/e2e/contrast.spec.ts`):

| Pair | Dark | Light | Target |
|---|---|---|---|
| Primary text on surface-1 | **15.49:1** | 17.17:1 | ≥ 4.5 (AAA is 7) |
| Secondary text on surface-1 | **7.44:1** | 7.81:1 | ≥ 4.5 |
| Tertiary text, worst surface-4 | **5.46:1** | 4.91:1 | ≥ 4.5 |
| Accent-contrast on accent | **5.99:1** | 4.88:1 | ≥ 4.5 |

*(Corrected 2026-11-02: tertiary text was 4.27:1 dark / 4.25:1 light on some surfaces and the
paragraph here argued it was acceptable because it was "incidental metadata". It was not
incidental — it was every right-dock section heading, every hint, and the timeline ruler labels.
Measured against the running app, **25 dark and 10 light text styles failed AA**; after the token
change and one structural fix, **0 and 0** across 111 measured text nodes. The old argument is kept
here in this note rather than deleted, because "it is only ornamental text" is how a contrast
failure gets rationalised.)*

The structural fix is worth naming, because no token change could have found it: the timeline's
ruler labels were children of a 1 px-wide `.tick` element whose own background was
`--mf-border-strong`. Every tool therefore measured the labels against the *hairline* colour
(4.08:1 dark, 3.27:1 light) even though a three-character glyph cannot be covered by a 1 px line.
The element now paints nothing and the hairline is its own child. **The picture was always fine;
the structure was lying to every audit that read it.**

Light theme is a complete second token set under `[data-theme='light']`; the shell branches on
nothing in TypeScript.

---

## 8. Testing and verification

| Suite | Count | Environment | Proves |
|---|---|---|---|
| `tests/unit/doc.test.ts` | 30 | Node | Document creation, validation, serialization, migration, freezing, ids |
| `tests/unit/persistence.test.ts` | 9 | Node | Adapter semantics, byte accounting, unavailable-storage failure |
| `tests/unit/repository.test.ts` | 9 | Node | Save/open, namespacing, corrupt-record tolerance, summaries |
| `tests/unit/session.test.ts` | 14 | Node | Lifecycle, dirty tracking, failed-save honesty, event emission |
| `tests/unit/editor-core.test.ts` | 25 | Node | Commands, undo/redo, transactions, selection, playhead, drag |
| `tests/integration/boundaries.test.ts` | 33 | Node | Headlessness and layer direction by source inspection |
| `tests/integration/indexeddb.test.ts` | 10 | jsdom + fake-indexeddb | **Real** IndexedDB round-trip across simulated reloads |
| `tests/e2e/app.spec.ts` | 18 | Chromium | Boot, create, save, reload, reopen, restore, a11y, errors |

**That table is the Stage 2 suite and is kept as the historical record.** The tree at Stage 11 +
Correction Stage 2 ran four suites (historical counts below; **current measured results are in
`docs/renovation/R1_BASELINE.md`** and each stage's results report, and CI output is authoritative from R1 onwards; at
R8 the unit and integration run was 168 files and 2 394 tests, and the e2e suite lists 327 tests in 63 files, see
`docs/renovation/R8_RESULTS.md`):

| Suite | Command | Count (2026-11-02) |
|---|---|---|
| Unit + integration | `npx vitest run` | **64 files, 1 350 tests** |
| Application e2e | `npx playwright test --config playwright.config.ts` | **19 files, 121 tests** |
| GPU fixtures and goldens | `npx playwright test --config playwright.gpu.config.ts` | **10 files, 64 tests** |
| Type check | `npx tsc -p tsconfig.check.json --noEmit` | clean |

The Node runs are themselves evidence: if the core needed a DOM, those tests could not execute.

**Evidence quality, not just evidence quantity.** Every count above was produced by a real run,
never carried forward. More importantly, the correction stage added *mutation checks*: for each
defect fixed, the fix was reverted and the new test was confirmed to fail. A test that passes
whether or not the feature works is the failure mode this project kept finding — 13 GPU tests and
a goldens suite passed for two stages while the product drew nothing, because every one of them
drove a fixture instead of the application.

Notable coverage choices:

- The E2E suite **reads IndexedDB directly** after saving to prove the data is genuinely
  persisted rather than merely held in memory.
- One test corrupts a stored record and asserts the library still renders, showing the corrupt
  entry as "Unreadable project" instead of blanking the screen.
- Boundary tests are proven effective by injecting violations (see §1).

---

## 9. Known limitations

*(Rewritten 2026-11-02. The previous list described Stage 2 and had become wrong in five of its
seven entries — items 3, 4 and 6 were fixed in later stages and item 1 changed meaning. A
limitations section that is out of date is worse than none: it teaches a reader to distrust the
whole document. These are verified against the tree.)*

**Product limitations — real, and they will stay until someone decides otherwise:**

1. **WebGPU is required.** No WebGL2 or CPU fallback exists for users. A CPU *reference* renderer
   exists for testing and is not shipped: it is far too slow for preview. ADR-0009 and the
   renovation plan keep it that way; the product makes no claim about running without WebGPU.
2. **No video layers.** `kind: 'video'` exists in the asset manifest; nothing decodes, previews or
   exports it. A schema value is not a capability.
3. **No expressions or modifier stage.** Property values go document → sampler → resolved. There is
   no expression language and no modifier stack.
4. **Codecs are whatever the browser encodes.** Since R7, export writes WebM (VP8, VP9, AV1, optional Opus) and MP4
   (H.264, AV1 or VP9, with AAC or Opus) through in-house muxers (ADR-0025), choosing by `isConfigSupported`. Open-source
   Chromium on Linux encodes neither H.264 nor AAC, so there MP4 carries AV1 or VP9 with Opus.
5. **Depth-aware compositing is limited.** A 3-D scene normally arrives at the compositor as a flat image. Since
   Correction Stage 3 (H-10), an authored **screen-aligned depth placement** lets one 2-D layer sit between 3-D objects
   in preview and export; unsupported scene settings are refused visibly (`docs/evidence/stage3/H10_COMPLETION.md`).
6. **Particles are CPU-simulated.** A GPU compute kernel exists and is tested; it has **no
   production call site**.
7. **One Playwright browser** (Chromium). No cross-browser verification, and none claimed.
8. **All pixel evidence is SwiftShader.** Every throughput and golden measurement in this
   repository describes a software rasteriser on a synthetic workload. No hardware performance
   claim is made anywhere (`docs/renovation/PERFORMANCE_REPORT.md`).
8a. **Node graphs run on the CPU, on the main thread** (ADR-0021); an animated graph re-executes every frame. A graph
   using a Layer Source node draws nothing and says why (ADR-0019).
8b. **Model import limits.** KTX2/Basis textures are refused with a message (ADR-0024); a model object plays one
   animation clip at a time; cameras and lights inside a glTF file are not imported (ADR-0026).

**Architectural limitations — costs that were accepted deliberately:**

9. **A second `GPUDevice` exists** for the 3-D runtime, because `GPUDevice` cannot cross threads.
   One *owner* (`@mf/gpu`), two instances. Consequences: a second set of limits, a second loss
   event, and two devices that can starve each other on a software rasteriser — which is why the
   3-D viewport releases its device while an export runs.
10. **Multi-tab coordination is a write guard, not collaboration.** One tab owns a project; a second tab sees that and
    does not save or autosave over it (`tests/e2e/project-two-tabs.spec.ts`). Nothing merges concurrent edits.
11. **`@mf/ui` has no enforced visual-regression baseline.** Playwright screenshots are evidence,
    not a gate.
12. **Storage quota is reported, not enforced.** A quota failure surfaces as a typed error.

---

## Appendix — correction to the Stage 1 layer map

Stage 1's documentation listed `@mf/persistence` at **L2** and `@mf/doc` at **L1**, which inverts the
approved proposal (§3.1), where **DOMAIN is L2** and **PLATFORM is L1**:

```
L2  DOMAIN      doc · scene · anim · assets · sim · typography · audio
L1  PLATFORM    gpu · persistence · runtime
```

The consequence of the inversion is small for the two packages that existed (the dependency still
points the same way and `persistence → doc` remained forbidden), but it matters as soon as `@mf/gpu`
enters PLATFORM at Stage 2: a GPU package placed above DOMAIN would invite domain code to depend on
a device. The documentation is corrected here; the dependency-cruiser rules were already written
against the approved order and needed only tightening, not reversal.

Verified at Stage 2: `dependency-cruiser` reports `persistence → domain` as a violation, and the
boundary suite asserts `platform/persistence` never imports `@mf/doc`.

## Stage 12 lifecycle and release-policy addendum — 2026-11-04

ADR-0009 resolves the production-backend decision: WebGPU required, no rendering fallback. Boot probes do not allocate WebGL contexts. API exposure is labelled separately from worker/device readiness. Preview reports actionable unavailability; media-export creation controls are disabled without a ready renderer. Project editing and packaging remain separate, usable workflows.

Device acquisition is shared between concurrent callers. Destroy is terminal, candidates arriving after teardown are destroyed, superseded-device loss notifications are ignored, and probe failures release the candidate. Worker errors, device loss and disposal settle pending init/readback requests; settled requests release timers and abort listeners. Worker shutdown remains bounded at two seconds; raster response timeout stays 120 seconds. Cancellation cannot retract an already-submitted GPU command.

Two-device ownership (ADR-0005), CPU particles (ADR-0007), selection E-a, and the independent oracle's declared subset are unchanged. See the Stage 12 report for current verification and remaining gates. Stage 13 has not begun.


## Stage 12 current hardening addendum — 2026-11-04

Current acceptance is in `stage12/STAGE12_IMPLEMENTATION_REPORT.md`; Stage 12 is not complete.
ADR-0010 approves Chromium-only tested desktop support and records the owner-delegated deferral
of imported video layers (not video export). Applicable accessibility remains required.

`apps/motionforge/src/app/export-artifacts.ts` accounts retained encoded files across jobs against
an approved 128 MiB cap. Exact-size copies prevent a tiny view from retaining an oversized backing
buffer. Overflow rejects new delivery without discarding old files; users are told to save and clear
finished jobs. `FileDeliveryError` propagates through queue/runner as `io-failed`. This is not a cap
on encoder temporaries, download Blobs, browser memory, image caches or GPU allocations.

The 3D runtime reserves queued work before awaiting it, rejects disposed work and destroys late
initialization. Device ownership remains the approved two-device model. AST boundary checks now
cover application and package source; the independent reference and test-only software renderer
are not shipped as fallback backends. Physical-GPU performance remains unmeasured.
