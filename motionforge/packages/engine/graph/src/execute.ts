/**
 * CPU graph executor — the reference implementation for graph passes.
 *
 * ## Why a CPU executor is not optional
 *
 * The brief requires that nodes "genuinely execute". A GPU-only implementation
 * proves that in a browser with a working device, on one machine, and proves
 * *nothing* in CI. This executor gives every graph pass a deterministic CPU
 * implementation that the unit tests run, that the per-node previews can use when no
 * device is available, and that defines the expected result the GPU path is checked
 * against — the same role `@mf/render-ref` plays for the composition pipeline
 * (ADR-0002).
 *
 * It shares no code with the GPU executor. That is the point.
 *
 * ## Colour
 *
 * Every surface here is linear premultiplied RGBA, matching `@mf/render-ref`'s
 * `LinearSurface` convention: compositing in linear light and encoding once at the
 * end. Graph nodes that adjust colour therefore operate on linear values, which is
 * what makes a `levels` node in a graph and a `levels` effect on a layer produce the
 * same pixels.
 */
import type { DrawCommand, EffectOp } from '@mf/render';
import type { GraphPlan, GraphPass } from './compile.js';

export interface GraphSurface {
  readonly width: number;
  readonly height: number;
  /** Linear premultiplied RGBA, row-major. */
  readonly data: Float32Array;
}

export interface ExecuteResult {
  readonly ok: true;
  readonly output: GraphSurface | null;
  readonly surfaces: ReadonlyMap<string, GraphSurface>;
  readonly peakLive: number;
  readonly passCount: number;
  /** Milliseconds spent, measured by the caller's clock when supplied. */
  readonly elapsedMs: number;
  readonly diagnostics: readonly { readonly code: string; readonly message: string; readonly nodeId?: string }[];
}

export interface ExecuteOptions {
  /**
   * Supply an input for `input.layer`-style sampling: maps a source id (a target id
   * or an external key) to pixels. Absent means the source is transparent.
   */
  readonly external?: ReadonlyMap<string, GraphSurface>;
  /**
   * Which nodes to execute. `undefined` means all of them.
   *
   * This is how previews stay cheap: a preview for one node asks for that node and
   * its ancestors only. Executing the whole graph to draw one thumbnail is the
   * mistake P8 measured at 30 ms per preview.
   */
  readonly only?: ReadonlySet<string>;
}

const createSurface = (width: number, height: number): GraphSurface => ({
  width,
  height,
  data: new Float32Array(width * height * 4),
});

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** sRGB-encode a linear value, for inspection and for PNG output. */
const linearToSrgb = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

export const encodeSurface = (surface: GraphSurface): Uint8ClampedArray => {
  const out = new Uint8ClampedArray(surface.width * surface.height * 4);
  for (let i = 0, o = 0; i < surface.data.length; i += 4, o += 4) {
    const a = clamp01(surface.data[i + 3]!);
    // Un-premultiply before encoding, then re-multiply: encoding a premultiplied
    // value directly darkens every antialiased edge (the same bug the composition
    // reference documents avoiding).
    const inv = a > 0 ? 1 / a : 0;
    out[o] = Math.round(clamp01(linearToSrgb(clamp01(surface.data[i]! * inv))) * 255);
    out[o + 1] = Math.round(clamp01(linearToSrgb(clamp01(surface.data[i + 1]! * inv))) * 255);
    out[o + 2] = Math.round(clamp01(linearToSrgb(clamp01(surface.data[i + 2]! * inv))) * 255);
    out[o + 3] = Math.round(a * 255);
  }
  return out;
};

