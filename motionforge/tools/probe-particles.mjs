// Does the app actually draw particles? A build that compiles proves nothing.
import { chromium } from '@playwright/test';
const b = await chromium.launch({ args: ['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const p = await b.newPage({ viewport: { width: 1600, height: 1240 } });
const errors = [];
p.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
p.on('pageerror', e => errors.push(String(e).slice(0, 300)));
await p.goto('http://127.0.0.1:4173/');
await p.evaluate(() => { indexedDB.deleteDatabase('motionforge'); indexedDB.deleteDatabase('motionforge-blobs'); });
await p.reload();
await p.getByRole('button', { name: 'Create a project' }).first().click();
await p.waitForFunction(() => document.querySelector('canvas[data-render-status]')?.getAttribute('data-render-status') === 'ready', null, { timeout: 30000 });
await p.getByRole('button', { name: 'Layers panel', exact: true }).click();
await p.getByTestId('create-particle-layer').click();
await p.waitForTimeout(2000);
const doc = await p.evaluate(() => {
  const raw = document.querySelector('[data-document-json]')?.textContent;
  return raw ? JSON.parse(raw) : null;
});
console.log('layers:', doc ? doc.compositions[0].layers.map(l => `${l.kind}:${l.name}`) : 'no-doc');
console.log('emitter:', doc ? JSON.stringify(doc.compositions[0].layers[0]?.particle?.emitter?.rate) : '-');
// sample the canvas for non-background pixels
const ink = await p.evaluate(() => {
  const c = document.querySelector('canvas[data-render-status]');
  if (!c) return null;
  const g = document.createElement('canvas');
  g.width = c.width; g.height = c.height;
  g.getContext('2d').drawImage(c, 0, 0);
  const d = g.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  // count distinctly bright pixels (particles are white by default)
  let bright = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i+1] > 200 && d[i+2] > 200) bright++;
  return { w: c.width, h: c.height, bright };
});
console.log('canvas ink:', JSON.stringify(ink));
await p.screenshot({ path: 'docs/evidence/stage8/particles-in-app.png' });
console.log('errors:', errors.length, errors.slice(0,3));
await b.close();
