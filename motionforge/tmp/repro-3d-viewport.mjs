import { chromium } from '@playwright/test';
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.goto('http://127.0.0.1:5199/');
await page.getByRole('button', { name: 'Create a project' }).first().click();
await page.waitForTimeout(1500);
await page.getByRole('button', { name: 'New 3D layer' }).first().click();
await page.waitForTimeout(2500);
// Open the 3D viewport toggle in the 3D panel
const toggle = page.getByRole('button', { name: /3D viewport|Show 3D|Open 3D|viewport/i });
console.log('toggle candidates:', await toggle.count());
const labels = await page.locator('button').evaluateAll(bs => bs.map(b => b.textContent.trim() || b.getAttribute('aria-label')).filter(Boolean).filter(t => /3d/i.test(t)));
console.log('3D-ish buttons:', labels);
if (labels.length) {
  await page.getByRole('button', { name: labels[0], exact: true }).first().click();
  await page.waitForTimeout(4000);
  const canv = await page.evaluate(() => [...document.querySelectorAll('canvas')].map(c => ({ w: c.width, h: c.height, cls: (c.className||'').toString().slice(0,26) })));
  console.log('canvases after toggle:', JSON.stringify(canv));
  await page.screenshot({ path: 'tmp/3d-viewport-open.png' });
}
await browser.close();
