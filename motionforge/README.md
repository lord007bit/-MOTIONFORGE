# MOTIONFORGE

A browser-based motion graphics, compositing and 3D environment.

**Status: renovation in progress — stage R1 implemented, awaiting owner sign-off (see the plan).** The authoritative plan is
[`../MotionForge - Audit and Renovation Plan.md`](../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md).
Measured test results for the current tree are in [`docs/renovation/R1_BASELINE.md`](docs/renovation/R1_BASELINE.md).

- **WebGPU is required.** No production rendering fallback ships (ADR-0009).
- **Tested support is Chromium desktop only** (ADR-0010).
- **All pixel and timing evidence comes from SwiftShader**, a software rasteriser. No hardware performance figure is claimed.

Historical reports (Stage 1–12, correction stages, audits) are kept for traceability under `docs/stage-reports/`, `docs/audit/`,
`docs/stage12/` and `docs/evidence/`. Where they disagree with the renovation plan, the plan wins.

## Quickstart

```bash
corepack pnpm install --frozen-lockfile   # pnpm 9.15.9 via corepack, Node 20 (.nvmrc)
corepack pnpm dev                         # http://localhost:5173
```

## Verification

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm run verify                                         # typecheck, unit+integration, layer lint, build
corepack pnpm exec playwright install chromium                   # pinned Playwright Chromium
corepack pnpm exec playwright test --config playwright.config.ts      # e2e (built app)
corepack pnpm exec playwright test --config playwright.gpu.config.ts  # real-WebGPU pixel suites (SwiftShader)
corepack pnpm run perf:profile                                   # R1 profiling harness (see docs/renovation/PROFILING.md)
python3 tools/recompute_stage12_scorecard.py --check
python3 tools/recompute_stage3_scorecard.py --check
```

- CI runs typecheck, unit and integration tests, the layer lint and the build on every push and PR. It runs e2e and GPU suites
  on `main` and nightly (`.github/workflows/ci.yml`).
- Tests never write into tracked documentation by default. To regenerate the historical evidence captures under
  `docs/evidence/`, set `MF_CAPTURE_EVIDENCE=1`.
- Test counts are not typed here (they drift). CI output and `docs/renovation/R1_BASELINE.md` are the sources of truth.
- The GPU suite includes six **expected failures** for the deferred GPU-particle path. These are not implemented
  GPU-particle cases.

## What works today

Each row is verified against the tree. Evidence is a file or test you can open.

| Area | Capability | Evidence |
|---|---|---|
| Projects | Create, rename, save, reopen, close; IndexedDB persistence with explicit in-memory degraded mode; autosave journal; crash recovery offer; second-tab write guard | `packages/engine/project-store`, `packages/platform/persistence`, `tests/e2e/persistence.spec.ts`, `tests/e2e/project-two-tabs.spec.ts` |
| Document | Versioned schema (v4) with validation and migrations v1→v4; fixtures for every prior version | `packages/domain/doc/src/schema.ts`, `migrate.ts`, `tests/fixtures/schema/`, ADR-0014 |
| History | Undo/redo through one command bus; drags are single undo entries | `packages/engine/editor-core`, `apps/motionforge/src/commands/useDocumentHistory.ts` |
| Layers | Solid, shape (rect/ellipse/line/polygon/path, stroke), text, image, particle, group, 3D scene layers (`composition-ref` exists in the schema but has no authoring UI yet); a layer can take its pixels from a node graph, and its transform places that output like an image (schema v4); transform, opacity, blend modes (6), masks (add/subtract/intersect, feather, invert); audio clips on the composition | `packages/domain/doc/src/schema.ts`, `packages/engine/eval` |
| Animation | Keyframes on transform scalars, effect parameters and 3D transforms/material/light/camera values; linear, hold, bezier, stepped interpolation; rational frame rates; curve editor. Bezier handle time is clamped to its segment; a key move that would land on an existing key is refused with a notice | `packages/engine/anim`, `features/timeline`, `tests/unit/keyframe-integrity.test.ts` |
| Viewport | Click-select, hover outline with a kind label, and move/scale/rotate handles for every visible layer kind (solid, shape, text, image, particle, graph, 3D, composition); scale and rotate pivot about the selection centre; thin targets get a few CSS pixels of pointer slack, but a direct hit always wins; one undo entry per drag | `features/viewport/hitTest.ts`, `gizmo.ts`, `tests/unit/viewport-hit-test-kinds.test.ts`, `tests/e2e/journeys.spec.ts` (J1) |
| Timeline | Horizontal scroll (wheel/trackpad, Shift+wheel, scrollbar, keyboard), Ctrl/⌘+wheel zoom about the pointer, zoom-to-fit, playhead follow during playback, visible range follows the panel width | `features/timeline/timeline-viewport.ts`, `tests/unit/timeline-viewport.test.ts`, `tests/e2e/journeys.spec.ts` (J8) |
| Text | Shaping, layout, outlines, kinetic presets; bundled Noto fonts | `packages/foundation/text`, `tests/e2e/text-layer.spec.ts` |
| Effects | Gaussian blur, directional blur, brightness/contrast, hue/saturation, levels, drop shadow — all on the GPU and the CPU reference | `apps/motionforge/src/commands/effectCommands.ts`, `packages/platform/gpu/src/pipeline.ts`, `tests/e2e/effect-parity.spec.ts` |
| Node graph | 20 node types, per-layer graphs, culled live previews; CPU evaluation shared by preview and export, so a graph layer exports exactly as it previews | `packages/engine/graph`, `features/graph`, `apps/motionforge/src/renderer/graph-pixels.ts`, `tests/unit/graph-export-parity.test.ts`, `tests/e2e/journeys.spec.ts` (J3) |
| Particles | Deterministic CPU simulation: 5 emitter shapes, 6 force kinds, trails | `packages/engine/sim`, `tests/e2e/particle-layer.spec.ts` |
| Audio | Import and decode, waveform, multi-clip preview mixing, audio-to-property bindings, mixdown into export | `packages/engine/audio`, `platform/audio-playback.ts`, `tests/e2e/audio-layer.spec.ts` |
| 3D | Primitives (box, sphere, plane, cylinder, cone, torus, capsule), 4 light types, 2 camera types, shadows; composited in the 2D preview and in export; screen-aligned depth placement | `packages/engine/scene3d`, `features/viewport3d`, `tests/e2e/viewport-composition-3d.spec.ts`, `tests/e2e/export-3d.spec.ts`, `tests/e2e/depth-placement.spec.ts` |
| Rendering | Worker-owned WebGPU device; deterministic render-plan compiler; on-demand preview with frame-signature skipping; textures cached by a content-correct key (producer revision or full-buffer hash); device-loss recovery; honest "no adapter" state | `packages/platform/gpu`, `packages/engine/render`, `apps/motionforge/src/workers/render.worker.ts` |
| Export | PNG/JPEG still and sequence (one download per frame); WebM (VP8/VP9/AV1, optional Opus); post-export verification; tiled export. Layers that can't be drawn are named with the reason, using the same wording in the viewport banner, the export queue and the inspector | `packages/engine/export`, `tests/e2e/export.spec.ts` |

## Known limitations

These are confirmed in code. The plan stage that addresses each is shown.

| Limitation | Practical effect | Plan |
|---|---|---|
| A key drag moves only that key's track (no multi-track drag) | — | R4 |
| No layer delete, duplicate, reorder, rename or clipboard; no in/out points; no anchor point; solids are fixed 100×100 | — | R3 |
| One composition only (no create/switch/precomp UI) | `composition-ref` layers can't be authored | R3 |
| Timeline only shows properties that already have keys; colours aren't animatable; no work area, loop or markers | — | R4 |
| Graphs have no time input; graphs using `input.layer` are skipped in preview | — | R5 |
| 3D objects move only by nudge buttons; no click-picking, texture UI or model import | — | R6 |
| No MP4, no ZIP for image sequences | — | R7 |
| Video layers, expressions, beat detection, Firefox/Safari | Postponed (plan §13) | — |
| Particles are CPU-only | The GPU kernel exists and is tested but has no production call site (ADR-0007) | Postponed |

## Layout

```
apps/motionforge        React shell, features, platform adapters, render worker
packages/foundation     @mf/core, @mf/ir, @mf/text          (3)
packages/domain         @mf/doc                               (1)
packages/platform       @mf/persistence, @mf/gpu, @mf/runtime (3)
packages/engine         @mf/anim, @mf/audio, @mf/editor-core, @mf/eval, @mf/export,
                        @mf/graph, @mf/project-store, @mf/render, @mf/render-ref,
                        @mf/scene3d, @mf/sim                    (11)
packages/authoring      @mf/ui                                (1)
                                                       total: 19 packages
tests/unit              pure logic
tests/integration       boundaries, persistence, preview loop, report/toolchain policy
tests/e2e               built-app workflows
tests/gpu               real-device pixel tests and P3/P6 prototypes
tests/perf              measurement harness (SwiftShader-labelled)
tools                   dependency-cruiser config, probes, scorecard and evidence tools
docs                    architecture, ADRs, renovation reports, historical stage reports and evidence
```

Dependencies point downward only, enforced mechanically (`corepack pnpm run lint:layers`). See `docs/ARCHITECTURE.md`.

## Licence and provenance

Historical external guidance is not a repository dependency. No external skill code was copied into this application; the
versioned documentation and tests define its reproducible requirements.

## Report navigation

Use [canonical stage numbering](docs/stage-reports/NUMBERING.md) and the [report index](docs/stage-reports/REPORT_INDEX.json)
for historical reports. Legacy top-level report names forward to one canonical copy. Historical waves are not active stage
numbers. Renovation stages are named **R1–R8** (ADR-0013) and report under `docs/renovation/`.
