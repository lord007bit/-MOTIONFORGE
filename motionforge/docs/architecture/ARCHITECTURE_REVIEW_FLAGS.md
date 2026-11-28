# MOTIONFORGE — Architecture Review Flags

**Purpose:** Preserve, as explicit review flags, the inconsistencies and unresolved questions found in the Phase 0 proposal (`MOTIONFORGE_architecture_proposal.md`) while preparing the skill application plan.

**Rules of this document**

1. **The original proposal file was not modified.** Every flag records what the proposal says, with section and line references, so the owner can verify it directly.
2. **A flag is not a fix.** Nothing here is resolved by assertion; each flag names whether an **owner decision** or a **prototype** is required.
3. **A flag outranks a skill.** Until resolved, a flag governs over any skill's advice on the same point.
4. Flags are numbered **A–F** (mandatory, from the review brief) and **G–K** (additional, found during this review). Severity: **Blocker** (prevents a downstream stage), **High** (causes rework if unresolved), **Medium** (local ambiguity), **Low** (documentation clarity).

**Severity and gate are two different axes.** *Severity* says how bad the consequence is; *gate* says the earliest provisional stage that genuinely depends on the answer. A High-severity flag can gate a late stage; a Blocker flag gates an early one. Nothing below is demoted by being assigned to a later stage.

| Flag | Subject | Severity | Gate (earliest dependent stage) | Route |
|> **Reconciled register.** This is the working copy of the architecture review
> flags for the MotionForge repository. The original review lives at
> `/home/user/.skills/ARCHITECTURE_REVIEW_FLAGS.md`, which is provenance-locked
> and intentionally left unmodified. Resolutions are recorded **here** and in the
> ADRs under `docs/architecture/decisions/`.
>
> Last reconciled: 2026-10-31. Flags **E** and **F** are **RESOLVED** (owner
> approved 2026-10-31); see ADR-0001 and ADR-0002.

---|---|---|---|---|
| A | Package layer-label inconsistency | **High** | **Stage 1 — direct blocker** (the boundary config is generated from this map) | Owner approval |
| B | Headless architecture vs. browser APIs | **Blocker** | **Stage 1 — direct blocker** (every L1–L2 package skeleton encodes this rule) | Owner decision |
| C | GPU simulation ownership | **High** | **Stage 8** — before any GPU simulation path is written | Owner decision |
| D | three.js device/context sharing (P3) | **Blocker** | **Stage 10** — blocks the 3D stage | Prototype + ADR |
| E | Feature coordination contract | **Blocker** | **Stage 3** — before the first *coordinated* editor-feature work (timeline + viewport + inspector + graph sharing selection) | Owner decision |
| F | CPU renderer semantics | **High** | **Stage 3** — before the first visual-test contract; again at Stage 12 | Owner decision |
| G | `ir` layer placement and same-layer edges | Medium | **Stage 1 — documentation only** (sub-decision of A; no code blocked) | Owner confirmation |
| H | Taxonomy collision: folder groups vs. layer labels | Medium | **Stage 1 — documentation only** (sub-decision of A) | Owner confirmation |
| I | Who builds the three.js scene graph from IR | **High** | **Stage 10** — with D/P3 | Owner decision + P3 |
| J | `ui` package dependency rule vs. design-system reality | Medium | **Stage 2** — the first stage that creates `@mf/ui` | Owner confirmation |
| K | Config authority (project-level settings vs. document) | Low–Medium | **Colour-management decision**, which gates Stage 4 (effects) and Stage 10 (3D) | Owner confirmation |

---

## Flag A — Package layer inconsistency

**Severity: High.** Blocks writing `dependency-cruiser` rules, because the source of truth for "which layer is this package in" is currently contradictory.

### What the proposal says

- **§3.1** (layer diagram, ~line 96) states **five layers** and assigns:
  `L0: core, math, ir` · `L1: gpu, persistence, runtime` · `L2: doc, scene, anim, assets, sim, typography, audio` · `L3: eval, vfx, graph, scene3d, render, render-cpu, export, project-store, editor-core` · `L4: ui, apps/motionforge`.
- **§6.1** (dependency table, lines 867–889) uses labels that **agree with §3.1**: `ir = L0`, `doc/scene/anim/assets/sim/typography/audio = L2`, `eval/vfx/graph/scene3d/render/render-cpu/export/project-store/editor-core = L3`, `ui = L4`.
- **§5.3** (package rationale table, lines 712–734) uses a **different, older label set** that agrees with neither:
  `ir = L2`, `doc/assets/scene/anim/graph/sim/typography/audio = L3`, `eval/vfx/scene3d/render/render-cpu/export = L4`, `ui = L5`.

### Conflicting labels, exactly

| Package | §3.1 & §6.1 | §5.3 (line) | Conflict |
|---|---|---|---|
| `ir` | **L0** | **L2** (714) | Off by two |
| `graph` | **L3** | **L3** (719) | Agrees |
| `doc` | **L2** | **L3** (715) | Off by one |
| `assets` | **L2** | **L3** (716) | Off by one |
| `scene` | **L2** | **L3** (717) | Off by one |
| `anim` | **L2** | **L3** (718) | Off by one |
| `sim` | **L2** | **L3** (720) | Off by one |
| `typography` | **L2** | **L3** (721) | Off by one |
| `audio` | **L2** | **L3** (722) | Off by one |
| `eval` | **L3** | **L4** (723) | Off by one |
| `vfx` | **L3** | **L4** (724) | Off by one |
| `scene3d` | **L3** | **L4** (725) | Off by one |
| `render` | **L3** | **L4** (726) | Off by one |
| `render-cpu` | **L3** | **L4** (727) | Off by one |
| `export` | **L3** | **L4** (728) | Off by one |
| `ui` | **L4** | **L5** (734) | Off by one |
| `core`, `math`, `gpu`, `persistence`, `runtime`, `project-store`, `editor-core` | — | agree | — |

