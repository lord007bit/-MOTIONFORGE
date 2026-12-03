/**
 * The three.js bridge — the one app module that imports three.
 *
 * ## What this file is for
 *
 * `@mf/scene3d` builds scene graphs but must not import a renderer; the runtime owns a device but
 * must not import three. This module is where the two meet, and it is deliberately the only such
 * place. Everything it does is pinned to the three revision recorded in ADR-0005 (0.187.0), and
 * every internal API it touches is named in a comment so a version bump has a checklist.
 *
 * ## The external-texture attachment, and why it is fragile
 *
 * Three's `WebGPURenderer` creates its own textures for a render target. To draw into a texture
 * **MF** owns — which is what keeps memory accounting and disposal in one place — the backend has
 * to be told that this target's colour (and depth) come from outside:
 *
 *     backend.setXRRenderTargetTextures(renderTarget, colourTexture, depthTexture?)
 *
 * P3a exercised exactly this path in the installed revision and proved: the texture is written,
 * readback matches, and three does **not** destroy it on renderer disposal (it destroys the views
 * it made). That last property is the ownership guarantee, and it is why disposal here never
 * calls `texture.destroy()`.
 *
 * This is a `setXR…` API being used for a non-XR purpose. That is a real smell and it is recorded
 * as a constraint in ADR-0005 rather than glossed: the alternative (an `ExternalTexture` node
 * material) was tried first and failed, which is how the XR path came to be the accepted one.
 */
import {
  ClippingGroup, Plane, Vector3, type Scene, type Camera, RenderTarget, DepthTexture, FloatType, DepthFormat, WebGPURenderer,
  DirectRenderPipeline, ACESFilmicToneMapping, AgXToneMapping, NeutralToneMapping, ReinhardToneMapping, LinearSRGBColorSpace,
  type ToneMapping,
} from 'three/webgpu';
import type { WebGPURenderer as RendererType } from 'three/webgpu';
import type { ThreeBridge } from '../../platform/scene3d-runtime';
import type { Scene3DRendererLike } from '@mf/scene3d';

/** Thrown when three's internals do not look the way the pinned revision expects. */
export class ThreeBridgeUnavailable extends Error {
  constructor(detail: string) {
    super(`three.js bridge unavailable: ${detail}`);
    this.name = 'ThreeBridgeUnavailable';
  }
}

/**
 * Create a `WebGPURenderer` on an existing device.
 *
 * `forceWebGL: false` is explicit: a silent WebGL2 fallback would change the colour pipeline and
 * the shadow behaviour without saying so, and the P3b measurement is why that path is not the
 * default (ADR-0005).
 */
export async function createThreeBridge(device: GPUDevice): Promise<ThreeBridge> {
  const renderer = new WebGPURenderer({
    device,
    /**
     * No canvas is passed. A canvas would make the renderer own a swap chain and a drawing
     * surface, and then "what is being rendered into" would depend on DOM timing. Everything is
     * drawn into an explicit target instead.
     */
    alpha: true,
    antialias: false,
    /**
     * Antialiasing is off and MSAA is not requested on the target: at 1× the target already
     * matches the display, and the compositor's own filtering handles the 2×-DPR case. A second
     * resolve pass costs a full-screen read for a difference the golden fixtures would show only
     * at silhouettes.
     */
    forceWebGL: false,
  });
  await renderer.init();

  const backend = renderer.backend as unknown as {
    isWebGPUBackend?: boolean;
    setXRRenderTargetTextures?: (target: RenderTarget, colour: GPUTexture, depth?: unknown) => void;
  };
  if (!backend.isWebGPUBackend) {
    throw new ThreeBridgeUnavailable('the renderer did not create a WebGPU backend');
  }
  if (typeof backend.setXRRenderTargetTextures !== 'function') {
    throw new ThreeBridgeUnavailable(
      'backend.setXRRenderTargetTextures is missing; the installed three revision changed and the P3a route must be re-measured',
    );
  }

  return new ThreeBridgeImpl(renderer, backend, device);
}

class ThreeBridgeImpl implements ThreeBridge {
  readonly renderer: Scene3DRendererLike & { dispose(): void; info?: { render?: { calls?: number } } };
  private readonly three: RendererType;
  private readonly backend: {
    setXRRenderTargetTextures?: (target: RenderTarget, colour: GPUTexture, depth?: unknown) => void;
  };
  private readonly renderTargets = new Map<GPUTexture, RenderTarget>();
  /**
   * The MF-owned texture behind each three `RenderTarget`.
   *
   * Recorded at attach time because the reverse lookup is **not** reliable: three's
   * `RenderTarget.textures[0]` is a three `Texture` wrapper, not the `GPUTexture` MF registered
   * through `setXRRenderTargetTextures`. Reading `renderTarget.textures[0]` and handing it to
   * `copyTextureToBuffer` throws
   *
   *   Failed to convert value to 'GPUTexture'
   *
   * — a message that names neither three nor the attachment, which is why this is worth a map
   * rather than a cast. It is the same class of problem the P3a probe hit (`textureData` never
   * gets a `format`), and the same fix: keep the resource that actually belongs to MF.
   */
  private readonly depthTextures = new Map<GPUTexture, GPUTexture>();
  private readonly ownedTextures = new Map<unknown, GPUTexture>();
  private readonly device: GPUDevice;

