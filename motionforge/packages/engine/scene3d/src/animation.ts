/**
 * glTF animation, evaluated on the CPU (R8.8).
 *
 * ## A pose is a pure function
 *
 * `poseModel(model, { clip, time })` reads nothing but its arguments: no mixer, no clock, no state
 * carried from the previous frame. The evaluator turns the document and a frame into the clip and
 * the time (`Scene3DAnimationIr`), so the pose at frame *n* depends on the document alone. The
 * viewport, the 2D preview and the export renderer all reach the same function through the scene
 * graph adapter, which is why they agree frame for frame — and why scrubbing to frame 40 from 100
 * draws what playing up to 40 draws. three's `AnimationMixer` advances by elapsed time and is not
 * used (the rule in `@mf/eval`'s `scene3d.ts`).
 *
 * ## Why on the CPU
 *
 * Deforming here, in float64, then handing the adapter plain vertex arrays keeps one code path for
 * every renderer and lets the unit tests check the deformed vertices directly. The cost is bounded
 * by the caps in `MODEL_LIMITS` (joints per skin, morph targets per mesh) on top of the triangle cap.
 *
 * ## glTF semantics, followed exactly
 *
 * - Sampling (glTF 2.0 §3.11): before the first key the first value, after the last key the last;
 *   STEP holds a key until the next; LINEAR interpolates, rotations by spherical interpolation on
 *   the shorter arc; CUBICSPLINE is the Hermite spline with tangents scaled by the key interval,
 *   rotations normalised afterwards.
 * - Morph targets are applied before skinning: `v = base + Σ wᵢ · Δᵢ`.
 * - A skinned vertex is `Σ wⱼ · (world(jointⱼ) · inverseBind(jointⱼ)) · v`, in model space: the
 *   transform of the node holding the skinned mesh is ignored, as the specification requires.
 */
import type { Scene3DAnimationIr, Scene3DChannelIr, Scene3DModelIr } from '@mf/ir';

/** A mesh in its animated pose. */
export interface PosedMesh {
  /** Column-major 4×4 placing the mesh in model space (identity for a skinned mesh). */
  readonly matrix: readonly number[];
  /** Deformed positions, or `null` when the mesh is not deformed (its stored positions apply). */
  readonly positions: Float32Array | null;
  /**
   * Deformed normals; `null` when the mesh is not deformed, or when it has no stored normals (the
   * adapter then computes them from the deformed positions).
   */
  readonly normals: Float32Array | null;
}

export interface ModelPose {
  readonly meshes: readonly PosedMesh[];
}

/** The clip's length in seconds, or `null` when the model has no such clip. */
export function clipDuration(model: Scene3DModelIr | null | undefined, clip: number): number | null {
  const c = model?.rig?.clips[clip];
  return c ? c.duration : null;
}

/**
 * The value of one channel at `time` seconds, written into `out` (3, 4 or one per morph target).
 * Exported for the tests, which check each interpolation against hand-computed values.
 */
