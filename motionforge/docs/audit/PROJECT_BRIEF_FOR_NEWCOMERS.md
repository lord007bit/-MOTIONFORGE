> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

# MOTIONFORGE — The Complete Project Brief

**Written for:** someone who has never seen this project, this repository, or this domain.

> **Companion documents.** This brief is the overview. Each of the others goes deeper:
> `UI_UX_STRUCTURE_AND_PROBLEMS.md` (the interface and what is wrong with it),
> `BUG_AND_DEFECT_REGISTER.md` (every known defect, with reproductions),
> `REQUIREMENTS_TRACEABILITY_MATRIX.md` (per-requirement truth — **authoritative**),
> `CORRECTION_STAGE_1_REPORT.md` (what was broken, what was fixed, what could not be), and
> `ACCEPTANCE_SCORECARD.md` (does it pass, and by what procedure).
> `docs/audit/README.md` gives the full reading order.
> Read this one first; it is the map, and the others are the territory.
**Written on:** 2026-11-01, after Stage 11 of 12.
**Revised:** 2026-11-02, after Correction Stage 1.
**Read time:** about 25 minutes. §1–§4 give you the whole picture. §5 onward is for whoever has to
work on it.

> ### What changed on 2026-11-02, and what it means for you
>
> Correction Stage 1 re-verified the claims in this brief against the running application rather than
> against the stage reports. Three things it found:
>
> 1. **A feature this brief described as complete did not work.** 3-D content reached no exported
>    file and the 3-D panel drew nothing, across two stages, with 13 passing GPU tests. Both are now
>    fixed and pixel-tested.
> 2. **The acceptance gate had never been applied.** Scored retrospectively, three of the last seven
>    stages fail it. The gate is now procedurally defined and the current tree **does not clear it**
>    (functional **72.7**, visual **94**, against 85/85). It does not clear it for a structural reason:
>    the rubric's defect term is pinned at zero by thirteen open High-or-above defects, eleven of which
>    are backlog rather than regressions.
> 3. **That release blocker is now fixed.** Audio preview plays one clip at a time while export mixes
>    all of them, so the author heard something different from what shipped; preview now uses the
>    export's mixdown. Five defects of this kind were closed in Correction Stage 2, each with a test
>    that was verified by breaking the code first.
>
> Nothing in §2–§4 — how the system is built — was found to be wrong. What was wrong was the
> accounting of how much of it worked, and this brief has been corrected on that point throughout.

---

## 1. What this is, in one paragraph

**MotionForge is a motion-graphics and visual-effects studio that runs entirely in a web browser.**
You open a tab, create a project, and inside it you place shapes, text, particles and 3D objects on a
timeline; you move and animate them over time with keyframes or curve editors; you combine them with
masks, blend modes and effect stacks; you can run a node-based image-processing graph over a layer;
you can drive properties from music; and you can export the result as a PNG, a sequence of PNGs, or a
video file with audio. It is the category of software that After Effects, Motion and Cavalry occupy —
**but it is not a clone of any of them**, and it makes a point of owning its own design language,
its own data model and its own rendering pipeline. It runs with no server, no account and no cloud:
the document lives in your browser's local database, and every pixel is computed on your machine.

---

## 2. Why it exists, and the one idea that shapes everything

The brief behind it set a constraint that most of the code exists to satisfy:

> **Every feature must be real.** No mock-ups. No button that shows a panel with nothing behind it.
> No "video export" that produces a file which does not play. No simulation that is really an
> animation pretending to be physics. If something cannot be done, say so in the interface rather
> than implying it can.

That single rule is why this project is unusual. A typical prototype of this kind is a beautiful
shell with fake data behind it. This one is the opposite: **a working engine with a plain shell.**
Understanding that trade explains almost every design decision in the repository, including the ones a
designer would criticise.

The second organising idea is **one instrument, not five tools in one window.** The product is
organised around five activities — **Create, Animate, Compose, Simulate, Render** — and the hard
requirement is that they share one document, one time model, one evaluator and one renderer. A layer
you create is animated by the same property system that animates everything else, composited by the
same renderer that composites everything else, and exported by the same frame pipeline that exports
everything. Nothing has a private copy of anything.

---

## 3. What a user can actually do today

This is the honest list, verified against the running application.

### 3.1 Projects
- Create a project, rename it, save it into a local library (IndexedDB), reopen it, close it.
- Unsaved changes are tracked and shown.
- Autosave writes a journal; if the app is interrupted, a recovery offer appears.
- Export the whole project as a single portable `.mfproj` file and import it on another machine —
  fonts and images travel inside it.
