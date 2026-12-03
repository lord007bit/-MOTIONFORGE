import { test, expect, type Page } from '@playwright/test';
import { waitForPresented } from '../support/preview-presented.js';

/**
 * The first frame after a project opens must actually reach the canvas, and a
 * resize must not leave the canvas blank.
 *
 * A cleared swap chain is invisible to every other assertion in the suite: the
 * snapshot still says `ready`, the caption still prints a compile time, and the
 * skipped-layer notice is empty. Only counting non-black pixels proves the scene
 * is on screen.
 */
const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 180_000 });

/** Non-black pixel count of the artboard, measured from a real screenshot. */
async function nonBlackPixels(page: Page): Promise<number> {
  const box = await page.getByTestId('viewport-artboard').boundingBox();
  if (!box) throw new Error('the artboard is not laid out');
  const shot = await page.screenshot({ clip: box });
  return page.evaluate(async (data: string) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let lit = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i]! + px[i + 1]! + px[i + 2]! > 30) lit += 1;
    return lit;
  }, shot.toString('base64'));
}

test.describe('the viewport repaints when the surface changes', () => {
  test('the sample project is drawn on the first frame, with no further interaction', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Open the sample project' }).first().click();
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute(
      'data-render-status',
      'ready',
      { timeout: 20_000 },
    );
    /**
     * Settle, then measure. The card is 720×420 composition pixels on a
     * 1920×1080 canvas shown at 33 %, so it covers well over 20 000 device
     * pixels; a blank surface scores in the hundreds.
     */
    await expect.poll(() => nonBlackPixels(page), { timeout: 20_000 }).toBeGreaterThan(20_000);
  });

  test('resizing the viewport does not leave the canvas blank', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Open the sample project' }).first().click();
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute(
      'data-render-status',
      'ready',
      { timeout: 20_000 },
    );
    await expect.poll(() => nonBlackPixels(page), { timeout: 20_000 }).toBeGreaterThan(20_000);
    const before = await nonBlackPixels(page);
    expect(before).toBeGreaterThan(20_000);

    /**
     * Zooming changes the canvas's backing-buffer size, which reconfigures the swap
     * chain and therefore clears it. The document has not changed, so nothing in
     * `Viewport` re-runs `present` — the loop has to refill the surface itself.
     *
     * A splitter drag was the obvious way to do this and is not: the artboard is
     * sized from the composition, not from the dock, so the buffer never changes and
     * the test passes whether or not the surface is redrawn. Measured, not assumed.
     */
    await page
      .getByRole('toolbar', { name: 'Viewport controls' })
      .getByRole('button', { name: 'Zoom in' })
      .click();
    // Wait for the zoomed surface (a new CSS size) to be presented, then require it not blank.
    await waitForPresented(page, async () => String(await nonBlackPixels(page)));
    expect(await nonBlackPixels(page)).toBeGreaterThan(20_000);
  });
});
