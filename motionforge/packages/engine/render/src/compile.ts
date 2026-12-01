/**
 * Pass compilation: evaluated render IR → ordered, executable render plan.
 *
 * Design rules held here:
 *  - **Pure.** No device, no DOM, no clock. Same input → identical plan.
 *  - **Deterministic.** Diagnostics are produced in a stable order and the plan
 *    is JSON-stable, so a golden-file test can pin compilation output.
 *  - **Total.** Every input either compiles or returns typed diagnostics; it
 *    never throws and never silently drops content it does not understand.
 *
 * ## Shape of the compiled output
 *
 * A frame becomes a **back-to-front walk of the scene tree**, where each layer
 * that needs isolated work gets its own offscreen target:
 *
 * ```
 * target "layer-0"  ← rasterise the layer's triangles
 * pass   "mask-0"   ← target "layer-0" × mask coverage, in place
 * pass   "fx-0-a"   ← effect onto "layer-0b"
 * pass   "fx-0-b"   ← next effect back onto "layer-0a"
 * pass   "comp-0"   ← composite "layer-0a" over "composition"
 * ```
 *
 * A layer with no masks, no effects and normal blend skips all of that and is
 * drawn straight into the composition target — which is why an unchanged Stage 2
 * frame compiles to exactly the plan it did before. Isolation is a cost paid only
 * where the document asks for it.
 *
 * ## Why the mask is a pass and not part of the fragment shader
 *
 * A mask is an arbitrary shape with a feather ramp; evaluating it per fragment
 * would put geometry predicates in WGSL, where they cannot be unit-tested without
 * a device. As a fullscreen pass over the layer's own target it is one shader with
 * a shape selector, checked by the GPU parity tests against the CPU reference.
 */
import { applyMat3, clamp01, frameSignature, gaussianKernel, pixelContentKey } from '@mf/ir';
import type {
  BlendMode,
  CompositionRefNode,
  EvaluatedFrame,
  GroupNode,
  ImageNode,
  IrEffect,
  IrTrackMatte,
  IrMask,
  IrShapeGeometry,
  SceneNode,
  ShapeNode,
  SolidNode,
  TextNode,
} from '@mf/ir';
import { COMPOSITION_LIMITS } from '@mf/ir';
import type { ParticleNode, Scene3DNode } from '@mf/ir';
import type {
  CompileResult,
  DrawCommand,
  EffectOp,
  EffectPass,
  MaskOp,
  PassDiagnostic,
  RenderPass,
  RenderPlan,
  RenderTargetDesc,
} from './plan.js';
import { coverageSpans, spanTriangles } from './tessellate.js';

const PLAN_VERSION = 2 as const;
const COMPOSITION_TARGET = 'composition';

/** Convert a composition-pixel point to normalized device coordinates. */
function toNdc(x: number, y: number, w: number, h: number): [number, number] {
  return [(x / w) * 2 - 1, 1 - (y / h) * 2];
}

/** Inverse of a column-major affine Mat3, or null when singular. */
function invertAffine(m: readonly number[]): readonly number[] | null {
  const a = m[0]!;
  const b = m[1]!;
  const c = m[3]!;
  const d = m[4]!;
  const e = m[6]!;
  const f = m[7]!;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  // Column-major inverse of the affine block.
  return [d / det, -b / det, 0, -c / det, a / det, 0, (c * f - d * e) / det, (b * e - a * f) / det, 1];
}

function maskToOp(mask: IrMask, layerTransform: readonly number[]): MaskOp | null {
  const inverse = invertAffine(layerTransform);
  if (!inverse) return null;
  const g = mask.geometry;
  const base = {
    mode: mask.mode,
    inverted: mask.inverted,
    feather: Math.min(mask.feather, COMPOSITION_LIMITS.maxBlurRadius),
    inverse,
  };
  switch (g.kind) {
    case 'rect':
      return { ...base, kind: 'rect', params: { x: g.x, y: g.y, width: g.width, height: g.height, cornerRadius: g.cornerRadius } };
    case 'ellipse':
      return { ...base, kind: 'ellipse', params: { x: g.x, y: g.y, width: g.width, height: g.height } };
    case 'polygon':
      return { ...base, kind: 'polygon', params: { sides: g.sides, radius: g.radius, rotationDeg: g.rotationDeg } };
    case 'path':
      return {
        ...base,
        kind: 'path',
        params: {},
        points: g.points.flatMap((p) => [p.x, p.y]),
        closed: g.closed,
      };
    case 'line':
      // Rejected at validation; reported here so a plan never silently loses a mask.
      return null;
  }
}

/**
 * A curved shape's fill, expressed as a coverage operation.
 *
 * The GPU rasterises triangles, so a rounded rectangle or an ellipse has to be
 * tessellated, and its silhouette then differs from the reference renderer's exact
 * implicit equation by up to a pixel per rim sample. That difference is bounded but
 * non-zero, and asserting a tolerance for it would also excuse a genuine offset.
 *
 * Instead, curved fills reuse the mask pass: the shape is evaluated analytically at
 * each pixel centre, exactly as the reference does, and the result multiplies the
 * fill colour seeded by `coverageSource`. Hard-edged rectangles and polygons that
 * are already exact keep the triangle path, which is cheaper.
 *
 * The `intersect` mode is used because coverage starts at 1 and the multiply absorbs
 * it; `inverted: false` means the fill keeps the shape's interior.
 */
function curvedFillOp(geometry: IrShapeGeometry, transform: readonly number[], alpha: number, color: { r: number; g: number; b: number; a: number }): MaskOp | null {
  const inverse = invertAffine(transform);
  if (!inverse) return null;
  const base = {
    mode: 'intersect' as const,
    inverted: false,
    feather: 0,
    inverse,
    coverageSource: { r: color.r * alpha, g: color.g * alpha, b: color.b * alpha, a: color.a * alpha },
  };
  switch (geometry.kind) {
    case 'rect':
      return { ...base, kind: 'rect', params: { x: geometry.x, y: geometry.y, width: geometry.width, height: geometry.height, cornerRadius: geometry.cornerRadius } };
    case 'ellipse':
      return { ...base, kind: 'ellipse', params: { x: geometry.x, y: geometry.y, width: geometry.width, height: geometry.height } };
    case 'polygon':
      return { ...base, kind: 'polygon', params: { sides: geometry.sides, radius: geometry.radius, rotationDeg: geometry.rotationDeg } };
    case 'path':
      // An open path has no interior; returning null makes the caller fall through
      // to the triangle path, which reports EMPTY_LAYER.
      if (!geometry.closed || geometry.points.length < 3) return null;
      return { ...base, kind: 'path', params: {}, points: geometry.points.flatMap((pt) => [pt.x, pt.y]), closed: geometry.closed };
    case 'line':
      return null;
  }
}

/**
 * Does this geometry need the analytic coverage path?
 *
 * Everything except a hard-edged rectangle does. A rectangle is exactly two
 * triangles, so the raster path reproduces it bit for bit and costs no surface. A
 * rounded rectangle and an ellipse are curves, and a polygon is only cheap to
 * triangulate because it is already a polygon — but its fill still lands in an
 * `rgba16float` intermediate on one path and a vertex attribute on the other, and
 * that alone is worth a 1-LSB difference at the output. Sending all three through
 * the same analytic pass keeps one fill path exact instead of two nearly-exact ones.
 */
function isCurvedGeometry(geometry: IrShapeGeometry): boolean {
  if (geometry.kind === 'rect') return geometry.cornerRadius > 0;
  if (geometry.kind === 'line') return false;
  return true;
}

function effectToOp(effect: IrEffect): EffectOp {
  return {
    type: effect.type,
    opacity: clamp01(effect.opacity),
    params: effect.params,
    ...(effect.color ? { color: { ...effect.color } } : {}),
    ...(effect.secondaryColor ? { secondaryColor: { ...effect.secondaryColor } } : {}),
  };
}

