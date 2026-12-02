/**
 * The compiled render plan.
 *
 * Output of pass compilation and the input to GPU execution. It contains **no GPU
 * objects and no document types** — a `@mf/gpu` backend walks it. Keeping it plain
 * data means compilation can be unit-tested in Node with no device present, and a
 * future backend can consume the same plan.
 *
 * ## Version 2 (Stage 4)
 *
 * v2 adds three things and removes nothing:
 *
 * - **Operations per draw**: blend mode, mask list, effect list. A v1 draw has
 *   none of them and means "normal blend, no masks, no effects", so a Stage 2/3
 *   plan is a valid v2 plan.
 * - **Pass kinds**: `raster` (draw triangles into a target), plus `copy`,
 *   `mask`, `effect` and `composite`, which are fullscreen operations between two
 *   targets.
 * - **Multiple targets**, with explicit `dependsOn` edges so execution order is
 *   data rather than array position.
 *
 * The reason operations live on the *draw* rather than in a separate node graph is
 * that they describe one layer's own appearance. Splitting them would let a plan
 * express "blur the layer after compositing it", which is a different image and
 * not what the IR says.
 */

export type TargetFormatId = 'bgra8unorm-srgb' | 'rgba8unorm';

/**
 * Format of an intermediate target.
 *
 * `rgba16float` for every offscreen surface: effects and blending must not
 * quantise to 8 bits between passes, or a chain of three effects loses visible
 * precision in dark regions. `bgra8unorm-srgb` is only ever the final canvas.
 */
export type IntermediateFormatId = 'rgba16float';

export interface RenderTargetDesc {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  /** Preferred canvas format; the backend may substitute its own preferred format. */
  readonly format: TargetFormatId | IntermediateFormatId;
  readonly clearColor: { readonly r: number; readonly g: number; readonly b: number; readonly a: number };
  /** True for the swap-chain target; false for an offscreen surface. */
  readonly presentable?: boolean;
}

/** A draw in clip space, pre-resolved by the compiler so the backend does no maths. */
export interface DrawCommand {
  /** Canonical full-frame pixel vertices for tile-invariant sample coverage. */
  readonly coverageVertices?: readonly number[];
  readonly nodeId: string;
  /**
   * A triangle list as flattened `[x,y]` pairs in normalized device coordinates.
   *
   * A plain rectangle is 2 triangles (12 floats), but curved geometry is
   * tessellated, so a rounded rect or ellipse carries many more. The length is
   * therefore always a multiple of 6 floats — 3 vertices per triangle — and
   * consumers must derive the vertex count with `vertexCount` rather than
   * assuming two triangles. A backend that hard-codes 6 vertices per draw
   * silently renders only the first triangle of every curved shape.
   */
  readonly vertices: readonly number[];
  /** Linear premultiplied RGBA. */
  readonly color: { readonly r: number; readonly g: number; readonly b: number; readonly a: number };
  /**
   * Blend mode for this draw. Absent means `normal`.
   *
   * Carried per draw rather than per pass because a pass holds many layers and
   * each may blend differently against what is already in the target.
   */
  readonly blend?: string;
  /**
   * Index of the operation chain this draw belongs to.
   *
   * Draws sharing an `opChain` are the same layer: they are rasterised into the
   * same intermediate before the chain's effects and mask are applied. Two
   * separate `DrawCommand`s are emitted for one stroked shape — fill and stroke —
   * and they must be effected together, not separately.
   */
  readonly opChain?: string;
  /**
   * An image this draw paints instead of a flat colour.
   *
   * Present on a draw whose node is an `image` node. The vertex data still covers
   * the placement quad, so the pipeline's rasterisation, masks and effects all work
   * unchanged; only the fragment source differs.
   */
  readonly image?: ImageOp;
}

/* ------------------------------------------------------------------ *
 * Fullscreen operations
 * ------------------------------------------------------------------ */

export interface MaskOp {
  readonly kind: 'rect' | 'ellipse' | 'line' | 'polygon' | 'path';
  readonly mode: 'add' | 'subtract' | 'intersect';
  readonly inverted: boolean;
  readonly feather: number;
  /** Transform from this target's space into the mask's local space. */
  readonly inverse: readonly number[];
  readonly params: Readonly<Record<string, number>>;
  /** Flattened [x,y,…] pairs for a path; empty otherwise. */
  readonly points?: readonly number[];
  readonly closed?: boolean;
  /**
   * Colour the pass writes where nothing has been drawn yet, in linear premultiplied
   * RGBA. Absent means "read the source texture".
   *
   * A curved shape's fill uses this: the *source* is empty for a curved shape, so
   * evaluating shape coverage at every pixel and multiplying a blank texture would
   * produce nothing. Seeding a fill colour instead turns the mask pass into
   * `colour · coverage` directly, which is exactly the reference's
   * accumulate-coverage-then-apply-once algebra and needs no anti-aliasing
   * approximation anywhere.
   */
  readonly coverageSource?: {
    readonly r: number;
    readonly g: number;
    readonly b: number;
    readonly a: number;
  };
}

