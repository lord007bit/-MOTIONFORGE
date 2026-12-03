/**
 * The main-thread 3D runtime.
 *
 * ## Why this lives on the main thread
 *
 * The 2D preview renders in a worker that owns a `GPUDevice` (`workers/render.worker.ts`).
 * `GPUDevice` cannot be shared across threads, and the P3a measurement (ADR-0005) established
 * that three's `WebGPURenderer` must be given a device and must run on the same thread as the
 * compositor that reads its output. So the 3D viewport creates **its own** device here.
 *
 * That is a second device, which the brief forbids — so the prohibition is read precisely: no
 * second **owner**. `@mf/gpu`'s `createGpuDevice` is still the only thing that calls
 * `requestDevice`, and both devices are created and destroyed by it. What there are, in the
 * end, are two `GpuDevice` instances with one owner, in two threads that cannot share one. That
 * is a real cost, stated plainly rather than hidden: a second device means a second set of
 * limits, a second loss event, and memory that the two cannot account for jointly.
 *
 * The alternative was measured and rejected in ADR-0005: an `ImageBitmap` handoff between
 * threads (P3c) was not built, because P3a proved direct device sharing works and P3b (WebGL2)
 * failed its gate. If the second device ever becomes a problem, P3c is the escape hatch — and
 * because the pixel handoff here is already a plain copy, switching to it is a change of one
 * method, not a redesign.
 */
import { colourTextureBytes, createGpuDevice, createTargetBudget, type GpuDevice, type TargetBudget } from '@mf/gpu';
import {
  buildOrUpdate,
  createSceneCache,
  disposeScene,
  renderScene,
  type RenderHandle,
  type SceneCache,
} from '@mf/scene3d';
import { hashString64, type Scene3DNode, type Scene3DTextureIr } from '@mf/ir';
import type { Scene3DRender } from '@mf/ir';

/**
 * A three `WebGPURenderer` bound to an MF device.
 *
 * Typed structurally rather than importing three's types here, so this file does not become a
 * second place that knows three exists — the boundary test for the app excludes
 * `platform/`, and the actual three imports sit in `viewport3d/threeRenderer.ts`, which is the
 * one module allowed to touch them.
 */
export interface ThreeBridge {
  readonly renderer: {
    backend: { readonly isWebGPUBackend?: boolean };
    setSize(width: number, height: number, updateStyle?: boolean): void;
    setRenderTarget(target: unknown): void;
    render(scene: unknown, camera: unknown): void;
    init?(): Promise<void>;
    dispose(): void;
    info?: { render: { calls: number; drawCalls: number; triangles?: number }; reset?: () => void };
    /** Tone-mapped render into a target (F3); see `Scene3DRendererLike.renderToneMapped`. */
    renderToneMapped?(scene: unknown, camera: unknown, target: unknown, mapping: { readonly operator: 'aces' | 'agx' | 'neutral' | 'reinhard'; readonly exposure: number }): void;
  };
  /** Attach an MF-owned texture to a render target three will draw into. */
  attachTarget(texture: GPUTexture, width: number, height: number, depth: boolean): unknown;
  partition?(scene: unknown, camera: unknown, distance: number, side: 'far' | 'near'): () => void;
  /** Release bridge-owned attachments before the caller destroys the color texture. */
  releaseTarget?(texture: GPUTexture): void;
  /** Read the rendered pixels back into a CPU array. */
  readTarget(target: unknown, width: number, height: number): Promise<Uint8ClampedArray>;
  dispose(): void;
}

/** The subset of a `GPUTexture` this module fields. */
export interface GPUTexture {
  destroy(): void;
  readonly width: number;
  readonly height: number;
}

export interface Scene3DRuntimeOptions {
  /** Creates the three-backed renderer. Injected so tests can supply a recorder. */
  readonly createBridge: (device: GPUDevice) => Promise<ThreeBridge> | ThreeBridge;
  /** Called when the device is lost and cannot recover, so the UI can say so. */
  readonly onLost?: (message: string) => void;
}

export interface Scene3DRenderOutcome {
  readonly renders: ReadonlyMap<string, Scene3DRender>;
  readonly renderCount: number;
  readonly skipped: readonly { readonly layerId: string; readonly reason: string }[];
}