/**
 * Expand a shape into triangles in NDC.
 *
 * A rectangle is two triangles. Curved and polygonal primitives are **tessellated
 * by the compiler** into a fan rather than evaluated per fragment, because the
 * rasteriser's own coverage rule then decides the edge — the same rule the GPU
 * uses for rectangles — instead of a shape predicate that would have to exist in
 * WGSL as well as in TypeScript.
 *
 * Curves are approximated with a segment count that depends on size, so a large
 * ellipse is smoother than a small one and neither is arbitrarily coarse. The
 * approximation is stated here because it is a real difference from the reference,
 * which tests the exact ellipse equation: the GPU parity tests therefore exclude
 * ellipse edges and the exclusion is recorded, rather than being covered by a
 * tolerance that would hide a real error.
 */
function shapeTriangles(geometry: IrShapeGeometry, transform: readonly number[], w: number, h: number): number[] | null {
  const project = (p: { x: number; y: number }): [number, number] => {
    const world = applyMat3({ m: transform as unknown as [number, number, number, number, number, number, number, number, number] }, p);
    return toNdc(world.x, world.y, w, h);
  };
  const push = (out: number[], a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }): void => {
    for (const p of [a, b, c]) {
      const n = project(p);
      out.push(n[0], n[1]);
    }
  };

  switch (geometry.kind) {
    case 'rect': {
      const { x, y, width, height, cornerRadius } = geometry;
      const r = Math.max(0, Math.min(cornerRadius, Math.abs(width) / 2, Math.abs(height) / 2));
      if (r <= 0) {
        const corners = [
          { x, y },
          { x: x + width, y },
          { x: x + width, y: y + height },
          { x, y: y + height },
        ];
        const out: number[] = [];
        push(out, corners[0]!, corners[1]!, corners[2]!);
        push(out, corners[0]!, corners[2]!, corners[3]!);
        return out;
      }
      /**
       * A rounded rect is a convex polygon, so it can be decomposed exactly into a
       * fan instead of approximated.
       *
       * This is not a nicety: a GPU path that ignored `cornerRadius` would render
       * every rounded rectangle as a sharp one, and the only evidence would be a
       * comparison test. It is decomposed here rather than in a shader because a
       * convex polygon needs no fragment-stage coverage rule at all.
       */
      const corners = roundRectPolygon(x, y, width, height, r);
      const out: number[] = [];
      for (let i = 1; i + 1 < corners.length; i += 1) push(out, corners[0]!, corners[i]!, corners[i + 1]!);
      // Three vertices per triangle, six floats per vertex.
      if (out.length === 0 || out.length % 12 !== 0) return null;
      return out;
    }
    case 'ellipse': {
      const { x, y, width, height } = geometry;
      const rx = width / 2;
      const ry = height / 2;
      const cx = x + rx;
      const cy = y + ry;
      // Segment count from the on-screen size of the ellipse, clamped to a range
      // that keeps a 4px circle from costing 256 triangles and a 4000px one from
      // showing its corners.
      const segments = Math.max(12, Math.min(256, Math.ceil(Math.max(Math.abs(rx), Math.abs(ry)) * 2)));
      const centre = { x: cx, y: cy };
      const out: number[] = [];
      for (let i = 0; i < segments; i += 1) {
        const a0 = (i / segments) * Math.PI * 2;
        const a1 = ((i + 1) / segments) * Math.PI * 2;
        push(out, centre, { x: cx + rx * Math.cos(a0), y: cy + ry * Math.sin(a0) }, { x: cx + rx * Math.cos(a1), y: cy + ry * Math.sin(a1) });
      }
      return out;
    }
    case 'polygon': {
      const { sides, radius, rotationDeg } = geometry;
      const rot = (rotationDeg * Math.PI) / 180;
      const verts: { x: number; y: number }[] = [];
      for (let i = 0; i < sides; i += 1) {
        const angle = (i / sides) * Math.PI * 2 - Math.PI / 2 + rot;
        verts.push({ x: radius * Math.cos(angle), y: radius * Math.sin(angle) });
      }
      const out: number[] = [];
      for (let i = 1; i + 1 < verts.length; i += 1) push(out, verts[0]!, verts[i]!, verts[i + 1]!);
      return out;
    }
    case 'path': {
      if (!geometry.closed || geometry.points.length < 3) return null;
      const out: number[] = [];
      for (let i = 1; i + 1 < geometry.points.length; i += 1) {
        push(out, geometry.points[0]!, geometry.points[i]!, geometry.points[i + 1]!);
      }
      return out;
    }
    case 'line':
      // A line is stroke-only: there is no filled interior to triangulate.
      return null;
  }
}

/**
 * The image's placement quad as two triangles in NDC.
 *
 * Reuses the rectangle path so an image's coverage rule is the rasteriser's own
 * triangle rule, identical to a solid's — the image differs in what it samples, not
 * in where it is. Drawing the quad through the same projection also means a
 * rotated or scaled layer transform needs no special case.
 */
/**
 * Texture coordinates for the rectangle's six vertices.
 *
 * `shapeTriangles` emits a rect as two triangles over the corners
 * (x,y) (x+w,y) (x+w,y+h) (x,y+h) — so the first triangle is uv (0,0) (1,0) (1,1)
 * and the second is (0,0) (1,1) (0,1). Declared here next to the geometry it must
 * match, and asserted against a rendered image in the tests, because a mismatch
 * shows up as a flipped or smeared picture rather than as an error.
 */
const RECT_UVS: readonly number[] = [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1];

function imageQuad(node: ImageNode, w: number, h: number): number[] | null {
  const geometry: IrShapeGeometry = {
    kind: 'rect',
    x: node.rect.x,
    y: node.rect.y,
    width: node.rect.width,
    height: node.rect.height,
    cornerRadius: 0,
  };
  const triangles = shapeTriangles(geometry, node.transform.m, w, h);
  return triangles && finite(triangles) ? triangles : null;
}

/**
 * The texture-cache key of an image node: the producer's revision, or a full hash of every byte
 * computed once per buffer (`pixelContentKey`, R2.4). It replaced a 1-in-32 byte sample that missed
 * changes to green, blue, alpha and 7 of every 8 pixels (BUG-03).
 */
function imageContentHash(node: ImageNode): string {
  return pixelContentKey(node.pixels, node.width, node.height, node.revision);
}

function finite(values: readonly number[]): boolean {
  for (const v of values) if (!Number.isFinite(v)) return false;
  return true;
}

export interface CompileOptions {
  /** Overrides the target format when the backend reports a different preferred one. */
  readonly format?: 'bgra8unorm-srgb' | 'rgba8unorm';
}

/**
 * Compile an evaluated frame into a render plan.
 *
 * The walk is back-to-front and depth-first over the scene tree. Groups and nested
 * compositions are compiled into their own targets and composited, because their
 * opacity and masks apply to the *combined* result.
 */