- Storage degrades honestly: if the browser has no writable OPFS, a notice says so.

### 3.2 Authoring
- **Shapes**: rectangle, ellipse, polygon, line, path. Fill colour/opacity, stroke width, geometry.
- **Text**: content, font family/weight/size, tracking, leading, alignment, fill and stroke, plus
  per-character *kinetic* animation (reveal, wave, slide and similar presets).
- **Particles**: emitters with rate/lifetime/spread, forces (gravity, wind, drag, turbulence), a seed,
  a draw budget, and step/scrub controls.
- **3D layers**: a lit scene with primitives, materials, directional/point/spot/ambient lights and
  shadows, authored through a panel and previewed in a **separate 3D viewport**. Note precisely what
  that means: the scene draws in the 3-D panel and reaches an exported file, but it **does not
  composite into the 2-D composition viewport** — which states the omission under the picture rather
  than showing a blank frame. *(Corrected 2026-11-02: this line previously implied the 3-D viewport
  worked, which it did not until Correction Stage 1, and said nothing about the composition preview.)*
- **Audio**: import a file, see a waveform, analyse it into a feature grid, and *bind* features
  (amplitude, onset, bands) to layer properties so the picture reacts to the music.
- **Images**: import PNG/JPEG/GIF/WebP/AVIF/BMP up to 40 megapixels.

### 3.3 Animation
- A **timeline** with a ruler, multiple tracks, per-property keyframes, scrubbing, timeline zoom and
  horizontal scroll, and transport controls (start, play, step, end).
- A **curve editor** that shows and edits keyframe interpolation for the selected layer.
- A **gizmo** in the viewport: move, scale, rotate, with snapping and zoom/pan.
- Time is **integer frames at an exact rational frame rate** (e.g. 30.00 fps, 300 frames). Nothing is
  measured in milliseconds or wall-clock time.

### 3.4 Compositing
- Layer ordering (painter's order), transforms, opacity.
- **Six blend modes**: Normal, Multiply, Screen, Add, Difference, Overlay.
- **Masks**: rectangle, ellipse, polygon, path — each with feather.
- **Effect stacks**: Gaussian blur, brightness/contrast, hue/saturation, levels.
- A **node graph** per layer: attach a processing graph and it genuinely executes, compiled into the
  same render plan as the built-in effects.

### 3.5 Export
- **Still** → PNG at ¼, ½, 1× or 2× (so a 1080p composition can be exported at 3840×2160).
- **Image sequence** → one PNG per frame.
- **Video** → WebM with VP8, VP9 or AV1, with or without an Opus audio track.
- Every video export is **verified after encoding**: the file is demuxed back, the tracks, codecs,
  dimensions, duration and frame spacing are checked, and sampled frames are decoded and compared
  against a re-render. If verification fails, the export fails — it does not silently produce a file.
- The panel lists only formats the browser was *measured* to support, and names the unavailable ones
  with the browser's own reason.

### 3.6 What it does **not** do (stated everywhere in the product)
- No MP4/H.264 (no encoder exists in the target browser build).
- No video *files* as layer sources — the schema accepts them, the pipeline does not extract frames.
- No expressions or scripting language for properties.
- No motion blur.
- No depth-aware compositing: a 3D scene arrives at the compositor as a flat image, so 2D layers
  cannot pass *between* 3D objects.
- No GPU particle compute — particles are simulated on the CPU.
- **No overlapping audio in preview.** Export mixes every clip; live playback sounds **one clip at a
  time**. The author hears something different from what ships. This is a release blocker, not a
  cosmetic gap — see `CORRECTION_STAGE_1_REPORT.md` CS1-5.
- No software/CPU renderer for users without WebGPU. There is a CPU *reference* (for testing), but it
  is slow and not shipped.
- No Firefox/Safari testing, no mobile layout, no cloud, no collaboration.

---

## 4. The technical shape (for someone who must work on it)

### 4.1 The stack

| Layer | Choice | Why |
| --- | --- | --- |
| Language | TypeScript, strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) | The brief demanded provable interfaces |
| Build | Vite | Fast, ESM-native |
| UI | React 18 | Convention, not novelty |
| Rendering | **WebGPU** via a hand-written backend | Falls back to nothing, and says so |
| 3D | three.js 0.187.0, in **one** package | Sharing the device proved feasible (P3a) |
| Video encode | **WebCodecs** | The only in-browser hardware encoder path |
| Container | **Hand-written WebM/Matroska muxer** (no library) | No muxer library was available; writing one made verification possible |
| Test | Vitest (unit), Playwright (e2e + GPU) | 1 325 + 111 + 63 |
| Boundaries | dependency-cruiser | 242 modules, 449 dependencies, 0 violations |