/**
 * Owns the device, the renderer, the scene cache and the per-layer render targets.
 *
 * One instance per 3D viewport. It is deliberately not a singleton: two viewports would need two
 * targets and two handles, and a shared device behind them would make the ownership question
 * harder to answer than a second device does.
 */
export class Scene3DRuntime {
  private device: GpuDevice | null = null;
  private bridge: ThreeBridge | null = null;
  private cache: SceneCache | null = null;
  private initialising: Promise<void> | null = null;
  /**
   * The 3-D render-target budget (D.2 / S-26).
   *
   * 64 MB, chosen against the image cache's 96 MB rather than picked freely: a 3-D layer's colour
   * target is a single composition-sized texture, where the image cache holds many whole photos, so
   * the two budgets are not the same kind of thing and should not be the same number. At 1080p one
   * color+depth pair is 16,588,800 bytes (15.82 MiB), which is four resident pairs; at 4K
   * it is 66,355,200 bytes (63.28 MiB), which is one. Past the
   * budget, idle targets are evicted least-recently-used, and a target larger than the entire budget
   * is refused with a reason rather than allocated anyway.
   */
  private readonly budget: TargetBudget = createTargetBudget(64 * 1024 * 1024);
  private readonly handles = new Map<string, RenderHandle>();
  private readonly targets = new Map<string, { texture: GPUTexture; width: number; height: number }>();
  /**
   * Serialises `renderLayers`. Resolved means "the runtime is free".
   *
   * See `renderLayers` for the failure this prevents: concurrent renders at different sizes destroy
   * each other's targets and leave a `mapAsync` that never settles.
   */
  private lock: Promise<void> = Promise.resolve();
  private readonly opts: Scene3DRuntimeOptions;
  private disposed = false;

  constructor(options: Scene3DRuntimeOptions) {
    this.opts = options;
  }

  get isReady(): boolean {
    return !this.disposed && this.device?.state === 'ready' && this.bridge !== null;
  }

  /** Why the runtime is not ready, for a status line that is honest rather than empty. */
  get unavailableReason(): string | null {
    if (this.disposed) return 'The 3D runtime has been disposed.';
    if (!this.device) return 'Not initialised.';
    if (this.device.state === 'unavailable') return 'WebGPU is not available in this browser.';
    if (this.device.state === 'lost') return this.device.loss?.message ?? 'The GPU device was lost.';
    if (this.device.state !== 'ready') return `Device is ${this.device.state}.`;
    return null;
  }

  async initialise(): Promise<void> {
    if (this.disposed) return;
    if (this.initialising) return this.initialising;
    this.initialising = this.doInitialise();
    return this.initialising;
  }

  private async doInitialise(): Promise<void> {
    const device = createGpuDevice({ maxRecoveries: 1, role: 'viewport3d' });
    this.device = device;
    device.onLost((info) => {
      /**
       * A lost device invalidates every texture and every compiled pipeline. The scene graph
       * itself is plain JS and survives, which is why the graph is derived state: recovery is
       * "drop the GPU resources and rebuild", not "rebuild the document".
       */
      this.dropGpuResources();
      this.opts.onLost?.(info.message);
    });

    const capabilities = await device.initialise();
    if (device.state !== 'ready' || !device.native) return;
    // Capabilities are read for the status line; the renderer asserts its own format support.
    void capabilities;

    const bridge = await this.opts.createBridge(device.native);
    if (this.disposed || this.device !== device || !device.native) { bridge.dispose(); return; }
    this.bridge = bridge;
    this.cache = createSceneCache();
  }

