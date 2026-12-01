import { storeBinary16 } from './surface.js';
/**
 * The Stage 4 reference rasteriser: shapes, masks, effects, blends, nesting.
 *
 * ## Relationship to `raster.ts`
 *
 * `raster.ts` is the Stage 2 reference (coverage updated and versioned in H-9): it renders a
 * flat list of `solid-rect` nodes straight into RGBA8, and the versioned Stage 2/3 golden baselines record its bytes. Rewriting it in place would have been easier and
 * would have made "did Stage 4 change any existing image?" unanswerable.
 *
 * This module is the composition renderer. It renders the same frames *plus*
 * everything v2 added, into a linear surface, and encodes once at the end.
 *
 * ## Why the two are compared against each other
 *
 * A composition renderer that is only compared to itself proves nothing. The
 * Stage 4 test suite renders every all-opaque frame through **both** and asserts
 * the bytes match. Where they cannot match, the reason is a documented difference
 * in the compositing model, and the test names it instead of tolerating it:
 *
 * - an all-opaque frame composites identically in both, because source-over of an
 *   opaque source ignores the backdrop entirely;
 * - a partially transparent frame differs, because Stage 2 blended in encoded
 *   space and Stage 4 blends in linear light — the change `color-management.md`
 *   exists to make. `docs/baseline/STAGE4_ENTRY_BASELINE.md` records this, and
 *   the disagreement is asserted to be *exactly* the one predicted, not merely
 *   observed.
 *
 * ## Independence
 *
 * Imports `@mf/ir` only. No device, no DOM, no clock, no randomness, never reads
 * GPU output. `tests/unit/render-ref-independence.test.ts` asserts the import
 * graph.
 */
import {
  applyMat3,
  blendChannel,
  blurPass1d,
  brightnessContrast,
  clamp01,
  compositeWithBlend,
  directionalBlurSamples,
  gaussianKernel,
  hslToRgb,
  hueSaturation,
  linearToSrgb,
  levels,
  multiplyMat3,
  rgbToHsl,
  shadowAlpha,
  shapeDistance,
  shapeContains,
  srgbToLinear,
  type BlendMode,
  type CompositionRefNode,
  type EvaluatedFrame,
  type GroupNode,
  type ImageNode,
  type IrEffect,
  type IrMask,
  type IrShapeGeometry,
  type ParticleNode,
  type LinearRgba,
  type IrTrackMatte,
  type Mat3,
  type SceneNode,
  type Scene3DNode,
  type ShapeNode,
  type SolidNode,
  type TextNode,
} from '@mf/ir';
import { COMPOSITION_LIMITS } from '@mf/ir';
import { createSurface, emptyLike, sanitise, type LinearSurface } from './surface.js';

export interface CompositionUnsupported {
  readonly nodeId: string;
  readonly feature: string;
  readonly detail: string;
}

export interface CompositionRenderResult {
  readonly width: number;
  readonly height: number;
  /** RGBA8, row-major, top-left origin, already encoded to the output space. */
  readonly data: Uint8ClampedArray;
  /** Features the frame required that this renderer could not honour. */
  readonly unsupported: readonly CompositionUnsupported[];
  /** Effect passes actually executed, for pass-count and lifecycle assertions. */
  readonly passCount: number;
  /** Peak number of simultaneous intermediate surfaces, for the memory tests. */
  readonly peakSurfaces: number;
}

interface RenderState {
  storage16: boolean;
  unsupported: CompositionUnsupported[];
  passCount: number;
  liveSurfaces: number;
  peakSurfaces: number;
}

const newState = (): RenderState => ({ storage16: false, unsupported: [], passCount: 0, liveSurfaces: 0, peakSurfaces: 0 });

function acquire(st: RenderState, s: LinearSurface): LinearSurface {
  st.liveSurfaces += 1;
  if (st.liveSurfaces > st.peakSurfaces) st.peakSurfaces = st.liveSurfaces;
  return s;
}
function release(st: RenderState): void {
  st.liveSurfaces -= 1;
}

/* ------------------------------------------------------------------ *
 * Public entry point
 * ------------------------------------------------------------------ */

/**
 * Render an evaluated frame with the composition pipeline.
 *
 * Deterministic and pure: no clock, no device, no shared mutable state. The same
 * `EvaluatedFrame` always produces the same bytes, which the tests assert by
 * rendering twice and comparing.
 */
export function renderComposition(
  frame: EvaluatedFrame,
  options: { readonly outputSpace?: string; readonly intermediateStorage?: 'float64' | 'float16' } = {},
): CompositionRenderResult {
  if (!Number.isInteger(frame.width) || !Number.isInteger(frame.height) || frame.width <= 0 || frame.height <= 0) {
    throw new Error(`render-composition: invalid target size ${String(frame.width)}x${String(frame.height)}`);
  }
  const outputSpace = options.outputSpace ?? 'srgb';
  const st = newState();
  st.storage16 = options.intermediateStorage === 'float16';

  const canvas = createSurface(frame.width, frame.height, frame.background);
  if (st.storage16) storeBinary16(canvas);
  const nodes = frame.tree ?? frame.nodes;

  for (const node of nodes) {
    paintNode(canvas, node, st);
    if (st.storage16) storeBinary16(canvas);
  }

  const data = encodeSurface(canvas, outputSpace);
  return {
    width: frame.width,
    height: frame.height,
    data,
    unsupported: st.unsupported,
    passCount: st.passCount,
    peakSurfaces: st.peakSurfaces,
  };
}

/**
 * Encode a linear premultiplied surface to RGBA8.
 *
 * The once-only output transform (`color-management.md` §6): every channel is
 * encoded from linear **before** being multiplied by alpha, which is the
 * documented deviation from a full linear composite and is what the GPU shader
 * does. Doing it in one place, at the very end, is what makes "applied once" a
 * structural property rather than a convention.
 */
