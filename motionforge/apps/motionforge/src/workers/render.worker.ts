/**
 * The render worker — the single GPU owner (proposal §3.1 rule 3).
 *
 * It receives a compiled `RenderPlan` and an `OffscreenCanvas`, acquires the
 * device, compiles the pipeline, and presents frames. The main thread never
 * touches a GPUDevice.
 *
 * Ownership rules enforced here:
 *  - the device is created once, in this worker;
 *  - every GPU object is registered with the tracker;
 *  - a resize reconfigures the canvas context and rebuilds target views;
 *  - `dispose` releases everything and closes the loop;
 *  - device loss is reported, not swallowed.
 */
import { createGpuDevice, createPlanExecutor, type GpuDevice, type PlanExecutor } from '@mf/gpu';
import type { MainToWorker, WorkerDiagnostics, WorkerMetrics, WorkerToMain } from '@mf/runtime';
import type { RenderPlan } from '@mf/render';

let device: GpuDevice | null = null;
let executor: PlanExecutor | null = null;
let context: GPUCanvasContext | null = null;
let canvas: OffscreenCanvas | null = null;
let format: GPUTextureFormat = 'bgra8unorm';
let state: WorkerDiagnostics['state'] = 'idle';

let framesSubmitted = 0;
let framesRendered = 0;
let framesSkipped = 0;
let lastCpuMs = 0;
let cpuSum = 0;
let cpuCount = 0;
let lastSignature: string | null = null;
let lastDraws = 0;
let lastVertexBytes = 0;
let deviceLossCount = 0;
let pipelineReady = false;

const post = (msg: WorkerToMain): void => { (self as unknown as Worker).postMessage(msg); };

const diagnostics = (): WorkerDiagnostics => {
  const caps = device?.capabilities;
  return {
    deviceLossCount,
    state,
    vendor: caps?.vendor ?? 'unknown',
    architecture: caps?.architecture ?? 'unknown',
    description: caps?.description ?? 'no device',
    preferredFormat: caps?.preferredCanvasFormat ?? 'unknown',
    maxTextureDimension2D: caps?.limits?.maxTextureDimension2D ?? 0,
    width: canvas?.width ?? 0,
    height: canvas?.height ?? 0,
    unavailableReason: caps?.unavailableReason ?? null,
  };
};

const metrics = (): WorkerMetrics => {
  const s = device?.tracker.stats() ?? { alive: 0, created: 0, disposed: 0, estimatedAliveBytes: 0, peakAlive: 0, aliveByKind: {} };
  return {
    framesSubmitted,
    framesRendered,
    framesSkipped,
    lastCpuMs,
    meanCpuMs: cpuCount > 0 ? cpuSum / cpuCount : 0,
    draws: lastDraws,
    vertexBytes: lastVertexBytes,
    resourcesAlive: s.alive,
    resourcesCreated: s.created,
    resourcesDisposed: s.disposed,
    estimatedAliveBytes: s.estimatedAliveBytes,
    peakAlive: s.peakAlive,
  };
};

/**
 * Rebuild the GPU object graph after a device loss.
 *
 * `recover()` is bounded by `maxRecoveries`, so a driver that keeps dying
 * settles into a reported error state instead of spinning. Nothing here touches
 * the project document: the document is main-thread data and the worker holds
 * only the plan for the last frame.
 */
async function recoverDevice(requestId: number, reason: string): Promise<void> {
  const owner = device;
  if (!owner) return;

  executor?.dispose();
  executor = null;
  context = null;
  pipelineReady = false;

  const recovered = await owner.recover();
  if (!recovered || !owner.native) {
    state = 'unavailable';
    post({
      type: 'error',
      requestId,
      code: 'RECOVERY_FAILED',
      message: `The GPU device was lost (${reason}) and could not be reacquired. Rendering is stopped; your project is unaffected.`,
      recoverable: false,
    });
    return;
  }

  if (!canvas) return;
  const ctx = canvas.getContext('webgpu');
  if (!ctx) {
    state = 'unavailable';
    post({ type: 'error', requestId, code: 'NO_CONTEXT', message: 'The canvas context could not be recreated after device loss.', recoverable: false });
    return;
  }
  context = ctx;
  format = (owner.capabilities.preferredCanvasFormat ?? 'bgra8unorm') as GPUTextureFormat;
  context.configure({ device: owner.native, format, alphaMode: 'opaque' });

  // Resources are recreated lazily by the executor on the next frame, so the
  // pipeline is rebuilt here and buffers on first use.
  executor = createPlanExecutor(owner.native, owner.tracker);
  const rebuilt = executor.ensurePipeline(format);
  if (!rebuilt.ok) {
    state = 'unavailable';
    post({ type: 'error', requestId, code: 'PIPELINE_FAILED', message: rebuilt.message ?? 'Pipeline rebuild failed after recovery.', recoverable: false });
    return;
  }

  pipelineReady = true;
  state = 'ready';
  post({ type: 'ready', requestId, diagnostics: diagnostics() });
}

