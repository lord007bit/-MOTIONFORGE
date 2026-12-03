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
| Document | Versioned schema (v7) with validation and migrations v1→v7; fixtures for every prior version, each rendering byte-identically after migration | `packages/domain/doc/src/schema.ts`, `migrate.ts`, `tests/fixtures/schema/`, `tests/unit/schema-fixtures.test.ts`, ADR-0014/0015/0017/0020 |
| History | Undo/redo through one command bus; drags are single undo entries | `packages/engine/editor-core`, `apps/motionforge/src/commands/useDocumentHistory.ts` |
| Layers | Solid, shape (rect/ellipse/line/polygon/path, stroke), text, image, particle, group, 3D scene layers (`composition-ref` exists in the schema but has no authoring UI yet); a layer can take its pixels from a node graph, and its transform places that output like an image (schema v4); transform, opacity, blend modes (6), masks (add/subtract/intersect, feather, invert), **track mattes** (alpha, alpha inverted, luma, luma inverted) chosen from the layer row; masks, effects and mattes on every 2D layer kind including text and particles; audio clips on the composition | `packages/domain/doc/src/schema.ts`, `packages/engine/eval` |
| Animation | Keyframes on transform scalars, effect parameters and 3D transforms/material/light/camera values; linear, hold, bezier, stepped interpolation; rational frame rates; curve editor. Bezier handle time is clamped to its segment; a key move that would land on an existing key is refused with a notice | `packages/engine/anim`, `features/timeline`, `tests/unit/keyframe-integrity.test.ts` |
| Viewport | Click-select, hover outline with a kind label, and move/scale/rotate handles for every visible layer kind (solid, shape, text, image, particle, graph, 3D, composition); scale and rotate pivot about the selection centre; thin targets get a few CSS pixels of pointer slack, but a direct hit always wins; one undo entry per drag | `features/viewport/hitTest.ts`, `gizmo.ts`, `tests/unit/viewport-hit-test-kinds.test.ts`, `tests/e2e/journeys.spec.ts` (J1) |
| Timeline | Horizontal scroll (wheel/trackpad, Shift+wheel, scrollbar, keyboard), Ctrl/⌘+wheel zoom about the pointer, zoom-to-fit, playhead follow during playback, visible range follows the panel width | `features/timeline/timeline-viewport.ts`, `tests/unit/timeline-viewport.test.ts`, `tests/e2e/journeys.spec.ts` (J8) |
| Text | Shaping, layout, outlines, kinetic presets; bundled Noto fonts | `packages/foundation/text`, `tests/e2e/text-layer.spec.ts` |
| Effects | 10 effects, every one on the GPU and on the CPU reference with a parity test; a reorderable stack with enable, mix and presets. See the [effects catalogue](#effects-catalogue) | `apps/motionforge/src/commands/effectCommands.ts`, `packages/platform/gpu/src/pipeline.ts`, `tests/gpu/reference-comparison.spec.ts`, `tests/e2e/effect-parity.spec.ts`, `tests/e2e/r5-effects.spec.ts` |
| Node graph | 21 node types including a **Time** node; per-layer graphs, culled live previews; number and colour parameters keyframed with a stopwatch (tracks on the host layer, ADR-0018); evaluated per frame by one CPU path shared by preview and export, so an animated graph exports exactly as it previews; *View on canvas* shows any node's output in the viewport | `packages/engine/graph`, `features/graph`, `apps/motionforge/src/renderer/graph-pixels.ts`, `tests/unit/graph-export-parity.test.ts`, `tests/unit/graph-time.test.ts`, `tests/e2e/journeys.spec.ts` (J3) |
| Particles | Deterministic CPU simulation: 5 emitter shapes, 6 force kinds, trails | `packages/engine/sim`, `tests/e2e/particle-layer.spec.ts` |
| Audio | Import and decode, waveform, multi-clip preview mixing, audio-to-property bindings, mixdown into export. **Clips belong to a composition** (schema v10): the Audio panel edits the active composition's clips, and a composition plays and exports its own clips plus those of the compositions it places, at their placement (R7.7) | `packages/engine/audio`, `app/composition-audio.ts`, `platform/audio-playback.ts`, `tests/e2e/audio-layer.spec.ts`, `tests/e2e/r7-export.spec.ts` (J6) |
| 3D | Primitives (box, sphere, plane, cylinder, cone, torus, capsule), **imported glTF/GLB models** (meshes, PBR materials, embedded textures, texture transforms; **animation clips with skinning and morph targets**, one clip per model object with speed, start frame and loop, posed as a pure function of the frame (schema v11, ADR-0026; caps 128 joints per skin, 16 morph targets per mesh); Draco and meshopt compression decoded, ADR-0024; caps 32 MB, 500k triangles, 256 meshes, 16 textures, 4096 px; schema v8, ADR-0022), 4 light types, 2 camera types, shadows. In the 3D viewport: click and shift-click picking, an outliner in sync, a translate/rotate/scale gizmo (local/world, snapping, one undo entry per drag; nudge buttons as the keyboard alternative), base-colour/normal/roughness texture slots that take any imported image (an image from the media library is added to the project when picked), and on-demand drawing (an idle viewport renders nothing). **HDR environment lighting**: import a Radiance `.hdr` or OpenEXR `.exr` map and use it on a 3D layer, with intensity and an optional background (ADR-0023). **Tone mapping** per scene (ACES, AgX, Neutral, Reinhard) with exposure in stops, so bright light rolls off instead of clipping (schema v9, ADR-0024). Position, rotation, scale, opacity, light intensity and camera FOV/ortho height are keyable from the property tree, the timeline and the viewport. Composited in the 2D preview and in export, in sRGB like every other layer; screen-aligned depth placement | `packages/engine/scene3d`, `features/viewport3d`, `tests/e2e/journeys.spec.ts` (J4), `tests/e2e/r6-3d-direct.spec.ts`, `tests/gpu/scene3d-model.spec.ts`, `tests/e2e/r8-animation.spec.ts`, `tests/e2e/export-3d.spec.ts`, `tests/e2e/depth-placement.spec.ts` |
| Rendering | Worker-owned WebGPU device; deterministic render-plan compiler; on-demand preview with frame-signature skipping; textures cached by a content-correct key (producer revision or full-buffer hash); device-loss recovery; honest "no adapter" state | `packages/platform/gpu`, `packages/engine/render`, `apps/motionforge/src/workers/render.worker.ts` |
| Export | PNG/JPEG still (any frame) and sequence, as separate files (written straight into a chosen folder where the browser has a folder picker) or **one ZIP** (written straight to disk where the browser has a save picker); a finished still or video opens in a new tab; **WebM** (VP8/VP9/AV1, optional Opus) and **MP4** (H.264, AV1 or VP9, with AAC or Opus, by what the browser encodes; ADR-0025); range: whole composition, work area or custom; per-project presets; the dialog shows what this browser can encode and why an option is unavailable; every file is read back and verified before it is offered; tiled export. Layers that can't be drawn are named with the reason, using the same wording in the viewport banner, the export queue and the inspector | `packages/engine/export`, `tests/e2e/export.spec.ts` |

## Known limitations

These are confirmed in code. The plan stage that addresses each is shown.

| Limitation | Practical effect | Plan |
|---|---|---|
| A graph using a Layer Source (`input.layer`) node renders nothing, and says why | Track mattes and the effect stack cover "a layer seen through another" and "an effect on a layer" | ADR-0019; revisit with a GPU graph path |
| Graphs execute on the CPU on the main thread; an animated graph re-executes every frame (hundreds of ms at 1280×720 on SwiftShader) | Still graphs are cached and cost nothing to scrub | GPU graph path not justified yet (ADR-0021) |
| A model object plays one clip at a time; cameras and lights inside a glTF file are not imported | Blend clips in the authoring tool and export one; build cameras and lights in the 3D layer | ADR-0026 |
| KTX2/Basis-compressed model textures are refused | Re-export the model with PNG or JPEG textures (the refusal says so) | Postponed (ADR-0024) |
| AAC needs a browser that encodes it (Chromium on Linux does not); MP4 audio is then Opus | Most players and editors read Opus in MP4; WebM stays the default | Capability-based (ADR-0025) |
| A ZIP built in memory is capped at 128 MiB; Firefox and Safari have no save picker | Long sequences there: separate files, a shorter range or a smaller size (the message says so) | — |
| Video layers, expressions, beat detection, Firefox/Safari | Postponed (plan §13) | — |
| Particles are CPU-only | The GPU kernel exists and is tested but has no production call site (ADR-0007) | Postponed |

The R3–R6 limitations previously listed here (layer management, compositions and precomps,
the property tree, colour animation, markers, the work area, multi-track key drags, graph time and
animatable graph parameters, track mattes, glow, gradient and fill effects, 3D picking, gizmos,
textures, 3D keys and model import) and R7's (MP4, ZIP sequences, export range, per-composition
audio) are closed. See
[`R3_RESULTS.md`](docs/renovation/R3_RESULTS.md), [`R4_RESULTS.md`](docs/renovation/R4_RESULTS.md),
[`R5_RESULTS.md`](docs/renovation/R5_RESULTS.md), [`R6_RESULTS.md`](docs/renovation/R6_RESULTS.md) and [`R7_RESULTS.md`](docs/renovation/R7_RESULTS.md).

