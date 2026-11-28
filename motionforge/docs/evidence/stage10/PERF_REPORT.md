# Stage 10 — performance report

Raw measurements: `perf-raw.json` in this directory. All numbers below come from that file; none
are estimated.

## Environment — read this before the numbers

| | |
| --- | --- |
| Browser | Chrome 131.0.6778.33 (Playwright-bundled Chromium) |
| Mode | headless |
| GPU implementation | **SwiftShader (software Vulkan)** |
| Architecture reported by the browser | `Mozilla/5.0 (Windows NT 10.0; Win64; x64) … Chrome/131.0.6778.33` |
| `hardwareConcurrency` | 2 |
| `devicePixelRatio` | 1 |
| three.js | 0.187.0, `WebGPURenderer` |
| Resolution measured | 1280 × 720 |
| Frames per timing series | 60 (render/readback), 120 (graph update) |

**These are not hardware GPU timings.** SwiftShader is a CPU rasteriser emulating Vulkan. The brief
forbids presenting it as physical GPU performance and this report does not. What the numbers are
good for:

- **Relative cost** between operations (draw vs readback vs graph update) — the ratio is
  informative even when both sides are inflated.
- **Growth curves** as object count rises — the shape of the curve is architecture, not silicon.
- **Cache behaviour** — hit rates are implementation facts, not hardware facts.

What they are **not** good for: any claim of the form "this achieves 60 fps", or any absolute frame
budget on real hardware. No such claim appears in this document.

## Scene-graph update cost

Time to run `buildOrUpdate` on an unchanged scene, over 120 iterations after a warm frame. This is
pure JavaScript with no GPU involvement, so it is the one series where the software renderer is
irrelevant to the measurement.

| Objects | p50 | p95 | p99 | max |
| --- | --- | --- | --- | --- |
| 1 | 0 ms | 0.1 ms | 0.2 ms | 0.5 ms |
| 10 | 0.1 ms | 0.2 ms | 0.4 ms | 0.4 ms |
| 50 | 0.3 ms | 0.5 ms | 0.9 ms | 0.9 ms |
| 100 | 0.5 ms | 0.8 ms | 1 ms | 1.4 ms |
| 200 | 0.8 ms | 1.6 ms | 2.2 ms | 2.7 ms |
| 512 | 2.4 ms | 2.9 ms | 3.5 ms | 3.7 ms |

Linear in object count at roughly 5 µs per object. At the document limit of 512 objects the update
costs 2.4 ms p50 — under a 60 fps budget (16.7 ms) with room for the draw. The cache is doing the
work here: without it, every frame would rebuild 512 geometries.

The p99/p50 ratio stays near 1.5 even at 512 objects, which is what a cache-hit path should look
like — a large p99 tail here would mean the cache was thrashing.

## Cache effectiveness

Steady state after a warm frame, 100-object scene, identical IR each frame:

| Cache | Hits | Misses | Hit rate |
| --- | --- | --- | --- |
| Geometry | 97 | 3 | 97% |
| Material | 96 | 4 | 96% |

Three primitive kinds and four roughness values across 100 objects: 3 geometry misses and 4
material misses is exactly the distinct-key count, so the key is doing its job — one geometry per
distinct shape, one material per distinct parameter set, and no spurious misses from float
formatting or key ordering.

## Render and readback, at 1280 × 720

60 frames, one 100-object scene.

| Phase | p50 | p95 | p99 | max |
| --- | --- | --- | --- | --- |
| Draw only | 0.8 ms | 3.3 ms | 73.9 ms | 73.9 ms |
| **Readback (3D→2D handoff)** | **101.7 ms** | 117.8 ms | 166.6 ms | 166.6 ms |
| Total | 102.6 ms | 118.6 ms | 240.5 ms | 240.5 ms |

### The readback number is the finding

Readback is **127× the cost of the draw** at p50. This is the most important measurement in this
report and it has a direct architectural consequence.

A CPU readback is a GPU→CPU copy plus a `mapAsync` — a full round trip through system memory. On
SwiftShader that is catastrophically slow because there is no real DMA path. On real hardware it
would be faster but would still be the dominant cost, because it is the one step that leaves the
GPU.

This matters because the 3D→2D compositing route implemented here takes the rendered 3D texture,
reads it back to CPU pixels, and feeds those into the existing image path. That route is
**correct** — it composites with alpha, masks, blends and layer ordering, and it is what the tests
prove — but it cannot be the shipping fast path at 1080p60.

**This is not a defect discovered late; it is the constraint ADR-0005 already identified.**
ADR-0005 accepts direct device/target sharing (P3a), which keeps the 3D result on the GPU and
composites it there, avoiding readback entirely. The CPU-readback path implemented in this stage is
the *correctness* path and the *fallback* path. Stated plainly:

- **What is proven:** 3D renders correctly; the rendered result composites as an image with
  correct alpha, masks, blends and ordering; the composition is deterministic.
- **What is not proven:** a 1080p60 end-to-end frame rate on real hardware. The readback cost
  measured here makes it implausible on the CPU path, and no hardware measurement was taken to
  support a claim either way.

The report does not claim otherwise.

## Draw calls and geometry

| Objects | Graph update p50 | Draw calls |
| --- | --- | --- |
| 1 | 0 ms | 1 |
| 50 | 0.3 ms | 50 |
| 100 | 0.5 ms | 100 |
| 200 | 1.2 ms | 191 |
| 512 | 2.5 ms | 358 |

One draw call per visible object up to 100, then fewer than one per object at 200 and 512 because
objects fall outside the camera frustum and three culls them. The sublinear tail is frustum
culling working, not a measurement error.

## What was not measured

Honest list, so the gaps are visible rather than inferred:

- **No hardware GPU timings.** No machine with a discrete or integrated GPU was available. Every
  timing here is SwiftShader.
- **No 1080p series.** Measured at 720p only. A 1080p readback would scale with pixel count and is
  the case that matters for the shipping fast path; it is not claimed.
- **No shadow-cost series.** Shadows were verified functionally (the lighting study's shadow probe
  is measurably darker than its lit probe) but the shadow map's cost was not isolated.
- **No 2× DPR series.** The golden fixtures run at `devicePixelRatio` 1. A 2× run doubles both
  target dimensions; the DPR path is exercised functionally in the viewport (`canvas.width =
  rect.width * dpr`) but not timed.
- **No long-run leak test.** 60 frames is enough for steady-state latency, not enough to detect a
  slow resource leak. Disposal is tested functionally instead (see `scene3d-graph.test.ts`).

## Reproducing

```bash
npx playwright test tests/gpu/scene3d-golden.spec.ts --config playwright.gpu.config.ts
# then, for the numbers in this report:
#   open /gpu-fixtures/stage10-perf.html and call window.__stage10Perf.measure()
```

The golden suite prints its environment block on every run so the measurements can be tied to the
browser that produced them.
