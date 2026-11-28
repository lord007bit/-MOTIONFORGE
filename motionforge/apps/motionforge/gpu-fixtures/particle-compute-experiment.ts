/**
 * H-12 experimental particle compute implementation — NOT wired into app evaluation.
 * GPU parity currently fails the required zero position tolerance. Do not enable this
 * path or claim acceleration until parity, lifecycle, emission and draw-budget tests pass.
 * CPU state uses Float32 stores but JS double intermediates; WGSL f32 arithmetic is
 * not operation-for-operation equivalent. The fixture measures that difference.
 */

/** Workgroup width. 64 is the portable default the kernel spec declares. */
export const PARTICLE_WORKGROUP_SIZE = 64;

/** Floats per particle: id and alive are integers and live in the separate `stateInts` buffer. */
export const PARTICLE_STRIDE_FLOATS = 13;
/** Integer elements per particle. */
export const PARTICLE_STRIDE_INTS = 2;

/**
 * Float field indices within one particle, in the spec's declaration order with the two integers
 * removed. `spec.ts` and this file must agree; a unit test checks the mirror field by field.
 */
export const PARTICLE_FIELD = Object.freeze({
  x: 0,
  y: 1,
  vx: 2,
  vy: 3,
  age: 4,
  life: 5,
  size: 6,
  rotation: 7,
  spin: 8,
  opacity: 9,
  cr: 10,
  cg: 11,
  cb: 12,
});

/** Integer field indices. */
export const PARTICLE_FIELD_INT = Object.freeze({ id: 0, alive: 1 });

/** Floats per force field, mirroring `particleKernelSpec`'s `forces` buffer minus `kind`/`seed`. */
export const PARTICLE_FORCE_STRIDE_FLOATS = 9;
/** Integers per force field: `kind` and `seed`. */
export const PARTICLE_FORCE_STRIDE_INTS = 2;

export const PARTICLE_FORCE_FIELD = Object.freeze({
  strength: 0,
  dirX: 1,
  dirY: 2,
  centreX: 3,
  centreY: 4,
  radius: 5,
  falloff: 6,
  extra: 7,
  evolution: 8,
});

