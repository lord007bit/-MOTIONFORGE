import { chromium } from '@playwright/test';

const browser = await chromium.launch({
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.goto('http://127.0.0.1:5199/');
await page.getByRole('button', { name: 'Create a project' }).first().click();
await page.waitForTimeout(2000);
await page.getByRole('button', { name: 'Add a shape layer: rect' }).first().click();
await page.waitForTimeout(800);

const counts = await page.evaluate(() => ({
  buttons: document.querySelectorAll('button').length,
  inputs: document.querySelectorAll('input,select,textarea').length,
  regions: [...document.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')),
}));
console.log('buttons:', counts.buttons, ' form controls:', counts.inputs);
console.log('\nLABELLED CONTROLS:');
console.log(counts.regions.join('\n'));

await page.screenshot({ path: 'tmp/ui-right.png' });
console.log('\nwrote tmp/ui-right.png');
await browser.close();
