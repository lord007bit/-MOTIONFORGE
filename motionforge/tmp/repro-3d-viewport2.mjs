import { chromium } from '@playwright/test';
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.goto('http://127.0.0.1:5199/');
await page.getByRole('button', { name: 'Create a project' }).first().click();
await page.waitForTimeout(1500);
await page.getByRole('button', { name: 'New 3D layer' }).first().click();
await page.waitForTimeout(2500);
await page.getByTestId('toggle-3d-viewport').click();
await page.waitForTimeout(5000);
const canv = await page.evaluate(() => [...document.querySelectorAll('canvas')].map(c => ({ w: c.width, h: c.height, cls: (c.className||'').toString().slice(0,26) })));
console.log('canvases:', JSON.stringify(canv));
const status = await page.evaluate(() => {
  const n = [...document.querySelectorAll('*')].find(e => /3D|scene/i.test(e.getAttribute?.('data-testid') || ''));
  return document.body.innerText.match(/[^\n]*3D[^\n]*/g)?.slice(0,6);
});
console.log('3D mentions:', status);
await page.screenshot({ path: 'tmp/3d-viewport-open.png' });
await browser.close();
