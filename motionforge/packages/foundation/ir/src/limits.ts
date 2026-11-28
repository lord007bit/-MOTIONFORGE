/** Hard limits the render IR contract guarantees to downstream stages. */
export const IR_LIMITS = Object.freeze({
  /** Largest composition edge the Stage 2 renderer accepts (matches WebGPU baseline maxTextureDimension2D). */
  maxDimension: 8192,
  /** Maximum draw nodes per frame accepted by the Stage 2 compiler. */
  maxNodes: 4096,
  /**
   * Largest pixel count a single imported image may decode to (Stage 5).
   *
   * 40 MP is the point where a 4-byte-per-pixel RGBA copy alone is 160 MB, and two
   * copies exist at once while an upload is in flight. The limit is stated in
   * *pixels* rather than bytes because it is the pixel count the author can see and
   * compare against their source file; the byte consequence is derived from it.
   */
  maxImagePixels: 40_000_000,
});

/**
 * Stage 4 limits. Added rather than merged into the object above so a reader can
 * see which guarantees arrived when, and so a v1 consumer reading `IR_LIMITS`
 * is unaffected by their presence.
 */
export const COMPOSITION_LIMITS = Object.freeze({
  /**
   * Maximum depth of nested composition evaluation.
   *
   * Not a performance heuristic: it is the bound that makes "unbounded recursive
   * evaluation" impossible even if cycle detection were to miss a case (for
   * example a self-reference introduced by a corrupt document that bypassed
   * validation). Both a cycle and a depth overflow are typed errors naming the
   * path, never a stack overflow.
   */
  maxNestingDepth: 8,
  /** Maximum groups/layers in one composition. */
  maxLayers: 2048,
  /** Maximum masks on one layer. */
  maxMasks: 12,
  /** Maximum effects in one stack. */
  maxEffects: 24,
  /** Largest blur radius, in pixels, the reference will evaluate. */
  maxBlurRadius: 200,
});
