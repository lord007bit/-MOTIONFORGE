# Profiling harness and R1 performance baseline

Renovation stage R1.7 (plan §11). This file covers what the harness measures, how to run it, the R1 baseline and the
provisional budgets. **Every number here was measured on SwiftShader, a CPU rasteriser, on a shared 2-vCPU sandbox.**
These numbers describe this harness on this machine. They are not hardware GPU performance.

## Running it

```sh
cd motionforge
corepack pnpm run perf:profile
```

The command runs three steps. Output goes to `test-results/perf/` (ignored by git):

1. **CPU stage**: `vitest --config vitest.perf.config.ts tests/perf/profile-scenes.test.ts`.
   - Builds the reference scenes (`tests/perf/scenes.ts`) and validates each one with the shipping document validator.
   - Times graph execution, `evaluateFrame` and `compileFrame` in Node at 10 frames × `MF_PERF_ITERATIONS` passes (default 5).
   - Writes `cpu/<scene>.json`, plus `scenes/<scene>.json` for the browser stage.
2. **Browser stage**: `playwright test --config playwright.perf.config.ts`.
   - Uses the production build, served by `vite preview` on port 4175, with SwiftShader WebGPU.
   - For each scene: seed it into IndexedDB, open it with `?mfprofile=1`, wait until frame 0 is drawn, then scrub
     `MF_PERF_SCRUB_FRAMES` frames (default 30) with the keyboard. After each key press it waits until the canvas
     reports that exact frame drawn.
   - Writes `browser/<scene>.json`: per-phase median, p95, min and max, warm-up (cold) samples, step latency,
     WebGPU adapter info and console errors.
3. **Summary**: `node tools/perf/summarise.mjs` writes `summary.json` and prints the Markdown table used below.

The older `corepack pnpm run perf` (Stage 3 CPU micro-benchmarks, `tests/perf/measure.test.ts`) still works. It
selected the wrong files before R1 (see "Defects found" below). It now writes to `test-results/perf/legacy/` unless
`MF_CAPTURE_EVIDENCE=1` is set.

## Instrumentation (opt-in)

`apps/motionforge/src/platform/profiling.ts` is **off by default**. When it is off, `profileSpan(name, fn)` is just
`fn()`, no `performance` entries are created, and no global hook exists. Unit tests in `tests/unit/profiling.test.ts`
cover this.

To turn it on, use the URL `?mfprofile=1` or set `localStorage['mf.profile'] = '1'`. Spans then appear as `mf:<phase>` in
the Chrome Performance panel's *Timings* track, and the harness reads them through `window.__mfProfile.drain()`.

| Phase | Where | Covers |
|---|---|---|
| `evaluate` | `renderer/PreviewLoop.ts` | `evaluateFrame`, including the second evaluation after a 3D render |
| `graph` | `renderer/PreviewLoop.ts` | `evaluateGraphPixels` (CPU node-graph execution, cached by signature) |
| `compile` | `renderer/PreviewLoop.ts` | `compileFrame` → render plan |
| `render3d` | `renderer/PreviewLoop.ts` | three.js render and readback, from request to resolution |
| `worker-roundtrip` | `renderer/PreviewLoop.ts` | From posting the plan to the worker until the `rendered` message for that signature. Covers GPU execute, present and queueing |
| `export-rasterise` | `app/export-runtime.ts` | compile, worker rasterise and readback for one export frame |

**Not yet instrumented (gaps against plan §11.1):**
- GPU execute on its own (needs `timestamp-query` inside the worker; R5 perf work).
- Structured-clone size per frame.
- Encode and mux (R7, with MP4).

Plan §11.4 also asks for dropped preview frames during *playback*. The harness measures scrubbing, where every frame is
waited for, so no frames are dropped. Playback measurement is an R4 item, because it depends on the transport rework.

## Reference scenes

