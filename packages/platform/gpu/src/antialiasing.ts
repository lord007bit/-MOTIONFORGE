/** Validate the actual attachment formats before an executor can allocate 4x targets.
 * No silent 1x fallback: failure is reported by device initialisation to preview/export. */
export async function probeAntialiasing(device: GPUDevice): Promise<string | null> {
  device.pushErrorScope('out-of-memory');
  device.pushErrorScope('validation');
  const textures: GPUTexture[] = [];
  let thrown: unknown;
  try {
    for (const format of ['rgba8unorm','bgra8unorm','rgba16float'] as const) {
      textures.push(device.createTexture({ label: `mf-aa-probe-${format}`, size: [4,4], format, sampleCount: 4,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING }));
    }
  } catch (cause) { thrown = cause; }
  const validation = await device.popErrorScope();
  const memory = await device.popErrorScope();
  for (const texture of textures) texture.destroy();
  return thrown ? String(thrown) : validation?.message ?? memory?.message ?? null;
}
