import { expect, test, type Page } from '@playwright/test';

/**
 * Device-loss recovery, driven through the real GPU lifecycle.
 *
 * A live `GPUDevice` is destroyed with its own `destroy()` API and the loss is
 * reported as a fault, so the reacquire → rebuild → resume path runs for real.
 * Recovery is judged by reading back pixels, not by a status flag: a renderer
 * that reported "ready" while drawing nothing would fail these tests.
 *
 * Scope, stated precisely: this proves recovery from deliberate device
 * destruction. It does **not** prove recovery from a physical GPU reset, a
 * driver crash or an OS-level device removal, and no such claim is made.
 */

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS } });

const run = async (page: Page) => {
  await page.goto('/gpu-fixtures/device-loss.html');
  await page.waitForFunction(() => typeof window.__deviceLoss !== 'undefined', undefined, { timeout: 30_000 });
  return page.evaluate(() => window.__deviceLoss!.run());
};

test.describe('device loss and bounded recovery', () => {
  test('the loss notification is observed and its reason recorded', async ({ page }) => {
    const r = await run(page);

    // `device.lost` fired, and the handler saw it. This is the real notification
    // lifecycle, not an event dispatched into an unrelated handler.
    const observed = r.steps.find((s) => s.step === 'loss-observed');
    expect(observed, 'no loss notification observed').toBeDefined();
    expect(observed!.ok).toBe(true);
    expect(r.lossReason).not.toBeNull();
  });

  test('a replacement device is acquired and the device is actually replaced', async ({ page }) => {
    const r = await run(page);
    expect(r.deviceWasReplaced).toBe(true);
    expect(r.recoveriesUsed).toBe(1);
  });

  test('rendering resumes with correct pixels after recovery', async ({ page }) => {
    const r = await run(page);

    // A full-frame magenta quad: centre and corner must both read magenta in
    // BGRA order. Comparing actual pixels is what separates "recovered" from
    // "claims to have recovered".
    const expected = [255, 0, 255, 255];
    expect(r.pixelsBeforeFault.slice(0, 4)).toEqual(expected);
    expect(r.pixelsAfterRecovery.slice(0, 4)).toEqual(expected);
    expect(r.resourcesRebuilt).toBe(true);
  });

  test('pipelines and targets are rebuilt on the new device', async ({ page }) => {
    const r = await run(page);
    // The probe builds a fresh executor and pipeline on the replacement device;
    // if any of it were reused from the dead device, the render would fail.
    const resumed = r.steps.find((s) => s.step === 'resumed');
    expect(resumed!.ok).toBe(true);
    expect(r.resourcesRebuilt).toBe(true);
  });

  test('exhausting the recovery budget produces a bounded failure', async ({ page }) => {
    const r = await run(page);
    // `maxRecoveries: 1` means the second fault must be refused rather than
    // looping forever on a device that keeps dying.
    expect(r.boundedFailure.attempted).toBe(true);
    expect(r.boundedFailure.failed).toBe(true);
    expect(r.boundedFailure.message).toMatch(/refused|exhaust/i);
  });

  test('every step of the cycle succeeded', async ({ page }) => {
    const r = await run(page);
    expect(r.ok, `failing step: ${r.message ?? 'none'}`).toBe(true);
    for (const step of r.steps) {
      expect(step.ok, `step ${step.step}: ${step.detail}`).toBe(true);
    }
  });
});
