/**
 * The simulation's kernel spec: what the GPU would have to do to run this particle model.
 *
 * ## Authored here, consumed elsewhere
 *
 * `@mf/sim` knows the particle layout — that position is two `f32` channels, that identity is
 * an `i32`, that the state is written in place — so it is the package that can author a
 * correct `ComputeKernelSpec`. It is *data*, defined in `@mf/ir`, so `@mf/gpu` can consume it
 * without importing the simulation (`packages/foundation/ir/src/kernel.ts` explains why the
 * type lives there).
 *
 * ## Why a spec exists even when the CPU runs
 *
 * Two reasons, both practical. It forces the CPU layout and the GPU layout to be *one*
 * layout, declared once, rather than a `Float32Array` here and an `array<f32>` there that
 * agree by luck. And the P4 prototype can compare the two executors against a shared
 * description of the work instead of against each other's source.
 */

import {
  dispatchGroupCount,
  KERNEL_LIMITS,
  type ComputeKernelSpec,
} from '@mf/ir';

export interface KernelSpecOptions {
  readonly capacity: number;
  /**
   * Workgroup size.
   *
   * 64 is the portable default: every WebGPU implementation supports it, and it keeps the
   * dispatch count an integer multiple for the capacities the UI offers. 256 would halve the
   * group count on paper, but the P4 measurement has to show it is faster before it becomes
   * the default — and on the machines measured it was not (see the report).
   */
  readonly workgroupSize?: number;
  /** Whether the kernel writes positions back for trail history. */
  readonly withHistory?: boolean;
}

/**
 * The GPU kernel's buffer layout, which must mirror `ParticleState` field for field.
 *
 * One buffer rather than fourteen: a particle's state is read and written together, so one
 * binding is one cache-coherent object, and a swap of two bindings cannot half-update a
 * particle. The fields are ordered exactly as `ParticleState` declares them so a reader can
 * check the mirror by eye — the parity test checks it by construction.
 */
export function particleKernelSpec(options: KernelSpecOptions): ComputeKernelSpec {
  const capacity = Math.max(1, Math.min(Math.floor(options.capacity), KERNEL_LIMITS.maxInvocations));
  const workgroupSize = options.workgroupSize ?? KERNEL_LIMITS.defaultWorkgroupSize;

  const spec: ComputeKernelSpec = {
    version: 1,
    id: 'particle-step',
    label: 'Particle integrate (fixed step)',
    entryPoint: 'particle_step',
    buffers: [
      {
        binding: 0,
        name: 'state',
        access: 'read-write',
        capacity,
        fields: [
          { name: 'id', type: 'i32' },
          { name: 'x', type: 'f32' },
          { name: 'y', type: 'f32' },
          { name: 'vx', type: 'f32' },
          { name: 'vy', type: 'f32' },
          { name: 'age', type: 'f32' },
          { name: 'life', type: 'f32' },
          { name: 'size', type: 'f32' },
          { name: 'rotation', type: 'f32' },
          { name: 'spin', type: 'f32' },
          { name: 'opacity', type: 'f32' },
          { name: 'cr', type: 'f32' },
          { name: 'cg', type: 'f32' },
          { name: 'cb', type: 'f32' },
          { name: 'alive', type: 'u32' },
        ],
      },
      {
        binding: 1,
        name: 'forces',
        access: 'read-only',
        capacity: 16,
        fields: [
          { name: 'kind', type: 'u32' },
          { name: 'strength', type: 'f32' },
          // Direction as a cosine/sine pair rather than an angle: the kernel would otherwise
          // compute two transcendentals per particle per field, and the CPU already has them.
          { name: 'dirX', type: 'f32' },
          { name: 'dirY', type: 'f32' },
          { name: 'centreX', type: 'f32' },
          { name: 'centreY', type: 'f32' },
          { name: 'radius', type: 'f32' },
          { name: 'falloff', type: 'f32' },
          /**
           * Kind-specific scalar.
           *
           * `drag` reads it as `linearDamping`; `turbulence` reads it as `frequency`. One slot
           * rather than two named ones because no force uses both, and a packed parameter block
           * that carries a value no kernel reads invites the reader to think it is applied.
           */
          { name: 'extra', type: 'f32' },
          /**
           * Turbulence's time evolution multiplier.
           *
           * Added in Correction Stage 3 (H-12). The first version of this spec had no slot for it,
           * so a kernel written to the spec could not reproduce `noise3(..., time × evolution)`
           * and turbulent forces would have diverged from the reference on every particle. The
           * omission was invisible while the only GPU kernel was a fixture that implemented a
           * single directional field, which has no use for the value.
           */
          { name: 'evolution', type: 'f32' },
          { name: 'seed', type: 'u32' },
        ],
      },
      {
        binding: 2,
        name: 'emitter',
        access: 'read-only',
        capacity: 1,
        fields: [
          { name: 'seed', type: 'u32' },
          { name: 'rate', type: 'f32' },
          { name: 'speed', type: 'f32' },
          { name: 'spreadDeg', type: 'f32' },
          { name: 'directionDeg', type: 'f32' },
          { name: 'lifetimeMin', type: 'f32' },
          { name: 'lifetimeMax', type: 'f32' },
          { name: 'sizeMin', type: 'f32' },
          { name: 'sizeMax', type: 'f32' },
        ],
      },
      ...(options.withHistory
        ? [
            {
              binding: 3,
              name: 'history',
              access: 'write-only' as const,
              capacity,
              fields: [
                { name: 'x', type: 'f32' as const },
                { name: 'y', type: 'f32' as const },
              ],
            },
          ]
        : []),
    ],
    dispatch: {
      workgroupSize: [workgroupSize, 1, 1],
      invocationCount: capacity,
    },
    requires: {
      maxWorkgroupSizeX: 256,
      maxStorageBuffers: 8,
    },
    uniforms: [
      { name: 'stepSeconds', type: 'f32' },
      { name: 'timeSeconds', type: 'f32' },
      { name: 'forceCount', type: 'u32' },
      { name: 'startId', type: 'i32' },
    ],
  };

  return spec;
}

/** Convenience for the scheduler and the budget panel. */
export function particleDispatchGroups(spec: ComputeKernelSpec): readonly [number, number, number] {
  return dispatchGroupCount(spec);
}
