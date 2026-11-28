# P5 (Stage 2 partial) — Worker / Device Ownership Contract

**Status: PARTIAL — ownership contract verified. Throughput measurement
deliberately excluded (that is Stage 11).**

The brief assigns only the **Stage 2 partial** of P5: worker ownership, GPU
device ownership, message boundaries, resource identity and lifecycle,
transferable data, synchronisation responsibilities, error propagation, and
shutdown/disposal. This document covers exactly those, and stops there.

---

## Why the question exists

A renderer on the main thread competes with the editor UI for the same frame
budget: a 40 ms evaluation blocks input, focus and scroll. Moving GPU work to a
worker protects interaction, but raises an ownership question that has to be
settled before the code can be written cleanly: **who creates the device, who
may touch it, and who destroys it?**

Three candidate models:

| Model | Device created by | Problem |
|---|---|---|
| A. Main thread owns, worker borrows | main | `GPUDevice` is not transferable. A worker cannot receive one by `postMessage`; the worker would have to be created with the device, which the platform does not allow. |
| B. Worker owns, main never touches | **worker** | Requires the canvas to be an `OffscreenCanvas` transferred in. Chosen. |
| C. Both create one | either | Two devices, double the memory, and the ownership rule in the brief forbids it outright. |

Model B is the only one compatible with both the platform's transfer rules and
the brief's "one device owner" rule.

---

## The contract as implemented

### 1. Device ownership

**The render worker is the only place a `GPUDevice` is ever created.**

- Enforced by a boundary test (`tests/integration/boundaries.test.ts`) that scans
  all packages and fails if any module other than `@mf/gpu` matches
  `requestAdapter|requestDevice`. It is not a convention; a violation breaks the
  suite.
- Measured in the running application: with the app live and rendering
  (`data-render-status="ready"`), instrumenting `navigator.gpu.requestDevice` on
  the main thread recorded **`devicesOnMain: 0`**.

```
{ "devicesOnMain": 0, "status": "ready" }
```

### 2. Canvas ownership

The main thread creates the `<canvas>` element and permanently transfers its
bitmap:

```ts
const offscreen = canvas.transferControlToOffscreen();
loop.init(offscreen);          // transferred, not shared
```

After transfer the main thread **cannot** draw to or read from that canvas. This
is a deliberate trade: it is what makes worker ownership real rather than
advisory. The consequence — pixel assertions cannot use `getContext('2d')` — is
why visual verification reads back through the GPU path instead (see
`tests/gpu/render.spec.ts`) and why the app publishes render status as a DOM
attribute for the e2e tests to read.

### 3. Message boundaries

The protocol is a closed union (`@mf/runtime`, `protocol.ts`,
`PROTOCOL_VERSION = 1`):

**Main → Worker:** `init` · `render` · `resize` · `stats` · `dispose`
**Worker → Main:** `ready` · `rendered` · `metrics` · `error` · `lost` · `disposed`

Rules actually honoured:

- **Every request carries a `requestId`**, and only `init` and `dispose` are
  awaited. `render`/`resize`/`stats` are fire-and-forget: blocking the UI on a
  frame would defeat the point of moving rendering off the main thread.
- **`init` and `dispose` are bounded.** `init` rejects after 10 s, `dispose`
  after 2 s, so a wedged worker degrades into a visible error rather than a hung
  editor.
- **No message carries a mutable document.** `render` carries a compiled
  `RenderPlan`, which is plain data derived from the evaluated frame. The
  canonical document never crosses the boundary, so the worker cannot mutate it.

### 4. Transferable data

| Payload | Mechanism | Why |
|---|---|---|
| `OffscreenCanvas` | transfer list | Cannot be cloned; must be transferred. |
| `RenderPlan` | structured clone (no transfer) | Contains small plain arrays (6 NDC vertices per draw). Transferable `ArrayBuffer`s were considered and rejected: the plan is below the clone threshold, and transferring would detach the main thread's copy, which the loop needs for its signature check. |
| `WorkerMetrics` / `WorkerDiagnostics` | structured clone | Plain scalars. |

The plan is **not** transferred. This was measured rather than assumed: at
Stage 2 scene sizes a plan is a handful of kilobytes, and the signature
comparison needs the plan on the main thread.

### 5. Resource identity and lifecycle

- `@mf/gpu`'s `ResourceTracker` records every buffer and texture by numeric id
  with an estimated byte size and a creation timestamp.
- Every allocation has an explicit `release`; the tracker reports `alive`,
  `created`, `disposed`, `aliveByKind`, `estimatedAliveBytes` and `peakAlive`.
- **`peakAlive` is measured in bytes, not resource count.** This was a real bug
  found and fixed during Stage 2: the field was documented as bytes but
  implemented as a count of tracker entries, which made the P6 memory claim
  meaningless (`peakBytesObserved: 5`). A separate `peakCount` now reports the
  entry count.
