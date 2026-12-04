# Performance report (R8.4)

The release-candidate tree measured with the R1 profiling harness, checked against the adopted
budgets, plus the same-session 3D scrub comparison against R5 that R6 deferred to R8. The method
is in [`PROFILING.md`](PROFILING.md); earlier stage checks (R2, R5, R6) are there too.

## Adapters and environment

| | Measured |
|---|---|
| **GPU adapter** | **SwiftShader** (WebGPU adapter info: vendor `google`, architecture `swiftshader`), a software rasteriser running on the CPU. This is the only adapter measured |
| **Hardware adapter** | **None available.** The sandbox and CI have no GPU (decision D7). Measuring one is owner item **D11** in plan §15; how to do it is at the end of this report |
| Browser | Playwright 1.49.1's pinned Chromium 131.0.6778.33, headless, 1600 × 1000 viewport (`playwright.perf.config.ts`) |
| CPU, OS | Intel Xeon @ 2.60 GHz, 2 vCPU, shared sandbox; Linux 6.1 x64 |
| Node (CPU stage) | v20.20.2 |
| Tree | `5bc0537` plus the R8.6/R8.7 documentation and version changes (no code on the measured paths) |
| Date | 2026-12-03 (sandbox clock) |

**Every number below describes SwiftShader.** 3D scenes in particular are seconds per frame here
and say nothing about a hardware GPU. Per plan §11.5 the budgets are regression guards for
SwiftShader, not product targets.

## Full harness run

`corepack pnpm run perf:profile` (CPU stage, then the browser stage, then the summary): 8 + 9
tests passed (the opt-in export-memory test skipped), exit 0, 2026-12-03 08:40–08:45. 30 scrub frames per scene, 5 iterations for CPU
phases. Median / p95 in ms:

| Scene | CPU graph | CPU evaluate | CPU compile | Browser graph | Browser graph (cold, open) | Browser evaluate | Browser compile | Browser 3D | Worker round-trip | Scrub step |
|---|---|---|---|---|---|---|---|---|---|---|
| (a) solids and shapes | 0 / 0 | 0.363 / 3.419 | 0.278 / 0.886 | — | — | 0.3 / 2.6 | 0.3 / 2.5 | — | 58.9 / 69 | 107 / 136 |
| (b) text | 0 / 0 | 0.066 / 0.192 | 0.006 / 0.018 | — | — | 1.9 / 8 | 5.8 / 12.4 | — | 46.7 / 67.5 | 81 / 139 |
| (c) graph, still | 443.6 / 500.9 | 0.184 / 0.232 | 0.076 / 0.134 | 0.1 / 0.3 | 418.3 | 0.3 / 0.4 | 0.1 / 0.4 | — | 61 / 73.7 | 116 / 131 |
| c2 graph, animated | 482.6 / 609.8 | 0.226 / 0.501 | 0.077 / 0.101 | 420.5 / 595.8 | 345.2 | 420.8 / 596 | 0.1 / 2.7 | — | 58.9 / 255.3 | 540 / 735 |
| (d) particles | 0 / 0 | 32.4 / 58.0 | 1.044 / 4.774 | — | — | 2 / 5.5 | 1.3 / 12.1 | — | 40.6 / 69.7 | 66 / 150 |
| (e) 3D, shadows | 0 / 0 | 0.057 / 0.179 | 0.012 / 0.028 | — | — | 0.1 / 0.3 | 0.1 / 0.2 | 1276.7 / 1420.1 | 21.9 / 43.4 | 1351 / 1474 |
| (f) 3D, mixed | 0 / 0 | 4.019 / 7.802 | 0.355 / 0.483 | — | — | 2.4 / 3.9 | 3.1 / 4.7 | 3490.4 / 3747.2 | 49.8 / 73.2 | 3593 / 3858 |
| g effects and matte | 0 / 0 | 0.116 / 0.251 | 0.109 / 0.483 | — | — | 0.2 / 0.6 | 0.2 / 0.7 | — | 55.3 / 62.5 | 106 / 118 |

