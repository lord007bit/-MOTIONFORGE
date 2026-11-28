import { chromium } from '@playwright/test';
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.goto('http://127.0.0.1:5199/');
await page.getByRole('button', { name: 'Create a project' }).first().click();
await page.waitForTimeout(1500);
await page.getByRole('button', { name: 'New 3D layer' }).first().click();
await page.waitForTimeout(2000);
await page.getByTestId('toggle-3d-viewport').click();
await page.waitForTimeout(5000);

const report = await page.evaluate(() => {
  const c = document.querySelector('canvas[class*="vp3d"]');
  if (!c) return { error: 'no 3d canvas' };
  // Reading a WebGPU-presented canvas via 2d context will fail; use toDataURL then decode via bitmap.
  return { w: c.width, h: c.height, ctx2d: !!c.getContext('2d'), dataUrlLen: (() => { try { return c.toDataURL().length; } catch (e) { return 'throws: ' + e.message.slice(0,60); } })() };
});
console.log('canvas report:', JSON.stringify(report));

// Screenshot just that canvas region and count colours.
const box = await page.locator('canvas[class*="vp3d"]').boundingBox();
console.log('bbox:', box);
await page.screenshot({ path: 'tmp/3d-canvas-crop.png', clip: box });
await browser.close();
