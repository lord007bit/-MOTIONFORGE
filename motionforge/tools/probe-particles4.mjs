import { chromium } from '@playwright/test';
const b = await chromium.launch({ args: ['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const p = await b.newPage();
await p.goto('http://127.0.0.1:5199/');
await p.evaluate(() => { indexedDB.deleteDatabase('motionforge'); indexedDB.deleteDatabase('motionforge-blobs'); });
await p.reload();
await p.getByRole('button', { name: 'Create a project' }).first().click();
await p.waitForFunction(() => document.querySelector('canvas[data-render-status]')?.getAttribute('data-render-status') === 'ready', null, { timeout: 30000 });
await p.getByRole('button', { name: 'Layers panel', exact: true }).click();
await p.getByTestId('create-particle-layer').click();
await p.waitForTimeout(1200);
const res = await p.evaluate(async () => {
  const doc = window.__mfDocument;
  const sim = await import('/@fs/home/user/motionforge/packages/engine/sim/src/index.ts');
  const evalMod = await import('/@fs/home/user/motionforge/packages/engine/eval/src/index.ts');
  const layer = doc.compositions[0].layers[0];
  const content = layer.particle;
  const r = sim.simulateParticles({ emitter: content.emitter, simulation: content.simulation, frame: 0, fpsNumerator: 30, fpsDenominator: 1 });
  let live = 0; for (let i=0;i<r.state.alive.length;i++) live += r.state.alive[i];
  const snap = sim.buildSnapshot(r.state, content.emitter, 0, { maxInstances: content.emitter.capacity });
  const out = evalMod.evaluateFrame(doc, 0, {});
  return {
    live, count: snap.count, steps: r.steps,
    skipped: out.ok ? out.skipped : 'eval-failed',
    nodes: out.ok ? out.frame.nodes.map(n=>n.kind) : [],
  };
});
console.log(JSON.stringify(res, null, 1));
await b.close();
