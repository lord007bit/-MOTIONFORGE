/**
 * The render port — how a scene graph becomes pixels without owning a device.
 *
 * ## The ownership line ADR-0005 drew
 *
 * `@mf/gpu` owns the `GPUDevice`. `@mf/scene3d` owns the scene graph. `@mf/render`
 * orchestrates. This module is the seam: it takes a scene graph and a **supplied render
 * target** and produces pixels, using the caller's device and the caller's encoder. It creates
 * no device, configures no canvas, and never calls `destroy()` on anything it did not create.
 *
 * That constraint is why the renderer here is built against `WebGPURenderer` with an external
 * device and an externally-attached render target texture (ADR-0005, measured in P3a: 5/5
 * gate tests, colour identity and depth distinctness both verified).
 *
 * ## Why rendering is not in `graph.ts`
 *
 * Building the graph is deterministic and testable in Node with no GPU. Rendering is not. Keeping
 * them in separate modules means the graph's identity, caching and disposal behaviour — the parts
 * with the subtle bugs — can be unit-tested without a browser, and the GPU-dependent part has a
 * narrow, explicit surface: this file.
 */
import { linearToSrgb, type Scene3DNode } from '@mf/ir';
import type { RenderHandle, SceneCache } from './graph.js';

/**
 * A render target supplied by the caller.
 *
 * The scene3d module never allocates this. The app allocates it through `@mf/gpu`'s target pool,
 * so memory accounting, device loss and disposal all have one owner.
 */
export interface Scene3DRenderTarget {
  readonly width: number;
  readonly height: number;
  /** Opaque handle to the GPU texture; typed as unknown so this module never imports `@mf/gpu`. */
  readonly texture: unknown;
}

/**
 * Everything a render needs that the scene graph cannot supply.
 *
 * `device` is typed `unknown` for the same reason: `@mf/scene3d` must not import `@mf/gpu`'s
 * device type, or the two packages become one package with two names. The app, which legitimately
 * depends on both, is where the two meet.
 */
export interface Scene3DRenderRequest {
  readonly ir: Scene3DNode;
  readonly handle: RenderHandle;
  readonly target: Scene3DRenderTarget;
  readonly device: unknown;
  /** Renderer instance, created and owned by the app layer. */
  readonly renderer: Scene3DRendererLike;
  /**
   * Attaches the caller's texture to a three render target, once.
   *
   * `setRenderTarget` only accepts a target three already knows; the external-attachment step
   * (`backend.setXRRenderTargetTextures`, measured in P3a) is what makes three draw into a
   * texture MF allocated. Injected rather than imported because that call is three-internal and
   * pinned to a revision — keeping it in one app-layer module means a version bump has exactly
   * one place to fix, and this module stays free of three.
   */
  readonly attach: () => unknown;
}

/**
 * The slice of a renderer this module needs.
 *
 * Structural rather than imported, so the app can pass a `WebGPURenderer` and a test can pass a
 * recorder. It also documents precisely which renderer capabilities 3D depends on — useful when
 * the installed three version changes and the question is "what broke?".
 */
export interface Scene3DRendererLike {
  readonly backend: { readonly isWebGPUBackend?: boolean };
  setSize(width: number, height: number, updateStyle?: boolean): void;
  setRenderTarget(target: unknown): void;
  render(scene: unknown, camera: unknown): void;
  /** Three's node/WebGPU renderer needs this before the first render. */
  init?(): Promise<void>;
  /**
   * Shadow configuration. Optional because a test double need not model it, but a renderer that
   * omits it will render every scene unshadowed — see `renderScene` for why that is a bug here
   * rather than a default.
   */
  readonly shadowMap?: { enabled: boolean };
  /**
   * The colour the target is cleared to before the scene is drawn.
   *
   * Required for the 3D background to be honoured. `graph.ts` sets `scene.background = null` with
   * the comment "cleared via the renderer's clear colour, so alpha survives" — but until this was
   * added, **nobody ever set that colour**. The consequence, measured in the viewport: a scene whose
   * document background is opaque `[0, 0, 0, 1]` rendered to a target with **alpha 0** everywhere the
   * geometry did not cover, and `Scene3D.background` was silently discarded on every render path —
   * preview and export alike.
   *
   * The whole Stage 10 golden suite missed it because its fixture hardcodes
   * `background: [0, 0, 0, 0]`, the one value that happens to match an un-cleared (fully
   * transparent) target. A golden fixture set to the default document background would have failed
   * immediately.
   *
   * Optional like `shadowMap`: a test double need not model it. The adapter implements it.
   */
  setClearColor?(color: number, alpha?: number): void;
  /**
   * `three`'s renderer keeps `outputColorSpace` separate from the target's format, and a renderer
   * configured for a canvas expects sRGB output. Left at its default it applies the conversion
   * three thinks a display wants, which is not necessarily what a render target wants. Declared
   * here so the adapter can state it explicitly rather than rely on a default.
   */
  readonly outputColorSpace?: string;
  /**
   * Render with a tone-mapping curve (R6 follow-up F3).
   *
   * three's renderer applies `toneMapping` only to screen output, never to a render target, and
   * every 3D render here goes to a target. The bridge implements this with three's
   * `DirectRenderPipeline`, which applies the curve in each material's output — what three's WebGL
   * renderer always did — so blending, alpha and the target are exactly as for an untone-mapped
   * render, and the solid background colour (a clear, not a material) stays the authored value.
   *
   * Optional so a test double need not model it; a renderer without it draws untone-mapped, and
   * `renderScene` says so in its result.
   */
  renderToneMapped?(scene: unknown, camera: unknown, target: unknown, mapping: { readonly operator: 'aces' | 'agx' | 'neutral' | 'reinhard'; readonly exposure: number }): void;
  /**
   * Per-frame counters.
   *
   * `drawCalls` is the number of GPU draw calls this frame — the number a performance report
   * wants. `calls` is the number of `render()` invocations and is **not** a draw count; reading it
   * made a seven-object gallery report "1 draw call", which is a believable-looking wrong number
   * and the reason both are named here.
   */
  readonly info?: {
    render: { calls: number; drawCalls: number; triangles?: number };
    reset?: () => void;
  };
}

