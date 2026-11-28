> Historical snapshot; not current release acceptance. See [current Stage 12 status](../stage12/STAGE12_IMPLEMENTATION_REPORT.md).

# Stage 2 Closure Report

**Status: Stage 2 is CLOSED.** The outstanding CPU-reference requirement is
satisfied by an independent implementation that passes its independence,
determinism and correctness tests, and agrees with the GPU renderer exactly on
the supported subset.

This report closes the one requirement that was left open when Stage 2 was first
declared complete. Nothing previously verified was downgraded.

---

## 1. What was outstanding

Stage 2 shipped with a documented gap: there was no independent way to say what a
frame *should* look like. The GPU tests read back real pixels, but they compared
those pixels against values measured from the same renderer. That proves the
renderer is stable, not that it is correct.

Flag F blocked the work because the renderer split was an owner decision.
**The owner approved it on 2026-10-31** (ADR-0002), which unblocked this work.

## 2. The CPU reference implementation

`@mf/render-ref` (`packages/engine/render-ref/`) is a second, independent
implementation of the rendering contract, written against the immutable IR and
the mathematical specification.

| Property | How it is achieved |
|---|---|
| Independent of the GPU | Imports only `@mf/ir`. No `@mf/gpu` edge, no device, no context. Enforced by dependency-cruiser and asserted by unit test. |
| Different algorithm | The GPU rasterises two triangles per quad. The reference **inverse-maps every pixel centre** into the node's local space and tests the rect interval. Same coverage, different route — so the GPU's triangle logic is not reproduced along with its bugs. |
| Deterministic | Pure function of the `EvaluatedFrame`. No clock, no randomness, no I/O, no floating-point length dependence. |
| Not `render-soft` | A separate concept, deliberately unimplemented as a fallback. See §6. |
| Outside the user bundle | Not imported by `apps/motionforge/src/`. Verified: 0 occurrences in `dist/assets/index-*.js`. |

### Supported subset

Implemented and documented in `packages/engine/render-ref/src/subset.ts`:

**Supported:** `solid-rect`; arbitrary affine Mat3 transforms (translate, rotate,
scale, composed); opacity; solid paint; painter order; background clear; alpha
compositing.

**Explicitly unsupported and reported per node:** antialiasing, text/images/
shapes/effects (not expressible in the current IR), multi-pass effects, 3D.

Unsupported nodes are recorded in `RefImage.unsupported` rather than silently
skipped, so a comparison test fails loudly instead of comparing against a blank
region.

### Colour and alpha semantics, stated exactly

The reference implements the **documented contract**, which is:

- IR carries linear premultiplied RGBA.
- Surface format `bgra8unorm`/`rgba8unorm` stores values verbatim with no
  automatic sRGB encoding, so encoding is explicit.
- Clear: sRGB-encode, write verbatim.
- Fragment: `linearToSrgb(straightRGB) * alpha`, alpha straight.
- Blend: `src = one`, `dst = one-minus-src-alpha`.

## 3. Independence verification

| Check | Result |
|---|---|
| No `@mf/gpu` import in `raster.ts` / `subset.ts` (comments stripped before matching) | Pass |
| `package.json` dependencies are exactly `["@mf/ir"]` | Pass |
| No `requestDevice` / `GPUDevice` / `getContext` / `navigator.gpu` in the renderer module | Pass |
| Runs headless in Node with no device present | Pass |
| No `Date.now` / `performance.now` / `Math.random` / `setTimeout` in the renderer | Pass |
| dependency-cruiser rules `render-ref-independent-of-gpu`, `render-ref-no-device-apis`, `reference-is-not-app-code` | Pass (0 violations, 100 modules) |
| Absent from the production bundle | Pass (0 occurrences) |

The PNG-encoding helper was split into `png.ts` specifically so `raster.ts`
contains no DOM access at all. A 2D canvas used to encode bytes is not a
rendering device, but keeping it out of the renderer module makes the
independence property checkable by inspection rather than by argument.

## 4. Correctness verification

`tests/unit/render-ref.test.ts` — **25 tests**, covering:

- Independence (4) and determinism (2).
- Supported primitives (10): background clear, placement, half-open interval
  edges, translation, scale, rotation, clipping, painter order, zero opacity,
  degenerate transform.
- Alpha semantics (2): exact encode-then-premultiply order, alpha accumulation.
- Unsupported-operation reporting (2).
- **Detection power (5)** — the most important group. An oracle that agrees with
  everything is worthless, so these prove the comparison can fail: wrong colour,
  one-pixel position error, wrong layer order, diagnosable coordinates, and
  tolerance behaving correctly.

### Two test expectations were wrong, and the reference was right

Recorded because they show the tests were not written to fit the implementation:

1. **Rotation coverage.** A 32×32 square rotated 45° about its top-left corner is
   a diamond whose widest point is at y ≈ 22.6, not y ≈ 2. The first expectation
   was arithmetically wrong; the reference was correct.
2. **`linearToSrgb(1.0) * 0.5`.** In double precision `linearToSrgb(1)` is
   `0.49999999999999994`, so the contract value rounds to **127**, not 128. The
   exact byte is now pinned, because that is what a GPU comparison must match.

