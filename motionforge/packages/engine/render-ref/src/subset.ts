/**
 * The supported rendering subset of the CPU reference renderer.
 *
 * The reference deliberately covers a **stated subset** rather than pretending
 * to be complete. Anything outside it is recorded in
 * `RefImage.unsupported`, so a comparison test fails loudly instead of silently
 * comparing against a blank region.
 *
 * The subset is derived from what the Stage 2/3 IR can actually express, not
 * from features that might be added later. As the IR grows, this table and the
 * renderer grow together, and the golden suite only covers what is listed here
 * as supported.
 */

export interface SubsetEntry {
  /** IR feature name, matching the discriminated union in `@mf/ir`. */
  readonly feature: string;
  readonly supported: boolean;
  /** How the reference implements it, or why it is out of scope. */
  readonly detail: string;
}

export const REFERENCE_SUBSET: readonly SubsetEntry[] = [
  /* ---- Stage 4 additions ------------------------------------------- */
  {
    feature: 'shape (rect/ellipse/line/polygon/path)',
    supported: true,
    detail:
      'Fill coverage inverse-maps four canonical samples into local space; masks use the same four-sample contract. Stroke reference remains distance-based; the existing round-cap/triangle-stroke exclusion still applies.',
  },
  {
    feature: 'stroke',
    supported: true,
    detail: 'Solid linear colour, width in layer-local units, centred on the outline (half-width either side).',
  },
  {
    feature: 'masks (add/subtract/intersect, invert, feather)',
    supported: true,
    detail:
      'Coverage starts at 0 when the first mask is add and at 1 otherwise (spec §3.1, R5/BUG-36), and combines each mask in document order; applied once to all four premultiplied channels. Feather ramps linearly across the boundary with 0.5 on the edge. A line or open path is rejected at validation (no interior).',
  },
  {
    feature: 'blend modes (normal/multiply/screen/add/difference/overlay)',
    supported: true,
    detail:
      'W3C compositing formulation on un-premultiplied linear colour, delegated to @mf/ir/blend so the GPU mirror and the reference share one definition. add is unclamped in the intermediate and resolved at output.',
  },
  {
    feature: 'gaussian-blur',
    supported: true,
    detail: 'Separable two-pass Gaussian over premultiplied linear channels, sigma = radius/3, clamped edge sampling.',
  },
  {
    feature: 'directional-blur',
    supported: true,
    detail: 'Uniform-weight line integral along angleDeg, centred on the pixel, sample count a stated function of length.',
  },
  {
    feature: 'brightness-contrast / hue-saturation / levels',
    supported: true,
    detail: 'Colour operations on un-premultiplied linear colour; alpha untouched. No transfer function applied.',
  },
  {
    feature: 'drop-shadow',
    supported: true,
    detail: 'Silhouette taken from alpha, offset, optionally blurred, tinted, composited under the source.',
  },
  {
    feature: 'glow / gradient-ramp / fill / tint (R5.4)',
    supported: true,
    detail:
      'Spec §5.6. Glow: luminance-thresholded bright pass, the gaussian-blur kernel, added back clamped. Gradient ramp: a linear or radial generator in composition pixels and linear light, keeping the layer alpha. Fill and tint: colour operations on straight colour, alpha untouched.',
  },
  {
    feature: 'track mattes (R5.3)',
    supported: true,
    detail:
      'Spec §3.2. After the effect stack and before the composite, the layer is multiplied by the matte layer\'s alpha or premultiplied Rec. 709 luminance (or one minus either). The matte is rendered as a full layer into its own surface.',
  },
  {
    feature: 'groups (transform inheritance, opacity, masks, effects)',
    supported: true,
    detail:
      'Children rasterised into a transparent intermediate in composition space, then masked, effected, and composited once at the group\'s own opacity.',
  },
  {
    feature: 'nested compositions',
    supported: true,
    detail:
      'Evaluated into the tree by @mf/eval with frame mapping and cycle rejection; rasterised as a container. Depth bounded by COMPOSITION_LIMITS.maxNestingDepth.',
  },
  {
    feature: 'effect stack opacity mix and enable',
    supported: true,
    detail: 'A disabled or zero-opacity effect costs nothing; intermediate mix is per-channel linear.',
  },
  /* ---- Stage 2 features, unchanged --------------------------------- */

  {
    feature: 'solid-rect',
    supported: true,
    detail:
      'Axis-aligned rectangle in node-local space, transformed by its Mat3. Coverage is decided by inverse-mapping each pixel centre into local space and testing the half-open rect interval.',
  },
  {
    feature: 'transform (affine Mat3)',
    supported: true,
    detail:
      'Translate, rotate, scale and any affine composition. Degenerate transforms (|det| < 1e-12) cover no area and draw nothing, matching the GPU.',
  },
  {
    feature: 'opacity',
    supported: true,
    detail: 'Multiplied into the node alpha before premultiplication.',
  },
  {
    feature: 'solid paint',
    supported: true,
    detail: 'Constant linear premultiplied colour across the node.',
  },
  {
    feature: 'painter order',
    supported: true,
    detail: 'Nodes blend in array order; index 0 is furthest back. Later nodes paint over earlier ones.',
  },
  {
    feature: 'background clear',
    supported: true,
    detail: 'sRGB-encoded into the surface because the format stores values verbatim.',
  },
  {
    feature: 'alpha compositing',
    supported: true,
    detail:
      'Source-over with premultiplied source: dst = src + dst*(1-src.a). Encoding is applied to the un-premultiplied colour, then alpha is re-applied, matching the GPU fragment shader.',
  },
  {
    feature: 'antialiasing',
    supported: true,
    detail:
      'Four samples at (3/8,1/8), (7/8,3/8), (1/8,5/8), (5/8,7/8), with linear-light resolve. Composition comparisons can explicitly model IEEE binary16 attachment storage; the default numeric oracle remains Float64. No pixel tolerance increase.',
  },
  {
    feature: 'text, images, shapes, effects',
    supported: false,
    detail: 'Not expressible in the current IR. Out of scope until the IR gains the node type.',
  },
  {
    feature: 'blur / multi-pass effects',
    supported: false,
    detail: 'The IR declares a single raster pass. Out of scope.',
  },
  {
    feature: '3D',
    supported: false,
    detail: 'Stage 4+. Out of scope.',
  },
];

export const supportedFeatures = (): readonly string[] =>
  REFERENCE_SUBSET.filter((e) => e.supported).map((e) => e.feature);

export const unsupportedFeatures = (): readonly string[] =>
  REFERENCE_SUBSET.filter((e) => !e.supported).map((e) => e.feature);
