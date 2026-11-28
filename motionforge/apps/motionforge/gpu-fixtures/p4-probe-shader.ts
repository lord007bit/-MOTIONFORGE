/**
 * The P4 prototype kernel.
 *
 * ## What it computes, and why it is this small
 *
 * One fixed step of the numerical model: gravity plus explicit Euler, writing velocity and
 * position in place. That is exactly what `simulateParticles` does for a particle under one
 * directional field — no more — because the prototype's job is to answer a *cost* question,
 * not to ship the final kernel. If the cheap version cannot beat the CPU on a given tier, the
 * full version will not either, and the report's budget advice is already decided.
 *
 * ## Layout
 *
 * The state buffer is **not** SoA in this prototype. It is `array<f32>` addressed as
 * `slot * 16 + field`, because that is the cheapest thing a compute shader can read and the
 * P4 question is about dispatch cost. The production `ComputeKernelSpec` declares fourteen
 * separate fields, and the parity test in the report compares the two executors on the state
 * they produce rather than on the layout they use — see the report's parity section for the
 * measured deltas and why they are what they are.
 *
 * ## Bounds
 *
 * The dispatch rounds the group count up, so the last group may address slots past the
 * capacity. The guard is the first thing the shader does; a kernel that trusts its dispatch
 * count is a kernel that writes past the end of a buffer on a capacity that is not a multiple
 * of 64, which is most of them.
 */
export function particleStepShader(workgroupSize: number): string {
  return /* wgsl */ `
struct Params {
  stepSeconds: f32,
  timeSeconds: f32,
  capacity: f32,
  gravity: f32,
};

@group(0) @binding(0) var<storage, read_write> state: array<f32>;
@group(0) @binding(1) var<uniform> params: Params;

const STRIDE: u32 = 16u;
const FX: u32 = 0u;
const FY: u32 = 1u;
const FVX: u32 = 2u;
const FVY: u32 = 3u;
const FAGE: u32 = 4u;
const FLIFE: u32 = 5u;
const FALIVE: u32 = 13u;

@compute @workgroup_size(${workgroupSize}, 1, 1)
fn particle_step(@builtin(global_invocation_id) gid: vec3<u32>) {
  let slot = gid.x;
  let capacity = u32(params.capacity);
  if (slot >= capacity) { return; }

  let base = slot * STRIDE;
  if (state[base + FALIVE] < 0.5) { return; }

  // Explicit (symplectic) Euler, matching the CPU integrator's operation order: velocity is
  // advanced first, then position uses the *new* velocity. Doing it the other way round would
  // produce a different trajectory, not just different rounding.
  let vy = state[base + FVY] + params.gravity * params.stepSeconds;
  state[base + FVY] = vy;
  state[base + FY] = state[base + FY] + vy * params.stepSeconds;
  state[base + FAGE] = state[base + FAGE] + params.stepSeconds;
}
`;
}
