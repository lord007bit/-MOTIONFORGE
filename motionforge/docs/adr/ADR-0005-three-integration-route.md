# ADR-0005 — 3D integration route (Flag D / P3)

**Status:** Accepted
**Date:** 2026-11-01
**Supersedes:** the "P3 UNCERTAIN" note in the architecture proposal
**Evidence:** `tests/gpu/p3a-target.spec.ts` (5 tests), `tests/gpu/p3-three.spec.ts` (4 tests),
`apps/motionforge/gpu-fixtures/p3a-target.ts`, `docs/evidence/stage10/`

---

## Context

Stage 10 requires three.js to render 3D content that becomes a **source in the existing 2D
compositor**. The project contract fixes one thing above all else: **`@mf/gpu` is the single
owner of the `GPUDevice`** (enforced by a boundary test — nothing else may call `requestDevice`).

Three candidate routes were posed:

- **P3a** — share the `GPUDevice`; three renders into a texture MotionForge owns.
- **P3b** — WebGL2 shared context / render-target interop.
- **P3c** — `ImageBitmap` copy fallback.

The decision rule given was: *prefer direct device/target sharing if it works without
compromising ownership, correctness or stability; otherwise use the measured fallback only if it
meets the documented performance and compositing requirements.*

## Environment (exact)

| | |
| --- | --- |
| Browser | HeadlessChrome **131.0.6778.33** (Playwright 1.49.1 bundled Chromium) |
| Node | v20.20.2 |
| Three.js | **0.187.0** (`three/webgpu` build present) |
| WebGPU adapter | `google / swiftshader / software` (SwiftShader — **not** hardware) |
| `maxTextureDimension2D` | 8192 |
| Adapter features | `depth32float-stencil8`, `rg11b10ufloat-renderable`, `bgra8unorm-storage`, `texture-compression-*`, `timestamp-query`, `float32-filterable`, `subgroups`, … |

**No physical GPU was available in this environment.** Every correctness claim below is valid;
every *timing* number here is SwiftShader and is used only for relative cost, never as a
hardware performance claim.

## What was tested, and what happened

### P3a — device + target sharing: **WORKS**

Three independent claims, each verified by reading bytes back from the device:

1. **Device adoption.** `new WebGPURenderer({ device: ours })` — the backend keeps the supplied
   device (`backend.device === ours`). Confirmed by identity comparison, because an
   implementation that silently acquired its own device would still *render* and a "did it draw"
   assertion would not catch it. Source: `WebGPUBackend.js` uses `parameters.device` when
   defined, and calls `device.destroy()` in teardown **only** when `parameters.device ===
   undefined` — so a borrowed device is never destroyed.

2. **Render into MotionForge's texture.** A `GPUTexture` allocated by `@mf/gpu`
   (`rgba8unorm`, `RENDER_ATTACHMENT | TEXTURE_BINDING | COPY_SRC`) is registered as the render
   target's colour attachment. Readback shows the magenta box at the centre
   `[255, 0, 255]` and the dark clear colour at the corner `[1, 1, 4]` — the render landed in
   *our* texture, not a canvas.

3. **Compositor can read it.** A command encoder created directly from our device copies our
   texture to our destination. Both sides read back byte-identical.

4. **Depth is available and owned by us.** A `depth32float` `GPUTexture` of ours is used as the
   depth attachment. Two boxes at different Z read back **0.9687** (near) and **0.9846** (far) —
   distinct, non-cleared values, so the depth buffer is genuinely written and readable.

5. **Ownership survives teardown.** After `renderTarget.dispose()`, `geometry.dispose()`,
   `material.dispose()`, `renderer.dispose()`, our device still allocates and our colour texture
   is still usable.

### The non-obvious part: how to attach an external texture

This cost the most time and is the reason the integration lives in one adapter. The obvious
route — wrap the `GPUTexture` in `ExternalTexture` and assign `renderTarget.texture` — **fails as
a render attachment**, with errors that point nowhere near the cause:

