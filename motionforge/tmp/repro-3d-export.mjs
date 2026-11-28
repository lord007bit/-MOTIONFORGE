import { chromium } from '@playwright/test';
import fs from 'node:fs';

const browser = await chromium.launch({
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'],
});
const ctx = await browser.newContext({ acceptDownloads: true });
const page = await ctx.newPage({ viewport: { width: 1600, height: 1000 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 200)));

await page.goto('http://127.0.0.1:5199/');
await page.getByRole('button', { name: 'Create a project' }).first().click();
await page.waitForTimeout(1500);

// Add a 3D layer (a lit cube + camera). This is visible in the viewport.
await page.getByRole('button', { name: 'New 3D layer' }).first().click();
await page.waitForTimeout(3000);
console.log('--- after adding 3D layer, viewport status:');
console.log((await page.locator('main').innerText()).replace(/\n+/g, ' | ').slice(0, 300));

// Export a still.
await page.getByRole('button', { name: 'Export panel' }).click();
await page.waitForTimeout(1500);
const dl = page.waitForEvent('download', { timeout: 90000 }).catch(() => null);
await page.getByRole('button', { name: /^Still \(PNG\)$/ }).click();

for (let i = 0; i < 60; i++) {
  await page.waitForTimeout(1000);
  const t = await page.getByTestId('export-queue').innerText().catch(() => '');
  if (/Done|Failed|Cancelled|Skipped/.test(t)) { console.log('\n--- job terminal @' + (i + 1) + 's:'); console.log(t.replace(/\n/g, ' | ')); break; }
  if (i === 59) console.log('\n--- job NEVER TERMINATED:', t.replace(/\n/g, ' | '));
}

const save = page.getByTestId('export-queue').getByRole('button', { name: 'Save' });
if (await save.count()) {
  await save.first().click();
  const d = await dl;
  if (d) {
    const b = fs.readFileSync(await d.path());
    fs.writeFileSync('tmp/repro-3d.png', b);
    console.log('\n--- saved', b.length, 'bytes -> tmp/repro-3d.png');
  }
} else {
  console.log('\n--- NO SAVE BUTTON (job did not succeed)');
}
console.log('\n--- full queue text:');
console.log((await page.getByTestId('export-queue').innerText()).replace(/\n/g, ' | '));
await browser.close();