export function encodeSurface(s: LinearSurface, outputSpace: string): Uint8ClampedArray {
  const out = new Uint8ClampedArray(s.width * s.height * 4);
  const encode = outputSpace === 'linear' ? (v: number): number => clamp01(v) : (v: number): number => clamp01(linearToSrgb(clamp01(v)));
  for (let i = 0, o = 0; i < s.r.length; i += 1, o += 4) {
    const a = clamp01(s.a[i]!);
    if (a <= 1e-6) {
      out[o] = 0;
      out[o + 1] = 0;
      out[o + 2] = 0;
      out[o + 3] = 0;
      continue;
    }
    // Un-premultiply, encode, re-premultiply. See the doc comment above.
    const r = encode(s.r[i]! / a) * a;
    const g = encode(s.g[i]! / a) * a;
    const b = encode(s.b[i]! / a) * a;
    out[o] = Math.round(clamp01(r) * 255);
    out[o + 1] = Math.round(clamp01(g) * 255);
    out[o + 2] = Math.round(clamp01(b) * 255);
    out[o + 3] = Math.round(a * 255);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Node dispatch
 * ------------------------------------------------------------------ */

function paintNode(canvas: LinearSurface, node: SceneNode, st: RenderState): void {
  if (node.kind === 'group' || node.kind === 'composition-ref') {
    paintContainer(canvas, node, st);
    return;
  }
  paintDrawable(canvas, node, st);
}

/**
 * Paint a group or a nested composition.
 *
 * Both rasterise their children into a **transparent** intermediate and then
 * composite that whole result once. This is not an optimisation detail: it is what
 * makes a group's opacity apply to the composited result rather than to each child
 * (visibly different wherever children overlap) and what lets a group carry a mask
 * that clips its children's combined alpha.
 *
 * Children are painted in **composition space** — each child's transform was
 * folded with every ancestor's during evaluation — so the container is a
 * compositing frame around the result, not a second transform to apply. That is
 * also why the container's own `transform` is not used here: applying it again
 * would move the contents twice.
 */
function paintContainer(canvas: LinearSurface, node: GroupNode | CompositionRefNode, st: RenderState): void {
  if (node.children.length === 0) return;

  const layerSurface = acquire(st, emptyLike(canvas));
  for (const child of node.children) {
    paintNode(layerSurface, child, st);
  }

  st.passCount += 1;
  // Masks are authored in the container's own space, so they follow its transform — as the GPU
  // compiler already did (`emitMasks(…, node.transform.m)`). This used IDENTITY, so a moved
  // group's mask stayed at the composition origin here and moved on the GPU (BUG-24).
  applyMasks(layerSurface, node.masks, node.transform, st, node.id);
  applyEffects(layerSurface, node.effects, st, node.id);

  /**
   * Opacity: the container's **own** opacity, not the inherited product. Evaluation
   * stores the product on the children (so a leaf is composited at the alpha it
   * actually has) and the own value on the container (so the container can apply it
   * to its combined result exactly once). Applying the product here would square
   * the inheritance for every level below it.
   */
  const opacity = clamp01(node.opacity);
  if (opacity < 1) scaleAlpha(layerSurface, opacity);
  applyTrackMatte(layerSurface, node.matte, st);

  compositeSurface(canvas, layerSurface, node.blend);
  release(st);
}



/**
 * Apply a track matte (spec §3.2, R5.3): the layer, premultiplied, is multiplied by the matte's
 * alpha or premultiplied Rec. 709 luminance, or by one minus either.
 *
 * The matte node is painted into a transparent surface of its own exactly as it would paint into
 * the canvas — its own transform, opacity, masks and effects apply — so "what the matte is" has one
 * definition. It never has a matte of its own (the evaluator builds it without one).
 */
function applyTrackMatte(layer: LinearSurface, matte: IrTrackMatte | undefined, st: RenderState): void {
  if (!matte) return;
  st.passCount += 1;
  const m = acquire(st, emptyLike(layer));
  paintNode(m, matte.source, st);
  if (st.storage16) storeBinary16(m);
  const luma = matte.mode === 'luma' || matte.mode === 'luma-inverted';
  const inverted = matte.mode === 'alpha-inverted' || matte.mode === 'luma-inverted';
  for (let i = 0; i < layer.a.length; i += 1) {
    let v = clamp01(luma ? LUMA_R * m.r[i]! + LUMA_G * m.g[i]! + LUMA_B * m.b[i]! : m.a[i]!);
    if (inverted) v = 1 - v;
    layer.r[i] = layer.r[i]! * v;
    layer.g[i] = layer.g[i]! * v;
    layer.b[i] = layer.b[i]! * v;
    layer.a[i] = layer.a[i]! * v;
  }
  release(st);
}

/* ------------------------------------------------------------------ *
 * Drawable nodes
 * ------------------------------------------------------------------ */

/**
 * Paint a particle batch into a layer surface, with the reference compositor's exactness.
 *
 * ## Why this is a per-pixel loop rather than a triangle rasteriser
 *
 * This renderer exists to be *provably* correct: it writes linear-light floats per pixel and
 * the golden tests compare it against the GPU path. A particle is a rotated square, so
 * "inside" is a two-line half-plane test in the particle's own space, and rotating the sample
 * point by the inverse rather than rotating the quad keeps the edge crisp at any angle — a
 * forward-mapped quad leaves gaps between adjacent pixels when the corners are rounded.
 *
 * ## Overlap
 *
 * Particles composite **over** each other in instance order, with source-over alpha. The
 * instance order is the emitter's slot order, which is stable and part of what makes the
 * simulation reproducible; sorting by depth would be a second, undocumented rule.
 */
function paintParticles(
  canvas: LinearSurface,
  node: ParticleNode,
  inverse: { a: number; b: number; c: number; d: number; e: number; f: number },
): void {
  const limit = Math.max(0, Math.min(node.count, Math.floor(node.budget)));
  const width = canvas.width;
  const height = canvas.height;

  /**
   * Trails accumulate **under** the heads, oldest first, as in the GPU compiler. Kept in the
   * same order here so a golden comparison of a trailed frame is meaningful.
   */
  if (node.trails && node.trails.length > 1) {
    for (let sample = 0; sample < node.trails.length; sample += 1) {
      const fade = node.trails.fade[sample] ?? 0;
      if (fade <= 0) continue;
      for (let i = 0; i < limit; i += 1) {
        const px = node.trails.x[i * node.trails.length + sample];
        const py = node.trails.y[i * node.trails.length + sample];
        if (px === undefined || py === undefined) continue;
        const size = Math.max(0.5, (node.size[i] ?? 0) * fade);
        stampSquare(
          canvas,
          inverse,
          node,
          i,
          px,
          py,
          0,
          size,
          fade * (node.opacityPerInstance[i] ?? 0) * node.opacity,
          width,
          height,
        );
      }
    }
  }

  for (let i = 0; i < limit; i += 1) {
    const alpha = node.opacityPerInstance[i] ?? 0;
    if (alpha <= 0) continue;
    const size = Math.max(0.5, node.size[i] ?? 0);
    stampSquare(
      canvas,
      inverse,
      node,
      i,
      node.x[i] ?? 0,
      node.y[i] ?? 0,
      node.rotation[i] ?? 0,
      size,
      alpha * node.opacity,
      width,
      height,
    );
  }
}

/**
 * Composite one rotated square.
 *
 * The bounding box is computed in **canvas** space from the four transformed corners, so the
 * loop visits only pixels that could be covered — a 4 px particle costs 16 pixel tests, not
 * one per pixel of the canvas.
 */
function stampSquare(
  canvas: LinearSurface,
  inverse: { a: number; b: number; c: number; d: number; e: number; f: number },
  node: ParticleNode,
  instance: number,
  cx: number,
  cy: number,
  rotation: number,
  size: number,
  alpha: number,
  width: number,
  height: number,
): void {
  const a = clamp01(alpha);
  if (a <= 0) return;
  const half = size / 2;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const r = node.r[instance] ?? 0;
  const g = node.g[instance] ?? 0;
  const b = node.b[instance] ?? 0;

  // Canvas-space bounding box of the rotated square.
  const corners: [number, number][] = [
    [-half, -half],
    [half, -half],
    [half, half],
    [-half, half],
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [lx, ly] of corners) {
    const wx = cx + lx * cos - ly * sin;
    const wy = cy + lx * sin + ly * cos;
    const p = applyMat3(node.transform, { x: wx, y: wy });
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const x0 = Math.max(0, Math.floor(minX));
  const y0 = Math.max(0, Math.floor(minY));
  const x1 = Math.min(width - 1, Math.ceil(maxX));
  const y1 = Math.min(height - 1, Math.ceil(maxY));
  if (x1 < x0 || y1 < y0) return;

  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      // Sample in canvas space, invert the layer transform, then the particle's own rotation:
      // three exact inverses, so the edge is antialias-free but geometrically right.
      const local = applyInverse(inverse, x + 0.5, y + 0.5);
      const dx = local.x - cx;
      const dy = local.y - cy;
      const px = dx * cos + dy * sin;
      const py = -dx * sin + dy * cos;
      if (px < -half || px > half || py < -half || py > half) continue;
      const i = y * width + x;
      const dstA = canvas.a[i] ?? 0;
      const outA = a + dstA * (1 - a);
      if (outA <= 0) continue;
      // Source-over in linear light, premultiplied — the convention this surface uses.
      canvas.r[i] = r * a + (canvas.r[i] ?? 0) * (1 - a);
      canvas.g[i] = g * a + (canvas.g[i] ?? 0) * (1 - a);
      canvas.b[i] = b * a + (canvas.b[i] ?? 0) * (1 - a);
      canvas.a[i] = outA;
    }
  }
}

function paintDrawable(
  canvas: LinearSurface,
  node: SolidNode | ShapeNode | ImageNode | TextNode | ParticleNode | Scene3DNode,
  st: RenderState,
): void {
  if (node.opacity <= 0) return;

  const layer = acquire(st, emptyLike(canvas));
  const inverse = invertAffine(node.transform.m);
  if (!inverse) {
    // A degenerate transform covers no area. Not an error: a scale of 0 is a valid
    // authored state, and the layer simply occupies no pixels.
    release(st);
    return;
  }

  /**
   * A text node has **no** single geometry, fill or stroke: it paints its own contours
   * per cluster, and each cluster carries its colour. Giving it a synthetic rect here
   * would paint a filled box behind every paragraph — the placeholder this stage exists
   * to remove.
   */
  const geometry: IrShapeGeometry | null =
    node.kind === 'text' || node.kind === 'particle' || node.kind === 'scene3d'
      ? null
      : node.kind === 'image'
        ? { kind: 'rect', x: node.rect.x, y: node.rect.y, width: node.rect.width, height: node.rect.height, cornerRadius: 0 }
        : node.kind === 'solid-rect'
          ? { kind: 'rect', x: node.rect.x, y: node.rect.y, width: node.rect.width, height: node.rect.height, cornerRadius: 0 }
          : node.geometry;

  const fill: LinearRgba | null =
    node.kind === 'text' || node.kind === 'image' || node.kind === 'particle' || node.kind === 'scene3d'
      ? null
      : node.kind === 'solid-rect'
        ? node.paint.color
        : node.fill;
  const stroke =
    node.kind === 'solid-rect' ||
    node.kind === 'image' ||
    node.kind === 'text' ||
    node.kind === 'particle' ||
    node.kind === 'scene3d'
      ? null
      : node.stroke;

  /**
   * Images fill first, then take the same path as every other drawable.
   *
   * An earlier version returned straight after painting the image, which meant an
   * image layer silently ignored its own opacity, masks and effects, and was never
   * composited at all. The fix is to make the image a *source* of the layer
   * surface rather than a special case that bypasses the pipeline: everything
   * after this point — opacity, masks, effects, blend — then applies to an image
   * exactly as it applies to a shape, and the parity tests cover one code path.
   */
  if (node.kind === 'image') paintImage(layer, node, inverse, st);

  /**
   * Text paints its glyph contours into the layer surface, then falls through to the
   * shared mask/effect/composite path.
   *
   * Falling through rather than returning is the same decision the image branch made one
   * stage ago and for the same reason: text is a *source* of the layer's pixels, not a
   * separate rendering model, so a text layer's opacity, masks, effects and blend work
   * because they are not text-specific code.
   */
  if (node.kind === 'text') paintText(layer, node, inverse);

  /**
   * Particles are a source of the layer's pixels, exactly like text and images.
   *
   * Fall through afterwards rather than returning, so a particle layer's opacity, masks,
   * effects and blend mode work through the pipeline every other layer uses. A particle layer
   * that grew its own compositing path would be the third such path in this file, and the two
   * that exist were each a bug fix.
   */
  if (node.kind === 'particle') paintParticles(layer, node, inverse);

  /**
   * A 3D layer contributes **nothing** in the CPU reference renderer, and says so.
   *
   * The reference renderer exists to provide an independent, device-free answer for the 2D
   * pipeline. Rasterising a lit 3D scene in it would mean writing a second 3D renderer whose
   * output could only ever be compared against itself — so it does not try. What it does do is
   * keep the node's place in the composite: the layer's opacity, masks, effects and blend still
   * apply to an empty surface, so a 3D layer does not corrupt the *ordering* of everything
   * around it, and a test can still assert where in paint order it sits.
   *
   * The claim "3D renders" is supported by the GPU path and by pixel fixtures, not by this file.
   */
  if (node.kind === 'scene3d') {
    /**
     * Reported through the existing `unsupported` channel rather than silently painting nothing.
     *
     * A caller comparing CPU and GPU output needs to know *why* this node is empty instead of
     * inferring it from a black rectangle — and the same channel already carries "image has no
     * readable pixels", so a 3D layer is not a new category of limitation, just another entry.
     */
    st.unsupported.push({
      nodeId: node.id,
      feature: 'scene3d',
      detail: '3D layers render on the GPU path; the CPU reference leaves this layer empty.',
    });
  }

  // ---- fills ----------------------------------------------------------
  if (geometry && fill && fill.a > 0) {
    const a = clamp01(fill.a);
    const pr = fill.r * a;
    const pg = fill.g * a;
    const pb = fill.b * a;
    for (let y = 0; y < canvas.height; y += 1) {
      for (let x = 0; x < canvas.width; x += 1) {
        let covered = 0;
        for (const [sx,sy] of [[.375,.125],[.875,.375],[.125,.625],[.625,.875]]) {
          const local = applyInverse(inverse, x + sx!, y + sy!);
          if (shapeContains(geometry, local.x, local.y)) covered++;
        }
        const coverage = covered / 4;
        const i = y * canvas.width + x;
        layer.r[i] = pr * coverage;
        layer.g[i] = pg * coverage;
        layer.b[i] = pb * coverage;
        layer.a[i] = a * coverage;
      }
    }
  }

  // ---- strokes --------------------------------------------------------
  if (geometry && stroke && stroke.width > 0 && stroke.color.a > 0) {
    const half = stroke.width / 2;
    const a = clamp01(stroke.color.a);
    const pr = stroke.color.r * a;
    const pg = stroke.color.g * a;
    const pb = stroke.color.b * a;
    for (let y = 0; y < canvas.height; y += 1) {
      for (let x = 0; x < canvas.width; x += 1) {
        const local = applyInverse(inverse, x + 0.5, y + 0.5);
        // Scale-compensated half-width: a stroke on a scaled layer must stay
        // `width` composition pixels wide, which is what an author means by a
        // stroke width. Measured in local units against the local distance.
        const d = Math.abs(shapeDistance(geometry, local.x, local.y));
        if (d > half) continue;
        const i = y * canvas.width + x;
        layer.r[i] = pr;
        layer.g[i] = pg;
        layer.b[i] = pb;
        layer.a[i] = a;
      }
    }
  }

  // ---- opacity --------------------------------------------------------
  const opacity = clamp01(node.opacity);
  if (opacity < 1) scaleAlpha(layer, opacity);

  if (st.storage16) storeBinary16(layer);
  // ---- masks ----------------------------------------------------------
  applyMasks(layer, node.masks ?? [], node.transform, st, node.id);
  if (st.storage16) storeBinary16(layer);

  // ---- effects --------------------------------------------------------
  applyEffects(layer, node.effects ?? [], st, node.id);

  // ---- track matte (R5.3) -------------------------------------------------
  applyTrackMatte(layer, node.matte, st);

  // ---- composite ------------------------------------------------------
  compositeSurface(canvas, layer, node.blend ?? 'normal');
  release(st);
}

/**
 * Paint an imported image.
 *
 * ## Sampling
 *
 * Bilinear, with the sample point at the pixel centre. Nearest-neighbour would
 * look wrong the moment a layer is scaled, and it would disagree with the GPU's
 * sampler at every non-integer scale — a difference that has nothing to do with
 * compositing and would pollute the parity results. Bilinear is what a GPU does by
 * default and what this reference must reproduce.
 *
 * ## Colour
 *
 * The IR carries straight-alpha **sRGB-encoded** pixels, because that is what the
 * decoder produced and what the file means. They are decoded to linear here, once
 * per texel read, so the composite happens in the working space like everything
 * else. Doing it at composite time rather than pre-decoding the whole image keeps
 * the source bytes untouched (they are shared and immutable) and avoids a
 * full-image conversion on every frame for a layer that may be scaled to a tenth
 * of its size.
 *
 * ## Coverage
 *
 * A texel outside the source rect contributes nothing: `rect` is the layer's
 * placement, and reading outside it would smear the edge pixel to infinity.
 */
/**
 * Paint a text node's contours.
 *
 * ## Fill rule
 *
 * **Non-zero winding**, not even-odd. Glyph outlines depend on it: the counter of a
 * letter "o" is a second contour wound in the opposite direction, and even-odd happens to
 * give the same answer for that — but a Devanagari conjunct or an Arabic ligature can
 * have nested contours wound the *same* way, where even-odd punches a hole that is not
 * there. Non-zero is what every font rasteriser uses, so it is what the renderer uses.
 *
 * ## Coverage
 *
 * Point-in-polygon at pixel centres, matching the rasteriser's existing convention, then
 * multiplied by the cluster's kinetic opacity. Anti-aliasing is deliberately absent here:
 * the GPU path supersamples via the triangle rasteriser, and adding a second, different
 * AA rule to the oracle would make the two disagree for reasons that are not shading.
 */
function paintText(
  layer: LinearSurface,
  node: TextNode,
  inverse: { a: number; b: number; c: number; d: number; e: number; f: number },
): void {
  const bounds = node.bounds;
  for (const cluster of node.clusters) {
    if (cluster.opacity <= 0) continue;
    for (let y = 0; y < layer.height; y += 1) {
      for (let x = 0; x < layer.width; x += 1) {
        const local = applyInverse(inverse, x + 0.5, y + 0.5);
        if (local.x < bounds.x || local.x > bounds.x + bounds.width || local.y < bounds.y || local.y > bounds.y + bounds.height) continue;
        if (!insideGlyph(cluster.contours, local.x, local.y)) continue;
        const i = y * layer.width + x;
        /**
         * Colour comes from the cluster's own paint, applied *over* whatever the layer
         * surface already holds. Glyphs in one cluster can overlap (a base and a mark),
         * and compositing them with "normal" at the cluster's opacity — rather than
         * accumulating coverage — is what keeps a mark from darkening its base twice.
         */
        const a = clamp01(cluster.opacity);
        const src = cluster.color;
        layer.r[i] = src.r * a + layer.r[i]! * (1 - a);
        layer.g[i] = src.g * a + layer.g[i]! * (1 - a);
        layer.b[i] = src.b * a + layer.b[i]! * (1 - a);
        layer.a[i] = a + layer.a[i]! * (1 - a);
      }
    }
  }
}

/**
 * Non-zero winding test against a set of closed contours.
 *
 * A ray is cast to the right; each edge crossing counts +1 or -1 depending on its
 * direction. Non-zero means inside. Iterating every edge for every pixel is O(pixels ×
 * edges) and would be unacceptable for a page of text — but this is the **oracle**, which
 * exists to be obviously correct rather than fast, and the GPU path does the real work.
 */
function insideGlyph(contours: readonly (readonly { readonly x: number; readonly y: number }[])[], px: number, py: number): boolean {
  let winding = 0;
  for (const points of contours) {
    for (let i = 0; i < points.length; i += 1) {
      const a = points[i]!;
      const b = points[(i + 1) % points.length]!;
      if (a.y <= py) {
        if (b.y > py && cross(a, b, px, py) > 0) winding += 1;
      } else if (b.y <= py && cross(a, b, px, py) < 0) {
        winding -= 1;
      }
    }
  }
  return winding !== 0;
}

const cross = (a: { x: number; y: number }, b: { x: number; y: number }, px: number, py: number): number =>
  (b.x - a.x) * (py - a.y) - (px - a.x) * (b.y - a.y);

function paintImage(
  layer: LinearSurface,
  node: ImageNode,
  inverse: { a: number; b: number; c: number; d: number; e: number; f: number },
  st: RenderState,
): void {
  const src = node.pixels;
  const sw = node.width;
  const sh = node.height;
  if (sw <= 0 || sh <= 0 || src.length < sw * sh * 4) {
    st.unsupported.push({ nodeId: node.id, feature: 'image', detail: 'Image node has no readable pixels.' });
    return;
  }
  if (node.colourSpace === 'unknown-profile') {
    st.unsupported.push({
      nodeId: node.id,
      feature: 'image-colour-profile',
      detail: 'This image carries an embedded colour profile that is not interpreted; it is rendered as sRGB.',
    });
  }

  const rect = node.rect;
  for (let y = 0; y < layer.height; y += 1) {
    for (let x = 0; x < layer.width; x += 1) {
      const local = applyInverse(inverse, x + 0.5, y + 0.5);
      // Placement rect in layer-local space.
      if (local.x < rect.x || local.x >= rect.x + rect.width || local.y < rect.y || local.y >= rect.y + rect.height) continue;

      // Map placement space to texel space. `-0.5` puts the sample at the centre
      // of pixel 0 rather than its corner, which is the convention every decoder
      // and every GPU sampler uses.
      const u = ((local.x - rect.x) / rect.width) * sw - 0.5;
      const v = ((local.y - rect.y) / rect.height) * sh - 0.5;
      const texel = sampleBilinear(src, sw, sh, u, v);
      const i = y * layer.width + x;
      layer.r[i] = texel.r;
      layer.g[i] = texel.g;
      layer.b[i] = texel.b;
      layer.a[i] = texel.a;
    }
  }
}

/** Bilinear sample of an sRGB RGBA8 image, returned as linear premultiplied. */
function sampleBilinear(
  src: Uint8ClampedArray,
  sw: number,
  sh: number,
  u: number,
  v: number,
): { r: number; g: number; b: number; a: number } {
  const x0 = Math.floor(u);
  const y0 = Math.floor(v);
  const fx = u - x0;
  const fy = v - y0;
  const x1 = Math.min(sw - 1, Math.max(0, x0 + 1));
  const y1 = Math.min(sh - 1, Math.max(0, y0 + 1));
  const cx0 = Math.min(sw - 1, Math.max(0, x0));
  const cy0 = Math.min(sh - 1, Math.max(0, y0));

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  const at = (px: number, py: number): number => (py * sw + px) * 4;
  const i00 = at(cx0, cy0);
  const i10 = at(x1, cy0);
  const i01 = at(cx0, y1);
  const i11 = at(x1, y1);

  /** Decode + premultiply one texel, so the weights interpolate the same quantity. */
  const texel = (i: number, w: number): { r: number; g: number; b: number; a: number } => {
    const a = (src[i + 3]! / 255) * w;
    return {
      r: srgbToLinear(src[i]! / 255) * a,
      g: srgbToLinear(src[i + 1]! / 255) * a,
      b: srgbToLinear(src[i + 2]! / 255) * a,
      a,
    };
  };

  const t0 = texel(i00, w00);
  const t1 = texel(i10, w10);
  const t2 = texel(i01, w01);
  const t3 = texel(i11, w11);
  return { r: t0.r + t1.r + t2.r + t3.r, g: t0.g + t1.g + t2.g + t3.g, b: t0.b + t1.b + t2.b + t3.b, a: t0.a + t1.a + t2.a + t3.a };
}

/** `{a,b,c,d,e,f}` inverse of a column-major affine Mat3, or null if singular. */
function invertAffine(m: readonly number[]): { a: number; b: number; c: number; d: number; e: number; f: number } | null {
  const a = m[0]!;
  const b = m[1]!;
  const c = m[3]!;
  const d = m[4]!;
  const e = m[6]!;
  const f = m[7]!;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return {
    a: d / det,
    b: -b / det,
    c: -c / det,
    d: a / det,
    e: (c * f - d * e) / det,
    f: (b * e - a * f) / det,
  };
}

function applyInverse(
  inv: { a: number; b: number; c: number; d: number; e: number; f: number },
  x: number,
  y: number,
): { x: number; y: number } {
  return { x: inv.a * x + inv.c * y + inv.e, y: inv.b * x + inv.d * y + inv.f };
}

/**
 * Scale a surface's premultiplied channels by an opacity.
 *
 * All four channels: premultiplied colour and alpha must move together, otherwise
 * the output un-premultiply divides by an alpha the colour was never premultiplied
 * with and the layer brightens.
 */
function scaleAlpha(s: LinearSurface, opacity: number): void {
  for (let i = 0; i < s.a.length; i += 1) {
    s.r[i] = s.r[i]! * opacity;
    s.g[i] = s.g[i]! * opacity;
    s.b[i] = s.b[i]! * opacity;
    s.a[i] = s.a[i]! * opacity;
  }
}

/* ------------------------------------------------------------------ *
 * Masks
 * ------------------------------------------------------------------ */

/**
 * Apply a layer's mask list to its surface.
 *
 * Implements spec §3.1 literally: a coverage buffer starts at 1 (fully visible)
 * and each mask combines into it in document order —
 * `add` accumulates and clamps, `subtract` multiplies by `1 − m`, `intersect`
 * multiplies by `m` — with inversion applied to `m` *before* combination.
 *
 * Coverage is accumulated first and applied **once**, rather than adjusting alpha
 * mask by mask. The difference is real: three `add` masks must reach full
 * coverage, which per-mask alpha adjustment cannot express, and the spec defines
 * coverage as a single product. Applying it once also keeps the premultiplied
 * invariant exact, because colour and alpha are scaled by the same factor.
 */
function applyMasks(s: LinearSurface, masks: readonly IrMask[], transform: Mat3, st: RenderState, nodeId: string): void {
  if (masks.length === 0) return;
  const inverse = invertAffine(transform.m);
  if (!inverse) return;

  /**
   * Coverage starts at 0 when the first mask is `add`, and at 1 otherwise (spec §3.1, R5 BUG-36).
   * Starting at 1 unconditionally made a lone `add` mask a no-op here, while the GPU clipped to it —
   * so the preview and this reference disagreed on the default mask mode.
   */
  const coverage = new Float64Array(s.width * s.height).fill(masks[0]!.mode === 'add' ? 0 : 1);

  for (const mask of masks) {
    if (mask.feather > COMPOSITION_LIMITS.maxBlurRadius) {
      st.unsupported.push({
        nodeId,
        feature: 'mask-feather',
        detail: `Feather ${String(mask.feather)} exceeds the ${String(COMPOSITION_LIMITS.maxBlurRadius)}px limit and was clamped.`,
      });
    }
    const feather = Math.min(mask.feather, COMPOSITION_LIMITS.maxBlurRadius);

    for (let y = 0; y < s.height; y += 1) {
      for (let x = 0; x < s.width; x += 1) {
        let m = 0;
        for (const [sx,sy] of [[.375,.125],[.875,.375],[.125,.625],[.625,.875]]) {
          const local = applyInverse(inverse, x + sx!, y + sy!);
          m += coverageOf(mask.geometry, local.x, local.y, feather) / 4;
        }
        if (mask.inverted) m = 1 - m;
        const i = y * s.width + x;
        switch (mask.mode) {
          case 'add':
            coverage[i] = Math.min(1, coverage[i]! + m);
            break;
          case 'subtract':
            coverage[i] = coverage[i]! * (1 - m);
            break;
          case 'intersect':
            coverage[i] = coverage[i]! * m;
            break;
        }
      }
    }
  }

  for (let i = 0; i < coverage.length; i += 1) {
    const c = coverage[i]!;
    if (c >= 1) continue; // the identity: an unmasked layer is untouched
    s.r[i] = s.r[i]! * c;
    s.g[i] = s.g[i]! * c;
    s.b[i] = s.b[i]! * c;
    s.a[i] = s.a[i]! * c;
  }
  st.passCount += 1;
}

/**
 * Mask coverage at a point.
 *
 * `feather = 0` is a hard edge identical to the shape's own coverage — the
 * property that makes a fully-covering mask and no mask produce identical pixels.
 * With feather, coverage ramps linearly across the boundary: 0.5 exactly on the
 * edge, reaching 0 and 1 at ±feather/2. Centring the ramp on the boundary is what
 * lets a feathered mask and the same mask unfeathered agree about which pixels are
 * half-covered.
 */
function coverageOf(geometry: IrShapeGeometry, x: number, y: number, feather: number): number {
  if (feather <= 0) return shapeContains(geometry, x, y) ? 1 : 0;
  const d = shapeDistance(geometry, x, y); // negative inside
  return clamp01(0.5 - d / feather);
}

/* ------------------------------------------------------------------ *
 * Effects
 * ------------------------------------------------------------------ */

/**
 * Apply an effect stack in order.
 *
 * Every effect reads the previous effect's output, so order is observable and
 * tested. `opacity` mixes the effect's result with its input per spec §5.1, and a
 * disabled effect or one at opacity 0 costs nothing — not a multiply-by-zero pass.
 */
function applyEffects(s: LinearSurface, effects: readonly IrEffect[], st: RenderState, nodeId: string): void {
  for (const effect of effects) {
    if (!effect.enabled || effect.opacity <= 0) continue;
    st.passCount += 1;
    const original = effect.opacity < 1 ? cloneChannels(s) : null;

    switch (effect.type) {
      case 'gaussian-blur':
        gaussianBlur(s, effect.params['radius'] ?? 0);
        break;
      case 'directional-blur':
        directionalBlur(s, effect.params['angleDeg'] ?? 0, effect.params['length'] ?? 0);
        break;
      case 'brightness-contrast':
        applyColourOp(s, (c) => brightnessContrast(c, effect.params['brightness'] ?? 0, effect.params['contrast'] ?? 0));
        break;
      case 'hue-saturation':
        applyColourOp(s, (c) =>
          hueSaturation(c, effect.params['hueDeg'] ?? 0, effect.params['saturation'] ?? 0, effect.params['lightness'] ?? 0),
        );
        break;
      case 'levels':
        applyColourOp(s, (c) =>
          levels(
            c,
            effect.params['inLow'] ?? 0,
            effect.params['inHigh'] ?? 1,
            effect.params['gamma'] ?? 1,
            effect.params['outLow'] ?? 0,
            effect.params['outHigh'] ?? 1,
          ),
        );
        break;
      case 'drop-shadow':
        applyDropShadow(s, effect);
        break;
      case 'glow':
        applyGlow(s, effect.params['radius'] ?? 0, effect.params['threshold'] ?? 0, effect.params['intensity'] ?? 1);
        break;
      case 'gradient-ramp':
        applyGradientRamp(s, effect);
        break;
      case 'fill': {
        const c = effect.color ?? WHITE;
        const t = clamp01(c.a);
        applyColourOp(s, (v) => ({ r: v.r + (c.r - v.r) * t, g: v.g + (c.g - v.g) * t, b: v.b + (c.b - v.b) * t }));
        break;
      }
      case 'tint': {
        const lo = effect.color ?? BLACK;
        const hi = effect.secondaryColor ?? WHITE;
        applyColourOp(s, (v) => {
          const l = clamp01(LUMA_R * v.r + LUMA_G * v.g + LUMA_B * v.b);
          return { r: lo.r + (hi.r - lo.r) * l, g: lo.g + (hi.g - lo.g) * l, b: lo.b + (hi.b - lo.b) * l };
        });
        break;
      }
      default: {
        const never: never = effect.type;
        st.unsupported.push({ nodeId, feature: String(never), detail: 'Unknown effect type ignored.' });
        break;
      }
    }

    if (original) mixWithOriginal(s, original, effect.opacity);
    const repaired = sanitise(s);
    if (repaired > 0) {
      st.unsupported.push({
        nodeId,
        feature: `effect:${effect.type}`,
        detail: `${String(repaired)} non-finite samples were replaced with zero.`,
      });
    }
  }
}

interface Channels {
  readonly r: Float64Array;
  readonly g: Float64Array;
  readonly b: Float64Array;
  readonly a: Float64Array;
}

function cloneChannels(s: LinearSurface): Channels {
  return { r: s.r.slice(), g: s.g.slice(), b: s.b.slice(), a: s.a.slice() };
}

/** Per-channel mix: `out = mix(original, effected, opacity)`. */
function mixWithOriginal(s: LinearSurface, original: Channels, opacity: number): void {
  const t = clamp01(opacity);
  for (let i = 0; i < s.a.length; i += 1) {
    s.r[i] = original.r[i]! * (1 - t) + s.r[i]! * t;
    s.g[i] = original.g[i]! * (1 - t) + s.g[i]! * t;
    s.b[i] = original.b[i]! * (1 - t) + s.b[i]! * t;
    s.a[i] = original.a[i]! * (1 - t) + s.a[i]! * t;
  }
}

/**
 * Separable Gaussian blur over all four channels.
 *
 * Blurring premultiplied values is correct — premultiplied colour is a linear
 * operator away from straight colour, and blurring straight colour next to a hard
 * alpha edge bleeds the colour of fully transparent pixels into the visible ones.
 * This is the reason the working buffer is premultiplied rather than the
 * convenient alternative.
 */
function gaussianBlur(s: LinearSurface, radius: number): void {
  if (!(radius > 0)) return;
  const sigma = radius / 3;
  const kernel = gaussianKernel(sigma, COMPOSITION_LIMITS.maxBlurRadius);
  if (kernel.length === 1) return;
  for (const key of ['r', 'g', 'b', 'a'] as const) {
    const horizontal = blurPass1d(s[key], s.width, s.height, true, kernel);
    const vertical = blurPass1d(horizontal, s.width, s.height, false, kernel);
    s[key].set(vertical);
  }
}

/**
 * Directional blur: uniform-weight line integral along `angleDeg`.
 *
 * Sampled by inverse distance rather than by an accumulating kernel so the number
 * of samples is a stated function of `length` (`directionalBlurSamples`), which
 * makes the cost predictable and the result reproducible.
 */
function directionalBlur(s: LinearSurface, angleDeg: number, length: number): void {
  if (!(length > 0)) return;
  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const samples = directionalBlurSamples(length);
  const step = length / Math.max(1, samples - 1);

  const src = cloneChannels(s);
  const { width, height } = s;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < samples; k += 1) {
        // Centred: the integral runs from −length/2 to +length/2 so the layer does
        // not appear to shift along its own direction of travel.
        const offset = k * step - length / 2;
        const sx = Math.min(width - 1, Math.max(0, Math.round(x + dx * offset)));
        const sy = Math.min(height - 1, Math.max(0, Math.round(y + dy * offset)));
        const si = sy * width + sx;
        r += src.r[si]!;
        g += src.g[si]!;
        b += src.b[si]!;
        a += src.a[si]!;
      }
      s.r[i] = r / samples;
      s.g[i] = g / samples;
      s.b[i] = b / samples;
      s.a[i] = a / samples;
    }
  }
}

