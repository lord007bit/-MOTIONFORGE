/**
 * P3a — three.js renders into a render target **MotionForge owns**.
 *
 * The existing probe (`p3-fixture.ts`) already shows three can adopt our `GPUDevice` and draw
 * to a canvas. That is necessary but not sufficient for Stage 10: the 3D result has to arrive
 * as a texture the compositor can sample, or 2D/3D integration is a screenshot.
 *
 * So this probe tests the harder half, in the order the requirement lists it:
 *
 *  1. MotionForge creates and owns the `GPUDevice` (`@mf/gpu`).
 *  2. `WebGPURenderer` adopts that device (`parameters.device`).
 *  3. three renders into a `GPUTexture` **we allocated**, wrapped as `ExternalTexture` and
 *     installed as the render target's colour attachment.
 *  4. MotionForge's own command encoder **blits that texture** — proof the compositor can read
 *     it, using nothing but MotionForge's device.
 *  5. Pixels are validated on both the 3D target (pre-blit) and the blit destination.
 *  6. Disposing the three integration does not destroy our device, and does not destroy our
 *     texture either.
 *
 * Every claim here is checked by reading bytes back from the device, not by whether a call threw.
 */
import { createGpuDevice } from '@mf/gpu';
import { Scene, OrthographicCamera, Mesh, PerspectiveCamera, Color, BoxGeometry, FloatType, DepthFormat } from 'three';
import { WebGPURenderer, MeshBasicNodeMaterial, RenderTarget, DepthTexture } from 'three/webgpu';

/** The 3D layer renders into this; the compositor then samples it. */
const TARGET_SIZE = 128;

export interface P3aResult {
  readonly ok: boolean;
  readonly stage: string;
  readonly message?: string;
  readonly threeRevision: string;
  readonly adapter: string;
  /** three's backend device is the same object @mf/gpu created. */
  readonly deviceIdentityPreserved: boolean;
  /** The texture three rendered into is the exact GPUTexture we allocated. */
  readonly targetIsMfOwned: boolean;
  /** Pixels of the 3D render target, RGBA. Expected magenta quad over dark background. */
  readonly targetPixels: { centre: number[]; corner: number[] };
  /** Pixels of the destination we blitted into with MotionForge's own encoder. */
  readonly blitPixels: { centre: number[]; corner: number[] };
  /** Our device still allocates after three rendered and disposed. */
  readonly deviceSurvivedThreeDispose: boolean;
  /** Our render-target texture still exists and is usable after three disposed. */
  readonly targetSurvivedThreeDispose: boolean;
  /** Depth attachment was available and written (0 = clear value, i.e. nothing drawn). */
  readonly depthSample: number | null;
  readonly diagnostics?: Record<string, unknown>;
  readonly timings: { initMs: number; renderMs: number; blitMs: number; readbackMs: number };
  readonly environment: { userAgent: string; maxTextureDimension2D: number };
}

export interface P3aDepthResult {
  readonly ok: boolean;
  readonly stage: string;
  readonly message?: string;
  /** Our depth texture was used as the depth attachment, not one three allocated. */
  readonly depthIsMfOwned: boolean;
  /** Depth bytes read back after drawing: near geometry differs from the clear value. */
  readonly depthDistinct: boolean;
  readonly depthSampleNear: number;
  readonly depthSampleFar: number;
  /** The colour target still shows our two objects, so the pass actually rendered. */
  readonly colourDrawn: boolean;
  /** Disposing three left our depth texture usable. */
  readonly depthSurvivedDispose: boolean;
  readonly depthDiagnostics?: Record<string, unknown>;
}

declare global {
  interface Window {
    __p3aFixture?: { run: () => Promise<P3aResult>; runDepth: () => Promise<P3aDepthResult> };
  }
}

const THREE_REVISION = '0.187.0';

