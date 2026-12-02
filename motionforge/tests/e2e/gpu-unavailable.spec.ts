import { expect, test, type Page } from '@playwright/test';

/**
 * Behaviour when WebGPU cannot be used.
 *
 * This file exists separately because it needs different launch arguments from
 * the rest of the GPU suite, and Playwright only accepts `launchOptions` at the
 * top level of a file.
 *
 * Chromium on this platform needs Vulkan (or SwiftShader) for WebGPU, so
 * omitting it makes `requestAdapter()` return null — the same observable shape
 * as a blocklisted GPU or a machine with no suitable backend. That is a real
 * failure, not a patched global: patching `navigator.gpu` on the page would not
 * affect the render worker's own global scope, and the app would (correctly)
 * still report a working device.
 */

test.use({
  launchOptions: { args: ['--enable-unsafe-webgpu', '--disable-features=Vulkan', '--no-sandbox'] },
});

const createProject = async (page: Page): Promise<void> => {
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
};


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

test('without a usable adapter the app stays usable and says so honestly', async ({ page }) => {
  // Launch Chromium without the Vulkan backend it needs on this platform. The
  // effect is real rather than simulated: `requestAdapter()` returns null, the
  // same shape as a blocklisted GPU. Patching `navigator.gpu` on the page would
  // not be equivalent — the render worker has its own global scope and keeps
  // working, which would make the test prove nothing.
  await page.goto('/');
  await createProject(page);

  const canvas = page.locator('canvas[data-render-status]');
  await expect(canvas).toHaveAttribute('data-render-status', 'unavailable', { timeout: 20_000 });

  // The reason must be stated, and it must be the adapter one rather than a
  // generic failure: an honest message is the requirement.
  await expect(page.getByTestId('viewport-caption')).toContainText(/No WebGPU adapter|unavailable/i);
  await expect(page.getByTestId('viewport-caption')).not.toContainText('Ready');

  await expect(page.getByTestId('viewport-caption')).toContainText('No rendering fallback');
  await page.getByRole('button', { name: 'Export media', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start export', exact: true })).toBeDisabled();
  await expect(page.getByText('Media export requires a ready WebGPU renderer.')).toBeVisible();

  // The rest of the workspace must keep working. This is what fails if the
  // renderer takes the whole region down with it.
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await addSolidLayer(page);
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
  await expect(page.locator('canvas[data-render-status]')).toBeVisible();
});
