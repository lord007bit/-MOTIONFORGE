import { chromium } from '@playwright/test';
import { writeFileSync, mkdirSync } from 'node:fs';
const b = await chromium.launch({ args:['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const p = await b.newPage();
await p.goto('http://127.0.0.1:5199/gpu-fixtures/ref-compare.html');
await p.waitForFunction(() => typeof window.__refCompare !== 'undefined', undefined, { timeout: 20000 });
const r = await p.evaluate(() => window.__refCompare.run());
mkdirSync('docs/evidence/reference', { recursive: true });
for (const pair of r.pngs) {
  writeFileSync(`docs/evidence/reference/${pair.name}-reference.png`, Buffer.from(pair.reference.split(',')[1],'base64'));
  writeFileSync(`docs/evidence/reference/${pair.name}-gpu.png`, Buffer.from(pair.gpu.split(',')[1],'base64'));
}
console.log('saved', r.pngs.length*2, 'images; maxDelta', r.globalMaxDelta);
await b.close();