/** Straight-colour sample with bilinear filtering, clamped at the edges. */
const sampleBilinear = (s: GraphSurface, u: number, v: number): [number, number, number, number] => {
  const x = clamp01(u) * (s.width - 1);
  const y = clamp01(v) * (s.height - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(s.width - 1, x0 + 1);
  const y1 = Math.min(s.height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const at = (px: number, py: number, c: number): number => s.data[(py * s.width + px) * 4 + c]!;
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let c = 0; c < 4; c += 1) {
    const top = at(x0, y0, c) * (1 - fx) + at(x1, y0, c) * fx;
    const bottom = at(x0, y1, c) * (1 - fx) + at(x1, y1, c) * fx;
    out[c as 0 | 1 | 2 | 3] = top * (1 - fy) + bottom * fy;
  }
  return out;
};

/* ------------------------------------------------------------------ *
 * Effect kernels — deliberately mirrors the stage-4 maths
 * ------------------------------------------------------------------ */

const gaussianKernel = (sigma: number): number[] => {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel: number[] = [];
  let total = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel.push(w);
    total += w;
  }
  return kernel.map((w) => w / total);
};

const blurPass = (source: GraphSurface, target: GraphSurface, sigma: number, axis: 'horizontal' | 'vertical'): void => {
  const kernel = gaussianKernel(Math.max(0.0001, sigma));
  const radius = (kernel.length - 1) / 2;
  const { width, height } = source;
  const src = source.data;
  const dst = target.data;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const weight = kernel[k + radius]!;
        const sx = axis === 'horizontal' ? Math.min(width - 1, Math.max(0, x + k)) : x;
        const sy = axis === 'vertical' ? Math.min(height - 1, Math.max(0, y + k)) : y;
        const index = (sy * width + sx) * 4;
        r += src[index]! * weight;
        g += src[index + 1]! * weight;
        b += src[index + 2]! * weight;
        a += src[index + 3]! * weight;
      }
      const o = (y * width + x) * 4;
      dst[o] = r; dst[o + 1] = g; dst[o + 2] = b; dst[o + 3] = a;
    }
  }
};

/**
 * Directional blur: a box-integrated streak along `angleDeg`.
 *
 * The compiler emits one pass per direction because a directional blur cannot be
 * separated into horizontal and vertical stages the way a gaussian can — the
 * samples lie on one line. Taps are taken along the angle with a tent falloff so
 * the streak has no hard ends; that is what the Stage 4 spec's `directional-blur`
 * describes (an offset, tapered streak), not a luminance blend.
 */
const directionalBlur = (source: GraphSurface, target: GraphSurface, angleDeg: number, length: number): void => {
  const { width, height } = source;
  const src = source.data;
  const dst = target.data;
  const angle = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const taps = Math.max(1, Math.round(length));
  const stepX = (dx * length) / width;
  const stepY = (dy * length) / height;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let r = 0; let g = 0; let b = 0; let a = 0; let total = 0;
      for (let t = 0; t < taps; t += 1) {
        const offset = (t / Math.max(1, taps - 1) - 0.5) * 2; // −1..1
        const weight = 1 - Math.abs(offset);
        const sx = Math.min(width - 1, Math.max(0, Math.round(x + stepX * offset)));
        const sy = Math.min(height - 1, Math.max(0, Math.round(y + stepY * offset)));
        const index = (sy * width + sx) * 4;
        r += src[index]! * weight;
        g += src[index + 1]! * weight;
        b += src[index + 2]! * weight;
        a += src[index + 3]! * weight;
        total += weight;
      }
      const o = (y * width + x) * 4;
      const inv = total > 0 ? 1 / total : 0;
      dst[o] = r * inv; dst[o + 1] = g * inv; dst[o + 2] = b * inv; dst[o + 3] = a * inv;
    }
  }
};

