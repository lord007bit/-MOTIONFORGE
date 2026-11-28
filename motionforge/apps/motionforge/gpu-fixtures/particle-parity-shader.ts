/**
 * The parity kernel: exactly the CPU integrator's arithmetic, in WGSL.
 *
 * Matches `simulateParticles` for the case that can be compared exactly — a particle under one
 * directional field, no emission, no death. Symplectic Euler, velocity first. The point is to
 * measure whether the two backends agree when they are asked to do the *same operations in the
 * same order*, which is the only parity claim that is meaningful.
 */
export const parityShader = /* wgsl */ `
struct Params { dt: f32, gravity: f32, capacity: f32, pad: f32 };
@group(0) @binding(0) var<storage, read_write> state: array<f32>;
@group(0) @binding(1) var<uniform> p: Params;

@compute @workgroup_size(64, 1, 1)
fn parity_step(@builtin(global_invocation_id) gid: vec3<u32>) {
  let slot = gid.x;
  if (slot >= u32(p.capacity)) { return; }
  let base = slot * 4u;
  if (state[base + 2u] < 0.5) { return; }
  let vy = state[base + 1u] + p.gravity * p.dt;
  state[base + 1u] = vy;
  state[base] = state[base] + vy * p.dt;
}
`;