**Count: 15 of 23 packages carry a stale label in §5.3.**

### Why it matters

The layer label is not decoration — it *is* the enforcement input. `dependency-cruiser` rules will be generated from a single layer map. If that map is transcribed from §5.3, the rules will permit `eval → render` (both "L4") and forbid `ir → core` (an "L2" package importing an "L0" one would look like a downward edge, which is fine — but `gpu (L1) → ir (L2)` would look like an **upward** edge and be rejected, breaking the platform layer entirely). Either transcription produces a rule set that either blocks legal imports or permits illegal ones. Whichever way it is written, **the guarantee that the headless core cannot be dragged upward is lost silently**.

### Subsystems affected

All 23 packages. Most acute for `ir` (its measured layer decides whether `gpu`, `render` and `eval` may import it) and for `eval`/`render` (their relative order is the single most important acyclicity rule in the architecture).

### Proposed resolution

1. Treat **§3.1 and §6.1 as authoritative** — they are mutually consistent and were written last.
2. Correct §5.3's Layer column to match, and add a note that §3.1 is the canonical layer map.
3. Generate the layer map from **one file** (`tools/audit/deps/layers.json`) and derive both the `dependency-cruiser` config *and* the documentation table from it, so the two cannot drift again.
4. Add a CI check that fails if any Markdown table in `docs/architecture/` disagrees with `layers.json`.

### Route

**Owner decision required** to confirm the authoritative map, then a documentation correction. No prototype needed — this is a two-minute fix once approved, but it must be approved rather than assumed.

---

## Flag B — Headless architecture versus browser APIs

**Severity: Blocker.** As written, the proposal's headless rule forbids the very things several of its own packages must do.

### What the proposal says

- **§3.1, enforcement rule 2:** *"Headless core. **L0–L2** must not import `react`, `react-dom`, `three`, any `document`/`window` global, **or any GPU API**. They must execute in Node ≥ 20, a Web Worker and the main thread identically."*
- **§6.1** forbids `gpu` (L1) from importing `doc/scene/eval/render/three`/DOM; forbids `persistence` (L1) from importing `doc`/`project-store`/`assets`/DOM; and lists `audio` (L2) as depending on `core, assets, ir`.
- **§5.3** describes `audio` (L2) as *"Web Audio / OfflineAudioContext + analysis artefacts"* and `typography` (L2) as *"WASM shaping + atlas lifecycle"*.

### Why it is inconsistent

Rule 2 is written as "no `document`/`window` globals and no GPU API" for L0–L2. But the packages sitting in L1 and L2 **must** use exactly those platform surfaces:

| Package | Layer | Browser API it cannot avoid | Contradicts rule 2? |
|---|---|---|---|
| `@mf/persistence` | L1 | `indexedDB`, `navigator.storage` (`estimate`, `persist`), OPFS (`navigator.storage.getDirectory`) | **Yes** — all are window/worker globals |
| `@mf/runtime` | L1 | `Worker`, `postMessage`, `MessagePort`, `ArrayBuffer` transfer | **Yes** |
| `@mf/gpu` | L1 | `navigator.gpu`, `GPUDevice`, WebGL2 context | **Yes** — explicitly named ("or any GPU API") |
| `@mf/assets` | L2 | `createImageBitmap`, `Blob`, `File`, `decodeAudioData` (via an `AudioContext`), `crypto.subtle.digest` | **Yes** for the bitmap/audio ones |
| `@mf/audio` | L2 | `AudioContext`, `OfflineAudioContext`, `AudioBuffer` | **Yes** |
| `@mf/typography` | L2 | glyph atlas rasterisation (canvas or `ImageData`), WASM instantiation | **Partially** — atlas is the issue |

None of these can "execute in Node ≥ 20 identically" as literally required: `indexedDB` is absent, `createImageBitmap` is limited, `navigator.gpu` is absent or daemon-backed, and `OfflineAudioContext` does not exist.

**The rule as written is unachievable.** It is also the rule that the whole testing strategy depends on (the proposal claims Node-testability as a benefit of L0–L3). Something has to give, and it must be given explicitly.

### The underlying confusion

The proposal conflates **three different "headlessness" properties**:

1. **No UI framework** — no React, no DOM *rendering*, no components. This is real, valuable, and achievable for L0–L3.
2. **No device** — no GPU. Achievable for L0–L2, and it is what makes CPU-reference testing possible.
3. **No platform** — no IndexedDB, no `OfflineAudioContext`, no `createImageBitmap`, no `Worker`. **Not** achievable, and not actually desirable: storage and audio *are* platform concerns.

Only (1) and (2) should be requirements. Property (3) should be replaced by **"platform access only through an injected port"** — the package defines a narrow interface and never touches the global; the implementation is injected by `@mf/runtime` / the worker entry point.

### Subsystems affected