export function sampleChannel(channel: Scene3DChannelIr, time: number, out: number[]): number[] {
  const { times, values, interpolation, path } = channel;
  const keys = times.length;
  const cubic = interpolation === 'CUBICSPLINE';
  const n = keys === 0 ? 0 : values.length / (keys * (cubic ? 3 : 1));
  out.length = n;
  if (keys === 0 || n === 0) return out;
  // The value of key k (the middle of the three for a cubic spline).
  const valueAt = (k: number, i: number): number => values[(cubic ? 3 * k + 1 : k) * n + i]!;
  if (keys === 1 || time <= times[0]!) {
    for (let i = 0; i < n; i += 1) out[i] = valueAt(0, i);
    return out;
  }
  if (time >= times[keys - 1]!) {
    for (let i = 0; i < n; i += 1) out[i] = valueAt(keys - 1, i);
    return out;
  }
  // The last key at or before `time`.
  let lo = 0;
  let hi = keys - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! <= time) lo = mid;
    else hi = mid;
  }
  const k = lo;
  const t0 = times[k]!;
  const t1 = times[k + 1]!;
  const span = t1 - t0;
  const s = span > 0 ? (time - t0) / span : 0;

  if (interpolation === 'STEP') {
    for (let i = 0; i < n; i += 1) out[i] = valueAt(k, i);
    return out;
  }
  if (cubic) {
    const s2 = s * s;
    const s3 = s2 * s;
    const h00 = 2 * s3 - 3 * s2 + 1;
    const h10 = s3 - 2 * s2 + s;
    const h01 = -2 * s3 + 3 * s2;
    const h11 = s3 - s2;
    for (let i = 0; i < n; i += 1) {
      const v0 = values[(3 * k + 1) * n + i]!;
      const b0 = values[(3 * k + 2) * n + i]!; // out-tangent of key k
      const v1 = values[(3 * (k + 1) + 1) * n + i]!;
      const a1 = values[3 * (k + 1) * n + i]!; // in-tangent of key k + 1
      out[i] = h00 * v0 + h10 * span * b0 + h01 * v1 + h11 * span * a1;
    }
    if (path === 'rotation') normalise4(out);
    return out;
  }
  // LINEAR
  if (path === 'rotation') {
    slerp(
      [valueAt(k, 0), valueAt(k, 1), valueAt(k, 2), valueAt(k, 3)],
      [valueAt(k + 1, 0), valueAt(k + 1, 1), valueAt(k + 1, 2), valueAt(k + 1, 3)],
      s,
      out,
    );
    return out;
  }
  for (let i = 0; i < n; i += 1) out[i] = valueAt(k, i) * (1 - s) + valueAt(k + 1, i) * s;
  return out;
}

/**
 * The model's meshes posed by one clip at one time, or `null` when the model has no rig or no
 * such clip (the caller draws the stored meshes, exactly as a model without animation).
 */
