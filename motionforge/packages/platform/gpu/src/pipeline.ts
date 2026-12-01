/**
 * Shader and pipeline management.
 *
 * Raster coverage uses four canonical samples. Triangle bounding quads carry the
 * original full-frame triangle coordinates and tile origin; the fragment stage
 * writes a sample mask, making clipped tiled draws agree with full-frame draws.
 * The independent CPU oracle and real GPU pixel tests cover this shader logic.
 */
import type { ResourceTracker } from './resources.js';

const COVERAGE_VERTEX = `
struct VertexOut {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) color: vec4f,
  @location(1) @interpolate(flat) ab: vec4f,
  @location(2) @interpolate(flat) co: vec4f,
};
@vertex fn vs_main(@location(0) position: vec2f, @location(1) color: vec4f,
                  @location(2) ab: vec4f, @location(3) co: vec4f) -> VertexOut {
  var out: VertexOut; out.position=vec4f(position,0.,1.);out.color=color;out.ab=ab;out.co=co;return out;
}
fn edge(a:vec2f,b:vec2f,p:vec2f)->f32 { return (b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x); }
fn accepts(a:vec2f,b:vec2f,p:vec2f)->bool {
  let e=edge(a,b,p);let d=b-a;
  return e>0. || (e==0. && (d.y<0. || (d.y==0. && d.x>0.)));
}
fn sample_mask(in:VertexOut)->u32 {
  let a=in.ab.xy;var b=in.ab.zw;var c=in.co.xy;
  let area=edge(a,b,c); if(area==0.) { return 0u; }
  if(area<0.) { let tmp=b;b=c;c=tmp; }
  let offsets=array<vec2f,4>(vec2f(.375,.125),vec2f(.875,.375),vec2f(.125,.625),vec2f(.625,.875));
  var mask=0u;
  // co.zw encodes the tile origin, not a viewport-dependent interpolation.
  for(var i=0u;i<4u;i++) {
    let p=floor(in.position.xy)+in.co.zw+offsets[i];
    if(accepts(a,b,p) && accepts(b,c,p) && accepts(c,a,p)) { mask |= 1u<<i; }
  }
  return mask;
}
struct Fragment { @location(0) color:vec4f, @builtin(sample_mask) mask:u32 };
`;
export const QUAD_WGSL = COVERAGE_VERTEX + `
fn linear_to_srgb(c:vec3f)->vec3f {
  return select(1.055*pow(max(c,vec3f(0.)),vec3f(1./2.4))-.055,c*12.92,c<=vec3f(.0031308));
}
@fragment fn fs_main(in:VertexOut)->Fragment {
  let a=in.color.a;let rgb=select(in.color.rgb/max(a,.0001),vec3f(0.),a<=.0001);
  var out:Fragment;out.color=vec4f(linear_to_srgb(rgb)*a,a);out.mask=sample_mask(in);return out;
}`;
export const QUAD_LINEAR_WGSL = COVERAGE_VERTEX + `
@fragment fn fs_main(in:VertexOut)->Fragment {
  var out:Fragment;out.color=in.color;out.mask=sample_mask(in);return out;
}`;

export interface PipelineBundle {
  readonly pipeline: GPURenderPipeline;
  dispose(): void;
}

/**
 * One raster pipeline per blend mode.
 *
 * Premultiplied source-over is the blend state itself: `src=one`,
 * `dst=one-minus-src-alpha`. The other five modes cannot be expressed by
 * fixed-function blending — `overlay` and `difference` are not linear in the
 * destination at all — so they are **not** approximated here. A draw whose blend
 * mode is not `normal` is rejected by the executor with a diagnostic, because a
 * silently-normal-multiplied layer is exactly the kind of plausible-but-wrong
 * output the comparison suite exists to catch.
 *
 * Blend modes that *are* expressible for an opaque source-over composition
 * (multiply, screen) still need the backdrop's colour in the fragment shader,
 * which requires reading the target as a texture: a samplable copy of the canvas.
 * That is a Stage 5 refinement; until then the honest position is that blend modes
 * render on the CPU reference and are reported as unsupported on the GPU.
 */
export type RasterBlendSupport = 'normal';

export type PipelineOutcome =
  | { readonly ok: true; readonly bundle: PipelineBundle }
  | { readonly ok: false; readonly message: string };

/**
 * Create the Stage 2 raster pipeline.
 *
 * Blend state is premultiplied-alpha over: src + dst*(1-src.a). Combined with
 * premultiplied colours from the compiler, overlapping layers composite
 * correctly without a separate alpha stage.
 */