`@mf/persistence`, `@mf/assets`, `@mf/audio`, `@mf/typography`, `@mf/gpu`, `@mf/runtime`, and — transitively — `@mf/eval` (which receives audio features and font shapes as *services*, per the proposal's own `EvaluationContext`, so `eval` itself can remain genuinely pure).

### Proposed resolution

1. **Restate rule 2** as two separate rules:
   - **Rule 2a (no UI):** L0–L3 must not import `react`, `react-dom`, or any UI package, and must not perform DOM *rendering*.
   - **Rule 2b (no device):** L0–L2 must not touch a GPU API directly. GPU access is only via `@mf/gpu`.
2. **Add rule 2c (ports, not globals):** every browser platform API must enter a package through an explicitly declared port interface (`StoragePort`, `BitmapDecoderPort`, `AudioGraphPort`, `ShapingPort`, `ClockPort`). The package must be constructible in Node with in-memory fakes. A lint rule bans the raw globals (`indexedDB`, `navigator.gpu`, `AudioContext`, `createImageBitmap`, `Worker`) outside a small allowlist of adapter files.
3. **Add rule 2d (test tiers):** state which tests run in Node with fakes, and which require a browser. The proposal's claim "unit-testable without a browser" is then precise: *semantics* are Node-testable, *adapters* are browser-tested. This must be reflected in the acceptance framework, which currently implies Node coverage for everything in L0–L3.
4. **Keep `@mf/eval` genuinely pure** — it already receives `services: { audio, fonts, sim }` in `EvaluationContext`. That design should be stated as the model for every other package, not just `eval`.

### Route

**Owner decision required** — this changes the enforcement contract, so it cannot be done by implication. Recommended: approve the restated 2a–2d, then update `docs/architecture/layers.md` and the lint config.

---

## Flag C — GPU simulation ownership

**Gate:** Stage 8 (GPU simulation path). Not a Stage 1 blocker — `@mf/sim`'s CPU executor and `@mf/eval`'s IR never touch a GPU.

**Severity: High.** The proposal assigns GPU simulation work to two packages that are forbidden from importing each other.

### What the proposal says

- **§4.11 `@mf/sim`:** *"Owns: … **CPU simulation path and GPU compute path with identical semantics (parity-tested via IR comparison)** … Must not own: rendering."* and *"Depends on: `core`, `doc` types, `ir`, `anim`."*
- **§4.16 `@mf/gpu`:** *"Owns: adapters, capability probing, **kernels (WGSL + GLSL + manifest)**, pipeline cache, resource pools, memory ledger, device-loss handling…"*
- **§6.1:** `sim` (L2) **may depend on** `core, math, doc, anim, ir` and is **forbidden from** `gpu`, `render`. Meanwhile `gpu` (L1) may depend only on `ir, core`.

### Why it is inconsistent

`@mf/sim` is said to own a GPU compute path but is (a) in L2, below `@mf/gpu` in L1, (b) explicitly forbidden from importing `gpu`, and (c) forbidden from touching a GPU API by rule 2. It therefore **cannot** author, bind, dispatch or own a compute pipeline. Simultaneously, `@mf/gpu` is forbidden from importing `sim`, so it cannot know what a particle is.

The result is a responsibility with no legal owner: *"who writes and dispatches the particle compute kernel?"*

There is a second, subtler problem: **determinism vs. dispatch**. The proposal requires CPU/GPU parity with "identical semantics", but GPU float behaviour (shader compiler differences, fast-math, FMA contraction) makes bit-identical results unattainable. "Identical semantics" must be defined as *identical model and tolerance-bounded results*, or the parity test is unsatisfiable.

### Subsystems affected

`@mf/sim`, `@mf/gpu`, `@mf/render`, `@mf/eval` (which consumes `ParticleSnapshot` from IR), and `tests/` (parity fixtures).

### Proposed resolution — a four-way split with explicit interfaces

| Responsibility | Package | Legal because |
|---|---|---|
| **Simulation semantics**: emitter model, force fields, lifetime curves, fixed-step integrator, seeded RNG streams, `model` classification (numerical / procedural / stylised) | `@mf/sim` | Pure maths, no device |
| **CPU reference executor**: the authoritative implementation used in tests and on tier-B/C | `@mf/sim` | Pure, typed arrays |
| **Kernel *specification***: buffer layouts (SoA, stride, capacity), dispatch group sizing, read/write sets, workgroup constraints — expressed as **data** in `@mf/ir` (`ComputeKernelSpec`) | `@mf/sim` (authors) → `@mf/ir` (carries) | Data crosses the boundary, not a dependency |
| **Kernel *implementation* + device ownership + dispatch scheduling + buffer pooling** | `@mf/gpu` (`kernels/sim/*.wgsl`) and `@mf/render` (scheduling) | Only `gpu` touches the device, as required |
| **Parity test** | `tests/integration/` | Test layer may import both |

This keeps the layering intact: `sim` never imports `gpu`; `gpu` never imports `sim`; both depend on `ir`, which carries the kernel spec. `eval` requests a `ParticleSnapshot` — from the CPU executor or from a GPU readback — and is unaware of which.

Also required: define parity as **tolerance-bounded** (e.g. per-particle position within ε after N steps, plus identical particle *counts* and *lifetimes*), and record the tolerance in `docs/quality/determinism-policy.md`.

### Route

**Owner decision required** on the four-way split and on the parity tolerance definition, then prototype **P4** measures whether the GPU path is worth its complexity at all.

---

## Flag D — three.js device/context sharing (prototype P3)

**Severity: Blocker for the 3D stage.** Must not be treated as established.

### What the proposal says

- **§3.7** names the question and marks both paths **UNCERTAIN**. Quoted verbatim:
  - WebGPU (line 324): *"three's `WebGPURenderer` can be given an existing `GPUDevice`/context — **UNCERTAIN**, must be proven by prototype **P3**."*
  - WebGL2 (line 325): *"an `OffscreenCanvas` context can in principle be shared with `WebGLRenderer` (it accepts an existing context), but state management between two renderers is fragile — **UNCERTAIN**, same prototype."*
- **§3.7** also documents a designed fallback: *"render 3D to its own canvas and composite via `ImageBitmap` copy (extra copy per frame; documented quality/perf cost)."*
- **§8.1 R3** lists the risk as High and routes it to P3.
- **§9.1** places P3 in Wave 0.
- **§12.4** (line 1257, verbatim): *"nine prototypes (§9.1) are defined as the first evidence-producing work"*. Readiness is claimed **because** the prototypes are defined — which is correct — but nothing in the proposal makes P3 a *gate* on the 3D stage rather than one of several parallel probes. That gap is the substance of this flag.

### What is genuinely unresolved

1. Can `three.WebGPURenderer` accept a `GPUDevice` and render into a texture that our `@mf/gpu` pass compiler then composites? The proposal assumes it can; the phrase "can be given" is an **ASSUMPTION**, not a documented capability.
2. On the WebGL2 path, can `WebGLRenderer` share an `OffscreenCanvas` context with our own GL state machine without either corrupting state? Rendering two ways into one context requires disciplined state save/restore, and three.js does not guarantee it.
3. If sharing fails: is the `ImageBitmap` copy affordable at 60 fps at 1080p? An extra GPU→GPU copy plus a format conversion per frame is not free, and it changes the 3D layer's relationship to masks and blend modes (it becomes a flat 2D image at that point — which breaks depth-aware 2D/3D compositing).

### Subsystems affected

`@mf/scene3d`, `@mf/gpu`, `@mf/render`, `@mf/eval` (IR must carry whatever handoff object is agreed), and the 3D stage schema.

### Why the acquired skills do not resolve it

`threejs-webgpu` was read in full: it covers `WebGPURenderer` usage, TSL, compute dispatch, device loss and fallback states, and it explicitly says *"Verify on the requested WebGPU device/browser and any promised fallback backend"* — but **it never discusses attaching an externally created device or sharing a context with another renderer**. The closest it comes is *"Prefer a single renderer for one experience"*, which is about avoiding duplicates inside a three.js app, not about coexisting with a foreign device owner. So the skill **corroborates the risk and supplies no answer**. That is precisely why this remains a prototype.

### Proposed resolution

1. Keep P3 in Wave 0 and make its outcome a **gate** for the 3D stage — not an assumption carried forward.
2. Define P3's acceptance tests up front:
   - **P3a:** our `@mf/gpu` creates a device → three.js renders a triangle into a texture we provide → our renderer blits that texture → pixel check passes.
   - **P3b:** repeat on WebGL2 with a shared `OffscreenCanvas`.
   - **P3c:** measure the `ImageBitmap` copy fallback at 1080p60 for 300 frames (frame-time distribution, not average).
3. Record the outcome as an ADR **either way**, including the fallback's documented cost.
4. Until the ADR exists, `@mf/scene3d` must not be scheduled.

### Route

**Prototype P3 + owner acceptance of the ADR.** No decision should be made before the measurement.

---

## Flag E — Feature coordination: the missing app-level integration contract

**Gate:** Stage 3 — the first *coordinated* editor-feature work. Not a Stage 1 blocker: document commands, evaluation and the package skeleton are all expressible without a session store.

**Severity: Blocker for feature work.** The proposal forbids cross-feature imports without saying what replaces them.

### What the proposal says

- **§5.2:** *"`features/` # each folder = surface + hooks + local styles; **no cross-imports**"*.
- **§3.11:** the shell is *"a custom split-tree layout model"*, features are *"React components + hooks that call `editor-core` and dispatch document commands; they own presentation and local ephemeral view state only."*
- **§4.21:** features own *"presentation and local ephemeral view state only."*
- **§3.3 Flow B:** a user gesture produces a command → document → three subscribers.

### What is missing

A professional editor's defining behaviour is **cross-surface coordination**, and the proposal never defines where that state lives:

| Missing contract | Concrete failure if undefined |
|---|---|
| **Selection model** (which layers/keys/nodes are selected, plus an "anchor" for shift-select) | Timeline and viewport each keep their own selection; clicking a layer in the timeline does not highlight it in the viewport |
| **Active tool / transform mode** (select, move, scale, rotate, pen, text) | Escape/tool shortcuts dispatch to whichever panel has focus; the viewport and inspector disagree about what a drag means |
| **Hover / focus-without-selection** | Inspector previews a different layer than the viewport outlines |
| **Property-focus target** (which properties the graph editor displays) | The animation graph shows a property set unrelated to the selected layer |
| **Drag-session coordination** (viewport drag vs. inspector scrub of the same value) | Two drags on the same property produce interleaved commands and a corrupt undo stack |
| **Undo grouping across surfaces** | One user action (move + scale) creates two undo entries |
| **Panel activation / keyboard routing** | Global shortcuts fire while typing in a numeric field, or do not fire at all |
| **Playhead / time position** | Timeline scrub and viewport "play" disagree about the current frame |
| **Viewport zoom/pan per composition** | Switching comps resets or leaks navigation state |

None of the 25 skills supplies this. `react`'s context rules say *what* belongs in context (low-frequency values) but not *which* of these values exist; `architecture-and-design` says features may share "shared state" but not what it is.

### Subsystems affected

`apps/motionforge` (every feature), `@mf/editor-core` (the maths and models), `@mf/ui` (where the state is consumed).

### Proposed resolution — a named, typed coordination layer

1. Introduce `apps/motionforge/src/app/coordination/` containing a small **session store** (not a document store) with explicit, typed slices:
   `selection`, `activeTool`, `hoverTarget`, `focusedProperties`, `dragSession`, `playhead`, `viewportNav[compId]`, `panelFocus`.
2. **Rules of the contract** (to be written as `docs/architecture/feature-coordination.md`):
   - The session store holds **no document data** — only references (ids) and ephemeral interaction state.
   - Features may **read** any slice via typed selectors/hooks; features may **write** only through **intents** (`selectLayer`, `beginDrag`, `setPlayhead`), never by mutating another feature's state.
   - **Document mutation remains exclusively command-based** (unchanged from the proposal).
   - Every cross-surface interaction is expressed as exactly one intent so it is auditable and testable without rendering.
   - Drag sessions are owned by the coordination layer, so a drag started in the viewport can be observed by the inspector and produces **one** coalesced undo entry.
3. Bind the session store to React with `useSyncExternalStore` (the `react` skill's sanctioned pattern), keeping high-frequency values (pointer position, playhead during playback) in a separate, narrowly-subscribed slice so panels do not re-render per frame.
4. Add integration tests that assert coordination *without a browser*: "selecting a layer in the timeline updates the selection slice and the inspector's resolved target" as a pure state test.

### Route

**RESOLVED — 2026-10-31.** Approved by the project owner. See
**[ADR-0001](decisions/0001-coordination-layer-e-a.md)**.

- The typed coordination layer at `apps/motionforge/src/app/coordination/` is
  **approved**.
- **E-a is approved**: one authoritative selection slice with derived
  per-surface views. **E-b is not selected.**
- The canonical project document remains authoritative; persistent mutations
  continue to go through commands.
- Implemented in Stage 3; verified by `tests/unit/coordination-*.test.ts`.

---

## Flag F — CPU renderer semantics: three different things sharing one name

**Gate:** Stage 3 (the first visual-test contract, which must know whether `render-ref` is the oracle) and again at Stage 12 (fallback completion). Not a Stage 1 blocker.

**Severity: High.** Conflating a test oracle, a degraded user path and a real backend causes tests to be written against the wrong contract.

### What the proposal says

- **§3.8** defines a **feature tier C**: *"WebGL2 only — no compute, no video export → image sequence; UI states this plainly."*
- **§3.7** and **§4.15**: *"`render-cpu` software rasteriser for **tests and last-resort fallback** (Canvas2D-based, **quality-reduced**, clearly labelled)."*
- **§4.15 `@mf/render` + `@mf/render-cpu`:** *"`@mf/render-cpu` … device-free."*
- **§5.3:** *"`render-cpu` | Reference/fallback rasteriser"* — one package, two jobs.
- **§3.7 "Effect/node CPU reference":** every effect has *"a small CPU implementation (`@mf/vfx/cpu`) used by unit and golden tests"* — a **third** CPU artefact, separate from `render-cpu`.

### Why it is inconsistent

Three artefacts with **incompatible quality and correctness contracts** are being called variants of "CPU rendering":

| Artefact | Purpose | Correctness requirement | Speed requirement | Feature coverage | User-visible? |
|---|---|---|---|---|---|
| **Test oracle** (`@mf/vfx/cpu` + a reference rasteriser) | Prove what the GPU *should* have produced | **Must be the most correct thing in the system**, including slow-but-exact blending, correct premultiplication, no shortcuts | **None** — may take seconds per frame | Every effect and node, at full quality | No |
| **Degraded fallback** (what tier C would actually need) | Let a user on an incapable browser still see and export *something* | Good enough not to be misleading; must not silently differ from the GPU path in ways the user cannot see | Must hit an interactive frame rate | **Deliberately reduced** feature set, clearly labelled | **Yes** — and must be labelled |
| **Full-quality backend** | WebGPU / WebGL2 | Exact per the spec, per-backend | Interactive | Everything the tier allows | Yes |

A single `@mf/render-cpu` cannot be both "the oracle we trust over the GPU" and "the fast-but-wrong fallback we ship". The first must never take shortcuts; the second must. If the oracle takes the fallback's shortcuts, **golden tests become self-fulfilling** (the fallback is validated against itself). If the fallback carries the oracle's cost, it is unusable. Additionally, the proposal *already* places effect reference implementations in `@mf/vfx/cpu` — so `render-cpu` duplicating them would create two CPU implementations that can silently diverge.

There is a further unresolved point: **which one is authoritative for golden images?** The proposal's §8 R6 and §10 mention per-backend baselines, but not what "correct" means when backends disagree.

### Subsystems affected

`@mf/render-cpu`, `@mf/vfx` (its `cpu/` subtree), `@mf/render`, `tests/visual/`, `tests/integration/`, and the capability gate in the UI.

### Proposed resolution — three names, three contracts

| Name | Package | Contract |
|---|---|---|
| **`render-ref` (test oracle)** | `@mf/render-cpu` (or `@mf/vfx/cpu` for operators) | Full-fidelity, unhurried, *definitionally correct* for the subset it supports. **No performance target.** Used by unit and golden tests as the semantic reference. Must **not** ship in the user bundle. |
| **`render-soft` (degraded path)** | Separate entry point, same package is acceptable | Reduced feature set, interactive target, **explicitly labelled in the UI** as reduced quality. Must **not** be used as a test reference. |
| **GPU backends** (`webgpu`, `webgl2`) | `@mf/gpu` adapters | Exact per spec within per-backend tolerance; the only paths that may claim "full quality" |

Plus two policy statements:
1. **Authority:** `render-ref` defines expected *semantics*; GPU backends define expected *appearance* per backend; visual goldens are captured **per backend** and never compared across backends without the documented tolerance.
2. **Scope:** `render-soft` is only required if the owner wants tier C to be *usable*. If tier C is defined as "preview only, export disabled", `render-soft` may be dropped entirely and the question disappears. **This is an owner decision** — and a cheap one to make now, expensive to reverse later.

### Route

**RESOLVED — 2026-10-31.** Approved by the project owner. See
**[ADR-0002](decisions/0002-renderer-separation.md)**.

- **(a) The three-way split is confirmed**: `render-ref` (independent CPU
  correctness oracle), `render-soft` (test-only), GPU backends (production).
- **(b)** `render-soft` is **test-only and not shipped initially**. It is not
  authorised as a user-facing fallback, and it is not merged into `render-ref`.
- `render-ref` must be functionally independent of `@mf/gpu` and must never call
  or wrap the GPU renderer.
- GPU backends remain production renderers, validated against the reference
  within documented per-backend tolerances.
- Implemented in Stage 3 Part B; verified by the `@mf/render-ref` test suite and
  the golden comparison suite.

---

## Additional flags found during this review

### Flag G — `ir` layer placement and same-layer edges

**Gate:** Stage 1, **documentation only** — a sub-decision of Flag A resolved by the same owner approval. It blocks no code.

**Severity: Medium.** `@mf/ir` is labelled **L0** and is described as having *"zero runtime dependencies (types + tiny constructors only)"*, yet §6.1 says `ir` **may depend on `core`**. Two packages in L0 depending on each other is a same-layer edge. The proposal does not state its general rule for these in one sentence; what it actually says is (a) §6.1 line 892: *"Two same-layer edges exist and are legal because they are acyclic and one-directional in intent"* — which names `graph → vfx` and `render → scene3d` but **not** `ir → core` — and (b) the §5.3 group table (line 704), which allows *"same-layer edges only where acyclic"* for the `engine/` group. So the `core ↔ ir` edge is **legal by silence rather than by declaration**, which is worse for enforcement than a wrong label would be: `dependency-cruiser` would have no rule to apply. For L0 this is fragile: `core` importing `ir` (e.g. for an `AssetId` type) and `ir` importing `core` (for a branded-id helper) is a trivial cycle waiting to happen.

- **Resolution:** make the direction absolute — `core` must never import `ir`; `ir` may import `core` types only. Add an explicit lint rule plus a comment in both package `README`s. Optionally move the tiny constructor helpers into `ir` so it has *no* dependency at all.
- **Route:** owner confirmation (no prototype).

### Flag H — Taxonomy collision: folder groups vs. layer labels

**Gate:** Stage 1, **documentation only** — a sub-decision of Flag A. It blocks no code.

**Severity: Medium.** The directory tree in §5.3 groups packages into `foundation/ domain/ engine/ platform/ authoring/`, while the layers in §3.1 are `L0–L4`. The two taxonomies share vocabulary but disagree in membership: `@mf/editor-core` sits in the **`authoring/`** folder but is labelled **L3 ("engine")**; `@mf/ui` is also in `authoring/` but labelled **L4**. A reader will reasonably assume "authoring" ≡ "L4" and get it wrong.

- **Resolution:** state that the folder grouping is *organisational* and the labels are *normative*, or better: rename the folders to match the layers (`l0-foundation/`, `l1-platform/`, `l2-domain/`, `l3-engine/`, `l4-authoring/`) so there is exactly one taxonomy.
- **Route:** owner confirmation.

### Flag I — Who builds the three.js scene graph from IR?

**Gate:** Stage 10, alongside D/P3.

**Execution note:** the proposal schedules P3 in the first wave (§3.7 line 326), so run it in the **Stage 2–3 window** while its gate stays at Stage 10. P3 needs only `@mf/gpu`'s device, target and blit (Stage 2) — **not** the completed P5 worker/export pipeline.

**Severity: High.** The IR is supposed to be *resolved data*, and `@mf/render` is forbidden from importing `doc`. But three.js needs an actual `Scene`, `Object3D`s, `Material`s and `Camera` — live objects with lifetimes and GPU handles. `@mf/eval` is forbidden from importing `three`, and `@mf/scene3d` is forbidden from importing `render` internals.

So when rendering a frame, the legal chain is: `eval` produces IR → `render` needs a three.js scene → **only `@mf/scene3d` may touch three.js** → so `render` must call an adapter *port* exposed by `scene3d` that builds/updates a three.js scene **from IR**, then renders it into a target.

This is workable, but it is **not written down anywhere**, and it has a consequence the proposal does not mention: **scene-graph construction becomes a per-frame cost** (or requires a cached, diffed mapping from IR to `Object3D`s, which is a real subsystem with its own memory and identity semantics — object identity must be stable across frames or every frame re-uploads geometry and recompiles materials).

- **Resolution:** define the port explicitly (`SceneGraphPort.buildOrUpdate(ir: EvaluatedScene3D, cache: SceneCache): RenderHandle`), specify the identity/caching policy (stable mapping from `LayerId` → `Object3D`), and add a performance test for the update path. This interacts directly with **P3** (it assumes three.js renders on request into our target) and with Flag C (who owns buffers).
- **Route:** owner decision on the port + caching policy; validated by P3 and a new fixture.

### Flag J — `ui` dependency rule vs. design-system reality

**Gate:** Stage 2 — the first stage that creates `@mf/ui`.

**Severity: Medium.** §6.1 says `ui` (L4) **may depend only on `core` and `editor-core`**. A design system also needs React, and it must consume design tokens. React is not a package in the graph, and tokens are described as CSS custom properties with an intended JS bridge for canvas surfaces (`styling-and-design-tokens` makes the bridge necessary — see `SKILL_APPLICATION_PLAN.md` §1.22). As written, `ui` cannot legally import React.

- **Resolution:** restate the rule as *"`ui` may depend on `core`, `editor-core` (types), and the React runtime; it must not import any domain or engine package."* Add the token module to `ui` as its own source of truth, and specify the CSS→JS token bridge as an explicit `ui` export.
- **Route:** owner confirmation.

### Flag K — Config authority: project settings vs. document vs. preferences

**Gate:** the colour-management decision (OQ-2), which gates Stage 4 (effects) and Stage 10 (3D).

**Severity: Low–Medium.** The proposal states document settings, `ColorConfig`, and workspace preferences in several places (§3.5: `project.settings.colorManagement`, `defaultComposition`; and separately "workspace layout is not project data"). But it does not say where **capability-dependent render settings** live (preview quality, backend tier, particle LOD), nor whether colour management is a *document* property (travelling with the project) or an *application* property (per machine). Both choices are defensible; they have different consequences for reproducibility: if colour config is per-machine, the same project renders differently on two machines, which undermines the determinism contract.

- **Resolution:** declare `ColorConfig` a **document** property (for reproducibility) with an app-level default; declare preview quality and backend tier **session/app** properties (never document); declare particle LOD a *render-time* parameter derived from `EvaluationMode`, never stored. Write this into `docs/specs/color-management.md` before any effect work.
- **Route:** owner confirmation (small, but it blocks the colour ADR that itself blocks effects and 3D).

---

## Summary — gate map

**Stage 1 has exactly two blockers: A and B.** Everything else is assigned to the earliest stage that depends on it. The authoritative gate map is `SKILL_APPLICATION_PLAN.md` §7; this table mirrors it for the flags.

| Gate | Flags | Why it cannot be earlier than this |
|---|---|---|
| **Stage 1 (blocking)** | **A**, **B** | A generates the dependency allowlist; B defines what every L1–L2 package may touch. Both are encoded on day one |
| **Stage 1 (documentation only)** | **G**, **H** | Sub-decisions of A; they change no code path, only the written layer map |
| **Stage 2** | **J** | `@mf/ui` does not exist before Stage 2 |
| **Stage 3** | **E**, **F** | E needs multiple surfaces to coordinate; F needs a visual-test contract to define |
| **Stage 4** | **K** (via colour management) | Effects cannot be authored correctly before the colour pipeline is fixed |
| **Stage 8** | **C** | CPU simulation and IR need no GPU ownership decision |
| **Stage 10** | **D**, **I**, (**K** via colour) | The 3D stage is the first consumer of both |

### Prototype gates (mirrors `SKILL_APPLICATION_PLAN.md` §7.2 and §7.4)

The Phase 0 proposal groups nine prototypes into "Wave 0". They are **not** all Stage 1 requirements — each is assigned below to the earliest stage that depends on its result, based on what the proposal says each probe answers. Stage numbers are **provisional**; the "Executes" column says when to run the probe, the "Gate" column says which stage its result blocks.

| Probe | What it answers (per the proposal) | Executes | Gate | Depends on |
|---|---|---|---|---|
| **P1** capability probe | Which tier (A/B/C), codecs and storage APIs the real browser exposes | Stage 1 | **Stage 1** | — |
| **P2** determinism harness | Whether evaluation yields identical IR hashes across call orders and frame rates | Stage 1 | **Stage 1 — gate** | — |
| **P7** expression DSL | Whether a restricted DSL is expressive and fast enough for real motion work | Stage 1 | **Stage 1** | OQ-7 (owner decision) |
| **P6** 4K/tiling reality | Whether the pass compiler must support tiled rendering from the outset | Stage 2 | **Stage 2** | P1 |
| **P8** node-graph execution | Whether a graph can compile into `FramePlan` passes at acceptable cost | Stage 6 | **Stage 6** | — |
| **P10(a)** *proposed* scoping | Which scripts, glyph budgets and cases P9 must test | Stage 7, **before P9** | **Stage 7** | — |
| **P9** text shaping | Shaping correctness for complex scripts; atlas memory; A-3 re-shape throughput | Stage 7 | **Stage 7** | **P10(a)** |
| **P10(b)** *proposed* final classification | Which scripts are declared supported vs experimental | Stage 7, **after P9** | **Stage 7** | **P9** |
| **P4** particle budget | The honest particle ceiling per tier; whether GPU compute is worth it | Stage 8 | **Stage 8** | P1, P2 |
| **P5** worker/export pipeline | Whether one render worker sustains preview **and** export without freezing the UI (assumption A-2). A 3D-composited frame is the **preferred** measurement condition | Partial: Stage 2. Complete: Stage 11 | **Stage 2** (ownership contract) and **Stage 11** (throughput) | P1, P2. **Not** P3 — P5 may run without it and must disclose a non-3D measurement |
| **P5b** *proposed* muxing/verification | Whether a verified MP4/WebM can actually be produced | Stage 11 | **Stage 11** | **P5** (complete) |
| **P3** 3D device sharing | Whether three.js can render into our target on our device, on both backends; plus fallback cost | **Stage 2–3 window** (proposal §3.7: *"scheduled in the first wave"*) | **Stage 10** | **Nothing from P5 — independent.** Needs only `@mf/gpu` (device, target, blit), a Stage 2 artefact. P3 is **not** a prerequisite for executing P5 |

Three things to read carefully in that table:

1. **P3 and P5 are independent in both directions.** An earlier revision listed "P5 (worker pipeline)" as a dependency of P3, which would have required P3 (gate Stage 10) to wait for P5 (Stage 11) — chronologically impossible; that entry was an inference, never a proposal statement. The relationship that *does* exist is soft: a **3D-composited frame is the preferred measurement condition for P5**, because it exercises both the 3D path and the compositor in the same tick, so **P5 benefits from P3's outcome** — but P3 is **not a prerequisite for executing P5**. If P3 is unavailable when P5 runs, **P5 may measure the available rendering path**, and the result **must explicitly disclose that the measurement did not cover the 3D-composited workload**. P3's own acceptance tests (P3a/b/c, below) need a device, a texture and a blit — all available from `@mf/gpu` at Stage 2.
2. **P3 executes early but gates late.** The proposal explicitly schedules P3 in the first wave (§3.7 line 326). P3 is therefore run in the **Stage 2–3 window** while its **gate** remains Stage 10, the stage that consumes the result. The two stage numbers come from the provisional map in the plan and carry no approval weight.
3. **P9 and P10 are not circular.** P10 was a single decision that both preceded and followed P9. It is now split: **P10(a) scoping → P9 → P10(b) classification**. P9 depends only on the earlier scoping half; the final classification depends on P9's evidence. **P10 remains proposed and unapproved in both halves.**

Two probes are **not in the original nine**: **P5b** and **P10**. They were identified during this review as gaps (export verification; script-coverage honesty) and remain **proposed, awaiting owner approval**. P4a/P4b do not exist; no other new probes are implied.

**Preserved distinctions:** severity is unchanged (B and D remain **Blocker**; A, C, F and I remain **High**); a later gate is not a downgrade. G and H are gate-Stage-1 items that block *documentation* rather than code, which is why they are listed separately from A and B.

## Documentation correction log

A documentation-only pass on 2026-10-30 corrected the following in this file. No flag was withdrawn, downgraded or resolved, and the proposal was not modified.

| # | Correction | Detail |
|---|---|---|
| 1 | **Misquote in Flag D** | The WebGPU/WebGL2 quotations were paraphrased inside quotation marks and one was truncated mid-sentence. Replaced with the verbatim text plus proposal line numbers (324, 325). |
| 2 | **Misquote in Flag G** | The flag attributed the words *"only if acyclic and declared"* to the proposal. That sentence does not exist. Replaced with what the proposal actually says — §6.1 line 892 ("Two same-layer edges exist and are legal because they are acyclic and one-directional in intent", naming only `graph → vfx` and `render → scene3d`) and the §5.3 rule ("same-layer edges only where acyclic"). The finding is now **stronger and more accurate**: the `core ↔ ir` edge is legal by silence, not by declaration, so no lint rule can enforce it. |
| 3 | Quotation precision in Flag D | The §12.4 reference was paraphrased; now quoted verbatim with its line number, and the flag states what is *actually* missing: P3 is not made a gate on the 3D stage. |
| 4 | Summary-table severity wording | Flags A and B now state explicitly that they block Stage 1 directly, matching the reordered §7 blocker list in `SKILL_APPLICATION_PLAN.md`. |
| 5 | Cross-document traceability | Closing note now names the companion documents, their correction logs, and which flags were mandatory (A–F) versus additional (G–K). |

**Not changed:** the substance of any flag, its severity classification (other than the clarifying wording above), its proposed resolution, or its route.

---

### Correction log — final reconciliation (2026-10-30, second pass)

| # | Change | Detail |
|---|---|---|
| 1 | **Gate column added to the flag summary** | The table previously carried only Severity and Route, which let a reader mistake "High" for "must be resolved at Stage 1". Every flag now names the earliest dependent stage. |
| 2 | **Gate lines added to each flag** | C → Stage 8; D → Stage 10; E → Stage 3; F → Stage 3 and 12; G/H → Stage 1 documentation-only; I → Stage 10; J → Stage 2; K → the colour-management decision gating Stages 4 and 10. A and B are restated as the only two Stage 1 code blockers. |
| 3 | **Closing summary replaced** | The old "what must be decided before Stage 1" table implied ten up-front decisions. Replaced with a gate map showing 2 Stage-1 blockers, 2 Stage-1 documentation items, and the rest distributed by stage. |
| 4 | **Severity is not demoted** | No severity changed. §"Severity and gate are two different axes" makes explicit that a later gate is not a lower severity. |
| 5 | Quotations and findings | Unchanged from the previous pass; the verbatim quotations with proposal line numbers remain as corrected. |

**Not changed:** every flag's substance, its proposed resolution and its route.

---

### Correction log — prototype dependency resolution (2026-10-30, third pass)

| # | Change | Detail |
|---|---|---|
| 1 | **P3 no longer depends on P5** | The prototype table listed "P5 (worker pipeline)" as P3's dependency, which combined with P3's Stage-10 gate and P5's Stage-11 assignment to produce an impossible ordering. Corrected from the proposal: P3 answers device/context sharing (§3.7 lines 324–325; §8.1 R3) and needs only `@mf/gpu`'s device/target/blit (Stage 2). The genuine relationship is **P3 → P5** (P5's throughput test benefits from a 3D frame), and it is weaker than a dependency. |
| 2 | **P3 split into "executes" vs "gate"** | The proposal says P3 is *"scheduled in the first wave"* (§3.7 line 326). Recorded as: executes in the **Stage 2–3 window**, gates **Stage 10**. Execution timing and gate timing were previously conflated into a single stage label. |
| 3 | **P5 split into two gates** | Partial result (worker/device ownership contract) → **Stage 2**; complete result (sustained export throughput, assumption A-2) → **Stage 11**. |
| 4 | **P9/P10 circularity removed** | P10 split into **P10(a) scoping** (input to P9) and **P10(b) classification** (output of P9). Order: **P10(a) → P9 → P10(b)**. Previously "P9 depends on P10" and "P10 depends on P9" were both stated. |
| 5 | **P10 approval status preserved** | Still marked *proposed, not in the original nine, awaiting owner approval* in both halves. |
| 6 | **Column added** | The gate table now has separate **Executes** and **Gate** columns, so a probe can be run early without appearing to move its gate — the exact confusion that produced contradiction A. |

**Not changed:** every flag's subject, severity, substance and route; the Stage-1 blocker set (A, B); Flag severities (B and D remain **Blocker**; A, C, F and I remain **High**); the verbatim quotations and proposal line references; the closing gate map.

#### Follow-up — soft P3/P5 relationship (2026-10-30, fourth pass)

| # | Change | Detail |
|---|---|---|
| 1 | **Hard wording removed** | The table note said P5's measurement "should include a 3D-composited frame", readable as a prerequisite. Now stated as a **preferred measurement condition**. |
| 2 | **Fallback measurement permitted** | If P3 is unavailable when P5 executes, P5 **may measure the available rendering path**. |
| 3 | **Disclosure requirement made explicit** | Such a result **must state that the measurement did not cover the 3D-composited workload**. |
| 4 | **Independence recorded in the table itself** | The P5 row now reads "**Not** P3", and the P3 row reads "**not** a prerequisite for executing P5". |
| 5 | **Schedule untouched** | P3 still executes in the Stage 2–3 window and gates Stage 10; P5 keeps its partial (Stage 2) and complete (Stage 11) results. |

**Unchanged:** every other probe assignment, gate, severity, classification and approval status. P5b, P10(a) and P10(b) remain **proposed and unapproved**.
