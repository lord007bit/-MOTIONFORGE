/** Plain numeric geometry shared by evaluation, render and viewport overlays. */
export interface Vec2 { readonly x: number; readonly y: number; }
export interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number; }
export interface Mat3 {
  /** Column-major 3x3 for 2D affine transforms: [m00,m01,m02, m10,m11,m12, m20,m21,m22]. */
  readonly m: readonly [number, number, number, number, number, number, number, number, number];
}

export const IDENTITY_MAT3: Mat3 = Object.freeze({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1] as const });

/**
 * Build a 2D affine matrix from translate/scale/rotate, in that order
 * (translate * rotate * scale), which is the compositing convention.
 */
export function mat3FromTRS(tx: number, ty: number, sx: number, sy: number, rotationRad: number): Mat3 {
  const c = Math.cos(rotationRad);
  const s = Math.sin(rotationRad);
  // column-major
  return {
    m: [
      c * sx, s * sx, 0,
      -s * sy, c * sy, 0,
      tx, ty, 1,
    ] as const,
  };
}

export function applyMat3(m: Mat3, p: Vec2): Vec2 {
  const [a, b, , c, d, , e, f] = m.m;
  return { x: a * p.x + c * p.y + e, y: b * p.x + d * p.y + f };
}

export const rectContains = (r: Rect, p: Vec2): boolean =>
  p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;

/**
 * Multiply two affine `Mat3` values: `multiplyMat3(a, b)` applies `b` first, then `a`.
 *
 * Column-vector convention, matching `applyMat3`. Written out rather than
 * delegated to a library because the IR must stay dependency-free and because a
 * general 3×3 multiply invites someone to pass a projective matrix where an affine
 * one is required.
 */
export function multiplyMat3(a: Mat3, b: Mat3): Mat3 {
  const [a00, a01, a02, a10, a11, a12, a20, a21, a22] = a.m;
  const [b00, b01, b02, b10, b11, b12, b20, b21, b22] = b.m;
  return {
    m: [
      a00 * b00 + a10 * b01 + a20 * b02,
      a01 * b00 + a11 * b01 + a21 * b02,
      a02 * b00 + a12 * b01 + a22 * b02,
      a00 * b10 + a10 * b11 + a20 * b12,
      a01 * b10 + a11 * b11 + a21 * b12,
      a02 * b10 + a12 * b11 + a22 * b12,
      a00 * b20 + a10 * b21 + a20 * b22,
      a01 * b20 + a11 * b21 + a21 * b22,
      a02 * b20 + a12 * b21 + a22 * b22,
    ] as const,
  };
}

/**
 * Compose a chain of transforms, outermost first: `composeTransforms([g1, g2, self])`
 * equals `g1 · g2 · self`.
 *
 * The single place hierarchy is turned into one matrix. Evaluation and the
 * viewport gizmo both need it, and a second implementation would eventually place
 * a gizmo somewhere the renderer does not draw the layer.
 */
export function composeTransforms(chain: readonly Mat3[]): Mat3 {
  let out = IDENTITY_MAT3;
  for (const m of chain) out = multiplyMat3(out, m);
  return out;
}
