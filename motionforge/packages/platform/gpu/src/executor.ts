/**
 * Plan execution.
 *
 * Walks a `RenderPlan` and emits GPU commands. This is the only place that knows
 * how a plan maps onto WebGPU objects.
 *
 * ## Stage 4 structure
 *
 * The executor is now a small interpreter rather than a single loop. Each pass
 * kind has one handler, and the handlers share three things:
 *
 * - a **target map**, so a pass can name its destination and its source by plan id;
 * - a **target pool**, so offscreen surfaces are reused across passes and frames;
 * - a **uniform ring** allocated once per frame, because `queue.writeBuffer` must
 *   not target a buffer that is still in flight.
 *
 * Everything is submitted in **one** command encoder per frame. Multi-pass work
 * does not need multiple submits, and one submit is what makes the plan atomic:
 * either the whole frame lands or none of it does.
 *
 * ## What is deliberately not here
 *
 * No blending maths that is not also in a shader or in `@mf/ir`. No per-pass
 * branching that a test cannot reach without a device: the *plan* is tested in
 * Node, and this module is kept thin enough that the GPU parity tests can exercise
 * every pass kind directly.
 */
import { clamp01, COMPOSITION_LIMITS, directionalBlurSamples, gaussianKernel, linearToSrgb } from '@mf/ir';
import type {
  CompositePass,
  DrawCommand,
  EffectOp,
  EffectPass,
  MaskOp,
  MaskPass,
  MattePass,
  RasterPass,
  RenderPlan,
  RenderTargetDesc,
} from '@mf/render';
import type { ResourceTracker } from './resources.js';
import { createRasterPipeline, type PipelineBundle } from './pipeline.js';
import { createImagePipeline, IMAGE_VERTEX_BYTES, ImageCache, type CachedImage, type ImagePipelineBundle } from './image.js';
import { MSAA_RESOLVE_WGSL, MSAA_SEED_WGSL, BLUR_WGSL, COMPOSITE_WGSL, DIRECTIONAL_BLUR_WGSL, DROP_SHADOW_WGSL, EFFECT_WGSL, MASK_WGSL, MATTE_WGSL, createFullscreenPipeline, type FullscreenPipeline } from './pipeline.js';
import { createTargetPool, type TargetLease, type TargetPool } from './target-pool.js';

export interface FrameStats {
  readonly passes: number;
  readonly draws: number;
  readonly vertexBytes: number;
  readonly cpuMs: number;
  /** Image layers that could not be drawn this frame, with the reason. */
  readonly imageIssues?: readonly string[];
  /** Texture bytes held by the image cache after this frame. */
  readonly imageCacheBytes?: number;
  /** Targets created for this frame (0 when everything came from the pool). */
  readonly targetsCreated?: number;
}

export interface ExecuteResult {
  readonly ok: boolean;
  readonly stats: FrameStats;
  readonly message?: string;
}

export interface ExecutorTarget {
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
  readonly width: number;
  readonly height: number;
  readonly format?: GPUTextureFormat;
}

export interface PlanExecutor {
  readonly stats: FrameStats;
  ensurePipeline(format: GPUTextureFormat): ExecuteResult;
  execute(plan: RenderPlan, target: ExecutorTarget): ExecuteResult;
  /** Texture bytes currently held by the offscreen pool. */
  readonly poolBytes: number;
  trimTargets(): void;
  dispose(): void;
}

/** Format of every offscreen target this executor creates. */
const INTERMEDIATE_FORMAT: GPUTextureFormat = 'rgba16float';

/** Index the shader uses to select a blend mode. Must match the WGSL. */
const BLEND_INDEX: Readonly<Record<string, number>> = Object.freeze({
  normal: 0,
  multiply: 1,
  screen: 2,
  add: 3,
  difference: 4,
  overlay: 5,
});

const EFFECT_MODE: Readonly<Record<string, number>> = Object.freeze({
  'brightness-contrast': 0,
  'hue-saturation': 1,
  levels: 2,
  // R5.4. `glow` here is its bright pass; its blur and combine run through the blur shader.
  glow: 3,
  'gradient-ramp': 4,
  fill: 5,
  tint: 6,
});

const MATTE_MODE: Readonly<Record<MattePass['mode'], number>> = Object.freeze({
  alpha: 0,
  'alpha-inverted': 1,
  luma: 2,
  'luma-inverted': 3,
});

/**
 * The effect shader's two colour slots, with the reference's defaults (spec §5.6): a ramp runs
 * black → white, fill is white, tint maps black → black and white → white.
 */
function effectColours(effect: EffectOp): number[] {
  const first = effect.color ?? (effect.type === 'fill' ? { r: 1, g: 1, b: 1, a: 1 } : { r: 0, g: 0, b: 0, a: 1 });
  const second = effect.secondaryColor ?? { r: 1, g: 1, b: 1, a: 1 };
  return [first.r, first.g, first.b, first.a, second.r, second.g, second.b, second.a];
}

const MASK_KIND: Readonly<Record<MaskOp['kind'], number>> = Object.freeze({
  rect: 0,
  ellipse: 1,
  polygon: 2,
  path: 3,
  line: 4,
});

/**
 * Uniform slots.
 *
 * WebGPU requires a buffer binding to be a multiple of 16 bytes and a
 * `minBindingSize` that covers the struct. Each op gets a fixed-size slot so the
 * ring can be sized once per frame and never reallocated mid-frame.
 */
// MaskParams is shape/size/geom/inv0/inv1/inv2/extra/seed: eight vec4 members.
const MASK_STRUCT_BYTES = 8 * 16;

/**
 * Uniform slot stride.
 *
 * `minUniformBufferOffsetAlignment` is 256 bytes in the WebGPU specification, so
 * every binding offset must be a multiple of it. The struct sizes here (112, 64,
 * 32, 32 bytes) are much smaller, so slots are padded to one alignment unit. An
 * earlier version used the struct size as the stride: the first two passes bound
 * correctly and every later one was an invalid bind group, which invalidated the
 * whole command buffer and left the canvas at its clear colour.
 */
/**
 * The source draw is a triangle list; the flat GPU stream expands each triangle into a coverage bounding quad (14 floats / 56 bytes per vertex).
 *
 * The count comes from the draw itself (`vertices.length / 2`) and is never a
 * constant six — a curved shape is a triangle list of arbitrary length, and an
 * earlier fixed-six assumption silently dropped every triangle after the first.
 *
 * This is a local helper rather than the identically-named one in `@mf/render`
 * because a *value* import from the engine into the platform layer breaks the
 * layering rule the dependency check enforces: platform implementations may depend
 * on the render package's types, not on its code. The layout rule therefore lives
 * in both places, which is acceptable for one arithmetic line and not for anything
 * that could drift.
 */
// Six bbox vertices per source triangle; each carries position, colour, triangle ABC and origin.
const VERTEX_BYTES = 56;
const flatVertexCount = (draw: { readonly vertices: readonly number[] }): number => draw.vertices.length;
const vertexCount = (draw: { readonly vertices: readonly number[] }): number => draw.vertices.length / 2;

const UNIFORM_STRIDE = 256;
const EFFECT_STRUCT_BYTES = 7 * 16;
const MATTE_STRUCT_BYTES = 16;
const BLUR_STRUCT_BYTES = 2 * 16;
const COMPOSITE_STRUCT_BYTES = 3 * 16;

