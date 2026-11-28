import { expect, test, type Page } from '@playwright/test';

/**
 * P3 — three.js × GPU device-sharing feasibility.
 *
 * The architecture proposal marks this UNCERTAIN (line 324) and the approved
 * ownership model requires `@mf/gpu` to own the device. These tests answer the
 * question with a real device and real pixels instead of a documentation claim:
 *
 *  - three renders using the device we created (identity comparison, not "no
 *    error was thrown");
 *  - the pixels it produced are the colour we asked for;
 *  - our device is still usable afterwards, and survives `renderer.dispose()`.
 *
 * This is a feasibility probe, not a 3D subsystem. Nothing in `apps/` or
 * `packages/` imports three: only this fixture does.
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
  await page.goto('/gpu-fixtures/p3-three.html');
  await page.waitForFunction(() => typeof window.__p3Fixture !== 'undefined', undefined, { timeout: 30_000 });
  return page.evaluate(() => window.__p3Fixture!.run());
};

test.describe('P3: three.js device sharing', () => {
  test('three renders with the GPUDevice that @mf/gpu owns', async ({ page }) => {
    const r = await run(page);
    expect(r.ok, `stage=${r.stage} message=${r.message ?? ''}`).toBe(true);

    // The identity check is the whole point: `backend.device === ours`. An
    // implementation that quietly acquired its own device would still render,
    // so a "did it draw" assertion alone would not detect the violation.
    expect(r.deviceIdentityPreserved).toBe(true);
    expect(r.sharedDevice).toBe(true);
  });

  test('the shared-device render produces the expected pixels', async ({ page }) => {
    const r = await run(page);
    expect(r.ok).toBe(true);

    // A PlaneGeometry(2,2) under an orthographic frustum of [-1,1] covers the
    // entire viewport, so a magenta material means every sampled pixel is
    // magenta. Readback is bgra8unorm: B=255, G=0, R=255, A=255.
    expect(r.centre).toEqual([255, 0, 255, 255]);
    expect(r.corner).toEqual([255, 0, 255, 255]);
  });

  test('our device survives three rendering and disposing', async ({ page }) => {
    const r = await run(page);
    expect(r.ok).toBe(true);

    // If three took ownership it would destroy the device on dispose, and these
    // would be false. This is what makes the ownership model safe in practice.
    expect(r.ownDeviceStillUsable).toBe(true);
    expect(r.deviceSurvivedThreeDispose).toBe(true);
  });

  test('records the environment and measured limits for the report', async ({ page }) => {
    const r = await run(page);
    expect(r.ok).toBe(true);

    expect(r.threeRevision).toBe('0.187.0');
    expect(r.format).toBe('bgra8unorm');
    expect(r.limits.maxTextureDimension2D).toBeGreaterThan(0);
    expect(r.limits.maxBufferSize).toBeGreaterThan(0);
    // Timings are recorded, not asserted: this is a software rasteriser and
    // treating its frame times as a performance result would be misleading.
    expect(r.timings.renderMs).toBeGreaterThanOrEqual(0);
  });
});