- Verified: a full render cycle leaves **zero** live resources
  (`tests/gpu/render.spec.ts` → "a full render cycle leaves no live GPU
  resources"; P6 → `resourcesReleased: true`).

### 6. Synchronisation responsibilities

- The **main thread** decides *which frame* and never waits on GPU completion.
  `PreviewLoop.present()` returns immediately.
- The **worker** encodes, submits, and posts `rendered` with metrics once the
  submission is made.
- **Only the worker** touches `queue`. The main thread has no `GPUQueue`.
- Frame identity is a **signature comparison** (`frameSignature`, FNV-1a over the
  evaluated IR), not a timer. The loop skips a submit when both the signature and
  the frame number are unchanged; the worker repeats the check as a second line
  of defence.
- **No wall-clock time influences animation.** `@mf/eval` is asserted by a
  boundary test to contain no `Date.now`, `performance.now` or `new Date(`.

### 7. Error propagation

Failures are values, not crashes:

| Failure | Where detected | Surfaced as | App behaviour |
|---|---|---|---|
| No `navigator.gpu` | `inspectCapabilities` | `GPU_UNAVAILABLE` | `unavailable` + reason; workspace stays usable |
| No adapter | `inspectCapabilities` | `GPU_UNAVAILABLE` | Reason text shown in the viewport caption |
| `requestDevice` throws | `device.acquire` | `GPU_UNAVAILABLE` | As above |
| Pipeline/shader compile | worker `init` | `PIPELINE_FAILED` | As above |
| Frame execute failure | worker `render` | `error` | `error` state, region survives |
| Device loss | `device.lost` | `lost` → `DEVICE_LOST_*` | Counted, bounded recovery (`maxRecoveries`) |
| Worker crash | `worker.onerror` | `WORKER_CRASH` | `error` state |
| Eval/compile failure | `PreviewLoop` | `EVAL_*` / `COMPILE_FAILED` | Diagnostics in the snapshot |

Verified end to end: with Vulkan removed from the launch flags the adapter is
`null`, the app reports `data-render-status="unavailable"` with the message
"No WebGPU adapter was returned…", and the Layers panel keeps working
(`tests/e2e/gpu-unavailable.spec.ts`).

### 8. Shutdown and disposal

Order is defined and verified (`tests/integration/preview-loop.test.ts`,
16 tests):

1. `PreviewLoop.dispose()` is **idempotent** — a second call is a no-op. This was
   a real bug: StrictMode's double unmount sent `dispose` to the worker twice.
2. The loop marks itself `disposed` *before* awaiting, so a presentation arriving
   mid-teardown cannot enqueue work.
3. `present()` after disposal submits nothing (asserted).
4. `RendererClient.dispose()` posts `dispose` with a 2 s bound.
5. The worker releases tracked resources, calls `device.destroy()`.
6. `@mf/gpu`'s `destroy()` releases tracked references **before** destroying the
   device, so the tracker cannot outlive what it describes.

---

## Measured evidence

From a real worker with a real device (`google` / `swiftshader`), run in the
browser:

```json
{
  "hasGpu": true,
  "hasAdapter": true,
  "hasDevice": true,
  "ownsDeviceInWorker": true,
  "canvasConfiguredInWorker": true,
  "mainThreadOwnsDevice": false,
  "limits": { "maxTextureDimension2D": 8192 }
}
```

And in the running application, with instrumentation on the main thread:

```json
{ "devicesOnMain": 0, "status": "ready" }
```

Automated coverage:

| Suite | Tests | What it proves |
|---|---|---|
| `tests/integration/preview-loop.test.ts` | 16 | Submission rules, suppression, no-clock rule, error propagation, recovery, idempotent disposal |
| `tests/integration/boundaries.test.ts` | 64 | Only `@mf/gpu` may request a device; `render` never imports `gpu`; `eval` reads no clock |
| `tests/e2e/gpu-preview.spec.ts` | 4 | Real device in the real app; resize; frame change; status settles |
| `tests/e2e/gpu-unavailable.spec.ts` | 1 | Honest unavailability, app stays usable |

---

## Verified result / failed / unverified / deferred / recommendation

- **Verified result:** a worker can own the WebGPU device and an
  `OffscreenCanvas`, render, report metrics and errors, and tear down cleanly,
  while the main thread never creates a device (measured: 0).
- **Verified result:** ownership is enforced structurally, by a boundary test,
  rather than by discipline.
- **Failed experiment:** none. The only defect found was in my own harness — a
  page-level `navigator.gpu` patch does not reach the worker's global scope, so a
  test built that way would have reported a healthy device and proved nothing.
  Replaced with a genuine adapter failure.
- **Unverified assumption:** behaviour under **real** device loss (`device.lost`
  firing mid-frame). The recovery path exists and is unit-tested by injected
  events, but no test can force a hardware reset in this environment. This is
  recorded as unverified, not as working.
- **Unverified assumption:** worker restart policy after a crash.
  `WORKER_CRASH` is surfaced, but no automatic respawn is implemented at Stage 2.
- **Deferred work (Stage 11):** the **full P5 throughput measurement** —
  main-thread vs worker frame time, keeping the UI at 60 fps under load,
  backpressure under sustained rendering. **No throughput claim is made here**,
  and the millisecond figures in P3/P6 are software-rasteriser observations, not
  performance results.
- **Deferred work:** multiple workers; shared `ArrayBuffer` transfer for large
  plans; `OffscreenCanvas` in `transferFromImageBitmap` paths.
- **Architecture recommendation:** keep model B. Worker owns the device, main
  thread owns intent (which frame), and the boundary is enforced by a test rather
  than by documentation. If Stage 11's measurements show the worker adds latency
  for small frames, the correct response is to keep the contract and batch
  submissions, not to move device ownership back to the main thread — that would
  break the invariant the brief specifies.
