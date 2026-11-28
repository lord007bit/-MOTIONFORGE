/**
 * Stage 8 CPU/GPU parity: the same one-step integration on both executors.
 *
 * Not a microbenchmark — a correctness measurement. Both sides advance `n` particles under the
 * same gravity for the same number of fixed steps, and we compare the resulting state channel
 * by channel. The reported maximum delta is what the determinism policy's tolerance is derived
 * from; it is measured here rather than chosen.
 */
import { buildSnapshot, createParticleState, simulateParticles } from '@mf/sim';
import { DEFAULT_EMITTER, DEFAULT_SIMULATION } from '@mf/doc';
import { createGpuDevice } from '@mf/gpu';
import { parityShader } from './particle-parity-shader.js';

export interface ParityRow {
  capacity: number;
  steps: number;
  maxAbsDeltaY: number;
  maxAbsDeltaVy: number;
  gpuMs: number;
  cpuMs: number;
  adapter: string;
  software: boolean;
}

export async function measureParity(counts: readonly number[], stepCounts: readonly number[]): Promise<ParityRow[]> {
  const gpu = createGpuDevice();
  const caps = await gpu.initialise();
  if (gpu.state !== 'ready' || gpu.native === null) {
    throw new Error(`no device: ${caps.unavailableReason ?? gpu.state}`);
  }
  const software = /swiftshader|llvmpipe|software/i.test(caps.architecture + caps.description);
  const rows: ParityRow[] = [];

  for (const capacity of counts) {
    for (const steps of stepCounts) {
      const gravity = 300;
      const emitter = {
        ...DEFAULT_EMITTER,
        rate: 0,
        burst: capacity,
        capacity,
        speed: 0,
        spreadDeg: 0,
        sizeMin: 4,
        sizeMax: 4,
        lifetimeMin: 600,
        lifetimeMax: 600,
      };
      const simulation = {
        ...DEFAULT_SIMULATION,
        stepSeconds: 1 / 60,
        forces: [
          {
            id: 'g',
            kind: 'gravity' as const,
            enabled: true,
            strength: gravity,
            directionDeg: 90,
            x: 0,
            y: 0,
            radius: 0,
            falloff: 1,
            frequency: 1,
            evolution: 0.5,
            seed: 1,
            linearDamping: 0,
          },
        ],
      };

      // CPU: the authoritative path.
      const t0 = performance.now();
      const cpu = simulateParticles({
        emitter,
        simulation,
        frame: steps,
        fpsNumerator: 60,
        fpsDenominator: 1,
        reuse: createParticleState(capacity),
      });
      const cpuMs = performance.now() - t0;
      const snap = buildSnapshot(cpu.state, emitter, 0, { maxInstances: capacity });

      /**
       * GPU: the same arithmetic, from the **same starting state**.
       *
       * The snapshot above is taken *after* the CPU ran `steps`, so seeding the GPU from it
       * started the GPU one full simulation ahead — every row then showed a delta of exactly one
       * step's worth of motion (0.0833 px at dt = 1/60, g = 300) with the velocity column
       * agreeing to 5e-7. The velocity agreement is what proved the kernel itself was right and
       * the harness was not: a genuine integrator difference would show up in both columns.
       */
      const initial = simulateParticles({
        emitter,
        simulation,
        frame: 0,
        fpsNumerator: 60,
        fpsDenominator: 1,
        reuse: createParticleState(capacity),
      });
      const initialSnap = buildSnapshot(initial.state, emitter, 0, { maxInstances: capacity });
      const result = await runGpu(gpu.native, initialSnap, initial.state.ids, capacity, steps, 1 / 60, gravity);

      /**
       * Compare **position and velocity**, particle by particle.
       *
       * The first version compared `result.vy[i]` against a literal 0 — a placeholder left in
       * while the GPU side was being written — which reported a "delta" of 5 m/s for a velocity
       * the CPU also had. A parity table whose second column is nonsense is worse than no
       * table, because it looks like a measurement. The CPU's own `vy` is the reference.
       */
      let maxDy = 0;
      let maxDvy = 0;
      for (let i = 0; i < Math.min(result.count, snap.count); i += 1) {
        // The snapshot carries no velocity (the renderer has no use for it), so the CPU's
        // velocity is read from the state this run produced, located by identity.
        const slot = result.slots[i]!;
        maxDy = Math.max(maxDy, Math.abs(result.y[i]! - snap.y[i]!));
        if (slot >= 0) maxDvy = Math.max(maxDvy, Math.abs(result.vy[i]! - (cpu.state.vy[slot] ?? 0)));
      }
      rows.push({
        capacity,
        steps,
        maxAbsDeltaY: maxDy,
        maxAbsDeltaVy: maxDvy,
        gpuMs: result.ms,
        cpuMs,
        adapter: `${caps.vendor}/${caps.architecture}`,
        software,
      });
    }
  }
  gpu.destroy();
  return rows;
}