## 5. GPU comparison results

`tests/gpu/reference-comparison.spec.ts` — **7 tests**, driving the same
evaluated frame through both paths and comparing bytes.

| Case | Differing pixels | Max channel delta | Tolerance |
|---|---|---|---|
| Empty scene (background clear) | 0 / 15 360 | **0** | 0 |
| Single solid | 0 / 15 360 | **0** | 2 |
| Three solids (alpha compositing, rotation, non-uniform scale) | 0 / 15 360 | **0** | 2 |

**Result: byte-identical on every case.** `globalMaxDelta = 0`.

### How the tolerances were derived, honestly

The measured agreement is exact, so the tolerances above are **not** calibrated
to observed failure — no failure occurred. They are stated as platform-variance
allowances:

- **Clear colour: tolerance 0.** A clear write bypasses the shader entirely.
  There is no legitimate source of difference, so any difference is a bug.
- **Geometry and compositing: tolerance 2.** Both paths rasterise the same quads
  on the same pixel grid with the same hard-edged (non-antialiased) coverage, so
  exact agreement is expected on this backend. A tolerance of 2 is carried for
  hardware backends, where a different sampler and colour pipeline could
  introduce ±1 rounding differences in the encode path. **It is an allowance,
  not an observation**, and it is recorded as such rather than presented as
  measured behaviour.

The strongest assertion in the suite is therefore not the tolerance check but
`maxChannelDelta === 0`: a structural divergence would produce a large delta (a
solid colour against the background), and that is what would catch a real bug.

### Environment caveat

All GPU measurement ran on **SwiftShader/Vulkan** (software rasterisation) in
headless Chromium. No hardware GPU is available in this workspace. These results
say nothing about hardware performance, and hardware goldens would need to be
baselined separately.

## 6. `render-soft` — preserved as a concept, not implemented

Per ADR-0002, `render-soft` is **test-only and not shipped**. It is **not**
implemented as a user-facing fallback, and it is **not** merged into
`render-ref`. They are distinct because the reference must be allowed to be slow
and exact, while a fallback must be fast and may be approximate. Recording this
prevents a future reader from treating the reference as the fallback, or the
fallback as the oracle.

The application's behaviour when WebGPU is unavailable is unchanged from Stage 2:
it reports the reason and does not draw an imitation. That is intentional and
remains correct.

## 7. Golden/reference readiness

The golden suite (Stage 3 §13) can now be built on a real oracle:

- The oracle exists, is independent, and is proven able to detect discrepancies.
- Its version (`REF_RENDERER_VERSION = '1.0.0'`) is recorded so golden provenance
  can be pinned — a change to the reference changes what "correct" means and must
  invalidate goldens deliberately.
- Per-backend tolerance policy is documented per case rather than global.
- Reference and GPU images are captured for evidence
  (`docs/evidence/reference/*.png`, 6 images).

## 8. Verification state at closure

| Suite | Result |
|---|---|
| `tsc` (strict) | **0 errors** |
| `vitest` | **272/272** (13 files) |
| `playwright` e2e | **40/40** |
| `playwright` GPU | **34/34** |
| dependency-cruiser | **0 violations**, 100 modules, 150 dependencies |
| production build | ✓ 220.27 kB JS (71.36 kB gzip), worker 12.33 kB, CSS 24.66 kB |

Previously achieved remediation results preserved and unchanged: visual **89/100**,
functional **91/100**; selection/hit-testing, visibility control, Inspector
density, DPR evidence and alpha-edge crop, interaction recording, and device-loss
recovery all remain implemented and verified.

## 9. Remaining limitations

1. **No antialiasing anywhere.** Neither the GPU pipeline (no MSAA) nor the
   reference has it. Edges are hard in both, so the comparison is exact — but
   this is a genuine render-quality limitation, not a virtue, and it is recorded
   in `subset.ts` so that adding MSAA forces an explicit decision about the
   reference's coverage model.
2. **Encode-then-premultiply is not physically correct.** The documented contract
   premultiplies an sRGB-encoded value and then blends with source-over, which
   gives 127/255 for 50% white over black where correct linear compositing gives
   ~188/255. The reference implements the **specification**, so it verifies the
   renderer against the spec rather than against a competing opinion. Fixing the
   contract is an architecture change and belongs to an owner decision; the
   reference will follow whatever the contract says. **Recorded, not hidden, and
   not silently "fixed" in one place only.**
3. **SwiftShader only.** No hardware GPU results.
4. **Subset coverage is small.** One node type. The suite grows with the IR.

## 10. Gate declaration

| Stage 2 gate | Status |
|---|---|
| CPU reference implementation | **PASS** — implemented, independent, tested |
| Independence verification | **PASS** — 7 checks, enforced mechanically |
| Supported subset documented | **PASS** |
| GPU comparison | **PASS** — exact agreement, tolerances documented |
| Golden/reference readiness | **PASS** — oracle available with pinned version |
| Visual quality ≥ 85 | **PASS** — 89/100 |
| Functional quality ≥ 85 | **PASS** — 91/100 |
| All Stage 1 + Stage 2 tests green | **PASS** |

**Stage 2 is complete and closed. Proceeding to Stage 3.**
