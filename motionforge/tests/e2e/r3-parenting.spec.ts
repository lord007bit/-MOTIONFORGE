/**
 * R3.4 — groups and parenting in the built app: Group / Ungroup from the Layers panel, the
 * Inspector's Parent control, and the promise that reparenting keeps a layer where it is.
 *
 * The transform arithmetic is unit-tested against the evaluator (`parent-commands.test.ts`); here
 * the check is that the wiring holds: each action is one labelled undo entry, the panel shows the
 * nesting, and a child leaving a moved group keeps its place on screen (its X absorbs the group's).
 */
import { expect, test, type Page } from '@playwright/test';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });

interface LayerLike { readonly id: string; readonly name: string; readonly kind: string; readonly parentId?: string | null; readonly transform: { readonly x: number } }
interface DocLike { readonly compositions: readonly { readonly layers: readonly LayerLike[] }[] }

const layers = (page: Page) => page.evaluate(() => (window as unknown as { __mfDocument: DocLike }).__mfDocument.compositions[0]!.layers);
const names = async (page: Page) => (await layers(page)).map((l) => l.name);
const byName = async (page: Page, name: string) => (await layers(page)).find((l) => l.name === name)!;
const panel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');
const rowNamed = (page: Page, name: string) => panel(page).getByRole('row').filter({ hasText: name }).first();

async function projectWithSolids(page: Page, count: number): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  for (let i = 0; i < count; i += 1) {
    await page.getByRole('button', { name: 'Add layer' }).click();
    await page.getByRole('menuitem', { name: 'Solid', exact: true }).click();
  }
  await expect(panel(page).getByRole('row')).toHaveCount(count);
}

async function undoLabel(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Edit' }).click();
  const label = (await page.getByRole('menuitem', { name: /^Undo/ }).textContent()) ?? '';
  await page.keyboard.press('Escape');
  return label;
}

test('group with Ctrl+G, move the group, unparent a child in place, ungroup', async ({ page }) => {
  await projectWithSolids(page, 2);
  await panel(page).getByRole('row').first().click();
  await panel(page).getByRole('row').last().click({ modifiers: ['Shift'] });
  await page.keyboard.press('Control+g');

  await expect.poll(() => names(page)).toEqual(['Group 1', 'Solid 1', 'Solid 2']);
  const group = await byName(page, 'Group 1');
  expect((await byName(page, 'Solid 1')).parentId).toBe(group.id);
  expect(await undoLabel(page)).toContain('Group 2 layers');
  // The new group is selected; its contents are indented under it.
  await expect(panel(page).locator('[role=row][aria-selected=true]')).toContainText('Group 1');
  await expect(rowNamed(page, 'Solid 2')).toHaveAttribute('data-depth', '1');

  // Move the group 50 px right through the Inspector.
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  await x.fill('50');
  await x.blur();
  await expect.poll(async () => (await byName(page, 'Group 1')).transform.x).toBe(50);

  // Take Solid 2 out of the group: it stays where it is drawn, so its own X absorbs the group's.
  const before = (await byName(page, 'Solid 2')).transform.x;
  await rowNamed(page, 'Solid 2').click();
  const parent = page.getByLabel('Parent');
  await expect(parent).toHaveValue(group.id);
  await parent.selectOption({ label: 'None' });
  await expect.poll(async () => (await byName(page, 'Solid 2')).parentId ?? null).toBeNull();
  expect((await byName(page, 'Solid 2')).transform.x).toBeCloseTo(before + 50, 6);
  expect(await undoLabel(page)).toContain('Unparent “Solid 2”');
  await expect(rowNamed(page, 'Solid 2')).toHaveAttribute('data-depth', '0');

  // And back in, through the same control.
  await parent.selectOption({ label: 'Group 1' });
  await expect.poll(async () => (await byName(page, 'Solid 2')).parentId).toBe(group.id);
  expect((await byName(page, 'Solid 2')).transform.x).toBeCloseTo(before, 6);

  // Ungroup from the keyboard: the group goes, the children stay put and are selected.
  await rowNamed(page, 'Group 1').click();
  await page.keyboard.press('Control+Shift+G');
  await expect.poll(() => names(page)).toEqual(['Solid 1', 'Solid 2']);
  expect((await byName(page, 'Solid 1')).parentId ?? null).toBeNull();
  await expect(panel(page).locator('[role=row][aria-selected=true]')).toHaveCount(2);

  await page.keyboard.press('Control+z');
  await expect.poll(() => names(page)).toEqual(['Group 1', 'Solid 1', 'Solid 2']);
});

test('the Parent control never offers a cycle, and an empty group can be added from the menu', async ({ page }) => {
  await projectWithSolids(page, 1);
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Group', exact: true }).click();
  await expect.poll(() => names(page)).toEqual(['Solid 1', 'Group 1']);
  expect(await undoLabel(page)).toContain('Add Group 1');

  // The new group is selected; it cannot be its own parent.
  const parent = page.getByLabel('Parent');
  await expect(parent.locator('option')).toHaveText(['None']);

  // Put Solid 1 in it with the Parent control: it moves to the top of the group's contents.
  await rowNamed(page, 'Solid 1').click();
  await parent.selectOption({ label: 'Group 1' });
  await expect.poll(async () => (await byName(page, 'Solid 1')).parentId).toBe((await byName(page, 'Group 1')).id);
  expect(await names(page)).toEqual(['Group 1', 'Solid 1']);
});

test('the Undo label for a new solid names the layer, not the project', async ({ page }) => {
  await projectWithSolids(page, 1);
  expect(await undoLabel(page)).toContain('Add Solid 1');
});
