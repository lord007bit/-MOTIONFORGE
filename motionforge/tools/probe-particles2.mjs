import { chromium } from '@playwright/test';
const b = await chromium.launch({ args: ['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const p = await b.newPage({ viewport: { width: 1600, height: 1240 } });
await p.goto('http://127.0.0.1:4173/');
await p.evaluate(() => { indexedDB.deleteDatabase('motionforge'); indexedDB.deleteDatabase('motionforge-blobs'); });
await p.reload();
await p.getByRole('button', { name: 'Create a project' }).first().click();
await p.waitForFunction(() => document.querySelector('canvas[data-render-status]')?.getAttribute('data-render-status') === 'ready', null, { timeout: 30000 });
await p.getByRole('button', { name: 'Layers panel', exact: true }).click();
await p.getByTestId('create-particle-layer').click();
await p.waitForTimeout(1500);
// ask the page to evaluate and compile the current doc+frame directly
const info = await p.evaluate(async () => {
  const w = window;
  const session = w.__mfSession;
  const doc = session?.current?.() ?? w.__mfDocument;
  if (!doc) return { err: 'no document handle', keys: Object.keys(w).filter(k=>k.startsWith('__mf')).slice(0,10) };
  return { layers: doc.compositions[0].layers.map(l => ({ kind: l.kind, hasParticle: !!l.particle, burst: l.particle?.emitter?.burst, rate: l.particle?.emitter?.rate })) };
});
console.log(JSON.stringify(info, null, 1));
await b.close();