export const PARTICLE_COMPUTE_WGSL = /* wgsl */ `
struct StepParams {
  // x: dt, y: timeSeconds, z: capacity, w: forceCount
  head: vec4f,
  // x: 1 when forces apply (numerical model), 0 for procedural/stylised
  flags: vec4f,
};

@group(0) @binding(0) var<storage, read_write> stateF: array<f32>;
@group(0) @binding(1) var<storage, read_write> stateI: array<i32>;
@group(0) @binding(2) var<storage, read> forceF: array<f32>;
@group(0) @binding(3) var<storage, read> forceI: array<i32>;
@group(0) @binding(4) var<uniform> p: StepParams;

const FSTRIDE: u32 = 13u;
const ISTRIDE: u32 = 2u;
const FFSTRIDE: u32 = 9u;
const FISTRIDE: u32 = 2u;

const F_X: u32 = 0u;
const F_Y: u32 = 1u;
const F_VX: u32 = 2u;
const F_VY: u32 = 3u;
const F_AGE: u32 = 4u;
const F_LIFE: u32 = 5u;
const F_ROT: u32 = 7u;
const F_SPIN: u32 = 8u;
const F_OPACITY: u32 = 9u;

const I_ID: u32 = 0u;
const I_ALIVE: u32 = 1u;

const FS_STRENGTH: u32 = 0u;
const FS_DIRX: u32 = 1u;
const FS_DIRY: u32 = 2u;
const FS_CX: u32 = 3u;
const FS_CY: u32 = 4u;
const FS_RADIUS: u32 = 5u;
const FS_FALLOFF: u32 = 6u;
const FS_EXTRA: u32 = 7u;
const FS_EVOLUTION: u32 = 8u;

const KIND_GRAVITY: i32 = 0;
const KIND_ATTRACT: i32 = 1;
const KIND_REPEL: i32 = 2;
const KIND_DRAG: i32 = 3;
const KIND_TURBULENCE: i32 = 4;
/** A disabled field is packed as kind 255, so the kernel skips it without a second flag. */
const KIND_DISABLED: i32 = 255;

/** 1 − (d/r)^falloff, with the reference's edge cases: no radius means no attenuation. */
fn falloff_at(dist: f32, radius: f32, falloff: f32) -> f32 {
  if (radius <= 0.0) { return 1.0; }
  if (dist >= radius) { return 0.0; }
  if (falloff <= 0.0) { return 1.0; }
  return max(0.0, 1.0 - pow(dist / radius, falloff));
}

/**
 * Value noise port; floating-point parity with @mf/sim is not yet established.
 *
 * The hash is the reference's, including its wrapping 32-bit multiplies — in WGSL those are plain
 * \`u32\` arithmetic. Reproducing the hash exactly rather than substituting a "nicer" noise is the
 * whole reason the reference chose value noise: it makes turbulence comparable rather than merely
 * plausible.
 */
fn hash_lattice(seed: u32, ix: i32, iy: i32, it: i32) -> f32 {
  var h: u32 = seed ^ (bitcast<u32>(ix) * 0x9e3779b9u);
  h = h ^ (bitcast<u32>(iy) * 0x85ebca6bu);
  h = h ^ (bitcast<u32>(it) * 0xc2b2ae35u);
  h = (h ^ (h >> 16u)) * 0x27d4eb2du;
  h = h ^ (h >> 15u);
  return f32(h) / 4294967296.0;
}

fn noise_smooth(t: f32) -> f32 {
  return t * t * (3.0 - 2.0 * t);
}

fn noise3(seed: u32, x: f32, y: f32, t: f32) -> f32 {
  let fx0 = floor(x);
  let fy0 = floor(y);
  let ft0 = floor(t);
  let ix = i32(fx0);
  let iy = i32(fy0);
  let it = i32(ft0);
  let fx = noise_smooth(x - fx0);
  let fy = noise_smooth(y - fy0);
  let ft = noise_smooth(t - ft0);
  let c000 = hash_lattice(seed, ix, iy, it);
  let c100 = hash_lattice(seed, ix + 1, iy, it);
  let c010 = hash_lattice(seed, ix, iy + 1, it);
  let c110 = hash_lattice(seed, ix + 1, iy + 1, it);
  let c001 = hash_lattice(seed, ix, iy, it + 1);
  let c101 = hash_lattice(seed, ix + 1, iy, it + 1);
  let c011 = hash_lattice(seed, ix, iy + 1, it + 1);
  let c111 = hash_lattice(seed, ix + 1, iy + 1, it + 1);
  let x00 = c000 + (c100 - c000) * fx;
  let x10 = c010 + (c110 - c010) * fx;
  let x01 = c001 + (c101 - c001) * fx;
  let x11 = c011 + (c111 - c011) * fx;
  let y0 = x00 + (x10 - x00) * fy;
  let y1 = x01 + (x11 - x01) * fy;
  return (y0 + (y1 - y0) * ft) * 2.0 - 1.0;
}

/**
 * Integrate one live particle by one fixed step.
 *
 * Force order is the reference's, and so is the accumulation into a single (ax, ay) pair *before*
 * the velocity update: stepping between fields would give a different answer whenever two fields are
 * active, which is exactly the kind of difference a parity test cannot excuse.
 */
@compute @workgroup_size(64, 1, 1)
fn particle_step(@builtin(global_invocation_id) gid: vec3<u32>) {
  let slot = gid.x;
  if (slot >= u32(p.head.z + 0.5)) { return; }
  let fb = slot * FSTRIDE;
  let ib = slot * ISTRIDE;
  if (stateI[ib + I_ALIVE] == 0) { return; }

  let dt = p.head.x;
  let tNow = p.head.y;
  let forceCount = u32(p.head.w + 0.5);

  var px = stateF[fb + F_X];
  var py = stateF[fb + F_Y];
  var vx = stateF[fb + F_VX];
  var vy = stateF[fb + F_VY];

  // Procedural and stylised models drift at their initial velocity and ignore forces. The flag is
  // computed by the caller from the emitter's model, so the rule lives in one place.
  if (p.flags.x > 0.5) {
    var ax = 0.0;
    var ay = 0.0;
    for (var i = 0u; i < forceCount; i = i + 1u) {
      let f0 = i * FFSTRIDE;
      let fi0 = i * FISTRIDE;
      let kind = forceI[fi0];
      if (kind == KIND_DISABLED) { continue; }
      let strength = forceF[f0 + FS_STRENGTH];
      let cx = forceF[f0 + FS_CX];
      let cy = forceF[f0 + FS_CY];
      let radius = forceF[f0 + FS_RADIUS];
      let falloff = forceF[f0 + FS_FALLOFF];
      let extra = forceF[f0 + FS_EXTRA];

      if (kind == KIND_GRAVITY) {
        let d = length(vec2f(px - cx, py - cy));
        let f = falloff_at(d, radius, falloff);
        if (f != 0.0) {
          ax = ax + forceF[f0 + FS_DIRX] * strength * f;
          ay = ay + forceF[f0 + FS_DIRY] * strength * f;
        }
      } else if (kind == KIND_ATTRACT || kind == KIND_REPEL) {
        let dx = cx - px;
        let dy = cy - py;
        let d = length(vec2f(dx, dy));
        // Exactly-at-the-centre gets no force rather than a NaN — the reference's guard, kept
        // because an attractor on the emitter origin hits it on the very first frame.
        if (d >= 1e-6) {
          let f = falloff_at(d, radius, falloff);
          if (f != 0.0) {
            let sign = select(-1.0, 1.0, kind == KIND_ATTRACT);
            ax = ax + (dx / d) * strength * f * sign;
            ay = ay + (dy / d) * strength * f * sign;
          }
        }
      } else if (kind == KIND_DRAG) {
        let d = length(vec2f(px - cx, py - cy));
        let f = falloff_at(d, radius, falloff);
        if (f != 0.0) {
          // \`extra\` is linearDamping for drag; the reference clamps it at zero.
          let k = max(0.0, extra) * f;
          ax = ax - vx * k;
          ay = ay - vy * k;
        }
      } else if (kind == KIND_TURBULENCE) {
        let d = length(vec2f(px - cx, py - cy));
        let f = falloff_at(d, radius, falloff);
        if (f != 0.0) {
          // \`extra\` is frequency for turbulence, and evolution scales time.
          let scale = extra / 100.0;
          let seed = bitcast<u32>(forceI[fi0 + 1]);
          let t = tNow * forceF[f0 + FS_EVOLUTION];
          // The second axis XORs the seed and offsets the coordinates, so the two samples are
          // decorrelated rather than a rotated copy of one noise field.
          let nx = noise3(seed, px * scale, py * scale, t);
          let ny = noise3(seed ^ 0x5bf03635u, px * scale + 31.7, py * scale - 17.3, t);
          let k = strength * f * 0.02;
          ax = ax + (nx * strength - vx) * k;
          ay = ay + (ny * strength - vy) * k;
        }
      }
    }
    // Symplectic Euler: velocity first, then position with the new velocity.
    vx = vx + ax * dt;
    vy = vy + ay * dt;
  }

  px = px + vx * dt;
  py = py + vy * dt;

  stateF[fb + F_VX] = vx;
  stateF[fb + F_VY] = vy;
  stateF[fb + F_X] = px;
  stateF[fb + F_Y] = py;
  stateF[fb + F_AGE] = stateF[fb + F_AGE] + dt;
  stateF[fb + F_ROT] = stateF[fb + F_ROT] + stateF[fb + F_SPIN] * dt;

  /**
   * Death is applied at the end of the particle's own integration.
   *
   * The reference sweeps deaths after the whole step so a slot freed this step cannot be refilled by
   * the same step's emission. Because this kernel performs no emission, per-particle application is
   * equivalent — and it is written here, beside the reason, so that the equivalence is not silently
   * broken the day emission moves to the GPU.
   */
  if (stateF[fb + F_AGE] >= stateF[fb + F_LIFE]) {
    stateI[ib + I_ALIVE] = 0;
    stateI[ib + I_ID] = -1;
    stateF[fb + F_OPACITY] = 0.0;
  }
}
`;

