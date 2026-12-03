import { expect, test, type Page } from '@playwright/test';
import { evidencePath } from '../support/evidence-path.js';
import { observeFor } from '../support/conditions.js';

/**
 * Stage 2 remediation 2E — the remediation interaction recording.
 *
 * One continuous session, recorded as video, walking the exact sequence the
 * brief asks for: open → select → Layers/Inspector sync → toggle visibility →
 * navigate the viewport → updated render. Each step also asserts state, so the
 * recording cannot show something the assertions did not check.
 *
 * The recording is the artefact; the assertions are what make it evidence.
 */

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({
  launchOptions: { args: GPU_ARGS },
  viewport: { width: 1440, height: 900 },
  // Playwright clears its own output directory between runs, so the recording is
  // produced there and copied out afterwards (see `docs/evidence/README.md`).
  video: { mode: 'on', size: { width: 1440, height: 900 } },
});

const artAndZoom = async (page: Page): Promise<{ x: number; y: number; zoom: number }> => {
  const art = await page.locator('div[role="img"]').first().boundingBox();
  if (!art) throw new Error('artboard not found');
  return { x: art.x, y: art.y, zoom: art.width / 1920 };
};

/** Composition-space point → screen point, through the artboard's own box. */
const at = async (page: Page, cx: number, cy: number) => {
  const { x, y, zoom } = await artAndZoom(page);
  return { x: x + cx * zoom, y: y + cy * zoom };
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

test('remediation walkthrough: open, select, sync, toggle, navigate, re-render', async ({ page }) => {
  // Give the recording a readable start rather than a blank first frame.
  await page.goto('/');
  await expect(page.getByRole('banner')).toContainText('MotionForge');

  // 1 — open a project
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  for (let i = 0; i < 3; i += 1) {
    await addSolidLayer(page);
  }
  await expect(page.locator('[data-render-status="ready"]')).toBeVisible({ timeout: 30_000 });
  await observeFor(page, 700, 'recording pace: hold the state long enough for a viewer to read it');

  // 2 — select in the viewport; all three surfaces must agree
  const p0 = await at(page, 130, 130);
  await page.mouse.move(p0.x, p0.y);
  await observeFor(page, 250, 'recording pace: hold the state long enough for a viewer to read it');
  await page.mouse.click(p0.x, p0.y);

  await expect(page.locator('[data-testid="selection-overlay"]')).toHaveCount(1);
  // Two surfaces now show the selection — the Layers panel and the timeline
  // track — because they read one authoritative selection slice. Asserting the
  // Layers panel specifically keeps the check precise while the second selected
  // row is the evidence that cross-surface synchronisation works.
  await expect(
    page.locator('section[aria-labelledby="layers-panel-title"] [role="row"][aria-selected="true"]'),
  ).toHaveCount(1);
  await expect(
    page.locator('[data-testid="timeline"] button[aria-label^="Select "][aria-pressed="true"]'),
  ).toHaveCount(1);
  const selection = page.locator('[data-testid="inspector-selection"]');
  await expect(selection).toContainText('Solid 1');
  // Transform values are editable inputs now, so they are read as control values
  // rather than as text — `toContainText` cannot see inside an <input>.
  await expect(page.getByRole('spinbutton', { name: 'X', exact: true })).toHaveValue('80');
  await observeFor(page, 600, 'recording pace: hold the state long enough for a viewer to read it');

  // 3 — select a different layer from the Layers panel; the viewport follows
  await page.locator('section[aria-labelledby="layers-panel-title"]').getByRole('row', { name: /Solid 3/ }).click();
  await expect(page.locator('[data-testid="inspector-selection"]')).toContainText('Solid 3');
  const selectionPoly = await page
    .locator('[data-testid="selection-overlay"] polygon')
    .first()
    .getAttribute('points');
  // Solid 3 sits at composition [208,208]-[308,308].
  expect(selectionPoly).toContain('208,208');
  await observeFor(page, 600, 'recording pace: hold the state long enough for a viewer to read it');

  // 4 — toggle visibility off, and watch the render drop the layer
  await page.locator('section[aria-labelledby="layers-panel-title"]').getByRole('row', { name: /Solid 3/ }).click();
  await page.getByRole('button', { name: 'Hide Solid 3' }).click();
  await expect(page.getByRole('button', { name: 'Show Solid 3' })).toHaveAttribute('aria-pressed', 'false');
  // The hidden layer leaves the evaluated IR, so its overlay goes with it.
  await expect(page.locator('[data-testid="selection-overlay"]')).toHaveCount(0);
  await observeFor(page, 700, 'recording pace: hold the state long enough for a viewer to read it');

  // 5 — bring it back with undo, which is also the undo proof
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('button', { name: 'Hide Solid 3' })).toHaveAttribute('aria-pressed', 'true');
  await observeFor(page, 700, 'recording pace: hold the state long enough for a viewer to read it');

  // 6 — navigate the viewport: hover, then zoom to change the rendered surface
  const hoverPt = await at(page, 160, 160);
  await page.mouse.move(hoverPt.x, hoverPt.y);
  await expect(page.locator('[data-testid="hover-outline"]')).toHaveCount(1);
  await observeFor(page, 400, 'recording pace: hold the state long enough for a viewer to read it');

  const beforeZoom = await page.evaluate(() => document.querySelector('canvas')?.width ?? 0);
  await page.getByRole('toolbar', { name: 'Viewport controls' }).getByRole('button', { name: /Zoom in/i }).click();
  await expect
    .poll(
      async () => page.evaluate(() => document.querySelector('canvas')?.width ?? 0),
      { timeout: 5000 },
    )
    .not.toBe(beforeZoom);

  // 7 — the render is still correct after navigation
  await expect(page.locator('[data-render-status="ready"]')).toBeVisible();
  const surface = await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    return canvas
      ? { buffer: `${String(canvas.width)}x${String(canvas.height)}`, client: `${String(canvas.clientWidth)}x${String(canvas.clientHeight)}` }
      : null;
  });
  expect(surface).not.toBeNull();
  // No fractional resampling: the buffer is an exact multiple of the CSS box.
  const [bw] = surface!.buffer.split('x').map(Number);
  const [cw] = surface!.client.split('x').map(Number);
  expect(bw! % cw!).toBe(0);

  await page.mouse.move(hoverPt.x, hoverPt.y);
  await observeFor(page, 1200, 'recording pace: hold the state long enough for a viewer to read it');

  // Hold the final frame so the recording ends on a legible state.
  await page.screenshot({ path: evidencePath('docs/evidence/recording-final.png') });
});
