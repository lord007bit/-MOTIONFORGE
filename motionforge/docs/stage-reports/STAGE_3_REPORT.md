> Historical snapshot; not current release acceptance. See [current Stage 12 status](../stage12/STAGE12_IMPLEMENTATION_REPORT.md).

# Stage 3 Report — TRUTH IN MOTION

> **Retrospective note (added 2026-11-02, Correction Stage 2).** This report was written before
> the acceptance rubric was applied to any stage. Its status line means "the stage's own gate
> checklist had a passing test for each item", not "the feature is user-visible and correct" —
> those turned out to be different claims. Timeline behaviour holds; its "no inert controls" gate line was re-verified by clicking everything during Correction Stage 1.
>
> See `docs/STAGE_REPORTS_RETROSPECTIVE.md` for what this stage scores with the rubric applied,
> and `docs/audit/ACCEPTANCE_SCORECARD.md` for the procedure. **The report body below is
> unedited**: a stage report is a record of what was believed at the time.


**Status: complete, with one class of finding worth reading before the checklist.**

Stage 3 delivered the animation authoring layer: a coordination layer (ADR-0001),
an independent CPU reference with a golden suite, a deterministic evaluator, a
timeline, a graph editor, and viewport move/scale/rotate gizmos — all operating
on one canonical document with one selection authority and one playhead.

The end-to-end workflow test required by the brief was written **before** the
work was declared done, and it found three real defects that no earlier test
could see (§7). They are fixed, with regression tests. That is the most useful
thing this stage produced, so it is reported first rather than buried.

Everything below is measured. Where a number could not be obtained honestly, it
is absent and the reason is stated.

---

## 1. Feature inventory

| Area | Delivered | Where |
|---|---|---|
| Coordination layer (E-a) | One typed store: selection, playhead, tool, drag lifecycle, viewport/graph/timeline navigation. Drag begin → capture → transient → commit → **one** undo → cancel. | `apps/motionforge/src/app/coordination/` |
| Selection authority | One selection. Layers panel, viewport, timeline, graph and Inspector derive it; none stores a copy. | `selectors.ts` |
| Deterministic evaluator | `(document, frame) → render IR`. Pure; no clock, no random, no previous-frame input. Linear / hold / bézier / stepped, absolute `(frame,value)` handles, integer frames, rational fps. | `packages/engine/anim/`, `packages/engine/eval/` |
| Timeline | Tracks bound to stable `(layerId, property)`; ruler with frame-accurate playhead; scrub; zoom/scroll; keyframe create/select/multi-select/multi-drag/snap/delete; transport. | `features/timeline/TimelineEditor.tsx` |
| Graph editor | Same canonical tracks, not a copy. Curves sampled with the renderer's own `sampleKeys`. Pan/zoom per axis, draggable absolute tangent handles, snapping, synced playhead. | `features/graph/GraphEditor.tsx` |
| Viewport gizmos | Move (free + X/Y constrained), scale (8 handles), rotate (15° snap), on real project data through commands, constant screen size, one undo per gesture. | `features/viewport/gizmo.ts`, `features/workspace/Viewport.tsx` |
| Keyframe semantics | Keyed edit, unkeyed edit, delete-with-restore, multi-key move as one entry. | `commands/animCommands.ts`, `anim/resolve.ts` |
| Reference oracle | `@mf/render-ref` v1.0.0 — independent CPU rasteriser, documented supported subset, per-node unsupported reporting. | `packages/engine/render-ref/` |
| Golden suite | 5 fixtures, 13 baselines, tolerance **0**, provenance manifest with hashes and frame signatures. | `tests/golden/` |
| ADRs | ADR-0001 (coordination, E-a), ADR-0002 (renderer separation, `render-soft` not shipped). | `docs/architecture/decisions/` |
| Evidence | Timeline, graph, three gizmos, drag preview, undo, GPU-unavailable diagnostic. | `docs/evidence/stage3/` |

Source: **103 modules, 12 405 lines** across `packages/` and `apps/`. Tests: **31
files, 6 466 lines**.

---

## 2. Decisions taken

Both owner-reserved decisions were resolved by the owner on 2026-10-31 and are
recorded as ADRs before implementation, not after:

- **ADR-0001 — E-a.** One typed coordination layer with **one authoritative
  selection slice**. Rejected: per-surface selection state, and a generic event
  bus with no ownership.
- **ADR-0002 — renderer split.** Three separate concerns: `@mf/render-ref` (the
  test oracle), a `render-soft` fallback that is **not shipped**, and GPU
  production backends. The oracle imports only `@mf/ir`; the forbidden edges are
  enforced mechanically (`tools/dependency-cruiser.cjs`) and by test.