export function poseModel(model: Scene3DModelIr, animation: Scene3DAnimationIr): ModelPose | null {
  const rig = model.rig;
  const clip = rig?.clips[animation.clip];
  if (!rig || !clip) return null;

  // ---- node transforms: the rest pose, overridden by the clip's channels ----------------------
  const count = rig.nodes.length;
  const t = rig.nodes.map((node) => [...node.translation]);
  const r = rig.nodes.map((node) => [...node.rotation]);
  const sc = rig.nodes.map((node) => [...node.scale]);
  const weights = new Map<number, number[]>();
  const value: number[] = [];
  for (const channel of clip.channels) {
    if (channel.node < 0 || channel.node >= count) continue;
    sampleChannel(channel, animation.time, value);
    if (channel.path === 'translation' && value.length === 3) t[channel.node] = [...value];
    else if (channel.path === 'rotation' && value.length === 4) r[channel.node] = [...value];
    else if (channel.path === 'scale' && value.length === 3) sc[channel.node] = [...value];
    else if (channel.path === 'weights') weights.set(channel.node, [...value]);
  }
  const world: Float64Array[] = [];
  for (let i = 0; i < count; i += 1) {
    const local = compose(t[i]!, r[i]!, sc[i]!);
    const parent = rig.nodes[i]!.parent;
    world.push(parent >= 0 && parent < i ? multiply(world[parent]!, local) : local);
  }

  // ---- skins: one matrix per joint ------------------------------------------------------------
  const jointMatrices = rig.skins.map((skin) =>
    skin.joints.map((node, j) => multiply(world[node] ?? IDENTITY, skin.inverseBindMatrices.subarray(j * 16, j * 16 + 16))),
  );

  // ---- meshes ---------------------------------------------------------------------------------
  const meshes = model.meshes.map((mesh, index): PosedMesh => {
    const info = rig.meshes[index];
    if (!info) return { matrix: Array.from(mesh.matrix), positions: null, normals: null };
    const w = weights.get(info.node) ?? info.morphWeights;
    const morphed = info.morphPositions.length > 0 && w.some((x) => x !== 0);
    const skinned = info.skin >= 0 && info.joints !== null && info.weights !== null && jointMatrices[info.skin] !== undefined;
    if (!morphed && !skinned) return { matrix: Array.from(world[info.node] ?? IDENTITY), positions: null, normals: null };

    const positions = new Float64Array(mesh.positions);
    const normals = mesh.normals ? new Float64Array(mesh.normals) : null;
    if (morphed) {
      for (const [target, deltas] of info.morphPositions.entries()) {
        const weight = w[target] ?? 0;
        if (weight === 0) continue;
        for (let i = 0; i < positions.length; i += 1) positions[i] = positions[i]! + weight * deltas[i]!;
        const normalDeltas = info.morphNormals?.[target];
        if (normals && normalDeltas) for (let i = 0; i < normals.length; i += 1) normals[i] = normals[i]! + weight * normalDeltas[i]!;
      }
    }
    if (!skinned) {
      return { matrix: Array.from(world[info.node] ?? IDENTITY), positions: Float32Array.from(positions), normals: normals ? normalised(normals) : null };
    }
    const joints = info.joints!;
    const vertexWeights = info.weights!;
    const matrices = jointMatrices[info.skin]!;
    const m = new Float64Array(16);
    for (let v = 0; v < positions.length / 3; v += 1) {
      m.fill(0);
      for (let k = 0; k < 4; k += 1) {
        const weight = vertexWeights[v * 4 + k]!;
        if (weight === 0) continue;
        const joint = matrices[joints[v * 4 + k]!];
        if (!joint) continue;
        for (let e = 0; e < 16; e += 1) m[e] = m[e]! + weight * joint[e]!;
      }
      const x = positions[v * 3]!;
      const y = positions[v * 3 + 1]!;
      const z = positions[v * 3 + 2]!;
      positions[v * 3] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
      positions[v * 3 + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
      positions[v * 3 + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
      if (normals) {
        const nx = normals[v * 3]!;
        const ny = normals[v * 3 + 1]!;
        const nz = normals[v * 3 + 2]!;
        normals[v * 3] = m[0]! * nx + m[4]! * ny + m[8]! * nz;
        normals[v * 3 + 1] = m[1]! * nx + m[5]! * ny + m[9]! * nz;
        normals[v * 3 + 2] = m[2]! * nx + m[6]! * ny + m[10]! * nz;
      }
    }
    return { matrix: Array.from(IDENTITY), positions: Float32Array.from(positions), normals: normals ? normalised(normals) : null };
  });
  return { meshes };
}

// ---- small linear algebra, column-major, float64 ----------------------------------------------

const IDENTITY = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** Translation · rotation · scale, as glTF composes a node's TRS. */
function compose(t: readonly number[], q: readonly number[], s: readonly number[]): Float64Array {
  const [x, y, z, w] = [q[0]!, q[1]!, q[2]!, q[3]!];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const [sx, sy, sz] = [s[0]!, s[1]!, s[2]!];
  return new Float64Array([
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    t[0]!, t[1]!, t[2]!, 1,
  ]);
}

function multiply(a: ArrayLike<number>, b: ArrayLike<number>): Float64Array {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) sum += a[k * 4 + row]! * b[col * 4 + k]!;
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

function normalise4(q: number[]): void {
  const length = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!);
  if (length > 0) for (let i = 0; i < 4; i += 1) q[i] = q[i]! / length;
}

/** Spherical interpolation on the shorter arc (glTF §3.11, "Interpolation"). */
function slerp(a: readonly number[], b: readonly number[], s: number, out: number[]): void {
  let dot = a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!;
  const sign = dot < 0 ? -1 : 1;
  dot *= sign;
  let wa: number;
  let wb: number;
  if (dot > 0.9995) {
    // Nearly the same rotation: interpolate linearly and normalise, as sin θ → 0.
    wa = 1 - s;
    wb = s;
  } else {
    const theta = Math.acos(dot);
    const sin = Math.sin(theta);
    wa = Math.sin((1 - s) * theta) / sin;
    wb = Math.sin(s * theta) / sin;
  }
  for (let i = 0; i < 4; i += 1) out[i] = wa * a[i]! + wb * sign * b[i]!;
  normalise4(out);
}

function normalised(normals: Float64Array): Float32Array {
  const out = new Float32Array(normals.length);
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i]!, normals[i + 1]!, normals[i + 2]!) || 1;
    out[i] = normals[i]! / length;
    out[i + 1] = normals[i + 1]! / length;
    out[i + 2] = normals[i + 2]! / length;
  }
  return out;
}