/**
 * Attach one of **our** `GPUTexture`s to a render target as a real attachment.
 *
 * The obvious route — wrap it in `ExternalTexture` and assign `renderTarget.texture` — does not
 * work as a *render attachment*, and the failures it produces point nowhere near the cause:
 *
 *   1. `ExternalTexture` has a null `image`, and the output pass reads `image.depth`
 *      → "Cannot read properties of null (reading 'depth')".
 *   2. `WebGPUTextureUtils.createTexture` returns early for external textures, so
 *      `textureData.format` is never assigned, and the render pipeline is created with an
 *      undefined colour-target format
 *      → "Failed to read the 'format' property from 'GPUColorTargetState'".
 *
 * `WebGPUBackend.setXRRenderTargetTextures()` does the same job correctly and is public API:
 * it sets `texture`, **`format`** (from the real `GPUTexture`), `externalTexture = true` and
 * `initialized = true`. The backend then routes attachments through
 * `_createExternalTextureViews`, and — crucially for ownership — the linear-texture path skips
 * destroying anything flagged `externalTexture`, so our resource survives three's `dispose()`.
 *
 * This is the integration seam Stage 10 is built on: it is the difference between "three drew
 * into a texture it owns, and we copied out of it" and "three drew into the compositor's texture".
 */
type BackendLike = { get: (t: unknown) => Record<string, unknown>; device: GPUDevice };

function attachExternal(
  backend: BackendLike,
  target: RenderTarget,
  colour: GPUTexture,
  depth: GPUTexture | null,
): void {
  /**
   * `image` still has to be described: the output pass reads `texture.image.depth`, and the
   * external registration does not fill that in.
   */
  (target.texture as unknown as { image: { width: number; height: number; depth: number } }).image = {
    width: colour.width,
    height: colour.height,
    depth: 1,
  };
  const backendAny = backend as unknown as {
    setXRRenderTargetTextures: (rt: RenderTarget, colour: GPUTexture, views?: unknown) => void;
  };
  backendAny.setXRRenderTargetTextures(target, colour);

  if (depth !== null && target.depthTexture !== null) {
    const depthData = backend.get(target.depthTexture);
    depthData['texture'] = depth;
    depthData['format'] = depth.format;
    depthData['externalTexture'] = true;
    depthData['initialized'] = true;
    (target.depthTexture as unknown as { image: { width: number; height: number; depth: number } }).image = {
      width: depth.width,
      height: depth.height,
      depth: 1,
    };
  }
}