## Effects catalogue

Every effect runs on the GPU executor (`packages/platform/gpu`) and on the CPU reference renderer
(`packages/engine/render-ref`). The two are compared by `tests/gpu/reference-comparison.spec.ts`.
"Max Δ" is the largest per-channel 8-bit difference allowed. A Δ of 1 is a declared precision floor
(blur sampling or half-float storage), not a free tolerance. All numeric parameters and effect
colours are keyframeable. Option parameters (the ramp shape) are switches. Formulas:
[`effects-and-blending.md`](docs/specs/effects-and-blending.md) §5.

| Effect | Parameters | GPU passes | Parity (max Δ) | Since |
|---|---|---|---|---|
| Gaussian Blur | Radius | 2 (separable) | 1 | v1 |
| Directional Blur | Angle, Length | 1 | 0 | v1 |
| Drop Shadow | Offset X/Y, Blur, Opacity, Shadow colour | 1 | 0 | v1 |
| Glow | Radius, Threshold, Intensity | 3 (threshold, horizontal blur, vertical blur + add) | 1 | R5 |
| Gradient Ramp | Start X/Y, End X/Y, Shape (linear / radial), Start colour, End colour | 1 | 1 | R5 |
| Fill | Colour | 1 | 0 (1 on soft edges) | R5 |
| Tint | Map black to, Map white to | 1 | 0 (1 after a glow) | R5 |
| Brightness & Contrast | Brightness, Contrast | 1 | 0 | v1 |
| Hue & Saturation | Hue, Saturation, Lightness | 1 | 0 | v1 |
| Levels | Input black/white, Gamma, Output black/white | 1 | 0 | v1 |

Every effect also has a **Mix** (effect opacity) and an enable switch. Effects apply in stack
order after masks and before the track matte (spec §5.4).

**Presets** (the effect stack's *Presets* menu): Soft glow (glow), Neon (fill + glow), Duotone
(tint), Sunset ramp (gradient ramp), Soft shadow (drop shadow).

**Per-effect presets** (buttons in an expanded effect's body): three looks for every effect, for
example Blur Subtle / Soft focus / Defocus, Glow Soft / Tight / Bloom, Tint Greyscale / Duotone /
Sepia. A preset sets the parameters it names and resets the rest to their defaults, keeps the
effect's mix, position and enabled state, and is one undoable edit.

**Track mattes** (spec §3.2): alpha, alpha inverted, luma, luma inverted. The matte layer is chosen
from the layer row's menu or badge. Parity max Δ is 0 for alpha and luma, and 1 for the inverted
modes and for a blurred luma matte.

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