/**
 * A colour operation: straight-alpha RGB through `fn`, alpha untouched.
 *
 * Colour ops must not run on premultiplied values — a brightness offset applied to
 * premultiplied colour would shift a half-transparent pixel half as far as an
 * opaque one, which is not what the parameter says.
 */
function applyColourOp(s: LinearSurface, fn: (c: { r: number; g: number; b: number }) => { r: number; g: number; b: number }): void {
  for (let i = 0; i < s.a.length; i += 1) {
    const a = s.a[i]!;
    if (a <= 1e-9) continue;
    const straight = { r: s.r[i]! / a, g: s.g[i]! / a, b: s.b[i]! / a };
    const out = fn(straight);
    s.r[i] = out.r * a;
    s.g[i] = out.g * a;
    s.b[i] = out.b * a;
  }
}

/** Rec. 709 luminance weights, on linear colour (spec §5.6). */
const LUMA_R = 0.2126;
const LUMA_G = 0.7152;
const LUMA_B = 0.0722;
const WHITE: LinearRgba = { r: 1, g: 1, b: 1, a: 1 };
const BLACK: LinearRgba = { r: 0, g: 0, b: 0, a: 1 };

/**
 * Glow (spec §5.6): the bright part of the layer, blurred, added back.
 *
 * 1. Bright pass: each premultiplied pixel scaled by `w = clamp((L − threshold) / max(1e-4, 1 −
 *    threshold), 0, 1)`, where `L` is the straight-colour luminance.
 * 2. The same separable Gaussian as `gaussian-blur` (sigma = radius / 3, clamped edges).
 * 3. `out = min(1, source + intensity · blurred)` per premultiplied channel. Both terms are valid
 *    premultiplied colour, so the sum is too; clamping each channel at 1 keeps `rgb ≤ a`.
 */
