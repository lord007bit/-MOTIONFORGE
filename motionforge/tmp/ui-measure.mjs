import { chromium } from '@playwright/test';
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.goto('http://127.0.0.1:5199/');
await page.getByRole('button', { name: 'Create a project' }).first().click();
await page.waitForTimeout(2000);
await page.getByRole('button', { name: 'Add a shape layer: rect' }).first().click();
await page.waitForTimeout(1000);
const m = await page.evaluate(() => {
  const find = (re) => [...document.querySelectorAll('div')].find(d => re.test(d.className || ''));
  const r = (el) => el ? { w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height), scrollH: el.scrollHeight } : null;
  return { left: r(find(/_leftArea/)), center: r(document.querySelector('main')), right: r(find(/_rightArea/)), bottom: r(find(/_bottomArea/)) };
});
console.log(JSON.stringify(m, null, 2));
await page.screenshot({ path: 'tmp/ui-right.png' });
await browser.close();