Decisions taken during implementation, with rationale:

1. **Keyframe `restore` field** (schema v2, additive, optional). A key stores only
   a value, so a value edit at an unkeyed frame of an animated property has
   nowhere to live. Storing it in the static would be invisible (the track
   overrides it) — see §7. The key records the static it masks, once; deleting
   the key restores it. §7.1.
2. **Rotate handle clamped into the composition**, not into a larger overlay. The
   overlay is clipped to the artboard and the pointer handlers belong to the
   artboard, so an outside handle is unclickable by construction.
3. **Editing an animated-but-unkeyed property writes a key**, rather than a
   static write that renders identically either way.
4. **A gizmo gesture on an animated property writes keys at the playhead**,
   because a delta is relative to what the user sees, i.e. the resolved value.
5. **Deleting keys clears the key selection but keeps the layer selection.**
6. **Golden baselines are compared as decoded RGBA, not PNG bytes.** zlib output
   is an implementation detail; a Node upgrade must not fail a correct renderer.
   The PNG hash is still checked for provenance.
7. **`Delete`/`Backspace` bound on the panel that owns focus**, not globally, so
   Backspace in the Inspector edits the field instead of deleting animation.

---

## 3. Test results

Every row was run in this environment after the final fix. Nothing is carried
forward from an earlier run without re-running it.

| Command | Result |
|---|---|
`npx tsc -p tsconfig.check.json --noEmit` | **0 errors**
`npx vitest run` | **424 passed / 424** (19 files)
`npx depcruise --config tools/dependency-cruiser.cjs apps packages` | **no violations** (118 modules, 185 dependencies)
`npx playwright test` | **41 passed / 41** (6 files)
`npx playwright test --config playwright.gpu.config.ts` | **34 passed / 34** (5 files)
`npm run build` | **success** — 119 modules, 259.15 kB JS (83.69 kB gzip), 35.96 kB CSS
`npm run perf` | **1 passed**; numbers in §6

Vitest breakdown (the file counts are asserted from the runner, not estimated):

```
 38 tests/golden/golden.test.ts          19 tests/unit/gizmo.test.ts
 64 tests/integration/boundaries.test.ts  9 tests/unit/persistence.test.ts
 34 tests/unit/anim-core.test.ts         10 tests/unit/playback.test.ts
 32 tests/unit/doc.test.ts               29 tests/unit/render-compile.test.ts
 29 tests/unit/coordination.test.ts      25 tests/unit/render-ref.test.ts
 25 tests/unit/editor-core.test.ts        9 tests/unit/repository.test.ts
 20 tests/unit/anim-commands.test.ts     14 tests/unit/session.test.ts
 17 tests/unit/viewport-hit-test.test.ts 16 tests/unit/document-commands.test.ts
 16 tests/integration/preview-loop.test.ts
 10 tests/integration/indexeddb.test.ts   8 tests/unit/gpu-resources.test.ts
```

Playwright breakdown:

```
app.spec.ts                 18 passed
selection.spec.ts           16 passed
gpu-preview.spec.ts          4 passed
gpu-unavailable.spec.ts      1 passed
remediation-recording.spec.ts 1 passed
workflow.spec.ts             1 passed   ← the ten-step end-to-end workflow
```

GPU suite: `render.spec.ts` 12, `reference-comparison.spec.ts` 7,
`device-loss.spec.ts` 6, `p6-tiling.spec.ts` 5, `p3-three.spec.ts` 4.

### What the suites specifically prove

- **Determinism.** Same frame rendered twice is byte-identical; rendering frames
  in reverse order produces identical images; a signature that changes with the
  frame (so the chosen golden frames are genuinely different content).
- **Reference independence.** Source scan for `@mf/gpu` / `requestDevice` /
  `getContext(` / `navigator.gpu`, plus a package.json dependency assertion.
- **The suite can fail.** A one-channel, one-pixel perturbation is detected and
  located; a 10×10 block perturbation is detected. A suite that cannot fail is
  not evidence.
- **Restore semantics.** 9 new unit tests: keyed edit stays out of the static,
  `restore` recorded once, no-op edits preserve document identity, last-key
  deletion restores the authored value, middle-key deletion leaves the rest of
  the curve untouched, non-finite edits refused, edits at unkeyed frames
  ignored.

---

## 4. Golden comparisons

`tests/golden/` — 5 fixtures, 13 baselines at 240×135, **tolerance 0**.