export function createRasterPipeline(
  device: GPUDevice,
  format: GPUTextureFormat,
  tracker: ResourceTracker,
  options: { readonly encode?: boolean; readonly sampleCount?: 1 | 4 } = {},
): PipelineOutcome {
  try {
    /**
     * Encode only when the destination is the canvas.
     *
     * The flag is derived from the target format by the executor: formats that
     * store sRGB-encoded bytes verbatim (`bgra8unorm`) need the shader to encode,
     * and `rgba16float` intermediates must not. It defaults to encoding so a
     * Stage 2 caller that knows only its canvas format keeps its behaviour.
     */
    const encode = options.encode ?? true;
    const code = encode ? QUAD_WGSL : QUAD_LINEAR_WGSL;
    const label = encode ? 'mf-raster-shader' : 'mf-raster-shader-linear';
    const module = device.createShaderModule({ code, label });
    const moduleRecord = tracker.track('shaderModule', label);

    const pipeline = device.createRenderPipeline({
      label: 'mf-raster-pipeline',
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vs_main',
        buffers: [{
          arrayStride: 56, // bbox position, color, triangle ABC and tile origin
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x2' },
            { shaderLocation: 1, offset: 8, format: 'float32x4' },
            { shaderLocation: 2, offset: 24, format: 'float32x4' },
            { shaderLocation: 3, offset: 40, format: 'float32x4' },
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
    const pipelineRecord = tracker.track('pipeline', 'mf-raster-pipeline');

    return {
      ok: true,
      bundle: {
        pipeline,
        dispose() {
          tracker.release(pipelineRecord);
          tracker.release(moduleRecord);
        },
      },
    };
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? cause.message : String(cause) };
  }
}

/* ------------------------------------------------------------------ *
 * Stage 4: fullscreen operation pipelines
 * ------------------------------------------------------------------ */

/**
 * A triangle that covers the whole viewport.
 *
 * Three vertices in clip space, generated in the vertex shader from
 * `vertex_index`. The fullscreen operations (mask, effect, composite) all need
 * one of these and nothing else, so they share the geometry and differ only in
 * their fragment shader and their uniform block.
 */
/** The shared fullscreen vertex stage, inlined into every shader module. */
const FULLSCREEN_VERTEX = /* wgsl */ `
@vertex
fn vs_fullscreen(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  // A single oversized triangle: cheaper and seam-free compared with two triangles.
  let x = f32((index << 1u) & 2u) * 2.0 - 1.0;
  let y = f32(index & 2u) * 2.0 - 1.0;
  return vec4f(x, y, 0.0, 1.0);
}
`;

/**
 * Mask evaluation.
 *
 * One shader with a shape selector rather than five shaders: the predicates are
 * short, they are the *same* predicates the CPU reference implements in
 * `@mf/ir/shapes`, and keeping them in one place makes the parity test a single
 * comparison rather than a matrix. The point coordinates arrive in a storage
 * buffer because a path can have an arbitrary number of them, and a uniform array
 * would need an arbitrary bound.
 */
export const MASK_WGSL = FULLSCREEN_VERTEX + /* wgsl */ `
struct MaskParams {
  // x: kind (0 rect, 1 ellipse, 2 polygon, 3 path, 4 line)
  // y: mode (0 add, 1 subtract, 2 intersect)
  // z: inverted (0/1)
  // w: feather
  shape: vec4f,
  // x,y: target size; z: path point count; w: 1 for a union (a non-first add mask, BUG-36)
  size: vec4f,
  // rect: x,y,w,h; ellipse: x,y,w,h; polygon: sides,radius,rotationDeg
  geom: vec4f,
  // column-major inverse transform: 2 columns + translation
  inv0: vec4f,
  inv1: vec4f,
  inv2: vec4f,
  // cornerRadius for a rect; closed flag for a path
  extra: vec4f,
  // Seed colour for a coverage fill (linear premultiplied) and a flag in .w.
  seed: vec4f,
};

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> p : MaskParams;
@group(0) @binding(2) var<storage, read> pts : array<vec2f>;
// The layer before any mask, read only for a union (size.w = 1). Otherwise the source is bound.
@group(0) @binding(3) var unmaskedTex: texture_2d<f32>;

/**
 * Path point count.
 *
 * Passed in the uniform rather than a separate storage buffer: the point array is
 * already bound, and a second binding for one integer would need its own buffer and
 * its own synchronisation. It lives in p.size.z, which the mask otherwise leaves
 * unused.
 */
fn point_count() -> u32 { return u32(p.size.z + 0.5); }

fn apply_inverse(pos: vec2f) -> vec2f {
  return vec2f(
    p.inv0.x * pos.x + p.inv1.x * pos.y + p.inv2.x,
    p.inv0.y * pos.x + p.inv1.y * pos.y + p.inv2.y,
  );
}

fn inside_rect(pt: vec2f) -> bool {
  let x0 = p.geom.x;
  let y0 = p.geom.y;
  let x1 = p.geom.x + p.geom.z;
  let y1 = p.geom.y + p.geom.w;
  if (pt.x < x0 || pt.x >= x1 || pt.y < y0 || pt.y >= y1) { return false; }
  let r = min(p.extra.x, min(abs(p.geom.z), abs(p.geom.w)) * 0.5);
  if (r <= 0.0) { return true; }
  let cx = clamp(pt.x, x0 + r, x1 - r);
  let cy = clamp(pt.y, y0 + r, y1 - r);
  if (cx == pt.x && cy == pt.y) { return true; }
  let d = pt - vec2f(cx, cy);
  return dot(d, d) <= r * r;
}

fn inside_ellipse(pt: vec2f) -> bool {
  let rx = p.geom.z * 0.5;
  let ry = p.geom.w * 0.5;
  if (rx == 0.0 || ry == 0.0) { return false; }
  let c = vec2f(p.geom.x + rx, p.geom.y + ry);
  let n = (pt - c) / vec2f(rx, ry);
  return dot(n, n) <= 1.000000001;
}

fn rot2(a: f32) -> mat2x2f {
  let c = cos(a);
  let s = sin(a);
  return mat2x2f(vec2f(c, s), vec2f(-s, c));
}

fn inside_polygon(pt: vec2f) -> bool {
  let sides = u32(p.geom.x);
  if (sides < 3u) { return false; }
  let radius = p.geom.y;
  let rot = radians(p.geom.z);
  // Ray intersections avoid atan2/cos phase cancellation at subpixel edges.
  var inside = false;
  let pi = 3.14159265358979;
  var previous = vec2f(radius*cos(f32(sides-1u)*2.0*pi/f32(sides)-pi*0.5+rot), radius*sin(f32(sides-1u)*2.0*pi/f32(sides)-pi*0.5+rot));
  for (var i=0u; i<sides; i++) {
    let angle = f32(i)*2.0*pi/f32(sides)-pi*0.5+rot;
    let current = radius*vec2f(cos(angle),sin(angle));
    if ((current.y > pt.y) != (previous.y > pt.y)) {
      let intersection = (previous.x-current.x)*(pt.y-current.y)/(previous.y-current.y)+current.x;
      if (pt.x < intersection) { inside = !inside; }
    }
    previous = current;
  }
  return inside;
}

fn distance_to_segment(pt: vec2f, a: vec2f, b: vec2f) -> f32 {
  let d = b - a;
  let len2 = dot(d, d);
  if (len2 <= 0.000000001) { return length(pt - a); }
  let t = clamp(dot(pt - a, d) / len2, 0.0, 1.0);
  return length(pt - (a + d * t));
}

fn inside_path(pt: vec2f) -> bool {
  let count = point_count();
  if (count < 3u) { return false; }
  // Even-odd ray cast, matching the CPU implementation for a closed path.
  var inside = false;
  var j = count - 1u;
  for (var i = 0u; i < count; i = i + 1u) {
    let a = pts[i];
    let b = pts[j];
    if ((a.y > pt.y) != (b.y > pt.y)) {
      let x = (b.x - a.x) * (pt.y - a.y) / (b.y - a.y) + a.x;
      if (pt.x < x) { inside = !inside; }
    }
    j = i;
  }
  return inside;
}

fn distance_path(pt: vec2f) -> f32 {
  var best = 1e30;
  let count = point_count();
  if (count < 2u) { return best; }
  for (var i = 1u; i < count; i = i + 1u) {
    best = min(best, distance_to_segment(pt, pts[i - 1u], pts[i]));
  }
  return best;
}

/** Signed distance to the shape outline: negative inside, matching @mf/ir/shapes. */
fn signed_distance(pt: vec2f) -> f32 {
  let kind = u32(p.shape.x + 0.5);
  if (kind == 2u) {
    let polygonInside = inside_polygon(pt);
    // Approximate distance to the nearest edge, using the same wedge as
    // inside_polygon so the sign and the magnitude agree with the containment test.
    // A polygon's exact distance field needs a distance-to-segment over every edge,
    // which the reference also approximates for feather; the approximation is
    // documented rather than silently differing between the two paths.
    let sides = u32(p.geom.x);
    if (sides < 3u) { return 1e30; }
    let half = 3.14159265358979 / f32(sides);
    let rot = radians(p.geom.z);
    var angle = atan2(pt.y, pt.x) - rot + 3.14159265358979 * 0.5 - half;
    angle = angle - half * 2.0 * floor((angle + half) / (half * 2.0));
    let signed = length(pt) * cos(angle) - p.geom.y * cos(half);
    return select(abs(signed), -abs(signed), polygonInside);
  }
  if (kind == 3u) {
    let d = distance_path(pt);
    return select(d, -d, inside_path(pt));
  }
  if (kind == 1u) {
    let rx = p.geom.z * 0.5;
    let ry = p.geom.w * 0.5;
    if (rx == 0.0 || ry == 0.0) { return 1e30; }
    let c = vec2f(p.geom.x + rx, p.geom.y + ry);
    let n = (pt - c) / vec2f(rx, ry);
    let scale = min(rx, ry);
    return (length(n) - 1.0) * scale;
  }
  // Rect: outside distance in both axes, inside distance to the nearest edge.
  let x0 = min(p.geom.x, p.geom.x + p.geom.z);
  let x1 = max(p.geom.x, p.geom.x + p.geom.z);
  let y0 = min(p.geom.y, p.geom.y + p.geom.w);
  let y1 = max(p.geom.y, p.geom.y + p.geom.w);
  let ox = max(max(x0 - pt.x, pt.x - x1), 0.0);
  let oy = max(max(y0 - pt.y, pt.y - y1), 0.0);
  if (ox > 0.0 || oy > 0.0) { return length(vec2f(ox, oy)); }
  return -min(min(pt.x - x0, x1 - pt.x), min(pt.y - y0, y1 - pt.y));
}

fn coverage(pt: vec2f) -> f32 {
  let kind = u32(p.shape.x + 0.5);
  let feather = p.shape.w;
  if (feather <= 0.0) {
    var ins = false;
    if (kind == 0u) { ins = inside_rect(pt); }
    else if (kind == 1u) { ins = inside_ellipse(pt); }
    else if (kind == 2u) { ins = inside_polygon(pt); }
    else { ins = inside_path(pt); }
    return select(0.0, 1.0, ins);
  }
  let d = signed_distance(pt);
  return clamp(0.5 - d / feather, 0.0, 1.0);
}

@fragment
fn fs_mask(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
  // Pixel centre, matching the CPU's (x + 0.5, y + 0.5).
  let px = vec2f(fragCoord.x, fragCoord.y);
  // Explicit analytic coverage: fragment-frequency discard does NOT antialias.
  let offsets = array<vec2f,4>(vec2f(0.375,0.125), vec2f(0.875,0.375), vec2f(0.125,0.625), vec2f(0.625,0.875));
  var m = 0.0;
  for (var i = 0u; i < 4u; i++) { m += coverage(apply_inverse(floor(px) + offsets[i])) * 0.25; }
  if (p.shape.z > 0.5) { m = 1.0 - m; }

  // A curved shape's fill has no triangle to rasterise, so it comes through this
  // pass instead: the source is empty and the fill colour is seeded here, then
  // multiplied by the shape's analytic coverage. That is the same
  // accumulate-then-apply-once order the reference renderer uses, and it is why a
  // rounded rectangle or an ellipse can agree with it exactly rather than within a
  // tessellation tolerance.
  let seeded = select(0.0, 1.0, p.seed.w > 0.0);
  let texel = textureLoad(srcTex, vec2i(px), 0) * (1.0 - seeded) + p.seed * seeded;
  let mode = u32(p.shape.y + 0.5);
  if (mode == 0u && p.size.w > 0.5) {
    // A non-first add is a union: coverage = min(1, coverage + m). The coverage so far is the
    // ratio of the masked alpha to the unmasked alpha (every channel was scaled by it alike).
    let o = textureLoad(unmaskedTex, vec2i(px), 0);
    var so_far = 0.0;
    if (o.a > 0.000001) { so_far = clamp(texel.a / o.a, 0.0, 1.0); }
    return o * min(1.0, so_far + m);
  }
  var factor = 1.0;
  if (mode == 0u) {
    // The first add: coverage starts at 0 (spec §3.1), so the layer is scaled by m.
    factor = m;
  } else if (mode == 1u) {
    factor = 1.0 - m;
  } else {
    factor = m;
  }
  return texel * factor;
}
`;

/** Which mode a mask pass applies, decided in TypeScript so the shader stays one path. */
export type MaskKernelMode = 'multiply';

/**
 * Effect shaders.
 *
 * `effects` covers the per-pixel colour operations (brightness/contrast,
 * hue/saturation, levels) in one shader selected by a mode uniform, and the
 * separable blur in two more. The colour maths mirrors `@mf/ir/blend` exactly,
 * including the linear-light requirement: no transfer function appears here, and
 * the parity tests compare against the CPU reference which imports that module.
 */
export const EFFECT_WGSL = FULLSCREEN_VERTEX + /* wgsl */ `
struct EffectParams {
  // x: mode (0 brightness/contrast, 1 hue/saturation, 2 levels, 3 glow bright pass,
  //    4 gradient ramp, 5 fill, 6 tint)
  // y: effect opacity — the result is mixed with the source by it; z,w unused
  head: vec4f,
  // brightness, contrast, hueDeg, saturation
  a: vec4f,
  // lightness, inLow, inHigh, gamma
  b: vec4f,
  // outLow, outHigh, glow threshold, ramp shape (0 linear, 1 radial)
  c: vec4f,
  // ramp start x, start y, end x, end y — composition pixels (R5.4)
  d: vec4f,
  // first colour: ramp start, fill colour, tint "map black to" — linear straight RGBA
  e: vec4f,
  // second colour: ramp end, tint "map white to"
  f: vec4f,
};

const LUMA = vec3f(0.2126, 0.7152, 0.0722);

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> p : EffectParams;

fn rgb_to_hsl(c: vec3f) -> vec3f {
  let mx = max(c.r, max(c.g, c.b));
  let mn = min(c.r, min(c.g, c.b));
  let l = (mx + mn) * 0.5;
  let d = mx - mn;
  if (d <= 0.000000000001) { return vec3f(0.0, 0.0, l); }
  var s = 0.0;
  if (l > 0.5) { s = d / max(0.000000000001, 2.0 - mx - mn); }
  else { s = d / max(0.000000000001, mx + mn); }
  var h = 0.0;
  if (mx == c.r) { h = (c.g - c.b) / d + select(0.0, 6.0, c.g < c.b); }
  else if (mx == c.g) { h = (c.b - c.r) / d + 2.0; }
  else { h = (c.r - c.g) / d + 4.0; }
  return vec3f(h / 6.0, s, l);
}

fn hue_to_rgb(n: f32, h: f32, s: f32, l: f32) -> f32 {
  let k = (n + h * 12.0) % 12.0;
  let a = s * min(l, 1.0 - l);
  // WGSL's min takes exactly two arguments; the CPU version nests them, so the
  // nesting is written out here rather than relying on an overload that does not
  // exist.
  let t = min(min(k - 3.0, 9.0 - k), 1.0);
  return l - a * max(-1.0, t);
}

fn hsl_to_rgb(hsl: vec3f) -> vec3f {
  let h = fract(hsl.x + 1.0);
  return vec3f(
    hue_to_rgb(0.0, h, hsl.y, hsl.z),
    hue_to_rgb(8.0, h, hsl.y, hsl.z),
    hue_to_rgb(4.0, h, hsl.y, hsl.z),
  );
}

@fragment
fn fs_effect(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
  let texel = textureLoad(srcTex, vec2i(vec2f(fragCoord.x, fragCoord.y)), 0);
  let a = texel.a;
  if (a <= 0.000000001) { return texel; }
  let straight = texel.rgb / a;
  let mode = u32(p.head.x + 0.5);
  let t = clamp(p.head.y, 0.0, 1.0);

  if (mode == 3u) {
    // Glow bright pass (spec §5.6): the premultiplied texel scaled by the luminance key. No mix:
    // the effect's opacity is applied by the combine on the vertical blur pass.
    let w = clamp((dot(LUMA, straight) - p.c.z) / max(0.0001, 1.0 - p.c.z), 0.0, 1.0);
    return texel * w;
  }
  if (mode == 4u) {
    // Gradient ramp (spec §5.6): a generator sampled at the pixel centre in composition pixels.
    let px = vec2f(floor(fragCoord.x) + 0.5, floor(fragCoord.y) + 0.5) - p.d.xy;
    let dir = p.d.zw - p.d.xy;
    let len2 = dot(dir, dir);
    var r = 0.0;
    if (len2 > 0.000000000001) {
      if (p.c.w >= 0.5) { r = clamp(sqrt(dot(px, px) / len2), 0.0, 1.0); }
      else { r = clamp(dot(px, dir) / len2, 0.0, 1.0); }
    }
    let ramp = mix(p.e, p.f, r);
    let ra = ramp.a * a;
    return mix(texel, vec4f(ramp.rgb * ra, ra), t);
  }

  var out = straight;
  if (mode == 5u) {
    out = mix(straight, p.e.rgb, clamp(p.e.a, 0.0, 1.0));
  } else if (mode == 6u) {
    let l = clamp(dot(LUMA, straight), 0.0, 1.0);
    out = mix(p.e.rgb, p.f.rgb, l);
  } else if (mode == 0u) {
    let brightness = clamp(p.a.x, -1.0, 1.0);
    let contrast = clamp(p.a.y, -1.0, 1.0);
    var k = 0.0;
    if (contrast >= 0.0) { k = (1.0 + contrast) / max(0.000001, 1.0 - contrast); }
    else { k = 1.0 + contrast; }
    out = (straight - vec3f(0.5)) * k + vec3f(0.5) + vec3f(brightness);
  } else if (mode == 1u) {
    let hsl = rgb_to_hsl(straight);
    let sat = clamp(hsl.y * (1.0 + clamp(p.a.w, -1.0, 1.0)), 0.0, 1.0);
    let light = clamp(hsl.z + clamp(p.b.x, -1.0, 1.0) * 0.5, 0.0, 1.0);
    out = hsl_to_rgb(vec3f(hsl.x + p.a.z / 360.0, sat, light));
  } else {
    let lo = clamp(p.b.y, 0.0, 1.0);
    let hi = clamp(p.b.z, 0.0, 1.0);
    let span = hi - lo;
    let g = max(0.001, p.b.w);
    let outLow = p.c.x;
    let outHigh = p.c.y;
    if (span <= 0.000000001) { out = vec3f(outLow); }
    else {
      let t = clamp((straight - vec3f(lo)) / span, vec3f(0.0), vec3f(1.0));
      out = vec3f(outLow) + (vec3f(outHigh) - vec3f(outLow)) * pow(t, vec3f(1.0 / g));
    }
  }
  // Effect mix (spec §5.1): out = mix(input, effected, opacity), premultiplied, as the reference's
  // \`mixWithOriginal\` does. Before R5 the opacity was packed into head.y and never read (BUG-33).
  return mix(texel, vec4f(out * a, a), t);
}
`;

/**
 * Track matte (R5.3, spec §3.2): the layer × the matte's alpha or premultiplied Rec. 709
 * luminance, or one minus either. Integer texel reads, as every fullscreen pass here.
 */
export const MATTE_WGSL = FULLSCREEN_VERTEX + /* wgsl */ `
struct MatteParams {
  // x: 0 alpha, 1 alpha-inverted, 2 luma, 3 luma-inverted; y,z,w unused
  mode: vec4f,
};

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> p : MatteParams;
@group(0) @binding(2) var matteTex: texture_2d<f32>;

@fragment
fn fs_matte(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
  let px = vec2i(vec2f(fragCoord.x, fragCoord.y));
  let texel = textureLoad(srcTex, px, 0);
  let m = textureLoad(matteTex, px, 0);
  let mode = u32(p.mode.x + 0.5);
  var v = m.a;
  if (mode >= 2u) { v = dot(vec3f(0.2126, 0.7152, 0.0722), m.rgb); }
  v = clamp(v, 0.0, 1.0);
  if (mode == 1u || mode == 3u) { v = 1.0 - v; }
  return texel * v;
}
`;

/**
 * Separable Gaussian / directional blur.
 *
 * The kernel arrives as a storage buffer of weights rather than being computed per
 * pixel: the CPU reference precomputes the same array with the same `exp`, so both
 * sides sum identical coefficients in an identical order. Computing `exp` per
 * fragment would be correct in principle and would make byte comparison
 * impossible in practice.
 */
export const BLUR_WGSL = FULLSCREEN_VERTEX + /* wgsl */ `
struct BlurParams {
  // x,y: texel step (1/w,0) or (0,1/h); z: radius; w: 1 = glow combine (R5.4), else 0
  step: vec4f,
  // x: sample count; y: effect opacity, applied against mixTex (1 on every pass but the last);
  // z: glow intensity
  counts: vec4f,
};

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> p : BlurParams;
@group(0) @binding(2) var<storage, read> weights : array<f32>;
// The effect's input, for the effect mix (BUG-33). The horizontal pass has already overwritten
// nothing, but the vertical pass reads the horizontal result, so the input arrives separately.
@group(0) @binding(3) var mixTex: texture_2d<f32>;

@fragment
fn fs_blur(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
  let dims = vec2i(textureDimensions(srcTex));
  let base = vec2i(vec2f(fragCoord.x, fragCoord.y));
  let count = i32(p.counts.x);
  let direction = vec2i(i32(p.step.x), i32(p.step.y));
  var acc = vec4f(0.0);
  for (var i = 0; i < count; i = i + 1) {
    let offset = i - (count - 1) / 2;
    let coord = base + direction * offset;
    // Clamped edge sampling, as specified: zero-padding would fade an object that
    // touches the frame edge and the author could not tell why.
    let clamped = clamp(coord, vec2i(0), dims - vec2i(1));
    acc = acc + textureLoad(srcTex, clamped, 0) * weights[i];
  }
  let t = clamp(p.counts.y, 0.0, 1.0);
  if (p.step.w >= 0.5) {
    // Glow combine (spec §5.6): the effect's input plus the blurred bright pass, clamped per
    // premultiplied channel, then the effect mix.
    let original = textureLoad(mixTex, base, 0);
    let glowed = min(original + acc * p.counts.z, vec4f(1.0));
    return mix(original, glowed, t);
  }
  if (t >= 1.0) { return acc; }
  return mix(textureLoad(mixTex, base, 0), acc, t);
}
`;

/**
 * Directional (motion) blur — one pass, sampling along an arbitrary direction.
 *
 * Distinct from `BLUR_WGSL`, which blurs along a single axis by whole texels and is
 * separable. A directional blur runs at an angle, spans a stated *length* rather than a
 * radius, and its samples are evenly spaced across that length. Sharing the separable
 * shader would have meant calling it twice with fractional steps, which is a different
 * operation — a cross blur, not a streak.
 *
 * The reference implementation (`directionalBlur` in `@mf/render-ref`) samples
 * `directionalBlurSamples(length)` times, evenly spaced from −length/2 to +length/2 and
 * **nearest** rather than interpolated, so the two agree exactly instead of within a
 * resampling tolerance. The centred span is what stops the layer sliding along its own
 * direction of travel.
 */
export const DIRECTIONAL_BLUR_WGSL = FULLSCREEN_VERTEX + /* wgsl */ `
struct DirectionalParams {
  // x,y: unit direction; z: distance between samples; w: half the length
  dir: vec4f,
  // x: sample count; y: effect opacity
  counts: vec4f,
};

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> p : DirectionalParams;

@fragment
fn fs_directional(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
  let dims = vec2i(textureDimensions(srcTex));
  /**
   * The pixel's **index**, not its centre (BUG-34). The reference samples \`round(x + dx · offset)\`
   * with integer \`x\`; starting from \`fragCoord\` (x + 0.5) moved every sample half a pixel along the
   * direction, and with a non-integer step that lands on the neighbouring texel.
   */
  let pixel = vec2i(vec2f(fragCoord.x, fragCoord.y));
  let base = vec2f(pixel);
  let count = max(1, i32(p.counts.x + 0.5));
  var acc = vec4f(0.0);
  for (var k = 0; k < count; k = k + 1) {
    // Centred offset, computed exactly as the reference does: k * step - length / 2.
    let offset = f32(k) * p.dir.z - p.dir.w;
    let sample = base + p.dir.xy * offset;
    // Math.round, i.e. floor(v + 0.5). WGSL's round() rounds halves to even, which differs on
    // every exact half (an axis-aligned blur with an integer step hits them constantly).
    let coord = clamp(vec2i(floor(sample + vec2f(0.5))), vec2i(0), dims - vec2i(1));
    acc = acc + textureLoad(srcTex, coord, 0);
  }
  let blurred = acc / f32(count);
  return mix(textureLoad(srcTex, pixel, 0), blurred, clamp(p.counts.y, 0.0, 1.0));
}
`;

/**
 * Drop shadow — the silhouette, offset, blurred, tinted, and composited underneath.
 *
 * Built from the source's **alpha**, not from a blurred copy of its colour: a shadow is
 * the shape's outline, so a green object must cast a grey one. The result is
 * `source over shadow`, premultiplied, which is what the reference's `applyDropShadow`
 * computes.
 *
 * The blur radius arrives as a pre-built gaussian kernel in the same storage buffer the
 * separable blur uses, so a shadow's softness and a layer blur's softness come from one
 * definition of "radius" rather than two that drift apart.
 */
export const DROP_SHADOW_WGSL = FULLSCREEN_VERTEX + /* wgsl */ `
struct ShadowParams {
  // x,y: offset in pixels; z: blur radius; w: shadow opacity
  shape: vec4f,
  // rgb: tint (linear premultiplied by nothing — straight), a: unused
  color: vec4f,
  // x: kernel sample count; y: effect opacity
  counts: vec4f,
};

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> p : ShadowParams;
@group(0) @binding(2) var<storage, read> weights : array<f32>;

/** Offset alpha lookup, clamped at the edges, matching shadowAlpha. */
fn shadow_at(pt: vec2i, dims: vec2i) -> f32 {
  let src = pt - vec2i(i32(round(p.shape.x)), i32(round(p.shape.y)));
  let clamped = clamp(src, vec2i(0), dims - vec2i(1));
  return textureLoad(srcTex, clamped, 0).a;
}

@fragment
fn fs_drop_shadow(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
  let dims = vec2i(textureDimensions(srcTex));
  let base = vec2i(vec2f(fragCoord.x, fragCoord.y));

  /**
   * The silhouette is the offset alpha; the blur then runs over it.
   *
   * A radius of zero skips the kernel entirely rather than running a one-tap kernel,
   * because a one-tap kernel and no kernel must produce the same picture and only one
   * of them costs a loop.
   */
  var silhouette = shadow_at(base, dims);
  if (p.shape.z > 0.0) {
    let count = max(1, i32(p.counts.x + 0.5));
    var acc = 0.0;
    for (var y = 0; y < count; y = y + 1) {
      let dy = y - (count - 1) / 2;
      for (var x = 0; x < count; x = x + 1) {
        let dx = x - (count - 1) / 2;
        acc = acc + shadow_at(base + vec2i(dx, dy), dims) * weights[x] * weights[y];
      }
    }
    silhouette = acc;
  }

  let shadowAlpha = clamp(silhouette, 0.0, 1.0) * clamp(p.shape.w, 0.0, 1.0);
  let shadowPremul = vec4f(p.color.rgb * shadowAlpha, shadowAlpha);

  let src = textureLoad(srcTex, clamp(base, vec2i(0), dims - vec2i(1)), 0);
  // Source over shadow, both premultiplied, then the effect mix with the source (BUG-33).
  return mix(src, src + shadowPremul * (1.0 - src.a), clamp(p.counts.y, 0.0, 1.0));
}
`;

/** Composite one target over another with a blend mode. */
export const COMPOSITE_WGSL = FULLSCREEN_VERTEX + /* wgsl */ `
struct CompositeParams {
  // x: blend mode index; y: opacity; z: 1 when the backdrop is a constant colour;
  // w: 1 when writing the (non-sRGB) canvas and the output transform must be applied
  head: vec4f,
  // x,y: where the source's top-left lands in the destination, in pixels;
  // z,w: source pixels per destination pixel (the sampling scale) in each axis
  place: vec4f,
  // Straight (un-premultiplied) backdrop colour used when head.z is 1
  uniform: vec4f,
};

@group(0) @binding(0) var dstTex: texture_2d<f32>;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> p : CompositeParams;

/**
 * Linear -> sRGB (IEC 61966-2-1).
 *
 * Needed only when this pass writes the canvas: the swap-chain texture is
 * bgra8unorm, which stores values verbatim with no automatic encoding, while
 * offscreen targets are rgba16float and hold linear values. Applying the transform
 * in one place — here, gated on the destination being the canvas — is what keeps the
 * once-only rule (colour spec §6) true across a multi-pass frame.
 */
fn linear_to_srgb3(c: vec3f) -> vec3f {
  let isLow = c <= vec3f(0.0031308);
  let low = c * 12.92;
  let high = 1.055 * pow(max(c, vec3f(0.0)), vec3f(1.0 / 2.4)) - 0.055;
  return select(high, low, isLow);
}

fn blend_channel(mode: u32, cb: f32, cs: f32) -> f32 {
  if (mode == 0u) { return cs; }                       // normal
  if (mode == 1u) { return cb * cs; }                  // multiply
  if (mode == 2u) { return cb + cs - cb * cs; }        // screen
  if (mode == 3u) { return cb + cs; }                  // add
  if (mode == 4u) { return abs(cb - cs); }             // difference
  if (cb <= 0.5) { return 2.0 * cb * cs; }             // overlay
  return 1.0 - 2.0 * (1.0 - cb) * (1.0 - cs);
}

@fragment
fn fs_composite(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
  let px = vec2f(fragCoord.x, fragCoord.y);

  /**
   * The backdrop is either the destination texture or a constant colour.
   *
   * A constant is needed for the closing composite, whose destination is the canvas
   * itself and therefore cannot also be sampled. Both paths premultiply the same
   * way, so the arithmetic downstream is identical.
   */
  var dst = textureLoad(dstTex, vec2i(px), 0);
  if (p.head.z > 0.5) {
    dst = vec4f(p.uniform.rgb * p.uniform.a, p.uniform.a);
  }

  /**
   * Where in the layer's own target this pixel samples from.
   *
   * place.zw is a scale, not a size: source pixels per destination pixel.
   *
   * The two are the same number only at 1:1, which is why this was invisible in the
   * preview and wrong in every other case. The scale is what lets one composition
   * fill a swap chain of a different size and what makes an offscreen target of a
   * different size sampleable, so it cannot be replaced by the source's dimensions.
   *
   * Treating it as a size is not a subtle error: at 1:1 the bounds test was
   * local.x < 1.0, so exactly one destination pixel read the source and every
   * other pixel returned the backdrop. The symptom is a frame that is one pixel of
   * content on a field of background, with no validation error anywhere, because
   * the shader is perfectly well formed — it is simply being asked the wrong
   * question. Pre-R.2 the uniforms carried the source size here; the uniform writer
   * now carries the scale, so the shader has to answer in those terms.
   */
  let local = (px - vec2f(p.place.x, p.place.y)) * vec2f(p.place.z, p.place.w);
  var src = vec4f(0.0);
  if (local.x >= 0.0 && local.y >= 0.0) {
    src = textureLoad(srcTex, vec2i(local), 0) * p.head.y;
  }
  if (src.a <= 0.000000001) { return dst; }

  let mode = u32(p.head.x + 0.5);
  let ab = dst.a;
  let sa = clamp(src.a, 0.0, 1.0);
  let cb = dst.rgb / max(ab, 0.000000001);
  let cs = src.rgb / max(sa, 0.000000001);

  var outRgb = vec3f(0.0);
  let ao = sa + ab * (1.0 - sa);
  if (ao > 0.000000001) {
    for (var i = 0; i < 3; i = i + 1) {
      let blended = blend_channel(mode, cb[i], cs[i]);
      let co = (1.0 - ab) * sa * cs[i] + sa * ab * blended + (1.0 - sa) * ab * cb[i];
      outRgb[i] = co;
    }
  }
  if (p.head.w > 0.5) {
    // Encode the un-premultiplied colour, then re-apply alpha, exactly as the raster
    // fragment shader does. Encoding the premultiplied value would brighten every
    // partially transparent edge.
    if (ao <= 0.000000001) { return vec4f(0.0, 0.0, 0.0, 0.0); }
    let straight = outRgb / ao;
    return vec4f(linear_to_srgb3(clamp(straight, vec3f(0.0), vec3f(1.0))) * ao, ao);
  }
  return vec4f(outRgb, ao);
}
`;

/** A pipeline that runs a fullscreen fragment shader. */
export interface FullscreenPipeline {
  readonly pipeline: GPURenderPipeline;
  readonly bindGroupLayout: GPUBindGroupLayout;
}

export type FullscreenOutcome =
  | { readonly ok: true; readonly value: FullscreenPipeline }
  | { readonly ok: false; readonly message: string };

/**
 * Create a fullscreen pipeline for the given shader and target format.
 *
 * Every Stage 4 operation uses the same vertex stage and blend state
 * (`none`, because these passes write a complete result rather than compositing
 * with hardware blending — the composite shader does the blending itself in linear
 * light, which the fixed-function blender cannot do correctly for the
 * non-separable modes).
 */
export function createFullscreenPipeline(
  device: GPUDevice,
  format: GPUTextureFormat,
  code: string,
  entryPoint: string,
  label: string,
  sampleCount: 1 | 4 = 1,
): FullscreenOutcome {
  try {
    const module = device.createShaderModule({ code, label: `${label}-module` });
    const pipeline = device.createRenderPipeline({
      label,
      layout: 'auto',
      vertex: { module, entryPoint: 'vs_fullscreen' },
      fragment: { module, entryPoint, targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
      multisample: { count: sampleCount },
    });
    // `layout: 'auto'` produces a bind group layout this pipeline accepts; fetching
    // it back keeps callers from having to guess the group index.
    const bindGroupLayout = pipeline.getBindGroupLayout(0);
    return { ok: true, value: { pipeline, bindGroupLayout } };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Storage buffers are needed by the mask (path points) and blur (kernel) shaders.
 *
 * Creating them needs an explicit bind group layout, which `layout: 'auto'` does
 * not give us. Rather than a second entry point that duplicates the pipeline code,
 * this variant declares its layout explicitly.
 */
export function createFullscreenPipelineWithStorage(
  device: GPUDevice,
  format: GPUTextureFormat,
  code: string,
  entryPoint: string,
  label: string,
): FullscreenOutcome {
  try {
    const module = device.createShaderModule({ code, label: `${label}-module` });
    const bindGroupLayout = device.createBindGroupLayout({
      label: `${label}-layout`,
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] });
    const pipeline = device.createRenderPipeline({
      label,
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs_fullscreen' },
      fragment: { module, entryPoint, targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    return { ok: true, value: { pipeline, bindGroupLayout } };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** Copy the existing resolved backdrop into every sample before a new raster batch. */
export const MSAA_SEED_WGSL = FULLSCREEN_VERTEX + `
@group(0) @binding(0) var source: texture_2d<f32>;
@fragment fn fs_seed(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return textureLoad(source, vec2i(p.xy), 0);
}
`;

/** Explicit arithmetic resolve avoids implementation-specific fixed-function UNORM averaging. */
export const MSAA_RESOLVE_WGSL = FULLSCREEN_VERTEX + `
@group(0) @binding(0) var source: texture_multisampled_2d<f32>;
fn decode(v:vec4f)->vec4f {
  let c=v.rgb/max(v.a,0.000001);
  let linear=select(pow((c+.055)/1.055,vec3f(2.4)),c/12.92,c<=vec3f(.04045));
  return vec4f(linear*v.a,v.a);
}
@fragment fn fs_resolve(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let xy=vec2i(p.xy);
  return (textureLoad(source,xy,0)+textureLoad(source,xy,1)+textureLoad(source,xy,2)+textureLoad(source,xy,3))*0.25;
}
@fragment fn fs_resolve_encoded(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let xy=vec2i(p.xy);
  let v=(decode(textureLoad(source,xy,0))+decode(textureLoad(source,xy,1))+decode(textureLoad(source,xy,2))+decode(textureLoad(source,xy,3)))*0.25;
  let c=v.rgb/max(v.a,.000001);
  let encoded=select(1.055*pow(max(c,vec3f(0.)),vec3f(1./2.4))-.055,c*12.92,c<=vec3f(.0031308));
  return vec4f(encoded*v.a,v.a);
}
`;