async function init(requestId: number, offscreen: OffscreenCanvas): Promise<void> {
  canvas = offscreen;
  device = createGpuDevice({ maxRecoveries: 1 });

  device.onLost((info) => {
    state = 'lost';
    lastSignature = null;
    deviceLossCount += 1;
    post({ type: 'lost', requestId, reason: info.reason, message: info.message });

    // Rebuild everything that lived on the dead device. The device is the root
    // of the object graph, so a new device invalidates the pipeline, the
    // executor's buffers and the configured swap chain — none of it can be
    // reused. The canvas is *not* recreated: it belongs to the main thread and
    // an OffscreenCanvas cannot be re-transferred.
    void recoverDevice(requestId, info.reason);
  });

  const caps = await device.initialise();
  if (!caps.available || !device.native) {
    state = 'unavailable';
    post({
      type: 'error',
      requestId,
      code: 'GPU_UNAVAILABLE',
      message: caps.unavailableReason ?? 'WebGPU device could not be created in the render worker.',
      recoverable: false,
    });
    return;
  }

  context = offscreen.getContext('webgpu');
  if (!context) {
    state = 'unavailable';
    post({ type: 'error', requestId, code: 'NO_CONTEXT', message: 'OffscreenCanvas.getContext("webgpu") returned null.', recoverable: false });
    return;
  }

  format = (caps.preferredCanvasFormat ?? 'bgra8unorm') as GPUTextureFormat;
  context.configure({ device: device.native, format, alphaMode: 'opaque' });

  executor = createPlanExecutor(device.native, device.tracker);
  const piped = executor.ensurePipeline(format);
  if (!piped.ok) {
    state = 'unavailable';
    post({ type: 'error', requestId, code: 'PIPELINE_FAILED', message: piped.message ?? 'Pipeline creation failed.', recoverable: false });
    return;
  }

  pipelineReady = true;
  state = 'ready';
  post({ type: 'ready', requestId, diagnostics: diagnostics() });
}

function render(requestId: number, plan: RenderPlan, signature: string): void {
  framesSubmitted += 1;
  if (!device?.native || !executor || !context || !canvas || !pipelineReady) {
    framesSkipped += 1;
    post({ type: 'error', requestId, code: 'NOT_READY', message: 'Render requested before the device was ready.', recoverable: true });
    return;
  }

  // Skip identical consecutive frames: the preview loop asks for a frame only
  // when the signature changes, and this is the second line of defence.
  if (signature === lastSignature) {
    framesSkipped += 1;
    return;
  }

  try {
    // The canvas dimensions are owned by the main thread's resizer, which knows
    // the CSS size and the device pixel ratio. Re-deriving them from the plan's
    // target here would silently undo DPR scaling: the plan describes the
    // composition in composition pixels, not the size of the surface it is
    // presented on.
    //
    // The main thread owns the surface size, so the worker never invents one.
    // Sizing from the plan would draw at the composition's resolution and then
    // leave a stale, wrong-sized buffer behind until the next resize arrived.
    // A frame requested before any resize is refused instead, which is honest
    // and lets the caller retry.
    if (canvas.width < 1 || canvas.height < 1) {
      post({
        type: 'error',
        requestId,
        code: 'NOT_SIZED',
        message: 'The render surface has not been sized yet; waiting for a resize.',
        recoverable: true,
      });
      return;
    }

    // Get the current texture exactly once per frame: the spec permits the
    // swap-chain image to advance between calls, so calling this twice can
    // render into one image while presenting another.
    const swapTexture = context.getCurrentTexture();
    const result = executor.execute(plan, {
      texture: swapTexture,
      view: swapTexture.createView(),
      width: canvas.width,
      height: canvas.height,
    });

    if (!result.ok) {
      framesSkipped += 1;
      post({ type: 'error', requestId, code: 'EXECUTE_FAILED', message: result.message ?? 'Execution failed.', recoverable: true });
      return;
    }

    framesRendered += 1;
    lastSignature = signature;
    lastCpuMs = result.stats.cpuMs;
    lastDraws = result.stats.draws;
    lastVertexBytes = result.stats.vertexBytes;
    cpuSum += result.stats.cpuMs;
    cpuCount += 1;
    state = 'ready';

    post({ type: 'rendered', requestId, signature, metrics: metrics() });
  } catch (cause) {
    framesSkipped += 1;
    post({
      type: 'error',
      requestId,
      code: 'RENDER_THREW',
      message: cause instanceof Error ? cause.message : String(cause),
      recoverable: true,
    });
  }
}

