import { expect, test, type Page } from '@playwright/test';

/**
 * P3a — three.js renders into targets **MotionForge owns**.
 *
 * The earlier probe (`p3-three.spec.ts`) answers "can three adopt our device and draw to a
 * canvas". That is necessary but not sufficient for Stage 10: for the 3D result to be a
 * composition source rather than a screenshot, three has to draw into a texture the compositor
 * owns, and the compositor has to be able to read it. This suite tests that, plus the resource
 * ownership that makes it safe.
 *
 * All assertions read bytes back from the device.
 */

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS } });

type ColourResult = {
  ok: boolean;
  stage: string;
  message?: string;
  deviceIdentityPreserved: boolean;
  targetIsMfOwned: boolean;
  targetPixels: { centre: number[]; corner: number[] };
  blitPixels: { centre: number[]; corner: number[] };
  deviceSurvivedThreeDispose: boolean;
  targetSurvivedThreeDispose: boolean;
  diagnostics?: Record<string, unknown>;
  environment: { userAgent: string; maxTextureDimension2D: number };
};

type DepthResult = {
  ok: boolean;
  stage: string;
  message?: string;
  depthIsMfOwned: boolean;
  depthDistinct: boolean;
  depthSampleNear: number;
  depthSampleFar: number;
  colourDrawn: boolean;
  depthSurvivedDispose: boolean;
  depthDiagnostics?: Record<string, unknown>;
};

async function load(page: Page): Promise<void> {
  await page.goto('/gpu-fixtures/p3a-target.html');
  await page.waitForFunction(() => typeof window.__p3aFixture !== 'undefined', undefined, { timeout: 30_000 });
}

const runColour = async (page: Page): Promise<ColourResult> =>
  page.evaluate(() => window.__p3aFixture!.run() as unknown as ColourResult);

const runDepth = async (page: Page): Promise<DepthResult> =>
  page.evaluate(() => window.__p3aFixture!.runDepth() as unknown as DepthResult);

test.describe('P3a: three.js into a MotionForge-owned target', () => {
  test('three adopts our device and draws into our colour texture', async ({ page }) => {
    await load(page);
    const r = await runColour(page);
    expect(r.ok, `stage=${r.stage} message=${r.message ?? ''}`).toBe(true);

    // The device is the one @mf/gpu created, not a second one three opened.
    expect(r.deviceIdentityPreserved).toBe(true);

    // The attachment three rendered into is our GPUTexture (checked through the backend's own
    // texture data, not by trusting a flag we set ourselves).
    expect(r.targetIsMfOwned).toBe(true);
    expect(r.diagnostics?.['externalTexture']).toBe(true);
    expect(r.diagnostics?.['format']).toBe('rgba8unorm');

    /**
     * A magenta box on a dark background. Centre is inside the box, corner is background —
     * both read back from our texture, so this is the rendered result rather than the clear
     * value or a canvas readback.
     */
    expect(r.targetPixels.centre.slice(0, 3)).toEqual([255, 0, 255]);
    expect(r.targetPixels.corner[0]).toBeLessThan(40);
  });

  test('MotionForge blits that texture with its own encoder', async ({ page }) => {
    await load(page);
    const r = await runColour(page);
    expect(r.ok).toBe(true);

    /**
     * The blit uses only `@mf/gpu`'s device and command encoder — no three object participates.
     * Identical pixels on both sides prove the compositor can read what three wrote.
     */
    expect(r.blitPixels.centre).toEqual(r.targetPixels.centre);
    expect(r.blitPixels.corner).toEqual(r.targetPixels.corner);
  });

  test('disposing the three integration destroys neither our device nor our texture', async ({ page }) => {
    await load(page);
    const r = await runColour(page);
    expect(r.ok).toBe(true);
    expect(r.deviceSurvivedThreeDispose).toBe(true);
    expect(r.targetSurvivedThreeDispose).toBe(true);
  });

  test('depth is written into a depth texture MotionForge owns', async ({ page }) => {
    await load(page);
    const r = await runDepth(page);
    expect(r.ok, `stage=${r.stage} message=${r.message ?? ''}`).toBe(true);

    expect(r.depthIsMfOwned).toBe(true);
    expect(r.depthDiagnostics?.['external']).toBe(true);
    expect(r.depthDiagnostics?.['format']).toBe('depth32float');

    // The colour pass really drew, so the depth values are meaningful.
    expect(r.colourDrawn).toBe(true);

    /**
     * Two boxes at different Z produce two different depths. A pass that only *cleared* depth
     * would read the same value everywhere, so this is what distinguishes "depth-aware" from
     * "depth buffer exists". Near box further from 1.0 than the far box.
     */
    expect(r.depthDistinct).toBe(true);
    expect(r.depthSampleNear).toBeLessThan(r.depthSampleFar);
    expect(r.depthSampleNear).toBeGreaterThan(0);
    expect(r.depthSampleNear).toBeLessThan(1);
  });

  test('records the environment the P3 decision was made in', async ({ page }) => {
    await load(page);
    const r = await runColour(page);
    expect(r.ok).toBe(true);
    expect(r.environment.userAgent).toContain('Chrome');
    expect(r.environment.maxTextureDimension2D).toBeGreaterThanOrEqual(8192);
  });
});