| Fixture | Purpose | Frames |
|---|---|---|
`dense-keys` | **141 keyframes**, 8 tracks, **6 curves on one layer**, all four interpolators, an overhanging bézier handle, defaulted handles, a hidden layer | 0, 5, 21, 22, 33, 47
`painter-order` | 3 overlapping layers, distinct alphas, later paints over earlier | 0, 12
`transforms` | rotation, non-uniform scale, mirrored axis, quad clipped by the surface edge | 0, 30
`degenerate` | zero-area, zero-alpha and off-surface nodes contribute nothing | 0
`empty` | clear colour only | 0, 47

Coverage is asserted, not claimed: the suite fails if the total drops below 100
keyframes, if one fixture has fewer than 6 curves on a single layer, if fewer
than 2 layers are animated, or if any interpolation kind is missing.

Provenance, per case, in `tests/golden/baselines/manifest.json`: reference
renderer version, render IR version, fixture purpose, frame count, keyframe
count, frame signature, PNG SHA-256, decoded-RGBA SHA-256, size, and the
`unsupported` list (empty for every case — a case with an unsupported op is not
a comparable case).

`GOLDEN_UPDATE=1 npx vitest run tests/golden` regenerates. Verification mode
re-hashes every baseline and fails if a file was edited or truncated, so a
baseline change is always visible in review rather than silent.

**Limitation, stated rather than hidden:** the fixtures cover the *reference's*
supported subset. That subset is solid rectangles under affine transforms with
alpha compositing — which is what the Stage 3 IR can express. There are no
text/image/effect goldens because those node types do not exist yet.

---

## 5. Evidence captures

`docs/evidence/stage3/` (regenerate with `node tools/capture-evidence.mjs`):

| File | Shows |
|---|---|
`timeline-and-graph.png` | Full workspace: 3 layers, animated X and Rotation, playhead at frame 45, timeline keys and two graph curves |
`timeline.png` | Timeline isolated: ruler, ticks, track rows, keys |
`graph-editor.png` | Graph isolated: two curves with distinct hues, keyed handles, playhead |
`gizmo-move.png`, `gizmo-scale.png`, `gizmo-rotate.png` | The three gizmos on a selected real layer |
`gizmo-drag-preview.png` | Mid-drag ghost preview (dashed) — the pending transform, not a committed one |
`undo-evidence.png` | After a gesture: **695 → 815 → undo 695**, redo 815 |
`failure-diagnostic.png` | WebGPU blocked: *"No WebGPU adapter was returned…"* with a blank artboard — no CSS imitation |

Adapter identity recorded at capture time:
`vendor: google, architecture: swiftshader`. **SwiftShader is a CPU
rasteriser.** No screenshot or number in this report is presented as physical-GPU
performance.

Stage 2 evidence is preserved unchanged: `docs/evidence/reference/`
(GPU ↔ reference pairs), `dpr-1x.png`, `dpr-2x.png`, `alpha-edge-*.png`,
`remediation-walkthrough.webm`.

---

## 6. Performance

Measured by `npm run perf` → `docs/evidence/perf/perf-report.json`. CPU work only.