function applyGlow(s: LinearSurface, radius: number, threshold: number, intensity: number): void {
  const bright: LinearSurface = { width: s.width, height: s.height, r: s.r.slice(), g: s.g.slice(), b: s.b.slice(), a: s.a.slice() };
  const denom = Math.max(1e-4, 1 - threshold);
  for (let i = 0; i < s.a.length; i += 1) {
    const a = s.a[i]!;
    let w = 0;
    if (a > 1e-9) {
      const l = (LUMA_R * s.r[i]! + LUMA_G * s.g[i]! + LUMA_B * s.b[i]!) / a;
      w = clamp01((l - threshold) / denom);
    }
    bright.r[i] = s.r[i]! * w;
    bright.g[i] = s.g[i]! * w;
    bright.b[i] = s.b[i]! * w;
    bright.a[i] = a * w;
  }
  gaussianBlur(bright, radius);
  for (let i = 0; i < s.a.length; i += 1) {
    s.r[i] = Math.min(1, s.r[i]! + intensity * bright.r[i]!);
    s.g[i] = Math.min(1, s.g[i]! + intensity * bright.g[i]!);
    s.b[i] = Math.min(1, s.b[i]! + intensity * bright.b[i]!);
    s.a[i] = Math.min(1, s.a[i]! + intensity * bright.a[i]!);
  }
}