const applyEffect = (source: GraphSurface, target: GraphSurface, effect: EffectOp, axis: 'horizontal' | 'vertical' | undefined): void => {
  if (effect.type === 'gaussian-blur') {
    blurPass(source, target, effect.params['sigma'] ?? (effect.params['radius'] ?? 1) / 3, axis ?? 'horizontal');
    return;
  }
  if (effect.type === 'directional-blur') {
    directionalBlur(source, target, effect.params['angleDeg'] ?? 0, effect.params['length'] ?? 12);
    return;
  }
  if (effect.type === 'brightness-contrast') {
    const brightness = effect.params['brightness'] ?? 0;
    const contrast = effect.params['contrast'] ?? 0;
    // Spec §5: (c − 0.5)·k + 0.5 + b in linear light, k = (1+c)/(1−c) for c ≥ 0.
    const k = contrast >= 0 ? (1 + contrast) / (1 - contrast) : 1 + contrast;
    for (let i = 0; i < source.data.length; i += 4) {
      const a = source.data[i + 3]!;
      const inv = a > 0 ? 1 / a : 0;
      for (let c = 0; c < 3; c += 1) {
        const value = source.data[i + c]! * inv;
        target.data[i + c] = clamp01((value - 0.5) * k + 0.5 + brightness) * a;
      }
      target.data[i + 3] = a;
    }
    return;
  }
  if (
    effect.type === 'drop-shadow' ||
    effect.type === 'glow' ||
    effect.type === 'gradient-ramp' ||
    effect.type === 'fill' ||
    effect.type === 'tint'
  ) {
    // Not used by any graph node; the composition pipeline owns these. Copy through
    // rather than silently doing nothing, so a plan built elsewhere still renders.
    target.data.set(source.data);
    return;
  }
  const src = source.data;
  const dst = target.data;
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3]!;
    // Un-premultiply once, operate on straight colour, re-premultiply.
    const inv = a > 0 ? 1 / a : 0;
    let r = src[i]! * inv;
    let g = src[i + 1]! * inv;
    let b = src[i + 2]! * inv;

    if (effect.type === 'levels') {
      const inLow = effect.params['inLow'] ?? 0;
      const inHigh = effect.params['inHigh'] ?? 1;
      const gamma = effect.params['gamma'] ?? 1;
      const outLow = effect.params['outLow'] ?? 0;
      const outHigh = effect.params['outHigh'] ?? 1;
      const span = inHigh - inLow;
      const remap = (c: number): number => {
        if (span <= 0) return c <= inLow ? outLow : outHigh;
        const t = clamp01((c - inLow) / span);
        return outLow + (outHigh - outLow) * Math.pow(t, 1 / Math.max(0.0001, gamma));
      };
      r = remap(r); g = remap(g); b = remap(b);
    } else if (effect.type === 'hue-saturation') {
      const hue = ((effect.params['hueDeg'] ?? 0) * Math.PI) / 180;
      const sat = effect.params['saturation'] ?? 0;
      const light = effect.params['lightness'] ?? 0;
      // Rotate hue about the luminance axis: a rotation in RGB space that preserves
      // relative luminance, which is what the stage-4 implementation does.
      const cos = Math.cos(hue); const sin = Math.sin(hue);
      const rr = r * (0.299 + 0.701 * cos + 0.168 * sin) + g * (0.587 - 0.587 * cos + 0.330 * sin) + b * (0.114 - 0.114 * cos - 0.497 * sin);
      const gg = r * (0.299 - 0.299 * cos - 0.328 * sin) + g * (0.587 + 0.413 * cos + 0.035 * sin) + b * (0.114 - 0.114 * cos + 0.292 * sin);
      const bb = r * (0.299 - 0.300 * cos + 1.250 * sin) + g * (0.587 - 0.588 * cos - 1.050 * sin) + b * (0.114 + 0.886 * cos - 0.203 * sin);
      const grey = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
      r = grey + (rr - grey) * (1 + sat);
      g = grey + (gg - grey) * (1 + sat);
      b = grey + (bb - grey) * (1 + sat);
      r += light; g += light; b += light;
    }
    dst[i] = clamp01(r) * a;
    dst[i + 1] = clamp01(g) * a;
    dst[i + 2] = clamp01(b) * a;
    dst[i + 3] = a;
  }
};

/** Draw one quad (a full-target sample) into a target. */
/**
 * Procedural sources (R2, BUG-15).
 *
 * `compile.ts` emits `source.gradient` as two draws (`<id>:start`, `<id>:end`) whose quads are
 * offset along the gradient direction, and `source.noise` as one draw whose id carries
 * `:noise:<seed>:<scale>:<mono|rgb>`. Its comments promise the executor derives the gradient and
 * the value noise from those. The CPU executor did not: `rasterDraw` ignores geometry and fills the
 * whole target with the draw colour, so a gradient rendered as its end colour and noise as flat
 * white — in the preview and in every export, since graphs are evaluated on the CPU only.
 */
