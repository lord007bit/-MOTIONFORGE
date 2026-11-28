import { createGpuDevice } from '@mf/gpu';
import { packParticleBuffers, particleComputeParity, particleKernelSupported, runParticleStep, PARTICLE_FIELD, PARTICLE_STRIDE_FLOATS } from './particle-compute-experiment.js';
import { createParticleState, simulateParticles } from '@mf/sim';
import { DEFAULT_EMITTER, DEFAULT_SIMULATION } from '@mf/doc';
import { particleBudget } from '@mf/ir';
import type { ForceField } from '@mf/doc';

type Scenario = 'gravity' | 'attract' | 'drag' | 'turbulence' | 'procedural';
const capacity = 256;
const base: ForceField = { id: 'f', kind: 'gravity', enabled: true, strength: 300, directionDeg: 90, x: 0, y: 0, radius: 0, falloff: 1, frequency: 1, evolution: 0.5, seed: 1, linearDamping: 0 };
async function run(scenario: Scenario, steps: number) {
  const owner = createGpuDevice();
  const caps = await owner.initialise();
  try {
    if (!owner.native) throw new Error(caps.unavailableReason ?? 'No GPU');
    const emitter = { ...DEFAULT_EMITTER, model: scenario === 'procedural' ? 'procedural' as const : 'numerical' as const, rate: 0, burst: capacity, capacity, speed: 40, spreadDeg: 30, lifetimeMin: 600, lifetimeMax: 600 };
    const force: ForceField = scenario === 'attract' ? { ...base, kind: 'attract', x: 140, y: 100, strength: 800 } : scenario === 'drag' ? { ...base, kind: 'drag', linearDamping: 1.5 } : scenario === 'turbulence' ? { ...base, kind: 'turbulence', strength: 600, frequency: 2, radius: 400 } : base;
    const simulation = { ...DEFAULT_SIMULATION, stepSeconds: 1 / 60, forces: [force] };
    const simulate = (frame: number) => simulateParticles({ emitter, simulation, frame, fpsNumerator: 60, fpsDenominator: 1, reuse: createParticleState(capacity) });
    const current = simulate(0).state;
    const reference = simulate(steps).state;
    let dispatchGroups = 0;
    for (let s = 0; s < steps; s++) {
      const result = await runParticleStep(owner.native, packParticleBuffers(current, [force], emitter.model), { dt: simulation.stepSeconds, timeSeconds: s * simulation.stepSeconds });
      if (!result.ok) throw new Error(result.message);
      dispatchGroups = result.value.dispatchGroups;
      for (let i = 0; i < capacity; i++) {
        for (const key of Object.keys(PARTICLE_FIELD) as (keyof typeof PARTICLE_FIELD)[]) current[key][i] = result.value.stateFloats[i * PARTICLE_STRIDE_FLOATS + PARTICLE_FIELD[key]]!;
        current.ids[i] = result.value.stateInts[i * 2]!;
        current.alive[i] = result.value.stateInts[i * 2 + 1]!;
      }
    }
    const packed = packParticleBuffers(current, [force], emitter.model);
    return { ok: true, message: '', ...particleComputeParity(packed, reference), dispatchGroups };
  } finally { owner.destroy(); }
}
async function capability() {
  const owner = createGpuDevice();
  await owner.initialise();
  try {
    if (!owner.native) throw new Error('No GPU');
    const result = particleKernelSupported(owner.native);
    return { ok: result.ok, message: result.reason ?? '', maxWorkgroupSizeX: owner.native.limits.maxComputeWorkgroupSizeX, storageBuffers: owner.native.limits.maxStorageBuffersPerShaderStage };
  } finally { owner.destroy(); }
}
async function budget() {
  const measured = await run('gravity', 1);
  return { capacity, dispatchGroups: measured.dispatchGroups, draftDraw: particleBudget('draft', capacity), previewDraw: particleBudget('preview', capacity), finalDraw: particleBudget('final', capacity) };
}
/** Isolate upload rounding and multiply/add rounding without emission or forces. */
async function precisionProbe() {
  const owner = createGpuDevice();
  await owner.initialise();
  try {
    if (!owner.native) throw new Error('No GPU');
    const rows = [];
    for (const dt of [1 / 60, 1 / 64]) {
      const initial = createParticleState(256);
      initial.alive.fill(1); initial.life.fill(100);
      for (let i = 0; i < 256; i++) {
        initial.ids[i] = i;
        initial.x[i] = (i - 128) / 8;
        initial.vx[i] = (i - 100) / 7;
      }
      const packed = packParticleBuffers(initial, [], 'procedural');
      const result = await runParticleStep(owner.native, packed, { dt, timeSeconds: 0 });
      if (!result.ok) throw new Error(result.message);
      let cpuMismatches = 0, roundedDtMismatches = 0, separateF32Mismatches = 0;
      let maxCpuDelta = 0;
      const examples = [];
      for (let i = 0; i < 256; i++) {
        const x = initial.x[i]!; const v = initial.vx[i]!;
        const cpu = Math.fround(x + v * dt);
        const roundedDt = Math.fround(x + v * Math.fround(dt));
        const separateF32 = Math.fround(x + Math.fround(v * Math.fround(dt)));
        const gpu = result.value.stateFloats[i * PARTICLE_STRIDE_FLOATS + PARTICLE_FIELD.x]!;
        if (gpu !== cpu) cpuMismatches++;
        if (gpu !== roundedDt) roundedDtMismatches++;
        if (gpu !== separateF32) separateF32Mismatches++;
        maxCpuDelta = Math.max(maxCpuDelta, Math.abs(gpu - cpu));
        if (gpu !== cpu && examples.length < 3) examples.push({ slot: i, x, v, cpu, roundedDt, separateF32, gpu });
      }
      rows.push({ dt, uploadedDt: Math.fround(dt), count: 256, cpuMismatches, roundedDtMismatches, separateF32Mismatches, maxCpuDelta, examples });
    }
    return rows;
  } finally { owner.destroy(); }
}
const rig = { run, capability, budget, precisionProbe };
declare global { interface Window { __particleCompute: typeof rig } }
window.__particleCompute = rig;