/**
 * Everything the kernel needs, packed for upload.
 *
 * Types are kept apart on purpose: `stateFloats`/`forceFloats` are `Float32Array` and
 * `stateInts`/`forceInts` are `Int32Array`, matching their WGSL declarations. A single interleaved
 * array would need a bit cast per integer per step, which is both slower and a way to lose an id.
 */
export interface PackedParticleBuffers {
  readonly stateFloats: Float32Array;
  readonly stateInts: Int32Array;
  readonly forceFloats: Float32Array;
  readonly forceInts: Int32Array;
  /** Live particle count when packed, for the caller's own bookkeeping. */
  readonly capacity: number;
  readonly forceCount: number;
  readonly gravityScale: number;
}

/** The particle state `@mf/sim` produces, described structurally so this module imports no engine. */
export interface ParticleStateLike {
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly age: Float32Array;
  readonly life: Float32Array;
  readonly size: Float32Array;
  readonly rotation: Float32Array;
  readonly spin: Float32Array;
  readonly opacity: Float32Array;
  readonly cr: Float32Array;
  readonly cg: Float32Array;
  readonly cb: Float32Array;
  readonly ids: Int32Array;
  readonly alive: Uint8Array;
}

/** The force fields, described structurally. Angles arrive as cosine/sine pairs. */
export interface ForceFieldLike {
  readonly kind: 'gravity' | 'directional' | 'attract' | 'repel' | 'drag' | 'turbulence';
  readonly enabled: boolean;
  readonly strength: number;
  readonly directionDeg: number;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly falloff: number;
  readonly frequency: number;
  readonly evolution: number;
  readonly seed: number;
  readonly linearDamping: number;
}

