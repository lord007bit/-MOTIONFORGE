# MOTIONFORGE — Architecture & Project Structure Proposal

**Document type:** Planning deliverable (Phase 0)
**Status:** DRAFT v1.0 — supersedes nothing, authorises nothing
**Date:** 30 October 2026
**Prepared for:** Project owner review
**Authorization boundary:** This document is analysis and proposal only. No application source code has been written, no dependencies installed, no project scaffold created, no `.skills/` directory created, no GitHub Skills acquisition begun. The directory trees below are *presented*, not materialised.

| Control | Value |
|---|---|
| Deliverable | 1 file, 12 sections (this document) |
| Implementation state | None. Zero lines of application code. |
| Claims about browser capability | Sourced, dated, and marked **CONFIRMED / UNCERTAIN / ASSUMPTION** |
| Anything labelled "verified" | Verified against external sources *today*, not against our own prototypes — no prototype has run |

### Label conventions used throughout

- **CONFIRMED** — corroborated by current public documentation/implementation status (October 2026). Still requires in-repo prototype evidence before it is treated as a product guarantee.
- **UNCERTAIN** — plausible, partially supported, or vendor-variable. Must be resolved by a named prototype.
- **ASSUMPTION** — an architectural or product decision made here, not a fact. Requires owner confirmation.
- **DECISION** — a recommendation with a stated rationale and a stated alternative.
- **OQ** — open question requiring owner input (consolidated in §11).

---

## 1. Project acknowledgement

I have read the brief in full and understand it as follows.

**1.1 Identity.** MotionForge is an independent, browser-based motion graphics, animation, compositing and visual-effects production application. It is not an After Effects clone, not a Blender subset, not a node-compositor reskin and not a game engine. Every one of its workflow, interaction, visual language and rendering-architecture decisions is expected to be *its own*. Established applications are reference material for professional usability expectations only — not a specification to be replicated.

**1.2 Structure.** The product is organised around five connected activities — **Create, Animate, Compose, Simulate, Render** — all operating on one shared project document, one deterministic evaluation model and one rendering pipeline. The unifying requirement is that these are *not five tools in one window* but one instrument: a layer created in Create is animated in Animate with the same property model, evaluated by the same engine, composited by the same renderer and exported by the same frame pipeline.

**1.3 Scope.** I understand the long-term scope as the full set of capabilities in §3.1–§3.13 of the brief: versioned project documents with save/reopen/autosave/recovery/migration; a professional multi-panel workspace; a central composition viewport with real object manipulation; a frame-accurate multi-track timeline; a separate animation-curve graph; layer compositing with masks, blend modes and effect stacks; a genuinely *executing* node-based visual-effects graph; kinetic typography with character/word/line animation; deterministic particle and procedural systems; audio import, analysis and deterministic audio-reactive mapping; integrated 3D motion design with cameras/lighting/materials; GPU-accelerated rendering with a fallback strategy; and still, sequence and video export with verified output.

**1.4 Boundaries.** I understand and will preserve the exclusion list: no professional NLE, no full modelling/sculpting/CAD, no game engine, no professional audio production, no cloud collaboration, no render farm, no AI generation, no general ML. I also understand that these are *product-scope* exclusions and that architectural decisions must not accidentally create structures that block a future, deliberate extension.

**1.5 Engineering discipline.** I have registered the sixteen non-negotiable rules in §10 of the brief as hard constraints on all later work, in particular: no fake functionality, no decorative-only editors, no frame-rate-dependent animation evaluation, no project data trapped in UI or renderer objects, no GPU-only architecture, no video-export claim without an actual encode-and-container verification, no unverified simulation claims, no regression of completed work, and no "complete" claim without evidence. The acceptance weighting (50% visual / 50% functional, each ≥85/100 per milestone) is treated as a gate, not an aspiration.

**1.6 Method.** I understand the intended development organisation: one architecture/structure phase (this document), one GitHub Skills acquisition/application-planning phase, twelve incremental development stages, and a final audit/correction stage — with the twelve stages to be *derived* from the architecture, dependencies and feasibility findings, not invented now.

**1.7 What this document does not do.** It does not finalise the twelve stages, does not select the final dependency set, does not implement anything, and does not claim any capability is tested. Where a technology is uncertain, that uncertainty is stated rather than presented as fact.

**1.8 Interpretation notice.** The brief is complete enough to design against, but several product-level decisions are genuinely under-specified (render color management, whether audio is muxed into exports, project-library vs single-file model, video-layer import, hardware floor, determinism meaning across GPUs). I have *not* silently chosen these; I have proposed a default, marked it **ASSUMPTION**, and listed it in §11 for the owner to confirm or overrule.

---

## 2. Product understanding and scope interpretation

### 2.1 What the five activities mean technically

The brief's five activities are a workflow vocabulary. Each maps to a specific technical responsibility, and conflating them is the most common architectural failure in this product category. The mapping I propose:

| Activity | User-facing meaning | Technical owner | Critical property |
|---|---|---|---|
| **Create** | Author visual elements | Document core + scene model + asset ingest + typography | Every element is pure data, serialisable, renderer-independent |
| **Animate** | Define change over time | Animation engine + property resolver | Deterministic evaluation at any integer frame, independent of wall clock or render rate |
| **Compose** | Combine elements and effects | Scene evaluation + compositor + node graph | Composites visual meaning, not just pixels; order of operations is specified and tested |
| **Simulate** | Procedural visual phenomena | Particle/procedural engine + audio analysis | Deterministic, seeded, honest about which physical claims are real |
| **Render** | Produce viewable output | Render pipeline + export pipeline | Frame-accurate, cancelled/cleaned up correctly, and verified after the fact |

### 2.2 Interpretation of "real" (the anti-fake-functionality clause)

The brief demands three different things that are often conflated, and I intend to keep them explicitly separated in code, docs and UI copy:

1. **Simulation** — a numerical model integrated over time (particle ballistic integration, force fields, turbulence fields, colour-over-lifetime). Honest, seeded, reproducible.
2. **Procedural generation** — a deterministic function of (position, time, seed), with no accumulated state (noise fields, patterns, procedural gradients, flow-field-driven motion).
3. **Artistic approximation** — a look that imitates a physical phenomenon without solving it (smoke-like, fluid-like, "energy" effects). Permitted, but the product vocabulary and documentation must never describe it as fluid dynamics or volumetric simulation.

I propose a permanent documentation artefact (`docs/quality/simulation-claims.md`) that tags every visual system as 1, 2 or 3, and a code-level registry field on each effect/node (`model: 'numerical' | 'procedural' | 'stylised'`) that drives the UI's descriptive text. This turns rule 11 of §10 from an intention into an enforced mechanism.

### 2.3 Scope interpretation worth flagging now

These are the interpretations that most affect architecture. Each is an **ASSUMPTION** to be confirmed in §11.

- **Local-first, no backend (A).** Everything computes in the browser. There is no server-side rendering, no account system, no cloud store. Consequence: storage, recovery and capability detection are product features, not infrastructure trivia.
- **Project library *and* portable file (B).** MotionForge maintains a local project library (projects, autosave, recovery, asset dedupe) *and* can export/import a single portable project container. Both are required by the brief's persistence demands.
- **Composition-centric, not sequence-centric (C).** The primary document unit is a composition with frame-based time; there is no editing timeline for cutting footage. Imported video, if supported at all, would be a *layer source*, never an editorial workflow. This needs an explicit decision because the brief says "imported visual assets" without defining whether moving images are included.
- **Hierarchical 2D scene with an integrated 3D branch (D).** 2D layers and 3D scene layers share one composition, one time base and one animation system. 3D is a first-class composition participant, not a separate app mode.
- **Two distinct graph experiences (E).** The *animation graph* is a curve-editing view of keyframe data — it is not executable. The *node graph* is an executable visual-processing DAG. They share nothing but UI conventions and generic graph maths.
- **Deterministic means frame-accurate and reproducible, not bit-identical across GPUs (F).** I propose: (i) evaluation from document+frame to an evaluated scene IR must be *bit-identical* across machines and runs; (ii) rendered pixels must be identical *per backend, per GPU, per run*, and visually equivalent within a stated tolerance across hardware. Claiming bit-identical pixels across vendors would be a false promise — floating-point rounding, shader compilation and rasterisation rules differ. This distinction must be written into the acceptance framework (§10).
- **Export scope is honest about capability tiers (G).** Video export is offered only where a codec/container path is verified *at runtime* on the user's browser, with an explicit capability report; otherwise image-sequence export remains available. No browser will be told it can do something the code has not probed.

### 2.4 What "cohesive" means for architecture

The brief asks for a coherent workflow, which has a concrete architectural consequence: **there must be exactly one way to represent a value that changes over time**, exactly one way to represent a visual element, exactly one way to represent a render pass. Any subsystem that invents a private parallel representation (a particle system with its own animation curve type, a node graph with its own time slider, a text animator that bypasses the property resolver) is architecturally wrong even if it works. I have designed the package boundaries in §3/§5 specifically to make that duplication structurally difficult.

---

## 3. Technical architecture proposal

### 3.1 Architectural style: headless layered core with a single GPU owner

**DECISION.** MotionForge is a *layered, headless-core* architecture with a strict one-directional dependency rule and exactly one owner of the GPU device.

Five layers, top depends on bottom, never the reverse:

```
L4  AUTHORING     apps/motionforge (React shell + feature surfaces) · @mf/ui
L3  ENGINE        eval · vfx · graph · scene3d · render · render-cpu
                  export · project-store · editor-core
L2  DOMAIN        doc · scene · anim · assets · sim · typography · audio
L1  PLATFORM      gpu · persistence (store primitives only) · runtime
L0  FOUNDATION    core · math · ir   (ir is types-only, zero runtime dependencies)
```

*Why `ir` sits at L0 and not "between" layers:* it contains nothing but types and tiny constructors, has zero runtime dependencies, and is imported by both platform and engine packages. Putting it low removes the only upward reference that a "contracts" layer would otherwise create (`gpu → ir`). `persistence` deliberately contains **no document knowledge** (see §4.18), which is what keeps it at L1; the document-lifecycle layer above it (`project-store`) is what knows about projects, autosave and recovery.

Enforced mechanically (not by convention) with `dependency-cruiser` rules in CI:

1. **Downward only.** No package may import from a higher layer; no cycles across packages. A violation fails CI.
2. **Headless core.** L0–L2 must not import `react`, `react-dom`, `three`, any `document`/`window` global, or any GPU API. They must execute in Node ≥ 20, a Web Worker and the main thread identically. This is what makes the entire animation/evaluation/document stack unit-testable without a browser and what makes "project data is not trapped in UI or renderer objects" structurally true rather than aspirational.
3. **Single GPU owner.** All GPU work happens in one render worker that owns the `GPUDevice` (or the single `WebGL2RenderingContext`). Main thread never touches a device. Export runs inside the same worker under an exclusive mode (rationale in §3.10).
4. **IR at the seams.** Systems communicate through `@mf/ir` types, never through each other's internal classes. `@mf/ir` has zero runtime dependencies (types + tiny constructors only), so it can never become a coupling point, and it can never be dragged up the stack.
5. **No DOM in geometry.** Every piece of layout/geometry that must be tested (timeline ruler maths, node-graph layout, snapping, gizmo transforms) lives in `@mf/editor-core`/`@mf/math`, not in a React component.

Why this style: the brief simultaneously demands (a) determinism, (b) testability without a GPU, (c) a GPU-optional fallback, and (d) twelve increments without regression. All four are achieved only if the interesting logic is pure, synchronous and device-free, and the device is a replaceable adapter at the bottom of the engine.

### 3.2 Alternatives considered and rejected

| Alternative | Why rejected |
|---|---|
| **Everything in one Vite app, folders as modules** | Cannot enforce the dependency rule; the evaluator inevitably starts importing React state and the determinism guarantee dies silently. Twelve increments would erode the boundary. |
| **Full micro-package explosion (30+ packages)** | Real overhead (build graph, versioning, cross-package refactors) with no boundary benefit. §5 justifies each of the 23 packages individually and names merge candidates. |
| **Event-bus / message-only architecture between all systems** | Makes data flow untraceable and determinism unprovable; also hides ordering bugs that this product cannot tolerate (evaluation order is a product requirement). Explicit typed calls + one explicit async boundary (workers) is stricter. |
| **Node-graph-for-everything (scene as a node graph)** | The brief explicitly separates timeline/curve editing from node-based processing, and a cinematic scene is a *hierarchy* with time, not a pure DAG. Forcing layers into nodes would fight the product. |
| **ECS as the universal data model** | Attractive for simulation, wrong for the document: ECS storage is poor for serialisation stability, migration, undo diffs and human-readable diffs. Particles use an internal SoA/ECS-like layout *inside* `@mf/sim`; the document does not. |
| **Immediate-mode UI (custom canvas-drawn panels)** | Tempting for a dense pro UI and for performance, but accessibility, text input, focus management and internationalisation become prohibitively expensive. Chosen hybrid: DOM for panels and controls, GPU canvas for the viewport, and canvas only inside the timeline/node-editor *tracks/graph surface* where density demands it (§3.11). |

### 3.3 Core data flow (four flows, one truth)

The document is the single source of truth. Everything else is either a derived value or a cache keyed by content hash.

**Flow A — Ingest (import):**
```
File/URL → assets worker: sniff → hash(sha-256) → decode/probe → thumbnail
        → persistence worker: write blob (OPFS, content-addressed) + metadata (IDB)
        → doc command: addAssetRef → doc revision++ → broadcast patch
```

