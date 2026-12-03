/**
 * R8.2: keyboard alternatives for the pointer workflows added in R2–R7 (WCAG 2.2 SC 2.1.1, 2.5.7).
 *
 * The audit (`docs/renovation/R8_RESULTS.md`, R8.2) found three gaps:
 *
 * - the 3D view's orbit, pan and zoom were drag and wheel only (the keyboard had four fixed view
 *   presets). On the focused canvas, arrows now orbit, Shift+arrows pan and + / − zoom. Navigation is
 *   not an edit. In the scene-camera view the keys do nothing: that view is the document's camera.
 * - the 2D view panned by drag only. The view now takes focus: arrows pan, + / − zoom, 0 fits.
 * - a dialog whose body scrolls but holds nothing focusable (Keyboard shortcuts) could not be
 *   scrolled from the keyboard. Its body now takes focus when, and only when, it scrolls.
 */
import { expect, test, type Page } from '@playwright/test';
import { observeFor } from '../support/conditions.js';
import { waitForPresented } from '../support/preview-presented.js';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 240_000 });

const canvas = (page: Page) => page.getByTestId('viewport-3d-canvas');
const renders = async (page: Page) => Number(await canvas(page).getAttribute('data-render-count'));
/**
 * The left two-thirds of the 3D canvas, inset past its focus ring (keyboard and programmatic focus
 * draw it differently): the picture, clear of notifications docked at the right and of the hint line.
 */
async function viewShot(page: Page): Promise<Buffer> {
  const box = (await canvas(page).boundingBox())!;
  return page.screenshot({ clip: { x: box.x + 6, y: box.y + 6, width: Math.floor(box.width * 0.66), height: Math.floor(box.height * 0.8) } });
}
const settle = (page: Page) => expect(page.getByTestId('viewport-3d-draw-state')).toHaveAttribute('data-state', 'drawn', { timeout: 120_000 });

async function openScene(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.waitForFunction(() => Boolean((window as unknown as { __mfDocument?: unknown }).__mfDocument), null, { timeout: 60_000 });
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: '3D scene' }).click();
  await page.getByTestId('toggle-3d-viewport').click();
  await expect(page.getByTestId('viewport-3d')).toBeVisible();
  await settle(page);
}

test('the 3D view orbits, pans and zooms from the keyboard, without editing the document [R8.2]', async ({ page }) => {
  await openScene(page);
  await expect(canvas(page)).toHaveAttribute('aria-label', /arrow keys to orbit/);
  await expect(page.getByTestId('viewport-3d')).toContainText('Drag or arrows: orbit');
  await canvas(page).focus();
  await page.evaluate(() => { (window as unknown as { __mfBeforeNav: unknown }).__mfBeforeNav = (window as unknown as { __mfDocument: unknown }).__mfDocument; });

  for (const key of ['ArrowLeft', 'ArrowUp', 'Shift+ArrowRight', 'Shift+ArrowDown', '+', '-']) {
    const before = await renders(page);
    await page.keyboard.press(key);
    await expect.poll(() => renders(page), { message: `${key} redrew the view` }).toBeGreaterThan(before);
    await settle(page);
    await expect(canvas(page)).toBeFocused(); // the key did not move focus away
  }
  expect(await page.evaluate(() => (window as unknown as { __mfBeforeNav: unknown; __mfDocument: unknown }).__mfBeforeNav === (window as unknown as { __mfDocument: unknown }).__mfDocument), 'navigation is not an edit').toBe(true);

  // The scene camera view is the document's camera: the keys leave it alone, and they do not move
  // the editor view behind it either (coming back shows the editor view exactly as it was left).
  await expect(canvas(page)).toBeFocused();
  // The last key's frame may still be in flight when the draw state says "drawn": take the
  // baseline once two consecutive pictures agree.
  await waitForPresented(page, async () => (await viewShot(page)).toString('base64'));
  const editorView = await viewShot(page);
  await page.getByRole('button', { name: 'scene camera' }).click();
  await settle(page);
  const inCamera = await renders(page);
  await canvas(page).focus();
  for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowLeft');
  await observeFor(page, 800, 'an absence: an arrow in the scene-camera view does not redraw');
  expect(await renders(page)).toBe(inCamera);
  await page.getByRole('button', { name: 'scene camera' }).click();
  await settle(page);
  await expect.poll(async () => (await viewShot(page)).equals(editorView), { message: 'the editor view is where it was left' }).toBe(true);
});

