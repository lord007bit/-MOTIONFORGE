import { chromium } from '@playwright/test';
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.goto('http://127.0.0.1:5199/');
await page.getByRole('button', { name: 'Create a project' }).first().click();
await page.waitForTimeout(1500);
await page.getByRole('button', { name: 'New 3D layer' }).first().click();
await page.waitForTimeout(4000);
await page.screenshot({ path: 'tmp/3d-in-main.png' });
// Is there a separate 3D viewport region?
const regions = await page.evaluate(() => [...document.querySelectorAll('[aria-label]')].map(e => e.getAttribute('aria-label')));
console.log('regions:', regions.filter(r => /3d|scene|viewport/i.test(r)));
console.log('\nmain viewport text:', (await page.locator('main').innerText()).replace(/\n+/g, ' | ').slice(0, 250));
const canvases = await page.evaluate(() => [...document.querySelectorAll('canvas')].map(c => ({ w: c.width, h: c.height, cls: (c.className||'').toString().slice(0,30) })));
console.log('\ncanvases:', JSON.stringify(canvases));
await browser.close();