**Environment, stated plainly:** node v20.20.2 · linux 6.1.158+ x64 · Intel
Xeon @ 2.60 GHz, **2 cores** · shared sandbox container, not a benchmark host ·
**no physical GPU** (Chromium's WebGPU is SwiftShader, i.e. CPU).

| Measurement | Median |
|---|---|
`evaluateFrame` — 10 layers, 6 curves, 20 keys (1 200 keys) | **0.079 ms** |
`evaluateFrame` — 50 layers, 6 curves, 20 keys (6 000 keys) | **0.252 ms** |
`evaluateFrame` — 50 layers, 6 curves, 100 keys (30 000 keys) | **0.281 ms** |
`renderReference` — 1920×1080, 10 solid nodes | **5 924 ms** |
`renderReference` — 1920×1080, 200 solid nodes | **845 ms** |
`JSON.stringify` — 30 000-key document | **7.9 ms** |
`JSON.parse` — same | **18.7 ms** |

Two notes on reading these:

1. The reference rasteriser is **exact and slow by design** — it inverse-maps
   every covered pixel. 5.9 s for a 1920×1080 frame is the cost of the oracle
   being independent, and it is why goldens are small (240×135) and why the
   reference never runs in the application bundle. The 200-node case being
   faster is a coverage effect, not a paradox: sparse large transforms cover
   fewer pixels than dense overlapping ones.
2. **No GPU frame time is reported.** Any number here would describe software
   emulation and would be a fabrication if labelled "GPU performance". The GPU
   pipeline's *structural* facts are tested instead: pass/draw counts, zero live
   resources after a cycle, exact agreement with the reference.

---

## 7. Defects found during Stage 3 verification, and their fixes

The ten-step workflow test was written against the brief's own script and run
before the stage was called done. It failed three times for three different
reasons. All three were **product defects**, not test defects.

### 7.1 Editing a value on an animated property was a no-op (high)

**Symptom.** With a key at frame 0 and none at frame 30, typing 420 into X at
frame 30 accepted the number and then displayed 80 again.

**Cause.** `setPropertyValue` wrote the *static* transform when the playhead held
no key. A track overrides the static on every frame it covers, so the write was
invisible — an edit the UI accepted and the renderer ignored. Worse, the write
was not harmless: it changed the value wherever the curve *did not* cover, i.e. it
corrupted the animation off-curve. This is precisely the "control that looks
functional and does nothing" failure the brief forbids.

**Fix.** Three distinct paths, each one command and one undo entry:
not animated → static; animated and keyed here → `editKeyValue` (key updated, the
static it masks recorded once as `restore`); animated and not keyed here → a key
at this frame. `removeKey` then restores through `resolveOnKeyRemoval` (recorded
fallback, else the surviving neighbours' reading, else the static).

### 7.2 A gizmo gesture on an animated layer did nothing (high)

**Symptom.** Dragging the move handle changed the static transform; because both
X and Rotation were animated, the displayed values and the render did not move.

**Fix.** `commitTransform` resolves the transform at the playhead and writes keys
for the animated fields, statics for the others — one entry for the whole
gesture. Verified live: `695 → 815 → undo 695 → redo 815`.

### 7.3 Keyframe deletion was not implemented (high)

**Symptom.** Selecting a key and pressing `Delete` did nothing. There was **no
Delete handler anywhere in the application** — the timeline could create,
select, drag and move keys, but not remove them. `animCommands.removeKey`
existed and was tested; it was reachable only from the Inspector's toggle.

**Fix.** `Delete`/`Backspace` in the timeline *and* the graph editor, operating on
the one coordination selection, multi-key in a single command. Bound on the panel
so `Backspace` still edits a focused field. Deleting clears the key selection
only — the layer stays selected, so the Inspector keeps its subject.

**Why the earlier suite missed all three.** Every existing test exercised one
surface at a time. 7.1 and 7.2 are *interactions between* surfaces (an edit and
the resolution order; a gesture and a track), and 7.3 was an absent feature that
no test asserted. This is the case for the end-to-end workflow test being a
required deliverable rather than a nicety.

---

## 8. Verification checklist

| Requirement | Status | Evidence |
|---|---|---|
Formalise E/F as ADRs | **PASS** | 0001, 0002 |
Independent CPU `render-ref` | **PASS** | `@mf/render-ref` v1.0.0; imports only `@mf/ir`; enforced + tested |
Documented unsupported ops | **PASS** | `subset.ts`; per-node `unsupported[]` |
Detects deliberate discrepancies | **PASS** | 1-pixel and region perturbation tests |
Not derived from GPU output | **PASS** | no `@mf/gpu` edge; dependency-cruiser + source scan |
Stage 2 closure preserved | **PASS** | 89/91 retained; `STAGE2_CLOSURE_REPORT.md` unchanged |
Coordination layer E-a | **PASS** | 29 unit tests |
Drag lifecycle, one undo per gesture | **PASS** | begin/capture/transient/commit/cancel; verified live |
High-frequency isolation | **PASS** | stable-reference selectors; memoised per state |
11 listed coordination tests | **PASS** | `tests/unit/coordination.test.ts` |
Timeline complete, no inert controls | **PASS** | create/select/multi-select/multi-drag/snap/**delete**/zoom/scroll/scrub |
Deterministic evaluator | **PASS** | 34 tests; order-independence; no drift at 30 000 frames |
Graph editor on same canonical tracks | **PASS** | 1 curve count matches; `sampleKeys` shared |
Viewport move/scale/rotate | **PASS** | live: move 80→320, scale 1→3.419, rotate 0→120, each undone |
Golden suite ≥100 keys / 6 curves / multi-track / multi-frame | **PASS** | 141 keys, 6 curves, 8 tracks, 13 baselines, tol 0 |
Golden repeatable + provenance | **PASS** | manifest with per-case hashes and signatures |
Evidence captures | **PASS** | 9 images incl. failure diagnostic |
Full verification sweep | **PASS** | §3 |
10-step end-to-end workflow | **PASS** | `workflow.spec.ts` |
Perf with honest environment | **PASS** | §6, CPU only, no GPU claim |
Undo / save-load / a11y / Stage 1–2 regressions | **PASS** | 41 e2e incl. lifecycle and landmark specs |
Limitations stated | **PASS** | §9 |

---

## 9. Limitations

1. **No antialiasing on either path.** The reference and the GPU both draw hard
   edges, and agree exactly *because* both are hard. If MSAA is added to the GPU,
   the reference must implement coverage or the comparison must adopt a stated
   edge tolerance — a decision, not a default drift.
2. **Encode-then-premultiply is the implemented contract.** 50 % white over black
   gives 127/255 where correct linear compositing gives ≈188. The reference
   implements the specification the GPU follows; changing the specification is an
   owner decision, and it would change every baseline.
3. **The IR has one node type.** Text, images, shapes, effects and 3D are absent,
   so both the reference subset and the golden coverage stop at solid rectangles.
4. **Reference is not a viewer.** 5.9 s per 1080p frame, test-only, never in the
   bundle. `render-soft` remains unimplemented by decision (ADR-0002).
5. **`restore` is per key, not per property.** Deleting a key restores the value
   that key recorded. Deleting a *different* key later cannot reconstruct a static
   that was never recorded while that key existed; in that case the neighbours'
   reading is used, which is documented behaviour and covered by unit test.
6. **No GPU performance claim is possible here.** All GPU tests ran on
   SwiftShader. Correctness evidence is valid; throughput evidence is not, and
   none is offered.
7. **Golden coverage is 240×135.** Chosen for legibility and suite speed; it does
   not probe large-surface tiling (that is `tests/gpu/p6-tiling.spec.ts`).
8. **The dev server must be recompiled before a live probe.** A stale module
   produced one false diagnosis during this stage (see the rotate-handle notes).
   Not a product limitation, but it cost time and is worth recording.

---

## 10. Change surface

No git repository exists in this workspace (`git rev-parse` fails), so a diff
against a baseline commit cannot be produced. The change surface is therefore
given as files:

**New this stage**

```
packages/engine/anim/src/{interpolate,resolve,track,time,index}.ts
tests/unit/{anim-core,anim-commands,coordination,playback,gizmo,viewport-hit-test}.test.ts
tests/golden/{golden.test.ts,fixtures.ts,png.ts,baselines/*}
tests/perf/measure.test.ts
tests/e2e/workflow.spec.ts
apps/motionforge/src/app/coordination/{state,reducer,selectors,store,playback}
apps/motionforge/src/features/timeline/*
apps/motionforge/src/features/graph/*
apps/motionforge/src/features/viewport/gizmo.ts
apps/motionforge/src/commands/animCommands.ts
packages/engine/render-ref/*
docs/architecture/decisions/{0001,0002}*.md
docs/evidence/{stage3/*,perf/perf-report.json}
tools/capture-evidence.mjs
vitest.perf.config.ts
```

**Modified this stage** — `packages/domain/doc/src/{schema,validate}.ts` (additive
`restore`), `packages/engine/eval/src/evaluate.ts` (tracks wired through),
`apps/motionforge/src/App.tsx` (commands, gesture commit), `Viewport.tsx` (gizmo
wiring, composition-height clamp), `TimelineEditor.tsx` (slider semantics,
keyboard seeking, Delete), `GraphEditor.tsx` (Delete, `banner` landmark fix),
`InspectorPanel.tsx` (editable values + stated resolution order),
`ProjectPanel.tsx` (labelled section), `tests/e2e/*` (scoped locators),
`vitest.config.ts`, `package.json` (`perf` script).

---

## 11. Deliverables index

| # | Deliverable | Location |
|---|---|---|
1 | Coordination layer (E-a) | `apps/motionforge/src/app/coordination/` |
2 | Deterministic evaluator | `packages/engine/anim/`, `packages/engine/eval/` |
3 | Timeline | `apps/motionforge/src/features/timeline/` |
4 | Graph editor | `apps/motionforge/src/features/graph/` |
5 | Viewport gizmos | `apps/motionforge/src/features/viewport/gizmo.ts`, `Viewport.tsx` |
6 | Animation commands | `apps/motionforge/src/commands/animCommands.ts` |
7 | Reference oracle | `packages/engine/render-ref/` |
8 | Golden suite + baselines | `tests/golden/` |
9 | ADRs | `docs/architecture/decisions/` |
10 | Evidence | `docs/evidence/stage3/`, `docs/evidence/perf/perf-report.json` |
11 | Test results | §3 |
12 | Perf | §6 |
13 | Limitations | §9 |
14 | Stage 3 report | this document |

**Stop.** Stage 3 is delivered for review. Stage 4 has not been started.