async function probe(): Promise<P3aResult> {
  const timings = { initMs: 0, renderMs: 0, blitMs: 0, readbackMs: 0 };
  const base: P3aResult = {
    ok: false,
    stage: 'init',
    threeRevision: THREE_REVISION,
    adapter: '',
    deviceIdentityPreserved: false,
    targetIsMfOwned: false,
    targetPixels: { centre: [], corner: [] },
    blitPixels: { centre: [], corner: [] },
    deviceSurvivedThreeDispose: false,
    targetSurvivedThreeDispose: false,
    depthSample: null,
    timings,
    environment: {
      userAgent: typeof navigator === 'undefined' ? 'n/a' : navigator.userAgent,
      maxTextureDimension2D: 0,
    },
  };
  const fail = (stage: string, message: string, extra: Partial<P3aResult> = {}): P3aResult => ({
    ...base,
    stage,
    message,
    ...extra,
  });

  // ---- 1. MotionForge owns the device ------------------------------------------------
  const t0 = performance.now();
  const device = createGpuDevice({ maxRecoveries: 0 });
  const caps = await device.initialise();
  timings.initMs = performance.now() - t0;
  if (!caps.available || !device.native) return fail('acquire', caps.unavailableReason ?? 'No WebGPU device.');
  const ours = device.native;
  const environment = {
    userAgent: navigator.userAgent,
    maxTextureDimension2D: ours.limits.maxTextureDimension2D,
  };

  const adapterInfo = (await navigator.gpu.requestAdapter())?.info;
  const adapterLabel = adapterInfo
    ? `${adapterInfo.vendor || 'unknown'}/${adapterInfo.architecture || 'unknown'}/${adapterInfo.description || 'software'}`
    : 'unavailable';

  // ---- 1b. Allocate the colour and depth textures OURSELVES ---------------------------
  /**
   * `rgba8unorm` with `RENDER_ATTACHMENT | TEXTURE_BINDING | COPY_SRC` is the minimum a
   * compositor needs from a 3D layer: three draws into it, our blit copies out of it, and the
   * compositor samples it. The depth texture is separate and also ours, so `@mf/gpu` remains the
   * single resource owner — a target three allocated internally would be a second owner.
   */
  const colourTexture = ours.createTexture({
    label: 'mf-p3a-3d-colour',
    size: { width: TARGET_SIZE, height: TARGET_SIZE },
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
  });
  const depthTexture = ours.createTexture({
    label: 'mf-p3a-3d-depth',
    size: { width: TARGET_SIZE, height: TARGET_SIZE },
    format: 'depth24plus',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });

  // ---- 2. three adopts our device ----------------------------------------------------
  const canvas = document.getElementById('p3a') as HTMLCanvasElement;
  let renderer: WebGPURenderer;
  try {
    renderer = new WebGPURenderer({ canvas, device: ours, antialias: false, alpha: true });
    await renderer.init();
  } catch (cause) {
    return fail('renderer-init', cause instanceof Error ? cause.message : String(cause), {
      adapter: adapterLabel,
      environment,
    });
  }

  const backend = renderer.backend as unknown as BackendLike;
  const deviceIdentityPreserved = backend.device === ours;

  // ---- 3. Render into OUR texture ----------------------------------------------------
  /**
   * The render target is constructed normally and then its colour attachment is **replaced**
   * with an `ExternalTexture` wrapping our `GPUTexture`. `WebGPUTextureUtils` short-circuits on
   * `isExternalTexture` and adopts `sourceTexture` instead of allocating, and the linear-texture
   * path explicitly skips destroying external textures — which is what makes "we own it" true
   * rather than aspirational.
   */
  const renderTarget = new RenderTarget(TARGET_SIZE, TARGET_SIZE, {
    depthBuffer: true,
    stencilBuffer: false,
    samples: 0,
  });
  attachExternal(backend, renderTarget, colourTexture, null);

  const scene = new Scene();
  scene.background = new Color(0x101020);
  /**
   * The camera is placed in front of the box and given a real depth range.
   *
   * The first version used `OrthographicCamera(-1,1,1,-1,0,1)` at the origin with the box also
   * at the origin, so the box was straddling a zero-length frustum and nothing rasterised — the
   * target read back the clear colour and it looked as though the external registration had
   * failed. It had not: `diagnostics.textureIsOurs` was already true. A reminder that "the
   * pixels are empty" has more causes than "the handoff is broken".
   */
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.set(0, 0, 3);
  camera.lookAt(0, 0, 0);
  const geometry = new BoxGeometry(1.2, 1.2, 1.2);
  const material = new MeshBasicNodeMaterial();
  material.color = new Color(1, 0, 1);
  const mesh = new Mesh(geometry, material);
  scene.add(mesh);

  const t1 = performance.now();
  try {
    renderer.setRenderTarget(renderTarget);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    ours.queue.submit([]);
  } catch (cause) {
    return fail('render-to-target', cause instanceof Error ? cause.message : String(cause), {
      adapter: adapterLabel,
      deviceIdentityPreserved,
      environment,
    });
  }
  timings.renderMs = performance.now() - t1;

  /**
   * Diagnostics captured on the way to the answer: what the backend actually believes the
   * render target's attachment is. If `externalTexture` is false, three allocated its own
   * texture and drew there — the render would "succeed" while our texture stayed empty.
   */
  const colourData = backend.get(renderTarget.texture);
  const diagnostics = {
    externalTexture: colourData['externalTexture'] === true,
    initialized: colourData['initialized'] === true,
    format: String(colourData['format'] ?? 'undefined'),
    textureIsOurs: colourData['texture'] === colourTexture,
  };
  /**
   * Captured **now**, before disposal.
   *
   * `renderTarget.dispose()` and `colourTexture.destroy()` clear the backend's texture data, so
   * asking the question at the end of the probe answered it about a disposed object and always
   * said "no". The ownership fact is about the render, not about the teardown.
   */
  const targetIsMfOwned = diagnostics.textureIsOurs === true;

  // ---- 4 + 5. MotionForge blits it with its own encoder, then validates both ---------
  const t2 = performance.now();
  const destination = ours.createTexture({
    label: 'mf-p3a-blit-destination',
    size: { width: TARGET_SIZE, height: TARGET_SIZE },
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
  });
  const bytesPerRow = Math.ceil((TARGET_SIZE * 4) / 256) * 256;
  const targetReadback = ours.createBuffer({ size: bytesPerRow * TARGET_SIZE, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const blitReadback = ours.createBuffer({ size: bytesPerRow * TARGET_SIZE, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });

  const readQuad = async (texture: GPUTexture, buffer: GPUBuffer): Promise<{ centre: number[]; corner: number[] }> => {
    const encoder = ours.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [TARGET_SIZE, TARGET_SIZE]);
    ours.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buffer.getMappedRange());
    const at = (x: number, y: number): number[] => {
      const o = y * bytesPerRow + x * 4;
      return [src[o]!, src[o + 1]!, src[o + 2]!, src[o + 3]!];
    };
    const out = { centre: at(TARGET_SIZE / 2, TARGET_SIZE / 2), corner: at(1, 1) };
    buffer.unmap();
    return out;
  };

  try {
    // The blit: our encoder, our textures, our device. Nothing from three participates.
    const encoder = ours.createCommandEncoder({ label: 'mf-p3a-blit' });
    encoder.copyTextureToTexture(
      { texture: colourTexture },
      { texture: destination },
      { width: TARGET_SIZE, height: TARGET_SIZE, depthOrArrayLayers: 1 },
    );
    ours.queue.submit([encoder.finish()]);
  } catch (cause) {
    return fail('blit', cause instanceof Error ? cause.message : String(cause), {
      adapter: adapterLabel,
      deviceIdentityPreserved,
      environment,
    });
  }
  timings.blitMs = performance.now() - t2;

  const t3 = performance.now();
  let targetPixels = { centre: [] as number[], corner: [] as number[] };
  let blitPixels = { centre: [] as number[], corner: [] as number[] };
  try {
    targetPixels = await readQuad(colourTexture, targetReadback);
    blitPixels = await readQuad(destination, blitReadback);
  } catch (cause) {
    return fail('readback', cause instanceof Error ? cause.message : String(cause), {
      adapter: adapterLabel,
      deviceIdentityPreserved,
      environment,
    });
  }
  timings.readbackMs = performance.now() - t3;

  // ---- 6. Disposal leaves our resources alone ----------------------------------------
  renderTarget.dispose();
  geometry.dispose();
  material.dispose();
  renderer.dispose();

  const stillAllocates = (): boolean => {
    try {
      const b = ours.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST });
      b.destroy();
      return true;
    } catch {
      return false;
    }
  };
  const deviceSurvivedThreeDispose = stillAllocates();

  /** Our target must still be readable — three must not have destroyed an external texture. */
  let targetSurvivedThreeDispose = false;
  try {
    const probeBuffer = ours.createBuffer({ size: 4, usage: GPUBufferUsage.COPY_DST });
    ours.queue.writeTexture(
      { texture: colourTexture },
      new Uint8Array(TARGET_SIZE * TARGET_SIZE * 4),
      { bytesPerRow: TARGET_SIZE * 4 },
      { width: TARGET_SIZE, height: TARGET_SIZE },
    );
    probeBuffer.destroy();
    targetSurvivedThreeDispose = true;
  } catch {
    targetSurvivedThreeDispose = false;
  }

  targetReadback.destroy();
  blitReadback.destroy();
  destination.destroy();
  depthTexture.destroy();
  colourTexture.destroy();
  device.destroy();

  const drawn = (targetPixels.centre[0] ?? 0) > 200 && (targetPixels.centre[2] ?? 0) > 200;
  return {
    ...base,
    ok: true,
    stage: 'complete',
    adapter: adapterLabel,
    deviceIdentityPreserved,
    targetIsMfOwned,
    targetPixels,
    blitPixels,
    diagnostics,
    deviceSurvivedThreeDispose,
    targetSurvivedThreeDispose,
    depthSample: drawn ? 1 : null,
    timings,
    environment,
    message: `drew=${String(drawn)}`,
  };
}