1. `ExternalTexture` has a `null` image, and three's output pass reads `texture.image.depth`
   → *"Cannot read properties of null (reading 'depth')"*.
2. `WebGPUTextureUtils.createTexture` returns **early** for external textures, so
   `textureData.format` is never assigned and the render pipeline is created with an undefined
   colour-target format
   → *"Failed to read the 'format' property from 'GPUColorTargetState'"*.

The supported route is `WebGPUBackend.setXRRenderTargetTextures()`, which sets `texture`,
**`format`** (from our real `GPUTexture`), `externalTexture = true` and `initialized = true`.
The backend then routes attachments through `_createExternalTextureViews`, and the linear-texture
path skips destroying anything flagged `externalTexture` — which is what makes *our* ownership
real rather than nominal. The texture's `image` still has to be described manually.

A depth attachment needs one more step: a `DepthTexture` object must exist on the render target
before our `GPUTexture` can be registered as it, because the backend looks attachments up by the
three-side texture object.

**This is all revision-specific.** If three is upgraded, these five facts must be re-verified;
the probe is the test that does it.

### P3b — WebGL2 interop: **NOT PURSUED**

The decision rule says to prefer direct sharing *if it works*. It works, including depth. WebGL2
sharing would also mean a **second rendering API and a second context** in a codebase whose
entire compositor is WebGPU (`render.worker.ts` configures a `webgpu` context and builds a WebGPU
pipeline). Taking it on would add a second backend to maintain in exchange for capabilities we
already have. Recorded as **considered and rejected on measured grounds**, not untested.

### P3c — `ImageBitmap` copy fallback: **NOT REQUIRED**

The fallback exists for the case where direct sharing fails. It does not fail, so the
measured fallback was not built and **no copy-path performance numbers are claimed**. If a future
environment loses device sharing (a browser without WebGPU, for instance), the fallback would
need to be built *and measured then* — the 300-frame p50/p95/p99 study in the stage brief belongs
to that route, and inventing numbers for a route that was not taken would be worse than saying so.

## Decision

**Route P3a: direct device and target sharing.**

`@mf/gpu` remains the single device owner. `@mf/scene3d` builds the scene graph and renders
through a `RendererPort` that the **app** constructs from the live device — the same shape as
`AudioDecoderPort` in Stage 9: the package declares the seam, the app supplies the device. Three
never appears in `@mf/gpu`, `@mf/render`, `@mf/eval` or `@mf/ir`.

## Consequences

**Enabled**

- The 3D layer is a first-class composition source: colour **and depth** are textures the
  compositor already knows how to sample.
- No per-frame copy, no format conversion, no `ImageBitmap` in the hot path.
- 2D/3D ordering, masks and blend modes compose through the existing pipeline.
- Depth-aware compositing is **possible** under this route: P3a proved a depth texture can be
  attached, is distinct from the colour texture, and survives three's disposal. It is **not
  implemented** in Stage 10, and the shipped frame path does not have depth available at all
  because it reads back colour only. See the addendum below — no depth-aware compositing claim is
  made for this stage.

**Constraints accepted**

- The renderer and the compositor must live on the **same thread and device**. The compositor's
  device currently lives in a Web Worker (`render.worker.ts`), and WebGPU objects cannot cross
  threads — so 3D-in-worker is not available, and the viewport-side 3D path runs on the main
  thread against a main-thread device. This is documented as a known constraint, not worked
  around.
- The integration depends on three-internal behaviour (`setXRRenderTargetTextures` is public API
  but is named for its XR origin). It is pinned by revision and covered by a probe so an upgrade
  fails loudly.
- SwiftShader timings must never be quoted as hardware performance.

## Known limitations

1. No hardware GPU in this environment; all timings are software.
2. Depth sharing is proven with `depth32float` only. `depth24plus` was used for the colour probe
   and was not read back.
3. MSAA (`samples > 1`) on an externally-owned target was not tested. The probes use `samples: 0`.
4. Device loss mid-render, with a live 3D scene, is not covered here (device-loss recovery itself
   is covered from Stage 3).