**Flow B — Authoring (edit):**
```
User gesture (viewport/timeline/inspector)
  → @mf/editor-core produces a Command (pure, serialisable, invertible)
  → doc store applies it transactionally → new document revision (structural sharing)
  → three subscribers, in this order: (1) undo history, (2) autosave journal,
    (3) render worker via patch (rev-tagged)
  → React panels re-render from selectors (only what changed)
```
Critical: the *renderer is not in the input path*. A drag updates the document at pointer-move cadence; the renderer receives patches and re-renders from the document. There is no second "live" transform state that can diverge from the document.

**Flow C — Playback / preview:**
```
main-thread transport (rAF) decides the target frame
  → tick(frame) to render worker (coalesced; at most one in flight)
  → evaluate(docSnapshot, frame) → EvaluatedScene (hashable, immutable)
  → pass compiler → FramePlan → GPU execute → present to OffscreenCanvas
  → stats back to main thread (throttled) → UI overlay / inspector readouts
```

**Flow D — Export:**
```
ExportJob(spec, docSnapshotHash) → queue
  → for each frame f in range: evaluate → render at full res → readback/VideoFrame
      → VideoEncoder + (optional) AudioEncoder → Mediabunny mux
  → finalize → verify (decode-back, container probe, frame count, duration, checksums)
  → deliver (File System Access API stream, else Blob) → cleanup
```

### 3.4 The evaluation contract

The single most important interface in the product:

```ts
// @mf/eval
interface EvaluationContext {
  doc: DocumentSnapshot;        // immutable, rev-tagged
  frame: number;                // integer comp-local frame
  fps: Rational;                // exact, e.g. 30000/1001
  services: {
    audio: AudioFeatureSource;  // frame-indexed, deterministic, cacheable
    fonts: FontShapeProvider;   // deterministic shaping results, cached by hash
    sim: SimulationCache;       // particle checkpoints
  };
}
function evaluateFrame(ctx: EvaluationContext): EvaluatedScene;
```

Rules that make this contract trustworthy and testable:

- **Pure.** No I/O, no `Date.now()`, no `Math.random()`, no `performance.now()`, no GPU access. Enforced by lint rule (`no-restricted-globals`) inside `anim`, `eval`, `sim`, `vfx` and `graph` and by a test that runs evaluation twice with shuffled call order and compares the IR hash.
- **Integer-frame indexed.** Time enters exclusively as an integer frame plus an exact rational frame rate. Seconds exist only as a derived display value.
- **Hashable.** `EvaluatedScene.hash` is a structural hash used for render-cache keys, golden-test comparison and "did anything change?" short-circuits. This lets us test animation correctness *without a GPU at all* — the highest-value testing decision in this plan.
- **Serialisable.** IR is structured-clone-safe so that pre-evaluation in a worker, debugging dumps and diffing are trivial.

External caches are passed in as *services* rather than read inside, so evaluation is reproducible in tests with stub services and identical in worker and node.

### 3.5 Project-document structure

**DECISION — normalised, flat, versioned, renderer-agnostic JSON.**

```ts
interface MotionForgeDocument {
  schemaVersion: 1;                    // integer, forward-migrated
  id: ProjectId;
  meta: { name: string; createdAt: Iso; modifiedAt: Iso; appVersion: string };
  project: {
    settings: { colorManagement: ColorConfig; defaultComposition: CompSettings };
    // NOT here: workspace layout, zoom levels, panel sizes → preferences store
  };
  assets: Record<AssetId, AssetRef>;            // content-hash pointers, no binary data
  compositions: Record<CompositionId, Composition>;
  nodeGraphs: Record<NodeGraphId, NodeGraph>;   // VFX graphs (executable)
  renderPresets: Record<RenderPresetId, RenderPreset>;
  analysisRefs: Record<AnalysisId, AnalysisRef>; // keys into the analysis cache, never inline data
}

interface Composition {
  id: CompositionId; name: string;
  settings: {
    width: number; height: number; pixelAspect: Rational;
    frameRate: Rational; durationFrames: number;
    background: Color; colorSpace: ColorSpaceId;
  };
  rootLayerIds: LayerId[];
  layers: Record<LayerId, Layer>;        // flat map, hierarchy by parentId
}
```

Layer kinds (discriminated union, one property model for all):
`shape | text | image | group | nestedComposition | particles | scene3d | audio | graphInstance`.

```ts
interface LayerCommon {
  id: LayerId; kind: LayerKind; name: string;
  parentId: LayerId | null; order: number;
  visible: boolean; locked: boolean; solo: boolean;
  blend: BlendMode;
  properties: Record<PropertyPath, PropertyValue>;  // "transform.position", "effect.<id>.radius", ...
  tracks: Record<PropertyPath, Track>;              // animation, separate from static values
  masks: MaskId[]; effectStack: EffectInstance[];
  threeD: boolean;
}
```

Design properties and their reasons:

1. **Flat maps keyed by id** (`layers`, `compositions`, `assets`) — O(1) lookup, stable references across undo, minimal patches, easy validation. Hierarchy is expressed by `parentId`, not nested objects, so re-parenting is a one-field patch.
2. **Dotted-path property bags** — one resolver, one evaluator, one inspector binding, one expression namespace, one undo granularity. Any feature that wants "a number that animates" gets it for free. Adding a property is a registry entry, not a new subsystem.
3. **Static value and track are separate** (`properties[path]` = value when unanimated; `tracks[path]` = keyframes when animated). This avoids the classic "single keyframe = animated" ambiguity and makes "remove animation, keep value" a clean operation.
4. **Assets are references only.** Binary content is content-addressed (`sha-256`) and lives in the asset store; the document stores hash + metadata + integrity status. Missing/unsupported assets are a *document state* (`AssetRef.status`), not an exception — rule "safe handling of missing assets" becomes representable, testable and renderable (placeholder layer with diagnostic overlay).
5. **No runtime objects, ever.** No `HTMLCanvasElement`, `Texture`, `Object3D`, `AudioBuffer`, `THREE.Material`. Enforced by type-level guards and a serialisation test that asserts `JSON.stringify(doc)` round-trips and contains no functions, cycles or typed arrays.
6. **Caches are not document content.** Audio analysis, glyph atlases, thumbnails, particle checkpoints and node-output caches are keyed by content hash and stored outside the document. Exception: a project **bundle** may include *baked* audio analysis so that a project behaves identically on a machine whose FFT path differs (§3.9).
7. **Workspace layout is not project data.** Panel layout, zoom, selection, playback position live in a preferences store, so opening a project on another machine does not clobber the user's workspace — and so the document diff stays meaningful.

**Versioning and migration:** `schemaVersion` integer with a forward-only chain of pure migration functions `v1→v2→…→vN`, each with (a) fixtures in `tests/fixtures/projects/`, (b) a round-trip test, (c) a documented semantic change note. A newer-than-supported document opens read-only with a clear message; never silently truncated.

**Undo/redo:** command-sourced, not snapshot-based. Each command produces a forward patch and an inverse patch (derived from the pre-image); commands coalesce by key during continuous interaction (e.g. a drag session = one undo entry); history is per project, bounded by memory policy, and *not* persisted across sessions in v1 (an **OQ**).

### 3.6 Animation architecture (deterministic by construction)

The property resolution pipeline — order is part of the specification (`docs/specs/property-pipeline.md`) and is tested:

```
1. static value (document)                     value₀
2. track evaluation at frame f                 value₁  (if a track exists)
3. procedural modifiers (noise, wiggle, step)  value₂
4. expression evaluation (safe DSL)            value₃
5. hierarchical transform resolution           world matrix
6. constraints / parenting / look-at           final
```

Evaluation is *value-in, value-out*, per property, with the resolved values cached per (property, frame) inside one evaluation pass. Each stage is a pure function with its own unit tests; stage order is asserted by an integration test that fails if the order changes.

**Time model.** `Rational{num,den}` for frame rates (23.976 = 24000/1001, 29.97 = 30000/1001, 59.94 = 60000/1001), integer frames as the only address into time. Seconds are computed once as a double for sampling. This eliminates the classic drift bug where 10 000 frame steps accumulate error and a "1 second" animation ends at frame 29 instead of 30 — and it is a pure-maths unit test, not a visual test.

**Keyframe and curve model.** Keyframes carry value + interpolation (`linear | hold | bezier | stepped-tangent`) + explicit in/out Bézier handles stored in **absolute (frame, value) space**. Rationale: exact evaluation, exact tangent display, exact "scale selected keys" behaviour. The alternative (normalised 0–1 handles, Lottie-style) is more portable but makes value-space tangent editing and multi-property graphs imprecise. **DECISION** with a documented conversion path for future format export.

**Expressions.** `DECISION: a purpose-built, restricted expression language`, not JavaScript. Lexer → parser → AST → bytecode VM with: no globals, no I/O, no prototypes, bounded iteration (hard cap, e.g. 10 000 iterations and 256-deep recursion), fixed deterministic built-ins (`noise`, `wiggle`, `random(seed)`, `time`, `frame`, `audio.band(…)`, vector/quaternion maths), and per-frame memoisation. Rationale: a JS sandbox in the browser cannot be made safe or deterministic cheaply (`eval` is banned by CSP in many deployments; QuickJS-WASM adds ~1 MB, a shim surface and its own determinism questions). A whitelist interpreter is smaller, auditable, worker-safe and provably terminating. **UNCERTAIN** point: whether users will find the restricted grammar sufficient — mitigated by shipping a function-rich standard library and by treating expression scope as an evolving spec. Verified by prototype **P7** (expression throughput at scale).

**Animation graph vs timeline.** One data source (tracks), two views: a keyframe/dope-sheet view and a curve/graph view with Bézier handles, speed/value modes, multi-curve overlay and selection. The graph is a first-class editor of the same data — no second evaluation path exists, which is the only way "consistent evaluation with the animation engine" (§3.5 of the brief) can be guaranteed rather than promised.

### 3.7 Rendering architecture

**Two intermediate representations, one seam each.**

1. `EvaluatedScene` (produced by `@mf/eval`, consumed by `@mf/render`) — *what exists and what it looks like*, as resolved data: world matrices, opacities, resolved effect params, mask geometry, particle buffer handles, camera/light state, audio features, source descriptors (glyph runs, tessellated paths, texture refs).
2. `FramePlan` (produced by the pass compiler in `@mf/render`/`@mf/vfx`, consumed by `@mf/gpu`) — *what to execute*: an ordered list of passes, each naming a `KernelId`, input/output target references, a typed uniform block, and a kind (`compute | raster | blit | clear`). Both GPU backends consume the same `FramePlan`; only `KernelId → pipeline` mapping differs.

```ts
interface FramePlan {
  frame: number;
  resources: ResourceDecl[];      // textures/render targets/buffers with descriptors
  passes: Pass[];
  output: TargetId;
}
```

**Pipeline order (per composition, recursive for nested comps):**

```
A  target resolution        composition size, render scale, colour space, MSAA policy
B  3D scene pass            three.js renders into our render-target texture (colour + depth
                            [+ optional normal/velocity passes]) using the shared device
C  layer source raster      vector tessellation → GPU triangles; text glyph quads from atlas;
                            image quads; particle instance buffers; nested-comp texture
D  per-layer effect chain   effect stack and/or node-graph subgraph → layer target
E  mask application         alpha / luma / inverted masks accumulated, feathered
F  blend / composite        blend-mode kernel into parent target
G  comp-level effects       adjustment layers, colour grading, grain
H  output transform         linear → display space, dither; then present OR readback
```

**Kernel single-source-of-truth.** `packages/platform/gpu/kernels/manifest.ts` declares every kernel's name, inputs, typed uniform block and workgroup/instancing hints. A codegen script emits (a) TypeScript types, (b) the matching WGSL `struct` declarations, (c) the GLSL uniform block layout, and CI fails if generated files are stale. The *bodies* still exist in two languages (`*.wgsl`, `*.glsl`) — this is the honest cost of dual backends — with a **parity test** that renders each kernel on both backends and compares within tolerance. Alternative considered: transpile WGSL→GLSL (naga/WASM) to avoid duplication. **DECISION: rejected for v1** — an extra opaque toolchain dependency with an immature browser story, in the most correctness-critical part of the system. Revisit only if kernel count exceeds ~40.

**Effect/node CPU reference.** Every effect and node has a small CPU implementation (`@mf/vfx/cpu`) used by unit and golden tests. This is what makes "the node graph must actually execute" provable in CI without a GPU, and it also defines the expected result when a backend is unavailable.

**2D vector and text raster strategy.**

- Shapes: CPU tessellation (fill via robust ear-clipping on flattened paths; strokes flattened to polygons with joins/caps/dash support) → GPU triangles. Rationale over analytic GPU curve rendering: predictable, testable, works identically on both backends. Cost: high-curvature strokes need adaptive flattening (tolerance-driven, tested).
- Text: font shaping (HarfBuzz WASM adapter) → glyph runs with positions → raster glyph atlases (multiple sizes, re-rasterised above a zoom threshold) → per-glyph quads, which is exactly what per-character animation requires. **UNCERTAIN / prototype P9**: shaping correctness for complex scripts and atlas memory for thousands of glyphs.

**3D→2D composition.** three.js is used *only* inside `@mf/scene3d`, behind an adapter that renders into a texture owned by `@mf/gpu`. The hard question is device sharing:
- WebGPU path: three's `WebGPURenderer` can be given an existing `GPUDevice`/context — **UNCERTAIN**, must be proven by prototype **P3**.
- WebGL2 path: an `OffscreenCanvas` context can in principle be shared with `WebGLRenderer` (it accepts an existing context), but state management between two renderers is fragile — **UNCERTAIN**, same prototype.
- Fallback if sharing fails: render 3D to its own canvas and composite via `ImageBitmap` copy (extra copy per frame; documented quality/perf cost). This is a real fallback, not a fantasy, and it is why P3 is scheduled in the first wave.

