/**
 * R3.5 / R3.7 — composition management in the built app: create, rename, duplicate, delete and
 * settings from the composition bar, by mouse and by keyboard; each a single labelled undo entry;
 * all of it surviving save and reload; and the export panel choosing which composition to export.
 *
 * The document arithmetic is unit-tested (`composition-commands.test.ts`); this checks the wiring.
 */
import { expect, test, type Page } from '@playwright/test';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });

interface CompLike {
  readonly id: string;
  readonly name: string;
  readonly settings: { readonly width: number; readonly height: number; readonly fpsNumerator: number; readonly fpsDenominator: number; readonly durationFrames: number };
  readonly layers: readonly { readonly id: string; readonly name: string; readonly kind: string; readonly compositionId?: string }[];
}
interface DocLike { readonly compositions: readonly CompLike[] }

const doc = (page: Page) => page.evaluate(() => (window as unknown as { __mfDocument: DocLike }).__mfDocument);
const compNames = async (page: Page) => (await doc(page)).compositions.map((c) => c.name);
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Compositions' });
const tab = (page: Page, name: string) => tabs(page).getByRole('tab', { name, exact: true });

async function createProject(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
  await expect(tab(page, 'Composition 1')).toHaveAttribute('aria-selected', 'true');
}

async function undoLabel(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Edit' }).click();
  const label = (await page.getByRole('menuitem', { name: /^Undo/ }).textContent()) ?? '';
  await page.keyboard.press('Escape');
  return label;
}

test('create, rename, duplicate and delete compositions from the bar; each is one undo entry', async ({ page }) => {
  await createProject(page);

  await page.getByRole('button', { name: /New composition/ }).click();
  await expect.poll(() => compNames(page)).toEqual(['Composition 1', 'Composition 2']);
  await expect(tab(page, 'Composition 2')).toHaveAttribute('aria-selected', 'true');
  expect(await undoLabel(page)).toContain('New composition “Composition 2”');

  // Rename inline from the keyboard: the active tab is the tab stop; F2 edits, Enter commits.
  await tab(page, 'Composition 2').focus();
  await page.keyboard.press('F2');
  const name = page.getByRole('textbox', { name: 'Composition name' });
  await name.fill('Logo');
  await page.keyboard.press('Enter');
  await expect.poll(() => compNames(page)).toEqual(['Composition 1', 'Logo']);
  await expect(tab(page, 'Logo'), 'focus returns to the renamed tab').toBeFocused();
  expect(await undoLabel(page)).toContain('Rename composition “Composition 2” to “Logo”');

  // Arrow keys move between tabs and open them.
  await tab(page, 'Logo').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(tab(page, 'Composition 1')).toHaveAttribute('aria-selected', 'true');
  await expect(tab(page, 'Composition 1')).toBeFocused();

  // Add a layer to Composition 1, then duplicate it: the copy has the layer under a new id.
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Solid', exact: true }).click();
  await page.getByRole('button', { name: 'Duplicate composition Composition 1' }).click();
  await expect.poll(() => compNames(page)).toEqual(['Composition 1', 'Composition 1 copy', 'Logo']);
  await expect(tab(page, 'Composition 1 copy')).toHaveAttribute('aria-selected', 'true');
  const d = await doc(page);
  expect(d.compositions[1]!.layers.map((l) => l.name)).toEqual(['Solid 1']);
  expect(d.compositions[1]!.layers[0]!.id).not.toBe(d.compositions[0]!.layers[0]!.id);
  expect(await undoLabel(page)).toContain('Duplicate composition “Composition 1”');

  // Delete the copy; the editor lands on a neighbour; one undo brings it back with its layer.
  await page.getByRole('button', { name: 'Delete composition Composition 1 copy' }).click();
  await expect.poll(() => compNames(page)).toEqual(['Composition 1', 'Logo']);
  expect(await undoLabel(page)).toContain('Delete composition “Composition 1 copy”');
  await page.keyboard.press('Control+z');
  await expect.poll(() => compNames(page)).toEqual(['Composition 1', 'Composition 1 copy', 'Logo']);
  expect((await doc(page)).compositions[1]!.layers).toHaveLength(1);
});