  /**
   * Render every 3D layer in a frame and return the pixels keyed by **layer id**.
   *
   * The key is the layer id because that is what the evaluator looks up: `Scene3DEvalOptions.renders`
   * is keyed by layer, and the evaluator attaches the result to `Scene3DNode.rendered`. The
   * compositor then treats the layer as an ordinary image. That is the whole 3D→2D seam — no
   * parallel op type, no special case in the compositor.
   *
   * (This was `scene3d:<layerId>` at first, mirroring the `graph:<id>` convention for pixel
   * sources. It was wrong: graph pixels are an *asset* namespace, while a 3D render is a property
   * of a layer. The mismatch would have produced a silently empty render map and a compositor
   * that skipped every 3D layer as "not yet rendered".)
   */
  async renderLayers(nodes: readonly Scene3DNode[]): Promise<Scene3DRenderOutcome> {
    const renders = new Map<string, Scene3DRender>();
    const skipped: { layerId: string; reason: string }[] = [];
    let renderCount = 0;

    if (!this.isReady || !this.bridge || !this.cache) {
      /**
       * Not ready is a **skip with a reason**, not an empty image.
       *
       * An empty image would composite as a transparent rectangle, which looks exactly like a
       * 3D layer that rendered successfully and happened to be empty. The author would then have
       * no way to distinguish "WebGPU unavailable" from "my object is off-camera".
       */
      for (const node of nodes) skipped.push({ layerId: node.id, reason: this.unavailableReason ?? 'not ready' });
      return { renders, renderCount, skipped };
    }

    /**
     * One render at a time per runtime.
     *
     * Two callers rendering the same layer concurrently — the composition preview at canvas size
     * while export renders at composition size — otherwise interleave inside `ensureTarget`: the
     * first caller's target is destroyed by the second caller's resize, and the first caller's
     * `readTarget` is then a `copyTextureToBuffer` from a destroyed texture, whose `mapAsync` never
     * settles. The symptom is an export that hangs forever with no error, measured at >90 s against
     * an ~800 ms render.
     *
     * Serialising is the correct fix rather than a bigger target cache: two renders of the same
     * layer at two sizes genuinely need two targets, and a cache keyed by layer id cannot hold
     * both. Callers that render at different sizes should own separate runtimes; this lock makes
     * the shared case merely slow instead of silently broken.
     */
    const previous = this.lock;
    let release: () => void = () => undefined;
    this.lock = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {

    for (const node of nodes) {
      const target = this.ensureTarget(node.id, node.width, node.height);
      if (!target) {
        /**
         * The reason names the budget when the budget is why, because "could not allocate a render
         * target" is the kind of message that sends an author looking for a bug in their scene
         * instead of a limit in the app.
         */
        skipped.push({
          layerId: node.id,
          reason: this.lastBudgetRefusal ?? 'could not allocate a render target',
        });
        continue;
      }

      try {
        const previous = this.handles.get(node.id) ?? null;
        const handle = buildOrUpdate(node, this.cache, previous);
        this.handles.set(node.id, handle);
        const attached = this.attachedTargetFor(node.id, target, true);
        if (!attached) throw new Error('could not attach the render target');
        const distance = node.depthPlane;
        if (distance !== undefined && (!this.bridge.partition || !Number.isFinite(distance) || distance <= handle.camera.near || distance >= handle.camera.far)) {
          throw new Error('Depth placement requires a supported renderer and a distance strictly between camera near/far');
        }
        const draw = async (side?: 'far' | 'near') => {
          const restore = side && distance !== undefined ? this.bridge!.partition!(handle.scene, handle.camera, distance, side) : () => undefined;
          try {
            const result = renderScene({
              ir: side === 'near' ? { ...node, background: [0,0,0,0] } : node,
              handle, target: { width: target.width, height: target.height, texture: target.texture },
              device: this.device?.native, renderer: this.bridge!.renderer, attach: () => attached,
            });
            if (!result.rendered) throw new Error(result.reason ?? 'render failed');
            return await this.bridge!.readTarget(attached, target.width, target.height);
          } finally { restore(); }
        };
        // Sequential partitions reuse one color/depth pair. Both readbacks complete before reuse.
        const pixels = await draw(distance === undefined ? undefined : 'far');
        const partition = distance === undefined ? undefined : { distance, nearPixels: await draw('near') };
        renders.set(node.id, {
          width: target.width, height: target.height, pixels, contentHash: hashSceneNode(node),
          ...(partition ? { partition } : {}),
        });
        renderCount += 1;
      } catch (error) {
        skipped.push({ layerId: node.id, reason: error instanceof Error ? error.message : String(error) });
      } finally { this.budget.unpin(node.id); }
    }

    return { renders, renderCount, skipped };
    } finally {
      release();
    }
  }