### 4.2 The dependency pyramid

Dependencies point **downward only**, and this is mechanically enforced — a test fails if a package
imports from a layer above it.

```
apps/motionforge                  L4  React shell, panels, worker client, export UI
packages/authoring/ui             L4  design system: buttons, fields, panels, tokens
-------------------------------------------------------------------------------  boundary
packages/engine/export            L3  export engine (muxer, encoder adapters, verify, tiling)
packages/engine/render-ref        L3  CPU compositor — the independent oracle, test-only
packages/engine/render            L3  compile IR → FramePlan (passes, effects, masking)
packages/engine/graph             L3  node graph: validate → compile → execute
packages/engine/scene3d           L3  the ONLY package that may import three
packages/engine/sim               L3  particles: fixed-step, seeded, snapshot
packages/engine/eval              L3  document + frame → EvaluatedScene IR
packages/engine/anim              L3  time, tracks, interpolation, resolution
packages/engine/audio             L3  decode, FFT, feature grid, bindings
packages/engine/project-store     L3  sessions, journal, recovery, .mfproj packages
packages/engine/editor-core       L3  commands, history/undo
-------------------------------------------------------------------------------  boundary
packages/domain/doc               L2  the document schema: layers, commands, validation, migration
packages/foundation/text          L1  font parsing, shaping, layout, outlines
packages/foundation/ir            L1  the intermediate representation (the render contract)
packages/platform/gpu             L1  WebGPU: device, pipelines, resources, targets
packages/platform/persistence     L1  IndexedDB / OPFS / memory adapters
packages/platform/runtime         L1  worker protocol
packages/foundation/core          L0  ids, errors, results, deterministic helpers
```

### 4.3 The data flow — four flows, one truth

```
        ┌──────────────────────────── THE DOCUMENT ────────────────────────────┐
        │  flat, normalised, versioned, renderer-free. The only source of      │
        │  truth. Every edit is a command; every command is undoable.          │
        └───────┬──────────────────────────────────────────────────┬───────────┘
                │                                                  │
     (1) COMMAND                                     (2) EVALUATE │ (document, frame)
                ▼                                                  ▼
        new document                              EvaluatedScene  (pure, hashable)
                │                                                  │
     (3) PLAN   │                                     (4) COMPILE  ▼
                │                                        FramePlan (passes)
                └──────────────► History / undo                    │
                                                                   ▼
                                                     ┌─────────────────────────┐
                                                     │  EXECUTE                │
                                                     │  GPU: @mf/gpu (worker)  │
                                                     │  CPU: render-ref (test) │
                                                     └───────────┬─────────────┘
                                                                 ▼
                                                     pixels → viewport / PNG / WebM
```

**The four properties that matter:**

1. **The document is the only source of truth.** Panels hold no product state. A change is a command
   applied to the document, followed by undo history, followed by re-evaluation.
2. **Evaluation is a pure function** of `(document, integer frame)`. Same inputs → identical
   `EvaluatedScene` IR, byte for byte. This is tested by hashing.
3. **Rendering is a separate consumer.** The renderer never sees the document — only IR, then a plan.
4. **One GPU device owner.** A worker owns the WebGPU device and both the preview and the export ask
   it for pixels. The main thread never calls `requestDevice` (asserted by a boundary test).

### 4.4 The vocabulary you need

| Term | Meaning |
| --- | --- |
| **Document** | The saved project: layers, assets, graphs, settings, versioned |
| **Command** | A named transformation of the document; the unit of undo |
| **IR** / `EvaluatedScene` | The resolved frame: every animated value already computed for this frame |
| **FramePlan** | The compiled list of render passes that produce the frame |
| **Layer** | One visual element: shape, text, image, particle system, 3D scene, group, composition ref |
| **Track / keyframe** | A property's value over time, as (frame → value) pairs plus interpolation |
| **Binding** | A rule tying an audio feature to a property (e.g. amplitude → opacity) |
| **Graph** | A node DAG attached to a layer that processes its pixels |
| **FrameSource** | What the exporter asks for pixels; abstracts "render frame N at size W×H" |
| **Rasterise** | The worker message that draws a plan into a texture and hands back bytes |
| **Gate** | A script that runs every suite and writes a transcript; it grades nothing itself |
| **Flag** | An architectural question that needs an owner decision before dependent work proceeds |

