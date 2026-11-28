/**
 * Device-loss recovery probe.
 *
 * Drives the REAL lifecycle: a live `GPUDevice` is destroyed through its own API,
 * the loss is observed, a replacement device is acquired, the pipeline and
 * targets are rebuilt, and the renderer is asked to draw again — verified by
 * reading back actual pixels rather than by trusting a status flag.
 *
 * What this proves: recovery from deliberate device destruction, which runs the
 * same `device.lost` → reacquire → rebuild path a driver fault takes.
 *
 * What it does NOT prove: recovery from a physical GPU reset, a driver crash or
 * an OS-level device removal. Those can hand back a broken adapter or fail
 * reacquisition in ways this cannot reproduce. No such claim is made.
 */
import { createGpuDevice, createPlanExecutor } from '@mf/gpu';
import type { RenderPlan } from '@mf/render';

export interface LossStep {
  readonly step: string;
  readonly detail: string;
  readonly ok: boolean;
}

export interface DeviceLossResult {
  readonly ok: boolean;
  readonly message?: string;
  readonly steps: readonly LossStep[];
  /** Reason string the loss handler observed. */
  readonly lossReason: string | null;
  /** Pixels after recovery, so "resumed rendering" is not just a status code. */
  readonly pixelsAfterRecovery: number[];
  /** Pixels before the fault, for comparison. */
  readonly pixelsBeforeFault: number[];
  readonly deviceWasReplaced: boolean;
  readonly resourcesRebuilt: boolean;
  readonly recoveriesUsed: number;
  /** A second fault with recovery disabled must produce a bounded failure. */
  readonly boundedFailure: {
    readonly attempted: boolean;
    readonly failed: boolean;
    readonly message: string;
  };
}

declare global {
  interface Window {
    __deviceLoss?: { run: () => Promise<DeviceLossResult> };
  }
}

const W = 64;
const H = 64;
const CLEAR = { r: 0.05, g: 0.05, b: 0.06, a: 1 };

function plan(colour: { r: number; g: number; b: number; a: number }): RenderPlan {
  return {
    sourceSignature: 'loss-probe',
    version: 2,
    targets: [{ id: 't', width: W, height: H, format: 'rgba8unorm', clearColor: CLEAR }],
    passes: [{
      id: 'p',
      kind: 'raster',
      target: 't',
      draws: [{
        nodeId: 'probe-rect',
        // A quad covering the whole target, so every sampled pixel is the probe colour.
        vertices: [-1, 1, 1, 1, 1, -1, -1, 1, 1, -1, -1, -1],
        color: colour,
      }],
    }],
    dependsOn: {},
    peakTargets: 0,
  };
}