export function compileFrame(frame: EvaluatedFrame, options: CompileOptions = {}): CompileResult {
  const diagnostics: PassDiagnostic[] = [];

  if (frame.width <= 0 || frame.height <= 0) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_TARGET_SIZE',
      message: `Composition target has a non-positive dimension (${String(frame.width)}×${String(frame.height)}).`,
    });
    return { ok: false, diagnostics };
  }
  if (!Number.isInteger(frame.width) || !Number.isInteger(frame.height)) {
    diagnostics.push({
      severity: 'error',
      code: 'NON_INTEGER_TARGET',
      message: 'Composition dimensions must be whole pixels.',
    });
    return { ok: false, diagnostics };
  }

  const targets: RenderTargetDesc[] = [
    {
      id: COMPOSITION_TARGET,
      width: frame.width,
      height: frame.height,
      format: options.format ?? 'bgra8unorm-srgb',
      clearColor: frame.background,
      presentable: true,
    },
  ];
  const passes: RenderPass[] = [];
  const dependsOn: Record<string, readonly string[]> = {};
  let passSeq = 0;
  let targetSeq = 0;
  let live = 0;
  let peak = 0;

  const newTarget = (clearColor: { r: number; g: number; b: number; a: number } = { r: 0, g: 0, b: 0, a: 0 }): string => {
    const id = `t${String(targetSeq)}`;
    targetSeq += 1;
    targets.push({
      id,
      width: frame.width,
      height: frame.height,
      format: 'rgba16float',
      clearColor,
      presentable: false,
    });
    live += 1;
    if (live > peak) peak = live;
    return id;
  };
  const dropTarget = (): void => {
    live -= 1;
  };

  /**
   * Draws accumulate into one pending raster pass per target.
   *
   * A frame of 200 non-isolated layers must compile to **one** render pass with
   * 200 draws, not 200 passes: each extra pass is a separate render-pass object and
   * a separate attachment load/store, and batching is what keeps the plan compact
   * and the GPU work proportional to the geometry rather than to the layer count.
   * The batch is flushed whenever anything other than another draw into the same
   * target is about to be emitted.
   */
  let pending: { id: string; target: string; draws: DrawCommand[]; deps: readonly string[] } | null = null;

  const flushPending = (): string | null => {
    if (!pending || pending.draws.length === 0) {
      pending = null;
      return null;
    }
    const pass: RenderPass = { kind: 'raster', id: pending.id, target: pending.target, draws: pending.draws };
    passes.push(pass);
    dependsOn[pass.id] = pending.deps;
    const id = pass.id;
    pending = null;
    return id;
  };

  /**
   * Dependency handling for batched draws.
   *
   * A non-isolated layer adds its triangles to the pending batch and reports its
   * dependency list **unchanged**. It must not report its own pass id: doing so
   * makes the next sibling depend on it, so no two siblings can share a batch and a
   * 200-layer frame compiles to 200 passes instead of one. That was the behaviour
   * before this comment existed.
   *
   * Ordering is still guaranteed, because `pushPass` flushes the batch first and
   * records the flushed pass id as a dependency of whatever comes next. Every pass
   * that needs the batch's output therefore waits for it, without sibling draws
   * waiting for each other.
   */
  const sameDeps = (a: readonly string[], b: readonly string[]): boolean =>
    a.length === b.length && a.every((v, i) => v === b[i]);

  const addDraw = (target: string, draw: DrawCommand, deps: readonly string[]): string => {
    if (pending && pending.target === target && sameDeps(pending.deps, deps)) {
      pending.draws.push(draw);
      return pending.id;
    }
    flushPending();
    const id = `raster-${String(passSeq)}`;
    passSeq += 1;
    pending = { id, target, draws: [draw], deps };
    return id;
  };

  const pushPass = (pass: RenderPass, depends: readonly string[]): void => {
    // Any non-raster pass must observe the draws that precede it, so the batch is
    // flushed first and its pass id is added to this pass's dependencies. This is
    // the mechanism that lets sibling draws batch while keeping ordering exact.
    const flushed = flushPending();
    passes.push(pass);
    dependsOn[pass.id] = flushed && !depends.includes(flushed) ? [...depends, flushed] : depends;
  };

  /**
   * Composite one target over another into a third.
   *
   * Returns the target now holding the parent's accumulated result, alternating
   * between the parent target and its spare as layers are composited. A composite
   * cannot read and write one texture, which is why the pair exists.
   */
  const emitComposite = (
    backdrop: string,
    backdropSpare: string,
    source: string,
    blend: string,
    opacity: number,
    bounds: { x: number; y: number; width: number; height: number },
    deps: readonly string[],
  ): { result: string; spare: string; deps: string[] } => {
    const id = `comp-${String(passSeq)}`;
    passSeq += 1;
    pushPass(
      {
        kind: 'composite',
        id,
        destination: backdropSpare,
        backdrop,
        source,
        blend,
        opacity,
        bounds,
        backdropOffset: { x: 0, y: 0 },
      },
      deps,
    );
    return { result: backdropSpare, spare: backdrop, deps: [...deps, id] };
  };

  /**
   * Does this node need a surface of its own?
   *
   * A curved fill counts: it is rendered by a coverage pass rather than as
   * triangles, and a coverage pass needs a target to seed and multiply. Omitting it
   * here was the same class of bug as keying the root accumulator on node kind —
   * the plan then routed a mask pass at the canvas (or at a parent target it shared
   * with sibling draws) and the backend rejected the frame.
   */
  const nodeGeometry = (node: SceneNode): IrShapeGeometry | null =>
    node.kind === 'solid-rect'
      ? { kind: 'rect', x: node.rect.x, y: node.rect.y, width: node.rect.width, height: node.rect.height, cornerRadius: 0 }
      : node.kind === 'shape'
        ? node.geometry
        : null;
  const fillIsAnalytic = (node: SceneNode): boolean => {
    const geometry = nodeGeometry(node);
    if (!geometry) return false;
    // An open path has no interior, so there is nothing to fill: it is stroke-only.
    // The triangle path returns `null` for one and raises `EMPTY_LAYER`; the analytic
    // path has to make the same decision here or it would invent a filled region.
    if (geometry.kind === 'path' && !geometry.closed) return false;
    if (geometry.kind === 'path' && geometry.points.length < 3) return false;
    const fillAlpha = node.kind === 'solid-rect' ? clamp01(node.paint.color.a) : node.kind === 'shape' ? clamp01(node.fill?.a ?? 0) : 0;
    return fillAlpha > 0 && clamp01(node.opacity) > 0 && isCurvedGeometry(geometry);
  };
  const needsIsolation = (node: SceneNode): boolean => {
    if (node.kind === 'group' || node.kind === 'composition-ref') return true;
    // An image draw binds its own texture and samples it, so it must land in a
    // target of its own: a batch is a single pipeline state, and the pipeline for
    // an image is not the pipeline for a flat colour.
    // 3D results are image draws too: mixing them into a flat-color batch loses backdrop/alpha.
    if (node.kind === 'image' || node.kind === 'scene3d') return true;
    const masks = node.masks ?? [];
    const effects = (node.effects ?? []).filter((e) => e.enabled && e.opacity > 0);
    const blend = node.blend ?? 'normal';
    const hasStroke = node.kind === 'shape' && node.stroke !== null && node.stroke.width > 0;
    // A matted layer is multiplied by its matte as a whole, so it needs a surface of its own (R5.3).
    return masks.length > 0 || effects.length > 0 || blend !== 'normal' || hasStroke || fillIsAnalytic(node) || node.matte !== undefined;
  };

  /**
   * Emit the mask pass for a target, if the layer has masks.
   *
   * Masks are combined in the order the document lists them; the shader evaluates
   * one mask at a time and the coverage accumulator lives in the target itself, so
   * a chain of masks needs one pass per mask rather than one pass total.
   */
  const emitMasks = (
    startTarget: string,
    spare: string,
    masks: readonly IrMask[],
    transform: readonly number[],
    deps: string[],
  ): { target: string; spare: string; deps: string[] } => {
    let current = startTarget;
    let other = spare;
    let currentDeps = deps;
    /**
     * A later `add` mask needs the unmasked layer (BUG-36), so the chain must not overwrite it:
     * a third target takes its place in the ping-pong and `startTarget` stays intact.
     */
    const needsUnmasked = masks.some((m, i) => i > 0 && m.mode === 'add');
    const scratch = needsUnmasked ? newTarget() : null;

    for (const [index, mask] of masks.entries()) {
      const op = maskToOp(mask, transform);
      if (!op) {
        diagnostics.push({
          severity: 'warning',
          code: 'MASK_WITHOUT_INTERIOR',
          message: `Mask "${mask.id}" has no interior and was skipped.`,
        });
        continue;
      }
      const id = `mask-${String(passSeq)}`;
      passSeq += 1;
      // Read from `current`, write to `other`: the ping-pong keeps source and
      // destination distinct, which WebGPU requires.
      const union = index > 0 && mask.mode === 'add';
      pushPass(
        { kind: 'mask', id, source: current, target: other, masks: [op], ...(union ? { unmaskedSource: startTarget } : {}) },
        currentDeps,
      );
      currentDeps = [...currentDeps, id];
      const swap = current;
      current = other;
      other = scratch !== null && swap === startTarget ? scratch : swap;
    }
    // The extra target is released here; the caller releases the pair it handed in.
    if (scratch !== null) dropTarget();
    return { target: current, spare: other, deps: currentDeps };
  };

  /** Emit an effect chain, alternating between two targets. Returns the target holding the result. */
  const emitEffects = (
    startTarget: string,
    spare: string,
    effects: readonly IrEffect[],
    deps: string[],
  ): { target: string; spare: string; deps: string[] } => {
    let current = startTarget;
    let other = spare;
    let currentDeps = deps;

    for (const effect of effects) {
      if (!effect.enabled || effect.opacity <= 0) continue;
      const op = effectToOp(effect);

      if (effect.type === 'glow') {
        /**
         * Glow (R5.4, spec §5.6) is four passes: a bright pass into a scratch target, the
         * gaussian-blur kernel along each axis, and a combine on the vertical pass, which reads the
         * effect's input — untouched in `current` — as its mix source and adds the blurred glow to
         * it. A radius whose kernel is a single tap still runs both axes with that one-tap kernel:
         * the combine needs a pass either way, and an identity tap costs one texel read.
         */
        const radius = effect.params['radius'] ?? 0;
        const kernel = radius > 0 ? gaussianKernel(radius / 3, COMPOSITION_LIMITS.maxBlurRadius) : [1];
        const bright = newTarget();
        const blurred = newTarget();
        const bId = `fx-${String(passSeq)}`;
        passSeq += 1;
        pushPass({ kind: 'effect', id: bId, source: current, target: bright, effect: { ...op, opacity: 1 } }, currentDeps);
        const hId = `fx-${String(passSeq)}`;
        passSeq += 1;
        pushPass({ kind: 'effect', id: hId, source: bright, target: blurred, effect: op, axis: 'horizontal', kernel }, [...currentDeps, bId]);
        const vId = `fx-${String(passSeq)}`;
        passSeq += 1;
        pushPass(
          { kind: 'effect', id: vId, source: blurred, target: other, effect: op, axis: 'vertical', kernel, mixSource: current },
          [...currentDeps, bId, hId],
        );
        dropTarget();
        dropTarget();
        currentDeps = [...currentDeps, bId, hId, vId];
        const swap = current;
        current = other;
        other = swap;
        continue;
      }

      if (effect.type === 'gaussian-blur') {
        const radius = effect.params['radius'] ?? 0;
        if (!(radius > 0)) continue;
        const kernel = gaussianKernel(radius / 3, COMPOSITION_LIMITS.maxBlurRadius);
        if (kernel.length === 1) continue;
        const blurOp = { ...op, params: { ...op.params, sigma: radius / 3 } };
        if (op.opacity < 1) {
          /**
           * Partial opacity (BUG-33): the result is `mix(input, blurred, opacity)`, and the
           * ping-pong would overwrite the input with the vertical pass. The horizontal pass
           * therefore writes a scratch target, and the vertical pass writes the spare while
           * reading the input — still in `current` — as its mix source.
           */
          const scratch = newTarget();
          const hId = `fx-${String(passSeq)}`;
          passSeq += 1;
          pushPass({ kind: 'effect', id: hId, source: current, target: scratch, effect: blurOp, axis: 'horizontal', kernel }, currentDeps);
          const vId = `fx-${String(passSeq)}`;
          passSeq += 1;
          pushPass(
            { kind: 'effect', id: vId, source: scratch, target: other, effect: blurOp, axis: 'vertical', kernel, mixSource: current },
            [...currentDeps, hId],
          );
          dropTarget();
          currentDeps = [...currentDeps, hId, vId];
          const swap = current;
          current = other;
          other = swap;
          continue;
        }
        for (const axis of ['horizontal', 'vertical'] as const) {
          const id = `fx-${String(passSeq)}`;
          passSeq += 1;
          const pass: EffectPass = { kind: 'effect', id, source: current, target: other, effect: blurOp, axis, kernel };
          pushPass(pass, currentDeps);
          currentDeps = [...currentDeps, id];
          const swap = current;
          current = other;
          other = swap;
        }
        continue;
      }

      const id = `fx-${String(passSeq)}`;
      passSeq += 1;
      pushPass({ kind: 'effect', id, source: current, target: other, effect: op }, currentDeps);
      currentDeps = [...currentDeps, id];
      const swap = current;
      current = other;
      other = swap;
    }
    return { target: current, spare: other, deps: currentDeps };
  };

  /**
   * Apply a track matte (R5.3): render the matte node into a pair of fresh targets exactly as it
   * would render into a parent, then multiply the layer by it into the spare. The matte targets are
   * released straight away; the caller's pair is unchanged in number.
   *
   * Declared as a function so it can reach `compileLeaf` / `compileContainer`, which are defined
   * below and call it in turn — a matte source never has a matte (the evaluator strips it), so the
   * recursion is one level deep.
   */
  function emitMatte(
    matte: IrTrackMatte | undefined,
    start: string,
    spare: string,
    deps: string[],
  ): { target: string; spare: string; deps: string[] } {
    if (!matte) return { target: start, spare, deps };
    const matteTarget = newTarget();
    const matteSpare = newTarget();
    const source = matte.source;
    const built =
      source.kind === 'group' || source.kind === 'composition-ref'
        ? compileContainer(source, matteTarget, matteSpare, deps)
        : compileLeaf(source, matteTarget, matteSpare, deps);
    const id = `matte-${String(passSeq)}`;
    passSeq += 1;
    // `pushPass` flushes a batched matte draw first and depends on it.
    pushPass({ kind: 'matte', id, source: start, matte: built.result, target: spare, mode: matte.mode }, built.deps);
    dropTarget();
    dropTarget();
    return { target: spare, spare: start, deps: [...built.deps, id] };
  }

  /** Compile a leaf into `draws`, or into its own target when it needs isolation. */
  const compileLeaf = (
    /**
     * `ParticleNode` belongs in this union.
     *
     * Stage 7 hit exactly this: `compileLeaf` handled text internally but the *dispatch* below
     * did not list `'text'`, so a text layer fell to `UNSUPPORTED_NODE` and drew nothing. The
     * fix then was to add text to both places, and the lesson is that a new leaf kind has to be
     * added to the parameter union, the dispatch condition **and** the node-specific branch —
     * the type checker only enforces the first two, which is why the third is written first
     * here and the pixel test is what proves all three agree.
     */
    node: SolidNode | ShapeNode | ImageNode | TextNode | ParticleNode | Scene3DNode,
    parentTarget: string,
    parentSpare: string,
    deps: string[],
  ): { result: string; spare: string; deps: string[] } => {
    if (node.opacity <= 0) {
      diagnostics.push({
        severity: 'warning',
        code: 'SKIPPED_TRANSPARENT_NODE',
        message: `Node "${node.id}" has zero opacity and was skipped.`,
        nodeId: node.id,
      });
      return { result: parentTarget, spare: parentSpare, deps };
    }

    const isolated = needsIsolation(node);
    const target = isolated ? newTarget() : parentTarget;
    const draws: DrawCommand[] = [];

    /**
     * A curved fill is rasterised analytically rather than as triangles.
     *
     * `curvedFillOp` returns the coverage operation; when it applies the layer is
     * forced into isolation, because the coverage pass needs a target of its own to
     * seed and multiply. The cost is one extra surface for a rounded rectangle or an
     * ellipse, which is the price of agreeing with the reference renderer exactly
     * instead of within a tolerance that would also hide a real error.
     */
    let coverageFill: MaskOp | null = null;
    /**
     * A text node's colour lives per cluster, so there is no single base colour to
     * synthesise here; its draws were already emitted above with their own colours.
     */
    const baseColor =
      node.kind === 'text' || node.kind === 'particle' || node.kind === 'scene3d'
        ? { r: 0, g: 0, b: 0, a: 0 }
        : node.kind === 'solid-rect'
          ? node.paint.color
          : node.kind === 'image'
            ? { r: 0, g: 0, b: 0, a: 1 }
            : node.fill ?? { r: 0, g: 0, b: 0, a: 0 };
    const alpha = clamp01(node.opacity);

    /**
     * An image layer becomes one draw covering its placement quad, carrying the
     * pixels. Masks, effects and blend then run on the resulting surface through
     * the same passes a shape uses, which is what keeps an image layer from being a
     * separate rendering model with its own set of bugs.
     */
    if (node.kind === 'image') {
      const quad = imageQuad(node, frame.width, frame.height);
      if (!quad) {
        diagnostics.push({
          severity: 'warning',
          code: 'EMPTY_LAYER',
          message: `Image node "${node.id}" produced no drawable quad.`,
          nodeId: node.id,
        });
      } else {
        draws.push({
          nodeId: node.id,
          vertices: quad,
          color: { r: 1, g: 1, b: 1, a: alpha },
          blend: 'normal',
          opChain: node.id,
          image: {
            kind: 'image',
            assetId: node.assetId,
            contentHash: imageContentHash(node),
            width: node.width,
            height: node.height,
            pixels: node.pixels,
            quad: [node.rect.x, node.rect.y, node.rect.width, node.rect.height],
            uvs: RECT_UVS,
            opacity: alpha,
          },
        });
      }
    }

    /**
     * Text becomes triangles here, one draw per cluster.
     *
     * Per cluster rather than one merged batch so a kinetic animation can vary a
     * cluster's colour alpha independently — and so a diagnostics report can name which
     * cluster failed. The triangulation is `coverageSpans` in `tessellate.ts`, which
     * reproduces the non-zero winding rule the reference compositor uses.
     *
     * A fan per contour was tried first and is wrong: every counter (the hole in "o", the
     * two in "B") fills in solid, because a fan's spokes cross the hole and the rasteriser
     * has no winding information to subtract them again. Text rendered that way is legible
     * at small sizes and obviously broken at display sizes, which is exactly the class of
     * bug that a screenshot catches and a green test suite does not.
     */
    if (node.kind === 'text') {
      const project = (x: number, y: number): readonly [number, number] =>
        toNdc(x, y, frame.width, frame.height);
      for (const cluster of node.clusters) {
        if (cluster.opacity <= 0) continue;
        /**
         * Transform first, then tessellate.
         *
         * The winding rule is invariant under any affine map that preserves orientation, so
         * slicing rows in composition pixels is equivalent to slicing in glyph space and
         * mapping afterwards — and doing it this way means a rotated or scaled layer's
         * spans are correct without the tessellator knowing about matrices at all.
         */
        const world = cluster.contours.map((contour) =>
          contour.map((point) => {
            const p = applyMat3(node.transform, point);
            return { x: p.x, y: p.y };
          }),
        );
        const spans = coverageSpans(world);
        if (spans.length === 0) continue;
        const vertices: number[] = [];
        for (const span of spans) spanTriangles(span, project, vertices);
        if (vertices.length === 0) continue;
        draws.push({
          nodeId: `${node.id}:${String(cluster.index)}`,
          vertices,
          color: {
            r: cluster.color.r,
            g: cluster.color.g,
            b: cluster.color.b,
            a: cluster.color.a * cluster.opacity,
          },
          blend: 'normal',
          opChain: node.id,
        });
      }
    }

    /**
     * Particles: one quad per live instance, rotation and colour applied per vertex.
     *
     * Emitted as a flat triangle list rather than an instanced draw because `DrawCommand` is
     * the compiler's output contract and it is a triangle list — the renderer's backend then
     * batches these with everything else. The geometry is deliberately trivial (two triangles)
     * and all the work is in the transform, which is the same trade the reference compositor
     * makes, so the two agree pixel for pixel.
     *
     * The draw budget is applied here, not taken on trust: `node.budget` came from the
     * evaluator's `EvaluationMode`, and a node that ignored it would make the preview quality
     * setting do nothing.
     */
    if (node.kind === 'particle') {
      const project = (x: number, y: number): readonly [number, number] =>
        toNdc(x, y, frame.width, frame.height);
      const limit = Math.max(0, Math.min(node.count, Math.floor(node.budget)));
      /**
       * **Trails first, then heads**, and both inside the same draw order as the layer.
       *
       * A trail drawn after the heads would streak over the particle that made it, which reads
       * as a smear rather than a tail. Drawing oldest sample first means a newer, brighter
       * sample lands on top of an older, dimmer one — the correct accumulation for a trail.
       */
      if (node.trails && node.trails.length > 1) {
        for (let sample = 0; sample < node.trails.length; sample += 1) {
          const fade = node.trails.fade[sample] ?? 0;
          if (fade <= 0) continue;
          // Samples are particle-major: particle p's sample s is at p * length + s.
          for (let i = 0; i < limit; i += 1) {
            const px = node.trails.x[i * node.trails.length + sample];
            const py = node.trails.y[i * node.trails.length + sample];
            if (px === undefined || py === undefined) continue;
            const half = Math.max(0.5, (node.size[i] ?? 0) * fade * 0.5);
            const vertices: number[] = [];
            const corners: readonly (readonly [number, number])[] = [
              [px - half, py - half],
              [px + half, py - half],
              [px + half, py + half],
              [px - half, py + half],
            ];
            for (const [cx, cy] of corners) {
              const world = applyMat3(node.transform, { x: cx, y: cy });
              const ndc = project(world.x, world.y);
              vertices.push(ndc[0], ndc[1]);
            }
            if (!finite(vertices)) continue;
            draws.push({
              nodeId: `${node.id}:trail:${String(i)}:${String(sample)}`,
              vertices: quadTriangles(vertices),
              color: {
                r: node.r[i] ?? 0,
                g: node.g[i] ?? 0,
                b: node.b[i] ?? 0,
                a: clamp01((node.opacityPerInstance[i] ?? 0) * fade * node.opacity),
              },
              blend: 'normal',
              opChain: node.id,
            });
          }
        }
      }

      for (let i = 0; i < limit; i += 1) {
        const fade = node.opacityPerInstance[i] ?? 0;
        if (fade <= 0) continue;
        const size = Math.max(0.5, node.size[i] ?? 0);
        const half = size / 2;
        const cos = Math.cos(node.rotation[i] ?? 0);
        const sin = Math.sin(node.rotation[i] ?? 0);
        const cx = node.x[i] ?? 0;
        const cy = node.y[i] ?? 0;
        /**
         * The quad is built in the particle's own space and rotated before the layer
         * transform, so a scaled layer stretches the particle *and* its rotation consistently
         * — rotating after the layer transform would shear squares into rhombi.
         */
        const local: readonly (readonly [number, number])[] = [
          [-half, -half],
          [half, -half],
          [half, half],
          [-half, half],
        ];
        const vertices: number[] = [];
        for (const [lx, ly] of local) {
          const rx = cx + lx * cos - ly * sin;
          const ry = cy + lx * sin + ly * cos;
          const world = applyMat3(node.transform, { x: rx, y: ry });
          const ndc = project(world.x, world.y);
          vertices.push(ndc[0], ndc[1]);
        }
        if (!finite(vertices)) continue;
        const alpha = clamp01(fade * node.opacity);
        if (alpha <= 0) continue;
        draws.push({
          nodeId: `${node.id}:${String(node.instanceIds[i] ?? i)}`,
          vertices: quadTriangles(vertices),
          color: { r: node.r[i] ?? 0, g: node.g[i] ?? 0, b: node.b[i] ?? 0, a: alpha },
          blend: 'normal',
          opChain: node.id,
        });
      }
    }

    /**
     * 3D layer: a texture supplied by the app, drawn as a full-layer quad.
     *
     * This is where "3D becomes a source for the 2D compositor" actually happens. The scene is
     * rendered by `@mf/scene3d` into a texture **before** this compiler runs; the compiler's
     * only job is to place that texture with the layer's 2D transform and let the existing
     * mask/effect/blend path do the rest. It is the same shape as an image node — deliberately,
     * because an image node is the case that has been getting composited correctly since
     * Stage 5, and a parallel path would be a second set of bugs.
     *
     * `nodeTexture` returns the texture id registered for this node id. When it is absent the
     * layer is reported and skipped rather than drawn as a black rectangle: "the 3D render did
     * not arrive" and "the 3D render is black" are different facts and only one of them is a
     * bug in the scene.
     */
    if (node.kind === 'scene3d') {
      /**
       * A 3D layer is drawn as an **image op**, reusing `ImageOp` rather than adding a parallel
       * "3D op".
       *
       * The reasoning: by the time the compiler runs, the 3D scene has already been rendered to
       * pixels. What it has is an RGBA8 image and a placement quad — which is exactly what an
       * image op carries, and exactly the shape the mask/effect/blend passes already handle.
       * A second op type would mean a second upload path, a second sampling path and a second
       * set of blend bugs, in exchange for the word "3d" appearing in the type name.
       *
       * `node.rendered` is supplied by the app from `@mf/scene3d`'s render handle. When it is
       * absent the layer is reported and skipped rather than drawn black: "the 3D render did not
       * arrive" and "the 3D render is black" are different facts, and only one is a scene bug.
       */
      const rendered = node.rendered;
      if (rendered === null) {
        diagnostics.push({
          severity: 'warning',
          code: 'SCENE3D_TEXTURE_MISSING',
          message: `3D layer "${node.id}" has no rendered pixels; the scene was not rendered this frame.`,
          nodeId: node.id,
        });
      } else {
        const corners: readonly (readonly [number, number])[] = [
          [0, 0],
          [rendered.width, 0],
          [rendered.width, rendered.height],
          [0, rendered.height],
        ];
        const vertices: number[] = [];
        for (const [cx, cy] of corners) {
          const world = applyMat3(node.transform, { x: cx, y: cy });
          const ndc = toNdc(world.x, world.y, frame.width, frame.height);
          vertices.push(ndc[0], ndc[1]);
        }
        if (finite(vertices)) {
          draws.push({
            nodeId: node.id,
            vertices: quadTriangles(vertices),
            color: { r: 1, g: 1, b: 1, a: clamp01(node.opacity) },
            blend: 'normal',
            opChain: node.id,
            image: {
              kind: 'image',
              assetId: `scene3d:${node.id}`,
              contentHash: rendered.contentHash,
              width: rendered.width,
              height: rendered.height,
              pixels: rendered.pixels,
              quad: [0, 0, rendered.width, rendered.height],
              uvs: RECT_UVS,
              opacity: clamp01(node.opacity),
            },
          });
        } else {
          diagnostics.push({
            severity: 'error',
            code: 'NON_FINITE_GEOMETRY',
            message: `3D layer "${node.id}" produced non-finite vertices and was dropped.`,
            nodeId: node.id,
          });
        }
      }
    }

    const geometry: IrShapeGeometry | null =
      node.kind === 'text' || node.kind === 'particle' || node.kind === 'scene3d'
        ? null
        : nodeGeometry(node);

    if (geometry) {
      const fillAlpha =
        node.kind === 'text' || node.kind === 'particle' || node.kind === 'scene3d'
          ? 0
          : node.kind === 'solid-rect'
            ? clamp01(node.paint.color.a)
            : node.kind === 'image'
              ? 0
              : clamp01(node.fill?.a ?? 0);
      if (fillAlpha > 0) {
        coverageFill = isCurvedGeometry(geometry) ? curvedFillOp(geometry, node.transform.m, fillAlpha * alpha, baseColor) : null;
      }
      if (fillAlpha > 0 && !coverageFill) {
        const triangles = shapeTriangles(geometry, node.transform.m, frame.width, frame.height);
        if (triangles && finite(triangles)) {
          draws.push({
            nodeId: node.id,
            vertices: triangles,
            color: { r: baseColor.r * fillAlpha * alpha, g: baseColor.g * fillAlpha * alpha, b: baseColor.b * fillAlpha * alpha, a: fillAlpha * alpha },
            blend: 'normal',
            opChain: node.id,
          });
        } else if (triangles) {
          diagnostics.push({
            severity: 'error',
            code: 'NON_FINITE_GEOMETRY',
            message: `Node "${node.id}" produced non-finite vertices and was dropped.`,
            nodeId: node.id,
          });
        }
      }
    }

    if (node.kind === 'shape' && node.stroke && node.stroke.width > 0 && node.stroke.color.a > 0) {
      // The stroke is compiled as a second draw at the same opacity; the pass that
      // renders the layer's target draws fill first, then stroke, which is the
      // documented paint order (spec §2.1).
      const strokeTriangles = strokeQuad(node, frame.width, frame.height);
      if (strokeTriangles && finite(strokeTriangles)) {
        const sa = clamp01(node.stroke.color.a) * alpha;
        draws.push({
          nodeId: `${node.id}:stroke`,
          vertices: strokeTriangles,
          color: { r: node.stroke.color.r * sa, g: node.stroke.color.g * sa, b: node.stroke.color.b * sa, a: sa },
          blend: 'normal',
          opChain: node.id,
        });
      }
    }

    if (draws.length === 0 && !coverageFill) {
      diagnostics.push({
        severity: 'warning',
        code: 'EMPTY_LAYER',
        message: `Node "${node.id}" produced no drawable geometry.`,
        nodeId: node.id,
      });
      if (isolated) dropTarget();
      return { result: parentTarget, spare: parentSpare, deps };
    }

    // `needsIsolation` already accounts for analytic fills, so `target` is this
    // layer's own surface whenever `coverageFill` is set.
    for (const draw of draws) addDraw(target, draw, deps);
    let currentDeps = deps;

    // A non-isolated layer's triangles joined the parent's batch; downstream passes
    // pick up the batch through `pushPass`, so the dependency list is unchanged.
    if (!isolated) return { result: parentTarget, spare: parentSpare, deps: currentDeps };

    // An isolated layer's target must be complete before anything reads it.
    flushPending();

    // Mask, then effects, then composite. One spare target serves both stages:
    // each alternates between the pair, so the peak is always two surfaces.
    let spare = newTarget();
    let contentTarget = target;
    if (coverageFill) {
      // The fill's coverage is the first thing applied, exactly like a mask, so the
      // layer's own masks then combine multiplicatively on top of it.
      const id = `mask-${String(passSeq)}`;
      passSeq += 1;
      pushPass({ kind: 'mask', id, source: target, target: spare, masks: [coverageFill] }, currentDeps);
      currentDeps = [...currentDeps, id];
      const swap = contentTarget;
      contentTarget = spare;
      spare = swap;
    }
    const masked = emitMasks(contentTarget, spare, node.masks ?? [], node.transform.m, currentDeps);
    currentDeps = masked.deps;

    const effected = emitEffects(masked.target, masked.spare, node.effects ?? [], currentDeps);
    currentDeps = effected.deps;
    const matted = emitMatte(node.matte, effected.target, effected.spare, currentDeps);
    currentDeps = matted.deps;

    // Release exactly what this layer acquired: the work surface and its spare.
    // Counting them explicitly keeps `peakTargets` honest — an earlier version
    // dropped a third target it had never taken, which quietly under-reported live
    // surfaces for every analytically filled layer.
    dropTarget();
    dropTarget();

    return emitComposite(parentTarget, parentSpare, matted.target, node.blend ?? 'normal', 1, compositePlacement(node), currentDeps);
  };

  /**
 * Four corners → two triangles.
 *
 * `DrawCommand.vertices` is a flat triangle list, so the quad has to be split here rather than
 * handed over as a strip. The winding is consistent with the rest of the compiler (the
 * renderer's culling, where enabled, reads it).
 */