/**
 * Gradient ramp (spec §5.6), a generator: the layer's colour is replaced by a ramp from `color`
 * (default black) at (startX, startY) to `secondaryColor` (default white) at (endX, endY), in
 * composition pixels and linear light, sampled at pixel centres. `shape` 0 is linear (projection onto
 * the start→end segment), 1 is radial (distance from start over the start→end length). The layer's
 * alpha is kept and multiplied by the ramp's, so the ramp fills the layer's own silhouette. A
 * zero-length ramp is the start colour everywhere.
 */
function applyGradientRamp(s: LinearSurface, effect: IrEffect): void {
  const p = effect.params;
  const sx = p['startX'] ?? 0;
  const sy = p['startY'] ?? 0;
  const dx = (p['endX'] ?? 0) - sx;
  const dy = (p['endY'] ?? 0) - sy;
  const radial = (p['shape'] ?? 0) >= 0.5;
  const len2 = dx * dx + dy * dy;
  const c0 = effect.color ?? BLACK;
  const c1 = effect.secondaryColor ?? WHITE;
  for (let y = 0; y < s.height; y += 1) {
    for (let x = 0; x < s.width; x += 1) {
      const i = y * s.width + x;
      const a = s.a[i]!;
      if (a <= 1e-9) continue;
      const px = x + 0.5 - sx;
      const py = y + 0.5 - sy;
      let t = 0;
      if (len2 > 1e-12) t = clamp01(radial ? Math.sqrt((px * px + py * py) / len2) : (px * dx + py * dy) / len2);
      const ra = (c0.a + (c1.a - c0.a) * t) * a;
      s.r[i] = (c0.r + (c1.r - c0.r) * t) * ra;
      s.g[i] = (c0.g + (c1.g - c0.g) * t) * ra;
      s.b[i] = (c0.b + (c1.b - c0.b) * t) * ra;
      s.a[i] = ra;
    }
  }
}