| Id | Plan §11.2 | Contents |
|---|---|---|
| `a-solids-shapes` | (a) | 10 solids + 10 shapes (ellipse, hexagon), each with animated position, rotation and opacity |
| `b-text` | (b) | 3 text layers, each with a kinetic preset (rise, wave, scale-in) and a keyframed move |
| `c-graph` | (c) | one 1280×720 shape whose pixels come from a 6-node graph: noise → blur → levels → hue/sat → directional blur → output |
| `d-particles` | (d) | one emitter at its 2 000-particle capacity (rate 1 200/s, burst 400) |
| `e-3d-shadows` | (e) | one 3D layer with 6 primitives, directional and spot lights, shadows on |
| `f-mixed` | (f) | background solid, 3D backdrop, animated card, title and subtitle, particles |
| (g) 60 s 1080p export | (g) | **Not built in R1.** It is an export-throughput run and lands with R7 (MP4/ZIP), when `export-rasterise` and encode timing are reported per job |

## R1 baseline (2026-11-30)

- **CPU:** Intel Xeon @ 2.60 GHz, 2 vCPU, Linux 6.1, Node v20.20.2, shared sandbox.
- **Browser:** Chromium 131 headless (Playwright 1.49.1).
- **WebGPU adapter:** `vendor: google, architecture: swiftshader`.
- **Source:** git `5ec10bc` plus the uncommitted R1 working tree.

Values are **median / p95 in ms**. "Browser graph (cold)" is the one graph execution that happens when the project opens.

| Scene | CPU graph | CPU evaluate | CPU compile | Browser graph | Browser graph (cold) | Browser evaluate | Browser compile | Browser 3D | Worker round-trip | Scrub step |
|---|---|---|---|---|---|---|---|---|---|---|
| a-solids-shapes | 0.005 / 0.009 | 0.402 / 1.935 | 0.324 / 2.141 | 0 / 0.1 | 0 / 0 | 0.4 / 1.3 | 0.3 / 8.4 | — | 9.9 / 24.7 | 49 / 70 |
| b-text | 0.003 / 0.004 | 0.067 / 0.183 | 0.005 / 0.009 | 0 / 0.1 | 0.7 / 0.7 | 0.6 / 7.1 | 4.2 / 13.2 | — | 29.5 / 116.7 | 60 / 145 |
| c-graph | 418.852 / 476.508 | 0.198 / 0.284 | 0.383 / 0.574 | 0.2 / 0.5 | 544.8 / 544.8 | 0.1 / 0.2 | 0.4 / 0.6 | — | 4.9 / 12.9 | 18 / 34 |
| d-particles | 0.005 / 0.016 | 36.027 / 80.051 | 1.634 / 5.462 | 0 / 0.1 | 0 / 0 | 2.8 / 12.4 | 4.5 / 12 | — | 20.3 / 65.3 | 50 / 90 |
| e-3d-shadows | 0.001 / 0.002 | 0.094 / 0.482 | 0.019 / 0.039 | 0 / 0.1 | 0.1 / 0.1 | 0.1 / 0.3 | 0.1 / 0.3 | 1481.3 / 1571 | 26.3 / 42.9 | 1550 / 1620 |
| f-mixed | 0.003 / 0.005 | 4.565 / 8.306 | 0.249 / 0.474 | 0 / 0.1 | 0 / 0 | 1.3 / 3.9 | 3.5 / 20.9 | 3631.3 / 4900.2 | 53.4 / 81.6 | 3731 / 3975 |

### Reading the numbers

- **3D dominates on SwiftShader.** About 1.5 s per frame for scene (e) and 3.6 s for (f), all of it in `render3d`
  (three.js at 1920×1080 with shadow maps, rasterised on the CPU). This number says nothing about a hardware GPU. It
  does show that 3D preview on a GPU-less machine is not interactive.
- **Cold graph execution is expensive.** The 6-node graph at 1280×720 takes about 420 ms in Node and 545 ms in the
  browser. It is paid on open and on every graph edit. Scrubbing is cheap only because the graph has no time input
  (GAP-06) and is cached by signature. An animated graph (R5) would pay this cost on every frame. This is the
  measurement plan §6 asks for before any GPU graph-path decision.