function quadTriangles(corners: readonly number[]): number[] {
  /**
   * Two triangles from four `(x, y)` pairs: (0,1,2) and (0,2,3).
   *
   * The first version of this wrote six indices assuming the input was already eight
   * *scalars* laid out as two triangles, which produced a three-cornered "quad" — visible
   * immediately as a triangle of ink, and the reason the CPU/GPU centroid comparison was
   * 1 400 px apart instead of 5. A quad is four points; the split is diagonal 0–2.
   */
  return [
    // triangle 0: corners 0, 1, 2
    corners[0]!, corners[1]!, corners[2]!, corners[3]!, corners[4]!, corners[5]!,
    // triangle 1: corners 0, 2, 3
    corners[0]!, corners[1]!, corners[4]!, corners[5]!, corners[6]!, corners[7]!,
  ];
}

/** Compile a container: children into their own target, then composite once. */
  const compileContainer = (
    node: GroupNode | CompositionRefNode,
    parentTarget: string,
    parentSpare: string,
    deps: string[],
  ): { result: string; spare: string; deps: string[]; composited: boolean } => {
    if (node.children.length === 0) return { result: parentTarget, spare: parentSpare, deps, composited: false };

    const target = newTarget();
    const childSpare = newTarget();
    let currentDeps = deps;
    let result = target;
    let spare = childSpare;
    for (const child of node.children) {
      const built =
        child.kind === 'group' || child.kind === 'composition-ref'
          ? compileContainer(child, result, spare, currentDeps)
          : compileLeaf(child, result, spare, currentDeps);
      currentDeps = built.deps;
      result = built.result;
      spare = built.spare;
    }
    // `result` now holds the children composited; the pair's other member is free.
    dropTarget();

    const masked = emitMasks(result, spare, node.masks, node.transform.m, currentDeps);
    currentDeps = masked.deps;
    const effected = emitEffects(masked.target, masked.spare, node.effects, currentDeps);
    currentDeps = effected.deps;
    const matted = emitMatte(node.matte, effected.target, effected.spare, currentDeps);
    currentDeps = matted.deps;
    dropTarget();
    return {
      ...emitComposite(
        parentTarget,
        parentSpare,
        matted.target,
        node.blend,
        clamp01(node.opacity),
        containerBounds(node, frame.width, frame.height),
        currentDeps,
      ),
      composited: true,
    };
  };

  /**
   * The root accumulator.
   *
   * Every composited root layer draws into `rootTarget`, alternating with the spare
   * for the read/write rule. Directly-rendered layers drew into `COMPOSITION_TARGET`
   * already, so when the frame has both kinds the two partial results are merged by
   * one final composite at the end — which is also what guarantees the canvas is
   * written exactly once with the finished frame.
   *
   * This replaced a parity calculation that tried to make the *last* composite land
   * in the canvas. It was correct arithmetic and the wrong design: adding a layer
   * flipped where the frame ended up, so an unrelated edit could blank the canvas.
   * A fixed accumulator plus one explicit closing composite has no such coupling.
   */
  /**
   * Does any root layer composite rather than draw straight into the canvas?
   *
   * Keyed on `needsIsolation`, **not** on node kind. Using the kind made every shape
   * frame allocate an accumulator and route its raster into that offscreen target
   * even when the layer needed no isolation at all — which left the canvas blank and
   * asked the backend for a pipeline format it had no reason to have prepared.
   */
  const rootNeedsAccumulator = (frame.tree ?? frame.nodes).some((n) => needsIsolation(n));
  /**
   * The accumulator is cleared to the frame's background.
   *
   * Every root layer draws into it — including the ones that could have written
   * straight to the canvas — so the finished frame is one surface, background
   * included. That is what lets the closing composite write the canvas without
   * reading it: it composites a complete image over a transparent uniform backdrop,
   * which is the identity.
   */
  const backgroundClear = { r: frame.background.r, g: frame.background.g, b: frame.background.b, a: frame.background.a };
  let rootSpareId = rootNeedsAccumulator ? newTarget() : COMPOSITION_TARGET;
  let rootResult = rootNeedsAccumulator ? newTarget(backgroundClear) : COMPOSITION_TARGET;
  let rootDeps: string[] = [];

  const roots = frame.tree ?? frame.nodes;
  for (const node of roots) {
    if (node.kind === 'group' || node.kind === 'composition-ref') {
      const built = compileContainer(node, rootResult, rootSpareId, rootDeps);
      rootResult = built.result;
      rootSpareId = built.spare;
      rootDeps = built.deps;
    } else if (
      node.kind === 'solid-rect' ||
      node.kind === 'shape' ||
      node.kind === 'image' ||
      node.kind === 'text' ||
      node.kind === 'particle' ||
      /**
       * Stage 10, and the third time this list has been the bug.
       *
       * The pattern is documented twice above: a new leaf kind must be added to the parameter
       * union, to *this* router, and given a branch inside `compileLeaf`. Doing the first two
       * without the third draws nothing; doing the third without the second reports
       * `UNSUPPORTED_NODE` for a kind that is in fact supported. `scene3d` is in all three.
       */
      node.kind === 'scene3d'
    ) {
      /**
       * `text` belongs in this list.
       *
       * `compileLeaf` has handled text since Stage 7 — it emits one draw per cluster — but
       * this router still listed only the three kinds that existed before it, so every
       * text layer in the app fell to the `UNSUPPORTED_NODE` branch below and rendered
       * **nothing**, with an error diagnostic the viewport showed in small type. The unit
       * tests did not catch it because they render through `@mf/render-ref`, which is a
       * different compiler; the pixel test in `text-render.test.ts` proves the shaper and
       * the evaluator, not the GPU router. A screenshot caught it.
       *
       * The lesson is recorded in the report: every kind added to `SceneNode` needs a grep
       * for the kind lists in this file, not just a branch inside `compileLeaf`.
       */
      const built = compileLeaf(node, rootResult, rootSpareId, rootDeps);
      rootResult = built.result;
      rootSpareId = built.spare;
      rootDeps = built.deps;
    } else {
      // A node kind this compiler does not know is reported, never skipped
      // silently: a caller must be able to tell "nothing to draw" from "this build
      // cannot draw it".
      diagnostics.push({
        severity: 'error',
        code: 'UNSUPPORTED_NODE',
        message: `Node kind "${String((node as { kind: string }).kind)}" is not supported by this compiler.`,
        ...((node as { id?: string }).id ? { nodeId: (node as { id: string }).id } : {}),
      });
    }
  }

  flushPending();

  /**
   * Close the frame into the canvas.
   *
   * Two cases:
   *  - **No accumulator content** (every root layer drew directly): the raster pass
   *    already wrote the canvas and nothing more is needed.
   *  - **Accumulator content**: one composite puts it over the canvas. If direct
   *    layers also drew, this is the merge; if they did not, `backdrop` is the
   *    cleared canvas, so the composite is exactly a full-frame blit with the right
   *    background underneath.
   */
  if (rootNeedsAccumulator) {
    /**
     * Close the frame into the canvas.
     *
     * The accumulator is already cleared to the frame background and holds every
     * root layer, so this composite is the identity over a transparent uniform
     * backdrop. It writes the canvas without reading it — the only shape WebGPU
     * permits when the destination is also the only full-frame surface.
     *
     * A frame with an accumulator but no drawable content (all layers hidden or
     * transparent) takes the same path with an empty source, which clears the canvas
     * to the background and nothing else.
     */
    flushPending();
    const id = `comp-${String(passSeq)}`;
    passSeq += 1;
    pushPass(
      {
        kind: 'composite',
        id,
        destination: COMPOSITION_TARGET,
        backdrop: rootResult,
        source: rootResult,
        blend: 'normal',
        opacity: 1,
        bounds: { x: 0, y: 0, width: frame.width, height: frame.height },
        backdropOffset: { x: 0, y: 0 },
        uniformBackdrop: { r: 0, g: 0, b: 0, a: 0 },
      },
      rootDeps,
    );
  }

  const hasError = diagnostics.some((d) => d.severity === 'error');
  if (hasError) return { ok: false, diagnostics };

  const plan: RenderPlan = {
    version: PLAN_VERSION,
    targets,
    passes,
    dependsOn,
    sourceSignature: frameSignature(frame),
    peakTargets: peak,
  };

  if (passes.length === 0) {
    diagnostics.push({
      severity: 'warning',
      code: 'EMPTY_FRAME',
      message: 'The frame contains no visible nodes; only the background will be cleared.',
    });
  }

  return { ok: true, plan, diagnostics };
}

