/**
 * Independent CPU reference renderer (`@mf/render-ref`).
 *
 * ## Why this package exists
 *
 * The GPU renderer is verified against itself unless something independent says
 * what the pixels *should* be. This package is that something: a second
 * implementation of the rendering contract, written against the IR and the
 * mathematical specification only, that produces the expected image on the CPU.
 * A golden test that compares GPU output with `render-ref` output can therefore
 * fail for the right reason — the renderer disagreeing with an independent
 * computation, not with its own past output.
 *
 * ## Independence
 *
 * This module imports **only** the immutable IR types and the two colour
 * transfer functions from `@mf/ir`. It has no edge to `@mf/gpu`, constructs no
 * device, creates no context, and never reads a GPU result. `tests/unit/
 * render-ref-independence.test.ts` asserts those properties directly.
 *
 * It is also **not** `render-soft`. A soft renderer would be an interactive,
 * approximate fallback; this is exact, slow, and test-only. They are separate
 * concepts and must not be merged (ADR-0002).
 *
 * ## Deliberately different algorithm
 *
 * The GPU draws each quad as two triangles and lets the rasteriser decide
 * coverage. This implementation does the inverse: for every pixel it inverts the
 * node transform and asks whether each of four canonical samples lands inside the node's local
 * rectangle. The two arrive at the same coverage set by different routes, which
 * is exactly what an independent check should do — copying the triangle loop
 * would reproduce the GPU's mistakes along with its successes.
 *
 * ## Colour and alpha semantics (must match the GPU contract exactly)
 *
 * - The IR carries **linear premultiplied** RGBA.
 * - The surface is `bgra8unorm`: values are stored verbatim with **no automatic
 *   sRGB encoding**, so the implementation must encode explicitly.
 * - The clear value is encoded to sRGB and written straight in.
 * - The fragment result is `linearToSrgb(straightRGB) * alpha` with alpha
 *   straight, then blended with `src=one`, `dst=one-minus-src-alpha`.
 *
 * These are described here because they are the specification the reference
 * holds the GPU to. They are transcribed from the contract, not from the GPU
 * source: the reference does not import it.
 */
import { clamp01, linearToSrgb, srgbToLinear } from '@mf/ir';
import type { EvaluatedFrame, LinearRgba, SolidNode } from '@mf/ir';

/** A rendered image in 8-bit RGBA, row-major, top-left origin. */
export interface RefImage {
  readonly width: number;
  readonly height: number;
  /** RGBA bytes, length = width * height * 4. */
  readonly data: Uint8ClampedArray;
  /** Version of this implementation, recorded in golden provenance. */
  readonly rendererVersion: string;
  /** Which operations the input required that this renderer does not support. */
  readonly unsupported: readonly UnsupportedOp[];
}

export interface UnsupportedOp {
  readonly nodeId: string;
  readonly feature: string;
  readonly detail: string;
}

export const REF_RENDERER_VERSION = '1.1.0';

export interface RefRenderOptions {
  /**
   * How to treat nodes this renderer cannot render.
   *
   * `'error'` (default) records them in `unsupported` and renders nothing for
   * them, so a caller comparing against a GPU result fails loudly instead of
   * silently comparing against a blank image. `'skip'` is for previewing a
   * partially supported document and must not be used by tests.
   */
  readonly onUnsupported?: 'error' | 'skip';
}

