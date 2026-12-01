import { expect, test } from '@playwright/test';

/**
 * R2.4 / BUG-03 on a real WebGPU device (SwiftShader in CI): a change to the green channel alone
 * must reach the screen. The unit test proves the key changes; this proves the executor's texture
 * cache acts on it.
 */
test('a green-only pixel change is re-uploaded, not served from the texture cache', async ({ page }) => {
  await page.goto('/gpu-fixtures/texture-invalidation.html');
  await page.waitForFunction(() => typeof window.__textureInvalidation !== 'undefined', undefined, { timeout: 15_000 });
  const result = await page.evaluate(() => window.__textureInvalidation!.run());
  expect(result.ok, result.message).toBe(true);
  // Red and blue are unchanged; green follows the new pixels (±2 for sRGB rounding).
  expect(Math.abs(result.first!.r - result.second!.r)).toBeLessThanOrEqual(2);
  expect(Math.abs(result.first!.g - 30)).toBeLessThanOrEqual(2);
  expect(Math.abs(result.second!.g - 220), `second frame green was ${String(result.second!.g)}`).toBeLessThanOrEqual(2);
  expect(result.keys![0]).not.toBe(result.keys![1]);
});
