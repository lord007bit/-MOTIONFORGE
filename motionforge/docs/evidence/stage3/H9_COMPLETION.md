# H-9 — antialiasing correction and invalid-probe retraction

Completed 2026-11-03. Scope: the production 2D compositor, its vector/triangle coverage, analytic fills/masks, preview and export. This does not retrofit antialiasing into the separate Three-rendered scene texture or promise bit-identical output on untested hardware.

## Why the earlier “environment blocked” diagnosis was wrong

The earlier P57 probe used fragment-frequency `discard`. Ordinary MSAA does not turn a shader predicate into per-sample geometry: rejecting a fragment rejects its samples. Two colours in that probe did **not** establish broken resolve hardware. The claim that hardware-backed WebGPU was required to make progress is retracted.

The corrected native probe (`msaa-capability.spec.ts`) reports:

- Actual triangle edge: red channels **[0,64,128,192,255]**.
- Fragment-frequency discard: **[0,255]**.
- Explicit sample-frequency predicate: **[0,128,255]**.
- **No validation error.** A separate position probe measured the four expected sample locations.

Raw: `h9-new-probe.log`, `h9-position.log`.

## What ships

- Device initialisation validates four-sample attachment/texture-binding support for rgba8unorm, bgra8unorm and rgba16float. Failure is surfaced, not silently downgraded to aliased output.
- Raster and image pipelines use four-sample targets. Flat geometry is evaluated using canonical full-frame triangle coordinates and sample masks; a bounding quad avoids viewport-clipping differences between full and tiled draws. The top-left edge convention prevents double-blending shared triangle edges.
- Analytic curved fills and masks evaluate four coverage locations explicitly. A shader discard is not mistaken for coverage.
- Resolve is explicit shader arithmetic. Byte-storing attachments are decoded, averaged in **linear light**, then encoded once. Linear intermediates are averaged directly. This also avoids implementation-specific fixed-function UNORM averaging (the native probe returned 192 at three-quarter coverage, rather than the nearest arithmetic byte 191).
- A polygon containment cancellation at subpixel edges was removed by using edge intersections instead of an atan2/cos wedge test.
- CPU reference coverage independently inverse-maps the same specified sample locations. The default composition oracle remains Float64. GPU comparisons explicitly request an **IEEE binary16 attachment-storage model** at pass boundaries; this models the actual rgba16float storage contract, not a larger pixel tolerance. Its tie-to-even/subnormal/overflow arithmetic has separate tests. Existing blur precision and stroke-geometry exclusions are not widened.
- Stage-2 reference renderer version is 1.1.0; its coverage golden PNGs were regenerated for the changed coverage/resolve contract. **Particle CPU state snapshots and zero position tolerance are unchanged.**

## Measured production executor coverage

64×64 fixture. All four cases match their independent reference at **max channel delta 0 / differing pixels 0**:

| Case | Exact RGBA counts |
|---|---|
| 45° solid, white over black | black 3676; white 364; [188,188,188,255] 28; [225,225,225,255] 28 |
| Ellipse, 17.75° | background [13,13,15,255] 3458; white 570; grey138 20; grey188 30; grey225 18 |
| Polygon, 17.75° | background 3458; white 581; grey138 19; grey188 21; grey225 17 |
| Closed path, 17.75° | background 3441; white 594; grey138 8; grey188 48; grey225 5 |

These are exact comparisons for the stated fixtures, not a claim that every arbitrary geometry and every GPU has identical rounding. The old comparison fixture used a nonexistent `rotation` field. It now uses `rotationDeg` and asserts that its evaluated matrix actually rotates the node; restoring the typo makes the alpha-compositing comparison fail. The corrected 8-test reference suite passes. The new AA fixture also prints the evaluated transform.

## Real user/export acceptance

`stage3-final.spec.ts` creates a rectangle through **Add layer**, sets **Rotation = 17.75°**, exports a PNG through **Export media**, downloads and decodes it.

1920×1080 PNG, exact counts:
- background [13,13,15,255]: **2,063,874**
- interior [217,115,51,255]: **9,473**
- intermediate [159,84,38,255]: **183**
- intermediate [117,60,28,255]: **34**
- intermediate [191,101,45,255]: **36**

Total: 2,073,600 pixels. Disabling four-sample coverage makes the UI export assertion fail. No tolerance or timeout was increased.

## Tiling and resource accounting

Initial native-triangle MSAA exposed tile clipping differences. Canonical sample-mask coverage fixes the geometry/viewport dependence; changing the tolerance was not an option.

Final 1080p / 12 tiles: **mean error 0, worst seam error 0, differing pixels 0, uncovered pixels 0** against the full-frame GPU reference. The 4K tiled tests also pass. The independent colour comparison remains under its unchanged thresholds: 3 differing edge pixels, 0 differing flat pixels in the 512×512 case.

Four samples are not free. An rgba8 target needs 16 B/pixel of MSAA storage plus 4 B resolve plus readback (4 B/pixel before row padding): **24 B/pixel working set**, not the old 8 B assumption. The memory report now explicitly compares like-for-like full and tiled AA working sets and retains the raw RGBA frame byte count; no pixel criterion changed.

Measured 1080p tiling peak: **6,307,840 B**; corresponding full-frame AA working-set estimate **49,766,400 B**, ratio **0.1267489712**. A single RGBA frame is **8,294,400 B** and is reported separately. Post-tiling live count is **3 fixed resources**, with per-tile targets released. Pool records include sample count in the key/bytes, evict obsolete MSAA scratch sizes, and support idle trimming after readback. This is not a universal bound on every intermediate, image, shadow or staging allocation.

## Failure evidence and final verification

- Replacing four sample locations with the centre makes **all 4 new GPU coverage tests fail** and the real PNG test fail. Restored implementation passes.
- Full GPU suite: **85 actual passes + 6 expected H-12 failures** (runner prints 91 successful expectations).
- Full verify: **1462 tests / 80 files**, typecheck, layer lint and production build pass.
- Final browser validation in two clean batches, workers=1: **90 + 71 = 161 passes**. A prior whole-suite run had a Media-click timeout; the unchanged persistence file passed on recheck, and both complete final batches pass without increasing timeouts.
- Raw mutation/final logs are preserved beside this file; earlier failed whole-suite runs are retained rather than erased.

## Remaining limits

No hardware performance claim; this is SwiftShader correctness evidence. Four-sample coverage is finite sampling, not exact area integration. Native image texture interpolation and separate 3D scene rasterisation are not a promise of universal cross-device pixel identity. Existing CPU reference stroke-cap and blur precision qualifications remain explicit. Capability failure reports unavailability rather than offering an unverified fallback.