  constructor(
    renderer: RendererType,
    backend: {
      setXRRenderTargetTextures?: (target: RenderTarget, colour: GPUTexture, depth?: unknown) => void;
    },
    device: GPUDevice,
  ) {
    this.three = renderer;
    this.backend = backend;
    this.device = device;
    this.renderer = renderer as unknown as ThreeBridgeImpl['renderer'];
    /**
     * Tone mapping (F3) is offered on the renderer object itself because `renderScene` receives
     * the renderer, not the bridge. A method on this instance, stated here, rather than a subclass
     * of three's renderer: the bridge is the one module that may know three's classes.
     */
    (this.renderer as { renderToneMapped?: Scene3DRendererLike['renderToneMapped'] }).renderToneMapped = (scene, camera, target, mapping) => {
      this.renderToneMapped(scene as Scene, camera as Camera, target as RenderTarget, mapping);
    };
  }

  private pipeline: DirectRenderPipeline | null = null;

  /**
   * Draw with a tone-mapping curve into a render target (F3).
   *
   * three's renderer applies `toneMapping` only to its **output** target, through a full-screen
   * pass from an intermediate buffer when the output is the canvas. Two of its facts make the
   * target route work without that pass:
   *
   *  - `setOutputRenderTarget(target)` makes the target count as output, so `toneMapping` applies;
   *  - `DirectRenderPipeline` applies output processing in each material's shader instead of in a
   *    second pass (what three's WebGL renderer always did), and renders straight into the target.
   *
   * So the render goes into the same target, with the same blending and depth, as an untone-mapped
   * one; only material colours change. The solid background colour is a clear, not a material, and
   * stays the authored value. `outputColorSpace` is set to linear because the target is
   * `rgba8unorm-srgb` and encodes on write (BUG-45): the default (sRGB) would encode twice.
   *
   * Every renderer setting touched is restored, so the next untone-mapped render is unchanged.
   */
  private renderToneMapped(scene: Scene, camera: Camera, target: RenderTarget, mapping: { readonly operator: 'aces' | 'agx' | 'neutral' | 'reinhard'; readonly exposure: number }): void {
    const three = this.three;
    const curve: Record<typeof mapping.operator, ToneMapping> = {
      aces: ACESFilmicToneMapping,
      agx: AgXToneMapping,
      neutral: NeutralToneMapping,
      reinhard: ReinhardToneMapping,
    };
    const previous = {
      toneMapping: three.toneMapping,
      exposure: three.toneMappingExposure,
      colorSpace: three.outputColorSpace,
      output: three.getOutputRenderTarget(),
    };
    three.toneMapping = curve[mapping.operator];
    three.toneMappingExposure = 2 ** mapping.exposure;
    three.outputColorSpace = LinearSRGBColorSpace;
    three.setOutputRenderTarget(target);
    three.setRenderTarget(target);
    try {
      this.pipeline ??= new DirectRenderPipeline(three);
      this.pipeline.render(scene, camera);
    } finally {
      three.toneMapping = previous.toneMapping;
      three.toneMappingExposure = previous.exposure;
      three.outputColorSpace = previous.colorSpace;
      three.setOutputRenderTarget(previous.output);
    }
  }