const NOISE_ID = /:noise:(-?[\d.]+):([\d.]+):(mono|rgb)$/;

/** Deterministic lattice hash → [0, 1). Integer-only so every engine produces identical bits. */
function latticeHash(seed: number, x: number, y: number, channel: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul((seed | 0) + channel * 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

function valueNoise(target: GraphSurface, seed: number, scale: number, mono: boolean): void {
  const { width, height, data } = target;
  const cells = Math.max(1, scale);
  const cellPx = width / cells;
  const smooth = (t: number): number => t * t * (3 - 2 * t);
  for (let y = 0; y < height; y += 1) {
    const gy = y / cellPx;
    const iy = Math.floor(gy);
    const ty = smooth(gy - iy);
    for (let x = 0; x < width; x += 1) {
      const gx = x / cellPx;
      const ix = Math.floor(gx);
      const tx = smooth(gx - ix);
      const o = (y * width + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        if (mono && c > 0) {
          data[o + c] = data[o]!;
          continue;
        }
        const a = latticeHash(seed, ix, iy, c);
        const b = latticeHash(seed, ix + 1, iy, c);
        const d = latticeHash(seed, ix, iy + 1, c);
        const e = latticeHash(seed, ix + 1, iy + 1, c);
        const top = a + (b - a) * tx;
        const bottom = d + (e - d) * tx;
        data[o + c] = top + (bottom - top) * ty;
      }
      data[o + 3] = 1;
    }
  }
}

/** Linear gradient between two straight colours; written premultiplied. */
function linearGradient(target: GraphSurface, start: DrawCommand, end: DrawCommand): void {
  // The start quad is offset by +2·(dx, dy) in clip space, with |(dx, dy)| = 0.5 along the angle.
  const dx = ((start.vertices[0] ?? -1) + 1) / 2;
  const dy = ((start.vertices[1] ?? -1) + 1) / 2;
  const angle = Math.atan2(dy, dx);
  const cos = Math.cos(angle);
  // Clip space is y-up and rows are y-down; flip so a positive angle turns the same way on screen.
  const sin = -Math.sin(angle);
  const reach = Math.abs(cos) + Math.abs(sin) || 1;
  const a = start.color;
  const b = end.color;
  const { width, height, data } = target;
  for (let y = 0; y < height; y += 1) {
    const fy = height > 1 ? y / (height - 1) - 0.5 : 0;
    for (let x = 0; x < width; x += 1) {
      const fx = width > 1 ? x / (width - 1) - 0.5 : 0;
      // 0° runs left to right: t is 0 at the start edge and 1 at the far corner.
      const t = Math.min(1, Math.max(0, 0.5 + (fx * cos + fy * sin) / reach));
      const alpha = a.a + (b.a - a.a) * t;
      const o = (y * width + x) * 4;
      data[o] = (a.r + (b.r - a.r) * t) * alpha;
      data[o + 1] = (a.g + (b.g - a.g) * t) * alpha;
      data[o + 2] = (a.b + (b.b - a.b) * t) * alpha;
      data[o + 3] = alpha;
    }
  }
}

/** Handle a raster pass whose draws describe a procedural source. Returns false when it is not one. */
function proceduralPass(target: GraphSurface, draws: readonly DrawCommand[]): boolean {
  const [first, second] = draws;
  if (draws.length === 1 && first && !first.image) {
    const m = NOISE_ID.exec(first.nodeId);
    if (m) {
      valueNoise(target, Number(m[1]), Number(m[2]), m[3] === 'mono');
      return true;
    }
  }
  if (draws.length === 2 && first && second && !first.image && !second.image && first.nodeId.endsWith(':start') && second.nodeId.endsWith(':end')) {
    linearGradient(target, first, second);
    return true;
  }
  return false;
}

const rasterDraw = (target: GraphSurface, draw: DrawCommand, external: ReadonlyMap<string, GraphSurface> | undefined, internal: ReadonlyMap<string, GraphSurface>): void => {
  /**
   * The source of a sample draw is *either* an intermediate this graph produced or
   * an external input (the layer being filtered). Checking only `external` made
   * every `output.result` pass draw its fallback white, which is exactly the kind
   * of bug that looks like "the renderer is broken" when it is one lookup.
   */
  const source = draw.image ? internal.get(draw.image.assetId) ?? external?.get(draw.image.assetId) : undefined;
  const { width, height } = target;
  const dst = target.data;
  const colour = draw.color;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 4;
      if (source) {
        /**
         * The UV quad is *interpolated* across the draw's extent, per the two
         * triangles, not picked from a corner.
         *
         * The first version chose `uvs[0]` for the left half of the target and
         * `uvs[2]` for the right — a step function wearing an interpolation's
         * clothes. An identity pass then collapsed any image to two vertical bands;
         * the levels comparison caught it as a 142-LSB difference on a gradient,
         * which is exactly the kind of bug a solid-colour test would never see.
         *
         * Each draw is a quad from (−1,−1) to (1,1) in clip space with UVs at its
         * corners, so the mapping is affine: u runs from the quad's left UV to its
         * right, v from its top to its bottom (UV v=0 is the source's top row).
         */
        const uvs = draw.image!.uvs;
        const fx = width > 1 ? x / (width - 1) : 0;
        const fy = height > 1 ? y / (height - 1) : 0;
        const u = uvs.length >= 12 ? uvs[0]! + (uvs[2]! - uvs[0]!) * fx : fx;
        const v = uvs.length >= 12 ? uvs[1]! + (uvs[5]! - uvs[1]!) * fy : fy;
        const [r, g, b, a] = sampleBilinear(source, u, v);
        const scale = colour.a;
        dst[o] = r * scale;
        dst[o + 1] = g * scale;
        dst[o + 2] = b * scale;
        dst[o + 3] = a * scale;
      } else {
        dst[o] = colour.r * colour.a;
        dst[o + 1] = colour.g * colour.a;
        dst[o + 2] = colour.b * colour.a;
        dst[o + 3] = colour.a;
      }
    }
  }
};

