/**
 * The production particle kernel's layout (H-12 / R.3).
 *
 * H-12 existed because the only GPU kernel was a *fixture* that could integrate one directional
 * field. The risk in moving it into `@mf/gpu` is not the shader — it is the **mirror**: the kernel
 * spec, the packing function and the WGSL offsets have to agree field for field, and when they do not
 * the symptom is a particle system that renders plausible-but-wrong positions with no error anywhere.
 *
 * So the mirror is asserted directly here, without a GPU. A device is only needed for the parity
 * measurement, which is a separate spec because it needs SwiftShader and a compute pass.
 */
import { describe, expect, it } from 'vitest';
import {
  PARTICLE_COMPUTE_WGSL,
  PARTICLE_FIELD,
  PARTICLE_FIELD_INT,
  PARTICLE_FORCE_FIELD,
  PARTICLE_FORCE_STRIDE_FLOATS,
  PARTICLE_FORCE_STRIDE_INTS,
  PARTICLE_STRIDE_FLOATS,
  PARTICLE_STRIDE_INTS,
  PARTICLE_WORKGROUP_SIZE,
  packParticleBuffers,
  particleKernelSupported,
  particleComputeParity,
  runParticleStep,
  type ForceFieldLike,
  type ParticleStateLike,
} from '../../apps/motionforge/gpu-fixtures/particle-compute-experiment.js';
import { particleKernelSpec } from '@mf/sim';
import { DEFAULT_EMITTER, DEFAULT_SIMULATION } from '@mf/doc';

const state = (n: number): ParticleStateLike => {
  const f = () => new Float32Array(n);
  return {
    x: f(), y: f(), vx: f(), vy: f(), age: f(), life: f(), size: f(), rotation: f(), spin: f(), opacity: f(),
    cr: f(), cg: f(), cb: f(),
    ids: new Int32Array(n),
    alive: new Uint8Array(n),
  };
};

const field = (overrides: Partial<ForceFieldLike> = {}): ForceFieldLike => ({
  kind: 'gravity',
  enabled: true,
  strength: 100,
  directionDeg: 90,
  x: 0,
  y: 0,
  radius: 0,
  falloff: 1,
  frequency: 1,
  evolution: 0.5,
  seed: 7,
  linearDamping: 0.1,
  ...overrides,
});

describe('the kernel mirrors the spec', () => {
  it('declares the same field list as particleKernelSpec, in the same order', () => {
    /**
     * The spec is the single description of the layout; the shader and the packer are both derived
     * from it. Reading the spec's own declaration list and deriving the expected float/int split is
     * what keeps this test from becoming a third copy that agrees with neither.
     */
    const spec = particleKernelSpec({ capacity: 64 });
    const stateBuffer = spec.buffers.find((b) => b.name === 'state')!;
    const floatish = stateBuffer.fields.filter((f) => f.type === 'f32').map((f) => f.name);
    const intish = stateBuffer.fields.filter((f) => f.type !== 'f32').map((f) => f.name);

    const packerFloats = Object.entries(PARTICLE_FIELD)
      .sort((a, b) => a[1] - b[1])
      .map(([name]) => name);
    const packerInts = Object.entries(PARTICLE_FIELD_INT)
      .sort((a, b) => a[1] - b[1])
      .map(([name]) => name);

    expect(packerFloats).toEqual(floatish);
    expect(packerInts).toEqual(intish);
    expect(PARTICLE_STRIDE_FLOATS).toBe(floatish.length);
    expect(PARTICLE_STRIDE_INTS).toBe(intish.length);
  });

  it('declares the same force-field list as the spec, in the same order', () => {
    const spec = particleKernelSpec({ capacity: 64 });
    const forceBuffer = spec.buffers.find((b) => b.name === 'forces')!;
    // `kind` and `seed` are integers in the spec and live in the separate integer buffer, so the
    // expected float list is the spec's order with those two removed.
    const floatish = forceBuffer.fields
      .filter((f) => f.type === 'f32')
      .map((f) => f.name);
    const packerFloats = Object.entries(PARTICLE_FORCE_FIELD)
      .sort((a, b) => a[1] - b[1])
      .map(([name]) => name);
    expect(packerFloats).toEqual(floatish);
    expect(PARTICLE_FORCE_STRIDE_FLOATS).toBe(floatish.length);
    expect(PARTICLE_FORCE_STRIDE_INTS).toBe(2);
  });

  it('carries a turbulence evolution slot, which the spec needed and did not have', () => {
    /**
     * Without this slot a kernel written to the spec could not reproduce
     * `noise3(..., time × evolution)`, so turbulence would diverge from the reference on every
     * particle. The omission was invisible while the only kernel implemented one directional field.
     */
    const spec = particleKernelSpec({ capacity: 64 });
    const forceBuffer = spec.buffers.find((b) => b.name === 'forces')!;
    expect(forceBuffer.fields.map((f) => f.name)).toContain('evolution');
    expect(particleKernelSpec({ capacity: 64 }).buffers.find((b) => b.name === 'forces')!.fields.map((f) => f.name)).toContain('evolution');
  });

  it('uses the spec entry point and workgroup width', () => {
    const spec = particleKernelSpec({ capacity: 64 });
    expect(PARTICLE_COMPUTE_WGSL).toContain(`fn ${spec.entryPoint}`);
    expect(PARTICLE_WORKGROUP_SIZE).toBe(spec.dispatch.workgroupSize[0]);
    expect(PARTICLE_COMPUTE_WGSL).toContain(`@workgroup_size(${String(spec.dispatch.workgroupSize[0])}, 1, 1)`);
  });
});

