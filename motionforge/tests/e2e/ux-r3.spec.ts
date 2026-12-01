/**
 * R3 UX evidence capture: the composition workflow states R3 added, for the stage report
 * (`docs/renovation/R3_RESULTS.md`).
 *
 * A **capture tool** like `ux-r2.spec.ts`, asserting only what is needed to be sure each picture
 * shows the state it is named after. It also runs in CI (`CI=true`): there `evidencePath` writes to
 * the untracked `test-results/evidence/…`, which the workflow uploads as the `playwright-results`
 * artifact — the way R3's screenshots were produced, because the renderer cannot start in the
 * authoring sandbox. Locally:
 *
 *   MF_CAPTURE_EVIDENCE=1 corepack pnpm exec playwright test --config playwright.config.ts ux-r3.spec.ts
 *
 * Output: `docs/evidence/renovation/r3-ux/r3-*.jpg`.
 */
import { expect, test, type Page } from '@playwright/test';
import { CAPTURE_EVIDENCE, evidencePath } from '../support/evidence-path.js';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });
test.skip(!CAPTURE_EVIDENCE && process.env['CI'] !== 'true', 'capture tool: set MF_CAPTURE_EVIDENCE=1 to record the R3 UX evidence');

const OUT = 'docs/evidence/renovation/r3-ux';
const shot = (page: Page, name: string) => page.screenshot({ path: evidencePath(`${OUT}/${name}.jpg`), type: 'jpeg', quality: 80 });
const layers = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');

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

async function setTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  if ((await page.locator('html').getAttribute('data-theme')) === theme) return;
  await page.getByRole('button', { name: `Switch to ${theme} theme` }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

/** Two solids, precomposed together; returns with the editor inside the precomp. */
async function insidePrecomp(page: Page): Promise<void> {
  await newProject(page);
  await add(page, 'Solid');
  await add(page, 'Solid');
  const rows = layers(page).getByRole('row');
  await rows.nth(0).click();
  await rows.nth(1).click({ modifiers: ['Shift'] });
  await rows.nth(0).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Precompose 2 layers' }).click();
  await layers(page).getByRole('row').first().focus();
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('navigation', { name: 'Composition path' })).toBeVisible();
}

for (const theme of ['dark', 'light'] as const) {
  test(`R3 · composition tabs and breadcrumb inside a precomp · ${theme}`, async ({ page }) => {
    await insidePrecomp(page);
    await setTheme(page, theme);
    await expect(page.getByRole('tablist', { name: 'Compositions' }).getByRole('tab')).toHaveCount(2);
    await shot(page, `r3-${theme}-composition-bar-breadcrumb`);
  });
}

test('R3 · layer context menu offering "Precompose 2 layers"', async ({ page }) => {
  await newProject(page);
  await add(page, 'Solid');
  await add(page, 'Rectangle');
  const rows = layers(page).getByRole('row');
  await rows.nth(0).click();
  await rows.nth(1).click({ modifiers: ['Shift'] });
  await rows.nth(1).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Precompose 2 layers' })).toBeVisible();
  await shot(page, 'r3-layers-context-menu-precompose');
});

test('R3 · composition settings dialog at 29.97 fps (30000/1001)', async ({ page }) => {
  await newProject(page);
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: /^Composition settings/ });
  await dialog.getByLabel('Frame rate', { exact: true }).selectOption('29.97');
  await expect(dialog.getByLabel('per seconds', { exact: true })).toHaveValue('1001');
  await shot(page, 'r3-composition-settings-2997');
});

test('R3 · Inspector size, colour and anchor fields for a solid', async ({ page }) => {
  await newProject(page);
  await add(page, 'Solid');
  await layers(page).getByRole('row').first().click();
  const hex = page.getByRole('textbox', { name: 'Colour', exact: true });
  await hex.fill('#e0533d');
  await hex.press('Enter');
  await expect(page.getByRole('spinbutton', { name: 'Anchor X', exact: true })).toBeVisible();
  await shot(page, 'r3-inspector-solid-fields');
});

test('R3 · deleting a composition another one uses is refused with a reason', async ({ page }) => {
  await insidePrecomp(page);
  await page.getByRole('button', { name: /^Delete composition Precomp/ }).click();
  await expect(page.getByText(/is used by 1 layer in “Composition 1”/)).toBeVisible();
  await shot(page, 'r3-delete-refused');
});

test('R3 · export panel choosing the composition to export', async ({ page }) => {
  await insidePrecomp(page);
  await page.getByRole('button', { name: 'Export media' }).click();
  await expect(page.getByRole('combobox', { name: 'Composition', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('combobox', { name: 'Composition', exact: true }).locator('option:checked')).toHaveText(/\(editing\)$/);
  await shot(page, 'r3-export-composition-picker');
});
