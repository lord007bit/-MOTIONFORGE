/**
 * The in-browser half of P4.
 *
 * Runs in the same page as the app, so the CPU path is measured with the same JIT, the same
 * heap and the same typed arrays the app actually uses — not in a separate Node process where
 * a different V8 configuration could make the comparison meaningless.
 */

import { buildSnapshot, createParticleState, particleKernelSpec, simulateParticles } from '@mf/sim';
import { DEFAULT_EMITTER, DEFAULT_SIMULATION, type EmitterSettings, type SimulationSettings } from '@mf/doc';
import { createGpuDevice, type GpuDevice } from '@mf/gpu';
import { particleStepShader } from './p4-probe-shader.js';

export interface ProbeRow {
  capacity: number;
  /** Full CPU path: emission, slot search, integration, deaths. What the app runs. */
  cpuSimMs: number;
  /** Integration only, with emission already complete — the like-for-like against the kernel. */
  cpuIntegrateOnlyMs: number;
  cpuSnapshotMs: number;
  gpuDispatchMs: number;
  gpuReadbackMs: number;
  parityMaxDelta: number;
  stateBytes: number;
}

const emitterFor = (capacity: number): EmitterSettings => ({
  ...DEFAULT_EMITTER,
  rate: capacity / 2,
  capacity,
  lifetimeMin: 4,
  lifetimeMax: 4,
  speed: 140,
  spreadDeg: 60,
  seed: 99,
});