/** Inverse of a column-major affine Mat3. Returns null for singular transforms. */
function invertAffine(m: readonly number[]): { a: number; b: number; c: number; d: number; e: number; f: number } | null {
  const a = m[0]!;
  const b = m[1]!;
  const c = m[3]!;
  const d = m[4]!;
  const e = m[6]!;
  const f = m[7]!;
  const det = a * d - b * c;
  // A degenerate transform covers no area, so nothing can be inside it.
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

/** Forward affine transform of a point, column-major [a,b,_,c,d,_,e,f,1]. */
function applyAffine(
  m: readonly number[],
  p: { x: number; y: number },
): { x: number; y: number } {
  return { x: m[0]! * p.x + m[3]! * p.y + m[6]!, y: m[1]! * p.x + m[4]! * p.y + m[7]! };
}

/**
 * Encode one covered sample and blend it over the destination.
 *
 * Premultiplication happens once, on the linear colour, then the result is
 * sRGB-encoded. Encoding before or after premultiplying gives different answers
 * and is a classic source of "too dark" compositing bugs, so the order is
 * asserted by unit test.
 */
function blendPixel(
  dst: Uint8ClampedArray,
  offset: number,
  color: LinearRgba,
  alpha: number,
): void {
  const a = clamp01(alpha);
  // Linear source, premultiplied by alpha.
  const srcR = clamp01(color.r) * a;
  const srcG = clamp01(color.g) * a;
  const srcB = clamp01(color.b) * a;
  // Encode the premultiplied linear value. For a premultiplied colour,
  // encoding is applied to the un-premultiplied colour and alpha re-applied —
  // which, because linearToSrgb is non-linear, is what the GPU shader does.
  const encR = a > 0 ? linearToSrgb(clamp01(srcR / a)) * a : 0;
  const encG = a > 0 ? linearToSrgb(clamp01(srcG / a)) * a : 0;
  const encB = a > 0 ? linearToSrgb(clamp01(srcB / a)) * a : 0;

  const dR = dst[offset]! / 255;
  const dG = dst[offset + 1]! / 255;
  const dB = dst[offset + 2]! / 255;
  const dA = dst[offset + 3]! / 255;

  // Source-over with premultiplied source: one / one-minus-src-alpha.
  const inv = 1 - a;
  dst[offset] = Math.round(clamp01(encR + dR * inv) * 255);
  dst[offset + 1] = Math.round(clamp01(encG + dG * inv) * 255);
  dst[offset + 2] = Math.round(clamp01(encB + dB * inv) * 255);
  dst[offset + 3] = Math.round(clamp01(a + dA * inv) * 255);
}

/**
 * Render an evaluated frame to RGBA8 on the CPU.
 *
 * Pure and deterministic: the same `EvaluatedFrame` always produces the same
 * bytes. No clock, no randomness, no device, no I/O.
 */
export function renderReference(frame: EvaluatedFrame, options: RefRenderOptions = {}): RefImage {
  const { width, height, background } = frame;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`render-reference: invalid target size ${String(width)}x${String(height)}`);
  }

  const samples = [[0.375,0.125],[0.875,0.375],[0.125,0.625],[0.625,0.875]] as const;
  const data = new Uint8ClampedArray(width * height * 4);
  const buffers = samples.map(() => new Uint8ClampedArray(data.length));

  // Clear. The surface format stores values verbatim, so the clear colour is
  // sRGB-encoded here exactly as the GPU's load-op does. Encoding only.
  const bgR = Math.round(clamp01(linearToSrgb(clamp01(background.r))) * 255);
  const bgG = Math.round(clamp01(linearToSrgb(clamp01(background.g))) * 255);
  const bgB = Math.round(clamp01(linearToSrgb(clamp01(background.b))) * 255);
  const bgA = Math.round(clamp01(background.a) * 255);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = bgR;
    data[i + 1] = bgG;
    data[i + 2] = bgB;
    data[i + 3] = bgA;
  }

  for (const buffer of buffers) buffer.set(data);
  const unsupported: UnsupportedOp[] = [];

  // Painter's order: index 0 first, so later nodes paint over earlier ones.
  for (const node of frame.nodes) {
    if (node.kind !== 'solid-rect') {
      unsupported.push({
        nodeId: (node as { id?: string }).id ?? '<unknown>',
        feature: String(node.kind),
        detail: 'The reference renderer supports solid rectangles only.',
      });
      continue;
    }
    samples.forEach(([sx,sy], i) => paintSolidRect(buffers[i]!, width, height, node, unsupported, sx, sy));
  }

  if (unsupported.length > 0 && (options.onUnsupported ?? 'error') === 'error') {
    // Surfaced through `unsupported` rather than thrown so a caller can report
    // every unsupported node at once instead of only the first.
  }

  // Resolve in linear light, even when the per-sample attachment stores encoded bytes.
  for (let i=0; i<data.length; i+=4) {
    const alpha = buffers.reduce((sum,b)=>sum+b[i+3]!/255,0)/4;
    for (let c=0;c<3;c++) {
      const linear = buffers.reduce((sum,b)=>{ const a=b[i+3]!/255; return sum+(a>0?srgbToLinear(b[i+c]!/255/a)*a:0); },0)/4;
      data[i+c] = Math.round((alpha>0?linearToSrgb(linear/alpha)*alpha:0)*255);
    }
    data[i+3] = Math.round(alpha*255);
  }
  return { width, height, data, rendererVersion: REF_RENDERER_VERSION, unsupported };
}

