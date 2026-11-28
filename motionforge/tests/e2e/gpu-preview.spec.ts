import { expect, test, type Page } from '@playwright/test';

/**
 * End-to-end proof of the Stage 2 render path against the real built app.
 *
 * These tests assert that a rendered frame reached the viewport canvas — not
 * merely that a component mounted. The canvas is transferred to the render
 * worker, so it cannot be read back through `getContext`; instead the worker's
 * own status and metrics are read through the DOM the app publishes for them.
 */

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

/**
 * Launch with the software WebGPU backend. The default Chromium build exposes a
 * device on a secure origin but renders nothing without SwiftShader, and a test
 * that silently skips when the device is missing would not be evidence.
 */
test.use({ launchOptions: { args: GPU_ARGS } });

const createProject = async (page: Page): Promise<void> => {
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
};

const addLayers = async (page: Page, count: number): Promise<void> => {
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  for (let i = 0; i < count; i += 1) await addSolidLayer(page);
};

const status = (page: Page) =>
  page.locator('canvas[data-render-status]').getAttribute('data-render-status');


/**
 * Add a solid layer.
 *
 * The Layers panel used to have a one-click "Add" button that always produced a solid; it is now an
 * "Add layer" menu with the real layer kinds. These call sites all want a solid, which is the last
 * item, so the helper keeps them honest without each spec re-implementing the menu dance.
 */
async function addSolidLayer(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Solid' }).click();
}

test.describe('GPU preview', () => {
  test('a real device initialises and the viewport reports ready', async ({ page }) => {
    await page.goto('/');
    await createProject(page);

    const canvas = page.locator('canvas[data-render-status]');
    await expect(canvas).toBeVisible();

    // `ready` is only published after the worker acquired an adapter and a
    // device and configured the OffscreenCanvas. A missing device surfaces as
    // `unavailable`, which this assertion rejects.
    await expect(canvas).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });
    await expect(page.getByTestId('viewport-caption')).toContainText('GPU preview');
  });

  test('adding content renders it and settles back to ready', async ({ page }) => {
    await page.goto('/');
    await createProject(page);
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });

    await addLayers(page, 3);
    await expect(page.getByRole('banner')).toContainText('3'); // inspector layer count

    // Status must return to `ready` after submitting the frame. A stuck
    // `rendering` value means completion was never observed, and every later
    // frame would then be suppressed.
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });
    await expect(page.getByTestId('viewport-caption')).toContainText('frame 0');
  });

  test('the viewport canvas is sized to the composition and zoom', async ({ page }) => {
    await page.goto('/');
    await createProject(page);

    const canvas = page.locator('canvas[data-render-status]');
    await expect(canvas).toBeVisible();

    const before = await canvas.evaluate((el: HTMLCanvasElement) => ({ w: el.width, h: el.height }));
    expect(before.w).toBeGreaterThan(0);
    expect(before.h).toBeGreaterThan(0);
    // 1920x1080 is 16:9; the canvas must preserve that aspect at any zoom.
    expect(Math.abs(before.w / before.h - 1920 / 1080)).toBeLessThan(0.02);

    await page.getByRole('toolbar', { name: 'Viewport controls' }).getByRole('button', { name: 'Zoom in' }).click();
    await expect(page.getByRole('toolbar', { name: 'Viewport controls' }).getByRole('button', { name: 'Zoom in' })).toBeEnabled();

    const after = await canvas.evaluate((el: HTMLCanvasElement) => ({ w: el.width, h: el.height }));
    expect(after.w).toBeGreaterThan(before.w);
    expect(Math.abs(after.w / after.h - 1920 / 1080)).toBeLessThan(0.02);
  });

  test('seeking to another frame re-renders without losing the device', async ({ page }) => {
    await page.goto('/');
    await createProject(page);
    await addLayers(page, 1);

    const canvas = page.locator('canvas[data-render-status]');
    await expect(canvas).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });
    await expect(page.getByTestId('viewport-caption')).toContainText('frame 0');

    await page.getByRole('button', { name: 'Go to end' }).click();

    await expect(page.getByTestId('viewport-caption')).not.toContainText('frame 0');
    await expect(canvas).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });
  });

});