**Preview quality controls** are explicit architecture, not a UI switch: render scale (0.25–1.0), particle LOD (fraction of particles, via uniform), effect-quality multipliers (blur taps, SSAO samples), motion-blur off during scrub, and "draft vs final" `EvaluationMode` that is part of the evaluation context so results stay deterministic within a mode.

### 3.8 GPU abstraction

`@mf/gpu` exposes one narrow interface, implemented twice:

```ts
interface RenderBackend {
  readonly kind: 'webgpu' | 'webgl2';
  readonly caps: BackendCapabilities;   // maxTextureSize, floatRT, compute, timestampQueries, limits
  createTexture(desc): GpuTexture; createTarget(desc): RenderTarget;
  uploadBuffer(desc, data): GpuBuffer; createInstanceBuffer(capacity): GpuBuffer;
  registerKernel(id: KernelId): void;
  execute(plan: FramePlan): void;       // one call per frame, internally ordered
  readback(target, region): Promise<PixelBlock>;
  present(surface): void;
  dispose(): void;
}
```

Contents: device lifecycle + adapter selection (prefer high-performance), capability probing and a **CapabilityReport** surfaced in the UI (backend, limits, codec support, storage quota), resource pools by size class, a memory ledger with explicit accounting, pipeline cache (compile-ahead to avoid first-frame hitches), device-loss handling (`device.lost` on WebGPU, `webglcontextlost` on WebGL2) with full rebuild from document, and profiling hooks (timestamp queries where available — WebGPU needs the `timestamp-query` feature; WebGL2 needs `EXT_disjoint_timer_query_webgl2`; both are **UNCERTAIN** per device, so CPU-side stage timings are the baseline metric).

**Feature tiers** (used everywhere a capability is assumed):

| Tier | Requirement | Product experience |
|---|---|---|
| **A** | WebGPU (+ WebCodecs) | Compute particles, all effects, video export |
| **B** | WebGL2 + WebCodecs, no compute | All effects via fragment passes, CPU/instanced particles at reduced counts, video export |
| **C** | WebGL2 only | No compute, no video export → image sequence; UI states this plainly |

### 3.9 Storage architecture

Two stores by shape of data, one policy layer:

- **IndexedDB** (`motionforge-v1`): `projects` (metadata), `documents` (current canonical doc + revision), `snapshots` (autosave ring), `assets` (metadata + small blobs), `preferences`. Chosen for structured clone, transactions, indexes.
- **OPFS**: `assets/<sha256>.bin` (large media, fonts, 3D assets), `exports/` (in-progress export chunks when using File System Access is unavailable), `caches/` (decoded audio, analysis tables, thumbnails, particle checkpoints when persisted). OPFS because it supports file-like random access and avoids blob-size pain in IDB.

Policies: request `navigator.storage.persist()` with a plain-language explanation of eviction risk; monitor `navigator.storage.estimate()` and warn at a configurable fraction of quota; verify asset integrity on load via hash; treat "storage unavailable/private mode/quota exceeded" as a first-class degraded mode (in-memory project with an explicit "not saved" banner) rather than a crash. **CONFIRMED** that quotas are large but *best-effort* and evictable, and that Safari disables OPFS in private browsing — hence persist() + journaling + recovery are mandatory product behaviours, not polish.

**Autosave and recovery:** append-only journal of document patches (compacted into periodic full snapshots, e.g. every 60 s or 50 commands, whichever first, with a bounded ring) written by the persistence worker so a main-thread crash still leaves a recoverable tail. On startup, if the journal is newer than the last clean save, offer recovery with a diff summary. Never silently replace the user's saved state.

### 3.10 Worker architecture

| Worker | Owns | Never does |
|---|---|---|
| **render.worker** | `GPUDevice`/context, offscreen canvas, evaluation for preview, export rendering | Document mutation, UI state |
| **assets.worker** | File reading, hashing, decoding (`createImageBitmap`, `decodeAudioData`), probing, thumbnails | Persistence, GPU |
| **persistence.worker** | IDB/OPFS transactions and autosave journal (hosts `@mf/persistence` + `@mf/project-store`), bundle zip/unzip | Decoding, rendering |

Rationale for a single render worker: two workers cannot share one `GPUDevice`; a second device doubles VRAM and cannot texture-share. Export therefore runs in the render worker in an **exclusive mode** (preview paused, progress + cancel + cleanup), with the document *snapshot* taken at job start so authoring can continue without corrupting the render.

Protocol: a small typed RPC layer in `@mf/runtime` — discriminated-union message types, request/response envelopes with ids, transferable payloads (`ArrayBuffer`, `ImageBitmap`, `VideoFrame`), and explicit backpressure (at most one in-flight `tick`; stale ticks dropped; document patches batched per animation frame). `Comlink` was considered and rejected: implicit proxying hides exactly the transfer costs we must reason about and makes the protocol undiagnosable.

Worker bootstrap is thin by design: `apps/motionforge/src/workers/*.worker.ts` are ~10-line entry points that import handlers from packages, so no product logic lives in the app layer's worker files.

**Main-thread vs worker responsibility split** (a decision that shapes the whole UI): the main thread owns React, input, selection, panels and the transport clock (rAF); the render worker owns everything pixel-related. The viewport is a plain DOM element containing an `OffscreenCanvas` transferred to the worker — so React never renders per frame and the inspector/panel updates are throttled to a sane cadence.

### 3.11 Authoring layer & UI rendering strategy

Hybrid, chosen deliberately per surface:

- **DOM + CSS** for shell, panels, inspector, menubar, dialogs, project browser. Accessibility, focus, text input and typography quality are non-negotiable for a "premium professional" feel and immediate-mode canvas would sacrifice all three.
- **Canvas (2D)** for the timeline track area, animation-graph curves and node-graph surface, where hundreds of keys/curves/nodes at 60 Hz is normal and DOM would either thrash or force awkward virtualisation. Hit-testing and layout maths live in `@mf/editor-core` (pure, unit-tested); the canvas is a dumb painter.
- **GPU canvas (worker)** for the composition viewport and the 3D viewport.

The dock/panel system is a **custom split-tree layout model** (serialisable, keyboard-navigable, with drag-to-dock, tab groups, maximise, saved workspaces). Considered and rejected: `react-grid-layout` (grid semantics are wrong for pro docking), `rc-dock`/`flexlayout-react` (behaviour and visual language not ours; the brief forbids inherited UI identity). The layout model is ~600 lines of pure logic plus a React shell — a justified build, not a shortcut.

### 3.12 Testing architecture (see §10 for the acceptance framework)

Three test surfaces, deliberately separated:

1. **Pure logic (Vitest, Node).** Everything in L0–L2 plus `eval`, `graph`, `vfx`, `render-cpu`, `editor-core` and `project-store`. Fast, deterministic, no browser and no GPU.
2. **Browser-integrated (Vitest browser mode + Playwright).** Backend parity, worker protocol, persistence, capability detection, export verification.
3. **Visual/end-to-end (Playwright + golden images).** Deterministic harness: fixed document fixture, fixed frame, fixed backend, fixed DPR, software rasteriser in CI. **CONFIRMED** that headless Chromium can run WebGPU/WebGL via SwiftShader with a specific flag set and xvfb; **CONFIRMED** that software rasterisation differs from hardware, therefore baselines are per backend *and* per environment, and hardware runs are a separate, non-golden job.

### 3.13 Export architecture

```
ExportJob { id, kind: 'still'|'sequence'|'video', range, resolution, fps, codec?, container?, quality, audioMix? }
```
- **Stills/sequence:** render → `OffscreenCanvas.convertToBlob({type:'image/png'|'image/jpeg', quality})`; sequence written incrementally (File System Access API directory stream where available; otherwise a zip bundle). Frame naming, zero-padding and a manifest with per-frame hashes make the result verifiable.
- **Video:** `VideoEncoder` (WebCodecs) per frame → chunks; audio via `OfflineAudioContext` mixdown → `AudioEncoder`; muxing with **Mediabunny** (**CONFIRMED**: current maintained option, MPL-2.0, supersedes the deprecated `mp4-muxer`/`webm-muxer`). Encoder configuration is *probed* with `VideoEncoder.isConfigSupported()` / `AudioEncoder.isConfigSupported()` before the job runs; the UI offers only what the probe returns.
- **Codec honesty (CONFIRMED, and a real product constraint):** AAC *encoding* is unavailable in Firefox on all platforms and on desktop Linux in all browsers, so an MP4-with-audio path cannot be promised universally; VP8/VP9/AV1 + Opus in WebM, or H.264 + AAC where supported, must be offered per capability. Firefox for Android has no WebCodecs at all. Safari has full WebCodecs only from 26 (video-only 16.4–18.x).
- **Verification is part of the feature, not optional:** after finalize, the export pipeline (a) confirms container is well-formed by demuxing it back, (b) counts frames and checks duration against `range/fps`, (c) decodes a sample of frames and compares against the corresponding still renders within tolerance, (d) records all of this in a job report. An export job cannot reach state `completed` without a passing report. This is how rule 10 of §10 becomes enforceable.
- **Fallback:** no WebCodecs → video export is disabled with a stated reason and an image-sequence path is offered; `MediaRecorder` real-time capture may be offered *only* labelled as "real-time capture (not frame-accurate)", never as an equivalent render.

---

## 4. Major subsystem responsibilities

Each subsystem below states: **purpose**, **owns**, **must not own**, **depends on**, **depended on by**, and the **failure mode** if the boundary is broken. That last column is the reason the boundary exists.

### 4.1 Foundation (`@mf/core`, `@mf/math`)
- **Purpose:** shared primitives with zero domain knowledge.
- **Owns:** branded/opaque ID types and ID generation, `Result`/`Option` utilities, unit/frame/second conversion helpers, `Rational` arithmetic, deterministic PRNG families (PCG/xoshiro with explicit streams), seeded noise, 2D/3D vector & matrix maths, quaternion maths, rectangle/AABB/sweep tests, colour models and conversion, typed array helpers, scheduling primitives (frame-budgeted task queue).
- **Must not own:** anything that knows what a layer, keyframe or effect is.
- **Depends on:** nothing. **Depended on by:** everything.
- **Failure if broken:** domain logic leaks into "utils", and `math` becomes a dumping ground that everything fights over in every increment.

### 4.2 IR contracts (`@mf/ir`)
- **Purpose:** the typed seam between evaluation, rendering, GPU and export.
- **Owns:** `EvaluatedScene`, `ResolvedLayer`, `ResolvedTransform`, `ResolvedEffect`, `ResolvedText`, `ParticleSnapshot`, `FramePlan`, `Pass`, `ResourceDecl`, `KernelId`, `CapabilityReport`, `ExportJobReport`, `DiagnosticCode`.
- **Must not own:** algorithms, imports of any other package, runtime classes with behaviour.
- **Depends on:** `@mf/core` types only. **Depended on by:** `eval`, `vfx`, `render`, `scene3d`, `export`, `gpu`.
- **Failure if broken:** each engine invents its own scene representation and every integration becomes a translation layer.

### 4.3 Document core (`@mf/doc`)
- **Purpose:** the single source of truth.
- **Owns:** document types + schema, factories/defaults, **all commands** with inverse patches, transactional store (revision, structural sharing, subscriptions), undo/redo stack with coalescing, validation (schema + referential integrity + cycle-free parenting), migration chain, fixture corpus, project bundle serialise/deserialise (metadata only, not file I/O).
- **Must not own:** React, persistence I/O, renderer objects, time evaluation.
- **Depends on:** `@mf/core`. **Depended on by:** `evaluation`, all features, `persistence`.
- **Failure if broken:** state mutates outside commands → undo corrupt, autosave incoherent, "project data trapped in UI" becomes true.

### 4.4 Asset management (`@mf/assets`)
- **Purpose:** turn arbitrary files into typed, hash-addressed, integrity-checked assets.
- **Owns:** MIME sniffing and magic-byte probing, hashing, image/audio/font/3D-asset decoders (worker-side), media metadata probing (dimensions, duration, sample rate, codec), thumbnails/poster frames, font metadata + licence flag, asset ref resolution (id → bytes), missing/unsupported handling policy.
- **Must not own:** where bytes are stored (persistence), how they are drawn (render), document mutation (it returns results; `@mf/doc` commands apply them).
- **Depends on:** `core`, `persistence` (as a byte store port), `ir` (asset descriptors).
- **Failure if broken:** decode logic spreads into UI components, assets are duplicated in memory, and missing-asset handling becomes per-feature guesswork.

### 4.5 Scene & object system (`@mf/scene`)
- **Purpose:** define what visual elements *are*, independent of time and pixels.
- **Owns:** layer kind registry and per-kind schemas, static layer/transform/mask/effect-stack models, **render pass declaration** per layer kind (e.g. a 3D scene layer declares colour/depth/normal passes), layer bounds in local space, transform math helpers, parenting rules and cycle prevention, composition nesting rules.
- **Must not own:** animation evaluation, GPU, effects algorithms, UI.
- **Depends on:** `core`, `doc` (schemas), `ir` (descriptors).
- **Failure if broken:** renderer-derived behaviour leaks into the document ("if it's a blur, widen bounds by 3σ" hard-coded in the solver) and the headless core stops being headless.