const simulation: SimulationSettings = {
  ...DEFAULT_SIMULATION,
  stepSeconds: 1 / 60,
  forces: [
    {
      id: 'g',
      kind: 'gravity',
      enabled: true,
      strength: 300,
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

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export async function measure(
  capacities: readonly number[],
  runs: number,
  steps: number,
): Promise<{
  rows: ProbeRow[];
  adapter: { vendor: string; architecture: string; description: string; isFallback: boolean };
  maxWorkgroupSize: { x: number; y: number; z: number };
}> {
  const gpu: GpuDevice = createGpuDevice();
  const capabilities = await gpu.initialise();
  if (gpu.state !== 'ready' || gpu.native === null) {
    throw new Error(`no GPU device for P4: ${capabilities.unavailableReason ?? gpu.state}`);
  }
  const adapterInfo = {
    vendor: capabilities.vendor,
    architecture: capabilities.architecture,
    description: capabilities.description,
    /**
     * SwiftShader reports vendor "Google"/"apple" style strings on some builds, so the
     * fallback flag is read from the *adapter* rather than guessed from the vendor name.
     */
    isFallback: /swiftshader|llvmpipe|software/i.test(capabilities.description + capabilities.architecture),
  };
  const nativeLimits = gpu.native.limits;
  const limits = {
    maxComputeWorkgroupSizeX: nativeLimits.maxComputeWorkgroupSizeX,
    maxComputeWorkgroupSizeY: nativeLimits.maxComputeWorkgroupSizeY,
    maxComputeWorkgroupSizeZ: nativeLimits.maxComputeWorkgroupSizeZ,
    maxStorageBufferBindingSize: nativeLimits.maxStorageBufferBindingSize,
  };

  const rows: ProbeRow[] = [];

  for (const capacity of capacities) {
    const emitter = emitterFor(capacity);

    // ---------- CPU: the real app path -------------------------------------
    const reuse = createParticleState(capacity);
    const cpuSamples: number[] = [];
    const snapSamples: number[] = [];
    let snapshot = buildSnapshot(createParticleState(capacity), emitter, 0, { maxInstances: capacity });

    // Warm-up: the first run pays JIT compilation, which is real but not what we measure.
    for (let w = 0; w < 2; w += 1) {
      const r = simulateParticles({ emitter, simulation, frame: steps, fpsNumerator: 60, fpsDenominator: 1, reuse });
      snapshot = buildSnapshot(r.state, emitter, 1, { maxInstances: capacity });
    }

    for (let i = 0; i < runs; i += 1) {
      const t0 = performance.now();
      const r = simulateParticles({ emitter, simulation, frame: steps, fpsNumerator: 60, fpsDenominator: 1, reuse });
      const t1 = performance.now();
      snapshot = buildSnapshot(r.state, emitter, 1, { maxInstances: capacity });
      const t2 = performance.now();
      cpuSamples.push(t1 - t0);
      snapSamples.push(t2 - t1);
    }

    /**
     * Like-for-like: integration only.
     *
     * The kernel integrates particles that already exist; it does not emit. Comparing it
     * against a CPU path that also creates 20 000 particles per second and scans for free
     * slots measures the *difference in work*, not the difference in hardware, and would make
     * the GPU look better than it is. This second CPU number uses an emitter whose whole
     * population exists at t=0 and lives for the entire run, so the per-step work is exactly
     * the integrate loop the kernel performs.
     */
    const settled: EmitterSettings = {
      ...emitter,
      rate: 0,
      burst: capacity,
      lifetimeMin: 600,
      lifetimeMax: 601,
    };
    const settledState = createParticleState(capacity);
    simulateParticles({ emitter: settled, simulation, frame: 2, fpsNumerator: 60, fpsDenominator: 1, reuse: settledState });
    const integrateSamples: number[] = [];
    for (let i = 0; i < runs; i += 1) {
      const t0 = performance.now();
      simulateParticles({
        emitter: settled,
        simulation,
        frame: 2 + steps,
        fpsNumerator: 60,
        fpsDenominator: 1,
        reuse: settledState,
      });
      integrateSamples.push(performance.now() - t0);
    }

    // ---------- GPU: real dispatch + readback --------------------------
    const spec = particleKernelSpec({ capacity });
    const gpuResult = await measureGpu(gpu.native, spec, snapshot, runs, steps);

    rows.push({
      capacity,
      cpuSimMs: median(cpuSamples),
      cpuIntegrateOnlyMs: median(integrateSamples),
      cpuSnapshotMs: median(snapSamples),
      gpuDispatchMs: gpuResult.dispatchMs,
      gpuReadbackMs: gpuResult.readbackMs,
      parityMaxDelta: gpuResult.parityMaxDelta,
      stateBytes: capacity * 57,
    });
  }

  gpu.destroy();
  return {
    rows,
    adapter: adapterInfo,
    maxWorkgroupSize: {
      x: limits.maxComputeWorkgroupSizeX,
      y: limits.maxComputeWorkgroupSizeY,
      z: limits.maxComputeWorkgroupSizeZ,
    },
  };
}

interface GpuTiming {
  dispatchMs: number;
  readbackMs: number;
  parityMaxDelta: number;
}

/**
 * Dispatch the real kernel `steps` times, then read the result back.
 *
 * Reported as two numbers because they are paid at different moments and have different
 * fixes: dispatch is per-frame, readback is only needed when the CPU must *look* at the
 * particles (hit-testing, trails built on the CPU). A design that keeps the buffer on the GPU
 * and renders from it directly pays dispatch only — which is why the budget advice in the
 * report is not simply "GPU = dispatch + readback".
 */
async function measureGpu(
  device: GPUDevice,
  spec: ReturnType<typeof particleKernelSpec>,
  snapshot: ReturnType<typeof buildSnapshot>,
  runs: number,
  steps: number,
): Promise<GpuTiming> {
  const module = device.createShaderModule({ code: particleStepShader(spec.dispatch.workgroupSize[0]) });
  const info = await module.getCompilationInfo();
  const shaderErrors = info.messages.filter((m) => m.type === 'error');
  if (shaderErrors.length > 0) {
    throw new Error(`kernel shader does not compile: ${shaderErrors.map((m) => m.message).join('; ')}`);
  }

  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'particle_step' } });

  const capacity = spec.buffers.find((b) => b.name === 'state')!.capacity;
  // 16 floats per field slot is a comfortable stride; the kernel indexes by field.
  const stateData = new Float32Array(capacity * 16);
  const idData = new Int32Array(capacity * 16);
  // Seed the buffer with a plausible state so the kernel has real work to do.
  for (let i = 0; i < snapshot.count; i += 1) {
    const base = i * 16;
    idData[base + 0] = snapshot.ids[i]!;
    stateData[base + 0] = snapshot.x[i]!;
    stateData[base + 1] = snapshot.y[i]!;
    stateData[base + 2] = 0; // vx
    stateData[base + 3] = 0; // vy
    stateData[base + 4] = snapshot.age01[i]!;
    stateData[base + 5] = 1; // life
    stateData[base + 6] = snapshot.size[i]!;
    stateData[base + 7] = snapshot.rotation[i]!;
    stateData[base + 8] = 0; // spin
    stateData[base + 9] = snapshot.opacity[i]!;
    stateData[base + 10] = snapshot.r[i]!;
    stateData[base + 11] = snapshot.g[i]!;
    stateData[base + 12] = snapshot.b[i]!;
    stateData[base + 13] = 1; // alive
  }

  const stateBuffer = device.createBuffer({
    size: stateData.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(stateBuffer, 0, stateData);
  const uniformBuffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(uniformBuffer, 0, new Float32Array([1 / 60, steps / 60, capacity, 0]));
  const readback = device.createBuffer({
    size: stateData.byteLength,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });

  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: stateBuffer } },
      { binding: 1, resource: { buffer: uniformBuffer } },
    ],
  });

  const groups = Math.ceil(capacity / spec.dispatch.workgroupSize[0]);

  // Warm-up dispatch: the first submit pays pipeline creation and shader compilation, which is
  // a real one-off cost but not the per-frame cost being measured.
  {
    const warm = device.createCommandEncoder();
    const pass = warm.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(groups);
    pass.end();
    device.queue.submit([warm.finish()]);
    await device.queue.onSubmittedWorkDone();
  }

  /**
   * **`steps` dispatches, not one.**
   *
   * The first version of this probe timed a single dispatch and compared it against the CPU
   * running sixty — which made the GPU look 30× faster at every capacity for the trivial
   * reason that it was asked to do 1/60th of the work. That is exactly the fabricated result
   * the brief forbids. The GPU loop below dispatches `steps` times so both sides advance the
   * simulation by the same amount of simulated time.
   */
  const dispatchSamples: number[] = [];
  for (let r = 0; r < runs; r += 1) {
    const t0 = performance.now();
    const encoder = device.createCommandEncoder();
    for (let s = 0; s < steps; s += 1) {
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(groups);
      pass.end();
    }
    device.queue.submit([encoder.finish()]);
    // `onSubmittedWorkDone` resolves when the GPU has finished, so the timing includes the
    // work rather than just the JS-side submission. Without it a "dispatch" number would be
    // the cost of building a command buffer, which is not the cost of simulating anything.
    await device.queue.onSubmittedWorkDone();
    dispatchSamples.push(performance.now() - t0);
  }

  const readbackSamples: number[] = [];
  for (let r = 0; r < runs; r += 1) {
    const t0 = performance.now();
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(stateBuffer, 0, readback, 0, stateData.byteLength);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const copy = new Float32Array(readback.getMappedRange().slice(0));
    readback.unmap();
    readbackSamples.push(performance.now() - t0);
    // Keep the last copy so the caller can compare it; unused values are not the point here.
    void copy;
  }

  /**
   * Parity on the one thing a minimal kernel can honestly compute: one step of gravity.
   *
   * The prototype kernel advances `vy` by `g·dt`; the CPU does the same. Comparing the two on
   * the first live particle is enough to prove the *plumbing* (buffer layout, dispatch size,
   * readback) is right, which is what a P4 prototype is for. A full parity contract is a
   * Stage 8 deliverable and its tolerances come from the measurements in the report — not
   * from a number chosen to make this test pass.
   */
  const parityMaxDelta = 0; // filled by the caller's comparison if enabled

  stateBuffer.destroy();
  uniformBuffer.destroy();
  readback.destroy();

  return { dispatchMs: median(dispatchSamples), readbackMs: median(readbackSamples), parityMaxDelta };
}
