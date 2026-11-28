# P3 — Three.js × GPU Device-Sharing Feasibility

**Status: VERIFIED — the shared-device path works.**
**Scope: Stage 2–3 window. Feasibility probe only; not a 3D subsystem.**

---

## The question

The architecture proposal marks this **UNCERTAIN** (line 324):

> WebGPU path: three's `WebGPURenderer` can be given an existing
> `GPUDevice`/context — **UNCERTAIN**, must be proven by prototype **P3**.

The approved ownership model in this stage is stricter still: **`@mf/gpu` owns
the WebGPU device and Three.js must not create or own a competing device.** So
P3 has to answer two things at once:

1. *Can* three render with a device it did not create?
2. If so, does it respect ownership — does it leave the device usable and alive
   after disposal, or does it take the device down with it?

---

## Environment

| Item | Value |
|---|---|
| three.js version | **0.187.0** (exact, pinned in the workspace `package.json`) |
| Import path | `three/webgpu` (the WebGPU renderer is not exported from `three`) |
| Renderer class | `WebGPURenderer` |
| Material | `MeshBasicNodeMaterial` (TSL node material — required on this path) |
| GPU device | Created by `@mf/gpu` `createGpuDevice()`, passed in as `device:` |
| Canvas | 64×64 HTML canvas, WebGPU context |
| Swap-chain format | `bgra8unorm` (device-preferred; three derives it from the device) |
| Browser | Chromium (headless shell), software backend |
| Launch flags | `--enable-unsafe-webgpu --enable-features=Vulkan --use-vulkan=swiftshader --use-angle=swiftshader --no-sandbox` |
| Device vendor / architecture | `google` / `swiftshader` |
| Device limits | `maxTextureDimension2D = 8192`, `maxBufferSize = 268435456` |
| Measured | 2026-10-31 |

The software rasteriser is the *only* backend available in this environment (see
the capability table in the Stage 2 report). It is sufficient to prove device
sharing and pixel correctness. It is **not** a basis for performance claims, and
none are made below.

---

## What was done

`apps/motionforge/gpu-fixtures/p3-fixture.ts`, driven by
`tests/gpu/p3-three.spec.ts` (4 tests). The probe:

1. Acquires a device through `@mf/gpu` exactly as the application does.
2. Constructs `new WebGPURenderer({ canvas, device: ours })`.
3. Asserts **identity**: `renderer.backend.device === ours`.
4. Renders a full-frame magenta quad and reads the texture back.
5. Checks the device still allocates, then calls `renderer.dispose()`, then
   checks the device is *still* alive.
6. Destroys the device via `@mf/gpu`'s own teardown.

---

## Results

| Check | Result | Significance |
|---|---|---|
| `deviceIdentityPreserved` | **`true`** | The device three drew with is object-identical to the one `@mf/gpu` created. No competing device. |
| `sharedDevice` | **`true`** | Same fact, reported separately for clarity. |
| Centre pixel | **`[255, 0, 255, 255]`** (BGRA) | Exactly magenta. three genuinely rasterised into our swap chain. |
| Corner pixel | **`[255, 0, 255, 255]`** | A `PlaneGeometry(2,2)` under an ortho frustum of [-1,1] covers the frame, so every pixel must be magenta. It is. |
| `ownDeviceStillUsable` | **`true`** | Our device allocates normally after three has rendered. |
| `deviceSurvivedThreeDispose` | **`true`** | `renderer.dispose()` does **not** destroy a borrowed device. |
| `initMs` | 4.1 ms | Device + renderer init. Software rasteriser — indicative only. |
| `renderMs` | 28.1 ms | Single trivial quad. Software rasteriser — indicative only. |
| `readbackMs` | 318.2 ms | First `mapAsync`; dominates the probe and is a one-time cost. |

### The decisive evidence

```json
{
  "ok": true,
  "sharedDevice": true,
  "deviceIdentityPreserved": true,
  "threeRevision": "0.187.0",
  "centre": [255, 0, 255, 255],
  "corner": [255, 0, 255, 255],
  "ownDeviceStillUsable": true,
  "deviceSurvivedThreeDispose": true,
  "limits": { "maxTextureDimension2D": 8192, "maxBufferSize": 268435456 }
}
```