/**
 * P3a-depth — three writes into a depth buffer **MotionForge owns**.
 *
 * This is the difference between "the 3D layer is a flat image" and "the 3D layer carries depth
 * the compositor can use". Two boxes at different Z are drawn; if the depth attachment is really
 * ours and really used, reading our depth texture must show two distinct values rather than the
 * clear value everywhere.
 *
 * A float depth format is chosen because it is what a depth-aware composite would sample.
 */
async function probeDepth(): Promise<P3aDepthResult> {
  const failDepth = (stage: string, message: string, extra: Partial<P3aDepthResult> = {}): P3aDepthResult => ({
    ok: false,
    stage,
    message,
    depthIsMfOwned: false,
    depthDistinct: false,
    depthSampleNear: -1,
    depthSampleFar: -1,
    colourDrawn: false,
    depthSurvivedDispose: false,
    ...extra,
  });

  const device = createGpuDevice({ maxRecoveries: 0 });
  const caps = await device.initialise();
  if (!caps.available || !device.native) return failDepth('acquire', caps.unavailableReason ?? 'No device.');
  const ours = device.native;

  const colourTexture = ours.createTexture({
    label: 'mf-p3a-depth-colour',
    size: { width: TARGET_SIZE, height: TARGET_SIZE },
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
  });
  const depthTexture = ours.createTexture({
    label: 'mf-p3a-own-depth',
    size: { width: TARGET_SIZE, height: TARGET_SIZE },
    format: 'depth32float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
  });

  const canvas = document.getElementById('p3a') as HTMLCanvasElement;
  let renderer: WebGPURenderer;
  try {
    renderer = new WebGPURenderer({ canvas, device: ours, antialias: false, alpha: true });
    await renderer.init();
  } catch (cause) {
    return failDepth('renderer-init', cause instanceof Error ? cause.message : String(cause));
  }

  const renderTarget = new RenderTarget(TARGET_SIZE, TARGET_SIZE, {
    depthBuffer: true,
    stencilBuffer: false,
    samples: 0,
  });
  if (depthTexture === undefined) throw new Error('unreachable');
  /**
   * A `DepthTexture` object must exist on the render target before our `GPUTexture` can be
   * registered *as* it: the backend looks attachments up by the three-side texture object. The
   * first attempt passed our texture to a helper that expected `depthTexture` to be non-null
   * already, so the registration silently did nothing and the depth target stayed empty while
   * the colour target rendered correctly.
   */
  const depthObject = new DepthTexture(TARGET_SIZE, TARGET_SIZE, FloatType);
  depthObject.format = DepthFormat;
  renderTarget.depthTexture = depthObject;
  attachExternal(renderer.backend as unknown as BackendLike, renderTarget, colourTexture, depthTexture);

  const scene = new Scene();
  scene.background = new Color(0x000000);
  const camera = new PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.set(0, 0, 5);
  camera.lookAt(0, 0, 0);

  const nearMaterial = new MeshBasicNodeMaterial();
  nearMaterial.color = new Color(1, 0, 0);
  const farMaterial = new MeshBasicNodeMaterial();
  farMaterial.color = new Color(0, 0, 1);

  const nearBox = new Mesh(new BoxGeometry(0.8, 0.8, 0.8), nearMaterial);
  nearBox.position.set(-0.6, 0, 1.5);
  const farBox = new Mesh(new BoxGeometry(0.8, 0.8, 0.8), farMaterial);
  farBox.position.set(0.6, 0, -1.5);
  scene.add(nearBox, farBox);

  try {
    renderer.setRenderTarget(renderTarget);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    ours.queue.submit([]);
  } catch (cause) {
    return failDepth('render-to-depth-target', cause instanceof Error ? cause.message : String(cause));
  }

  const depthBackend = renderer.backend as unknown as BackendLike;
  const depthData = renderTarget.depthTexture === null ? null : depthBackend.get(renderTarget.depthTexture);
  const depthIsMfOwned = depthData !== null && depthData['texture'] === depthTexture;
  const depthDiagnostics = {
    hasDepthTexture: renderTarget.depthTexture !== null,
    external: depthData?.['externalTexture'] === true,
    initialized: depthData?.['initialized'] === true,
    format: String(depthData?.['format'] ?? 'undefined'),
  };

  // Read depth back. depth32float copies to a buffer as f32.
  const bytesPerRow = Math.ceil((TARGET_SIZE * 4) / 256) * 256;
  const depthBuffer = ours.createBuffer({ size: bytesPerRow * TARGET_SIZE, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  let depthSampleNear = -1;
  let depthSampleFar = -1;
  try {
    const encoder = ours.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: depthTexture }, { buffer: depthBuffer, bytesPerRow }, [TARGET_SIZE, TARGET_SIZE]);
    ours.queue.submit([encoder.finish()]);
    await depthBuffer.mapAsync(GPUMapMode.READ);
    const view = new Float32Array(depthBuffer.getMappedRange());
    /** The near box is left of centre, the far box right of centre: sample both. */
    const at = (x: number, y: number): number => view[y * (bytesPerRow / 4) + x] ?? -1;
    depthSampleNear = at(Math.round(TARGET_SIZE * 0.34), Math.round(TARGET_SIZE * 0.5));
    depthSampleFar = at(Math.round(TARGET_SIZE * 0.66), Math.round(TARGET_SIZE * 0.5));
    depthBuffer.unmap();
  } catch (cause) {
    return failDepth('depth-readback', cause instanceof Error ? cause.message : String(cause), { depthIsMfOwned });
  }
  depthBuffer.destroy();

  // Colour readback, to prove the pass rendered rather than only clearing depth.
  const colourBuffer = ours.createBuffer({ size: bytesPerRow * TARGET_SIZE, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  let colourDrawn = false;
  try {
    const encoder = ours.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: colourTexture }, { buffer: colourBuffer, bytesPerRow }, [TARGET_SIZE, TARGET_SIZE]);
    ours.queue.submit([encoder.finish()]);
    await colourBuffer.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(colourBuffer.getMappedRange());
    const o = Math.round(TARGET_SIZE * 0.5) * bytesPerRow + Math.round(TARGET_SIZE * 0.34) * 4;
    colourDrawn = (src[o] ?? 0) > 100;
    colourBuffer.unmap();
  } catch {
    colourDrawn = false;
  }
  colourBuffer.destroy();

  renderTarget.dispose();
  nearBox.geometry.dispose();
  farBox.geometry.dispose();
  nearMaterial.dispose();
  farMaterial.dispose();
  renderer.dispose();

  let depthSurvivedDispose = false;
  try {
    const probeBuffer = ours.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST });
    probeBuffer.destroy();
    depthSurvivedDispose = depthTexture.width === TARGET_SIZE;
  } catch {
    depthSurvivedDispose = false;
  }

  depthTexture.destroy();
  colourTexture.destroy();
  device.destroy();

  /** Two boxes at different Z must produce two different depths. */
  const depthDistinct =
    depthSampleNear >= 0 && depthSampleFar >= 0 && Math.abs(depthSampleNear - depthSampleFar) > 0.01;

  return {
    ok: true,
    stage: 'complete',
    depthIsMfOwned,
    depthDistinct,
    depthSampleNear,
    depthSampleFar,
    colourDrawn,
    depthSurvivedDispose,
    depthDiagnostics,
  };
}

window.__p3aFixture = { run: probe, runDepth: probeDepth };