describe('packing', () => {
  it('puts positions, velocities and age where the spec says they are', () => {
    const s = state(2);
    s.x[0] = 11;
    s.y[0] = 22;
    s.vx[0] = 3;
    s.vy[0] = 4;
    s.age[0] = 0.5;
    s.life[0] = 2;
    s.ids[0] = 42;
    s.alive[0] = 1;
    const packed = packParticleBuffers(s, [], 'numerical');
    const base = 0 * PARTICLE_STRIDE_FLOATS;
    expect(packed.stateFloats[base + PARTICLE_FIELD.x]).toBe(11);
    expect(packed.stateFloats[base + PARTICLE_FIELD.y]).toBe(22);
    expect(packed.stateFloats[base + PARTICLE_FIELD.vx]).toBe(3);
    expect(packed.stateFloats[base + PARTICLE_FIELD.vy]).toBe(4);
    expect(packed.stateFloats[base + PARTICLE_FIELD.age]).toBe(0.5);
    expect(packed.stateInts[base === 0 ? PARTICLE_FIELD_INT.id : 0]).toBe(42);
    expect(packed.stateInts[PARTICLE_FIELD_INT.alive]).toBe(1);
  });

  it('keeps ids exact, including negative ones', () => {
    /**
     * The first version of the kernel bit-cast ids through `f32`, which cannot represent every
     * 32-bit integer — an id above 2^24 would silently round. Integers get their own buffer so this
     * cannot happen, and this test pins that.
     */
    const s = state(3);
    s.ids[0] = -1;
    s.ids[1] = 16_777_217;
    s.ids[2] = 2_147_483_647;
    const packed = packParticleBuffers(s, [], 'numerical');
    expect(packed.stateInts[0 * PARTICLE_STRIDE_INTS + PARTICLE_FIELD_INT.id]).toBe(-1);
    expect(packed.stateInts[1 * PARTICLE_STRIDE_INTS + PARTICLE_FIELD_INT.id]).toBe(16_777_217);
    expect(packed.stateInts[2 * PARTICLE_STRIDE_INTS + PARTICLE_FIELD_INT.id]).toBe(2_147_483_647);
  });

  it('drops disabled fields and counts only the enabled ones', () => {
    const packed = packParticleBuffers(state(1), [field(), field({ enabled: false })], 'numerical');
    expect(packed.forceCount).toBe(1);
    expect(packed.forceFloats).toHaveLength(PARTICLE_FORCE_STRIDE_FLOATS);
  });

  it('packs direction as a cosine/sine pair', () => {
    const packed = packParticleBuffers(state(1), [field({ directionDeg: 90 })], 'numerical');
    expect(packed.forceFloats[PARTICLE_FORCE_FIELD.dirX]).toBeCloseTo(0, 6);
    expect(packed.forceFloats[PARTICLE_FORCE_FIELD.dirY]).toBeCloseTo(1, 6);
  });

  it('puts linearDamping in `extra` for drag and frequency for turbulence', () => {
    const drag = packParticleBuffers(state(1), [field({ kind: 'drag', linearDamping: 0.25 })], 'numerical');
    expect(drag.forceFloats[PARTICLE_FORCE_FIELD.extra]).toBeCloseTo(0.25, 9);
    const turbulence = packParticleBuffers(state(1), [field({ kind: 'turbulence', frequency: 3 })], 'numerical');
    expect(turbulence.forceFloats[PARTICLE_FORCE_FIELD.extra]).toBeCloseTo(3, 9);
  });

  it('sets the force flag only for the numerical model', () => {
    expect(packParticleBuffers(state(1), [], 'numerical').gravityScale).toBe(1);
    expect(packParticleBuffers(state(1), [], 'procedural').gravityScale).toBe(0);
    expect(packParticleBuffers(state(1), [], 'stylised').gravityScale).toBe(0);
  });

  it('packs a real default emitter without producing NaN', () => {
    /**
     * A NaN in the packed buffer poisons every later step for every particle that shares it — the
     * most expensive failure mode a particle system has. The defaults are the values a new layer
     * gets, so they are the ones most likely to be packed first.
     */
    const packed = packParticleBuffers(state(8), DEFAULT_SIMULATION.forces.length > 0 ? DEFAULT_SIMULATION.forces.map((f) => ({
      ...field(),
      kind: f.kind,
      strength: f.strength,
      directionDeg: f.directionDeg,
      x: f.x,
      y: f.y,
      radius: f.radius,
      falloff: f.falloff,
      frequency: f.frequency,
      evolution: f.evolution,
      seed: f.seed,
      linearDamping: f.linearDamping,
    })) : [], DEFAULT_EMITTER.model === 'numerical' ? 'numerical' : 'procedural');
    for (const value of packed.stateFloats) expect(Number.isFinite(value)).toBe(true);
    for (const value of packed.forceFloats) expect(Number.isFinite(value)).toBe(true);
  });
});