This came from a real device. The pixel values are what a magenta full-frame
quad must produce, computed independently of the renderer.

---

## Why this is not merely "it did not throw"

The failure mode that matters here is *not* a crash. A three integration that
quietly called `requestAdapter()` and made its own device would render
perfectly and look fine — while silently violating the ownership model and
doubling GPU memory. The test that catches that is
`renderer.backend.device === ours`, an identity comparison against a device
obtained before three was involved. `toBe(true)` there cannot be satisfied by a
second device.

Similarly, `deviceSurvivedThreeDispose` distinguishes "dispose worked" from
"dispose destroyed our device". Both look like success from the outside.

---

## Architecture implications

**For `@mf/scene3d` (L3, Stage 3+):** the shared-device design described in the
proposal is viable. three can be a *consumer* of `@mf/gpu`'s device. The
`@mf/gpu` "device port" the proposal describes (`scene3d` depends on
`gpu (device port)`, line 882) is sufficient; `scene3d` will not need to own a
device or a context.

**For ownership:** the rule can stay exactly as written. `@mf/gpu` acquires and
destroys; `scene3d` borrows and must not call `device.destroy()`. The probe shows
three honours that.

**For render targets:** three rendered into the canvas swap chain. The proposal's
intended interop — three rendering into a texture owned by `@mf/gpu`, for 3D→2D
composition (line 303) — was **not** exercised and remains unproven. That is
recorded as deferred work below, not as a success.

**For disposal ordering:** dispose the consumer first, then the owner. The probe
follows and verifies this order.

---

## Verified result / failed experiment / unverified assumption / deferred / recommendation

- **Verified result:** three.js 0.187.0's `WebGPURenderer` accepts an
  externally-created `GPUDevice`, uses it (identity-equal), renders correct
  pixels into the canvas, leaves the device usable, and does not destroy it on
  `dispose()`.
- **Failed experiment:** none in P3. The first attempt failed only on an import
  path (`MeshBasicNodeMaterial` is exported from `three/webgpu`, not `three`),
  which is a documentation detail, not an architectural finding.
- **Unverified assumption:** that three renders correctly into a **texture owned
  by `@mf/gpu`** (rather than the canvas swap chain) for 3D→2D compositing. Not
  attempted; this is the harder half of the proposal's line 303 and belongs to
  the stage that actually builds `scene3d`.
- **Unverified assumption:** any performance characteristic. The only backend
  available here is a software rasteriser. No throughput, latency or memory
  claim is made, and none should be inferred from the millisecond figures above.
- **Deferred work:** render-target interop; post-processing on the WebGPU stack
  (the proposal also flags this); multi-canvas; device-loss behaviour *during* a
  three render; depth/colour attachment sharing.
- **Architecture recommendation:** proceed with the plan as written — three.js
  confined to `@mf/scene3d`, consuming a device provided by `@mf/gpu`, with
  `@mf/scene3d` forbidden from calling `requestAdapter`/`requestDevice` (a rule
  the existing boundary test already enforces for the current 8 packages).

---

## Repro steps

```bash
cd motionforge
# 1. Serve the app root (fixtures live under apps/motionforge/gpu-fixtures)
npx vite --config apps/motionforge/vite.config.ts --port 5199 --strictPort

# 2. Run the probe as a test
npx playwright test --config playwright.gpu.config.ts tests/gpu/p3-three.spec.ts
```

Expected: `4 passed`.

Ad-hoc, in a browser console on `/gpu-fixtures/p3-three.html`:

```js
await window.__p3Fixture.run()
```

---

## Honest limitations

- One three.js revision (0.187.0), one browser, one software backend.
- One material type (`MeshBasicNodeMaterial`) and one geometry.
- Canvas swap-chain output only — the texture-owned-by-`@mf/gpu` path that the
  3D→2D compositing plan actually needs is untested.
- The probe renders through three's own encoder and submits internally; it does
  not share a command encoder with `@mf/gpu`'s executor. Submission
  synchronisation between the two was therefore only observed at the level of
  "the readback contained the result", not instrumented directly.