  attachTarget(texture: GPUTexture, width: number, height: number, useDepth: boolean): unknown {
    const existing = this.renderTargets.get(texture);
    if (existing) return existing;

    const target = new RenderTarget(width, height, {
      /**
       * Enable the depth test whenever an attachment is requested. A depthTexture property
       * with depthBuffer=false is insufficient: far geometry then overwrites near geometry.
       */
      depthBuffer: useDepth,
      stencilBuffer: false,
      samples: 0,
    });

    let depth: DepthTexture | null = null;
    let gpuDepth: GPUTexture | null = null;
    if (useDepth) {
      depth = new DepthTexture(width, height, FloatType);
      depth.format = DepthFormat;
      target.depthTexture = depth;
      gpuDepth = this.device.createTexture({
        label: 'mf-scene3d-depth', size: [width, height], format: 'depth32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.depthTextures.set(texture, gpuDepth);
    }

    /**
     * `target.texture.image` must be described **before** attaching.
     *
     * three's output pass reads `texture.image.depth` to decide whether it is rendering to a
     * layered target, and the external registration does not fill that in. Omitting it produces
     * "Cannot read properties of null (reading 'depth')" from inside the output pass — a message
     * that names neither the integration nor the fix. This is exactly the first failure recorded
     * in `gpu-fixtures/p3a-target.ts`; the bridge is repeating the probe's sequence deliberately,
     * because that sequence is the measured, working one.
     */
    (target.texture as unknown as { image: { width: number; height: number; depth: number } }).image = {
      width,
      height,
      depth: 1,
    };
    this.backend.setXRRenderTargetTextures!(target, texture);

    if (depth) {
      /**
       * The depth attachment needs the same explicit registration the colour attachment got.
       *
       * `setXRRenderTargetTextures` registers the colour texture fully but leaves the depth
       * texture's backend record without a `format`, so the depth pipeline is created with an
       * undefined format. Setting these four fields is what the P3a probe does, and what makes
       * `readRenderTargetPixelsAsync` on the colour target stop throwing
       * "Cannot read properties of undefined (reading 'format')".
       */
      const backendWithGet = this.backend as unknown as { get?: (t: unknown) => Record<string, unknown> };
      const depthData = backendWithGet.get?.(depth);
      if (depthData) {
        depthData['texture'] = gpuDepth;
        depthData['format'] = 'depth32float';
        depthData['externalTexture'] = true;
        depthData['initialized'] = true;
      }
      (depth as unknown as { image: { width: number; height: number; depth: number } }).image = {
        width,
        height,
        depth: 1,
      };
    }

    this.renderTargets.set(texture, target);
    this.ownedTextures.set(target, texture);
    return target;
  }

  /**
   * Read the rendered texture back **with MF's device**, not with three's helper.
   *
   * `renderer.readRenderTargetPixelsAsync()` cannot be used for an externally-attached texture:
   * it delegates to `WebGPUTextureUtils.copyTextureToBuffer`, which reads
   * `textureData.textureDescriptorGPU.format`. External registration never sets that descriptor,
   * so the call throws "Cannot read properties of undefined (reading 'format')" — from a stack
   * four layers below the actual cause. The P3a probe never hit this because it always did its
   * own readback; this bridge's first implementation did not, and learned the same lesson.
   *
   * So: a real `copyTextureToBuffer` on the device MF owns, with 256-byte row padding removed.
   * This is also the *correct* ownership arrangement — the texture belongs to MF, so MF reads it.
   * Nothing here asks three to introspect a resource it does not own.
   */
  async readTarget(target: unknown, width: number, height: number): Promise<Uint8ClampedArray> {
    /**
     * The texture to read is the one MF attached, found through the map recorded at attach time.
     *
     * Falling back to `renderTarget.textures[0]` would reintroduce the `Failed to convert value to
     * 'GPUTexture'` throw, so an unknown target is reported as an error naming the cause instead of
     * being cast and attempting the copy.
     */
    const texture = this.ownedTextures.get(target);
    if (!texture) {
      throw new Error('scene3d readback: this render target was not attached by this bridge, so its GPU texture is unknown');
    }
    const device = this.device;
    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const buffer = device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const encoder = device.createCommandEncoder({ label: 'mf-scene3d-readback' });
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [width, height]);
    device.queue.submit([encoder.finish()]);
    /**
     * `mapAsync` **never settles** when the source texture has been destroyed; it does not reject
     * and it does not resolve. A copy from a dead texture is therefore a hang, not an error, and it
     * is the failure mode that made a 3D export freeze with no message at all.
     *
     * Racing it against a deadline converts the hang back into a reportable failure. Five seconds is
     * three orders of magnitude above a real readback of this size on the slowest backend this
     * project tests (SwiftShader: ~800 ms for the whole render *including* the readback), so the
     * timeout cannot fire on a slow-but-working GPU.
     */
    const mapped = await Promise.race([
      buffer.mapAsync(GPUMapMode.READ).then(() => true),
      new Promise<boolean>((resolve) => { setTimeout(() => { resolve(false); }, 5_000); }),
    ]);
    if (!mapped) {
      buffer.destroy();
      throw new Error(
        `scene3d readback stalled for ${String(width)}x${String(height)}: the copy never completed. ` +
          'The render target was most likely destroyed by a concurrent render at a different size.',
      );
    }
    const padded = new Uint8Array(buffer.getMappedRange());
    const out = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row += 1) {
      out.set(padded.subarray(row * bytesPerRow, row * bytesPerRow + width * 4), row * width * 4);
    }
    buffer.unmap();
    buffer.destroy();
    return out;
  }

  /** Temporarily wrap scene roots, preserving identity/order and restoring even on render failure. */
  partition(sceneValue: unknown, cameraValue: unknown, distance: number, side: 'far' | 'near'): () => void {
    const scene = sceneValue as Scene;
    const camera = cameraValue as Camera;
    camera.updateMatrixWorld(true);
    const group = new ClippingGroup();
    group.clipShadows = false;
    const sign = side === 'far' ? -1 : 1;
    group.clippingPlanes = [new Plane(new Vector3(0, 0, sign), sign * distance).applyMatrix4(camera.matrixWorld)];
    const children = [...scene.children];
    for (const child of children) group.add(child);
    scene.add(group);
    return () => {
      scene.remove(group);
      for (const child of children) scene.add(child);
    };
  }

  /** Release bridge-owned attachments; caller still owns the color texture. */
  releaseTarget(texture: GPUTexture): void {
    const target = this.renderTargets.get(texture);
    if (target) { target.dispose(); this.ownedTextures.delete(target); }
    this.depthTextures.get(texture)?.destroy();
    this.depthTextures.delete(texture);
    this.renderTargets.delete(texture);
  }

  dispose(): void {
    for (const texture of [...this.renderTargets.keys()]) this.releaseTarget(texture);
    this.three.dispose();
  }
}
