# MOTIONFORGE

A browser-based motion graphics and visual effects production environment.

**Status: Stage 12 hardening in progress; release sign-off withheld; Stage 13 not started.**

Supported authoring and export workflows have fresh automated evidence, but complete applicable
accessibility verification remains open. The historical isolated timeout is an owner-accepted monitored risk, not a claimed fix. Passing tests or score thresholds do
not close those gates. WebGPU is required; no production rendering fallback ships. Tested support
is Chromium desktop only (software WebGPU in this environment), per ADR-0009 and ADR-0010.

Current reports (older stage reports are historical):
- [Current continuation, owner decisions and fix-target accounting](docs/stage12/STAGE12_CONTINUATION_REPORT.md)
- [Requested versus implemented](docs/audit/STAGE12_REQUIREMENTS_IMPLEMENTED_VS_REQUESTED.md)
- [All known bugs, errors, limitations and fixes](docs/audit/STAGE12_ALL_KNOWN_PROBLEMS_AND_FIXES.md)
- [Acceptance gates and evidence](docs/stage12/STAGE12_IMPLEMENTATION_REPORT.md)
- [Generated scores](docs/stage12/STAGE12_SCORECARD.json) — not a substitute for gate acceptance.

## Quickstart

```bash
corepack pnpm install        # pnpm 9 via corepack
corepack pnpm dev            # http://localhost:5173
```

## Verification

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm run verify
corepack pnpm exec playwright test --config playwright.config.ts
corepack pnpm exec playwright test --config playwright.gpu.config.ts
corepack pnpm audit --prod
python3 tools/recompute_stage12_scorecard.py --check
python3 tools/recompute_stage3_scorecard.py --check
```

Exact counts and limitations live in the current implementation report and retained logs, rather
than duplicated typed counts here. Install the pinned Playwright Chromium before browser runs.
GPU experiment tests include six **expected failures**, not six implemented GPU-particle cases.

> **The GPU suite runs under SwiftShader.** Every pixel, throughput and golden measurement in this
> repository describes a **software rasteriser** on a synthetic workload. No hardware performance
> figure is claimed anywhere, and none should be read into one.

### Known flake

`tests/e2e/export.spec.ts › a video-only export produces a playable WebM` failed **once** in a
full-suite run under heavy load, then passed in three isolated runs and in a subsequent full run
(117/117). It is load-dependent video-encode timing, not a code defect. It is recorded here rather
than retried into silence, because a suite that only passes when the machine is idle is not the same
as a suite that passes.

The GPU suites need a real WebGPU device. They launch Chromium with
`--enable-unsafe-webgpu --enable-features=Vulkan --use-vulkan=swiftshader --use-angle=swiftshader`.
No software shim is used: a pixel test that could pass without a GPU would not be evidence.

## What works today

- Create, rename, save, reopen and close projects; unsaved-change tracking
- Local persistence in IndexedDB, with an explicit in-memory degraded mode
- Canonical, versioned project document with validation and migration infrastructure
- Application shell: menus, collapsible docks, transport, zoom, theme, command palette entries,
  keyboard shortcuts, dialogs, status bar and notifications
- **A viewport that shows real WebGPU-rendered output**, produced by a worker-owned device from
  the project document (solids with translate/scale/rotate/opacity, painter's-order compositing)
- A WebGPU backend (`@mf/gpu`) with device lifecycle, capability inspection, resource tracking
  with leak detection, bounded device-loss recovery and diagnostics
- A deterministic render-pass compiler (`@mf/render`): evaluated IR → render plan
- A preview loop that renders explicit frames only, skips identical frames by signature, and
  reports errors without taking the app down
- Honest degradation: with no usable adapter the viewport says so and the workspace stays usable
- Light and dark themes from a single token source
- Keyboard and screen-reader foundations throughout

## What does not work yet

Stated precisely, because a vague list of absences is indistinguishable from an out-of-date one. Each
item below is verified against the tree, not copied from an earlier report.

| Not implemented | What that means in practice |
|---|---|
| **Video layers** | `kind: 'video'` exists in the document schema and nothing decodes, previews or exports it. **A schema value is not a capability.** |
| **3-D in the composition preview** | The 2-D viewport does not composite 3-D layers; it **says so under the picture**. The 3-D panel and export both draw correctly. |
| **Multi-clip audio preview** | Overlapping audio clips play **one at a time** during preview; export mixes all of them. The author hears something different from what ships. Release blocker. |
| **Expressions / modifier stage** | Property values go document → sampler → resolved. No modifier stack, no expressions. |
| **Beat detection** | Absent. |
| **`directional-blur`, `drop-shadow`** | Present in IR, throw on GPU, and are correctly **not selectable**. No control leads to them. |
| **Firefox / Safari** | Untested. No Playwright project runs them. |

**Things this product is often assumed to do and does not:**

- **Particles are not GPU-accelerated.** The shipped path is CPU-authoritative. A GPU compute kernel
  exists and is tested; it has **no production call site**. Do not describe the product as
  GPU-accelerated on that basis.
- **No hardware performance figures exist.** All measurements are SwiftShader.

**Known defects with reproductions** are in `docs/audit/CORRECTION_STAGE_1_REPORT.md` §2 — notably
C-5 (audio), C-6 (a silently dropped image layer), C-7 (the preview omission above) and C-9 (opening
the 3-D panel makes a later export hang).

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
tests/integration       boundaries, persistence, preview loop
tests/e2e               built-app workflows
tests/gpu               real-device pixel tests and P3/P6 prototypes
tools                   dependency-cruiser config
docs                    architecture, design direction, stage reports, prototype reports
```

Dependencies point downward only, enforced mechanically. See `docs/ARCHITECTURE.md`.

## Licence and provenance

Historical external guidance is not a repository dependency. No external skill code was copied into this application; the versioned documentation and tests define its reproducible requirements.

## Report navigation

Use [canonical stage numbering](docs/stage-reports/NUMBERING.md) and the [report index](docs/stage-reports/REPORT_INDEX.json). Legacy top-level report names forward to one canonical copy. Historical waves are not active stage numbers.
