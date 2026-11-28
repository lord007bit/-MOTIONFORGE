/**
 * `ComputeKernelSpec`: a description of a GPU compute kernel, as **data**.
 *
 * ## Why this lives in the render IR and not in the simulation
 *
 * The kernel exists because a particle system's state is a structure of arrays and GPUs are
 * good at that. Three packages need to agree about it and none of them may import the others:
 *
 *   `@mf/sim`  authors it   (knows what a particle is)
 *   `@mf/gpu`  executes it  (knows what a device is)
 *   `@mf/render` schedules it
 *
 * If the spec lived in `@mf/sim`, `@mf/gpu` would have to import the simulation to know what
 * to bind — and then the GPU package has an opinion about particles, which it must not. If it
 * lived in `@mf/gpu`, the simulation could not author one without importing a device package,
 * which the layer rules forbid. So the *type* is IR: a versioned, validated, serialisable
 * description that either side can produce or consume without knowing the other.
 *
 * ## What is in a spec, and why each part is necessary
 *
 * A dispatch needs more than "run this function". The buffer layouts must be declared because
 * the CPU reference writes the same bytes; the workgroup size must be declared because the
 * dispatch count is derived from it; and read/write sets must be declared because a kernel that
 * writes the buffer it reads is a hazard the scheduler has to see, not discover at runtime.
 */

/** One `f32` channel of a buffer, as the CPU and GPU both see it. */
export interface KernelBufferField {
  readonly name: string;
  /**
   * Scalar storage type.
   *
   * `f32` and `i32` are the only two the simulation uses; declaring them means the CPU side
   * (which uses `Float32Array` and `Int32Array`) and the GPU side (which uses `array<f32>` and
   * `array<i32>`) cannot silently disagree about width.
   */
  readonly type: 'f32' | 'i32' | 'u32';
}

export interface KernelBufferSpec {
  readonly binding: number;
  readonly name: string;
  /** `read-only` inputs, `read-write` the state being advanced, `write-only` fresh output. */
  readonly access: 'read-only' | 'read-write' | 'write-only';
  /** Fields, in declaration order; this order is the SoA layout the CPU fills. */
  readonly fields: readonly KernelBufferField[];
  /** Element count of each field's array. */
  readonly capacity: number;
}

/**
 * How many workgroups to dispatch for a given particle count.
 *
 * Declared rather than computed at the call site so that the simulation can state its own
 * constraint (a workgroup size the algorithm needs) and the GPU package can state what the
 * device supports — and the scheduler can see when they disagree instead of launching a
 * dispatch that silently clamps.
 */
export interface KernelDispatchSpec {
  readonly workgroupSize: readonly [number, number, number];
  /** Total invocations. The shader must bounds-check `global_invocation_id`. */
  readonly invocationCount: number;
}

export interface ComputeKernelSpec {
  /**
   * Schema version.
   *
   * Bumped when the meaning of a field changes. A reader that does not know a version must
   * refuse rather than guess: a mis-bound compute buffer is a crash or, worse, an image that
   * is subtly wrong.
   */
  readonly version: 1;
  readonly id: string;
  /** Human-readable purpose, shown in the inspector's budget panel and in the report. */
  readonly label: string;
  /**
   * Entry point name. `@mf/gpu` looks for a module exporting this symbol; it does not embed
   * shader source in the spec, because a spec is data and data must be inspectable in a test
   * without a GPU.
   */
  readonly entryPoint: string;
  readonly buffers: readonly KernelBufferSpec[];
  readonly dispatch: KernelDispatchSpec;
  /** Workgroup-size limits the algorithm requires of any device that runs it. */
  readonly requires: {
    readonly maxWorkgroupSizeX: number;
    readonly maxStorageBuffers: number;
  };
  /** Scalar parameters pushed to the kernel, in declaration order. */
  readonly uniforms: readonly { readonly name: string; readonly type: 'f32' | 'i32' | 'u32' }[];
}

/** The largest compute-tagged limit the app will accept for a particle kernel. */
export const KERNEL_LIMITS = Object.freeze({
  /** A 64-wide workgroup is the portable choice; 256 is the hardware minimum. */
  defaultWorkgroupSize: 64,
  maxInvocations: 20_000,
});

/**
 * Validate a spec, returning the reasons it is unusable.
 *
 * Kept beside the type because a spec is data from a document or a future file, and data from
 * outside is untrusted. Returning every problem rather than the first is deliberate: a
 * mis-bound kernel usually has several, and a reader that reports one at a time turns a
 * five-minute fix into five runs.
 */
export function validateKernelSpec(spec: ComputeKernelSpec): readonly string[] {
  const problems: string[] = [];
  if (spec.version !== 1) problems.push(`unknown kernel spec version ${String(spec.version)}`);
  if (spec.entryPoint.trim().length === 0) problems.push('entry point is empty');
  if (spec.buffers.length === 0) problems.push('kernel declares no buffers');

  const bindings = new Set<number>();
  for (const buffer of spec.buffers) {
    if (bindings.has(buffer.binding)) problems.push(`binding ${buffer.binding} is declared twice`);
    bindings.add(buffer.binding);
    if (buffer.binding < 0 || buffer.binding > 15) {
      problems.push(`binding ${buffer.binding} is outside the 0..15 storage range`);
    }
    if (buffer.fields.length === 0) problems.push(`buffer "${buffer.name}" has no fields`);
    if (buffer.capacity <= 0) problems.push(`buffer "${buffer.name}" has capacity ${buffer.capacity}`);
  }

  const [wx, wy, wz] = spec.dispatch.workgroupSize;
  if (wx <= 0 || wy <= 0 || wz <= 0) problems.push('workgroup size must be positive on every axis');
  if (wx * wy * wz > spec.requires.maxWorkgroupSizeX) {
    problems.push(
      `workgroup ${wx}×${wy}×${wz} exceeds the declared limit of ${spec.requires.maxWorkgroupSizeX}`,
    );
  }
  if (spec.dispatch.invocationCount <= 0) problems.push('invocation count must be positive');
  if (spec.dispatch.invocationCount > KERNEL_LIMITS.maxInvocations) {
    problems.push(`invocation count ${spec.dispatch.invocationCount} exceeds ${KERNEL_LIMITS.maxInvocations}`);
  }
  if (spec.buffers.length > spec.requires.maxStorageBuffers) {
    problems.push(
      `${spec.buffers.length} buffers declared but the kernel requires only ${spec.requires.maxStorageBuffers} slots`,
    );
  }
  return problems;
}

/** Workgroup count for a spec, rounding up so the tail is dispatched and bounds-checked. */
export function dispatchGroupCount(spec: ComputeKernelSpec): readonly [number, number, number] {
  const [wx, wy, wz] = spec.dispatch.workgroupSize;
  return [Math.ceil(spec.dispatch.invocationCount / Math.max(1, wx)), Math.max(1, Math.ceil(1 / wy)), Math.max(1, Math.ceil(1 / wz))];
}
