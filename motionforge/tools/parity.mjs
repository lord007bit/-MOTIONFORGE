/** Measure CPU/GPU parity for the particle integrator. Writes JSON evidence. */
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';

const OUT = 'docs/evidence/stage8';
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({
  args: ['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'],
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(process.env.PARITY_URL ?? 'http://127.0.0.1:5199/gpu-fixtures/particle-parity.html');
await page.waitForFunction('globalThis.__parityReady === true', null, { timeout: 120000 });
const rows = await page.evaluate(async () => {
  const mod = await import('/gpu-fixtures/particle-parity.ts');
  return mod.measureParity([256, 1024, 4096], [1, 10, 60, 300]);
});
await browser.close();
writeFileSync(`${OUT}/parity.json`, JSON.stringify({ measuredAt: new Date().toISOString(), errors, rows }, null, 2));
console.log('count | steps | max|Δy| | max|Δvy| | adapter');
console.log('------|-------|---------|----------|--------');
for (const r of rows) {
  console.log(`${String(r.capacity).padStart(5)} | ${String(r.steps).padStart(5)} | ${r.maxAbsDeltaY.toExponential(3)} | ${r.maxAbsDeltaVy.toExponential(3)} | ${r.adapter}${r.software ? ' (SOFTWARE)' : ''}`);
}
if (errors.length) console.log('errors:', errors.slice(0, 3));