const compositePass = (pass: Extract<GraphPass, { kind: 'composite' }>, surfaces: Map<string, GraphSurface>): void => {
  const destination = surfaces.get(pass.destination);
  const backdrop = surfaces.get(pass.backdrop);
  const source = surfaces.get(pass.source);
  if (!destination) return;
  const dst = destination.data;
  const n = dst.length;
  for (let i = 0; i < n; i += 4) {
    const ba = backdrop ? backdrop.data[i + 3]! : 0;
    const br = backdrop ? backdrop.data[i]! : 0;
    const bg = backdrop ? backdrop.data[i + 1]! : 0;
    const bb = backdrop ? backdrop.data[i + 2]! : 0;
    const sa = (source ? source.data[i + 3]! : 0) * pass.opacity;
    const sr = (source ? source.data[i]! : 0) * pass.opacity;
    const sg = (source ? source.data[i + 1]! : 0) * pass.opacity;
    const sb = (source ? source.data[i + 2]! : 0) * pass.opacity;

    let cr = sr; let cg = sg; let cb = sb;
    if (pass.blend !== 'normal' && ba > 0 && sa > 0) {
      const unscaled = (v: number, alpha: number): number => (alpha > 0 ? v / alpha : 0);
      const bR = unscaled(br, ba); const bG = unscaled(bg, ba); const bB = unscaled(bb, ba);
      const sR = unscaled(sr, sa); const sG = unscaled(sg, sa); const sB = unscaled(sb, sa);
      const mix = (b: number, s: number): number => {
        switch (pass.blend) {
          case 'multiply': return b * s;
          case 'screen': return b + s - b * s;
          case 'add': return b + s;
          case 'difference': return Math.abs(b - s);
          case 'overlay': return b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s);
          default: return s;
        }
      };
      const mR = mix(bR, sR); const mG = mix(bG, sG); const mB = mix(bB, sB);
      // Source-over with the blended colour as the source colour.
      const outA = sa + ba * (1 - sa);
      const w = sa + ba * (1 - sa);
      cr = (mR * sa + bR * ba * (1 - sa)) ;
      cg = (mG * sa + bG * ba * (1 - sa)) ;
      cb = (mB * sa + bB * ba * (1 - sa)) ;
      dst[i] = w > 0 ? cr : 0;
      dst[i + 1] = w > 0 ? cg : 0;
      dst[i + 2] = w > 0 ? cb : 0;
      dst[i + 3] = outA;
      void n;
      continue;
    }
    dst[i] = sr + (br * (1 - sa));
    dst[i + 1] = sg + (bg * (1 - sa));
    dst[i + 2] = sb + (bb * (1 - sa));
    dst[i + 3] = sa + ba * (1 - sa);
  }
};