async function runGpu(
  device: GPUDevice,
  snap: ReturnType<typeof buildSnapshot>,
  cpuIds: Int32Array,
  capacity: number,
  steps: number,
  dt: number,
  gravity: number,
): Promise<{ y: Float32Array; vy: Float32Array; slots: Int32Array; count: number; ms: number }> {
  const module = device.createShaderModule({ code: parityShader });
  const info = await module.getCompilationInfo();
  const errs = info.messages.filter((m) => m.type === 'error');
  if (errs.length > 0) throw new Error(`parity shader: ${errs.map((m) => m.message).join('; ')}`);
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'parity_step' } });

  // Layout: 4 floats per particle — y, vy, alive, pad. Minimal on purpose: the parity question
  // is whether the arithmetic agrees, not whether the full state buffer round-trips.
  const data = new Float32Array(capacity * 4);
  for (let i = 0; i < snap.count; i += 1) {
    data[i * 4 + 0] = snap.y[i]!;
    data[i * 4 + 1] = 0;
    data[i * 4 + 2] = 1;
  }
  const stateBuffer = device.createBuffer({
    size: data.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(stateBuffer, 0, data);
  const uniforms = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(uniforms, 0, new Float32Array([dt, gravity, capacity, 0]));
  const readback = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: stateBuffer } },
      { binding: 1, resource: { buffer: uniforms } },
    ],
  });

  const t0 = performance.now();
  const encoder = device.createCommandEncoder();
  for (let s = 0; s < steps; s += 1) {
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(capacity / 64));
    pass.end();
  }
  encoder.copyBufferToBuffer(stateBuffer, 0, readback, 0, data.byteLength);
  device.queue.submit([encoder.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  const out = new Float32Array(readback.getMappedRange().slice(0));
  readback.unmap();
  const ms = performance.now() - t0;

  const y = new Float32Array(capacity);
  const vy = new Float32Array(capacity);
  for (let i = 0; i < capacity; i += 1) {
    y[i] = out[i * 4 + 0]!;
    vy[i] = out[i * 4 + 1]!;
  }
  /**
   * Which CPU slot each GPU instance came from.
   *
   * The GPU buffer is indexed by *instance*, the CPU state by *slot*, and the snapshot is a
   * dense compaction of the slots. Comparing index-to-index without this map would compare
   * particle 3 of one against particle 7 of the other as soon as any slot was empty.
   */
  const slots = new Int32Array(snap.count);
  for (let i = 0; i < snap.count; i += 1) {
    const id = snap.ids[i]!;
    let found = -1;
    for (let s2 = 0; s2 < cpuIds.length; s2 += 1) {
      if (cpuIds[s2] === id) {
        found = s2;
        break;
      }
    }
    slots[i] = found;
  }
  stateBuffer.destroy();
  uniforms.destroy();
  readback.destroy();
  return { y, vy, slots, count: snap.count, ms };
}

(globalThis as { __parityReady?: boolean }).__parityReady = true;