test('the 2D view pans and zooms from the keyboard, and 0 fits it again [R8.2]', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
  const view = page.getByRole('group', { name: /^Composition view\. Arrow keys pan/ });
  const artboard = page.locator('[role="img"][aria-label^="Composition "]');
  const zoomLabel = page.getByRole('toolbar', { name: 'Viewport controls' }).locator('[aria-live="polite"]');
  const fit = page.getByRole('button', { name: 'Fit to view' });
  await view.focus();
  const fitted = await zoomLabel.textContent();
  const at = async () => { const b = (await artboard.boundingBox())!; return { x: Math.round(b.x), y: Math.round(b.y) }; };
  const start = await at();

  await page.keyboard.press('ArrowLeft'); // the view moves left: the artboard moves right
  await expect.poll(at).toEqual({ x: start.x + 40, y: start.y });
  await expect(fit).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Shift+ArrowUp');
  await expect.poll(at).toEqual({ x: start.x + 40, y: start.y + 160 });

  await page.keyboard.press('+');
  await expect(zoomLabel).not.toHaveText(fitted ?? '');
  const zoomed = await zoomLabel.textContent();
  await page.keyboard.press('-');
  await expect(zoomLabel).not.toHaveText(zoomed ?? '');

  await page.keyboard.press('0');
  await expect(fit).toHaveAttribute('aria-pressed', 'true');
  await expect(zoomLabel).toHaveText(fitted ?? '');
  await expect.poll(at).toEqual(start);
  await expect(view).toBeFocused();
});

test('at 320 px a 1080p composition fits without the view scrolling, and zooming out stays put [R8.2]', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
  const view = page.getByRole('group', { name: /^Composition view\. Arrow keys pan/ });
  const overflow = () => view.evaluate((el) => ({ x: el.scrollWidth - el.clientWidth, y: el.scrollHeight - el.clientHeight }));
  await expect.poll(overflow, { message: 'the fitted artboard fits its view' }).toEqual({ x: 0, y: 0 });
  const zoomLabel = page.getByRole('toolbar', { name: 'Viewport controls' }).locator('[aria-live="polite"]');
  const fitted = await zoomLabel.textContent();
  expect(Number.parseInt(fitted ?? '', 10), 'fit goes below the 13 % step when it must').toBeLessThan(13);
  const controls = page.getByRole('toolbar', { name: 'Viewport controls' });
  await controls.getByRole('button', { name: 'Zoom out' }).click();
  await expect(zoomLabel).toHaveText(fitted ?? ''); // nothing smaller to go to: not a jump inwards
  await controls.getByRole('button', { name: 'Zoom in' }).click();
  await expect(zoomLabel).toHaveText('13%');
});

test('a dialog body that scrolls takes focus, and one that fits does not [R8.2]', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Help' }).click();
  await page.getByRole('menuitem', { name: /Keyboard shortcuts/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  const body = dialog.getByRole('region', { name: 'Keyboard shortcuts (scrolls)' });
  await expect(body).toBeVisible();
  await page.keyboard.press('Tab'); // from the Close button
  await expect(body).toBeFocused();
  await page.keyboard.press('PageDown');
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Help' }).click();
  await page.getByRole('menuitem', { name: /About/ }).click();
  const about = page.getByRole('dialog', { name: 'About MOTIONFORGE' });
  await expect(about).toBeVisible();
  await expect(about.getByRole('region')).toHaveCount(0);
});
