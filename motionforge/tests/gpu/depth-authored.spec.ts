import { expect, test } from '@playwright/test';
test('H-10 authored 2D layer between objects differs from in front of both', async ({ page }) => {
  await page.goto('/gpu-fixtures/depth-authored.html'); await page.waitForFunction(() => !!window.__depthAuthored);
  const between = await page.evaluate(() => window.__depthAuthored.run(5));
  const front = await page.evaluate(() => window.__depthAuthored.run(1));
  console.log('AUTHORED_DEPTH', JSON.stringify({ between: between.counts, front: front.counts }));
  expect(between.counts).toEqual({ '255,0,0,255': 1024, '0,255,0,255': 3072 });
  expect(front.counts).toEqual({ '0,255,0,255': 4096 });
  expect(between.devicesAdded).toBe(2); expect(front.devicesAdded).toBe(2);
  let changed = 0; for(let i=0;i<front.data.length;i+=4) if (front.data.slice(i,i+4).join() !== between.data.slice(i,i+4).join()) changed++;
  expect(changed).toBe(1024);
});
test('transparent inserted layer preserves near object and blends with recovered far surface', async ({ page }) => {
  await page.goto('/gpu-fixtures/depth-authored.html'); await page.waitForFunction(() => !!window.__depthAuthored);
  const result = await page.evaluate(() => window.__depthAuthored.run(5, 0.5));
  console.log('AUTHORED_ALPHA', JSON.stringify(result.counts));
  expect(result.center).toEqual([255,0,0,255]);
  expect(result.corner).toEqual([0,188,188,255]);
});

for (const mode of ['normal','multiply','screen','add','difference','overlay'] as const) {
  test(`depth insertion blend ${mode} agrees with linear CPU oracle`, async ({ page }) => {
    await page.goto('/gpu-fixtures/depth-authored.html'); await page.waitForFunction(() => !!window.__depthAuthored);
    const result = await page.evaluate(mode => window.__depthAuthored.run(5, 0.5, mode), mode);
    expect(result.center).toEqual([255,0,0,255]);
    expect(result.corner).toEqual(result.oracle);
  });
}
test('zero-alpha insertion preserves the full scene', async ({ page }) => {
  await page.goto('/gpu-fixtures/depth-authored.html'); await page.waitForFunction(() => !!window.__depthAuthored);
  const result = await page.evaluate(() => window.__depthAuthored.run(5, 0));
  expect(result.counts).toEqual({ '255,0,0,255': 1024, '0,0,255,255': 3072 });
});
test('out-of-camera-range insertion is refused with a reason', async ({ page }) => {
  await page.goto('/gpu-fixtures/depth-authored.html'); await page.waitForFunction(() => !!window.__depthAuthored);
  const reason = await page.evaluate(async () => { try { await window.__depthAuthored.run(50); return ''; } catch (error) { return String(error); } });
  expect(reason).toContain('strictly between camera near/far');
});