/**
 * An image raster operation (Stage 5).
 *
 * ## Why the pixels travel with the plan
 *
 * The plan is posted to a worker, so whatever carries the image must be
 * structured-cloneable. `Uint8ClampedArray` is; a texture handle is not. Sending
 * the decoded RGBA per frame is wasteful in principle and simple in practice, and
 * the alternative — an asset-id protocol with a load message, an acknowledgement
 * and a lifetime — is a whole second state machine in the worker that would have
 * to be built, tested and kept in sync with cache eviction.
 *
 * The executor deduplicates by `assetId` + content hash and re-uploads only when
 * one changes, so the cost of the simple design is a structured clone per frame
 * and the cost of the complex one is a cache coherency bug. For a preview that
 * renders on demand rather than continuously, the clone is the right trade.
 */
export interface ImageOp {
  readonly kind: 'image';
  readonly assetId: string;
  /**
   * Content key for upload deduplication: the pixel producer's revision when it issued one,
   * otherwise a 64-bit non-cryptographic hash of **every** byte, computed once per buffer
   * (`pixelContentKey` in `@mf/ir`). Any change to the pixels changes the key (BUG-03, fixed in R2).
   */
  readonly contentHash: string;
  readonly width: number;
  readonly height: number;
  /** Straight-alpha sRGB-encoded RGBA8, row-major. */
  readonly pixels: Uint8ClampedArray;
  /** Placement rect in composition space, already transformed. */
  readonly quad: readonly [number, number, number, number];
  /**
   * Texture coordinates, two per vertex, in the same order as the draw's vertices.
   *
   * Carried rather than derived in the shader: a rotated or scaled quad cannot map
   * screen position to texture coordinates with a rectangle, and deriving them from
   * vertex index would break the moment the quad gained another triangle.
   */
  readonly uvs: readonly number[];
  /** Opacity, 0..1. */
  readonly opacity: number;
}

export interface EffectOp {
  readonly type:
    | 'gaussian-blur'
    | 'directional-blur'
    | 'brightness-contrast'
    | 'hue-saturation'
    | 'levels'
    | 'drop-shadow'
    | 'glow'
    | 'gradient-ramp'
    | 'fill'
    | 'tint';
  readonly opacity: number;
  readonly params: Readonly<Record<string, number>>;
  readonly color?: { readonly r: number; readonly g: number; readonly b: number; readonly a: number };
  readonly secondaryColor?: { readonly r: number; readonly g: number; readonly b: number; readonly a: number };
}

/** Rasterise triangles into a target. */
/**
 * A raster pass draws a batch of triangle lists into one target.
 *
 * Every draw in a pass shares a target and a dependency set, which is what lets a
 * backend submit them in one draw call group. A pass never mixes a draw that must
 * be isolated with one that must not.
 */
export interface RasterPass {
  readonly kind: 'raster';
  readonly id: string;
  readonly target: string;
  readonly draws: readonly DrawCommand[];
}

/** Copy a target into another target. */
export interface CopyPass {
  readonly kind: 'copy';
  readonly id: string;
  readonly target: string;
  readonly source: string;
}

/**
 * Apply one mask: `target` ← `source` × coverage.
 *
 * Source and destination are distinct because WebGPU forbids a texture being
 * bound as a sampled source and a render attachment in the same pass. The compiler
 * ping-pongs between two layer targets, so a mask chain costs no extra copy — it
 * simply alternates which of the pair holds the current result.
 */
export interface MaskPass {
  readonly kind: 'mask';
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly masks: readonly MaskOp[];
  /**
   * The layer **before any mask**, for an `add` mask that is not the first in its chain (R5, BUG-36).
   *
   * `add` is a union (`coverage = min(1, coverage + m)`), which a pass that only multiplies its
   * source cannot express. When this is set the shader recovers the coverage so far as
   * `source.a / unmasked.a` and writes `unmasked × min(1, coverage + m)`.
   */
  readonly unmaskedSource?: string;
}

/**
 * Apply one effect: `target` ← effect(`source`).
 *
 * Separate source and destination because a separable blur needs two passes and
 * because reading and writing one texture in the same pass is not permitted by
 * WebGPU. The compiler alternates between two targets so no extra copy is needed.
 */