test('the settings dialog takes a rational frame rate, refuses bad values on their field, and survives reload', async ({ page }) => {
  await createProject(page);
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Composition settings — Composition 1' });
  await expect(dialog).toBeVisible();

  await dialog.getByLabel('Width', { exact: true }).fill('0');
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(dialog.getByLabel('Width', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog).toContainText('Width must be a whole number');

  await dialog.getByLabel('Width', { exact: true }).fill('1280');
  await dialog.getByLabel('Height', { exact: true }).fill('720');
  await dialog.getByLabel('Frame rate').selectOption('29.97');
  await expect(dialog.getByLabel('Frames', { exact: true })).toHaveValue('30000');
  await expect(dialog.getByLabel('per seconds', { exact: true })).toHaveValue('1001');
  await dialog.getByLabel('Duration (frames)').fill('600');
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(dialog).toBeHidden();

  const s = (await doc(page)).compositions[0]!.settings;
  expect([s.width, s.height, s.fpsNumerator, s.fpsDenominator, s.durationFrames]).toEqual([1280, 720, 30000, 1001, 600]);
  expect(await undoLabel(page)).toContain('Change “Composition 1” settings');

  await page.getByRole('button', { name: 'Save project' }).click();
  await expect(page.getByText('Project saved.')).toBeVisible();
  await page.reload();
  await page.getByRole('option', { name: /Untitled Project/ }).click();
  await expect.poll(async () => (await doc(page))?.compositions[0]?.settings.fpsNumerator).toBe(30000);
  expect((await doc(page)).compositions[0]!.settings.fpsDenominator).toBe(1001);
});

test('placing a composition guards against cycles, and deleting a used composition is refused', async ({ page }) => {
  await createProject(page);
  await page.getByRole('button', { name: /New composition/ }).click(); // Composition 2, now active
  await expect(tab(page, 'Composition 2')).toHaveAttribute('aria-selected', 'true');

  // Place Composition 1 inside Composition 2.
  await page.getByLabel(/Composition to place in Composition 2/).selectOption({ label: 'Composition 1' });
  await page.getByRole('button', { name: 'Place Composition 1 as a layer' }).click();
  await expect.poll(async () => (await doc(page)).compositions[1]!.layers.map((l) => l.kind)).toEqual(['composition-ref']);
  expect(await undoLabel(page)).toContain('Add “Composition 1” to “Composition 2”');

  // From Composition 1, Composition 2 now contains it, so it is offered only as a disabled option.
  await tab(page, 'Composition 1').click();
  const option = page.getByLabel(/Composition to place in Composition 1/).locator('option', { hasText: 'Composition 2' });
  await expect(option).toBeDisabled();
  await expect(option).toHaveText('Composition 2 (contains this one)');

  // Composition 1 is used by a layer in Composition 2, so it cannot be deleted; the notice says where.
  await page.getByRole('button', { name: 'Delete composition Composition 1' }).click();
  await expect(page.getByText('“Composition 1” is used by 1 layer in “Composition 2”. Delete that layer first.')).toBeVisible();
  expect(await compNames(page)).toEqual(['Composition 1', 'Composition 2']);
});

test('the export panel picks the composition, defaulting to the one being edited [R3.7]', async ({ page }) => {
  await createProject(page);
  await page.getByRole('button', { name: /New composition/ }).click();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Composition settings — Composition 2' });
  await dialog.getByLabel('Width', { exact: true }).fill('640');
  await dialog.getByLabel('Height', { exact: true }).fill('360');
  await dialog.getByRole('button', { name: 'Apply' }).click();

  await page.getByRole('button', { name: 'Export media' }).click();
  const picker = page.getByRole('combobox', { name: 'Composition', exact: true });
  await expect(picker).toBeVisible({ timeout: 30_000 });
  const comps = (await doc(page)).compositions;
  await expect(picker).toHaveValue(comps[1]!.id);
  await expect(picker.locator('option')).toHaveText(['Composition 1', 'Composition 2 (editing)']);
  await expect(page.getByTestId('export-composition-summary')).toContainText('640×360');
  await expect(page.getByRole('combobox', { name: 'Export size' }).locator('option').nth(2)).toHaveText('640 × 360');

  await picker.selectOption(comps[0]!.id);
  await expect(page.getByTestId('export-composition-summary')).toContainText('1920×1080');
});
