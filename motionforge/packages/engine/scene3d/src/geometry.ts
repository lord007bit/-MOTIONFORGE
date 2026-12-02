/**
 * Primitive geometry construction.
 *
 * The only place in the codebase that constructs a `BufferGeometry`. Everything here is a pure
 * function of a cache key, which is what makes the geometry cache safe: the same key always
 * produces the same vertices, so a cache hit and a cache miss are indistinguishable in output.
 *
 * ## Origins and pivots
 *
 * Every primitive is built **centred on its own origin** — a box spans `-w/2..w/2`, a plane lies
 * in the XY plane centred at zero, a cylinder's axis is Y. That is three's convention and it is
 * kept deliberately: an author's expectation from every other 3D tool is that "position" means
 * the object's centre, and a pivot at the corner makes rotating a cube swing it around a distant
 * point. Where a different pivot is wanted it is expressed as a transform, not as a shifted
 * geometry — which keeps the geometry cache keyed by shape alone and not by placement.
 */
import {
  BoxGeometry,
  CapsuleGeometry,
  ConeGeometry,
  CylinderGeometry,
  PlaneGeometry,
  SphereGeometry,
  TorusGeometry,
  BufferAttribute,
  BufferGeometry as ThreeBufferGeometry,
  type BufferGeometry,
} from 'three';
import type { Scene3DModelMeshIr } from '@mf/ir';

/** Parameters a geometry can be built from. Mirrors `GeometryParameters` minus the non-numeric. */
export interface GeometrySpec {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly radius: number;
  readonly length: number;
  readonly tube: number;
  readonly segments: number;
  readonly heightSegments: number;
  readonly tubularSegments: number;
  readonly smooth: number;
}

export type PrimitiveName = 'box' | 'sphere' | 'plane' | 'cylinder' | 'cone' | 'torus' | 'capsule';

/**
 * Build one primitive.
 *
 * Segment counts are clamped here as well as at validation: validation guards the document,
 * this guards the call. A `segments` of 0 reaching `SphereGeometry` produces a geometry with no
 * triangles — a silently invisible object — and a huge one produces a hang. Neither should be
 * reachable, and cheap defence at the boundary costs nothing.
 */
export function buildGeometry(primitive: PrimitiveName, spec: GeometrySpec): BufferGeometry {
  const seg = clampInt(spec.segments, 3, 512);
  const heightSeg = clampInt(spec.heightSegments, 1, 512);
  const tubularSeg = clampInt(spec.tubularSegments, 3, 512);
  const width = positive(spec.width);
  const height = positive(spec.height);
  const depth = positive(spec.depth);
  const radius = positive(spec.radius);
  const length = positive(spec.length);
  const tube = positive(spec.tube);

  let geometry: BufferGeometry;
  switch (primitive) {
    case 'box':
      geometry = new BoxGeometry(width, height, depth, seg, heightSeg, seg);
      break;
    case 'sphere':
      geometry = new SphereGeometry(radius, seg, heightSeg);
      break;
    case 'plane':
      geometry = new PlaneGeometry(width, height, seg, heightSeg);
      break;
    case 'cylinder':
      // Open-ended only when the author explicitly wants a tube; caps are the sane default
      // because an uncapped cylinder looks broken from most angles.
      geometry = new CylinderGeometry(radius, radius, length, seg, heightSeg, false);
      break;
    case 'cone':
      geometry = new ConeGeometry(radius, length, seg, heightSeg, false);
      break;
    case 'torus':
      geometry = new TorusGeometry(radius, tube, heightSeg, tubularSeg);
      break;
    case 'capsule': {
      /**
       * `CapsuleGeometry(radius, length, capSegments, radialSegments)`.
       *
       * `length` is the *cylindrical* part only — the caps add `2 * radius` on top. That
       * surprises people (a capsule "1 unit long" with radius 0.5 is 2 units tall), so the
       * total height is what the UI reports even though the parameter is the straighter part.
       */
      geometry = new CapsuleGeometry(radius, length, clampInt(heightSeg, 1, 64), seg);
      break;
    }
  }

  /**
   * Smooth vs flat.
   *
   * `computeVertexNormals` on already-shared vertices gives smooth shading; clearing the normal
   * attribute and recomputing with `toNonIndexed` gives flat. Keeping the same geometry object
   * and flipping normals is what lets a single cached geometry serve both — the alternative
   * (two cache entries per shape) doubles memory for a cosmetic toggle.
   */
  if (spec.smooth === 0) {
    const flat = geometry.index ? geometry.toNonIndexed() : geometry;
    if (flat !== geometry) geometry.dispose();
    flat.computeVertexNormals();
    geometry = flat;
  }

  geometry.userData['mfPrimitive'] = primitive;
  return geometry;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function positive(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0.001;
}

/**
 * Approximate triangle count for a spec, without building the geometry.
 *
 * Used by the performance report and by the viewport's budget warning. Deliberately an
 * approximation: an exact count would mean building the geometry to count it, which is the cost
 * being estimated.
 */
export function estimateTriangles(primitive: PrimitiveName, spec: GeometrySpec): number {
  const seg = clampInt(spec.segments, 3, 512);
  const heightSeg = clampInt(spec.heightSegments, 1, 512);
  const tubular = clampInt(spec.tubularSegments, 3, 512);
  switch (primitive) {
    case 'box':
      return seg * heightSeg * 12;
    case 'sphere':
      return seg * heightSeg * 2;
    case 'plane':
      return seg * heightSeg * 2;
    case 'cylinder':
    case 'cone':
      return seg * (heightSeg + 2) * 2;
    case 'torus':
      return seg * tubular * 2;
    case 'capsule':
      return (seg * 2 + heightSeg) * 4;
  }
}

/**
 * Geometry for one mesh of an imported model (R6.5), from the reader's plain arrays.
 *
 * The arrays are used as the attribute storage directly (no copy): the parsed model is immutable
 * and shared, and the geometry cache — keyed by `<asset id>#<mesh index>`, content-addressed — holds
 * one geometry per mesh however many objects show the model.
 */
export function buildModelGeometry(mesh: Scene3DModelMeshIr): BufferGeometry {
  const geometry = new ThreeBufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(mesh.positions, 3));
  if (mesh.uvs) geometry.setAttribute('uv', new BufferAttribute(mesh.uvs, 2));
  if (mesh.indices) geometry.setIndex(new BufferAttribute(mesh.indices, 1));
  if (mesh.normals) geometry.setAttribute('normal', new BufferAttribute(mesh.normals, 3));
  else geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  geometry.userData['mfPrimitive'] = 'model';
  return geometry;
}