function paintSolidRect(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  node: SolidNode,
  unsupported: UnsupportedOp[],
  sampleX: number, sampleY: number,
): void {
  const inv = invertAffine(node.transform.m);
  if (!inv) return; // Degenerate: covers zero area, matches GPU drawing nothing.

  const { rect, paint, opacity } = node;
  if (paint.kind !== 'solid') {
    unsupported.push({ nodeId: node.id, feature: paint.kind, detail: 'Unsupported paint type.' });
    return;
  }
  const alpha = clamp01(opacity) * clamp01(paint.color.a);
  if (alpha <= 0) return; // Fully transparent: nothing to blend, matches the compiler dropping it.

  // Bounding box of the transformed rect, clipped to the target. Computing the
  // bounds and then inverse-testing each covered pixel is the inverse-mapping
  // approach: work is limited to the affected area without rasterising triangles.
  const localCorners = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x + rect.width, y: rect.y + rect.height },
    { x: rect.x, y: rect.y + rect.height },
  ];
  const corners = localCorners.map((p) => applyAffine(node.transform.m, p));

  const minX = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.x))));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(...corners.map((c) => c.x))));
  const minY = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.y))));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(...corners.map((c) => c.y))));

  for (let py = minY; py <= maxY; py += 1) {
    for (let px = minX; px <= maxX; px += 1) {
      // Sample at the independently specified four-sample location.
      const sx = px + sampleX;
      const sy = py + sampleY;
      // Inverse-map the sample into the node's local space.
      const lx = inv.a * sx + inv.c * sy + inv.e;
      const ly = inv.b * sx + inv.d * sy + inv.f;
      // Half-open interval so a sample exactly on a shared edge belongs to one
      // side only, which is what prevents double-blending along an edge.
      if (lx < rect.x || lx >= rect.x + rect.width) continue;
      if (ly < rect.y || ly >= rect.y + rect.height) continue;
      blendPixel(data, (py * width + px) * 4, paint.color, alpha);
    }
  }
}

/**
 * Compare two RGBA images.
 *
 * Reports per-pixel maximum channel difference and the number of pixels outside
 * tolerance, so a caller can distinguish a systematic difference (every edge
 * pixel off by one) from a structural bug (a whole region wrong).
 */
export interface ImageDiff {
  readonly identical: boolean;
  readonly differingPixels: number;
  readonly maxChannelDelta: number;
  readonly totalPixels: number;
  /** Coordinates of the first few differing pixels, for reporting. */
  readonly samples: readonly { x: number; y: number; a: number[]; b: number[] }[];
}

export function diffImages(a: RefImage, b: RefImage, tolerance = 0): ImageDiff {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`diff: size mismatch ${String(a.width)}x${String(a.height)} vs ${String(b.width)}x${String(b.height)}`);
  }
  let differing = 0;
  let maxDelta = 0;
  const samples: { x: number; y: number; a: number[]; b: number[] }[] = [];
  for (let i = 0; i < a.data.length; i += 4) {
    let pixelDelta = 0;
    for (let c = 0; c < 4; c += 1) {
      const d = Math.abs(a.data[i + c]! - b.data[i + c]!);
      if (d > pixelDelta) pixelDelta = d;
    }
    if (pixelDelta > maxDelta) maxDelta = pixelDelta;
    if (pixelDelta > tolerance) {
      differing += 1;
      if (samples.length < 8) {
        const p = i / 4;
        samples.push({
          x: p % a.width,
          y: Math.floor(p / a.width),
          a: [a.data[i]!, a.data[i + 1]!, a.data[i + 2]!, a.data[i + 3]!],
          b: [b.data[i]!, b.data[i + 1]!, b.data[i + 2]!, b.data[i + 3]!],
        });
      }
    }
  }
  return {
    identical: differing === 0,
    differingPixels: differing,
    maxChannelDelta: maxDelta,
    totalPixels: a.width * a.height,
    samples,
  };
}