const KIND_INDEX: Readonly<Record<ForceFieldLike['kind'], number>> = Object.freeze({
  // Gravity and directional share one arithmetic branch in the reference; the distinct index is
  // kept so a reader of the packed buffer can still tell which the document asked for.
  gravity: 0,
  directional: 0,
  attract: 1,
  repel: 2,
  drag: 3,
  turbulence: 4,
});

const DEG_TO_RAD = Math.PI / 180;

/**
 * Pack a CPU state and its fields for one dispatch.
 *
 * Deliberately a pure function of its inputs: no device, no allocation beyond the output arrays. That
 * is what lets a unit test check the layout against the spec without a GPU, which is the only way
 * this mirror can be kept honest on a machine where the compute path may not be runnable.
 */
export function packParticleBuffers(
  state: ParticleStateLike,
  fields: readonly ForceFieldLike[],
  model: 'numerical' | 'procedural' | 'stylised',
): PackedParticleBuffers {
  const capacity = state.x.length;
  const stateFloats = new Float32Array(capacity * PARTICLE_STRIDE_FLOATS);
  const stateInts = new Int32Array(capacity * PARTICLE_STRIDE_INTS);

  for (let i = 0; i < capacity; i += 1) {
    const f = i * PARTICLE_STRIDE_FLOATS;
    stateFloats[f + PARTICLE_FIELD.x] = state.x[i] ?? 0;
    stateFloats[f + PARTICLE_FIELD.y] = state.y[i] ?? 0;
    stateFloats[f + PARTICLE_FIELD.vx] = state.vx[i] ?? 0;
    stateFloats[f + PARTICLE_FIELD.vy] = state.vy[i] ?? 0;
    stateFloats[f + PARTICLE_FIELD.age] = state.age[i] ?? 0;
    stateFloats[f + PARTICLE_FIELD.life] = state.life[i] ?? 0;
    stateFloats[f + PARTICLE_FIELD.size] = state.size[i] ?? 0;
    stateFloats[f + PARTICLE_FIELD.rotation] = state.rotation[i] ?? 0;
    stateFloats[f + PARTICLE_FIELD.spin] = state.spin[i] ?? 0;
    stateFloats[f + PARTICLE_FIELD.opacity] = state.opacity[i] ?? 0;
    stateFloats[f + PARTICLE_FIELD.cr] = state.cr[i] ?? 0;
    stateFloats[f + PARTICLE_FIELD.cg] = state.cg[i] ?? 0;
    stateFloats[f + PARTICLE_FIELD.cb] = state.cb[i] ?? 0;
    const ib = i * PARTICLE_STRIDE_INTS;
    stateInts[ib + PARTICLE_FIELD_INT.id] = state.ids[i] ?? -1;
    stateInts[ib + PARTICLE_FIELD_INT.alive] = state.alive[i] === 1 ? 1 : 0;
  }

  const enabled = fields.filter((field) => field.enabled);
  const forceFloats = new Float32Array(enabled.length * PARTICLE_FORCE_STRIDE_FLOATS);
  const forceInts = new Int32Array(enabled.length * PARTICLE_FORCE_STRIDE_INTS);
  enabled.forEach((field, index) => {
    const f = index * PARTICLE_FORCE_STRIDE_FLOATS;
    const rad = field.directionDeg * DEG_TO_RAD;
    forceFloats[f + PARTICLE_FORCE_FIELD.strength] = Number.isFinite(field.strength) ? Math.max(-200_000, Math.min(200_000, field.strength)) : 0;
    // Direction as a cosine/sine pair: the kernel would otherwise run two transcendentals per
    // particle per field, and the CPU already has the angle.
    forceFloats[f + PARTICLE_FORCE_FIELD.dirX] = Math.cos(rad);
    forceFloats[f + PARTICLE_FORCE_FIELD.dirY] = Math.sin(rad);
    forceFloats[f + PARTICLE_FORCE_FIELD.centreX] = field.x;
    forceFloats[f + PARTICLE_FORCE_FIELD.centreY] = field.y;
    forceFloats[f + PARTICLE_FORCE_FIELD.radius] = field.radius;
    forceFloats[f + PARTICLE_FORCE_FIELD.falloff] = field.falloff;
    // `extra` is kind-specific: drag reads linearDamping, turbulence reads frequency.
    forceFloats[f + PARTICLE_FORCE_FIELD.extra] =
      field.kind === 'drag' ? field.linearDamping : field.kind === 'turbulence' ? field.frequency : 0;
    forceFloats[f + PARTICLE_FORCE_FIELD.evolution] = field.evolution;
    const fi = index * PARTICLE_FORCE_STRIDE_INTS;
    forceInts[fi] = KIND_INDEX[field.kind];
    forceInts[fi + 1] = field.seed | 0;
  });

  return {
    stateFloats,
    stateInts,
    forceFloats,
    forceInts,
    capacity,
    forceCount: enabled.length,
    gravityScale: model === 'numerical' ? 1 : 0,
  };
}