export interface EffectPass {
  readonly kind: 'effect';
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly effect: EffectOp;
  /** Which axis a separable pass covers; absent for a single-pass effect. */
  readonly axis?: 'horizontal' | 'vertical';
  /** Kernel weights for a separable Gaussian pass, precomputed so the GPU and CPU share them. */
  readonly kernel?: readonly number[];
  /**
   * The target holding the **effect's input**, when it is not `source` (R5, BUG-33).
   *
   * An effect's result is mixed with its input by `effect.opacity` (spec §5.1). A single-pass
   * effect reads its input as `source` and mixes in the same shader. The separable blur's second
   * pass reads the first pass's output instead, so at opacity < 1 the compiler keeps the input in a
   * target of its own and names it here; the executor mixes against it. Absent: no mix beyond what
   * the pass's own `source` provides (opacity 1 for a non-final blur pass).
   */
  readonly mixSource?: string;
}

/**
 * Composite one target over another: `destination` ← `source` over `backdrop`.
 *
 * Three distinct targets, because the result cannot be written to either input:
 * the backdrop is read for every pixel and the source is read for its own. The
 * compiler therefore keeps a spare composition-sized target and alternates the
 * result between it and the parent's target.
 */
export interface CompositePass {
  readonly kind: 'composite';
  readonly id: string;
  readonly destination: string;
  readonly backdrop: string;
  readonly source: string;
  readonly blend: string;
  /** Opacity applied to the source as it is composited. */
  readonly opacity: number;
  /** World-space rect the source occupies inside the destination, in destination pixels. */
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /**
   * A backdrop supplied as a constant colour instead of a texture.
   *
   * Used by the frame's closing composite, where the destination is the canvas
   * itself and therefore cannot also be read. Supplying the background as data
   * keeps the arithmetic identical — the shader composites the source over the
   * same colour the clear would have written — without needing a third surface or
   * a texture copy.
   */
  readonly uniformBackdrop?: { readonly r: number; readonly g: number; readonly b: number; readonly a: number };
  /**
   * Where the backdrop's content sits relative to the destination.
   *
   * The destination starts as a copy of the backdrop, so this is always the whole
   * destination rect. It is stated rather than implied because a future tiled or
   * offset composite would need it, and an implicit identity is exactly the kind of
   * assumption that becomes wrong silently.
   */
  readonly backdropOffset: { readonly x: number; readonly y: number };
}

/**
 * Apply a track matte (R5.3, spec §3.2): `target` ← `source` × f(`matte`), where f is the matte's
 * alpha or premultiplied Rec. 709 luminance, or one minus either. `matte` holds the matte layer,
 * rendered into a target of its own; source, matte and target are three distinct targets.
 */
export interface MattePass {
  readonly kind: 'matte';
  readonly id: string;
  readonly source: string;
  readonly matte: string;
  readonly target: string;
  readonly mode: 'alpha' | 'alpha-inverted' | 'luma' | 'luma-inverted';
}

export type RenderPass = RasterPass | CopyPass | MaskPass | EffectPass | CompositePass | MattePass;

export interface RenderPlan {
  readonly rasterOrigin?: { readonly x: number; readonly y: number };
  readonly version: 2;
  readonly targets: readonly RenderTargetDesc[];
  /** Executed in order; `dependsOn` expresses ordering constraints explicitly. */
  readonly passes: readonly RenderPass[];
  /** Pass id → ids of passes that must complete first. */
  readonly dependsOn: Readonly<Record<string, readonly string[]>>;
  /** Signature of the evaluated frame this plan was compiled from. */
  readonly sourceSignature: string;
  /**
   * Number of offscreen targets the plan can have live at once.
   *
   * Computed by the compiler so the backend's pool can be sized up front and the
   * memory tests can assert a bound rather than a measurement on one machine.
   */
  readonly peakTargets: number;
}

export interface PassDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
  readonly passId?: string;
  readonly nodeId?: string;
}

/**
 * Raster passes in order.
 *
 * Tests and diagnostics that want "the draws" should not have to narrow a tagged
 * union at every call site. This helper keeps the union honest (a copy pass really
 * has no draws) while giving callers one correct way to ask.
 */
export const rasterPasses = (plan: RenderPlan): readonly RasterPass[] =>
  plan.passes.filter((p): p is RasterPass => p.kind === 'raster');

/**
 * Vertex count of a draw, i.e. one per `[x,y]` pair.
 *
 * Backends that upload vertices as a packed triangle list need this to size both
 * the upload and the draw call. It lives next to `DrawCommand` so the executor and
 * the plan tests agree on one definition; the count is never a constant 6.
 */
export const vertexCount = (draw: DrawCommand): number => draw.vertices.length / 2;

export type CompileResult =
  | { readonly ok: true; readonly plan: RenderPlan; readonly diagnostics: readonly PassDiagnostic[] }
  | { readonly ok: false; readonly diagnostics: readonly PassDiagnostic[] };
