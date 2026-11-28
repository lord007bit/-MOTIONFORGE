/**
 * Stage 8 visual evidence: does the running application draw a particle plume?
 *
 * Checks the *app*, not the library: creates a project, adds a particle layer through the
 * Layers panel, scrubs with the timeline's own frame field, and counts lit pixels on the real
 * canvas the renderer draws into. A screenshot alone proves little; the pixel counts are what
 * make the claim falsifiable.
 */
import { chromium } from '@playwright/test';
const b = await chromium.launch({ args: ['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const p = await b.newPage({ viewport: { width: 1600, height: 1240 } });
const errors = [];
p.on('pageerror', e => errors.push(String(e).slice(0,200)));
p.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0,200)); });
await p.goto(process.env.MF_URL ?? 'http://127.0.0.1:4173/');
await p.evaluate(() => { indexedDB.deleteDatabase('motionforge'); indexedDB.deleteDatabase('motionforge-blobs'); });
await p.reload();
await p.getByRole('button', { name: 'Create a project' }).first().click();
await p.waitForFunction(() => document.querySelector('canvas[data-render-status]')?.getAttribute('data-render-status') === 'ready', null, { timeout: 30000 });
await p.getByRole('button', { name: 'Layers panel', exact: true }).click();
await p.getByTestId('create-particle-layer').click();
await p.waitForTimeout(800);
const rows = [];
for (const f of [0, 30, 60, 90, 150]) {
  const input = p.getByRole('spinbutton', { name: 'Current frame' });
  await input.fill(String(f));
  await input.blur();
  await p.waitForTimeout(1100);
  const ink = await p.evaluate(() => {
    const c = document.querySelector('canvas[data-render-status]');
    if (!c) return null;
    const g = document.createElement('canvas'); g.width=c.width; g.height=c.height;
    g.getContext('2d').drawImage(c,0,0);
    const d = g.getContext('2d').getImageData(0,0,c.width,c.height).data;
    let lit=0, sumX=0, sumY=0;
    for(let i=0;i<d.length;i+=4) if(d[i]>90){ lit++; sumX+= (i/4)%c.width; sumY+= Math.floor((i/4)/c.width); }
    return { w: c.width, h: c.height, lit, cx: lit?+(sumX/lit).toFixed(0):0, cy: lit?+(sumY/lit).toFixed(0):0 };
  });
  rows.push({ frame: f, ...ink });
  await p.screenshot({ path: `docs/evidence/stage8/particles-f${f}.png` });
}
console.log('frame | canvas | lit px | centroid');
for (const r of rows) console.log(`${String(r.frame).padStart(5)} | ${r.w}x${r.h} | ${String(r.lit).padStart(6)} | (${r.cx}, ${r.cy})`);
console.log('console errors:', errors.length);
if (errors.length) console.log(errors.slice(0,3));
await b.close();
