/**
 * GPU fixture for R2.4 / BUG-03 — texture cache invalidation on a real device.
 *
 * One executor (so one texture cache) renders two frames of the same image layer. The second
 * frame's pixels differ from the first **only in the green channel**. Before R2 the cache key
 * sampled the red byte of every 8th pixel, kept the key, reused the first texture, and the second
 * readback still showed the first picture.
 */
import { createGpuDevice, createPlanExecutor } from '@mf/gpu';
import { createIdSource } from '@mf/core';
import { addLayer, createProject, type ProjectDocument } from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import { compileFrame } from '@mf/render';

const SIZE = 32;

function imageDoc(): ProjectDocument {
  const ids = createIdSource();
  const base = addLayer(createProject({ ids, name: 'Texture invalidation', width: SIZE, height: SIZE }), { ids, name: 'Photo', kind: 'solid' });
  const layer = { ...base.compositions[0]!.layers[0]!, kind: 'image', assetId: 'a1', imageWidth: SIZE, imageHeight: SIZE };
  return {
    ...base,
    assets: [{ id: 'a1', name: 'photo.png', width: SIZE, height: SIZE, colourSpace: 'srgb' }],
    compositions: [{ ...base.compositions[0]!, layers: [layer] }],
  } as unknown as ProjectDocument;
}

function pixels(green: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 200;
    data[i + 1] = green;
    data[i + 2] = 40;
    data[i + 3] = 255;
  }
  return data;
}

interface Readout { readonly r: number; readonly g: number; readonly b: number }

async function run(): Promise<{ ok: boolean; message?: string; first?: Readout; second?: Readout; keys?: string[] }> {
  const device = createGpuDevice({ maxRecoveries: 0 });
  const caps = await device.initialise();
  if (!caps.available || !device.native) return { ok: false, message: caps.unavailableReason ?? 'no device' };
  const gpu = device.native;
  const format: GPUTextureFormat = 'bgra8unorm';
  const executor = createPlanExecutor(gpu, device.tracker);
  const piped = executor.ensurePipeline(format);
  if (!piped.ok) return { ok: false, message: piped.message ?? 'pipeline' };

  const target = gpu.createTexture({ size: [SIZE, SIZE], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const bytesPerRow = 256;
  const readback = gpu.createBuffer({ size: bytesPerRow * SIZE, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const doc = imageDoc();
  const keys: string[] = [];

  const renderWith = async (data: Uint8ClampedArray): Promise<Readout> => {
    const evaluated = evaluateFrame(doc, 0, { imagePixels: new Map([['a1', { width: SIZE, height: SIZE, data }]]) });
    if (!evaluated.ok) throw new Error(evaluated.detail);
    const compiled = compileFrame(evaluated.frame);
    if (!compiled.ok) throw new Error('compile');
    const image = compiled.plan.passes.flatMap((p) => (p.kind === 'raster' ? p.draws : [])).find((d) => d.image)?.image;
    keys.push(`${image?.assetId ?? '?'}:${image?.contentHash ?? '?'}`);
    const exec = executor.execute(compiled.plan, { texture: target, view: target.createView(), width: SIZE, height: SIZE });
    if (!exec.ok) throw new Error(exec.message ?? 'execute');
    const enc = gpu.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow }, [SIZE, SIZE]);
    gpu.queue.submit([enc.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(readback.getMappedRange());
    const o = (SIZE / 2) * bytesPerRow + (SIZE / 2) * 4; // centre pixel, BGRA
    const out = { r: src[o + 2]!, g: src[o + 1]!, b: src[o]! };
    readback.unmap();
    return out;
  };

  try {
    const first = await renderWith(pixels(30));
    const second = await renderWith(pixels(220)); // green only
    return { ok: true, first, second, keys };
  } catch (error) {
    return { ok: false, message: String(error) };
  } finally {
    executor.dispose();
    target.destroy();
    readback.destroy();
    device.destroy();
  }
}

declare global {
  interface Window { __textureInvalidation?: { run: typeof run } }
}
window.__textureInvalidation = { run };