const maskPass = (pass: Extract<GraphPass, { kind: 'mask' }>, surfaces: Map<string, GraphSurface>): void => {
  const target = surfaces.get(pass.target);
  const source = surfaces.get(pass.source);
  const matte = surfaces.get(pass.matte);
  if (!target || !source) return;
  const dst = target.data;
  const src = source.data;
  const mat = matte?.data;
  for (let i = 0; i < src.length; i += 4) {
    const coverage = mat ? (pass.inverted ? 1 - mat[i + 3]! : mat[i + 3]!) : 1;
    const k = coverage * pass.opacity;
    dst[i] = src[i]! * k;
    dst[i + 1] = src[i + 1]! * k;
    dst[i + 2] = src[i + 2]! * k;
    dst[i + 3] = src[i + 3]! * k;
  }
};

/**
 * Execute a compiled graph.
 *
 * ## Determinism
 *
 * Pure: no clock, no randomness, no device, and every pass reads only inputs that
 * are already complete (the plan is topologically ordered). Running it twice
 * produces byte-identical surfaces, which the tests assert.
 *
 * ## Resource lifetime
 *
 * Targets are created lazily and released as soon as the plan's lifetime says they
 * are dead, so peak live surfaces can be asserted against `plan.peakLiveTargets`
 * rather than merely observed.
 */
