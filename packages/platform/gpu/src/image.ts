/**
 * The image pipeline (Stage 5).
 *
 * ## Why a separate pipeline rather than a texture flag
 *
 * A flat-colour draw carries its colour in a vertex attribute; an image draw
 * carries a texture binding and two more floats per vertex. WebGPU pipelines are
 * created from a complete vertex layout plus bind-group layout, so the two cannot
 * share one without a dynamic branch and a binding that exists only sometimes —
 * which is exactly the kind of half-valid pipeline that fails validation on some
 * drivers and works on others. Two pipelines, chosen per draw, is the honest
 * version.
 *
 * ## Colour
 *
 * The texture holds **sRGB-encoded, straight-alpha** RGBA8 — the decoded file
 * bytes, uploaded unchanged. The fragment shader decodes to linear and
 * premultiplies, matching what the CPU reference does at the same point, so an
 * image composited on the GPU and in the reference agree. Encoding is applied once
 * at the end by whichever pass writes the canvas, exactly as it is for every other
 * source of colour.
 *
 * A `rgba8unorm-srgb` texture format would decode in hardware, but it also
 * *encodes* on write, and the intermediate this layer lands in is `rgba16float`
 * holding linear values. Doing the decode explicitly keeps one convention in the
 * shader for both target kinds.
 */
import type { ResourceTracker } from './resources.js';

export const IMAGE_WGSL = /* wgsl */ `
struct VertexOut {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) tint: vec4f,
};

@vertex
fn vs_main(
  @location(0) position: vec2f,
  @location(1) uv: vec2f,
  @location(2) tint: vec4f,
) -> VertexOut {
  var out: VertexOut;
  out.position = vec4f(position, 0.0, 1.0);
  out.uv = uv;
  out.tint = tint;
  return out;
}

fn srgb_to_linear(c: vec3f) -> vec3f {
  let isLow = c <= vec3f(0.04045);
  let low = c / 12.92;
  let high = pow((c + vec3f(0.055)) / 1.055, vec3f(2.4));
  return select(high, low, isLow);
}

@group(0) @binding(0) var img: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4f {
  let texel = textureSample(img, samp, in.uv);
  let a = texel.a * in.tint.a;
  let linear = srgb_to_linear(texel.rgb);
  // Premultiplied, matching the reference's sample-then-premultiply order.
  return vec4f(linear * a, a);
}
`;

/**
 * A tint-only variant for the canvas.
 *
 * The difference is the output transform: an offscreen target holds linear
 * premultiplied values, the canvas holds encoded bytes. Same split as the flat
 * colour pipeline, for the same reason — applying the transform twice makes every
 * image visibly too bright.
 */
export const IMAGE_ENCODE_WGSL = IMAGE_WGSL.replace(
  `  // Premultiplied, matching the reference's sample-then-premultiply order.
  return vec4f(linear * a, a);`,
  `  // Encode once, on the un-premultiplied colour, then re-premultiply.
  let srgb = select(
    vec3f(1.055) * pow(max(linear, vec3f(0.0)), vec3f(1.0 / 2.4)) - vec3f(0.055),
    linear * 12.92,
    linear <= vec3f(0.0031308),
  );
  return vec4f(srgb * a, a);`,
);

export interface ImagePipelineBundle {
  readonly pipeline: GPURenderPipeline;
  readonly sampler: GPUSampler;
  /**
   * The colour format this pipeline writes.
   *
   * Recorded so a cached texture can carry one bind group **per format**. The preview draws into
   * a `bgra8unorm` canvas and an export into an `rgba8unorm` offscreen target; a bind group built
   * for one is not usable with the other's pipeline, and WebGPU does not say so — it validates the
   * submission and then writes nothing. See `CachedImage.bindGroups`.
   */
  readonly format: GPUTextureFormat;
  dispose(): void;
}

export type ImagePipelineOutcome =
  | { readonly ok: true; readonly bundle: ImagePipelineBundle }
  | { readonly ok: false; readonly message: string };

/**
 * Vertex layout: position (2), uv (2), tint (4) — eight floats, 32 bytes.
 *
 * The tint multiplies the texture's alpha only; per-draw colour on an image would
 * be a second, undocumented colour control that the document does not have.
 */
export const IMAGE_VERTEX_BYTES = 32;

