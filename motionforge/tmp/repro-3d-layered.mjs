import { chromium } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const ctx = await browser.newContext({ acceptDownloads: true });
const page = await ctx.newPage({ viewport: { width: 1600, height: 1000 } });
await page.goto('http://127.0.0.1:5199/');
await page.getByRole('button', { name: 'Create a project' }).first().click();
await page.waitForTimeout(1500);
await page.getByRole('button', { name: 'Add a shape layer: rect' }).first().click();
await page.waitForTimeout(1000);
await page.getByRole('button', { name: 'New 3D layer' }).first().click();
await page.waitForTimeout(2500);
await page.getByRole('button', { name: 'Export panel' }).click();
await page.waitForTimeout(1200);
const dl = page.waitForEvent('download', { timeout: 90000 }).catch(() => null);
await page.getByRole('button', { name: /^Still \(PNG\)$/ }).click();
for (let i = 0; i < 40; i++) {
  await page.waitForTimeout(1000);
  const t = await page.getByTestId('export-queue').innerText().catch(() => '');
  if (/Done|Failed/.test(t)) { console.log('job:', t.replace(/\n/g,' | ').slice(0,200)); break; }
}
const save = page.getByTestId('export-queue').getByRole('button', { name: 'Save' });
if (await save.count()) { await save.first().click(); const d = await dl; if (d) { fs.writeFileSync('tmp/repro-3d-layered.png', fs.readFileSync(await d.path())); console.log('saved'); } }
await browser.close();