/**
 * Vertices of a rounded rectangle, counter-clockwise, starting at the top-right
 * corner's end.
 *
 * The arc segment count depends on the radius so a small radius is cheap and a
 * large one is smooth; four segments for a 3px radius is invisible, and 64 for a
 * 300px radius avoids a visible facet.
 */
function roundRectPolygon(x: number, y: number, width: number, height: number, r: number): { x: number; y: number }[] {
  const segments = Math.max(4, Math.min(64, Math.ceil(r)));
  const out: { x: number; y: number }[] = [];
  const corners = [
    { cx: x + width - r, cy: y + r, start: -Math.PI / 2 },
    { cx: x + width - r, cy: y + height - r, start: 0 },
    { cx: x + r, cy: y + height - r, start: Math.PI / 2 },
    { cx: x + r, cy: y + r, start: Math.PI },
  ];
  for (const corner of corners) {
    for (let i = 0; i <= segments; i += 1) {
      const a = corner.start + (i / segments) * (Math.PI / 2);
      out.push({ x: corner.cx + r * Math.cos(a), y: corner.cy + r * Math.sin(a) });
    }
  }
  return out;
}

/**
 * A stroke as a quad per segment, expanded by half the stroke width.
 *
 * A proper stroke join (miter/round/bevel) is not implemented: the IR has one
 * stroke width and no join style, and inventing one would make the GPU and the
 * reference disagree at every corner. Rectangular strokes of axis-aligned shapes —
 * the common case — are exact; a diagonal or curved stroke shows gaps at joins,
 * which is a stated limitation rather than a hidden one.
 */