/** Render once and read the centre + a corner back as bytes. */
async function renderAndRead(
  gpu: GPUDevice,
  tracker: Parameters<typeof createPlanExecutor>[1],
  colour: { r: number; g: number; b: number; a: number },
): Promise<number[]> {
  const executor = createPlanExecutor(gpu, tracker);
  const piped = executor.ensurePipeline('bgra8unorm');
  if (!piped.ok) throw new Error(piped.message ?? 'pipeline failed');

  const texture = gpu.createTexture({
    size: [W, H],
    format: 'bgra8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const texRecord = tracker.track('texture', 'loss-probe-target', W * H * 4);
  const bytesPerRow = Math.ceil((W * 4) / 256) * 256;
  const readback = gpu.createBuffer({
    size: bytesPerRow * H,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const rbRecord = tracker.track('buffer', 'loss-probe-readback', bytesPerRow * H);

  const executed = executor.execute(plan(colour), { texture, view: texture.createView(), width: W, height: H });
  if (!executed.ok) throw new Error(executed.message ?? 'execute failed');

  const enc = gpu.createCommandEncoder();
  enc.copyTextureToBuffer({ texture }, { buffer: readback, bytesPerRow }, [W, H]);
  gpu.queue.submit([enc.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  const src = new Uint8Array(readback.getMappedRange());
  const at = (x: number, y: number): number[] => {
    const o = y * bytesPerRow + x * 4;
    return [src[o]!, src[o + 1]!, src[o + 2]!, src[o + 3]!];
  };
  const centre = at(W / 2, H / 2);
  const corner = at(2, 2);
  readback.unmap();
  readback.destroy();
  tracker.release(rbRecord);
  texture.destroy();
  tracker.release(texRecord);
  executor.dispose();
  return [...centre, ...corner];
}

async function run(): Promise<DeviceLossResult> {
  const steps: LossStep[] = [];
  const push = (step: string, detail: string, ok: boolean): void => { steps.push({ step, detail, ok }); };

  let lossReason: string | null = null;
  let recoveriesUsed = 0;

  const device = createGpuDevice({ maxRecoveries: 1 });
  const caps = await device.initialise();
  if (!caps.available || !device.native) {
    return {
      ok: false, message: caps.unavailableReason ?? 'no device', steps,
      lossReason: null, pixelsAfterRecovery: [], pixelsBeforeFault: [],
      deviceWasReplaced: false, resourcesRebuilt: false, recoveriesUsed: 0,
      boundedFailure: { attempted: false, failed: false, message: 'no device' },
    };
  }
  push('acquire', `device acquired (${caps.vendor ?? 'unknown'})`, true);

  // Observe the real loss notification.
  device.onLost((info) => {
    lossReason = info.reason;
    push('loss-observed', `device.lost reported reason "${info.reason}": ${info.message}`, true);
  });

  const firstDevice = device.native;
  const magenta = { r: 1, g: 0, b: 1, a: 1 };
  const pixelsBeforeFault = await renderAndRead(firstDevice, device.tracker, magenta);
  const expectedCentre = [255, 0, 255, 255];
  const drewBefore = pixelsBeforeFault.slice(0, 4).every((v, i) => Math.abs(v - expectedCentre[i]!) <= 2);
  push('render-before', `centre pixels ${JSON.stringify(pixelsBeforeFault.slice(0, 4))}`, drewBefore);

  // --- The fault ---------------------------------------------------------
  device.simulateDeviceFault('Device destroyed by the recovery test hook.');
  push('fault', 'live device destroyed through GPUDevice.destroy()', lossReason !== null);

  const lostReported = lossReason !== null;
  const dedupe = lossReason;
  push('loss-reason-recorded', `reason: ${String(dedupe)}`, lostReported);

  // --- Recovery ----------------------------------------------------------
  const recovered = await device.recover();
  recoveriesUsed += 1;
  const newDevice = device.native;
  const deviceWasReplaced = recovered && newDevice !== null && newDevice !== firstDevice;
  push(
    'reacquire',
    recovered && newDevice ? 'replacement device acquired' : 'reacquisition failed',
    deviceWasReplaced,
  );

  let pixelsAfterRecovery: number[] = [];
  let resourcesRebuilt = false;
  if (newDevice) {
    // Everything must be rebuilt on the new device: the pipeline, the targets and
    // the buffers all belonged to the destroyed one. `renderAndRead` builds a
    // fresh executor and pipeline, which is exactly what recovery must do.
    try {
      pixelsAfterRecovery = await renderAndRead(newDevice, device.tracker, magenta);
      const ok = pixelsAfterRecovery.slice(0, 4).every((v, i) => Math.abs(v - expectedCentre[i]!) <= 2);
      resourcesRebuilt = ok;
      push('resumed', `centre pixels after recovery ${JSON.stringify(pixelsAfterRecovery.slice(0, 4))}`, ok);
    } catch (cause) {
      push('resumed', cause instanceof Error ? cause.message : String(cause), false);
    }
  }

  // --- Bounded failure ---------------------------------------------------
  // A second fault exhausts `maxRecoveries: 1`, so the next recover() must
  // refuse rather than loop.
  let bounded = { attempted: false, failed: false, message: 'not attempted' };
  if (newDevice) {
    device.simulateDeviceFault('Second fault: recovery budget exhausted.');
    const second = await device.recover();
    bounded = {
      attempted: true,
      failed: !second,
      message: second
        ? 'recovered again — maxRecoveries was not enforced'
        : 'recovery refused after exhausting maxRecoveries',
    };
    push('bounded-failure', bounded.message, bounded.failed);
  }

  device.destroy();

  const ok =
    steps.every((s) => s.ok) &&
    drewBefore &&
    deviceWasReplaced &&
    resourcesRebuilt &&
    bounded.failed;

  return {
    ok,
    ...(ok ? {} : { message: steps.find((s) => !s.ok)?.step ?? 'unknown' }),
    steps,
    lossReason,
    pixelsAfterRecovery,
    pixelsBeforeFault,
    deviceWasReplaced,
    resourcesRebuilt,
    recoveriesUsed,
    boundedFailure: bounded,
  };
}

window.__deviceLoss = { run };
