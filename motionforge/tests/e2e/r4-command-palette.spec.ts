/**
 * R4 UX track: the command palette (F1) runs commands by keyboard and shows the keyboard map.
 */
import { expect, test } from '@playwright/test';

test.use({
  launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'] },
  viewport: { width: 1600, height: 1000 },
});

test('F1 opens the palette; typing and Enter run a command; the keyboard map is searchable', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.locator('[data-graph="open"]')).toHaveCount(1);

  await page.locator('body').click({ position: { x: 5, y: 500 } });
  await page.keyboard.press('F1');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  const search = palette.getByRole('combobox', { name: 'Search commands and shortcuts' });
  await expect(search).toBeFocused();

  // The keyboard map answers "how do I…" for panel keys too.
  await search.fill('nudge');
  await expect(palette.getByRole('region', { name: 'Keyboard map' })).toContainText('Alt');
  await search.fill('graph editor');
  await expect(palette.getByRole('option', { name: /Toggle graph editor/ })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
  await expect(page.locator('[data-graph="closed"]'), 'the command ran').toHaveCount(1);

  // Also in the Help menu; Escape closes.
  await page.getByRole('button', { name: 'Help' }).click();
  await page.getByRole('menuitem', { name: /Command palette/ }).click();
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
});
