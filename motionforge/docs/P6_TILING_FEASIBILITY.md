# P6 — High-Resolution / Tiling Feasibility

**Status: VERIFIED — tiling works, and the limit that forces it is real.**
**Scope: feasibility probe only. No export pipeline, no tile scheduler.**

---

## The question

Can MotionForge render a frame larger than a single texture may be, by rendering
tiles one at a time and reading each back — **without ever allocating a
full-size oversized frame?**

This matters because `IR_LIMITS.maxDimension` is 8192 and the measured device
limit is also 8192. A 10000×1000 frame is therefore impossible in one texture
but perfectly reasonable as output. The brief requires the memory, boundary and
cleanup questions to be answered with real measurements before the design is
committed to.

---

## Environment

| Item | Value |
|---|---|
| Device | `google` / `swiftshader` (software) |
| `maxTextureDimension2D` | **8192** |
| `maxBufferSize` | 268435456 (256 MiB) |
| Target frame | 10000 × 1000 |
| Tile size | 2048 × 2048 |
| Format | `rgba8unorm` (render plan vocabulary) → `bgra8unorm` swap chain |
| Measured | 2026-10-31 |

---

## Results

| Measurement | Value |
|---|---|
| `deviceLimit` | **8192** |
| Target | 10000 × 1000 (wider than the limit) |
| Tiles | 5 × 1 = **5 tiles** |
| Bytes per tile | 16,777,216 (16.8 MB) |
| Bytes for a full frame | 40,000,000 (40 MB) |
| **Peak bytes observed while tiling** | **16,385,024 (16.4 MB)** |
| Oversized single allocation | **rejected**, with a precise diagnostic |
| Seam samples matching single-pass reference | **3 / 3** |
| Resources released | **true** |
| Total wall time | 105.9 ms |
| Per tile | 17.7 ms |

### Peak memory is the headline

**16.4 MB observed against 40 MB for a full frame.** The working set is one tile
plus its readback buffer, and it does *not* grow with the number of tiles. That
is the property the whole approach depends on, and it is measured rather than
asserted.

### The limit is real, not assumed

```
Texture size ([Extent3D width:8193, height:64, depthOrArrayLayers:1]) exceeded
maximum texture size ([Extent3D width:8192, height:8192, depthOrArrayLayers:256]).
```

Without this negative control the exercise would be theatre: if a full-frame
texture had silently succeeded, tiling would not have been necessary in the
first place and every other number here would be measuring nothing.

### Boundaries stitch

Tile seams were checked against a single-pass reference render at the same size.
The probe geometry is a horizontal band deliberately positioned across the
`y = tileHeight` boundary, so a dropped or duplicated row appears as a
disagreeing sample rather than as invisible blank space. All three sampled rows
matched exactly (`tiled == single`).

---

## What was done

`apps/motionforge/gpu-fixtures/p6-fixture.ts`, driven by
`tests/gpu/p6-tiling.spec.ts` (5 tests):

1. Attempt an oversized texture and confirm the device rejects it.
2. Plan the grid: `ceil(10000 / 2048) × ceil(1000 / 2048)` = 5 × 1.
3. For each tile: allocate a tile-sized texture and readback buffer, execute the
   same geometry offset into composition space, copy out, `mapAsync`, release
   both, and record the tracker peak.
4. Render a single-pass reference at tile size and compare seam rows.
5. Dispose the executor and device; assert zero live resources.

---

## Architecture implications

**Tiling is viable as a design.** The memory argument holds: peak tracks the
tile, not the frame. The boundary argument holds with an offset-by-draw design.

**But the probe also shows what a production system still needs**, and none of
it exists yet:

- **Overlap and future effects.** The probe has no blur, glow, shadow or
  any effect with a kernel wider than one pixel. A separable blur with radius
  `r` needs `r` pixels of overlap between adjacent tiles, and the tile rect must
  be expanded by the maximum effect reach. That is a real increase in both
  complexity and cost, and it is **not** measured here.
- **Intermediate buffers.** Multi-pass composition on a tiled basis needs
  per-tile intermediate targets, so peak memory is
  `tileBytes × (intermediates + 1)` rather than `tileBytes`.
- **Readback throughput.** Tiling currently pays one `mapAsync` per tile. The
  measured 318 ms first-readback in P3 suggests the first map is expensive and
  subsequent ones are cheaper, so a production path should batch or pipeline
  readbacks instead of serialising them. Not measured here.
- **Memory pressure.** A larger tile (say 4096²) quadruples the working set. The
  plan should pick tile size from a byte budget rather than a fixed constant.

**Recommendation:** the tiling approach is sound and should be adopted for
export, with three additions before it is trusted: effect-reach-aware overlap,
a byte-budget-derived tile size, and pipelined readback. All three belong to the
export stage, not to Stage 2.

---

## Verified / failed / unverified / deferred / recommendation

- **Verified result:** a frame wider than the device texture limit renders
  correctly by tiling; peak memory is proportional to one tile (16.4 MB observed
  vs 40 MB full frame); boundaries stitch; all allocations are released.
- **Verified result:** the device limit is real — an oversized allocation is
  rejected with a precise validation message.
- **Failed experiment:** none. The first run reported
  `peakBytesObserved: 5`, which exposed a genuine defect in `ResourceTracker`
  (`peakAlive` counted entries, not bytes). Fixed, with `peakCount` added
  separately.
- **Unverified assumption:** behaviour with effects that need tile overlap
  (blur, glow, drop shadow). The probe's geometry has no kernel reach.
- **Unverified assumption:** readback throughput at scale. Five tiles were
  measured serially on a software rasteriser; this says nothing about a real GPU
  under a full export workload.
- **Unverified assumption:** multi-pass tiled composition and its intermediate
  buffer cost.
- **Deferred work:** tile overlap and effect reach; intermediate buffers;
  pipelined readback; byte-budget tile sizing; 2D grids with uneven edge tiles
  (the probe's single row means the bottom-edge case is exercised once, at
  height 1000 in a 2048 tile).
- **Deferred work:** the production export tiling system itself. The brief
  forbids building it in Stage 2, and none was built.
- **Architecture recommendation:** adopt tiling for export behind a
  `@mf/export`-owned tile planner, keeping the per-tile execute path identical to
  the preview path (`createPlanExecutor`), so tiled output cannot drift from what
  the user saw in the viewport.

---

## Repro

```bash
npx vite --config apps/motionforge/vite.config.ts --port 5199 --strictPort
npx playwright test --config playwright.gpu.config.ts tests/gpu/p6-tiling.spec.ts
```

Expected: `5 passed`.

Ad-hoc: `await window.__p6Fixture.run(10000, 1000, 2048)`

---

## Honest limitations

- One software-rasteriser backend; no performance claims.
- One row of tiles (5×1). The 2D grid code path is exercised, but a tall frame
  with a partial bottom row is not.
- No effects, so no overlap requirement was tested.
- Timings are indicative only and are recorded, not asserted.