---

## 5. How the project is built and verified

### 5.1 Running it

```bash
cd /home/user/motionforge
corepack pnpm install          # pnpm 9 via corepack
corepack pnpm dev              # dev server on :5199
```

**Requirements:** a Chromium build with WebGPU. The GPU test suites launch Chromium with
`--enable-unsafe-webgpu --enable-features=Vulkan --use-vulkan=swiftshader --use-angle=swiftshader
--no-sandbox`. Without a usable adapter the app still opens and every panel works — the viewport
states that no adapter was returned.

### 5.2 The five verification commands

```bash
npx tsc -p tsconfig.check.json --noEmit                     # types
npx vitest run                                              # 1 350 unit tests, 64 files
npx vite build --config apps/motionforge/vite.config.ts     # REQUIRED before e2e
npx playwright test --config playwright.config.ts            # 121 e2e, 19 files
npx playwright test --config playwright.gpu.config.ts       # 64 GPU tests, 10 files, :5199
npx depcruise --config tools/dependency-cruiser.cjs packages apps   # boundaries
```

**Three traps that waste hours:**

1. **e2e runs against a *built* bundle.** `playwright.config.ts` serves `dist` on `:4173` and reuses
   whatever server is already running. A stale `vite preview` silently serves old code and makes
   correct edits look broken. Kill it and rebuild.
2. **`pkill -f "vite preview"` kills its own shell**, because the pattern matches the `pkill` command
   line. Use `pkill -f "vite previe[w]"`.
3. **GPU tests need the SwiftShader flags** above, or WebGPU is absent and every pixel test fails for
   the wrong reason.

### 5.3 The gate scripts

Each closed stage has a gate script (`tools/s9-gate.mjs`, `s10-gate.mjs`, `s11-gate.mjs`). They are
deliberately dumb: they **run the suites and record what happened**, so a reader sees a failure
instead of a hand-written "PASS". The Stage 11 gate adds 16 structural claims — properties a green
test suite does not prove, such as "the export engine has no GPU dependency of its own" — and each
claim was **deliberately broken once** to prove it can fail.

---

## 6. The state of the project, honestly

### 6.1 What is strong

| Strength | Why it matters |
| --- | --- |
| **The architecture holds** | One document, one evaluator, one renderer, one undo, enforced by 449 dependency rules |
| **Determinism is real** | Integer frames, rational rates, hashable IR, seeded simulation — the hardest property in this category |
| **Export is verified, not asserted** | Every video file is demuxed back and pixel-compared, or the job fails |
| **The honesty culture** | 16 engineering rules about not faking capability, and the UI genuinely follows them |
| **Test depth** | 1 499 tests; defects found by running suites twice and by comparing against an independent CPU reference |

### 6.2 What is weak

| Weakness | Consequence |
| --- | --- |
| **The visual dimension was not gated after Stage 4** | Measured: 35 WCAG contrast failures, a hardcoded zoom readout that contradicts the toolbar, overlapping text in a default state, a dock that clips its own content, six panels stacked into 2.3× the window height |
| **No fallback renderer** | Without WebGPU there is no image at all. The brief asked for a fallback strategy; the decision (Flag F) was never made |
| **Two designed pipeline stages are absent** | The property pipeline is `static → track → modifier → expression → hierarchy`; only the first two exist |
| **The interface lags the engine** | There is an export engine with a 22-check gate behind a panel that cannot tell you the zoom level |
| **Documentation drift** | `README.md` says "Stage 2 of 12" and quotes test counts from nine stages ago |

### 6.3 The numbers

| Metric | Value |
| --- | --- |
| Stages complete | **11 of 12** (Stage 12 blocked on Flag F) |
| Unit tests | **1 325**, 61 files |
| End-to-end tests | **111** |
| GPU tests | **63** |
| Gate checks (Stage 11) | **22**, 0 failures, 465 s |
| Packages | **19** |
| Dependencies cruised | **242 modules / 449 edges / 0 violations** |
| Requirements complete | **58 of 79 scored (73%)** |
| Requirements partial | **13 (16%)** |
| Requirements absent | **8 (10%)** |

---

## 7. The decisions that constrain everything

If you are about to change something, these are the settled positions. Each one has a reason and each
one has been tested; reopening one is a project-level decision, not a refactor.

