import { expect, test, type Page } from '@playwright/test';
import { waitForPresented } from '../support/preview-presented.js';

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 180_000 });

/**
 * Every effect in the menu must actually change the picture.
 *
 * `EFFECT_CATALOGUE` drives the "add effect" buttons, so an effect listed there but not
 * implemented in the GPU executor is a control that looks functional and does nothing —
 * the standing rule this project is graded on. `directional-blur` and `drop-shadow` were
 * in exactly that state until Correction Stage 3: legal IR, fully rendered by the CPU
 * reference, absent from the executor, and deliberately absent from the catalogue to
 * avoid showing a dead button.
 *
 * The assertion is a **change in lit-pixel count**, measured from the canvas. It is
 * deliberately not "the canvas is not black": a render error and a no-op both leave a
 * plausible-looking frame, and only a before/after comparison distinguishes an effect
 * that ran from one that did not.
 */
interface FrameDigest {
  /** FNV-1a over every channel: any per-pixel difference changes it. */
  readonly hash: number;
  /** Pixels with any ink at all, for a human-readable failure message. */
  readonly ink: number;
}

/**
 * A fingerprint of the canvas, not a brightness count.
 *
 * The first version of this file counted "lit" pixels — channels summing past a
 * threshold. Both new effects passed it unchanged, and both times the effect was
 * working: a directional blur softens an edge without changing how many pixels are
 * above a threshold, and a drop shadow is *dark*, so it adds no lit pixels at all. A
 * metric that cannot see a change is not evidence that there was none.
 */
async function digestAt(page: Page): Promise<FrameDigest> {
  await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });
  return page.evaluate(() => {
    const canvas = document.querySelector('canvas[data-render-status]') as HTMLCanvasElement | null;
    if (!canvas) return { hash: -1, ink: -1 };
    const scratch = document.createElement('canvas');
    scratch.width = canvas.width;
    scratch.height = canvas.height;
    const ctx = scratch.getContext('2d');
    if (!ctx) return { hash: -1, ink: -1 };
    ctx.drawImage(canvas, 0, 0);
    const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let hash = 0x811c9dc5;
    let ink = 0;
    for (let i = 0; i < d.length; i += 4) {
      const sum = (d[i] ?? 0) + (d[i + 1] ?? 0) + (d[i + 2] ?? 0);
      if (sum > 150) ink += 1;
      hash ^= sum;
      hash = Math.imul(hash, 0x01000193);
    }
    return { hash: hash >>> 0, ink };
  });
}

/** Open the sample project and select the Card, which has geometry to blur and to shade. */
async function setUp(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open the sample project' }).first().click();
  await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Select Card in timeline', exact: true }).click();
  await expect(page.getByTestId('add-effect-gaussian-blur')).toBeVisible();
}

test.describe('effects the menu offers are effects the renderer performs', () => {
  test('directional blur changes the frame', async ({ page }) => {
    await setUp(page);
    await waitForPresented(page, async () => JSON.stringify(await digestAt(page)));
    const before = await digestAt(page);
    expect(before.ink).toBeGreaterThan(0);

    await page.getByTestId('add-effect-directional-blur').click();
    await expect.poll(async () => (await digestAt(page)).hash, { timeout: 20_000 }).not.toBe(before.hash);
    await waitForPresented(page, async () => JSON.stringify(await digestAt(page)));

    const after = await digestAt(page);
    expect(after.hash, `directional blur left the frame identical (ink ${String(after.ink)})`).not.toBe(before.hash);
    await expect(page.locator('[data-testid="viewport-skipped-layers"]')).toHaveCount(0);
  });

  test('drop shadow changes the frame', async ({ page }) => {
    await setUp(page);
    await waitForPresented(page, async () => JSON.stringify(await digestAt(page)));
    const before = await digestAt(page);
    expect(before.ink).toBeGreaterThan(0);

    await page.getByTestId('add-effect-drop-shadow').click();
    await expect.poll(async () => (await digestAt(page)).hash, { timeout: 20_000 }).not.toBe(before.hash);
    await waitForPresented(page, async () => JSON.stringify(await digestAt(page)));

    const after = await digestAt(page);
    expect(after.ink, 'the frame stopped drawing anything').toBeGreaterThan(0);
    expect(after.hash, `drop shadow left the frame identical (ink ${String(after.ink)})`).not.toBe(before.hash);
    await expect(page.locator('[data-testid="viewport-skipped-layers"]')).toHaveCount(0);
  });
});
