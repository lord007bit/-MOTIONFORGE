/**
 * R2 UX evidence capture: the states R2 fixed, for the stage report (`docs/renovation/R2_RESULTS.md`).
 *
 * A **capture tool** like `ux-baseline.spec.ts`: skipped unless `MF_CAPTURE_EVIDENCE=1`, and it
 * asserts only what is needed to be sure each picture shows the state it is named after.
 *
 *   MF_CAPTURE_EVIDENCE=1 corepack pnpm exec playwright test --config playwright.config.ts ux-r2.spec.ts
 *
 * Output: `docs/evidence/renovation/r2-ux/r2-*.jpg`.
 */
import { expect, test, type Page } from '@playwright/test';
import { CAPTURE_EVIDENCE, evidencePath } from '../support/evidence-path.js';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });
test.skip(!CAPTURE_EVIDENCE, 'capture tool: set MF_CAPTURE_EVIDENCE=1 to record the R2 UX evidence');

const OUT = 'docs/evidence/renovation/r2-ux';
const shot = (page: Page, name: string) => page.screenshot({ path: evidencePath(`${OUT}/${name}.jpg`), type: 'jpeg', quality: 80 });

async function newProject(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.waitForFunction(() => Boolean((window as unknown as { __mfDocument?: unknown }).__mfDocument));
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
}

async function add(page: Page, item: string): Promise<void> {
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

test('R2 · a text layer selected in the viewport, with its label and handles (BUG-02)', async ({ page }) => {
  await newProject(page);
  await add(page, 'Rectangle');
  await add(page, 'Text');
  const layers = page.locator('section[aria-labelledby="layers-panel-title"]');
  await layers.getByRole('row', { name: /Text/ }).first().click();
  const overlay = page.getByTestId('selection-overlay');
  await expect(overlay).toHaveAttribute('data-kind', 'Text');
  const box = (await overlay.locator('polygon').boundingBox())!;
  // Deselect via empty canvas, then select by clicking the text itself.
  const art = (await page.locator('div[role="img"]').first().boundingBox())!;
  await page.mouse.click(art.x + 4, art.y + 4);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(overlay).toHaveAttribute('data-kind', 'Text');
  await shot(page, 'r2-viewport-text-selected');
});

test('R2 · zoomed-in timeline scrolled to the end, with the scrollbar (BUG-06/07)', async ({ page }) => {
  await newProject(page);
  await add(page, 'Rectangle');
  const ruler = page.getByTestId('timeline-ruler');
  for (let i = 0; i < 6; i += 1) await page.getByRole('button', { name: 'Zoom in timeline' }).click();
  await ruler.click();
  await page.keyboard.press('End');
  await expect(page.getByTestId('timeline-scrollbar')).toBeVisible();
  await shot(page, 'r2-timeline-scrolled-to-end');
});

test('R2 · one skip reason, worded the same in the banner, graph editor and inspector', async ({ page }) => {
  await newProject(page);
  await add(page, 'Solid');
  await page.locator('section[aria-labelledby="layers-panel-title"]').getByRole('row').first().click();
  await page.getByRole('button', { name: 'Add node graph' }).click();
  await expect(page.getByTestId('viewport-skipped-layers')).toBeVisible();
  await expect(page.getByTestId('inspector-skip-reason')).toBeVisible();
  await shot(page, 'r2-skip-reason-consistent');
});
