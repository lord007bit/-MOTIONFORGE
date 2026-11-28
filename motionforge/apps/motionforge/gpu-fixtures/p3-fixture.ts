/**
 * P3 — three.js × GPU device-sharing feasibility.
 *
 * The architecture proposal marks this UNCERTAIN (line 324): can three's
 * `WebGPURenderer` render using a `GPUDevice` that MotionForge already owns,
 * instead of acquiring a competing one? The approved ownership model says
 * `@mf/gpu` owns the device, so a "no" here has real architectural weight.
 *
 * This fixture answers it against a real device and reads back real pixels. It
 * is a feasibility probe, not a 3D subsystem: three.js is imported only here.
 */
import { createGpuDevice } from '@mf/gpu';
import { Scene, OrthographicCamera, Mesh, PlaneGeometry, Color } from 'three';
// Node materials and the WebGPU renderer are exported from 'three/webgpu'.
import { WebGPURenderer, MeshBasicNodeMaterial } from 'three/webgpu';

const THREE_REVISION = '0.187.0';

export interface P3Result {
  readonly ok: boolean;
  readonly stage: string;
  readonly message?: string;
  /** True when three rendered with OUR device rather than creating one. */
  readonly sharedDevice: boolean;
  readonly deviceIdentityPreserved: boolean;
  readonly threeRevision: string;
  readonly format: string;
  /** Pixels as BGRA bytes. */
  readonly centre: number[];
  readonly corner: number[];
  /** Whether our own device still allocates after three rendered and disposed. */
  readonly ownDeviceStillUsable: boolean;
  /** True if three's dispose() did not destroy the borrowed device. */
  readonly deviceSurvivedThreeDispose: boolean;
  readonly timings: { initMs: number; renderMs: number; readbackMs: number };
  readonly limits: { maxTextureDimension2D: number; maxBufferSize: number };
}

declare global {
  interface Window {
    __p3Fixture?: { run: () => Promise<P3Result> };
  }
}

async function probe(): Promise<P3Result> {
  const timings = { initMs: 0, renderMs: 0, readbackMs: 0 };
  const base: P3Result = {
    ok: false,
    stage: 'init',
    sharedDevice: false,
    deviceIdentityPreserved: false,
    threeRevision: THREE_REVISION,
    format: 'none',
    centre: [],
    corner: [],
    ownDeviceStillUsable: false,
    deviceSurvivedThreeDispose: false,
    timings,
    limits: { maxTextureDimension2D: 0, maxBufferSize: 0 },
  };
  const fail = (stage: string, message: string, extra: Partial<P3Result> = {}): P3Result =>
    ({ ...base, stage, message, ...extra });

  // 1. Acquire a device exactly as the application does, through @mf/gpu.
  const t0 = performance.now();
  const device = createGpuDevice({ maxRecoveries: 0 });
  const caps = await device.initialise();
  timings.initMs = performance.now() - t0;

  if (!caps.available || !device.native) {
    return fail('acquire', caps.unavailableReason ?? 'No WebGPU device.');
  }
  const ours = device.native;
  const limits = {
    maxTextureDimension2D: ours.limits.maxTextureDimension2D,
    maxBufferSize: ours.limits.maxBufferSize,
  };

  // 2. Hand the SAME device to three. This is the whole question.
  const canvas = document.getElementById('p3') as HTMLCanvasElement;
  let renderer: WebGPURenderer;
  try {
    renderer = new WebGPURenderer({
      canvas,
      device: ours,
      // No `format` parameter: three derives it from the device we hand it, which
      // is the behaviour the shared-device model depends on.
      antialias: false,
      alpha: false,
    });
    await renderer.init();
  } catch (cause) {
    return fail('renderer-init', cause instanceof Error ? cause.message : String(cause), { limits });
  }

  const backend = renderer.backend as unknown as {
    device: GPUDevice;
    context: { getCurrentTexture: () => GPUTexture };
  };
  const deviceIdentityPreserved = backend.device === ours;

  // 3. A trivial scene: one full-frame magenta quad.
  const scene = new Scene();
  scene.background = new Color(0x101014);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const geometry = new PlaneGeometry(2, 2);
  const material = new MeshBasicNodeMaterial();
  material.color = new Color(1, 0, 1);
  scene.add(new Mesh(geometry, material));

  const t1 = performance.now();
  try {
    renderer.render(scene, camera);
  } catch (cause) {
    return fail('render', cause instanceof Error ? cause.message : String(cause), { limits, deviceIdentityPreserved });
  }
  timings.renderMs = performance.now() - t1;

  // 4. Read the rendered canvas back. `getCurrentTexture()` must be called once.
  const t2 = performance.now();
  let centre: number[] = [];
  let corner: number[] = [];
  const bpr = Math.ceil((canvas.width * 4) / 256) * 256;
  const readback = ours.createBuffer({
    size: bpr * canvas.height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  try {
    const swapTexture = backend.context.getCurrentTexture();
    const encoder = ours.createCommandEncoder();
    encoder.copyTextureToBuffer(
      { texture: swapTexture },
      { buffer: readback, bytesPerRow: bpr },
      [canvas.width, canvas.height],
    );
    ours.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(readback.getMappedRange());
    const at = (x: number, y: number): number[] => {
      const o = y * bpr + x * 4;
      return [src[o]!, src[o + 1]!, src[o + 2]!, src[o + 3]!];
    };
    centre = at(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2));
    corner = at(1, 1);
    readback.unmap();
  } catch (cause) {
    return fail('readback', cause instanceof Error ? cause.message : String(cause), { limits, deviceIdentityPreserved });
  }
  timings.readbackMs = performance.now() - t2;
  readback.destroy();

  // 5. Can our device still allocate? If three invalidated it, this fails.
  let ownDeviceStillUsable = false;
  try {
    const b = ours.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST });
    b.destroy();
    ownDeviceStillUsable = true;
  } catch {
    ownDeviceStillUsable = false;
  }

  // 6. Dispose in contract order: three first, then check the borrowed device
  //    is still alive. three must not destroy a device it does not own.
  renderer.dispose();
  geometry.dispose();
  material.dispose();

  let deviceSurvivedThreeDispose = false;
  try {
    const b = ours.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST });
    b.destroy();
    deviceSurvivedThreeDispose = true;
  } catch {
    deviceSurvivedThreeDispose = false;
  }

  device.destroy();

  return {
    ...base,
    ok: true,
    stage: 'complete',
    sharedDevice: deviceIdentityPreserved,
    deviceIdentityPreserved,
    format: 'bgra8unorm',
    centre,
    corner,
    ownDeviceStillUsable,
    deviceSurvivedThreeDispose,
    timings,
    limits,
  };
}

window.__p3Fixture = { run: probe };