/**
 * Execute a compiled plan into an offscreen texture and return its pixels.
 *
 * Used by export. Three details matter:
 *
 *  - **`rgba8unorm`, not the swap-chain format.** `PlanExecutor` derives the pipeline's encode flag
 *    from the target format and encodes unless the format is the `rgba16float` intermediate, so an
 *    `rgba8unorm` target already holds sRGB bytes and the readback needs no conversion. Applying
 *    `linearToSrgb` here would encode twice and brighten the whole frame; that exact bug lived in
 *    the tiled export fixture and produced a 53/255 mean error while every seam check passed.
 *  - **`bytesPerRow` must be a multiple of 256** for `copyTextureToBuffer`. The padding is stripped
 *    before the pixels are transferred, so callers receive a tight buffer.
 *  - **The texture and buffer are destroyed and their tracker records released** in `finally`. An
 *    export of forty tiles that leaked one texture each would exhaust the device before the job
 *    finished, which is the failure `export-tiled.spec.ts` asserts against.
 */
async function rasterise(requestId: number, plan: RenderPlan, width: number, height: number): Promise<void> {
  if (!device?.native || !executor) {
    post({ type: 'rasterised', requestId, width: 0, height: 0, pixels: new ArrayBuffer(0), error: 'the render device is not ready', stats: { draws: 0, passes: 0, cpuMs: 0 } });
    return;
  }
  const gpu = device.native;
  let texture: GPUTexture | null = null;
  let readback: GPUBuffer | null = null;
  let textureRecord: ReturnType<typeof device.tracker.track> | null = null;
  let readbackRecord: ReturnType<typeof device.tracker.track> | null = null;
  try {
    const piped = executor.ensurePipeline('rgba8unorm');
    if (!piped.ok) {
      post({ type: 'rasterised', requestId, width: 0, height: 0, pixels: new ArrayBuffer(0), error: piped.message ?? 'pipeline unavailable', stats: { draws: 0, passes: 0, cpuMs: 0 } });
      return;
    }

    texture = gpu.createTexture({
      size: [width, height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    textureRecord = device.tracker.track('texture', 'export-target', width * height * 4);

    const executed = executor.execute(plan, { texture, view: texture.createView(), width, height });
    if (!executed.ok) {
      post({ type: 'rasterised', requestId, width: 0, height: 0, pixels: new ArrayBuffer(0), error: executed.message ?? 'execution failed', stats: { draws: 0, passes: 0, cpuMs: 0 } });
      return;
    }

    const paddedRow = Math.ceil((width * 4) / 256) * 256;
    readback = gpu.createBuffer({ size: paddedRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    readbackRecord = device.tracker.track('buffer', 'export-readback', paddedRow * height);

    const encoder = gpu.createCommandEncoder({ label: 'mf-export-rasterise' });
    encoder.copyTextureToBuffer({ texture }, { buffer: readback, bytesPerRow: paddedRow }, { width, height });
    gpu.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(readback.getMappedRange());
    const tight = new Uint8Array(width * height * 4);
    if (paddedRow === width * 4) {
      tight.set(mapped.subarray(0, width * height * 4));
    } else {
      for (let y = 0; y < height; y += 1) {
        const src = y * paddedRow;
        tight.set(mapped.subarray(src, src + width * 4), y * width * 4);
      }
    }
    readback.unmap();

    post({
      type: 'rasterised',
      requestId,
      width,
      height,
      pixels: tight.buffer,
      error: null,
      stats: {
        draws: executed.stats.draws,
        passes: executed.stats.passes,
        cpuMs: executed.stats.cpuMs,
        /**
         * Forwarded, not dropped.
         *
         * The executor has collected these since the image path was built; this message
         * summarised the stats down to three counters and threw them away, which is how a
         * dropped image layer became invisible to every surface in the product.
         */
        ...(executed.stats.imageIssues === undefined ? {} : { imageIssues: executed.stats.imageIssues }),
      },
    });
  } catch (cause) {
    post({
      type: 'rasterised',
      requestId,
      width: 0,
      height: 0,
      pixels: new ArrayBuffer(0),
      error: cause instanceof Error ? cause.message : String(cause),
      stats: { draws: 0, passes: 0, cpuMs: 0 },
    });
  } finally {
    /**
     * Released in `finally`, on every path including the early returns above: a failed export must
     * not leave a full-size colour attachment resident on the device for the life of the page.
     */
    texture?.destroy();
    readback?.destroy();
    if (textureRecord) device?.tracker.release(textureRecord);
    if (readbackRecord) device?.tracker.release(readbackRecord);
  }
}

function resize(requestId: number, width: number, height: number): void {
  if (!canvas || !context || !device?.native) {
    post({ type: 'error', requestId, code: 'NOT_READY', message: 'Resize requested before init.', recoverable: true });
    return;
  }
  canvas.width = Math.max(1, Math.floor(width));
  canvas.height = Math.max(1, Math.floor(height));
  context.configure({ device: device.native, format, alphaMode: 'opaque' });
  // A resize invalidates the last signature: the next identical frame must draw.
  lastSignature = null;
  post({ type: 'metrics', requestId, metrics: metrics(), diagnostics: diagnostics() });
}

/**
 * Deliberately destroy the live device.
 *
 * `GPUDevice.destroy()` fires the real `device.lost` promise with
 * `reason: "destroyed"`, which the loss handler treats as an external fault.
 * That exercises the same code path a driver reset would take, up to the point
 * where the platform would hand back a working adapter.
 */
function debugDestroyDevice(requestId: number): void {
  if (!device?.native) {
    post({ type: 'error', requestId, code: 'NOT_READY', message: 'No device to destroy.', recoverable: true });
    return;
  }
  device.simulateDeviceFault('The GPU device was destroyed by the recovery test hook.');
  post({ type: 'metrics', requestId, metrics: metrics(), diagnostics: diagnostics() });
}

function dispose(requestId: number): void {
  executor?.dispose();
  executor = null;
  context = null;
  device?.destroy();
  device = null;
  canvas = null;
  state = 'disposed';
  lastSignature = null;
  post({ type: 'disposed', requestId });
}

self.onmessage = (event: MessageEvent<MainToWorker>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'init':
      void init(msg.requestId, msg.canvas);
      break;
    case 'render':
      render(msg.requestId, msg.plan as RenderPlan, msg.signature);
      break;
    case 'resize':
      resize(msg.requestId, msg.width, msg.height);
      break;
    case 'rasterise':
      void rasterise(msg.requestId, msg.plan as RenderPlan, msg.width, msg.height);
      break;
    case 'stats':
      post({ type: 'metrics', requestId: msg.requestId, metrics: metrics(), diagnostics: diagnostics() });
      break;
    case 'dispose':
      dispose(msg.requestId);
      break;
    case 'debugDestroyDevice':
      // Test hook: exercises the real `GPUDevice.destroy()` lifecycle so the
      // device-loss path is driven by the platform rather than by a synthetic
      // event. Never reachable from the product UI — the main thread only sends
      // it when a test explicitly requests it.
      debugDestroyDevice(msg.requestId);
      break;
  }
};
