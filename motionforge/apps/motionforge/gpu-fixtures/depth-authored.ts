import { createGpuDevice, createPlanExecutor, liveDevices } from '@mf/gpu';
import { evaluateFrame } from '@mf/eval';
import { compileFrame } from '@mf/render';
import { compositeWithBlend, linearToSrgb, type Scene3DNode } from '@mf/ir';
import type { BlendMode } from '@mf/doc';
import { Scene3DRuntime } from '../src/platform/scene3d-runtime.js';
import { createThreeBridge } from '../src/features/viewport3d/threeRenderer.js';
import { depthProject } from './depth-project.js';

async function run(distance: number, alpha = 1, blend: BlendMode = 'normal') {
  const doc = depthProject(distance, alpha, blend);
  const baseline = liveDevices().length;
  const runtime = new Scene3DRuntime({ createBridge: createThreeBridge });
  const preview = createGpuDevice({ role: 'preview' });
  await runtime.initialise(); await preview.initialise();
  if (!preview.native) throw new Error('no GPU');
  const device = preview.native;
  const executor = createPlanExecutor(device, preview.tracker);
  const texture = device.createTexture({ size: [64,64], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const readback = device.createBuffer({ size: 64 * 64 * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  try {
    const first = evaluateFrame(doc, 0); if (!first.ok) throw new Error(first.detail);
    const renders = await runtime.renderLayers(first.frame.nodes.filter((n): n is Scene3DNode => n.kind === 'scene3d'));
    if (renders.skipped.length) throw new Error(JSON.stringify(renders.skipped));
    const final = evaluateFrame(doc, 0, { scene3dRenders: renders.renders }); if (!final.ok) throw new Error(final.detail);
    if (final.skipped.length) throw new Error(JSON.stringify(final.skipped));
    const compiled = compileFrame(final.frame, { format: 'rgba8unorm' }); if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    device.pushErrorScope('validation');
    const pipeline = executor.ensurePipeline('rgba8unorm'); if (!pipeline.ok) throw new Error(pipeline.message);
    const result = executor.execute(compiled.plan, { texture, view: texture.createView(), width: 64, height: 64 });
    if (!result.ok) throw new Error(result.message);
    const enc = device.createCommandEncoder(); enc.copyTextureToBuffer({ texture }, { buffer: readback, bytesPerRow: 256 }, [64,64]); device.queue.submit([enc.finish()]);
    const error = await device.popErrorScope(); if (error) throw new Error(error.message);
    await readback.mapAsync(GPUMapMode.READ);
    const data = Array.from(new Uint8Array(readback.getMappedRange())); readback.unmap();
    const counts: Record<string, number> = {};
    for (let i=0; i<data.length; i+=4) { const key = data.slice(i,i+4).join(','); counts[key] = (counts[key] ?? 0) + 1; }
    const sample = (x: number,y: number) => data.slice((y*64+x)*4,(y*64+x)*4+4);
    const expected = compositeWithBlend({ r: 0, g: 0, b: 1, a: 1 }, { r: 0, g: alpha, b: 0, a: alpha }, blend);
    const oracle = [expected.r, expected.g, expected.b].map(v => Math.round(Math.min(1, Math.max(0, linearToSrgb(v))) * 255)).concat(255);
    return { oracle, counts, center: sample(32,32), corner: sample(4,4), nodeIds: final.frame.nodes.map(n=>n.id), devicesAdded: liveDevices().length-baseline, data };
  } finally { executor.dispose(); readback.destroy(); texture.destroy(); runtime.dispose(); preview.destroy(); }
}
declare global { interface Window { __depthAuthored: { run: typeof run } } }
window.__depthAuthored = { run };