- **CPU vs browser particle numbers differ by design.** The CPU stage evaluates frames 0, 30, …, 270 from scratch, so
  each evaluation re-simulates from frame 0 (about 36 ms median). The browser scrubs consecutive frames and reuses
  simulation state (about 3 ms).
- **Text in the CPU stage draws nothing.** Node has no loaded fonts, so text is reported as skipped ("shaped to no
  glyphs"). Text cost is measured by the browser stage only. 3D likewise has no renderer in the CPU stage.
- **Timer resolution.** Chromium coarsens `performance.now()` to about 0.1 ms without cross-origin isolation, so
  browser phases under 0.1 ms read as 0.
- **Peak JS heap** is recorded, but Chromium buckets `performance.memory` unless started with
  `--enable-precise-memory-info`, so treat it as indicative only.
- **Run-to-run variation.** Two full runs on this machine an hour apart gave scrub-step medians within ±3 ms for scenes
  (a), (c) and (d). Worker round-trip p95 varied by up to 2×, because the machine is shared.

## Frame budgets (adopted)

**Adopted 2026-11-30** (owner delegation), unchanged from the provisional values proposed in R1. These come from the R1
baseline above. Per plan §11.5, they are **regression guards for SwiftShader CI**, not product
targets. Hardware targets are set in R8, when a hardware adapter is measured (D7: none is available today).

| Budget | Applies to | Value |
|---|---|---|
| Scrub step, 2D scenes (a)–(d) | SwiftShader | p95 ≤ **150 ms** |
| Browser `evaluate` and browser `compile`, each, 2D scenes (a)–(d) | SwiftShader and hardware | p95 ≤ **16 ms** each (R1 worst case: compile p95 13.2 ms in scene b) |
| Cold graph execution, scene (c) | any | No regression beyond the noise band. A target is set in R5 together with the graph time input |
| 3D scenes (e), (f) | SwiftShader | No regression beyond the noise band. No absolute budget until a hardware adapter is measured |
| **Noise band** | all | A median regression over **25 %**, reproduced in two runs, blocks stage acceptance (plan §11.5) |

## R2 check against the budgets

Same harness and machine (`corepack pnpm run perf:profile`), after all R2 changes. Scrub step median / p95 in ms:

| Scene | R1 | R2 | Note |
|---|---|---|---|
| (a) | 49 / 70 | 55 / 81 | +12 % median, inside the noise band |
| (b) | 60 / 145 | 35 / 68 | |
| (c) | 18 / 34 | 14 / 34 | CPU graph median 419 → 345; cold open 545 → 406 |
| (d) | 50 / 90 | 36 / 62 | |
| (e) 3D | 1550 / 1620 | 870 / 958 | |
| (f) 3D | 3731 / 3975 | 2039 / 2204 | |

Worst browser `evaluate` p95 is 8.2 ms and worst `compile` p95 is 11 ms. **All budgets met.** New R2 per-frame costs
outside the scrub path: hashing a 1080p image for the texture content key costs 5.5–6.3 ms the first time and about
0.0015 ms after that (memoised). The BT.709 I420 export conversion costs about 10.5 ms per 1080p frame, against
roughly 600 ms per exported frame on SwiftShader. Details: [`R2_RESULTS.md`](R2_RESULTS.md).

## Defects found while building the harness

- **`corepack pnpm run perf` ran nothing.** `vitest.perf.config.ts` used `mergeConfig`, which *concatenates*
  `include`/`exclude`. The base config's `tests/perf/**` exclusion therefore stayed in force and Vitest reported "No test
  files found". `vitest.evidence.config.ts` had the same problem in the other direction: it ran the whole unit suite
  plus the evidence tests. **Fixed in R1:** both configs now replace the globs after the merge. This is a test-config
  change only; product code is unchanged.

## Tools

- Chrome DevTools Performance panel: with `?mfprofile=1`, phases appear under *Timings*.
- WebGPU Inspector (MIT, github.com/brendan-duncan/webgpu_inspector) as a developer extension. It is not shipped and
  not a dependency (plan §12).