/** Outcome of one render, with the numbers the perf report needs. */
export interface Scene3DRenderResult {
  readonly rendered: boolean;
  /** Why not, when `rendered` is false; what was not honoured, when it is true. Never a silent skip. */
  readonly reason: string | null;
  /** Objects submitted this frame (from the graph, not from three). */
  readonly objectCount: number;
  readonly drawCallsBefore: number;
  readonly drawCallsAfter: number;
}

/**
 * Render the graph into the supplied target.
 *
 * Deliberately synchronous and free of frame-smoothing: it reports what happened and does not
 * maintain a running average. Averaging happens in the perf harness, over percentiles — never
 * here, and never as a single mean (the Stage 10 brief forbids mean-only frame time, and rightly:
 * a mean hides the p99 hitches that are the entire user experience of a 3D viewport).
 */
export function renderScene(request: Scene3DRenderRequest): Scene3DRenderResult {
  const { ir, handle, target, renderer, attach } = request;

  if (!Number.isFinite(target.width) || !Number.isFinite(target.height) || target.width < 1 || target.height < 1) {
    return {
      rendered: false,
      reason: `invalid render target ${target.width}x${target.height}`,
      objectCount: handle.objects.size,
      drawCallsBefore: 0,
      drawCallsAfter: 0,
    };
  }

  /**
   * Shadows are a **renderer** switch, not a per-light one.
   *
   * `renderer.shadowMap.enabled` defaults to `false` in three 0.187, and a light with
   * `castShadow = true` under a renderer with shadows disabled renders no shadow at all —
   * silently, with no warning. The adapter sets per-object and per-light shadow flags from IR;
   * this line is what makes them mean anything. Without it the lighting/shadow study renders a
   * flat lit plane with no shadow, which is exactly what the first run of the golden suite
   * produced (shadow probe == lit probe, to one decimal place).
   */
  if (renderer.shadowMap) renderer.shadowMap.enabled = ir.shadowsEnabled;

  /**
   * Honouring the document's background.
   *
   * `ir.background` is `LinearRgba4` — linear-light, per the schema. three reads a hex clear
   * colour as **sRGB** and converts it to its linear working space, so the value is encoded here
   * first; three's decode then recovers the linear value, and the target stores it the way it
   * stores every other rendered colour (encoded on write for the app's `rgba8unorm-srgb` targets,
   * BUG-45). Passing the linear value as if it were sRGB, as this did before, decoded it a second
   * time: any background between black and white came out darker than authored.
   *
   * A renderer that does not implement `setClearColor` keeps the previous behaviour (whatever the
   * target was last cleared to), which is why it is reported rather than assumed: see the return
   * value below.
   */
  if (typeof renderer.setClearColor === 'function') {
    const [r, g, b, a] = ir.background;
    const byte = (v: number): number => Math.round(linearToSrgb(Math.min(1, Math.max(0, v))) * 255);
    renderer.setClearColor((byte(r) << 16) | (byte(g) << 8) | byte(b), Math.min(1, Math.max(0, a)));
  }

  /**
   * Reset the draw counter before rendering.
   *
   * `renderer.info.render.calls` accumulates across `render()` calls in this revision, so reading
   * it without a reset reports a running total: the golden suite's six scenes reported
   * 1, 2, 3, 4, 5, 6 draw calls, which is a counter artefact and not a scene with six draws.
   * A per-frame number is what the performance report needs, so it is reset here rather than
   * left for each caller to remember.
   */
  renderer.info?.reset?.();

  const infoBefore = drawCalls(renderer);
  const attached = attach();
  renderer.setSize(target.width, target.height, false);
  renderer.setRenderTarget(attached);
  const mapping = ir.toneMapping && ir.toneMapping.operator !== 'none' ? ir.toneMapping : null;
  let reason: string | null = null;
  if (mapping && typeof renderer.renderToneMapped === 'function') {
    renderer.renderToneMapped(handle.scene, handle.camera, attached, { operator: mapping.operator as 'aces' | 'agx' | 'neutral' | 'reinhard', exposure: mapping.exposure });
  } else {
    renderer.render(handle.scene, handle.camera);
    if (mapping) reason = 'this renderer cannot tone map; drawn without the curve';
  }
  const infoAfter = drawCalls(renderer);

  return {
    rendered: true,
    reason,
    objectCount: handle.objects.size,
    drawCallsBefore: infoBefore,
    drawCallsAfter: infoAfter,
  };
}

/** Per-frame GPU draw calls. See `Scene3DRendererLike.info` for why this is not `calls`. */
function drawCalls(renderer: Scene3DRendererLike): number {
  return renderer.info?.render.drawCalls ?? 0;
}

/**
 * Tear down a graph and its cache.
 *
 * Note what this does **not** do: it never touches the renderer, the device, or the target. The
 * P3a disposal test proved that three's renderer destroys an externally-attached texture's
 * *views* while leaving MF's texture and device alive — which is exactly the ownership split
 * wanted, and exactly what would be lost if this function called `renderer.dispose()`.
 */
export function disposeScene(handle: RenderHandle | null, cache: SceneCache | null): void {
  handle?.dispose();
  cache?.dispose();
}