/** What a dispatch produced. Numeric arrays only — no engine types, so no cycle. */
export interface ParticleComputeResult {
  readonly stateFloats: Float32Array;
  readonly stateInts: Int32Array;
  readonly capacity: number;
  readonly dispatchGroups: number;
  readonly ms: number;
}

/**
 * Run one fixed step on the GPU.
 *
 * The caller owns the state; this reads it, steps it, and hands back the result. Failures are
 * returned rather than thrown, because a compute path that cannot run must degrade to the CPU path
 * with a reason the diagnostics panel can show — not take the frame with it.
 */
export async function runParticleStep(
  device: GPUDevice,
  packed: PackedParticleBuffers,
  step: { readonly dt: number; readonly timeSeconds: number },
): Promise<{ readonly ok: true; readonly value: ParticleComputeResult } | { readonly ok: false; readonly message: string }> {
  const started = performance.now();
  const capacity = packed.capacity;
  if (!Number.isInteger(capacity) || capacity < 0 || capacity > 20_000) return { ok: false, message: 'Invalid particle capacity (0..20000)' };
  if (!Number.isFinite(step.dt) || step.dt < 1 / 480 || step.dt > 1 || !Number.isFinite(step.timeSeconds) || step.timeSeconds < 0) return { ok: false, message: 'Invalid particle step parameters' };
  if (!Number.isInteger(packed.forceCount) || packed.forceCount < 0 || packed.forceCount > 16) return { ok: false, message: 'Invalid force count (0..16)' };
  if (packed.stateFloats.length !== capacity * PARTICLE_STRIDE_FLOATS || packed.stateInts.length !== capacity * PARTICLE_STRIDE_INTS ||
      packed.forceFloats.length !== packed.forceCount * PARTICLE_FORCE_STRIDE_FLOATS || packed.forceInts.length !== packed.forceCount * PARTICLE_FORCE_STRIDE_INTS) {
    return { ok: false, message: 'Packed buffer length mismatch' };
  }
  if (![...packed.stateFloats, ...packed.forceFloats].every(Number.isFinite)) return { ok: false, message: 'Packed buffers must contain finite values' };
  if (packed.gravityScale !== 0 && packed.gravityScale !== 1) return { ok: false, message: 'Invalid force-enable flag' };
  for (let i = 0; i < capacity; i++) {
    const alive = packed.stateInts[i * PARTICLE_STRIDE_INTS + PARTICLE_FIELD_INT.alive];
    if (alive !== 0 && alive !== 1) return { ok: false, message: 'Invalid alive flag' };
  }
  if (capacity === 0) return { ok: true, value: { stateFloats: new Float32Array(0), stateInts: new Int32Array(0), capacity: 0, dispatchGroups: 0, ms: performance.now() - started } };
  const support = particleKernelSupported(device);
  if (!support.ok) return { ok: false, message: support.reason ?? 'Unsupported particle kernel' };
  const invocationCount = capacity;

  const buffers: GPUBuffer[] = [];
  let scopeOpen = true;
  const createBuffer = (descriptor: GPUBufferDescriptor): GPUBuffer => {
    const buffer = device.createBuffer(descriptor);
    buffers.push(buffer);
    return buffer;
  };
  device.pushErrorScope('validation');
  try {
    const module = device.createShaderModule({ code: PARTICLE_COMPUTE_WGSL, label: 'mf-particle-compute' });
    const info = await module.getCompilationInfo();
    const fatal = info.messages.filter((m) => m.type === 'error');
    if (fatal.length > 0) {
      return { ok: false, message: `Particle kernel failed to compile: ${fatal.map((m) => m.message).join('; ')}` };
    }

    const layout = device.createBindGroupLayout({
      label: 'mf-particle-layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ],
    });
    const pipeline = device.createComputePipeline({
      label: 'mf-particle-step',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module, entryPoint: 'particle_step' },
    });

    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    const stateF = createBuffer({ size: Math.max(16, packed.stateFloats.byteLength), usage, label: 'mf-particle-stateF' });
    const stateI = createBuffer({ size: Math.max(16, packed.stateInts.byteLength), usage, label: 'mf-particle-stateI' });
    const forceF = createBuffer({ size: Math.max(16, packed.forceFloats.byteLength), usage, label: 'mf-particle-forceF' });
    const forceI = createBuffer({ size: Math.max(16, packed.forceInts.byteLength), usage, label: 'mf-particle-forceI' });
    const uniform = createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      label: 'mf-particle-uniforms',
    });

    device.queue.writeBuffer(stateF, 0, packed.stateFloats);
    device.queue.writeBuffer(stateI, 0, packed.stateInts);
    device.queue.writeBuffer(forceF, 0, packed.forceFloats);
    device.queue.writeBuffer(forceI, 0, packed.forceInts);
    device.queue.writeBuffer(
      uniform,
      0,
      new Float32Array([step.dt, step.timeSeconds, capacity, packed.forceCount, packed.gravityScale, 0, 0, 0]),
    );

    const bindGroup = device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: stateF } },
        { binding: 1, resource: { buffer: stateI } },
        { binding: 2, resource: { buffer: forceF } },
        { binding: 3, resource: { buffer: forceI } },
        { binding: 4, resource: { buffer: uniform } },
      ],
    });

    const dispatchGroups = Math.ceil(invocationCount / PARTICLE_WORKGROUP_SIZE);
    const encoder = device.createCommandEncoder({ label: 'mf-particle-encoder' });
    const pass = encoder.beginComputePass({ label: 'mf-particle-pass' });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(dispatchGroups, 1, 1);
    pass.end();

    const readF = createBuffer({
      size: stateF.size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      label: 'mf-particle-readF',
    });
    const readI = createBuffer({
      size: stateI.size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      label: 'mf-particle-readI',
    });
    encoder.copyBufferToBuffer(stateF, 0, readF, 0, stateF.size);
    encoder.copyBufferToBuffer(stateI, 0, readI, 0, stateI.size);
    device.queue.submit([encoder.finish()]);

    await readF.mapAsync(GPUMapMode.READ);
    await readI.mapAsync(GPUMapMode.READ);
    const stateFloats = new Float32Array(readF.getMappedRange().slice(0, packed.stateFloats.byteLength));
    const stateInts = new Int32Array(readI.getMappedRange().slice(0, packed.stateInts.byteLength));
    readF.unmap();
    readI.unmap();


    scopeOpen = false;
    const scopeError = await device.popErrorScope();
    if (scopeError) return { ok: false, message: `Particle dispatch was invalid: ${scopeError.message}` };
    return {
      ok: true,
      value: { stateFloats, stateInts, capacity, dispatchGroups, ms: performance.now() - started },
    };
  } catch (cause) {
    const scopeError = scopeOpen ? await device.popErrorScope().catch(() => null) : null;
    scopeOpen = false;
    const detail = cause instanceof Error ? cause.message : String(cause);
    return { ok: false, message: `Particle dispatch failed: ${detail}${scopeError ? ` (${scopeError.message})` : ''}` };
  } finally {
    for (const buffer of buffers) buffer.destroy();
    if (scopeOpen) await device.popErrorScope().catch(() => null);
  }
}