### 4.6 Animation engine (`@mf/anim`)
- **Purpose:** deterministic time→value resolution.
- **Owns:** `Rational` time model, keyframe/track model, interpolation (linear, hold, Bézier/eased, stepped), curve maths (solve for x from t, then y), tangents and handle editing primitives, procedural modifiers, expression DSL (lexer/parser/AST/VM/sandbox limits), property resolver and stage pipeline, hierarchical transform solver.
- **Must not own:** the timeline UI, the graph UI, rendering, document storage of *which* properties are animatable (that registry lives with `scene`, and `anim` consumes it).
- **Depends on:** `core`, `doc` types, `ir`.
- **Failure if broken:** evaluation becomes frame-rate coupled (the brief's single most important prohibition) or a second animation implementation appears inside particles/text.

### 4.7 Evaluation engine (`@mf/eval`)
- **Purpose:** compose document + animation + sim + audio + effects into `EvaluatedScene`.
- **Owns:** the evaluation context, evaluation ordering, composition nesting recursion, culling/visibility resolution, pass requirement determination, evaluation caches (per-frame, keyed by content hash), `EvaluationMode` (draft/final), determinism assertions, IR hashing.
- **Must not own:** any GPU call, any UI, any document mutation.
- **Depends on:** `anim`, `sim`, `audio`, `vfx`, `typography`, `scene`, `ir`.
- **Failure if broken:** ordering bugs ("mask applied after blend", "particles sampled pre-expression") become untraceable and untestable.

### 4.8 Composite engine (`@mf/render` + `@mf/vfx` execution)
- **Purpose:** define the visual graph from scene → passes → pixels.
- **Owns:** pass compiler (scene → `FramePlan`), layer cache management, mask/blend/composite ordering, colour management transforms, nested-composition target management, effect/node execution planning to kernels, preview-quality mapping.
- **Must not own:** device creation or API specifics (that is `gpu`), document types.
- **Depends on:** `ir`, `gpu` (interface only), `vfx`, `scene`.
- **Failure if broken:** compositing order stops being specified and every bug fix becomes a visual guess.

### 4.9 Node graph system (`@mf/graph`)
- **Purpose:** executable visual-processing DAG.
- **Owns:** node/port/connection model, registry of node definitions (typed inputs/outputs, parameter schemas, kernel binding), compile-to-subplan, topological ordering, cycle detection, type validation, graph diagnostics, subgraph promotion, per-node preview targets, graph serialisation, graph→effect-stack bridging where a graph is embedded in a layer's effect position.
- **Must not own:** node *implementations* (kernels live in `@mf/vfx`; the registry binds ids), the curve editor (that is animation), the GPU.
- **Depends on:** `core`, `doc`, `vfx` (definitions only), `ir`.
- **Failure if broken:** the node editor becomes decorative (explicitly forbidden by §8 of the brief).

### 4.10 Effects engine (`@mf/vfx`)
- **Purpose:** the visual operators, in three forms: kernel references (GPU), CPU reference implementations, and node/effect definitions.
- **Owns:** blur, directional blur, glow/streaks, distortion (ripple, displacement), colour ops (grade, curves, levels, channels), procedural generators (noise, gradients, patterns, roto-noise), masks and mask combinators, blend kernels, warp/turbulence, pseudo-2D lighting, chromatic aberration, grain, renders of text/vector *sources* only where they are effects (never the scene layer itself).
- **Must not own:** pass scheduling (`render`), editor UI, document state.
- **Depends on:** `core`, `ir`, kernel manifest.
- **Failure if broken:** effects are implemented twice (once GPU, once in a node editor) with divergent behaviour.

### 4.11 Particle & simulation engine (`@mf/sim`)
- **Purpose:** deterministic procedural phenomena.
- **Owns:** emitter models, spawn distributions, integration stepping, force fields (gravity, directional, radial, vortex, turbulence with seeded noise), lifetime curves (size/colour/opacity/rotation), sub-frame emission scheduling, simulation state buffer layout (SoA typed arrays), checkpointing, `model` classification (numerical / procedural / stylised) per effect, CPU simulation path and GPU compute path with identical semantics (parity-tested via IR comparison), collision approximations (where offered) with explicit accuracy documentation.
- **Must not own:** rendering, document schema for emitter authoring (`scene`), audio input (`eval` passes audio features in as a service).
- **Depends on:** `core`, `doc` types, `ir`, `anim` (lifetime curves reuse property evaluation).
- **Failure if broken:** simulation sampling becomes render-rate dependent (nondeterministic scrub/render mismatch) or GPU/CPU paths diverge silently.

### 4.12 Typography system (`@mf/typography`)
- **Purpose:** text as a first-class visual object.
- **Owns:** font loading/registration (via asset port), shaping adapter (HarfBuzz WASM or equivalent) producing glyph runs, layout (line breaking, alignment, tracking/leading, paragraph & word spacing, RTL/bidi rules), text animators (per character/word/line with stagger index and order), glyph atlas generation and LRU management, output of glyph geometry into the IR.
- **Must not own:** the text editing UI, the document's text layer schema (in `scene`), animation evaluation (animators are tracked properties resolved by `anim`).
- **Depends on:** `core`, `assets`, `ir`, `anim`.
- **Failure if broken:** text becomes a special-case renderer path that cannot participate in masks, effects or per-character animation.

### 4.13 Audio engine (`@mf/audio`)
- **Purpose:** audio as an analysable, deterministically mappable signal.
- **Owns:** decode orchestration (via assets), offline analysis pipeline (`OfflineAudioContext` + own FFT: RMS, peak, spectrum bands, band energies, onset/beat detection with explicit heuristic labelling), fixed-rate feature grid (e.g. 60 Hz or per-video-frame), **baked analysis artefacts** stored as cache pinned to the asset hash, playback scheduling for preview (Web Audio graph, sample-accurate start, latency/drift reporting), waveform peak/tile generation for the timeline.
- **Must not own:** animation properties (mapping is a *binding* the animation layer resolves), export muxing (`export`), decoding primitives (`assets`).
- **Depends on:** `core`, `assets`, `ir`.
- **Failure if broken:** audio-reactive animation becomes frame-rate dependent (live analyser sampling) and therefore non-reproducible in export.

### 4.14 3D scene engine (`@mf/scene3d`)
- **Purpose:** integrated 3D motion design within the same composition and time model.
- **Owns:** three.js integration behind an adapter, scene graph projection from document, geometry primitives/instancing, materials (PBR subset + unlit + emissive), cameras (perspective/ortho, DOF as an effect), lights (directional/point/spot/ambient + shadows), environment/IBL, transform hierarchy, GLTF import mapping, render-target handoff to `@mf/gpu`, 3D picking/gizmo support data.
- **Must not own:** the document's 3D-layer schema (`scene`), animation (`anim`), compositing order (`render`).
- **Depends on:** `core`, `doc` types, `ir`, `gpu` (device port), three.js.
- **Failure if broken:** a second, parallel time/transform system emerges and 3D content cannot be keyframed or composited like everything else.

### 4.15 Rendering engine (`@mf/render` + `@mf/render-cpu`)
- **Purpose:** turn IR into pixels; provide a device-free reference path.
- **Owns:** `Backend` orchestration, pass scheduler, resource lifecycle per frame, preview loop, readback, `render-cpu` software rasteriser for tests and last-resort fallback (Canvas2D-based, quality-reduced, clearly labelled).
- **Depends on:** `ir`, `gpu`, `vfx`, `scene3d` (adapter), `graph`.
- **Must not own:** evaluation, UI.

### 4.16 GPU infrastructure (`@mf/gpu`)
- **Purpose:** the only place GPU APIs exist.
- **Owns:** adapters (`webgpu/`, `webgl2/`), capability probing, kernels (WGSL + GLSL + manifest), pipeline cache, resource pools, memory ledger, device-loss handling, profiling, offscreen surface management.
- **Must not own:** scene knowledge, effect semantics, scheduling policy.
- **Depends on:** `ir`, `core`.
- **Failure if broken:** API-specific code spreads across features and the "GPU-only architecture" prohibition is violated by accident.

### 4.17 Export & media pipeline (`@mf/export`)
- **Purpose:** produce verifiable files.
- **Owns:** export job model + queue, frame iteration and determinism assertions, still/sequence encoders, WebCodecs configuration probing, `VideoEncoder`/`AudioEncoder` orchestration, Mediabunny muxing, audio mixdown, cancellation, progress accounting, **verification** (demux-back, duration/frame-count checks, sample-frame pixel comparison), job reports, cleanup.
- **Must not own:** rendering internals (it asks `render` for frames), evaluation.
- **Depends on:** `eval`, `render`, `audio`, `persistence` (output sink), `ir`.
- **Failure if broken:** exports that "work" but produce invalid containers — explicitly named in the brief as unacceptable.

### 4.18 Storage primitives (`@mf/persistence`) and project lifecycle (`@mf/project-store`)

**`@mf/persistence` — storage primitives. Purpose:** durable byte/record storage with no document knowledge.
- **Owns:** IndexedDB database/versioning, object stores and indexes, OPFS directory layout and file handles, transaction helpers with retry/cancellation, quota inspection (`estimate`) and `persist()` request, integrity/hash verification of stored bytes, output sinks (File System Access writable streams, download fallback), in-memory store adapter for tests.
- **Must not own:** what a project is, what a document schema is, migrations, autosave policy, decoding, UI.
- **Depends on:** `core`. **Depended on by:** `assets`, `project-store`, `export`.
- **Failure if broken:** raw `indexedDB`/OPFS calls spread into features and storage becomes untestable without a browser database.

**`@mf/project-store` — document lifecycle over those primitives. Purpose:** make projects durable and recoverable.
- **Owns:** project repository (create/open/save/close/rename/duplicate/delete), autosave journal + compaction policy, recovery offer and diff summary, project library index, portable bundle import/export, asset-reference reconciliation on open, degraded-mode policy (no storage / quota exceeded / private mode).
- **Must not own:** storage mechanics (`persistence`), document schema and migration *functions* (`doc`), recovery UI (`apps/*`).
- **Depends on:** `core`, `doc`, `persistence`, `assets` (ref resolution).
- **Failure if broken:** autosave races the undo stack, recovery silently overwrites saved state, and quota handling becomes per-feature guesswork.

### 4.19 Runtime / workers (`@mf/runtime`)
- **Purpose:** worker boundaries, RPC, backpressure, capability/lifecycle.
- **Owns:** typed RPC envelopes, transferable marshalling, the three worker protocols, backpressure rules, worker restart policy, feature detection and capability aggregation (`CapabilityReport`).
- **Depends on:** `core`, `ir`. **Depended on by:** `assets`, `persistence`, `render`, app shell.

### 4.20 Editor core (`@mf/editor-core`)
- **Purpose:** all interaction logic that is not presentation.
- **Owns:** selection model (layer/keyframe/node/multi-select with anchor), gizmo maths (translate/scale/rotate/anchor in screen and local space, snapping candidates, alignment/distribution), timeline layout maths (frame↔pixel, ruler ticks, track row layout, magnet/hover), graph editor layout/hit-test maths, node-editor layout/hit-test maths, viewport navigation (zoom/pan, fit, pixel ratio), keyboard shortcut registry and command palette model, drag sessions producing **document commands**.
- **Must not own:** React components, CSS, GPU, evaluation.
- **Depends on:** `core`, `math`, `doc` (commands), `scene` (bounds), `anim` (curve maths for editing).
- **Failure if broken:** geometry is trapped in components and cannot be unit-tested; the 50% visual-quality target is met by unrefactorable ad-hoc code.

### 4.21 UI design system + shell (`@mf/ui`, `apps/motionforge`)
- **Purpose:** the product's visual identity and workspace composition.
- **Owns:** design tokens (graphite scale, accent ramp, spacing rhythm, type scale, motion durations/easings), primitives (inputs, numeric/drag fields, colour pickers, dropdowns, tabs, tooltips, context menus, popovers, dialogs), panel primitives, dock layout model + renderer, menubar/statusbar, theme and density variants.
- **Features** (composition viewport, timeline, graph editor, node editor, inspector, project browser, asset browser, render queue, settings) are React components + hooks that call `editor-core` and dispatch document commands; they own presentation and local ephemeral view state only.

### 4.22 Quality infrastructure (`tests/*`, `tools/*`)
- **Purpose:** make every claim checkable.
- **Owns:** fixtures, golden baselines (per backend), custom Vitest/Playwright reporters, benchmark harness, evidence pack generator, dependency-boundary checks, determinism harness.

---

## 5. Complete proposed directory structure

**Nothing below exists on disk.** This is the proposed layout for the *complete* long-term product; later stages will materialise it incrementally.

### 5.1 Top level

```
motionforge/
├── package.json                  # pnpm workspace root; scripts only, no product code
├── pnpm-workspace.yaml
├── tsconfig.base.json            # strict: true, noUncheckedIndexedAccess, exactOptionalPropertyTypes
├── tsconfig.json                 # solution-style references
├── .editorconfig  .gitattributes  .gitignore  .nvmrc
├── README.md                     # what it is, quickstart, status honesty
├── CHANGELOG.md
├── CONTRIBUTING.md               # command workflow: propose → test-first → evidence
├── LICENSE
├── apps/
├── packages/
├── tests/
├── tools/
├── docs/
└── .github/workflows/
```

| Folder | Belongs here | Does **not** belong here | Depends on | Why the boundary exists |
|---|---|---|---|---|
| `apps/` | Runnable deliverables (the product shell). Exactly one app. | Reusable logic | packages | The shell must be replaceable without touching the engines; keeps the engines headless-verifiable. |
| `packages/` | Headless, testable units with an explicit layer contract | App-only UI, global CSS | packages (downward only) | Enables CI-enforced dependency direction and fast Node tests. |
| `tests/` | Cross-package integration/e2e/visual/perf suites + fixtures + baselines | Unit tests (those live beside code) | packages, apps | Distinguishes "unit truth" from "system truth"; visuals are a system property. |
| `tools/` | Dev-time automation: codegen, audits, harnesses, benchmark runners | Shipped code | packages | Keeps build machinery out of the runtime dependency graph. |
| `docs/` | Living specs, ADRs, quality/quota artefacts | Generated API docs | — | Specs are first-class deliverables for a project of this size. |

`node_modules/`, `dist/`, `coverage/`, `.turbo/`, `*.tsbuildinfo` are generated and never designed.

### 5.2 Application shell

```
apps/motionforge/
├── index.html
├── vite.config.ts                 # dev proxy, worker format, chunk strategy, CSP-friendly build
├── tsconfig.json
├── public/                        # favicon, static icons only (no product assets)
└── src/
    ├── main.tsx                   # mount, error boundary, capability gate
    ├── App.tsx                    # shell composition only
    ├── app/
    │   ├── bootstrap.ts           # open store, request persistence, start workers, recover session
    │   ├── capability-gate.tsx    # backend/codec/storage report + degraded-mode UX
    │   ├── error-boundary.tsx
    │   └── routing.tsx            # in-app views: project library ↔ editor
    ├── features/                  # each folder = surface + hooks + local styles; no cross-imports
    │   ├── project-library/
    │   ├── workspace/             # dock composition, workspace presets, keyboard map
    │   ├── composition-viewport/  # DOM canvas host, overlays (rects/gizmos), nav, snap
    │   ├── viewport-3d/
    │   ├── timeline/
    │   ├── animation-graph/
    │   ├── node-editor/
    │   ├── inspector/
    │   ├── layer-outline/
    │   ├── project-browser/       # comps, assets, fonts, graphs
    │   ├── asset-import/
    │   ├── render-queue/
    │   ├── typography-panel/
    │   ├── particles-panel/
    │   ├── audio-panel/
    │   └── preferences/
    ├── commands/
    │   ├── registry.ts            # command ids, labels, default shortcuts → doc commands
    │   └── palette.ts
    ├── workers/
    │   ├── render.worker.ts       # thin: imports @mf/runtime render protocol
    │   ├── assets.worker.ts
    │   └── persistence.worker.ts
    ├── styles/
    │   ├── global.css             # resets, root tokens binding, focus rings
    │   ├── tokens.css             # single source of truth for design tokens
    │   └── motion.css             # durations/easings; honours prefers-reduced-motion
    └── lib/
        ├── hooks/                 # generic React hooks (useShortcut, useDragSession, …)
        └── telemetry.ts           # local-only perf/diagnostic collection (no network)
```

*Belongs here:* React components, hooks, feature UI, shell composition, worker entry files, design tokens, app-level configuration.
*Does not belong here:* evaluation logic, document commands, GPU code, kernel sources, effect maths, the dock *layout model* (in `@mf/ui`), curve maths (in `@mf/editor-core`).
*Depends on:* all packages, never the reverse.
*Why:* the brief's rule "no project data trapped inside UI" is only enforceable if the UI layer contains nothing but UI and calls.

### 5.3 Packages (23, each justified)

```
packages/
├── foundation/
│   ├── core/                     @mf/core
│   ├── math/                     @mf/math
│   └── ir/                       @mf/ir
├── domain/
│   ├── doc/                      @mf/doc
│   ├── assets/                   @mf/assets
│   ├── scene/                    @mf/scene
│   ├── anim/                     @mf/anim
│   ├── sim/                      @mf/sim
│   ├── typography/               @mf/typography
│   └── audio/                    @mf/audio
├── engine/
│   ├── eval/                     @mf/eval
│   ├── vfx/                      @mf/vfx            (operators + node/effect definitions)
│   ├── graph/                    @mf/graph          (DAG semantics; depends on vfx definitions)
│   ├── scene3d/                  @mf/scene3d
│   ├── render/                   @mf/render
│   ├── render-cpu/               @mf/render-cpu
│   ├── export/                   @mf/export
│   └── project-store/            @mf/project-store  (document lifecycle over persistence)
├── platform/
│   ├── gpu/                      @mf/gpu
│   ├── persistence/              @mf/persistence    (primitives only; no document knowledge)
│   └── runtime/                  @mf/runtime
└── authoring/
    ├── editor-core/              @mf/editor-core
    └── ui/                       @mf/ui
```

Boundary rationale for the five package groups:

| Group folder | Belongs here | Does **not** belong here | Depends on | Why the boundary exists |
|---|---|---|---|---|
| `foundation/` | Dependency-free primitives and the IR type seam | Anything with domain vocabulary | nothing (except `core`) | If these can import upward, everything above can too — this group is the floor the whole acyclic guarantee stands on |
| `domain/` | Pure models: document, scene, animation, assets, simulation, typography, audio | Rendering, GPU, scheduling, UI | `foundation` only | These must run in Node unchanged; mixing in rendering here is how "headless" dies |
| `engine/` | Computation that consumes domain models and IR: evaluation, operators, graphs, 3D, rendering, export, document lifecycle | Authoring UI, raw storage APIs | `foundation`, `domain`, and same-layer edges only where acyclic | Engines change for performance/capability reasons; placing them here lets them be replaced (e.g. `render-cpu`) without touching models |
| `platform/` | Browsers and devices as adapters: GPU, storage primitives, worker runtime | Product semantics (what a project, effect or layer is) | `foundation` only | Swap-ability (WebGPU↔WebGL2) and testability (in-memory store) require platform code to be ignorant of product meaning |
| `authoring/` | Interaction logic (`editor-core`) and the design system (`ui`) | Engines, document mutation logic, feature-specific screens | `foundation` and selected `domain`/`engine` read models | UI churn must not ripple into engines; the design system must import no domain package so it cannot become a second source of behaviour |

Boundary rationale per package (condensed; §4 has the full responsibility table):

| Package | Layer | Why it is a separate package (not merged) | Merge candidate if over-split |
|---|---|---|---|
| `core` | L0 | Dependency-free base; anything here is trusted by all | — |
| `math` | L0 | Pure maths, changes for its own reasons; heavily unit-tested | Could fold into `core`; kept separate for clarity of imports |
| `ir` | L2 | Types-only seam; must not import engines or AI can't reason about it | — |
| `doc` | L3 | Enforces command-only mutation; the largest test surface | — |
| `assets` | L3 | Decoding is worker-bound; policy-heavy | — |
| `scene` | L3 | Element definitions; consumed by eval+render+inspector | Could fold into `doc`; kept separate so `anim` doesn't import schema factories |
| `anim` | L3 | Determinism-critical; must be independently fuzz/unit-testable | — |
| `graph` | L3 | DAG semantics + validation + compilation; depends on `vfx` **definitions** only (one-way; `vfx` never imports `graph`) | Could fold into `vfx`; kept separate because graph *semantics* (cycles, typing, promotion) is a different concern from operator *content* |
| `sim` | L3 | SoA buffers + checkpointing; distinct perf profile | — |
| `typography` | L3 | WASM shaping + atlas lifecycle; heavy, isolated | Could fold into `render`; kept separate because text is a product pillar |
| `audio` | L3 | Web Audio/OfflineAudioContext + analysis artefacts | — |
| `eval` | L4 | The composition of all domain systems; must be testable headless | — |
| `vfx` | L4 | Operator library; both GPU and CPU variants | — |
| `scene3d` | L4 | The only place three.js exists | — |
| `render` | L4 | Pass compilation + scheduling | — |
| `render-cpu` | L4 | Reference/fallback rasteriser; no GPU import at all | Could fold into `render` later if the seam proves trivial |
| `export` | L4 | Media pipeline with its own verification logic | — |
| `gpu` | L1 | The only place GPU APIs exist; two adapters | — |
| `persistence` | L1 | Storage *primitives* with no document knowledge; keeps it at platform level | — |
| `project-store` | L3 | Document *lifecycle* (save/recovery/bundles); testable against an in-memory store | Could fold into `persistence`, but that would force an upward `persistence → doc` reference and put IDB in the same test surface as project semantics |
| `runtime` | L1 | Worker protocols + capability aggregation | — |
| `editor-core` | L3 | Interaction maths without React; keeps components thin | — |
| `ui` | L5 | Design system; imported by the app, imports no domain package | — |

### 5.4 Representative internals (three packages, fully expanded)

```
packages/domain/anim/src/
├── time/            rational.ts  frame-clock.ts  conversion.ts
├── tracks/          track.ts  keyframe.ts  track-ops.ts
├── interp/          linear.ts  hold.ts  bezier.ts  stepped.ts  easing-presets.ts
├── curve/           bezier-solve.ts  tangents.ts  speed-graph.ts
├── modifiers/       noise.ts  wiggle.ts  loop.ts  delay.ts
├── expression/      lexer.ts  parser.ts  ast.ts  compiler.ts  vm.ts  builtins.ts  limits.ts
├── resolve/         property-resolver.ts  pipeline.ts  transform-solver.ts  binding.ts
├── determinism/     invariants.ts   # pure-function guards + tests for clock leakage
└── __tests__/       (unit + property-based tests beside code)
```

```
packages/platform/gpu/src/
├── backend.ts           # RenderBackend interface (the seam)
├── capabilities.ts      # probing → BackendCapabilities
├── resources/           texture-pool.ts  buffer-pool.ts  target-cache.ts  memory-ledger.ts
├── pipeline-cache.ts
├── device-loss.ts
├── profiling.ts
├── kernels/
│   ├── manifest.ts      # single source of truth (name, ports, uniform block)
│   ├── generated/       # types.ts / uniforms.wgsl.ts / uniforms.glsl.ts (codegen output)
│   └── <kernel>/        <kernel>.wgsl  <kernel>.glsl  kernel.ts (binding only)
├── webgpu/              device.ts  execute.ts  compute.ts  raster.ts  readback.ts
└── webgl2/              context.ts  execute.ts  raster.ts  fallback-compute.ts  readback.ts
```

```
packages/engine/render/src/
├── pass-compiler/       scene-to-plan.ts  layer-plan.ts  effect-plan.ts  graph-plan.ts
├── compositor/          blend.ts  masks.ts  target-stack.ts  nesting.ts
├── color/               linearise.ts  output-transform.ts  dither.ts
├── layer-cache.ts
├── preview/             loop.ts  frame-pacing.ts  quality.ts
└── readback/            frame-reader.ts
```

*Boundaries in these trees:* no `.wgsl` outside `@mf/gpu`; no `three` import outside `@mf/scene3d`; no `react` or DOM outside `apps/*` and `@mf/ui`; no `indexedDB`/OPFS outside `@mf/persistence`; no `VideoEncoder` outside `@mf/export`; no `AudioContext` outside `@mf/audio`.

### 5.5 Tests

```
tests/
├── unit/                    # only when a test spans packages; otherwise tests live beside code
├── integration/             # doc↔anim, eval↔render(IR), graph↔vfx, audio↔anim, export↔render
├── e2e/                     # Playwright: complete workflows, no internals
├── visual/                  # golden-frame suites, per-backend baselines, tolerance policy
├── perf/                    # budgets + trend reports (not hard-fail except regressions > N%)
├── persistence/             # save/reload/autosave/recovery/migration/missing-asset
├── determinism/             # double-run IR hash equality, seeded RNG/particle replay
├── fixtures/
│   ├── projects/            # hand-authored .mfproj files, one per feature area
│   ├── assets/              # tiny deterministic media (generated, licence-clean)
│   ├── expected-ir/         # hashed IR snapshots (the "animation truth" corpus)
│   └── golden/              # PNG baselines: {backend}/<suite>/<case>.png
└── harness/                 # shared launchers, fixture loaders, comparators
```

| Folder | Belongs | Does not belong |
|---|---|---|
| `integration/` | Two-or-more-package behaviour assertions | Single-function checks |
| `e2e/` | User-level workflows driven through the real UI | Anything that imports internals |
| `visual/` | Frame correctness, layer order, alpha, effects, 3D output, resolution | Logic assertions (use IR hashes instead) |
| `fixtures/` | Small, deterministic, licence-clean, versioned inputs | Large binary media, generated output |

### 5.6 Tooling

```
tools/
├── codegen/kernels/          # manifest → TS/WGSL/GLSL uniform declarations; CI staleness check
├── codegen/property-registry/# layer/property schema → inspector metadata + docs table
├── audit/deps/               # dependency-cruiser config + layer enforcement
├── audit/bundle/             # bundle size budgets per entry
├── audit/shaders/            # WGSL validation via naga CLI (dev-only)
├── bench/                    # scenario runners (particles, layers, graphs, export)
├── evidence/                 # milestone evidence pack generator (see §10)
└── scripts/                  # setup, fixture regeneration, baseline update (guarded)
```

*Not here:* anything imported at runtime. `tools/` may depend on packages; packages never depend on `tools/`.

### 5.7 Documentation

```
docs/
├── README.md                 # index, reading order
├── architecture/
│   ├── overview.md  layers.md  dependency-table.md  data-flow.md  evaluation.md
│   └── decision-records/ (ADR-0001…)
├── specs/
│   ├── document-format.md  property-pipeline.md  node-graph-semantics.md
│   ├── particle-model.md  typography.md  audio-analysis.md  3d-scene.md
│   ├── render-pipeline.md  color-management.md  export-formats.md
├── design/
│   ├── principles.md  tokens.md  density-and-spacing.md  iconography.md
│   ├── motion-guidelines.md  viewport-interaction.md  shortcuts.md
├── quality/
│   ├── acceptance-framework.md  testing-strategy.md  performance-budgets.md
│   ├── simulation-claims.md  determinism-policy.md  evidence-index.md
├── adr/                      # one file per irreversible decision
├── user/                     # guides, written as features ship (never ahead of them)
└── skills-plan/              # populated only in the NEXT workflow phase (GitHub Skills)
```

*Boundary:* `docs/` is normative where it describes behaviour (specs) and descriptive where it explains (user guides). Documentation must never claim an unimplemented capability — that would violate §10 rule 3 as surely as UI would.

### 5.8 Repo infrastructure

```
.github/workflows/
├── ci.yml              # typecheck → lint → boundary audit → unit → integration → build
├── visual.yml          # Playwright visual + parity (SwiftShader flags, per-backend baselines)
├── perf.yml            # scheduled benchmarks, trend comment, regression gate
├── e2e.yml             # workflow suites
└── release.yml         # static deploy + build provenance
```

---

## 6. Core data flow and subsystem dependencies

### 6.1 Dependency table (the enforceable contract)

Every package's allowed imports, exactly. This table *is* the `dependency-cruiser` allowlist; anything not listed is a build failure.

| Package | Layer | May depend on | Notable forbidden imports |
|---|---|---|---|
| `core` | L0 | — | anything |
| `math` | L0 | `core` | anything domain-specific |
| `ir` | L0 | `core` (types only) | every engine, platform and UI package |
| `gpu` | L1 | `ir`, `core` | `doc`, `scene`, `eval`, `render`, `three`, DOM |
| `persistence` | L1 | `core` | `doc`, `project-store`, `assets`, DOM |
| `runtime` | L1 | `core`, `ir` | `doc`, `eval`, `render`, DOM |
| `doc` | L2 | `core`, `ir` | `anim`, `render`, `gpu`, React, `persistence` |
| `scene` | L2 | `core`, `doc`, `ir` | `render`, `gpu`, `anim` |
| `anim` | L2 | `core`, `math`, `doc`, `scene`, `ir` | `render`, `gpu`, `sim`, React |
| `assets` | L2 | `core`, `persistence`, `ir` | `render`, `eval`, DOM |
| `sim` | L2 | `core`, `math`, `doc`, `anim`, `ir` | `gpu`, `render` |
| `typography` | L2 | `core`, `assets`, `anim`, `ir` | `gpu`, `render` (atlas *data* only, no device) |
| `audio` | L2 | `core`, `assets`, `ir` | `anim`, `eval` (features are pushed in, never pulled) |
| `vfx` | L3 | `core`, `math`, `ir`, `gpu` (kernel manifest) | `graph`, `eval`, `render`, `doc` |
| `graph` | L3 | `core`, `doc`, `vfx`, `ir` | `eval`, `render` internals |
| `scene3d` | L3 | `core`, `doc`, `ir`, `gpu` (device port), `three` | `render` internals, `eval`, React |
| `render` | L3 | `core`, `ir`, `gpu` (interface), `vfx`, `graph`, `scene`, `scene3d` (adapter port) | `doc` (must consume IR only), React, `export` |
| `render-cpu` | L3 | `core`, `math`, `ir`, `vfx` | `gpu` (must be device-free) |
| `eval` | L3 | `core`, `doc`, `scene`, `anim`, `graph`, `sim`, `typography`, `audio`, `vfx`, `ir` | `gpu`, `render`, `three`, React |
| `project-store` | L3 | `core`, `doc`, `persistence`, `assets` | `render`, React |
| `export` | L3 | `core`, `ir`, `eval`, `render`, `audio`, `persistence`, `project-store` | React, `doc` mutation |
| `editor-core` | L3 | `core`, `math`, `doc`, `scene`, `anim` | `render`, `gpu`, React |
| `ui` | L4 | `core`, `editor-core` (types) | every domain/engine package |
| `apps/motionforge` | L4 | everything | — |

Two same-layer edges exist and are legal because they are acyclic and one-directional in intent:
`graph → vfx` (graph consumes operator *definitions*; `vfx` never imports `graph`) and `render → scene3d` (render talks to a *minimal adapter port*; `scene3d` never imports `render`).

Cycles that must **never** exist (each is an explicit CI rule): `anim ↔ doc`, `eval ↔ render`, `graph ↔ vfx`, `scene3d ↔ render`, `ui ↔ doc` (the UI dispatches commands; the document knows nothing about the UI), `persistence → doc`.

### 6.2 Dependency analysis: foundations, dependents, bottlenecks

**Tier 0 — foundations (everything breaks without them):** `core`, `math`, `ir`, `doc`, `gpu` (interface + one backend), `runtime`, `persistence`.
**Tier 1 — first-order dependents:** `anim`, `assets`, `scene`, `project-store`.
**Tier 2 — composition:** `eval`, `render`, `vfx`, `graph`, `sim`, `typography`, `audio`, `scene3d`.
**Tier 3 — product surface:** `export`, `editor-core`, feature UIs.

**Four architectural bottlenecks** (where interface mistakes are most expensive):

1. **`EvaluatedScene` (the IR seam).** If it is too thin, `render` starts poking into document objects (coupling + untestable). If it is too fat, evaluation does renderer work (nondeterminism, GPU-locked tests). Mitigation: IR carries *resolved semantics*, never device handles — buffers are described, not allocated — and every addition to IR requires a golden-hash update plus a CPU-render test.
2. **Property resolution (in `anim`, used by everyone).** Every subsystem wants "a value that animates" (particles, text animators, effect params, node params, material colours). If resolution is not the single path, duplicates appear within two increments. Mitigation: the property registry lives with `scene`, resolution lives in `anim`, and *no* feature may read a static document value directly during evaluation (lint-enforced via a `resolveProperty()`-only accessor).
3. **`FramePlan` + kernel manifest (`render`/`gpu`).** The dual-backend promise collapses if kernels are written ad hoc in WGSL only. Mitigation: manifest is the compile-time gate; adding a kernel without GLSL fails CI.
4. **Time entry.** Any code path that reads `performance.now()`, `Date.now()` or an audio analyser inside evaluation destroys export/scrub equality. Mitigation: a `determinism` lint boundary + a test that evaluates the same frame twice and under a shuffled playback history and compares IR hashes.

### 6.3 End-to-end trace (one concrete example)

*"A blurred, animated title with particles reacting to the beat, exported as MP4."*

1. Title layer created → `doc` command → revision bump.
2. Scale track added → keyframes → `anim` resolves per frame (stage 1–4) → world matrix (stage 5).
3. Blur effect added → `vfx` definition → `graph`/`render` plans a two-pass separable blur with quality multiplier.
4. Particle emitter with `audio.band(low)` binding → `audio` supplies the fixed-rate feature grid from the **baked analysis** (not a live analyser) → `sim` steps deterministically with seeded RNG → `ParticleSnapshot` in IR.
5. `eval` produces `EvaluatedScene` for frame f (pure, hashed).
6. `render` compiles passes: text→glyph quads, particles→instances, blur→two passes, masks→alpha, blend→parent target.
7. Preview: `gpu.execute(plan)` → present to worker-owned `OffscreenCanvas`.
8. Export: same `evaluateFrame` + same pass compilation at full resolution → `convertToBlob`/`VideoFrame` → `VideoEncoder` → Mediabunny mux → **verification** → job report → completed.

Every step in this trace has a unit or integration test that does not require a GPU, except steps 7–8, which have both a CPU-reference test and a browser test.

---

## 7. Technology choices and alternatives

Each row: **choice**, **status**, **why**, **alternative + why not**, **when it is re-evaluated**. Nothing here is installed; this is a recommendation set for owner approval.

### 7.1 Application platform

| Area | Recommended | Status | Rationale | Alternative / trade-off |
|---|---|---|---|---|
| Language | **TypeScript** (strict, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) | ASSUMPTION | The document model, IR and kernel contracts are types-first; strictness pays for itself in serialisation and migration work | Plain JS: unacceptable for a 12-stage format evolution |
| UI | **React 19** | ASSUMPTION | Ecosystem, concurrency features for a dense UI, team familiarity; the architecture deliberately keeps React out of L0–L3, so React is replaceable at the shell boundary | Svelte/Solid (smaller, faster, weaker ecosystem for complex docking/virtualisation); Preact (React-compatible, smaller — viable if bundle budget becomes tight) |
| Build | **Vite 6 + pnpm workspaces** | ASSUMPTION | Fast HMR, first-class workers, simple library-mode builds per package, no framework lock-in | Turbopack/Nx/Webpack: heavier; Nx adds value only if cache/dist orchestration becomes a real bottleneck |
| CSS | **CSS Modules + a token layer** (`@mf/ui`) | ASSUMPTION | Scoped styles without a runtime cost; a *single* token source prevents the "randomly coloured panels" failure the brief forbids | Tailwind: convenient but encourages per-file visual drift and makes a coherent design system harder to enforce; styled-components: runtime overhead in a 60 Hz UI |
| State | **Document: custom transactional store. UI: Zustand (or plain context for shallow cases)** | ASSUMPTION | The document cannot be a generic state library — it needs commands, inverses, revisions and patches | Redux Toolkit: viable but its action model duplicates the command model; MobX: implicit reactivity is dangerous for determinism |
| Strictness tooling | ESLint (typed rules), `dependency-cruiser`, `prettier` | DECISION | Boundaries need mechanical enforcement, not review discipline | Manual review: fails by stage 4 |

### 7.2 Rendering

| Area | Recommended | Status | Rationale | Alternative / trade-off |
|---|---|---|---|---|
| Primary GPU API | **WebGPU** | **CONFIRMED available**: Chrome/Edge stable since 113; Safari 26 (Sept 2025) on macOS/iOS; Firefox stable on Windows since 141, macOS following — Linux/Android not fully stable; global support commonly cited around 82% of users in 2026 | Compute shaders are the difference between "particles at 5k" and "particles at 500k"; explicit pipelines avoid draw-call overhead; matches the brief's GPU direction | WebGL2-only: simpler, universal, but no compute and higher per-draw overhead — would cap particle counts and force a rewrite later |
| Fallback | **WebGL2** with a *feature-tiered* experience | **CONFIRMED** available universally | Rule 9 of §10 forbids a GPU-only-to-WebGPU architecture; tiering keeps the fallback honest rather than broken | Canvas2D fallback only: too slow for the product claim; retained only for `render-cpu` tests and emergency still rendering |
| Shading | **WGSL + GLSL twins generated around one manifest** | DECISION | Explicit, debuggable, and avoids an opaque transpiler in the most correctness-critical layer | Naga/WASM WGSL→GLSL: removes duplication but adds an immature browser toolchain and a silent-failure surface; revisit at >40 kernels |
| 3D management | **three.js** (WebGL2 path `WebGLRenderer`; WebGPU path `WebGPURenderer`/TSL) | **CONFIRMED** that `WebGPURenderer` has been production-usable since r171 with automatic WebGL2 fallback and TSL compiling to WGSL/GLSL; **UNCERTAIN** — device/context sharing with *our* `GPUDevice`, and post-processing on the WebGPU stack, must be proven (P3) | Using a mature scene-graph stops the 3D subsystem from becoming an accidental engine project | Hand-written 3D: months of work duplicating three's math/loaders/materials; Babylon.js: heavier, its own material system fights our IR |
| 2D vector raster | **CPU tessellation → GPU triangles** | DECISION | Predictable, identical on both backends, testable without a GPU | Analytic GPU curves: beautiful, but backend-specific, hard to antialias consistently, hard to unit test |
| Text | **HarfBuzz (WASM) shaping + glyph atlas + quads** | **CONFIRMED** HarfBuzz has mature WASM builds; **UNCERTAIN** bundle size and complex-script performance (P9) | Per-glyph quads are a hard requirement for per-character animation | Canvas2D `fillText`: cannot animate per glyph, cannot do per-glyph effects; browser-only shaping is not deterministic across platforms |

### 7.3 Audio

| Area | Recommended | Status | Rationale | Alternative |
|---|---|---|---|---|
| Analysis | **OfflineAudioContext decode + own FFT (band energies, RMS, peak, onsets) baked to a fixed-rate grid** | **CONFIRMED** that `OfflineAudioContext` can render faster than real time and that analyser sampling during offline rendering requires `suspend()`-based scheduling — which is exactly why we compute features ourselves from decoded PCM instead of relying on `AnalyserNode` timing | Determinism: an export must use the *same* features as the scrub preview. A live analyser cannot provide that | Live `AnalyserNode` mapping: rejected — frame-rate dependent, non-reproducible |
| Playback | Web Audio graph, sample-accurate `start(when)`, drift measurement against the transport clock | ASSUMPTION | Standard approach; the open problem is keeping the visual transport and audio clock in agreement (OQ-9) | `HTMLAudioElement`: no sample accuracy, no per-frame control |

### 7.4 Persistence

| Area | Recommended | Status | Rationale | Alternative |
|---|---|---|---|---|
| Structured data | **IndexedDB** (small custom wrapper, not Dexie/IDB library) | **CONFIRMED**; quotas are large but **best-effort and evictable**, and `persist()` is advisory | A ~200-line repository layer is more predictable than a dependency in the data-integrity path | Dexie: fine, but adds abstraction over the thing we most need to reason about (transactions, durability) |
| Large binaries | **OPFS**, content-addressed | **CONFIRMED** available; shares the same quota bucket as IDB; disabled in Safari private browsing | Random-access file semantics, no blob-size pain | IDB blobs only: simpler, slower, memory-hungry for large media |
| Autosave | **Journal of command patches + periodic snapshots** | DECISION | Bounded loss, cheap writes, recovery diff possible | Snapshot-only autosave: expensive on large projects, loses command granularity |

### 7.5 Export

| Area | Recommended | Status | Rationale | Alternative |
|---|---|---|---|---|
| Video encode | **WebCodecs `VideoEncoder`** | **CONFIRMED**: Chrome/Edge 94+, Firefox 130+ desktop, Safari 16.4+ (video), Safari 26+ (full incl. audio). Firefox for Android: none | Only browser API giving frame-by-frame control and faster-than-realtime encoding | `MediaRecorder`: real-time only, not frame-accurate, cannot satisfy the determinism rule — may be offered only as a clearly-labelled real-time capture |
| Audio encode | **`AudioEncoder`** where available | **CONFIRMED with a sharp edge**: AAC encode is unavailable in Firefox (all platforms) and on desktop Linux (all browsers) | Determines whether MP4-with-audio can be promised per browser — it cannot, universally | Opus in WebM as the audio-safe default; H.264+AAC MP4 where probed supported |
| Muxing | **Mediabunny** (MPL-2.0) | **CONFIRMED**: current maintained option; `mp4-muxer`/`webm-muxer` are deprecated by the same author in its favour; MDN names Mediabunny | One library for MP4 + WebM, muxing *and* demuxing (which we need for export verification) | Hand-rolled muxer: weeks of work and a reliability risk in exactly the place the brief says we must not guess |
| Still encode | `OffscreenCanvas.convertToBlob('image/png'\|'image/jpeg')` | **CONFIRMED** (Safari 16.4+) | No dependency, GPU→browser-native encode | Custom PNG encoder: unnecessary |

### 7.6 Testing

| Area | Recommended | Status | Rationale | Alternative |
|---|---|---|---|---|
| Unit | **Vitest** (+ fast-check for property-based maths/determinism tests) | ASSUMPTION | Vite-native, fast, works in Node and browser mode | Jest: slower, ESM friction |
| E2E / visual | **Playwright** | **CONFIRMED** headless Chromium can run WebGPU via SwiftShader with `--enable-unsafe-webgpu --enable-features=Vulkan --use-vulkan=swiftshader --use-angle=swiftshader` under `xvfb-run`, and that software rasterisation differs from hardware (baselines must be per-backend and per-environment) | One runner for workflow + visual + perf-smoke | Puppeteer: viable, weaker test runner ergonomics; WebDriverIO: unnecessary |
| Determinism | **IR-hash golden corpus** | DECISION (our own harness) | Tests animation correctness with no GPU and near-zero flake | Pixel-only testing: slow, flaky, and silent about *why* a value is wrong |
| Perf | Custom benchmark harness + `perf.yml` trend job | DECISION | Perf regressions need trends, not single-run pass/fail | Bundling into CI as hard gates: too flaky for shared runners |

### 7.7 Libraries explicitly *not* adopted

| Library | Verdict | Reason |
|---|---|---|
| GSAP / anime.js | **No** | Our animation engine must be deterministic, document-driven and frame-addressable; timeline-first tween libraries fight that model. Using one would create a second animation system. |
| Fabric.js / Konva | **No** | They own scene state and event handling; both would conflict with our document and viewport architecture. |
| react-flow | **No for the product graph editor** | Visually and behaviourally opinionated; the brief forbids inherited interface identity. Our node editor needs typed ports, cycle diagnostics and kernel binding. (A layout algorithm such as ELK/dagre may be adopted for *graph layout maths only* — an isolated, testable utility.) |
| Lottie / lottie-web | **No** as runtime | Not a document model for this product. A future *import* path is a separate, explicitly-scoped feature and is out of current scope. |
| Redux / MobX for the document | **No** | Duplicates commands/revisions; implicit reactivity threatens determinism. |
| Comlink | **No** | Hides transfer costs and backpressure; our protocol must be explicit and diagnosable. |
| Dexie / idb wrapper | **No for now** | Small custom layer keeps transactions and durability explicit; revisit if IDB complexity grows. |
| CSS-in-JS runtimes | **No** | Runtime cost in a 60 Hz professional UI; CSS Modules + tokens give the same consistency. |
| `eval`/`new Function` expressions | **No** | CSP-hostile, non-deterministic surface, no termination bound; replaced by our restricted VM. |

---

## 8. Technical risks and feasibility questions

Severity: **Critical** (threatens a pillar capability or a non-negotiable rule) · **High** (significant rework or degraded capability) · **Medium** (localised rework) · **Low** (polish). Each risk names a **validation** (a prototype or test that resolves it) and is tagged **CONFIRMED / UNCERTAIN / ASSUMPTION** where a fact is involved.

### 8.1 Platform capability risks

| # | Risk | Sev | Current state | Validation |
|---|---|---|---|---|
| R1 | **WebGPU not universal in the user base** (Linux/Android Firefox unstable; older devices) | High | **CONFIRMED**: shipping in all major desktop engines; ~18% of users without it | Decide the supported-browser floor (OQ-1) and ship tier B/C experiences as first-class, not degraded screenshots. Capability gate tested in CI with a forced tier override. |
| R2 | **WebGL2 fallback cannot match WebGPU features** (no compute; instancing limits; float RT variability) | High | **CONFIRMED** structurally; exact limits vary by device | Prototype P4: run the particle budget and effect suite on WebGL2; publish the *measured* tier-B ceilings in the UI rather than guessing. |
| R3 | **three.js device/context sharing** with our render worker's device | High | **UNCERTAIN** | Prototype P3 (first wave). Fallback designed: separate 3D target + `ImageBitmap` copy, with measured cost. |
| R4 | **Codec/container gaps** (no AAC encode in Firefox/Linux; no WebCodecs in Firefox Android; Safari audio encode only from 26) | High | **CONFIRMED** | Runtime capability probe + a codec matrix surfaced in the export UI; export verification demuxes the output. Matrix documented in `docs/specs/export-formats.md`. |
| R5 | **Storage eviction / private-mode** (best-effort quotas; OPFS disabled in Safari private) | High | **CONFIRMED** | `persist()` + quota monitoring + journal + degraded-mode UX; tests that simulate a full quota and an evicted asset. |
| R6 | **Headless visual testing of GPU output** in CI | Medium | **CONFIRMED** possible with SwiftShader flags; **CONFIRMED** output differs from hardware | Per-backend baselines + tolerance policy; hardware runs separate and non-golden; parity job fails if no adapter is present (so it can never "pass testing nothing"). |
| R7 | **OffscreenCanvas + Web Worker** availability/behaviour differences | Low-Med | **CONFIRMED** available (OffscreenCanvas in all current engines, workers since Firefox 105 / Safari 16.4) | Bootstrap test on Chrome + Safari asserting worker + canvas + `convertToBlob`. |

### 8.2 Rendering and simulation risks

| # | Risk | Sev | Current state | Validation |
|---|---|---|---|---|
| R8 | **Deterministic timeline evaluation** under scrub, playback, export and varying frame rates | Critical | Design addresses it (integer frames, rational fps, pure evaluator) — but unproven in code | Determinism harness: evaluate frames {0..N} in three orders and two fps; compare IR hashes exactly. Fuzz with random command sequences. This is a **gate** before any rendering work proceeds. |
| R9 | **Particle scale** — 100k+ particles with forces and trails at 60 fps | High | **UNCERTAIN**; compute shaders materially change the ceiling but sustained throughput on integrated GPUs is unknown | Prototype P4 + benchmark matrix across tiers (integrated dGPU, discrete, Apple silicon). Define *honest* published budgets. |
| R10 | **GPU/CPU simulation parity** (same seed → same result within tolerance) | High | **UNCERTAIN**; float differences across shader compilers are real | Parity test: same emitter, 600 frames, compare particle positions histogram within documented tolerance; fail loudly if outside. |
| R11 | **Complex compositing graphs** — cycles, type errors, evaluation blowup | Med | Design addresses it (typed ports, cycle detection, explicit cycle rules) | Graph fuzz tests: random DAGs and random *invalid* graphs must produce diagnostics, never hangs; per-node preview costs bounded by a budget check. |
| R12 | **3D→2D integration quality** (colour space, alpha, DOF, shadows, antialiasing across backends) | High | **UNCERTAIN** | Golden-render fixtures for: alpha edge, premultiplication, shadow softness, depth-of-field, camera animation. Colour management spec written *before* the 3D stage. |
| R13 | **Memory** — large comps, big particle buffers, multiple render targets, glyph atlases, 4K/8K exports | High | **UNCERTAIN**; browser tab memory limits and GPU VRAM limits vary widely | Memory ledger + a "large project" fixture (e.g. 200 layers × 6 effects at 4K) with a measured ceiling; hard limits surfaced to the user before an OOM; readback chunking for large exports. |
| R14 | **High-resolution rendering** — 4K with heavy effects may exceed texture/time budgets | Med | **UNCERTAIN** | Tiled rendering design (region-based passes) evaluated in prototype P6; if necessary, exports tile and stitch (documented). |
| R15 | **Device/context loss** mid-session or mid-export | Med | **CONFIRMED** that both APIs expose loss events (`device.lost`, `webglcontextlost`) | Chaos test: force device loss during preview and during export; assert full recovery from document with no data loss and a resumable export. |

### 8.3 Authoring and workflow risks

| # | Risk | Sev | Current state | Validation |
|---|---|---|---|---|
| R16 | **Restricted expression language proves too limited** for real motion-design work | Med | **UNCERTAIN** | P7: implement ~20 real motion-graphics scenarios in the DSL; if a scenario is impossible, extend the standard library before extending the grammar. |
| R17 | **Bezier-in-value-space vs portable normalised handles** (format interop later) | Low-Med | DECISION made; conversion path documented | Spec test: converting value-space handles to normalised and back is lossless within stated precision. |
| R18 | **Text shaping correctness** for Arabic/Devanagari/CJK and vertical text | Med | **UNCERTAIN** | P9: shaping fixtures with expected glyph run hashes; fallback: ship Latin/Cyrillic/Greek confidently, mark others experimental — loudly. |
| R19 | **Audio/video sync drift** during playback (Web Audio clock vs rAF transport) | Med | **UNCERTAIN** | Measure drift over 10 minutes; design a clock correction policy; export path is unaffected because it does not use the audio clock. |
| R20 | **Undo granularity and memory** on very large edits (e.g. moving 500 keys) | Med | **UNCERTAIN** | Patch-size benchmarks; coalescing policy tests; bounded history with a documented eviction rule. |
| R21 | **Performance of the authoring UI** (timeline with 5k keys, node graph with 300 nodes), independent of GPU | High | **UNCERTAIN** | Canvas-based surfaces with pure layout maths; budget: ≤4 ms/frame for timeline paint at 5k keys on a mid-tier laptop; harness in `tests/perf`. |
| R22 | **Visual quality target (50% weighting)** requires a real design system before features proliferate | High | Design tokens planned, not built | Design system stage precedes feature expansion; token sheet reviewed against the brief's "avoid" list; visual acceptance rubric (§10) applied per milestone. |

### 8.4 Explicit statement of unresolved assumptions

These are **not** verified facts and should not be repeated as such:

- **A-1:** three.js can render into a texture using a device/context owned by our worker, on both backends (R3).
- **A-2:** a single render worker can sustain preview and export without freezing the UI (believed yes; measured in P5).
- **A-3:** HarfBuzz-WASM shaping is fast enough to re-shape on every text edit at 60 fps for typical titles (P9).
- **A-4:** a CPU reference rasteriser (`render-cpu`) can match the GPU pipeline closely enough to be a meaningful test oracle (tolerance policy needed).
- **A-5:** users accept a restricted expression language rather than wanting JavaScript (R16).
- **A-6:** WebGPU compute on integrated GPUs provides a materially higher particle ceiling than WebGL2 instancing (P4).

---

## 9. Preliminary implementation dependency map

Ordering principle: **prove the spine before building limbs.** The spine is *document → animation → evaluation → IR → one pass → one pixel → one verified export*. Nothing visual is "finished" until the spine can carry it.

This is a dependency ordering, **not** the twelve stages (those are derived later, after the GitHub Skills phase and this review).

### 9.1 Wave structure

```
WAVE 0  Evidence & foundations            (no product UI)
  P1 capability probe  P2 determinism harness  P3 3D device sharing
  P4 particle budget   P5 worker/export pipeline  P6 4K/tiling reality
  P7 expression DSL    P8 node-graph execution  P9 text shaping
  → plus: monorepo skeleton, boundary lint, CI, design-token spike

WAVE 1  Core truth
  core/math/ir → doc (schema, commands, undo, validation, migration harness)
  → anim (time model, tracks, interpolation, resolver) → eval (first IR)

WAVE 2  First pixels
  gpu (WebGPU backend + 5 kernels) → render (pass compiler) → preview loop
  → shell + dock + viewport (zoom/pan/selection) → render-cpu reference

WAVE 3  First truth-in-motion
  timeline (layout, scrub, keys) → animation graph (curve editing)
  → viewport manipulation (gizmos, snapping) → first golden visual suite

WAVE 4  Composition
  scene (shapes, groups, masks, blend) → vfx (core effects) → layer/nested comps
  → effect UI in inspector

WAVE 5  Persistence & recovery
  persistence (IDB/OPFS primitives) → project-store (journal, recovery, bundles)
  → project save/reload e2e → asset import pipeline (image/font first)

WAVE 6  Executable graphs
  graph (model, validation, compile) → node editor UI → kernels for node ops
  → per-node previews

WAVE 7  Typography
  typography (shaping, atlas, layout) → text layer → per-char animators → kinetic presets

WAVE 8  Simulation
  sim (emitters, forces, lifetime, CPU path) → particle UI → GPU compute path
  → parity tests → trails/instancing

WAVE 9  Audio
  audio (decode, analysis bake, feature grid) → waveform UI → bindings → audio-reactive demos

WAVE 10 3D
  scene3d (adapter, primitives, materials, lights, shadows) → 3D viewport
  → camera/object animation → 3D↔2D integration → render passes

WAVE 11 Export
  export (stills → sequences → video with probe+mux+verify) → render queue UI
  → cancellation/cleanup/error reporting

WAVE 12 Fallback, hardening, audit
  WebGL2 tier completion + capability gate → perf budgets → accessibility
  → full regression → evidence pack → audit & correction
```

### 9.2 Classification

| Question | Answer |
|---|---|
| **Must be built first** | Monorepo + boundary enforcement; capability probe; determinism harness; `core`/`math`/`ir`/`doc`; time model; property resolver; evaluation skeleton. |
| **Can be developed in parallel** (once the spine exists) | `typography` ∥ `sim` ∥ `audio` ∥ `scene3d` (they meet only through IR); `ui` design system ∥ GPU kernels; `graph` ∥ `vfx` definitions. |
| **Requires foundations** | Everything from Wave 2 onward. Specifically: no node editor before `graph` semantics; no particle GPU path before the CPU path; no export before deterministic frame evaluation. |
| **Must not be attempted prematurely** | Node-graph GPU execution before IR + kernel manifest are stable; 3D shadows/DOF before colour management; video export before a verified frame-readback path; expressions before the resolver exists; WebGL2 parity before the WebGPU kernels are correct. |
| **Needs a technical prototype first** | 3D device sharing (P3), particle scale (P4), worker export pipeline (P5), 4K/tiling (P6), expression throughput (P7), node-graph compile+execute (P8), text shaping (P9), plus the determinism (P2) and capability (P1) probes. |

### 9.3 Hard prerequisite gates

These are *gates*, not suggestions (they encode rule 16: no proceeding past a failed prerequisite):

1. **Determinism gate:** IR-hash equality across orders and frame rates — before any rendering stage is called done.
2. **IR gate:** CPU reference render of a fixture must match expectations before a GPU kernel is trusted.
3. **Persistence gate:** save → reload → identical IR hash for the fixture corpus — before any feature claims project support.
4. **Export gate:** verification report (demux + frame count + duration + sampled pixel compare) — before "video export" appears in any status claim.
5. **Fallback gate:** each feature's tier-B (WebGL2) behaviour must be implemented and tested, or the feature must be explicitly marked unavailable on that tier in the UI.
6. **Visual gate:** milestone screenshots pass the visual rubric, not just "it runs".

---

## 10. Testing and quality acceptance framework

**Current status: nothing has been tested. No test has been written or run.** This section defines what *will* constitute evidence.

### 10.1 Two equal acceptance dimensions

Every milestone is scored **out of 100 in each dimension**, both must be **≥85**, and all **mandatory functional tests** must pass. A milestone failing any gate is not "mostly done"; it is incomplete.

| Dimension | Weight | What is inspected | Evidence required |
|---|---|---|---|
| **Functional** | 50% | Correctness, reliability, real operation, persistence, render accuracy, interaction quality, performance, error handling, browser compatibility, regression safety | Test reports (unit/integration/e2e), determinism hashes, export verification reports, perf tables, capability matrix results |
| **Visual** | 50% | Professional design, hierarchy, typography, consistency, spacing, panel usability, viewport presentation, timeline presentation, node-graph readability, render quality, interaction polish | Annotated screenshots at 1× and 2× DPR, side-by-side against the design rubric, interaction recordings (short clips) for motion/polish, and a signed-off checklist against the brief's "avoid" list |

### 10.2 Visual acceptance rubric (50 points of the visual dimension; the other 50 is interaction polish)

| Criterion | Points | Passing evidence |
|---|---|---|
| Identity & restraint (no SaaS-dashboard look, no glass/gradient abuse) | 8 | Full-workspace screenshot reviewed against `docs/design/principles.md` |
| Layout hierarchy & density (nothing floaty, nothing cramped) | 8 | Grid overlay + spacing audit; token usage report (no hard-coded colours/sizes in feature CSS) |
| Typography (scale, weights, numeric alignment, tabular figures) | 6 | Panel screenshot at 100% zoom; inspector with numeric fields |
| Panel & control consistency | 8 | Component gallery screenshot; identical states for hover/focus/disabled across panels |
| Viewport presentation (overlays, gizmos, guides, quality) | 8 | Viewport screenshots: selection, multi-select, transform, snap, guides |
| Timeline & graph presentation (readability at density) | 6 | Timeline with 100+ keys; graph editor with 6 curves; node graph with 40 nodes |
| Render output quality (alpha edges, colour, antialiasing) | 6 | Golden frames + 400% crop of an alpha edge |
| **Total** | **50** | |

Apply a **"no orphan control"** check to every milestone: every visible control either works now, is visibly disabled with a reason, or does not exist. (This is how rule 3 is operationally enforced.)

### 10.3 Testing categories → evidence

| Category | Scope | Tooling | Evidence artefact |
|---|---|---|---|
| **Unit** | Maths, time conversion, interpolation, curve solve, transform composition, graph validation, particle integration (fixed-step), compositing algebra (CPU), serialisation, migrations | Vitest (+ fast-check) | Coverage report per package; property-test failure corpus in `tests/fixtures/` |
| **Integration** | doc↔anim, timeline↔evaluator, scene↔renderer(IR), graph↔compositing, audio↔anim, GPU↔render, export↔frames | Vitest + browser mode | Per-boundary contract tests; IR hashes committed as expectations |
| **Rendering** | Frame correctness, layer order, alpha/premultiplication, mask edges, effect output, 3D output, resolution/DPR accuracy | Playwright + golden PNGs per backend | Diff images for failures; tolerance metadata; baseline update requires review |
| **Determinism** | Same frame → same IR hash across call orders, playback histories, fps values | Custom harness | Equality report; any mismatch is a **blocking defect**, not a flake |
| **Persistence** | Save, reload, autosave, recovery, migration chain, missing/unsupported assets, quota exhaustion | Vitest + Playwright | Round-trip hashes; recovery diff summary; simulated-failure logs |
| **Performance** | Frame times, memory, GPU resource ledger, large projects, particle scaling, export throughput, UI paint times | Custom bench harness + `perf.yml` | Tables + trend charts; regression > 10% flagged, > 25% blocking |
| **End-to-end** | Full workflows: create→animate→compose→simulate→render→export→save→reopen→continue | Playwright | Recorded run + exported file + verification report + reopened-project screenshot |
| **Compatibility** | Chromium, Firefox, WebKit; tier A/B/C; DPR 1/2; reduced motion | Playwright projects + capability overrides | Capability matrix per milestone |
| **Accessibility** | Focus visibility, keyboard-only operation of every core workflow, contrast, reduced motion | Playwright + axe | Keyboard map coverage table (100% of commands reachable) |

### 10.4 Milestone evidence pack (template)

Each milestone produces `docs/quality/evidence/<milestone>/`:

1. **Scope statement** — exactly what this milestone claimed, and what it explicitly did **not** claim.
2. **Test report** — totals, pass/fail, skipped-with-reason, coverage delta.
3. **Determinism report** — hashes and equality assertions.
4. **Visual evidence** — screenshots + rubric scoring with point-by-point justification.
5. **Interaction evidence** — short clips for any interaction claimed "polished".
6. **Performance evidence** — measured numbers on a named reference machine, not adjectives.
7. **Known limitations** — honest list; anything unimplemented is stated here and in the UI.
8. **Regression report** — previous milestones' tests all passing.
9. **Gate declaration** — which §9.3 gates were passed.

### 10.5 CI gating policy

- **Blocking on every PR:** typecheck, lint, boundary audit, unit, integration, codegen staleness, bundle budget.
- **Blocking before a milestone can close:** visual golden suite, determinism suite, persistence suite, export verification, e2e workflow, accessibility keyboard coverage.
- **Non-blocking alerts:** perf trends, hardware-run visual diffs (they inform, they don't gate, because they are hardware-dependent).

---

## 11. Outstanding architectural decisions

Each item needs an owner decision before the affected stage begins. My recommendation is stated so the project can move if the owner agrees.

| # | Decision | Options | Recommendation | Blocks |
|---|---|---|---|---|
| OQ-1 | **Supported browser floor** | (a) Tier A only (WebGPU), (b) tiers A+B, (c) tiers A+B+C | **(b)** with tier C offering a clearly labelled reduced experience; publish the matrix | Capability gate, all visual testing, support messaging |
| OQ-2 | **Color pipeline** | (a) sRGB display-referred throughout, (b) linear working space + sRGB output + optional OCIO-style config | **(b)**, minimal config: linear float working space, sRGB/Rec.709 output, no full OCIO dependency | Before 3D/effects/goldens — retrofitting colour is the most expensive change in this class of software |
| OQ-3 | **Motion blur** | (a) none, (b) approximate (multi-sample sub-frame with quality control), (c) absent from v1 | **(b)** but late (after export works), designed into the pass compiler from day one | Evaluation must support sub-frame sampling *early* even if blur ships late |
| OQ-4 | **Video files as layer sources** | (a) image sequences only, (b) video files via WebCodecs demux/decode with a frame cache | **(b)** as a scoped capability (import, not editing) — the brief's "imported visual assets" is ambiguous here | Asset pipeline, determinism (decoding is deterministic for a given file, but memory-heavy) |
| OQ-5 | **Audio in video exports** | (a) video only, (b) optional audio mixdown where the probe allows (Opus/WebM, AAC/MP4 where available) | **(b)**, with capability-driven codec selection | Export UI, codec matrix |
| OQ-6 | **Project files: single-file bundle vs folder library** | (a) library only, (b) single portable `.mfproj` (metadata + optional embedded media), (c) both | **(c)**: library as the working model, `.mfproj` as the portable artefact | Persistence stage, asset store |
| OQ-7 | **Expression language** | (a) restricted DSL (custom), (b) QuickJS-WASM sandbox, (c) plain JS `new Function` | **(a)**; revisit (b) only if the DSL proves insufficient | Animation stage |
| OQ-8 | **Undo persistence across sessions** | (a) session-only, (b) persisted history | **(a)** for v1, (b) only if users demand it | Persistence schema (cheap to add later, expensive to remove) |
| OQ-9 | **Playback clock policy** | (a) rAF transport primary, audio corrected, (b) Web Audio clock primary | **(a)** for preview; export never uses either | Audio stage |
| OQ-10 | **GPU resource budget & eviction** | (a) fixed budget with LRU eviction of render targets/atlases, (b) grow until failure | **(a)**, with the memory ledger and a user-visible budget | Rendering stage |
| OQ-11 | **Determinism contract wording** | (a) strict pixel identity, (b) exact IR + per-backend pixel identity + cross-hardware tolerance | **(b)** — (a) is not achievable and would be a false promise | Acceptance framework §10 |
| OQ-12 | **12-stage boundary derivation** | Deferred: derive stages after GitHub Skills phase, from §9's waves and gates | Keep §9 as the source of the stage plan | Next workflow phase |
| OQ-13 | **Font licence enforcement** | (a) warn only, (b) block export of non-embeddable fonts | **(a)** in v1 with clear metadata; revisit | Typography/export |
| OQ-14 | **Mobile support intent** | (a) desktop-first, mobile works where capable, (b) explicit desktop-only statement | **(a)** — no responsive redesign promise; capability gate communicates reality | UI layout decisions |

---

## 12. Final summary and readiness

### 12.1 Summary of the proposal in ten sentences

1. MotionForge is designed as a **headless, layered, deterministic core** with a **single GPU-owning render worker** and a React authoring shell that holds no product logic.
2. The **document is the only source of truth**; it is flat, normalised, versioned, command-mutated, renderer-free and therefore diffable, migratable and undoable.
3. **One property pipeline** (`static → track → modifier → expression → hierarchy`) is the only way a value can change over time; every subsystem — particles, text, effects, nodes, materials, audio bindings — routes through it.
4. **Time is integer frames with exact rational frame rates**, and evaluation is a **pure function of (document snapshot, frame, services)** producing a hashable `EvaluatedScene`.
5. **Rendering is a separate consumer** of that IR via a compiled `FramePlan`, executed by one of two backends behind a single `RenderBackend` interface, with a **manifest-driven kernel contract** that keeps WGSL and GLSL in lockstep.
6. **Node-graph processing is genuinely executable**, compiled into the same `FramePlan` as the built-in effects, and is architecturally distinct from the animation-curve graph.
7. **Simulation is deterministic and honest**: seeded, fixed-step, checkpointed, classified as numerical/procedural/stylised, with CPU and GPU paths parity-tested.
8. **Persistence is a product feature**: content-addressed assets, journalled autosave, recovery, quota awareness and forward-only migrations, with degraded modes rather than crashes.
9. **Export is verified, not asserted**: WebCodecs encoding + Mediabunny muxing, capability-probed codecs, and a demux-back/frame-count/pixel-sample verification report that gates the `completed` state.
10. **Quality is measured twice per milestone** (visual and functional, each ≥85/100) against concrete evidence packs, with determinism, persistence, fallback and export gates that must pass before dependent work proceeds.

### 12.2 What is recommended to be built first

Monorepo skeleton with CI-enforced boundaries → capability probe → determinism harness → `core`/`math`/`ir`/`doc` → time model + property resolver → `eval` skeleton → a single GPU kernel and one verified pixel path. The spine must be provable before any panel is polished.

### 12.3 What this document deliberately does not contain

- No twelve-stage prompts (deferred by instruction, to follow the GitHub Skills workflow).
- No final dependency selections (recommendations marked ASSUMPTION).
- No claim that any capability is implemented, tested or measured *in this project*.
- No `.skills/` directory, no scaffolding, no dependency installation, no application source.

### 12.4 Readiness statement

The architecture is **ready for owner review and for the next workflow step (GitHub Skills research and selection)**. Fourteen open decisions (§11) are documented with recommendations; nine prototypes (§9.1) are defined as the first evidence-producing work; and the dependency ordering, gates and acceptance framework are defined well enough to derive the twelve development stages from evidence rather than from guesswork.

**Awaiting further instruction. No implementation will begin until authorised.**

---

*End of proposal. Prepared as a single-file deliverable; no workspace scaffolding, source code, dependencies or `.skills/` directory were created.*