function strokeQuad(node: ShapeNode, w: number, h: number): number[] | null {
  const g = node.geometry;
  const stroke = node.stroke;
  if (!stroke || stroke.width <= 0) return null;
  const half = stroke.width / 2;

  const segment = (a: { x: number; y: number }, b: { x: number; y: number }): number[] => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) return [];
    const nx = (-dy / len) * half;
    const ny = (dx / len) * half;
    const corners = [
      { x: a.x + nx, y: a.y + ny },
      { x: b.x + nx, y: b.y + ny },
      { x: b.x - nx, y: b.y - ny },
      { x: a.x - nx, y: a.y - ny },
    ].map((p) => {
      const world = applyMat3(node.transform, p);
      return toNdc(world.x, world.y, w, h);
    });
    const out: number[] = [];
    for (const p of [corners[0]!, corners[1]!, corners[2]!, corners[0]!, corners[2]!, corners[3]!]) out.push(p[0], p[1]);
    return out;
  };

  switch (g.kind) {
    case 'rect': {
      const pts = [
        { x: g.x, y: g.y },
        { x: g.x + g.width, y: g.y },
        { x: g.x + g.width, y: g.y + g.height },
        { x: g.x, y: g.y + g.height },
      ];
      return [0, 1, 2, 3].flatMap((i) => segment(pts[i]!, pts[(i + 1) % 4]!));
    }
    case 'ellipse': {
      const rx = g.width / 2;
      const ry = g.height / 2;
      const cx = g.x + rx;
      const cy = g.y + ry;
      const segments = Math.max(12, Math.min(128, Math.ceil(Math.max(Math.abs(rx), Math.abs(ry)) * 2)));
      const out: number[] = [];
      for (let i = 0; i < segments; i += 1) {
        const a0 = (i / segments) * Math.PI * 2;
        const a1 = ((i + 1) / segments) * Math.PI * 2;
        out.push(
          ...segment(
            { x: cx + rx * Math.cos(a0), y: cy + ry * Math.sin(a0) },
            { x: cx + rx * Math.cos(a1), y: cy + ry * Math.sin(a1) },
          ),
        );
      }
      return out;
    }
    case 'line':
      return segment({ x: g.x1, y: g.y1 }, { x: g.x2, y: g.y2 });
    case 'polygon': {
      const rot = (g.rotationDeg * Math.PI) / 180;
      const verts: { x: number; y: number }[] = [];
      for (let i = 0; i < g.sides; i += 1) {
        const angle = (i / g.sides) * Math.PI * 2 - Math.PI / 2 + rot;
        verts.push({ x: g.radius * Math.cos(angle), y: g.radius * Math.sin(angle) });
      }
      const out: number[] = [];
      for (let i = 0; i < verts.length; i += 1) out.push(...segment(verts[i]!, verts[(i + 1) % verts.length]!));
      return out;
    }
    case 'path': {
      const out: number[] = [];
      for (let i = 1; i < g.points.length; i += 1) out.push(...segment(g.points[i - 1]!, g.points[i]!));
      if (g.closed && g.points.length > 2) out.push(...segment(g.points[g.points.length - 1]!, g.points[0]!));
      return out;
    }
  }
}