"CPU evaluate" for (d) is the Node run of the particle simulation; the budgeted figure is the
browser's (below). No console errors and no dropped samples in any scene.

**Idle 3D viewport** (R6.6), 5 s window after the scene is drawn: (e) and (f) each drew once at
start and **0** times while idle; the preview made 0 3D renders and 0 evaluations while idle.

**Export memory** (R7.6) is an opt-in run of many minutes (`MF_PERF_EXPORT_MEMORY=1`) and was
not repeated: no R8 change touches the export runner, the ZIP writer or the worker readback. Its
measured result (60 s 1080p sequence: 2.3 MiB retained when streamed, flat peak) is in
[`R7_RESULTS.md`](R7_RESULTS.md).

## Budgets

| Budget (adopted R1, [`PROFILING.md`](PROFILING.md#frame-budgets-adopted)) | Result | Status |
|---|---|---|
| Scrub step, 2D scenes (a)–(d), p95 ≤ 150 ms | 136, 139, 131, **150** ms. Scene (d)'s p95 across the four HEAD runs of the day: 150, 116, 137, 141 ms | **Met**, (d) at the limit once (see below) |
| Browser evaluate and compile, each, (a)–(d), p95 ≤ 16 ms | worst evaluate 8.0 ms (b); worst compile 12.4 ms (b), 12.1 ms (d) | **Met** |
| Cold graph, scene (c): no regression beyond the noise band | CPU 443.6 ms (R5: 472); cold open 418.3 ms (R5: 440) | **Met** |
| 3D scenes (e), (f): no regression beyond the noise band | same-session comparison below: +6.3 % and +1.2 % on the median of three runs, inside the noise | **Met** |
| Animated graph c2 | no SwiftShader budget (R5); 540 / 735 ms per step, R5 579 / 746 | Known cost (ADR-0021) |
| R5 scene g | 106 / 118 ms (R5: 107 / 114) | in line with (a)–(c) |

**Scene (d) at 150 ms once.** Its p95 is the slowest of 30 keypress-to-frame steps and moves with
the shared machine: R5's own tree, measured alternately in the same half hour, gave 96, 133 and
132 ms, and R4 → R5 recorded 143 → 137 ms. Over the four HEAD runs the p95 is 116–150 ms and the
median 66–84 ms, against 65–79 ms for R5. No R8 change is on the particle path (R8 touched CSS,
dialog, field and font code, and the 3D pose). It is within budget, but it has the least headroom
of any budget on SwiftShader, so it is the first figure to watch.

## Same-session 3D scrub comparison against R5 (deferred from R6)

R6's 3D check compared with R5's recorded run from the previous day, so it could only say "no
regression visible". This one measures both trees in the same session on the same machine,
alternating, so drift on the shared host hits both.

- **R5:** a detached worktree at `47805e9` (R5 sign-off, R6 base), frozen install, its own CPU
  stage run first so it profiles scenes written by its own code. `tests/perf/scenes.ts` is
  unchanged between the trees, and both use Playwright 1.49.1.
- **HEAD:** this tree.
- **Order:** R5, HEAD, R5, HEAD, R5, HEAD, each run building its own app and profiling scenes
  (d), (e) and (f) (`playwright test --config playwright.perf.config.ts -g "profiles
  (d-particles|e-3d-shadows|f-mixed) in the browser"`), 2026-12-03 08:47–09:07. Script and raw
  reports: `/tmp/cmp.sh`, `/tmp/cmp/<tree>-<run>/`, not committed.

Scrub step median / p95, ms:

| Run | (d) R5 | (d) HEAD | (e) R5 | (e) HEAD | (f) R5 | (f) HEAD |
|---|---|---|---|---|---|---|
| 1 | 71 / 96 | 66 / 116 | 1280 / 1374 | 1236 / 1345 | 3408 / 3613 | 3466 / 3693 |
| 2 | 65 / 133 | 84 / 137 | 1304 / 1404 | 1386 / 1506 | 3626 / 4171 | 3669 / 3882 |
| 3 | 79 / 132 | 77 / 141 | 1461 / 1566 | 1597 / 1773 | 4147 / 4517 | 4191 / 4571 |
| **Median of the three medians** | **71** | **77** | **1304** | **1386** | **3626** | **3669** |

| | (d) | (e) 3D | (f) 3D mixed |
|---|---|---|---|
| **Delta, median of medians** | +8.5 % | **+6.3 %** | **+1.2 %** |
| Paired delta per run (HEAD *n* vs R5 *n*) | −7.0, +29.2, −2.5 % | −3.4, +6.3, +9.3 % | +1.7, +1.2, +1.1 % |
| Bracketed delta (HEAD *n* vs the mean of R5 *n* and R5 *n*+1) | −2.9, +16.7 % | **−4.3, +0.3 %** | **−1.5, −5.6 %** |
| **Noise band**: spread of one tree's three medians (max / min − 1) | R5 21.5 %, HEAD 27.3 % | R5 14.1 %, HEAD 29.2 % | R5 21.7 %, HEAD 20.9 % |
| 3D render phase, median of medians | — | R5 1239, HEAD 1318.6 ms | R5 3521.4, HEAD 3560.6 ms |

**Reading it.** The host slowed steadily during the session: both trees' third runs are 15–20 %
slower than their first. A HEAD run always comes after its R5 partner, so the plain paired delta
carries part of that drift against HEAD. The bracketed delta compares each HEAD run with the R5
runs on either side and removes a linear drift: **−4.3 % and +0.3 % for (e), −1.5 % and −5.6 % for
(f)**. Every way of pairing gives a delta far smaller than one tree's own run-to-run spread
(14–29 %) and far below the plan's blocking threshold (a median regression over 25 %, reproduced
in two runs). **No 3D regression from R5 to the release candidate.** The R6–R8 additions on this
path (one sRGB encode per 3D layer, model and animation support that the reference scenes do not
use, the pose in the scene hash) cost nothing that this harness can resolve on SwiftShader.

## What R8 adds to per-frame cost

- **R8.8 animation:** a model with a clip is posed per frame (`animation.ts`, a pure function of
  the frame) and the pose is part of the scene hash (BUG-60), so an animated model redraws on
  every frame and a still one does not. The reference scenes have no model, so the tables above do
  not include it; the 3D cache behaviour is covered by the R8.8 tests and GPU goldens in
  [`R8_RESULTS.md`](R8_RESULTS.md).
- **R8.3 font fallback:** only a text layer whose face is missing takes the fallback path. Scene
  (b) uses bundled faces; its compile (5.8 / 12.4 ms) is in line with R5's worst compile (11.4 ms).
- **R8.1 and R8.2** are CSS, markup and input handling, off the frame path.

## Owner item D11: a hardware adapter

The plan sets hardware targets "when a hardware adapter is measured". None could be measured
here. To record one (full walkthrough, from cloning onwards:
[`SETUP_AND_GPU_PERFORMANCE_GUIDE.md`](../SETUP_AND_GPU_PERFORMANCE_GUIDE.md), Part B):

1. On a desktop with a hardware WebGPU adapter, check out this tree and run
   `corepack pnpm install --frozen-lockfile`.
2. Run `corepack pnpm run perf:profile:hardware -- --chrome --headed`, twice. It drops the
   SwiftShader flags, uses the installed Chrome with a window, and **fails if WebGPU hands the page a
   software adapter**, so a silent SwiftShader fallback cannot be recorded as hardware.
   `summary.json` and the printed table name the adapter.
3. Add both tables here under a heading naming the GPU, driver, browser and OS, and set hardware
   targets from them.
