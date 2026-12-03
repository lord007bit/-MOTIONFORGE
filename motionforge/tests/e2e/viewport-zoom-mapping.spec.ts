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

/** How much of the render canvas carries ink, read straight from the canvas. */
async function litPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector('canvas[data-render-status]') as HTMLCanvasElement | null;
    if (!canvas) return -1;
    const scratch = document.createElement('canvas');
    scratch.width = canvas.width;
    scratch.height = canvas.height;
    const ctx = scratch.getContext('2d');
    if (!ctx) return -1;
    ctx.drawImage(canvas, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let lit = 0;
    for (let i = 0; i < data.length; i += 4) {
      if ((data[i] ?? 0) + (data[i + 1] ?? 0) + (data[i + 2] ?? 0) > 150) lit += 1;
    }
    return lit;
  });
}

/**
 * The composition must be drawn at every zoom, not only when the canvas happens to be
 * exactly composition-sized.
 *
 * The closing composite samples its source target full-frame. The shader used to map
 * destination pixels to source pixels 1:1 and bounded the read by the source's own
 * dimensions, so a canvas smaller than the composition sampled only the top-left corner
 * of the 1920×1080 frame. The sample project's card sits at (960, 540) — outside that
 * corner — and disappeared entirely, while the CPU reference rendered it at 202 792
 * pixels.
 *
 * Measured before the fix, on the sample project:
 *
 *   33 %  →  0 lit pixels      67 %  →  0 lit pixels      100 %  →  9 612 lit pixels
 *
 * 100 % was the only working case, because 100 % is the only zoom at which the canvas is
 * the size of the composition. A test at 100 % would have passed throughout.
 */
test.describe('the viewport maps the composition onto the canvas at every zoom', () => {
  test('the sample project is drawn at 33 %, 67 % and 100 % zoom', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Open the sample project' }).first().click();
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute(
      'data-render-status',
      'ready',
      { timeout: 20_000 },
    );
    await waitForPresented(page, async () => String(await litPixels(page)));

    const toolbar = page.getByRole('toolbar', { name: 'Viewport controls' });
    const zoomIn = toolbar.getByRole('button', { name: 'Zoom in' });
    /** One zoom step: the readout changes, then the new surface is presented. */
    const zoomOnce = async (): Promise<void> => {
      const before = await toolbar.innerText();
      await zoomIn.click();
      await expect(toolbar).not.toHaveText(before);
    };

    /** Every step must draw something. A single zoom is not evidence of a mapping. */
    const at33 = await litPixels(page);
    expect(at33, 'nothing drawn at 33 %').toBeGreaterThan(500);

    await zoomOnce();
    await waitForPresented(page, async () => String(await litPixels(page)));
    const at67 = await litPixels(page);
    expect(at67, 'nothing drawn at 67 %').toBeGreaterThan(800);

    await zoomOnce();
    await waitForPresented(page, async () => String(await litPixels(page)));
    const at100 = await litPixels(page);
    expect(at100, 'nothing drawn at 100 %').toBeGreaterThan(1_500);
  });
});