/** World-space bounding box of a leaf's geometry, for the composite pass. */
/**
 * Placement of a layer target inside its parent.
 *
 * **Zero offset, full size.** A layer's triangles are already projected into
 * composition space when they are rasterised, so its offscreen target holds content
 * at the correct world position. Applying the layer's own origin again as a
 * composite offset translates it twice — which looks like a layer sitting at
 * roughly double its x, and is exactly what a first version did.
 *
 * The rect is full-target rather than the layer's tight bounds on purpose: an
 * effect can move energy anywhere (a 40px blur on a small layer reaches far beyond
 * its geometry), so a tight rect would clip the effect it is compositing. Sampling
 * every pixel is the only correct region without a per-pass dependency analysis.
 */
function compositePlacement(
  node: SolidNode | ShapeNode | ImageNode | TextNode | ParticleNode | Scene3DNode,
): { x: number; y: number; width: number; height: number } {
  void node;
  return { x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: Number.POSITIVE_INFINITY };
}

function containerBounds(_node: GroupNode | CompositionRefNode, w: number, h: number): { x: number; y: number; width: number; height: number } {
  // A container's own bounds are the composition: its children have already been
  // placed in composition space, so the region it can touch is the whole frame.
  return { x: 0, y: 0, width: w, height: h };
}

/** Stable serialisation used by golden tests and the diagnostics panel. */
export const serializePlan = (plan: RenderPlan): string => JSON.stringify(plan, null, 2);

export type { BlendMode };