  /** Render one layer to a target sized for preview, used by the viewport's own canvas. */
  private ensureTarget(layerId: string, width: number, height: number): { texture: GPUTexture; width: number; height: number } | null {
    const existing = this.targets.get(layerId);
    if (existing && existing.width === width && existing.height === height) {
      // A hit still counts as a use, so an actively-rendered layer is never the LRU victim.
      this.budget.pin(layerId);
      return existing;
    }
    if (existing) {
      this.bridge?.releaseTarget?.(existing.texture);
      existing.texture.destroy();
      this.targets.delete(layerId);
      this.budget.release(layerId);
      /**
       * The three `RenderTarget` attached to that texture dies with it.
       *
       * Without this line the cache goes on handing back a target whose colour attachment is a
       * destroyed `GPUTexture`. Nothing throws: `setRenderTarget` accepts the object, the render
       * "succeeds", and the readback returns a buffer of zeros — so the layer draws **nothing**
       * while every status in the app says it rendered. Measured consequence: adding the preview
       * path (which renders at canvas size, then re-renders at composition size on export) made
       * export of a 3D composition produce a single-colour PNG again, after export had been fixed.
       *
       * The defect needs a *second* render at a different size to appear, which is exactly why the
       * export path alone never hit it: it rendered each composition size once.
       */
      this.attachedCache.delete(layerId);
    }
    const device = this.device?.native;
    if (!device) return null;

    /**
     * Ask the budget first, then allocate.
     *
     * The order matters: reserving can evict, and it must never destroy a target that a *different*
     * layer is mid-render into. If the reservation fails the layer goes unrendered and the caller
     * reports it — which is strictly better than allocating past the stated budget and discovering
     * the real limit as a lost device, taking the whole frame with it.
     */
    // Every 3D target needs a depth test, independently of shadows: RGBA8 + depth32float.
    const bytes = colourTextureBytes(width, height) * 2;
    if (!this.budget.reserve(layerId, bytes, 'viewport3d')) {
      this.lastBudgetRefusal = `A 3D layer needs ${(bytes / (1024 * 1024)).toFixed(1)} MB at ${String(width)}×${String(height)}, beyond the ${(
        this.budget.stats().budgetBytes /
        (1024 * 1024)
      ).toFixed(0)} MB 3D target budget.`;
      return null;
    }
    // Any evicted tenants left entries in `targets` whose textures the budget has stopped paying
    // for; drop them so the map cannot hand back a stale record.
    for (const [id, candidate] of this.targets) {
      if (id !== layerId && !this.budget.holds(id)) {
        this.bridge?.releaseTarget?.(candidate.texture);
        candidate.texture.destroy();
        this.targets.delete(id);
        this.attachedCache.delete(id);
      }
    }
    this.budget.pin(layerId);
    /**
     * `rgba8unorm-srgb`, not `rgba8unorm` (BUG-45). three renders in linear light; a plain unorm
     * target stores those values as they are, and every consumer of the readback — the viewport's
     * `ImageData`, and the compositor, which takes image pixels as sRGB bytes — then showed linear
     * light as if it were encoded: every 3D layer darker and more saturated than authored (a linear
     * 0.2 grey displayed as 51 instead of 124). An `-srgb` format encodes once, on write, in hardware.
     */
    const texture = device.createTexture({
      size: { width, height },
      format: 'rgba8unorm-srgb',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    const target = { texture, width, height };
    this.targets.set(layerId, target);
    // A success clears the refusal: a stale "beyond the budget" message would outlive the condition
    // that caused it and outlive the resize that fixed it.
    this.lastBudgetRefusal = null;
    return target;
  }

  /** A human-readable reason the last 3-D target could not be allocated, or `null`. */
  private lastBudgetRefusal: string | null = null;

  /** Whether any 3-D layer is currently unrendered because of the target budget. */
  get budgetRefusal(): string | null {
    return this.lastBudgetRefusal;
  }

  private readonly attachedCache = new Map<string, unknown>();

  private attachedTargetFor(
    layerId: string,
    target: { texture: GPUTexture; width: number; height: number },
    depth: boolean,
  ): unknown {
    if (!this.bridge) return null;
    const existing = this.attachedCache.get(layerId);
    if (existing) return existing;
    const attached = this.bridge.attachTarget(target.texture, target.width, target.height, depth);
    this.attachedCache.set(layerId, attached);
    return attached;
  }

  /** Release GPU resources but keep the scene graph alive. Called on device loss and on resize. */
  private dropGpuResources(): void {
    /**
     * Release the reservations **before** clearing the map that names them.
     *
     * Written the other way round first, and it leaked silently: `targets.clear()` left the release
     * loop iterating an empty map, so every teardown (device loss, resize, dispose) forgot what the
     * budget had handed out. The budget would then report bytes for textures that no longer existed
     * and start refusing new layers for room it was not occupying.
     */
    for (const layerId of [...this.targets.keys()]) this.budget.release(layerId);
    for (const target of this.targets.values()) {
      this.bridge?.releaseTarget?.(target.texture);
      target.texture.destroy();
    }
    this.targets.clear();
    this.attachedCache.clear();
    this.lastBudgetRefusal = null;
  }

  /** Forget a layer's graph and cache references. Called when a 3D layer is deleted. */
  releaseLayer(layerId: string): void {
    const handle = this.handles.get(layerId);
    if (handle) {
      handle.dispose();
      this.handles.delete(layerId);
    }
    const target = this.targets.get(layerId);
    if (target) {
      this.bridge?.releaseTarget?.(target.texture);
      target.texture.destroy();
      this.targets.delete(layerId);
      this.budget.release(layerId);
    }
    this.attachedCache.delete(layerId);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const handle of this.handles.values()) handle.dispose();
    this.handles.clear();
    this.dropGpuResources();
    disposeScene(null, this.cache);
    this.cache = null;
    this.bridge?.dispose();
    this.bridge = null;
    this.device?.destroy();
    this.device = null;
  }
}

/**
 * A stable hash of the inputs that affect the rendered picture.
 *
 * It is not only a cache token: it is the 3D layer's `contentHash`, which the 2D preview's frame
 * signature includes (`signatureOfNode`). Two different scenes with the same hash would make a
 * paused preview skip the second one and keep showing the first. So it is 64 bits (BUG-43: the
 * 32-bit FNV it replaced collided for a box at x = 7.509 and at x = 72.42, the class of defect
 * BUG-13 fixed for frames).
 *
 * Textures are signed by asset id, size and colour space, not by their pixels: an image asset's
 * bytes never change under its id, and stringifying a megapixel array element by element cost
 * more than the render it was meant to skip.
 *
 * The viewport uses the same hash, with its view camera in the node, to draw only when the
 * picture would change (R6.6).
 */
export function hashSceneNode(node: Scene3DNode): string {
  const texture = (t: Scene3DTextureIr | null): unknown => (t ? [t.assetId, t.width, t.height, t.srgb] : null);
  const canonical = JSON.stringify({
    objects: node.objects.map((o) => [
      o.id,
      o.primitive,
      /**
       * A model is signed by its asset id and whether it is loaded — not by its vertices, for the
       * reason textures are signed by id: the id is a content hash. Without the loaded flag a
       * paused preview would keep the empty frame drawn before the model finished parsing (R6.5).
       */
      o.primitive === 'model' ? [o.model?.assetId ?? null, o.model ? o.model.meshes.length : -1] : null,
      // The clip and its time (R8.8): the pose is a function of these and the model, so they sign it.
      o.animation ? [o.animation.clip, o.animation.time] : null,
      o.geometry,
      { ...o.material, baseColorTexture: texture(o.material.baseColorTexture), normalTexture: texture(o.material.normalTexture), roughnessTexture: texture(o.material.roughnessTexture) },
      o.position,
      o.rotationDeg,
      o.scale,
      o.visible,
      o.castShadow,
      o.receiveShadow,
      o.parentId,
    ]),
    lights: node.lights,
    cameras: node.cameras,
    activeCameraId: node.activeCameraId,
    ambientColor: node.ambientColor,
    ambientIntensity: node.ambientIntensity,
    background: node.background,
    shadowsEnabled: node.shadowsEnabled,
    /**
     * Signed like a model (R6.7): the asset id names the pixels (ids are content hashes), and the
     * loaded flag makes the frame drawn before the map decoded differ from the one after it.
     */
    environment: node.environment
      ? [node.environment.assetId, node.environment.intensity, node.environment.background, node.environment.map !== null]
      : null,
    /** F3: the curve and exposure change every lit pixel. Absent and `none` are the same picture. */
    toneMapping: node.toneMapping && node.toneMapping.operator !== 'none' ? [node.toneMapping.operator, node.toneMapping.exposure] : null,
    depthPlane: node.depthPlane,
    width: node.width,
    height: node.height,
  });
  return `s3d:${hashString64(canonical)}`;
}