describe('capability check', () => {
  it('refuses a device whose workgroup width is too small, with a reason', () => {
    /**
     * Checking limits rather than assuming them means an unsupported device reports *why* instead of
     * producing a validation error on the first dispatch — which on some backends is silent.
     */
    const device = {
      limits: { maxComputeWorkgroupSizeX: 32, maxStorageBuffersPerShaderStage: 8 },
    } as unknown as GPUDevice;
    const supported = particleKernelSupported(device);
    expect(supported.ok).toBe(false);
    expect(supported.reason).toContain('workgroup');
  });

  it('refuses a device with too few storage buffers, with a reason', () => {
    const device = {
      limits: { maxComputeWorkgroupSizeX: 256, maxStorageBuffersPerShaderStage: 2 },
    } as unknown as GPUDevice;
    const supported = particleKernelSupported(device);
    expect(supported.ok).toBe(false);
    expect(supported.reason).toContain('storage buffers');
  });

  it('accepts a device that meets both limits', () => {
    const device = {
      limits: { maxComputeWorkgroupSizeX: 256, maxStorageBuffersPerShaderStage: 8 },
    } as unknown as GPUDevice;
    expect(particleKernelSupported(device).ok).toBe(true);
  });
});


describe('parity measurements cannot pass vacuously', () => {
  const live = () => { const s = state(2); s.alive.fill(1); s.ids.set([11, 12]); s.life.fill(10); return s; };
  it('rejects missing float records rather than comparing a prefix', () => {
    const s = live(); const p = packParticleBuffers(s, [], 'numerical');
    expect(() => particleComputeParity({ ...p, stateFloats: p.stateFloats.slice(13) }, s)).toThrow(/length/);
  });
  it('rejects missing integer records', () => {
    const s = live(); const p = packParticleBuffers(s, [], 'numerical');
    expect(() => particleComputeParity({ ...p, stateInts: p.stateInts.slice(2) }, s)).toThrow(/length/);
  });
  it('rejects a malformed CPU field', () => {
    const s = live(); const p = packParticleBuffers(s, [], 'numerical');
    expect(() => particleComputeParity(p, { ...s, vy: new Float32Array(1) })).toThrow(/length/);
  });
  it('rejects NaN instead of reporting a numeric success', () => {
    const s = live(); const p = packParticleBuffers(s, [], 'numerical'); p.stateFloats[0] = NaN;
    expect(() => particleComputeParity(p, s)).toThrow(/finite/);
  });
  it('rejects infinity in CPU state', () => {
    const s = live(); const p = packParticleBuffers(s, [], 'numerical'); s.vy[0] = Infinity;
    expect(() => particleComputeParity(p, s)).toThrow(/finite/);
  });
  it('rejects invalid alive flags', () => {
    const s = live(); const p = packParticleBuffers(s, [], 'numerical'); p.stateInts[1] = 2;
    expect(() => particleComputeParity(p, s)).toThrow(/alive/);
  });
  it('counts wrong identity even when positions agree', () => {
    const s = live(); const p = packParticleBuffers(s, [], 'numerical'); p.stateInts[0] = 99;
    expect(particleComputeParity(p, s)).toMatchObject({ identityMismatches: 1, compared: 1 });
  });
  it('reports no comparisons when all live flags disagree', () => {
    const s = live(); const p = packParticleBuffers(s, [], 'numerical'); p.stateInts[1] = 0; p.stateInts[3] = 0;
    expect(particleComputeParity(p, s)).toMatchObject({ aliveMismatches: 2, compared: 0 });
  });
  it('measures all live float channels, not merely positions', () => {
    const s = live(); const p = packParticleBuffers(s, [], 'numerical'); p.stateFloats[PARTICLE_FIELD.age] = 2;
    expect(particleComputeParity(p, s)).toMatchObject({ compared: 2, maxAbsDeltaX: 0, maxAbsDeltaByField: { age: 2 } });
  });
});