export function createPlanExecutor(device: GPUDevice, tracker: ResourceTracker): PlanExecutor {
  /**
   * Raster pipelines, one per target format.
   *
   * A pipeline's fragment target format must equal the attachment it draws to. Stage
   * 4 rasterises a layer into an `rgba16float` offscreen target and composites it, so
   * the *raster* stage writes two different formats in one frame, not just the
   * fullscreen ops. Building only the canvas format made every multi-pass frame an
   * invalid command buffer: the submit was discarded and the canvas stayed blank,
   * with the whole frame silently lost. Per-format caching fixes that, and the
   * `execute` path now reports a missing format instead of drawing with the wrong one.
   */
  const rasterPipelines = new Map<GPUTextureFormat, PipelineBundle>();
  const msaaResolvePipelines = new Map<GPUTextureFormat, FullscreenPipeline>();
  const msaaSeedPipelines = new Map<GPUTextureFormat, FullscreenPipeline>();
  const imagePipelines = new Map<GPUTextureFormat, ImagePipelineBundle>();
  /**
   * Image textures, kept across frames.
   *
   * 96 MB is chosen to hold a handful of ordinary photos and a few large ones; it
   * is a cache with a budget, so the number is a policy, not a limit on what may be
   * imported. It is deliberately below typical per-origin quotas so the preview
   * cannot be what exhausts storage.
   */
  const imageCache = new ImageCache(device, tracker, 96 * 1024 * 1024);
  let vertexBuffer: GPUBuffer | null = null;
  let vertexBufferRecord: ReturnType<ResourceTracker['track']> | undefined;
  let vertexCapacity = 0;
  /**
   * Image vertices, in their own buffer.
   *
   * A vertex stride is a fixed property of a pipeline, so image vertices (32 bytes:
   * position, uv, tint) cannot share the flat buffer (24 bytes: position, colour)
   * without being read at the wrong offsets. Two buffers keep both uploads
   * contiguous per pass at the cost of one extra allocation.
   */
  let imageVertexBuffer: GPUBuffer | null = null;
  let imageVertexCapacity = 0;
  let imageVertexRecord: ReturnType<ResourceTracker['track']> | undefined;
  let lastStats: FrameStats = { passes: 0, draws: 0, vertexBytes: 0, cpuMs: 0 };

  /**
   * Fullscreen pipelines are cached **per target format**.
   *
   * A render pipeline's fragment target format must equal the attachment it draws
   * to. Offscreen intermediates are `rgba16float` while the canvas is `bgra8unorm`,
   * so one frame can need both. An earlier version cached a single format and used
   * whichever it had built first: the final composite then drew to a `bgra8unorm`
   * canvas with an `rgba16float` pipeline, failed validation, and produced a blank
   * frame with no error surfaced to the caller.
   */
  interface FullscreenSet {
    mask: FullscreenPipeline;
    effect: FullscreenPipeline;
    blur: FullscreenPipeline;
    composite: FullscreenPipeline;
    directional: FullscreenPipeline;
    shadow: FullscreenPipeline;
    matte: FullscreenPipeline;
  }
  const fullscreenCache = new Map<GPUTextureFormat, FullscreenSet>();

  let uniformBuffer: GPUBuffer | null = null;
  let uniformCapacity = 0;

  let pool: TargetPool | null = null;

  const ensureVertexBuffer = (bytes: number): GPUBuffer | null => {
    if (vertexBuffer && vertexCapacity >= bytes) return vertexBuffer;
    if (vertexBuffer) {
      vertexBuffer.destroy();
      tracker.release(vertexBufferRecord);
    }
    // Grow in powers of two from the current capacity so a viewport resize or a
    // layer being added does not reallocate on every frame. Starting from
    // `vertexCapacity` rather than a constant means a frame that already had a
    // large buffer keeps it; only the first allocation starts small.
    let capacity = Math.max(1024, vertexCapacity);
    while (capacity < bytes) capacity *= 2;
    const buffer = device.createBuffer({
      label: 'mf-vertex-buffer',
      size: capacity,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    vertexBuffer = buffer;
    vertexCapacity = capacity;
    vertexBufferRecord = tracker.track('buffer', 'mf-vertex-buffer', capacity);
    return buffer;
  };

  const ensureImageVertexBuffer = (bytes: number): GPUBuffer | null => {
    if (imageVertexBuffer && imageVertexCapacity >= bytes) return imageVertexBuffer;
    if (imageVertexBuffer) {
      imageVertexBuffer.destroy();
      if (imageVertexRecord) tracker.release(imageVertexRecord);
    }
    let capacity = Math.max(1024, imageVertexCapacity);
    while (capacity < bytes) capacity *= 2;
    const buffer = device.createBuffer({
      label: 'mf-image-vertex-buffer',
      size: capacity,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    imageVertexBuffer = buffer;
    imageVertexCapacity = capacity;
    imageVertexRecord = tracker.track('buffer', 'mf-image-vertex-buffer', capacity);
    return buffer;
  };

  const ensureUniformBuffer = (bytes: number): GPUBuffer => {
    if (uniformBuffer && uniformCapacity >= bytes) return uniformBuffer;
    if (uniformBuffer) uniformBuffer.destroy();
    let capacity = 4096;
    while (capacity < bytes) capacity *= 2;
    uniformBuffer = device.createBuffer({
      label: 'mf-uniform-buffer',
      size: capacity,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    uniformCapacity = capacity;
    return uniformBuffer;
  };

  /**
   * Storage data (mask points, blur and shadow kernels) gets **one buffer per pass** (R5, BUG-35).
   *
   * Every pass of a frame is recorded into one command encoder and submitted once, and
   * `queue.writeBuffer` runs before that submit. A single shared storage buffer written at offset 0
   * by each pass therefore held only the **last** pass's data when the GPU ran: a layer with two
   * blurs of different radii blurred twice with the second kernel (209/255 off the reference), and
   * a buffer grown mid-frame was destroyed under the bind groups already recorded. Uniforms never
   * had the problem — they are packed into per-pass slots and written once.
   *
   * The buffers are small (a kernel is at most a few hundred floats) and live for one frame: they
   * are released when the next frame starts, or on dispose. `destroy()` on a buffer that submitted
   * work still uses is deferred by WebGPU until that work completes.
   */
  let frameStorage: GPUBuffer[] = [];
  const releaseFrameStorage = (): void => {
    for (const b of frameStorage) b.destroy();
    frameStorage = [];
  };
  const uploadStorage = (data: Float32Array, label: string): GPUBuffer => {
    const bytes = Math.max(16, Math.ceil(data.byteLength / 4) * 4);
    const buffer = device.createBuffer({ label, size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buffer, 0, data.buffer, data.byteOffset, data.byteLength);
    frameStorage.push(buffer);
    return buffer;
  };

  /**
   * Lazily create the four fullscreen pipelines.
   *
   * Deferred because a frame of plain solids never needs them, and creating four
   * extra pipelines at startup costs shader compilation on a device that may never
   * run an effect.
   */
  const ensureRasterFor = (format: GPUTextureFormat): string | null => {
    const outcome = ensureRasterPipeline(format);
    return outcome.ok ? null : (outcome.message ?? `raster pipeline for ${format} failed`);
  };

  const ensureFullscreen = (format: GPUTextureFormat): string | null => {
    if (fullscreenCache.has(format)) return null;
    const mask = createFullscreenPipeline(device, format, MASK_WGSL, 'fs_mask', `mf-mask-pipeline-${format}`);
    if (!mask.ok) return `mask: ${mask.message}`;
    const effect = createFullscreenPipeline(device, format, EFFECT_WGSL, 'fs_effect', `mf-effect-pipeline-${format}`);
    if (!effect.ok) return `effect: ${effect.message}`;
    const blur = createFullscreenPipeline(device, format, BLUR_WGSL, 'fs_blur', `mf-blur-pipeline-${format}`);
    if (!blur.ok) return `blur: ${blur.message}`;
    const composite = createFullscreenPipeline(device, format, COMPOSITE_WGSL, 'fs_composite', `mf-composite-pipeline-${format}`);
    if (!composite.ok) return `composite: ${composite.message}`;
    const directional = createFullscreenPipeline(device, format, DIRECTIONAL_BLUR_WGSL, 'fs_directional', `mf-directional-pipeline-${format}`);
    if (!directional.ok) return `directional: ${directional.message}`;
    const shadow = createFullscreenPipeline(device, format, DROP_SHADOW_WGSL, 'fs_drop_shadow', `mf-shadow-pipeline-${format}`);
    if (!shadow.ok) return `shadow: ${shadow.message}`;
    const matte = createFullscreenPipeline(device, format, MATTE_WGSL, 'fs_matte', `mf-matte-pipeline-${format}`);
    if (!matte.ok) return `matte: ${matte.message}`;
    fullscreenCache.set(format, {
      matte: matte.value,
      mask: mask.value,
      effect: effect.value,
      blur: blur.value,
      composite: composite.value,
      directional: directional.value,
      shadow: shadow.value,
    });
    return null;
  };



  const ensureRasterPipeline = (format: GPUTextureFormat): ExecuteResult => {
    if (rasterPipelines.has(format)) return { ok: true, stats: lastStats };
    /**
     * Encode only when the format stores bytes verbatim.
     *
     * `rgba16float` holds linear values; `bgra8unorm` and `rgba8unorm` hold whatever
     * the shader writes, so the shader must write sRGB-encoded bytes. Deriving this
     * from the format, rather than from which pass happens to use the pipeline, is
     * what keeps a single pipeline valid for every target of that format.
     */
    const outcome = createRasterPipeline(device, format, tracker, { encode: format !== INTERMEDIATE_FORMAT, sampleCount: 4 });
    if (!outcome.ok) {
      const stats: FrameStats = { passes: 0, draws: 0, vertexBytes: 0, cpuMs: 0 };
      lastStats = stats;
      return { ok: false, stats, message: `Pipeline creation failed: ${outcome.message}` };
    }
    rasterPipelines.set(format, outcome.bundle);
    return { ok: true, stats: lastStats };
  };

  const ensureImagePipeline = (format: GPUTextureFormat): ExecuteResult => {
    if (imagePipelines.has(format)) return { ok: true, stats: lastStats };
    // Images encode only when the destination stores bytes verbatim; an
    // `rgba16float` intermediate holds linear values.
    const outcome = createImagePipeline(device, format, tracker, { encode: format !== INTERMEDIATE_FORMAT, sampleCount: 4 });
    if (!outcome.ok) {
      const stats: FrameStats = { passes: 0, draws: 0, vertexBytes: 0, cpuMs: 0 };
      lastStats = stats;
      return { ok: false, stats, message: `Image pipeline creation failed: ${outcome.message}` };
    }
    imagePipelines.set(format, outcome.bundle);
    return { ok: true, stats: lastStats };
  };

  /**
   * Source pixels per destination pixel for a composite pass.
   *
   * The destination is the surface this pass actually writes: the canvas when the pass
   * targets the presentable surface, the offscreen target otherwise. `bounds` describes
   * the composition's own extent and is **not** a reliable divisor — the closing
   * composite declares `bounds` as the full composition while writing a canvas that may
   * be any size, which is how a 1920×1080 source ended up sampled 1:1 into a 634×356
   * swap chain.
   */
  const compositeScale = (destinationPixels: number, sourcePixels: number): number =>
    destinationPixels > 0 ? sourcePixels / destinationPixels : 1;

  const packFloats = (values: readonly number[], size: number): Float32Array => {
    const out = new Float32Array(size / 4);
    for (let i = 0; i < values.length && i < out.length; i += 1) out[i] = values[i]!;
    return out;
  };

  return {
    get stats() {
      return lastStats;
    },

    get poolBytes() {
      return pool?.bytes ?? 0;
    },

    ensurePipeline(format) {
      return ensureRasterPipeline(format);
    },

    execute(plan, target) {
      const start = performance.now();
      if (rasterPipelines.size === 0) {
        return { ok: false, stats: lastStats, message: 'No pipeline; call ensurePipeline first.' };
      }

      const hasFullscreen = plan.passes.some((p) => p.kind !== 'raster');

      /**
       * The size of the surface this execute() writes, in device pixels.
       *
       * A fullscreen pass that targets the presentable surface must map its source to
       * *this* size, not to the composition's. The two differ whenever the canvas is
       * presented at a zoom other than 1:1 — that is, normally.
       */
      const surfaceWidth = target.width;
      const surfaceHeight = target.height;

      /**
       * The canvas format comes from the texture, not from the plan.
       *
       * The plan states a preferred format, and every backend in this project hands
       * over a texture in its own swap-chain format instead. Reading it from the
       * texture is what makes the pipeline and the attachment agree.
       */
      /**
       * The texture's own `format` is authoritative.
       *
       * Callers may omit `format` from `ExecutorTarget` (the GPU fixtures do), and
       * the plan states only a *preferred* canvas format that a backend may
       * substitute. Asking the texture is the only reliable answer; falling back to
       * the plan's declaration produced a pipeline/attachment mismatch that silently
       * invalidated the whole command buffer.
       */
      const presentableFormat: GPUTextureFormat =
        target.texture.format ?? target.format ?? 'bgra8unorm';
      if (hasFullscreen) {
        // Every format the plan actually targets needs its own pipeline, for the
        // raster stage as well as the fullscreen one. Deriving the set from the plan
        // rather than assuming `INTERMEDIATE_FORMAT` plus the canvas means a format
        // change (a higher-precision intermediate, a fixture-owned texture) cannot
        // silently leave a bind group pointing at a pipeline that was never built.
        const formats = new Set<GPUTextureFormat>();
        for (const t of plan.targets) {
          // The presentable target's declared format is advisory — the backend may
          // hand back a different one — so the canvas uses `presentableFormat`,
          // read from the texture itself, and only offscreen targets contribute
          // their declared format here.
          formats.add(t.presentable ? presentableFormat : t.format);
        }
        formats.add(presentableFormat);
        formats.add(INTERMEDIATE_FORMAT);
        for (const f of formats) {
          const failure = ensureFullscreen(f) ?? ensureRasterFor(f);
          if (failure) return { ok: false, stats: lastStats, message: `Pipeline creation failed: ${failure}` };
        }
      }

      let totalDraws = 0;
      let totalBytes = 0;

      /*
       * Vertex budget.
       *
       * One vertex is 2 position floats plus a premultiplied colour, i.e. six floats
       * or 24 bytes. Two earlier versions of this line were wrong:
       *
       *  - A constant six vertices per draw silently dropped every triangle after
       *    the first for tessellated geometry.
       *  - Sizing the allocation to the *largest single pass* while uploading the
       *    *concatenation of every pass* overran the buffer as soon as two passes
       *    drew anything. WebGPU rejects the whole `writeBuffer` with "Number of
       *    bytes to write is too large", the command buffer never runs, and the
       *    canvas stays blank — with five shape layers it took a truncated upload
       *    to expose it, because one pass fitted and two did not.
       *
       * The upload is one contiguous block in pass order, so the requirement is the
       * total, not the maximum.
       */
      /**
       * Two vertex streams, counted and uploaded separately.
       *
       * Image draws carry uv and tint in a 32-byte stride; flat draws carry a
       * colour in 24. Each stream must be contiguous in pass order for its own
       * `setVertexBuffer` slice to line up, so each is packed independently and the
       * two cursors advance in lockstep as passes are executed.
       */
      let needed = 0;
      let imageNeeded = 0;
      for (const pass of plan.passes) {
        if (pass.kind !== 'raster') continue;
        for (const draw of pass.draws) {
          if (draw.image) imageNeeded += vertexCount(draw) * IMAGE_VERTEX_BYTES;
          else needed += flatVertexCount(draw) * VERTEX_BYTES;
        }
      }
      const buffer = needed > 0 ? ensureVertexBuffer(needed) : null;
      const imageBuffer = imageNeeded > 0 ? ensureImageVertexBuffer(imageNeeded) : null;

      if (buffer && needed > 0) {
        const floats = new Float32Array(needed / 4);
        let offset = 0;
        for (const pass of plan.passes) {
          if (pass.kind !== 'raster') continue;
          for (const draw of pass.draws) {
            if (draw.image) continue;
            const desc = plan.targets.find(t => t.id === pass.target);
            const w = desc?.presentable ? target.width : (desc?.width ?? target.width);
            const h = desc?.presentable ? target.height : (desc?.height ?? target.height);
            const ox = plan.rasterOrigin?.x ?? 0, oy = plan.rasterOrigin?.y ?? 0;
            const points = draw.coverageVertices ?? draw.vertices.map((v,i)=>i%2===0?(v+1)*w/2:(1-v)*h/2);
            for (let v=0; v<points.length; v+=6) {
              const ax=points[v]!,ay=points[v+1]!,bx=points[v+2]!,by=points[v+3]!,cx=points[v+4]!,cy=points[v+5]!;
              const left=Math.floor(Math.min(ax,bx,cx)-ox)-1, right=Math.ceil(Math.max(ax,bx,cx)-ox)+1;
              const top=Math.floor(Math.min(ay,by,cy)-oy)-1, bottom=Math.ceil(Math.max(ay,by,cy)-oy)+1;
              for (const [x,y] of [[left,top],[right,top],[right,bottom],[left,top],[right,bottom],[left,bottom]]) {
                for (const value of [x!/w*2-1,1-y!/h*2,draw.color.r,draw.color.g,draw.color.b,draw.color.a,ax,ay,bx,by,cx,cy,ox,oy]) floats[offset++]=value;
              }
            }
            totalDraws += 1;
          }
        }
        // `offset` counts floats; writeBuffer's size argument is BYTES. Passing
        // the float count uploads only a quarter of the vertex data and leaves
        // the remaining vertices zeroed, which degenerates or misplaces quads.
        totalBytes = offset * 4;
        device.queue.writeBuffer(buffer, 0, floats.buffer, 0, totalBytes);
      }

      if (imageBuffer && imageNeeded > 0) {
        const floats = new Float32Array(imageNeeded / 4);
        let offset = 0;
        for (const pass of plan.passes) {
          if (pass.kind !== 'raster') continue;
          for (const draw of pass.draws) {
            const image = draw.image;
            if (!image) continue;
            const count = vertexCount(draw);
            for (let v = 0; v < count; v += 1) {
              floats[offset++] = draw.vertices[v * 2] ?? 0;
              floats[offset++] = draw.vertices[v * 2 + 1] ?? 0;
              floats[offset++] = image.uvs[v * 2] ?? 0;
              floats[offset++] = image.uvs[v * 2 + 1] ?? 0;
              floats[offset++] = 1;
              floats[offset++] = 1;
              floats[offset++] = 1;
              floats[offset++] = image.opacity;
            }
            totalDraws += 1;
          }
        }
        totalBytes += offset * 4;
        device.queue.writeBuffer(imageBuffer, 0, floats.buffer, 0, offset * 4);
      }

      /**
       * Upload every image this frame needs before any pass runs.
       *
       * Uploading mid-frame would interleave `writeTexture` with render passes in
       * one command encoder, which is legal but makes the uploads hard to attribute
       * in a profile and impossible to report as a group when one fails.
       */
      const imageBundles = new Map<string, ImagePipelineBundle>();
      const uploadFailures: string[] = [];
      /**
       * Image problems collected for the caller.
       *
       * Reported through `stats.imageIssues` rather than aborting the frame: one
       * oversized photo must not blank a composition that otherwise renders.
       */
      const imageIssues: string[] = [];
      const reportImageIssue = (message: string): void => {
        if (!imageIssues.includes(message)) imageIssues.push(message);
      };
      for (const pass of plan.passes) {
        if (pass.kind !== 'raster') continue;
        for (const draw of pass.draws) {
          const image = draw.image;
          if (!image) continue;
          /**
           * The format this pass writes, resolved the same way the pass handler
           * resolves it: the canvas uses the texture's own format, an offscreen
           * target its declared one.
           */
          const format =
            pass.target === (plan.targets.find((t) => t.presentable)?.id ?? plan.targets[0]?.id ?? 'composition')
              ? presentableFormat
              : (((plan.targets.find((t) => t.id === pass.target)?.format as GPUTextureFormat | undefined) ?? INTERMEDIATE_FORMAT));
          let bundle = imageBundles.get(format);
          if (!bundle) {
            const ready = ensureImagePipeline(format);
            if (!ready.ok) {
              uploadFailures.push(ready.message ?? 'Image pipeline unavailable.');
              continue;
            }
            bundle = imagePipelines.get(format)!;
            imageBundles.set(format, bundle);
          }
          const cached = imageCache.obtain(`${image.assetId}:${image.contentHash}`, image.pixels, image.width, image.height, bundle);
          if (!cached) {
            uploadFailures.push(
              `Image "${image.assetId}" needs ${String(Math.round((image.width * image.height * 4) / 1024 / 1024))} MB of texture memory, which exceeds the ${String(96)} MB preview budget. It is not drawn.`,
            );
          }
        }
      }

      // ---- targets ----------------------------------------------------
      const resident = new Map<string, TargetLease>();
      const presentableId = plan.targets.find((t) => t.presentable)?.id ?? plan.targets[0]?.id ?? 'composition';
      if (!pool) pool = createTargetPool(device, tracker, 'mf-pool');
      const activePool = pool;
      const poolSizeBefore = activePool.size;

      const formatOf = (targetId: string, desc: RenderTargetDesc | undefined): GPUTextureFormat =>
        targetId === presentableId ? presentableFormat : ((desc?.format as GPUTextureFormat | undefined) ?? INTERMEDIATE_FORMAT);

      const targetFor = (desc: RenderTargetDesc): TargetLease | null => {
        if (desc.id === presentableId) return null; // handled by the caller's target
        const existing = resident.get(desc.id);
        if (existing) return existing;
        const lease = activePool.acquire(desc.width, desc.height, (desc.format as GPUTextureFormat) ?? INTERMEDIATE_FORMAT);
        resident.set(desc.id, lease);
        return lease;
      };

      const viewOf = (id: string): GPUTextureView | null => {
        if (id === presentableId) return target.view;
        return resident.get(id)?.view ?? null;
      };

      const descOf = (id: string): RenderTargetDesc | undefined => plan.targets.find((t) => t.id === id);

      // Pre-create every offscreen target the plan names. Cheap, deterministic, and
      // it makes a pass that names an undeclared target a reportable error rather
      // than a silent no-op.
      for (const desc of plan.targets) targetFor(desc);

      if (hasFullscreen) {
        for (const pass of plan.passes) {
          if (pass.kind === 'mask' || pass.kind === 'effect' || pass.kind === 'composite' || pass.kind === 'copy' || pass.kind === 'matte') {
            const ids =
              pass.kind === 'composite'
                ? [pass.destination, pass.source, pass.backdrop]
                : pass.kind === 'matte'
                  ? [pass.target, pass.source, pass.matte]
                : pass.kind === 'effect' && pass.mixSource !== undefined
                  ? [pass.target, pass.source, pass.mixSource]
                  : pass.kind === 'mask' && pass.unmaskedSource !== undefined
                    ? [pass.target, pass.source, pass.unmaskedSource]
                    : [pass.target, pass.source];
            for (const id of ids) {
              if (!id || id === presentableId) continue;
              const desc = descOf(id);
              if (!desc) {
                return { ok: false, stats: lastStats, message: `Pass "${pass.id}" references undeclared target "${id}".` };
              }
              targetFor(desc);
            }
          }
        }
      }

      const uniformSlotCount = plan.passes.length + 2;
      const uniforms = ensureUniformBuffer(uniformSlotCount * UNIFORM_STRIDE);
      const uniformData = new Float32Array((uniformSlotCount * UNIFORM_STRIDE) / 4);

      // The previous frame's storage buffers: its submit (if any) has been issued, so they can go.
      releaseFrameStorage();
      const encoder = device.createCommandEncoder({ label: 'mf-frame' });
      /** Byte cursor into the packed vertex buffer, advanced per draw. */
      let drawCursor = 0;
      let imageCursor = 0;
      /**
       * Cached textures for this frame, keyed as the upload stage keyed them.
       *
       * The value is the cache entry, **not** a bind group: a bind group belongs to one pipeline's
       * format, and this frame may draw the same image into a canvas (`bgra8unorm`) and an
       * offscreen target (`rgba8unorm`). Holding a single bind group here is what made an export
       * that followed a preview bind the preview's bind group and silently draw nothing — the
       * C-7 defect. The bind group is resolved per pass, below.
       */
      const imageCacheEntries = new Map<string, CachedImage>();
      for (const pass of plan.passes) {
        if (pass.kind !== 'raster') continue;
        for (const draw of pass.draws) {
          const image = draw.image;
          if (!image) continue;
          const key = `${image.assetId}:${image.contentHash}`;
          if (imageCacheEntries.has(key)) continue;
          const cached = imageCache.peek(key);
          if (cached) imageCacheEntries.set(key, cached);
        }
      }
      let slot = 0;
      let storageBytes: Float32Array | null = null;
      let storageFloats: number[] = [];

      const clearFor = (desc: RenderTargetDesc, encode: boolean): GPUColor => {
        const c = desc.clearColor;
        return encode
          ? { r: clamp01(linearToSrgb(c.r)), g: clamp01(linearToSrgb(c.g)), b: clamp01(linearToSrgb(c.b)), a: c.a }
          : { r: c.r, g: c.g, b: c.b, a: c.a };
      };

      /**
       * Run one fullscreen operation.
       *
       * `loadOp` is `'load'` for every one of these passes: each shader writes a
       * complete colour for every pixel, so nothing needs to be preserved — and
       * `'load'` on a freshly cleared attachment is exactly the same work as
       * `'clear'` without discarding a value the shader never reads.
       */
      const runFullscreen = (
        passId: string,
        pipelineToUse: FullscreenPipeline,
        view: GPUTextureView,
        bindGroup: GPUBindGroup,
        load: 'clear' | 'load',
        clear: GPUColor,
      ): void => {
        const rp = encoder.beginRenderPass({
          label: `mf-${passId}`,
          colorAttachments: [{ view, clearValue: clear, loadOp: load, storeOp: 'store' }],
        });
        rp.setPipeline(pipelineToUse.pipeline);
        rp.setBindGroup(0, bindGroup);
        rp.draw(3);
        rp.end();
        void passId;
      };

      // Execute in the plan's own order and honour `dependsOn` by refusing a pass
      // whose dependency has not already run. That turns an ordering mistake in the
      // compiler into a diagnostic instead of a silently wrong frame.
      const executed = new Set<string>();

      /**
       * Whether a target already holds content this frame.
       *
       * The first pass that writes a target clears it; every later pass that
       * writes the same target must load. A second raster batch that cleared would
       * erase the layer drawn before it — one layer instead of two, with no error
       * and no diagnostic. Tracked per target id rather than per pass id because
       * the question is about the destination, not the pass.
       */
      const written = new Set<string>();
      /** Targets the frame-start clear already covered. */
      const clearedThisFrame = new Set<string>();

      /**
       * Give every target its declared clear colour up front.
       *
       * A target's `clearColor` is part of its description, and a pass that *loads*
       * inherits whatever the attachment held — which is the clear only if something
       * cleared it first. The accumulator's background is painted by a clear, and its
       * first content is a fullscreen composite into its spare (which loads), so
       * without this the accumulator began as uninitialised memory and the frame's
       * background never appeared. Clearing every offscreen target once at frame start
       * costs one pass each and makes "a target starts at its declared clear colour" a
       * property rather than a hope.
       */
      for (const desc of plan.targets) {
        if (desc.id === presentableId) continue;
        const view = viewOf(desc.id);
        if (!view) continue;
        const rp = encoder.beginRenderPass({
          label: `mf-clear-${desc.id}`,
          colorAttachments: [
            { view, clearValue: clearFor(desc, false), loadOp: 'clear', storeOp: 'store' },
          ],
        });
        rp.end();
        written.add(desc.id);
        clearedThisFrame.add(desc.id);
      }

      for (const pass of plan.passes) {
        const missing = (plan.dependsOn[pass.id] ?? []).filter((d) => !executed.has(d));
        if (missing.length > 0) {
          return {
            ok: false,
            stats: lastStats,
            message: `Pass "${pass.id}" depends on ${missing.join(', ')} which had not executed.`,
          };
        }

        if (pass.kind === 'raster') {
          const rasterPass = pass as RasterPass;
          const desc = descOf(rasterPass.target);
          if (!desc) return { ok: false, stats: lastStats, message: `Raster pass target "${rasterPass.target}" is not declared.` };
          const resolvedView = viewOf(rasterPass.target);
          if (!resolvedView) return { ok: false, stats: lastStats, message: `Raster pass target "${rasterPass.target}" has no view.` };

          const isPresentable = rasterPass.target === presentableId;
          const clear = clearFor(desc, isPresentable);
          const rasterFormat = formatOf(rasterPass.target, desc);
          const msaa = activePool.acquire(isPresentable ? target.width : desc.width, isPresentable ? target.height : desc.height, rasterFormat, 4);
          const view = msaa.view;
          try {
          const resolveSamples = () => {
            let resolver = msaaResolvePipelines.get(rasterFormat);
            if (!resolver) {
              const result = createFullscreenPipeline(device, rasterFormat, MSAA_RESOLVE_WGSL, rasterFormat === INTERMEDIATE_FORMAT ? 'fs_resolve' : 'fs_resolve_encoded', 'mf-msaa-resolve');
              if (!result.ok) throw new Error(result.message);
              resolver = result.value; msaaResolvePipelines.set(rasterFormat, resolver);
            }
            const pass = encoder.beginRenderPass({ colorAttachments: [{view:resolvedView,loadOp:'clear',storeOp:'store',clearValue:clear}] });
            pass.setPipeline(resolver.pipeline);
            pass.setBindGroup(0,device.createBindGroup({layout:resolver.bindGroupLayout,entries:[{binding:0,resource:view}]}));
            pass.draw(3); pass.end();
          };
          /**
           * The batch is a render pass, opened on demand.
           *
           * The clear is pushed into a **completed** pass of its own rather than
           * riding on the batch, because a batch and an image pass are two different
           * render passes over the same attachment and cannot be open at once. With
           * the clear already done, every later pass loads unconditionally and the
           * ordering question disappears instead of being tracked with a flag.
           */
          let rp: GPURenderPassEncoder | null = null;
          let batchOpen = false;
          let targetCleared = false;

          const ensureCleared = (): void => {
            if (targetCleared) return;
            const clearPass = encoder.beginRenderPass({
              label: `mf-clear-${rasterPass.target}`,
              colorAttachments: [{ view, clearValue: clear, loadOp: 'clear', storeOp: 'store' }],
            });
            if (!isPresentable) {
              let seed = msaaSeedPipelines.get(rasterFormat);
              if (!seed) {
                const created = createFullscreenPipeline(device, rasterFormat, MSAA_SEED_WGSL, 'fs_seed', 'mf-msaa-seed', 4);
                if (!created.ok) throw new Error(created.message);
                seed = created.value; msaaSeedPipelines.set(rasterFormat, seed);
              }
              clearPass.setPipeline(seed.pipeline);
              clearPass.setBindGroup(0, device.createBindGroup({ layout: seed.bindGroupLayout, entries: [{ binding: 0, resource: resolvedView }] }));
              clearPass.draw(3);
            }
            clearPass.end();
            targetCleared = true;
          };
          const beginBatch = (): void => {
            if (batchOpen) return;
            ensureCleared();
            rp = encoder.beginRenderPass({
              label: `mf-pass-${rasterPass.id}`,
              colorAttachments: [{ view, clearValue: clear, loadOp: 'load', storeOp: 'store' }],
            });
            batchOpen = true;
          };
          const endBatch = (): void => {
            if (!batchOpen || !rp) return;
            rp.end();
            resolveSamples();
            rp = null;
            batchOpen = false;
          };
          const unsupportedBlend = rasterPass.draws.find((d) => (d.blend ?? 'normal') !== 'normal');
          if (unsupportedBlend) {
            endBatch();
            return {
              ok: false,
              stats: lastStats,
              message: `Draw "${unsupportedBlend.nodeId}" uses blend mode "${String(unsupportedBlend.blend)}", which the GPU raster path does not implement. Composite-style isolation is required.`,
            };
          }
          const rasterPipeline = rasterPipelines.get(formatOf(rasterPass.target, desc));
          if (!rasterPipeline) {
            endBatch();
            return {
              ok: false,
              stats: lastStats,
              message: `No raster pipeline for format ${String(formatOf(rasterPass.target, desc))}; the plan draws into a target whose format was not prepared.`,
            };
          }
          /**
           * Draw in the order the compiler emitted them, switching pipeline per
           * draw when the source changes.
           *
           * A run of consecutive flat draws becomes one `draw` over a contiguous
           * slice — that is what keeps a hundred solids costing one call. An image
           * breaks the run: it needs its own pipeline and its own bind group, so it
           * is drawn on its own and the run restarts afterwards. Painter's order is
           * preserved exactly, which is the property that matters; nothing here
           * reorders draws for batching.
           */
          let flatCursor = drawCursor;
          const flushFlat = (run: { bytes: number; vertices: number }): void => {
            if (!buffer || run.vertices === 0) return;
            beginBatch();
            if (!rp) return;
            // `setVertexBuffer` takes (slot, buffer, offset, size) in BYTES;
            // `draw` takes a vertex COUNT.
            rp.setPipeline(rasterPipeline.pipeline);
            rp.setVertexBuffer(0, buffer, flatCursor, run.bytes);
            rp.draw(run.vertices);
            flatCursor += run.bytes;
          };

          let run = { bytes: 0, vertices: 0 };
          let imageError: string | null = null;
          for (const draw of rasterPass.draws) {
            const image = draw.image;
            if (!image) {
              run.bytes += flatVertexCount(draw) * VERTEX_BYTES;
              run.vertices += flatVertexCount(draw);
              continue;
            }
            /**
             * The batch is opened before anything is drawn into it, and an image
             * draw needs a pipeline switch *inside* it. There is no per-draw
             * pipeline, and a pass cannot contain two render passes — so the batch
             * is ended, the image is drawn in its own pass that loads what the batch
             * wrote, and the batch is reopened for the draws that follow.
             *
             * Costs one extra begin/end per image *run*, which is a handful per
             * frame. The alternative — a single pipeline covering both sources — is
             * what `createImagePipeline` exists to avoid.
             */
            if (run.vertices > 0) flushFlat(run);
            run = { bytes: 0, vertices: 0 };
            // Close the batch even when it is empty: an open attachment pass and a
            // beginning image pass on the same view is an invalid encoder state.
            endBatch();

            const key = `${image.assetId}:${image.contentHash}`;
            const cached = imageCacheEntries.get(key);
            const bundle = imagePipelines.get(formatOf(rasterPass.target, desc));
            if (!cached || !bundle) {
              imageError =
                uploadFailures.find((message) => message.includes(image.assetId)) ??
                `Image "${image.assetId}" has no texture or pipeline and was not drawn.`;
              continue;
            }
            ensureCleared();
            const imagePass = encoder.beginRenderPass({
              label: `mf-pass-${rasterPass.id}-image-${image.assetId}`,
              colorAttachments: [{ view, clearValue: clear, loadOp: 'load', storeOp: 'store' }],
            });
            imagePass.setPipeline(bundle.pipeline);
            /**
             * Resolved **per pass**, for this pipeline's format.
             *
             * The cache entry outlives the frame and may have been populated by a preview draw in
             * a different target format. Reusing the bind group stored at upload time binds a
             * layout that belongs to the other pipeline: WebGPU accepts it and the draw writes
             * nothing, which is the silent-blank-frame defect.
             */
            imagePass.setBindGroup(0, imageCache.bindGroupForEntry(cached, key, bundle));
            const bytes = vertexCount(draw) * IMAGE_VERTEX_BYTES;
            if (imageVertexBuffer) {
              imagePass.setVertexBuffer(0, imageVertexBuffer, imageCursor, bytes);
              imagePass.draw(vertexCount(draw));
              imageCursor += bytes;
            }
            imagePass.end();
            resolveSamples();
            // A later flat draw reopens the batch through `beginBatch`, which loads
            // what the image just wrote.
            written.add(rasterPass.target);
          }
          if (run.vertices > 0) flushFlat(run);
          drawCursor = flatCursor;
          endBatch();
          if (imageError) {
            /**
             * An image that cannot be drawn is a *reported* degradation, not a
             * silent hole: the canvas keeps rendering every other layer and the
             * message reaches the diagnostics panel. Failing the whole frame would
             * blank the preview because one photo was too large.
             */
            reportImageIssue(imageError);
          }
          executed.add(pass.id);
          written.add(rasterPass.target);
          void isPresentable;
          } finally { msaa.release(); }
          continue;
        }

        if (pass.kind === 'copy') {
          const src = viewOf(pass.source);
          const dst = viewOf(pass.target);
          if (!src || !dst) return { ok: false, stats: lastStats, message: `Copy pass "${pass.id}" has a missing target.` };
          // A copy is expressed as a load-only render pass with no draws: the
          // contents come from nothing, and a real texture copy would need both
          // textures to carry COPY_* usage. Rather than widen every target's usage,
          // the compiler never emits `copy` and this branch reports if one appears.
          return { ok: false, stats: lastStats, message: `Copy pass "${pass.id}" is not emitted by this compiler version.` };
        }

        if (pass.kind === 'mask') {
          const maskPass = pass as MaskPass;
          const desc = descOf(maskPass.target);
          const view = viewOf(maskPass.target);
          const srcView = viewOf(maskPass.source);
          const unmaskedView = maskPass.unmaskedSource === undefined ? srcView : viewOf(maskPass.unmaskedSource);
          if (!desc || !view || !srcView || !unmaskedView) {
            return { ok: false, stats: lastStats, message: `Mask pass "${pass.id}" has a missing source or target.` };
          }
          const op = maskPass.masks[0];
          if (!op) {
            executed.add(pass.id);
            continue;
          }

          const pointFloats = op.points ? [...op.points] : [0, 0];
          const storeBuf = uploadStorage(new Float32Array([...pointFloats, 0, 0, 0, 0]), `mf-mask-points-${pass.id}`);

          const base = slot * (UNIFORM_STRIDE / 4);
          const geom =
            op.kind === 'rect'
              ? [op.params['x'] ?? 0, op.params['y'] ?? 0, op.params['width'] ?? 0, op.params['height'] ?? 0]
              : op.kind === 'ellipse'
                ? [op.params['x'] ?? 0, op.params['y'] ?? 0, op.params['width'] ?? 0, op.params['height'] ?? 0]
                : op.kind === 'polygon'
                  ? [op.params['sides'] ?? 3, op.params['radius'] ?? 0, op.params['rotationDeg'] ?? 0, 0]
                  : [0, 0, 0, 0];
          const modeIndex = op.mode === 'add' ? 1 : op.mode === 'subtract' ? 2 : 3;
          const values = [
            MASK_KIND[op.kind] ?? 0,
            op.mode === 'add' ? 0 : op.mode === 'subtract' ? 1 : 2,
            op.inverted ? 1 : 0,
            op.feather,
            desc.width,
            desc.height,
            // Point count for a path mask; the shader reads it from `size.z`.
            op.kind === 'path' ? pointFloats.length / 2 : 0,
            maskPass.unmaskedSource !== undefined ? 1 : 0,
            ...geom,
            // `inv0`/`inv1`/`inv2` are three separate vec4 members in the WGSL
            // struct, so each column occupies FOUR floats. Writing the six useful
            // values back to back shifted every later field by six slots: the
            // shader read the translation out of the wrong lanes and every mask
            // was evaluated against a garbage inverse transform, while
            // `cornerRadius`/`closed` were read out of `inv2` and always zero.
            op.inverse[0] ?? 1,
            op.inverse[1] ?? 0,
            0,
            0,
            op.inverse[3] ?? 0,
            op.inverse[4] ?? 1,
            0,
            0,
            op.inverse[6] ?? 0,
            op.inverse[7] ?? 0,
            0,
            0,
            op.params['cornerRadius'] ?? 0,
            op.closed ? 1 : 0,
            0,
            0,
            // Seed colour for a coverage fill. `w` doubles as the flag: a zero alpha
            // means "no seed", so the shader reads the source texture instead. A
            // fully transparent fill therefore cannot be confused with a valid seed,
            // because a zero-alpha fill draws nothing either way.
            op.coverageSource?.r ?? 0,
            op.coverageSource?.g ?? 0,
            op.coverageSource?.b ?? 0,
            op.coverageSource?.a ?? 0,
          ];
          void modeIndex;
          uniformData.set(packFloats(values, MASK_STRUCT_BYTES), base);
          slot += 1;

          const uniformOffset = base * 4;
          const maskSet = fullscreenCache.get(formatOf(maskPass.target, desc));
          if (!maskSet) return { ok: false, stats: lastStats, message: `No mask pipeline for format ${String(formatOf(maskPass.target, desc))}.` };
          const bindGroup = device.createBindGroup({
            label: `mf-mask-bg-${pass.id}`,
            layout: maskSet.mask.bindGroupLayout,
            entries: [
              { binding: 0, resource: srcView },
              { binding: 1, resource: { buffer: uniforms, offset: uniformOffset, size: MASK_STRUCT_BYTES } },
              { binding: 2, resource: { buffer: storeBuf, offset: 0, size: Math.max(16, pointFloats.length * 4) } },
              { binding: 3, resource: unmaskedView },
            ],
          });
          // Writing a different target than it reads, so a clear would only throw
          // away an empty surface; `load` states that the fragment output is the
          // whole result and nothing is being composited underneath.
          runFullscreen(pass.id, maskSet.mask, view, bindGroup, 'load', { r: 0, g: 0, b: 0, a: 0 });
          executed.add(pass.id);
          written.add(maskPass.target);
          continue;
        }

        if (pass.kind === 'effect') {
          const effectPass = pass as EffectPass;
          const srcView = viewOf(effectPass.source);
          const dstView = viewOf(effectPass.target);
          const dstDesc = descOf(effectPass.target);
          if (!srcView || !dstView || !dstDesc) {
            return { ok: false, stats: lastStats, message: `Effect pass "${pass.id}" has a missing target.` };
          }

          /**
           * Directional blur and drop shadow are **single-pass** operations with their own
           * shaders, and they are handled before the separable-blur branch below.
           *
           * That branch exists for `gaussian-blur`, whose compiler emits one pass per axis
           * carrying a pre-built one-dimensional kernel. A directional blur runs at an
           * angle and a drop shadow needs the source's alpha as well as its colour, so
           * neither is expressible as a pass of that kernel — routing them through it
           * applied a horizontal blur and reported success.
           */
          const effectType = effectPass.effect.type;
          if (effectType === 'directional-blur' || effectType === 'drop-shadow') {
            const base = slot * (UNIFORM_STRIDE / 4);
            if (effectType === 'directional-blur') {
              const angleDeg = effectPass.effect.params['angleDeg'] ?? 0;
              const length = effectPass.effect.params['length'] ?? 0;
              // Same sample count the reference uses, so a comparison is exact rather
              // than "close for a large enough length".
              const count = directionalBlurSamples(length);
              const rad = (angleDeg * Math.PI) / 180;
              // The reference's step: `length / max(1, samples - 1)`; offsets are `k·step − length/2`.
              const stepLen = length / Math.max(1, count - 1);
              uniformData.set(
                packFloats(
                  [Math.cos(rad), Math.sin(rad), stepLen, length / 2, count, clamp01(effectPass.effect.opacity), 0, 0],
                  BLUR_STRUCT_BYTES,
                ),
                base,
              );
              slot += 1;
              const set = fullscreenCache.get(formatOf(effectPass.target, dstDesc));
              if (!set) return { ok: false, stats: lastStats, message: `No directional pipeline for format ${String(formatOf(effectPass.target, dstDesc))}.` };
              const bindGroup = device.createBindGroup({
                label: `mf-directional-bg-${pass.id}`,
                layout: set.directional.bindGroupLayout,
                entries: [
                  { binding: 0, resource: srcView },
                  { binding: 1, resource: { buffer: uniforms, offset: base * 4, size: BLUR_STRUCT_BYTES } },
                ],
              });
              runFullscreen(pass.id, set.directional, dstView, bindGroup, 'clear', { r: 0, g: 0, b: 0, a: 0 });
              executed.add(pass.id);
              written.add(effectPass.target);
              continue;
            }

            const params = effectPass.effect.params;
            const radius = params['blur'] ?? 0;
            /**
             * Same kernel the reference builds: sigma is a third of the radius, and the
             * kernel is normalised, so "blur 8" means one thing in both paths.
             */
            const kernel = radius > 0
              ? gaussianKernel(radius / 3, COMPOSITION_LIMITS.maxBlurRadius)
              : [1];
            const count = kernel.length;
            const floats = new Float32Array(kernel);
            const storeBuf = uploadStorage(floats, `mf-kernel-${pass.id}`);
            const tint = effectPass.effect.color ?? { r: 0, g: 0, b: 0, a: 1 };
            uniformData.set(
              packFloats(
                [
                  params['offsetX'] ?? 0,
                  params['offsetY'] ?? 0,
                  radius,
                  clamp01(params['shadowOpacity'] ?? 1),
                  tint.r,
                  tint.g,
                  tint.b,
                  tint.a,
                  count,
                  clamp01(effectPass.effect.opacity),
                  0,
                  0,
                ],
                COMPOSITE_STRUCT_BYTES,
              ),
              base,
            );
            slot += 1;
            const set = fullscreenCache.get(formatOf(effectPass.target, dstDesc));
            if (!set) return { ok: false, stats: lastStats, message: `No shadow pipeline for format ${String(formatOf(effectPass.target, dstDesc))}.` };
            const bindGroup = device.createBindGroup({
              label: `mf-shadow-bg-${pass.id}`,
              layout: set.shadow.bindGroupLayout,
              entries: [
                { binding: 0, resource: srcView },
                { binding: 1, resource: { buffer: uniforms, offset: base * 4, size: COMPOSITE_STRUCT_BYTES } },
                { binding: 2, resource: { buffer: storeBuf, offset: 0, size: floats.byteLength } },
              ],
            });
            runFullscreen(pass.id, set.shadow, dstView, bindGroup, 'clear', { r: 0, g: 0, b: 0, a: 0 });
            executed.add(pass.id);
            written.add(effectPass.target);
            continue;
          }

          const isBlur = effectPass.effect.type === 'gaussian-blur';
          // Glow's two axis passes carry a kernel; its bright pass does not (R5.4).
          const isGlowBlur = effectPass.effect.type === 'glow' && effectPass.kernel !== undefined;

          if ((isBlur || isGlowBlur) && effectPass.kind === 'effect' && effectPass.kernel) {
            const kernel = effectPass.kernel;
            const floats = new Float32Array(kernel);
            const storeBuf = uploadStorage(floats, `mf-kernel-${pass.id}`);
            const base = slot * (UNIFORM_STRIDE / 4);
            const horizontal = effectPass.axis === 'horizontal';
            // Integer texel steps: the shader walks whole pixels, and a float step
            // would be truncated anyway — stating it as an integer here keeps the
            // CPU and GPU sample positions identical by construction.
            /**
             * The effect mix runs on the pass that names a `mixSource` — the last pass of the
             * blur, which the compiler routes away from the effect's input when opacity < 1 so
             * the input survives to be mixed (BUG-33). Every other pass writes the plain blur.
             */
            const mixSource = effectPass.mixSource;
            const mixView = mixSource === undefined ? srcView : viewOf(mixSource);
            if (!mixView) return { ok: false, stats: lastStats, message: `Effect pass "${pass.id}" has a missing mix source.` };
            const mixOpacity = mixSource === undefined ? 1 : clamp01(effectPass.effect.opacity);
            // The glow combine runs on the pass with a mix source: input + intensity · blur (spec §5.6).
            const glowCombine = isGlowBlur && mixSource !== undefined;
            const intensity = effectPass.effect.params['intensity'] ?? 1;
            uniformData.set(
              packFloats(
                [horizontal ? 1 : 0, horizontal ? 0 : 1, (kernel.length - 1) / 2, glowCombine ? 1 : 0, kernel.length, mixOpacity, glowCombine ? intensity : 0, 0],
                BLUR_STRUCT_BYTES,
              ),
              base,
            );
            slot += 1;
            const blurSet = fullscreenCache.get(formatOf(effectPass.target, dstDesc));
            if (!blurSet) return { ok: false, stats: lastStats, message: `No blur pipeline for format ${String(formatOf(effectPass.target, dstDesc))}.` };
            const bindGroup = device.createBindGroup({
              label: `mf-blur-bg-${pass.id}`,
              layout: blurSet.blur.bindGroupLayout,
              entries: [
                { binding: 0, resource: srcView },
                { binding: 1, resource: { buffer: uniforms, offset: base * 4, size: BLUR_STRUCT_BYTES } },
                { binding: 2, resource: { buffer: storeBuf, offset: 0, size: floats.byteLength } },
                { binding: 3, resource: mixView },
              ],
            });
            runFullscreen(pass.id, blurSet.blur, dstView, bindGroup, 'load', { r: 0, g: 0, b: 0, a: 0 });
            executed.add(pass.id);
            written.add(effectPass.target);
            continue;
          }

          const mode = EFFECT_MODE[effectPass.effect.type];
          if (mode === undefined) {
            // Directional blur and drop shadow are not yet implemented as shaders.
            // Reported rather than silently skipped: the CPU reference renders them,
            // so a comparison would catch the difference anyway, and a user should
            // learn the GPU path does not support the effect.
            return {
              ok: false,
              stats: lastStats,
              message: `Effect "${effectPass.effect.type}" is not implemented on the GPU path; the CPU reference supports it.`,
            };
          }

          const pr = effectPass.effect.params;
          const base = slot * (UNIFORM_STRIDE / 4);
          uniformData.set(
            packFloats(
              [
                mode,
                effectPass.effect.opacity,
                0,
                0,
                pr['brightness'] ?? 0,
                pr['contrast'] ?? 0,
                pr['hueDeg'] ?? 0,
                pr['saturation'] ?? 0,
                pr['lightness'] ?? 0,
                pr['inLow'] ?? 0,
                pr['inHigh'] ?? 1,
                pr['gamma'] ?? 1,
                pr['outLow'] ?? 0,
                pr['outHigh'] ?? 1,
                pr['threshold'] ?? 0,
                pr['shape'] ?? 0,
                pr['startX'] ?? 0,
                pr['startY'] ?? 0,
                pr['endX'] ?? 0,
                pr['endY'] ?? 0,
                ...effectColours(effectPass.effect),
              ],
              EFFECT_STRUCT_BYTES,
            ),
            base,
          );
          slot += 1;
          const fxSet = fullscreenCache.get(formatOf(effectPass.target, dstDesc));
          if (!fxSet) return { ok: false, stats: lastStats, message: `No effect pipeline for format ${String(formatOf(effectPass.target, dstDesc))}.` };
          const bindGroup = device.createBindGroup({
            label: `mf-effect-bg-${pass.id}`,
            layout: fxSet.effect.bindGroupLayout,
            entries: [
              { binding: 0, resource: srcView },
              { binding: 1, resource: { buffer: uniforms, offset: base * 4, size: EFFECT_STRUCT_BYTES } },
            ],
          });
          runFullscreen(pass.id, fxSet.effect, dstView, bindGroup, 'load', { r: 0, g: 0, b: 0, a: 0 });
          executed.add(pass.id);
          written.add(effectPass.target);
          continue;
        }

        if (pass.kind === 'matte') {
          const mattePass = pass as MattePass;
          const srcView = viewOf(mattePass.source);
          const matteView = viewOf(mattePass.matte);
          const dstView = viewOf(mattePass.target);
          const dstDesc = descOf(mattePass.target);
          if (!srcView || !matteView || !dstView || !dstDesc) {
            return { ok: false, stats: lastStats, message: `Matte pass "${pass.id}" has a missing target.` };
          }
          const base = slot * (UNIFORM_STRIDE / 4);
          uniformData.set(packFloats([MATTE_MODE[mattePass.mode], 0, 0, 0], MATTE_STRUCT_BYTES), base);
          slot += 1;
          const set = fullscreenCache.get(formatOf(mattePass.target, dstDesc));
          if (!set) return { ok: false, stats: lastStats, message: `No matte pipeline for format ${String(formatOf(mattePass.target, dstDesc))}.` };
          const bindGroup = device.createBindGroup({
            label: `mf-matte-bg-${pass.id}`,
            layout: set.matte.bindGroupLayout,
            entries: [
              { binding: 0, resource: srcView },
              { binding: 1, resource: { buffer: uniforms, offset: base * 4, size: MATTE_STRUCT_BYTES } },
              { binding: 2, resource: matteView },
            ],
          });
          runFullscreen(pass.id, set.matte, dstView, bindGroup, 'load', { r: 0, g: 0, b: 0, a: 0 });
          executed.add(pass.id);
          written.add(mattePass.target);
          continue;
        }

        if (pass.kind === 'composite') {
          const compPass = pass as CompositePass;
          const dstView = viewOf(compPass.destination);
          const backdropView = viewOf(compPass.backdrop);
          const srcView = viewOf(compPass.source);
          if (!dstView || !srcView || !backdropView) {
            return { ok: false, stats: lastStats, message: `Composite pass "${pass.id}" has a missing target.` };
          }
          const base = slot * (UNIFORM_STRIDE / 4);
          uniformData.set(
            packFloats(
              [
                BLEND_INDEX[compPass.blend] ?? 0,
                compPass.opacity,
                compPass.uniformBackdrop ? 1 : 0,
                // The canvas is not an sRGB-format texture, so the output transform
                // is applied by this pass when and only when it writes the canvas.
                compPass.destination === presentableId ? 1 : 0,
                compPass.bounds.x,
                compPass.bounds.y,
                /**
                 * Source pixels per destination pixel — the scale the composite samples at.
                 *
                 * The compiler leaves `bounds` null for a full-frame composite, so the factor
                 * comes from the two textures themselves: the destination is the surface this
                 * pass writes (the canvas, at whatever zoom, or an offscreen target) and the
                 * source is the composition-sized target it reads. A pass that declares bounds
                 * scales within those bounds instead.
                 *
                 * Passing the source's *size* here was the defect: the shader then compared a
                 * destination pixel against the source's dimensions and sampled 1:1 from the
                 * top-left corner of the composition.
                 */
                compositeScale(
                  compPass.destination === presentableId ? surfaceWidth : (descOf(compPass.destination)?.width ?? 1),
                  descOf(compPass.source)?.width ?? 1,
                ),
                compositeScale(
                  compPass.destination === presentableId ? surfaceHeight : (descOf(compPass.destination)?.height ?? 1),
                  descOf(compPass.source)?.height ?? 1,
                ),
                compPass.uniformBackdrop?.r ?? 0,
                compPass.uniformBackdrop?.g ?? 0,
                compPass.uniformBackdrop?.b ?? 0,
                compPass.uniformBackdrop?.a ?? 0,
              ],
              COMPOSITE_STRUCT_BYTES,
            ),
            base,
          );
          slot += 1;
          const compSet = fullscreenCache.get(formatOf(compPass.destination, descOf(compPass.destination)));
          if (!compSet) return { ok: false, stats: lastStats, message: `No composite pipeline for format ${String(formatOf(compPass.destination, descOf(compPass.destination)))}.` };
          const bindGroup = device.createBindGroup({
            label: `mf-composite-bg-${pass.id}`,
            layout: compSet.composite.bindGroupLayout,
            entries: [
              { binding: 0, resource: backdropView },
              { binding: 1, resource: srcView },
              { binding: 2, resource: { buffer: uniforms, offset: base * 4, size: COMPOSITE_STRUCT_BYTES } },
            ],
          });
          runFullscreen(pass.id, compSet.composite, dstView, bindGroup, 'load', { r: 0, g: 0, b: 0, a: 0 });
          executed.add(pass.id);
          written.add(compPass.destination);
          continue;
        }
      }

      /**
       * The canvas must be written even when no pass painted into it directly.
       *
       * A frame whose layers were all composited from offscreen targets produces no
       * raster pass into `composition`, and a swap chain that was never rendered to
       * shows whatever was in it — transparent black on a fresh texture, the previous
       * frame otherwise. A clear-only pass is one render pass with no draws and costs
       * almost nothing, and it makes "every frame begins by clearing the canvas" a
       * property rather than an accident of how the plan happened to be built.
       */
      if (!written.has(presentableId)) {
        const desc = plan.targets.find((t) => t.id === presentableId);
        if (desc) {
          const rp = encoder.beginRenderPass({
            label: 'mf-clear-canvas',
            colorAttachments: [
              { view: target.view, clearValue: clearFor(desc, true), loadOp: 'clear', storeOp: 'store' },
            ],
          });
          rp.end();
        }
      }

      if (slot > 0) {
        device.queue.writeBuffer(uniforms, 0, uniformData.buffer, 0, slot * UNIFORM_STRIDE);
      }
      void storageBytes;
      void storageFloats;

      device.queue.submit([encoder.finish()]);

      // Release every offscreen lease so the pool can reuse the textures next frame.
      for (const lease of resident.values()) lease.release();

      const stats: FrameStats = {
        passes: plan.passes.length,
        draws: totalDraws,
        vertexBytes: totalBytes,
        cpuMs: performance.now() - start,
        targetsCreated: Math.max(0, activePool.size - poolSizeBefore),
        imageIssues,
        imageCacheBytes: imageCache.bytes,
      };
      lastStats = stats;
      return { ok: true, stats };
    },

    trimTargets() { pool?.trim(); },
    dispose() {
      for (const p of rasterPipelines.values()) p.dispose();
      rasterPipelines.clear();
      msaaSeedPipelines.clear();
      msaaResolvePipelines.clear();
      for (const p of imagePipelines.values()) p.dispose();
      imagePipelines.clear();
      imageCache.clear();
      if (imageVertexBuffer) {
        imageVertexBuffer.destroy();
        if (imageVertexRecord) tracker.release(imageVertexRecord);
        imageVertexBuffer = null;
        imageVertexCapacity = 0;
      }
      if (vertexBuffer) {
        vertexBuffer.destroy();
        tracker.release(vertexBufferRecord);
        vertexBuffer = null;
        vertexCapacity = 0;
      }
      uniformBuffer?.destroy();
      uniformBuffer = null;
      uniformCapacity = 0;
      releaseFrameStorage();
      pool?.dispose();
      pool = null;
      fullscreenCache.clear();
    },
  };
}

export type { DrawCommand };