/**
 * Compare a GPU result against the CPU's own state after the same number of steps.
 *
 * Returned as measurements rather than as a boolean, so a report can state the numbers the
 * tolerances in `parity.ts` are derived from. Position is expected to agree **exactly**; velocity
 * is expected to drift by the documented `√n` amount.
 */
export function particleComputeParity(
  gpu: { readonly stateFloats: Float32Array; readonly stateInts: Int32Array },
  cpu: ParticleStateLike,
) {
  const capacity = cpu.x.length;
  const keys = Object.keys(PARTICLE_FIELD) as (keyof typeof PARTICLE_FIELD)[];
  for (const key of [...keys, 'ids', 'alive'] as const) {
    if (cpu[key].length !== capacity) throw new Error(`CPU ${key} length differs from capacity`);
  }
  if (gpu.stateFloats.length !== capacity * PARTICLE_STRIDE_FLOATS ||
      gpu.stateInts.length !== capacity * PARTICLE_STRIDE_INTS) {
    throw new Error('GPU buffer length differs from CPU capacity');
  }
  const maxAbsDeltaByField = Object.fromEntries(keys.map((key) => [key, 0])) as Record<keyof typeof PARTICLE_FIELD, number>;
  let aliveMismatches = 0;
  let identityMismatches = 0;
  let compared = 0;
  for (let i = 0; i < capacity; i++) {
    const f = i * PARTICLE_STRIDE_FLOATS;
    const ib = i * PARTICLE_STRIDE_INTS;
    const ca = cpu.alive[i]!;
    const ga = gpu.stateInts[ib + PARTICLE_FIELD_INT.alive]!;
    if ((ca !== 0 && ca !== 1) || (ga !== 0 && ga !== 1)) throw new Error(`Invalid alive flag at slot ${i}`);
    for (const key of keys) {
      if (!Number.isFinite(cpu[key][i]) || !Number.isFinite(gpu.stateFloats[f + PARTICLE_FIELD[key]])) {
        throw new Error(`Non-finite ${key} at slot ${i}`);
      }
    }
    if (ca !== ga) { aliveMismatches++; continue; }
    // Dead slots contain stale positions; they are not evidence of live-state parity.
    if (ca === 0) continue;
    if (cpu.ids[i] !== gpu.stateInts[ib + PARTICLE_FIELD_INT.id]) { identityMismatches++; continue; }
    compared++;
    for (const key of keys) {
      maxAbsDeltaByField[key] = Math.max(maxAbsDeltaByField[key], Math.abs(gpu.stateFloats[f + PARTICLE_FIELD[key]]! - cpu[key][i]!));
    }
  }
  return { maxAbsDeltaX: maxAbsDeltaByField.x, maxAbsDeltaY: maxAbsDeltaByField.y,
    maxAbsDeltaVx: maxAbsDeltaByField.vx, maxAbsDeltaVy: maxAbsDeltaByField.vy,
    maxAbsDeltaByField, compared, aliveMismatches, identityMismatches, capacity };
}

/**
 * Does this device support the kernel?
 *
 * The spec declares `requires: { maxWorkgroupSizeX: 256, maxStorageBuffers: 8 }`. Checking them
 * rather than assuming means a device that cannot run the kernel reports why, instead of producing
 * a validation error on the first dispatch — which on some backends is silent.
 */
export function particleKernelSupported(device: GPUDevice): { readonly ok: boolean; readonly reason?: string } {
  const maxWorkgroup = device.limits.maxComputeWorkgroupSizeX;
  if (maxWorkgroup < PARTICLE_WORKGROUP_SIZE) {
    return { ok: false, reason: `This GPU's maximum workgroup width is ${String(maxWorkgroup)}, below the ${String(PARTICLE_WORKGROUP_SIZE)} the particle kernel requires.` };
  }
  const storagePerStage = device.limits.maxStorageBuffersPerShaderStage;
  // Four storage buffers: stateF, stateI, forceF, forceI.
  if (storagePerStage < 4) {
    return { ok: false, reason: `This GPU allows ${String(storagePerStage)} storage buffers per stage; the particle kernel needs 4.` };
  }
  return { ok: true };
}