describe('dispatch preflight', () => {
  // No WebGPU calls are permitted for these requests; this fake has only limits.
  const device = { limits: { maxComputeWorkgroupSizeX: 256, maxComputeInvocationsPerWorkgroup: 256, maxStorageBuffersPerShaderStage: 8 } } as unknown as GPUDevice;
  it('returns zero capacity without making a dispatch or allocating buffers', async () => {
    const p = packParticleBuffers(state(0), [], 'numerical');
    const result = await runParticleStep(device, p, { dt: 1 / 60, timeSeconds: 0 });
    expect(result).toMatchObject({ ok: true, value: { capacity: 0, dispatchGroups: 0 } });
  });
  it('rejects malformed state lengths before touching the device', async () => {
    const p = packParticleBuffers(state(2), [], 'numerical');
    expect(await runParticleStep(device, { ...p, stateFloats: new Float32Array(1) }, { dt: 1 / 60, timeSeconds: 0 })).toMatchObject({ ok: false, message: expect.stringMatching(/length/) });
  });
  it('rejects more than the kernel capacity limit', async () => {
    const p = packParticleBuffers(state(1), [], 'numerical');
    expect(await runParticleStep(device, { ...p, capacity: 20_001 }, { dt: 1 / 60, timeSeconds: 0 })).toMatchObject({ ok: false, message: expect.stringMatching(/capacity/) });
  });
  it('rejects invalid step parameters', async () => {
    const p = packParticleBuffers(state(1), [], 'numerical');
    for (const dt of [NaN, Infinity, 0, -1, 2]) {
      expect(await runParticleStep(device, p, { dt, timeSeconds: 0 })).toMatchObject({ ok: false, message: expect.stringMatching(/step/) });
    }
  });
  it('rejects force-count/length mismatch', async () => {
    const p = packParticleBuffers(state(1), [field()], 'numerical');
    expect(await runParticleStep(device, { ...p, forceCount: 0 }, { dt: 1 / 60, timeSeconds: 0 })).toMatchObject({ ok: false, message: expect.stringMatching(/length/) });
  });
  it('rejects nonfinite packed values', async () => {
    const p = packParticleBuffers(state(1), [], 'numerical'); p.stateFloats[0] = NaN;
    expect(await runParticleStep(device, p, { dt: 1 / 60, timeSeconds: 0 })).toMatchObject({ ok: false, message: expect.stringMatching(/finite/) });
  });
});