/**
 * Drop shadow: the layer's silhouette, offset, blurred, tinted, composited under.
 *
 * Built from alpha rather than from a blurred copy of the colour, because a shadow
 * is the shape's outline, not a dim copy of its fill: a green object must cast a
 * grey shadow, not a green one.
 */
function applyDropShadow(s: LinearSurface, effect: IrEffect): void {
  const offsetX = effect.params['offsetX'] ?? 0;
  const offsetY = effect.params['offsetY'] ?? 0;
  const blur = effect.params['blur'] ?? 0;
  const opacity = clamp01(effect.params['shadowOpacity'] ?? 1);
  const color: LinearRgba = effect.color ?? { r: 0, g: 0, b: 0, a: 1 };

  // One silhouette, copied into all four channels: sampling the same buffer four
  // times would compute the same thing four times for no reason.
  const silhouette = shadowAlpha(s.a, s.width, s.height, offsetX, offsetY) as Float64Array;
  const shadow: LinearSurface = {
    width: s.width,
    height: s.height,
    r: silhouette,
    g: silhouette.slice(),
    b: silhouette.slice(),
    a: silhouette.slice(),
  };
  if (blur > 0) gaussianBlur(shadow, blur);

  // Tint while keeping the silhouette alpha, then apply the shadow's own opacity.
  for (let i = 0; i < shadow.a.length; i += 1) {
    const a = shadow.a[i]! * opacity;
    shadow.r[i] = color.r * a;
    shadow.g[i] = color.g * a;
    shadow.b[i] = color.b * a;
    shadow.a[i] = a;
  }

  // Shadow under the source: composite the source over the shadow into `s`.
  for (let i = 0; i < s.a.length; i += 1) {
    const sa = s.a[i]!;
    const shA = shadow.a[i]!;
    const inv = 1 - sa;
    s.r[i] = s.r[i]! + shadow.r[i]! * inv;
    s.g[i] = s.g[i]! + shadow.g[i]! * inv;
    s.b[i] = s.b[i]! + shadow.b[i]! * inv;
    s.a[i] = sa + shA * inv;
  }
}