## Addendum — what building the integration taught (Stage 10)

The route above was accepted on the strength of the P3a probe. Building the real integration
surface produced four findings, one of which has a direct bearing on how this ADR should be read.

### 1. Reading pixels back costs 127× the draw, and that is the constraint that matters

Stage 10's performance harness (`docs/evidence/stage10/PERF_REPORT.md`) measured, at 1280×720 on
SwiftShader:

| Phase | p50 | p95 | p99 |
| --- | --- | --- | --- |
| Draw only | 0.8 ms | 3.3 ms | 73.9 ms |
| Readback | **101.7 ms** | 117.8 ms | 166.6 ms |

The CPU readback that hands the 3D result to the 2D compositor is two orders of magnitude more
expensive than drawing the scene. On SwiftShader that is exaggerated by the absence of a real DMA
path, but the *shape* of the result is not a software-rendering artefact: readback is the one step
that leaves the GPU.

**What this ADR's acceptance actually buys.** Direct device/target sharing (P3a) means the 3D
result stays on the GPU as a texture, which is what makes it *possible* to composite without
readback. The Stage 10 implementation renders into MF's texture via the accepted route — but then
reads it back to CPU pixels so it can flow through the existing image compositing path, which is
the path that is proven to handle alpha, masks, blends and layer ordering correctly.

So the honest statement is:

- The **rendering** route in this ADR is implemented and measured as correct.
- The **zero-copy compositing** that the route enables is *not* what Stage 10 ships on the frame
  path; Stage 10 ships the readback path because it is the one whose compositing behaviour is
  proven.
- A 1080p60 end-to-end claim is **not** made, and the readback measurement is why.

This is recorded here rather than in the stage report because it is a property of the integration
route, not of the implementation: anyone picking this up later needs to know that the seam works
and that the handoff is the remaining cost.

### 2. `setXRRenderTargetTextures` is not sufficient on its own — three things are needed

The probe recorded one failure mode for external attachment. The bridge hit two more, and they are
all required together:

1. `target.texture.image = { width, height, depth }` **before** attaching. The output pass reads
   `image.depth` and throws on null. (Recorded in the probe.)
2. `backend.setXRRenderTargetTextures(target, colour, depth)` registers the colour texture.
3. **The depth texture must be registered in the backend record itself** — `format`,
   `externalTexture`, `initialized` — because the registration call leaves its `format` unset, and
   the depth pipeline is then created with an undefined format. This one is new: the probe attached
   a depth texture but read back through the colour target, so a depth-*pipeline* failure never
   surfaced there.

### 3. `readRenderTargetPixelsAsync` cannot read an externally-attached texture

It delegates to `WebGPUTextureUtils.copyTextureToBuffer`, which reads
`textureData.textureDescriptorGPU.format` — a field external registration never populates. The call
throws "Cannot read properties of undefined (reading 'format')" from four frames deep.

The fix is also the correct ownership arrangement: read back with `copyTextureToBuffer` on MF's own
device, because MF owns the texture. The P3a probe never hit this because it always did its own
readback; the app bridge initially did not.

### 4. A renderer exists per viewport, and that is a second device

`GPUDevice` cannot cross threads, so a main-thread 3D viewport cannot share the render worker's
device. `@mf/gpu` remains the only caller of `requestDevice` and both devices are created and
destroyed by it — so there is one *owner* and two instances. That distinction is real but it is not
free: two limit sets, two loss events, and memory the two cannot account for jointly. Recorded
rather than glossed, and P3c remains the untested escape hatch.

## Addendum 2 — H-11 closed by decision: two devices, documented and budgeted

**Decision recorded:** Correction Stage 3, workstream D.1. Status: **`deferred-by-decision`**, with
the decision being *not to collapse the devices, and to make the count and the memory explicit
instead*.

### What the requirement actually was