| # | Decision | Consequence |
| --- | --- | --- |
| 1 | **The document is the only source of truth** | UI state is ephemeral; you cannot store product data in a component |
| 2 | **Evaluation is pure and frame-indexed** | No `Date.now()`, no `requestAnimationFrame` timing, no accumulators anywhere in the evaluation path |
| 3 | **One GPU device owner (a worker)** | The main thread never calls `requestDevice`; export borrows the worker's device |
| 4 | **`render-ref` is an independent CPU oracle** | It shares no rendering code with the GPU path, or the comparison would be circular |
| 5 | **Colour is encoded exactly once** | The renderer owns the output transfer function; a readback must never re-encode |
| 6 | **No capability is offered unless it was measured** | Export panel lists only probed codecs; unavailable ones are named with the reason |
| 7 | **A requested capability that cannot be delivered fails the job** | "+audio" with no audio bed is an error, never a silent video |
| 8 | **Verification can never hang a job** | Every decoder drain is bounded; every frame wait has a deadline |
| 9 | **Simulation claims are classified** | numerical / procedural / stylised — a look is never called fluid dynamics |
| 10 | **three.js lives in exactly one package** | `@mf/scene3d`; enforced by a source scan, not a dependency rule (which could not fire) |

---

## 8. Where everything lives

```
motionforge/
├── apps/motionforge/          The React application
│   ├── src/App.tsx            Shell: regions, dialogs, wiring (1 410 lines)
│   ├── src/app/               bootstrap, store, coordination, export, audio, fonts
│   ├── src/features/          workspace panels, viewport, viewport3d, timeline, graph
│   ├── src/workers/           render.worker.ts — owns the GPU device
│   ├── src/platform/          capability probe, 3D runtime, decoders
│   └── gpu-fixtures/          HTML fixtures the GPU suites drive directly
├── packages/                  19 packages in four layers (see §4.2)
├── tests/
│   ├── unit/                  55 files, 54 of them specs, pure logic
│   ├── integration/           boundary contracts
│   ├── e2e/                   14 Playwright specs (111 tests) against the built app
│   ├── gpu/                   10 Playwright specs (63 tests) with real WebGPU
│   └── perf/
├── tools/                     dependency-cruiser config + stage gate scripts
├── docs/
│   ├── ARCHITECTURE.md        the architectural record (stale — see §6.2)
│   ├── DESIGN_DIRECTION.md    visual thesis, tokens, spacing
│   ├── specs/                 colour management, effects, persistence
│   ├── adr/                   ADR-0005 (three route), ADR-0006 (ownership)
│   ├── stage-reports/         Stage 8–11 reports and gates
│   ├── evidence/              transcripts and screenshots per stage
│   └── audit/                 ← this document, plus the UI and defect audits
└── README.md                  quickstart (stale — see §6.2)
```

---

## 9. Where to start, depending on who you are

| If you are… | Start with | Then |
| --- | --- | --- |
| **A designer or product owner** | §3 (what it does) and `docs/audit/UI_UX_STRUCTURE_AND_PROBLEMS.md` | `docs/DESIGN_DIRECTION.md` |
| **An engineer joining the code** | §4 (the shape) and `docs/ARCHITECTURE.md` | `packages/domain/doc/src/schema.ts`, then `@mf/eval` |
| **Reviewing readiness** | §6 (honest state) and `docs/audit/REQUIREMENTS_COMPLIANCE_AUDIT.md` | `docs/evidence/stage11/s11-gate.txt` |
| **Fixing bugs** | `docs/audit/BUG_AND_DEFECT_REGISTER.md` §7 (prioritised order) | the test that should exist |
| **Continuing the build** | **Flag F** — the unanswered CPU-renderer decision | Stage 12 once it is answered |

---

## 10. Three things to hold on to

1. **This is a real engine behind a plain interface.** The export pipeline demonstrably produces a
   verified 4K PNG and a verified 300-frame WebM with synchronised audio. The panels above it are
   functional but visually unpolished, and that is the deliberate result of prioritising rule one.

2. **The honesty is the product.** The interface tells you what it cannot do, with the reason. That is
   rarer than any feature and it is the thing to preserve in any change.

3. **The work left is mostly visual and mostly cheap.** The three highest-value fixes in the UI audit
   are four lines, ten lines, and a day. The hardest remaining question is not code — it is the
   unanswered decision about whether the product ships a renderer for users without WebGPU.