export function createImagePipeline(
  device: GPUDevice,
  format: GPUTextureFormat,
  tracker: ResourceTracker,
  options: { readonly encode?: boolean; readonly sampleCount?: 1 | 4 } = {},
): ImagePipelineOutcome {
  try {
    const encode = options.encode ?? false;
    const module = device.createShaderModule({
      code: encode ? IMAGE_ENCODE_WGSL : IMAGE_WGSL,
      label: encode ? 'mf-image-shader-encode' : 'mf-image-shader',
    });
    const moduleRecord = tracker.track('shaderModule', 'mf-image-shader');
    const sampler = device.createSampler({
      label: 'mf-image-sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      // `clamp-to-edge` and not `repeat`: a bilinear tap at the border of an image
      // must not wrap to the opposite edge, which would put a stripe of the far
      // side of the picture down its left edge.
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    const samplerRecord = tracker.track('sampler', 'mf-image-sampler');

    const pipeline = device.createRenderPipeline({
      label: 'mf-image-pipeline',
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vs_main',
        buffers: [{
          arrayStride: IMAGE_VERTEX_BYTES,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x2' },
            { shaderLocation: 1, offset: 8, format: 'float32x2' },
            { shaderLocation: 2, offset: 16, format: 'float32x4' },
          ],
        }],
      },
      fragment: {
        module,
        entryPoint: 'fs_main',
        targets: [{
          format,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      multisample: { count: options.sampleCount ?? 1 },
    });
    const pipelineRecord = tracker.track('pipeline', 'mf-image-pipeline');

    return {
      ok: true,
      bundle: {
        pipeline,
        sampler,
        format,
        dispose() {
          tracker.release(pipelineRecord);
          tracker.release(samplerRecord);
          tracker.release(moduleRecord);
        },
      },
    };
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? cause.message : String(cause) };
  }
}

/* ------------------------------------------------------------------ *
 * Texture cache
 * ------------------------------------------------------------------ */

export interface CachedImage {
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
  /**
   * Bind groups, one per pipeline the texture has been drawn with.
   *
   * ## Why this is a map and not a single bind group (defect C-7)
   *
   * A bind group is created against **one pipeline's** bind-group layout. This build has a
   * separate image pipeline per target format: the preview's canvas is `bgra8unorm` and an
   * export's offscreen target is `rgba8unorm`. The cache key was `assetId:contentHash`, which
   * is the same in both, so an export that followed a preview hit the cached entry and re-bound
   * a bind group built for the *other* format's pipeline.
   *
   * WebGPU does not raise an error for that — the layout is isomorphic, so validation passes.
   * The draw is submitted and writes nothing. Measured: `exec ok=true draws=1 issues=[]`, plan
   * carries one raster pass with one image draw, cache hit reported, and the readback is **all
   * zero including the background clear**. That is exactly the C-7 symptom that survived two
   * stages and was previously attributed to device contention.
   */
  readonly bindGroups: Map<GPUTextureFormat, GPUBindGroup>;
  readonly bytes: number;
}

/**
 * Image textures, keyed by asset id and content hash.
 *
 * ## Why a cache with an explicit budget
 *
 * A preview re-renders on every scrub, and uploading a 12-megapixel photo at each
 * of 300 frames of a scrub would stall the worker for seconds. The texture is
 * therefore kept across frames and re-uploaded only when the content hash changes.
 *
 * The budget is a **byte** budget, not a count: eight 8K images is 2 GB, eight
 * 64×64 icons is 128 kB. Eviction is least-recently-used, and the evicted total is
 * reported so the diagnostics panel can show that pressure exists rather than
 * silently degrading a preview.
 */
export class ImageCache {
  private readonly entries = new Map<string, CachedImage>();
  private readonly order: string[] = [];
  private bytesHeld = 0;

  constructor(
    private readonly device: GPUDevice,
    private readonly tracker: ResourceTracker,
    private readonly budgetBytes: number = 96 * 1024 * 1024,
  ) {}

  get bytes(): number {
    return this.bytesHeld;
  }

  get size(): number {
    return this.entries.size;
  }

  /**
   * The bind group for this texture under this pipeline's format, created on first use.
   *
   * A texture's view and sampler are format-agnostic; the *bind group* is not, because it is built
   * from `pipeline.getBindGroupLayout(0)` of one specific pipeline. Caching one per format is the
   * only correct thing short of rebuilding the pipeline layout by hand — and it is cheap, because a
   * session uses at most two formats (canvas and offscreen).
   */
  private bindGroupFor(
    texture: GPUTexture,
    view: GPUTextureView,
    pipelineBundle: ImagePipelineBundle,
    key: string,
  ): GPUBindGroup {
    const existing = this.entries.get(key)?.bindGroups.get(pipelineBundle.format);
    if (existing) return existing;
    void texture;
    return this.device.createBindGroup({
      label: `mf-image-bg-${key}-${pipelineBundle.format}`,
      layout: pipelineBundle.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: view },
        { binding: 1, resource: pipelineBundle.sampler },
      ],
    });
  }

  /**
   * Bind group for an existing entry under a given pipeline, creating and remembering it.
   *
   * The executor calls this instead of reading a single stored bind group, which is what makes a
   * cache hit safe across formats.
   */
  bindGroupForEntry(entry: CachedImage, key: string, pipelineBundle: ImagePipelineBundle): GPUBindGroup {
    const existing = entry.bindGroups.get(pipelineBundle.format);
    if (existing) return existing;
    const created = this.device.createBindGroup({
      label: `mf-image-bg-${key}-${pipelineBundle.format}`,
      layout: pipelineBundle.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: entry.view },
        { binding: 1, resource: pipelineBundle.sampler },
      ],
    });
    entry.bindGroups.set(pipelineBundle.format, created);
    this.tracker.track('bindGroup', `mf-image-bg-${key}-${pipelineBundle.format}`);
    return created;
  }

  private evictToFit(needed: number): void {
    while (this.bytesHeld + needed > this.budgetBytes && this.order.length > 0) {
      const oldest = this.order.shift()!;
      const entry = this.entries.get(oldest);
      if (!entry) continue;
      entry.texture.destroy();
      this.entries.delete(oldest);
      this.bytesHeld -= entry.bytes;
    }
  }

  /**
   * Fetch or upload an image.
   *
   * Returns `null` when the image does not fit even in an empty cache: refusing is
   * better than evicting everything and then failing anyway, because the preview
   * would then have lost its other textures for nothing.
   */
  obtain(
    key: string,
    pixels: Uint8ClampedArray,
    width: number,
    height: number,
    pipelineBundle: ImagePipelineBundle,
  ): CachedImage | null {
    const existing = this.entries.get(key);
    if (existing) {
      const at = this.order.indexOf(key);
      if (at >= 0) this.order.splice(at, 1);
      this.order.push(key);
      return existing;
    }

    const bytes = width * height * 4;
    if (bytes > this.budgetBytes) return null;
    this.evictToFit(bytes);

    /**
     * `rgba8unorm`, not `rgba8unorm-srgb`.
     *
     * The shader decodes explicitly (see the module comment). Choosing the sRGB
     * format here *and* decoding in the shader would decode twice, and the image
     * would come out noticeably darker than the reference's.
     */
    const texture = this.device.createTexture({
      label: `mf-image-${key}`,
      size: { width, height },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.tracker.track('texture', `mf-image-${key}`);

    // `bytesPerRow` may be non-aligned; `writeTexture` does not require 256-byte
    // alignment (that rule applies to `copyBufferToTexture`), but the data must
    // cover every row exactly.
    this.device.queue.writeTexture(
      { texture },
      pixels,
      { bytesPerRow: width * 4, rowsPerImage: height },
      { width, height },
    );

    const view = texture.createView();
    const bindGroups = new Map<GPUTextureFormat, GPUBindGroup>();
    const bindGroup = this.bindGroupFor(texture, view, pipelineBundle, key);
    bindGroups.set(pipelineBundle.format, bindGroup);
    this.tracker.track('bindGroup', `mf-image-bg-${key}`);

    const entry: CachedImage = { texture, view, bindGroups, bytes };
    this.entries.set(key, entry);
    this.order.push(key);
    this.bytesHeld += bytes;
    return entry;
  }

  /** The entry for a key, without touching its recency or uploading anything. */
  peek(key: string): CachedImage | null {
    return this.entries.get(key) ?? null;
  }

  clear(): void {
    for (const entry of this.entries.values()) entry.texture.destroy();
    this.entries.clear();
    this.order.length = 0;
    this.bytesHeld = 0;
  }
}