The work order allowed exactly two honest outcomes — one device proven by counting `requestDevice`
calls, or two devices documented and budgeted — and named the unacceptable outcome: **leaving the
code as it is while the documentation implies one device.** §4 of the first addendum had already
recorded the two-device reality, so the documentation half existed. What was missing was the
*budget* half and any means of *checking* the claim.

### Why one device was not taken

`GPUDevice` cannot cross threads, and the two renderers cannot move to share a thread:

- the 2-D preview and **every export** run in `render.worker.ts`, which owns the compositor;
- three's `WebGPURenderer` must run on the same thread as the compositor that reads its output
  (P3a), and the 3-D viewport's canvas is on the main thread.

Moving the compositor to the main thread would cost the export path its worker — and D.2's whole
point is that memory is the scarce resource here. P3c (`ImageBitmap` handoff) remains the untested
escape hatch, as recorded, and is not what ships.

### What changed

1. **The count is now measured, not asserted.** `createGpuDevice` takes a `role` and registers in a
   live-device registry; `liveDevices()` reports what exists. `scene3d-runtime.ts` creates its device
   with `role: 'viewport3d'`. A test asserts the registry behaviour, so a future change that silently
   added a third device — or that quietly collapsed the two — would show up as a changed role set
   rather than as a sentence in a document going stale.
2. **Every 3-D memory budget now accounts for both devices.** `createTargetBudget` tracks bytes per
   role (`byRole`) as well as in total. This is the D.1 requirement stated concretely: a total that
   does not say which device spent it cannot support a joint budget claim.
3. **The 3-D render targets finally have a budget** (D.2 / S-26): 64 MB, byte-based, LRU-evicting,
   refusing any single target larger than the whole budget. Chosen against the image cache's 96 MB
   rather than reused from it: the image cache holds many whole photographs, a 3-D budget holds a few
   composition-sized targets, so the two are not the same kind of number. At 1080p a colour target is
   7.9 MB (eight resident); at 4K it is 31.6 MB (two).

### What this does *not* claim

- **Not one device.** The shipped app has one owner (`@mf/gpu` is still the only caller of
  `requestDevice`, asserted by a boundary test) and **two device instances**. Any future sentence
  saying otherwise is wrong, and this paragraph is the citation for that.
- **No joint loss handling.** A loss in the worker still does not inform the viewport, and vice
  versa. Each device recovers its own; the budgets are accounted jointly but the *errors* are not
  unified. That is a real remaining limitation, stated rather than implied.
- **No hardware budget validation.** 64 MB is a policy chosen from arithmetic about target sizes,
  not a measured driver tolerance. SwiftShader gave no useful signal about what a real device
  reclaims under pressure.

### H-10 prerequisite correction — actual depth attachment and accounting (2026-11-03)

The H-10 capability probe found that ordinary depth testing was disabled in the bridge. The runtime now requests depth for all scene rendering, independently of shadow settings. The bridge allocates/registers a native depth32float texture and releases it on target release; the caller retains color ownership. Production target reservations count both allocations (8 bytes/pixel), superseding the earlier color-only resident-count examples: 1080p pair = 16,588,800 B, four resident within 64 MiB; UHD 4K pair = 66,355,200 B, one resident. The ceiling remains 64 MiB; shadows/staging are not claimed to be included in this target accounting. Device ownership remains the same two-device decision.

Evidence and mutation results: `docs/evidence/stage3/H10_CAPABILITY.md`. This fixes ordinary depth attachment, not H-10 2D insertion.

### Owner reconfirmation — 2026-11-03

During the final Stage 3 correction turn the owner was explicitly offered **Confirm two-device design** versus **Reopen single-device work**, and selected **Confirm two-device design**. The two-device choice is reaffirmed, not reclassified as single-device implementation. The 2D compositor's four-sample scratch allocations are separate from the existing 64 MiB 3D colour/depth target budget; they are tracked by sample count, evicted on scratch-size changes, and trimmable after readback. No universal budget across every shadow/staging allocation is claimed.