export function executeGraph(plan: GraphPlan, options: ExecuteOptions = {}): ExecuteResult {
  const started = performance.now();
  const diagnostics: { code: string; message: string; nodeId?: string }[] = [];
  const surfaces = new Map<string, GraphSurface>();
  const external = options.external;
  const wanted = options.only;
  const order = plan.order;

  /**
   * How many times each target is read across the whole plan.
   *
   * The release rule below needs a *reader*, and a node with no passes of its own
   * (`output.result` is the only one) is never a reader — so its target had
   * `targetLastUse = -1`, was released before it was even written, and the graph
   * executed to an empty output. The symptom was a viewport that went black as soon
   * as an unrelated, unconnected node was added: the extra node shifted the output
   * node later in `order`, so the release check ran after the composite instead of
   * before it. It only ever manifested with additional nodes present, which is why the
   * single-chain tests never saw it.
   *
   * A target written by the plan's *closing* pass has no downstream reader inside the
   * run, so it is pinned explicitly: its "last use" is the end of the plan.
   */
  const targetLastUseSeed = ((): Map<string, number> => {
    const uses = new Map<string, number>();
    for (const pass of plan.passes) {
      const written = pass.kind === 'raster' || pass.kind === 'effect' || pass.kind === 'mask' ? pass.target : pass.destination;
      if (!uses.has(written)) uses.set(written, -1);
    }
    return uses;
  })();

  /**
   * Last-use index **per target**, not per node.
   *
   * The first version recorded each node's own position, so a surface was released
   * as soon as its producer's pass had run — before the consumer that reads it. The
   * symptom was a graph whose output sampled an empty surface and fell back to
   * white, which reads as "the renderer is broken" rather than "one number is the
   * producer's index instead of its last reader's".
   *
   * A target must stay alive until the last pass that *reads* it.
   */
  const targetLastUse = targetLastUseSeed;
  const producerOfTarget = new Map<string, string>();
  for (const target of plan.targets) producerOfTarget.set(target.id, target.nodeId);

  const inputTargetsOf = (pass: GraphPass): readonly string[] =>
    pass.kind === 'raster'
      ? pass.draws.map((d) => d.image?.assetId).filter((id): id is string => id !== undefined)
      : pass.kind === 'effect'
        ? [pass.source]
        : pass.kind === 'composite'
          ? [pass.backdrop, pass.source]
          : [pass.source, pass.matte];

  const dependsOnNode = new Map<string, Set<string>>();
  for (const pass of plan.passes) {
    const position = order.indexOf(pass.nodeId);
    if (position >= 0) {
      for (const input of inputTargetsOf(pass)) {
        targetLastUse.set(input, Math.max(targetLastUse.get(input) ?? 0, position));
      }
    }
    const set = dependsOnNode.get(pass.nodeId) ?? new Set<string>();
    dependsOnNode.set(pass.nodeId, set);
    for (const input of inputTargetsOf(pass)) {
      const producer = producerOfTarget.get(input);
      if (producer && producer !== pass.nodeId) set.add(producer);
    }
  }

  /**
   * The plan's output target survives to the end.
   *
   * It has no in-plan reader *by definition* — the caller is the reader. Without this,
   * a graph whose output node sits anywhere other than the end of `order` released its
   * own result the moment it was written, and the caller got an empty surface. The
   * visible symptom was the viewport going black when an unrelated, unconnected node
   * was added, because that node shifted the output node in `order`; the symptom-free
   * case was a coincidence of ordering, not a correct release.
   */
  if (plan.outputTarget !== null) {
    // Measured in **node order indices**, because that is the unit `i` below counts
    // in. Using the pass count here looked right and released the output two nodes
    // later — the units have to match the loop, not the concept.
    targetLastUse.set(plan.outputTarget, order.length);
    if (!producerOfTarget.has(plan.outputTarget)) {
      producerOfTarget.set(plan.outputTarget, order[order.length - 1] ?? '');
    }
  }

  /** Nodes the caller actually wants, plus everything they depend on. */
  const required = ((): Set<string> | null => {
    if (!wanted) return null;
    const needed = new Set<string>();
    const stack = [...wanted];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (needed.has(id)) continue;
      needed.add(id);
      for (const dep of dependsOnNode.get(id) ?? []) stack.push(dep);
    }
    return needed;
  })();

  let peakLive = 0;
  let passCount = 0;
  let hasMissingSource = false;
  const live = new Set<string>();

  const surfaceFor = (targetId: string): GraphSurface => {
    const existing = surfaces.get(targetId);
    if (existing) return existing;
    const target = plan.targets.find((t) => t.id === targetId);
    const created = createSurface(target?.width ?? 64, target?.height ?? 64);
    surfaces.set(targetId, created);
    live.add(targetId);
    return created;
  };

  for (let i = 0; i < order.length; i += 1) {
    const nodeId = order[i]!;
    /**
     * Release surfaces whose last reader is already behind us — but **keep the
     * ones the caller asked for**.
     *
     * A preview runs a node and its ancestors with `only`, and the target it wants
     * back is the one it named. Releasing it at the end of its own pass (no
     * downstream reader inside this reduced run) handed back an empty result and the
     * preview reported that the node "produces a number" — a wrong explanation for a
     * correct-looking empty surface. Requested nodes are retained to the end.
     */
    for (const targetId of [...surfaces.keys()]) {
      const pinned = wanted?.has(producerOfTarget.get(targetId) ?? '') ?? false;
      if (!pinned && (targetLastUse.get(targetId) ?? -1) < i && live.has(targetId)) {
        live.delete(targetId);
        surfaces.delete(targetId);
      }
    }
    if (required && !required.has(nodeId)) continue;
    const nodePasses = plan.passesByNode.get(nodeId) ?? [];
    for (const pass of nodePasses) {
      passCount += 1;
      if (pass.kind === 'raster') {
        if (proceduralPass(surfaceFor(pass.target), pass.draws)) {
          peakLive = Math.max(peakLive, live.size);
          continue;
        }
        for (const draw of pass.draws) {
          const asset = draw.image?.assetId;
          /**
           * A sample draw whose source has not been produced *and* is not supplied
           * externally draws its fallback colour. That is the right picture (a
           * transparent layer is not an error), but it must be *reported*: without
           * this diagnostic, "the layer has no image yet" renders as a silent white
           * or grey frame and looks like a renderer bug.
           */
          if (asset !== undefined && !surfaces.has(asset) && !external?.has(asset)) {
            diagnostics.push({
              code: 'MISSING_SOURCE',
              message: `No image was available for "${pass.nodeId}".`,
              nodeId: pass.nodeId,
            });
            hasMissingSource = true;
          }
          const target = surfaceFor(pass.target);
          rasterDraw(target, draw, external, surfaces);
          peakLive = Math.max(peakLive, live.size);
        }
      } else if (pass.kind === 'effect') {
        const source = surfaces.get(pass.source) ?? external?.get(pass.source);
        if (!source) {
          diagnostics.push({ code: 'MISSING_SOURCE', message: `A source image was not available for "${pass.nodeId}".`, nodeId: pass.nodeId });
          continue;
        }
        applyEffect(source, surfaceFor(pass.target), pass.effect, pass.axis);
        peakLive = Math.max(peakLive, live.size);
      } else if (pass.kind === 'composite') {
        for (const key of [pass.backdrop, pass.source]) {
          if (!surfaces.has(key) && !external?.has(key)) {
            diagnostics.push({ code: 'MISSING_SOURCE', message: `A composite input was not available for "${pass.nodeId}".`, nodeId: pass.nodeId });
          }
        }
        if (!surfaces.has(pass.backdrop) && external?.has(pass.backdrop)) surfaces.set(pass.backdrop, external.get(pass.backdrop)!);
        if (!surfaces.has(pass.source) && external?.has(pass.source)) surfaces.set(pass.source, external.get(pass.source)!);
        surfaceFor(pass.destination);
        compositePass(pass, surfaces);
        peakLive = Math.max(peakLive, live.size);
      } else if (pass.kind === 'mask') {
        if (!surfaces.has(pass.source) && external?.has(pass.source)) surfaces.set(pass.source, external.get(pass.source)!);
        if (!surfaces.has(pass.matte) && external?.has(pass.matte)) surfaces.set(pass.matte, external.get(pass.matte)!);
        surfaceFor(pass.target);
        maskPass(pass, surfaces);
        peakLive = Math.max(peakLive, live.size);
      }
    }
  }

  const output = plan.outputTarget && !hasMissingSource ? surfaces.get(plan.outputTarget) ?? null : plan.outputTarget ? surfaces.get(plan.outputTarget) ?? null : null;
  if (plan.outputTarget !== null && output === null) {
    diagnostics.push({ code: 'NO_OUTPUT', message: 'The graph produced no output image.' });
  }

  return {
    ok: true,
    output,
    surfaces,
    peakLive,
    passCount,
    elapsedMs: performance.now() - started,
    diagnostics,
  };
}

/** A named, solid-coloured surface, for tests and for external inputs. */
export const solidSurface = (width: number, height: number, r: number, g: number, b: number, a = 1): GraphSurface => {
  const surface = createSurface(width, height);
  for (let i = 0; i < surface.data.length; i += 4) {
    surface.data[i] = r * a;
    surface.data[i + 1] = g * a;
    surface.data[i + 2] = b * a;
    surface.data[i + 3] = a;
  }
  return surface;
};

/** Straight (un-premultiplied) colour at a pixel, in linear space. */
export const pixelAt = (surface: GraphSurface, x: number, y: number): [number, number, number, number] => {
  const i = (y * surface.width + x) * 4;
  const a = surface.data[i + 3]!;
  const inv = a > 0 ? 1 / a : 0;
  return [surface.data[i]! * inv, surface.data[i + 1]! * inv, surface.data[i + 2]! * inv, a];
};