/* ------------------------------------------------------------------ *
 * Compositing
 * ------------------------------------------------------------------ */

/**
 * Composite `source` over `backdrop` using a blend mode, in linear light.
 *
 * Delegates the per-pixel arithmetic to `@mf/ir`'s `compositeWithBlend`, which is
 * the same function the GPU path's TypeScript mirror is tested against. The loop
 * here is a fast path for `normal`, which is by far the most common mode: it is
 * the plain premultiplied source-over the Stage 2 path already used, and taking it
 * avoids an un-premultiply/re-premultiply round trip on every pixel of every
 * frame.
 *
 * The fast path must produce results **identical** to the general one; a test
 * composites a gradient both ways and compares bytes, so the optimisation cannot
 * drift into being a different operation.
 */
function compositeSurface(canvas: LinearSurface, src: LinearSurface, mode: BlendMode): void {
  if (mode === 'normal') {
    for (let i = 0; i < canvas.a.length; i += 1) {
      const sa = src.a[i]!;
      if (sa <= 0) continue;
      const inv = 1 - sa;
      canvas.r[i] = src.r[i]! + canvas.r[i]! * inv;
      canvas.g[i] = src.g[i]! + canvas.g[i]! * inv;
      canvas.b[i] = src.b[i]! + canvas.b[i]! * inv;
      canvas.a[i] = sa + canvas.a[i]! * inv;
    }
    return;
  }

  for (let i = 0; i < canvas.a.length; i += 1) {
    const sa = src.a[i]!;
    if (sa <= 0) continue;
    const out = compositeWithBlend(
      { r: canvas.r[i]!, g: canvas.g[i]!, b: canvas.b[i]!, a: canvas.a[i]! },
      { r: src.r[i]!, g: src.g[i]!, b: src.b[i]!, a: sa },
      mode,
    );
    canvas.r[i] = out.r;
    canvas.g[i] = out.g;
    canvas.b[i] = out.b;
    canvas.a[i] = out.a;
  }
}

/* Re-exported so the blend tests and the GPU mirror import one symbol. */
export { blendChannel, multiplyMat3, rgbToHsl, hslToRgb, applyMat3 };
