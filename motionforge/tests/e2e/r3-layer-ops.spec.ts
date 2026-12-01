/**
 * R3.2 — layer operations in the Layers panel, end to end against the built app.
 *
 * The commands themselves are unit-tested (`layer-commands.test.ts`) and the panel's key/target
 * contract is component-tested (`layers-panel.test.tsx`). This spec checks that the wiring holds in
 * the real app: each operation changes the document, is one undo entry with a descriptive label,
 * and leaves the selection on something that exists.
 */
import { expect, test, type Page } from '@playwright/test';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });

interface LayerLike { readonly id: string; readonly kind: string; readonly name: string; readonly locked: boolean }
interface DocLike { readonly compositions: readonly { readonly layers: readonly LayerLike[] }[] }

const layers = (page: Page) =>
  page.evaluate(() => (window as unknown as { __mfDocument: DocLike }).__mfDocument.compositions[0]!.layers.map((l) => ({ name: l.name, locked: l.locked })));
const names = async (page: Page) => (await layers(page)).map((l) => l.name);
const panel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');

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

test('rename inline with F2: the document changes, the undo entry names it, Escape cancels', async ({ page }) => {
  await projectWithSolids(page, 2);
  await panel(page).getByRole('row').first().click();
  await page.keyboard.press('F2');
  // F2 renamed the layer, not the project: no dialog opened.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const field = panel(page).getByRole('textbox', { name: 'Layer name' });
  await expect(field).toBeFocused();
  await field.fill('Background');
  await page.keyboard.press('Enter');
  await expect.poll(() => names(page)).toEqual(['Background', 'Solid 2']);
  expect(await undoLabel(page)).toContain('Rename “Solid 1” to “Background”');

  await panel(page).getByRole('row').first().dblclick();
  await panel(page).getByRole('textbox', { name: 'Layer name' }).fill('Nope');
  await page.keyboard.press('Escape');
  await expect(panel(page).getByRole('textbox')).toHaveCount(0);
  expect(await names(page)).toEqual(['Background', 'Solid 2']);
});

test('duplicate, copy/paste and Shift-click range selection', async ({ page }) => {
  await projectWithSolids(page, 3);
  await panel(page).getByRole('row').first().click();
  await page.keyboard.press('Control+d');
  await expect.poll(() => names(page)).toEqual(['Solid 1', 'Solid 1 copy', 'Solid 2', 'Solid 3']);
  // The copy is selected, so the next action works on it.
  await expect(panel(page).locator('[role=row][aria-selected=true]')).toHaveCount(1);
  await expect(panel(page).locator('[role=row][aria-selected=true]')).toContainText('Solid 1 copy');

  // Shift-click selects the range from the anchor.
  await panel(page).getByRole('row').nth(2).click({ modifiers: ['Shift'] });
  await expect(panel(page).locator('[role=row][aria-selected=true]')).toHaveCount(2);

  await page.keyboard.press('Control+c');
  await expect(page.getByText('Copied 2 layers.')).toBeVisible();
  await panel(page).getByRole('row').last().click();
  await page.keyboard.press('Control+v');
  await expect.poll(async () => (await names(page)).length).toBe(6);
  await expect(panel(page).locator('[role=row][aria-selected=true]')).toHaveCount(2);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await names(page)).length).toBe(4);
});

test('reorder with keys, the context menu and drag; each is one undo entry', async ({ page }) => {
  await projectWithSolids(page, 3);
  await panel(page).getByRole('row').first().click();
  // The list is bottom-first; Ctrl+] brings the layer forward, i.e. down the list.
  await page.keyboard.press('Control+]');
  await expect.poll(() => names(page)).toEqual(['Solid 2', 'Solid 1', 'Solid 3']);
  expect(await undoLabel(page)).toContain('Bring forward');

  await panel(page).getByRole('row').nth(1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Send backward' }).click();
  await expect.poll(() => names(page)).toEqual(['Solid 1', 'Solid 2', 'Solid 3']);

  // Drag Solid 1 onto the lower half of Solid 3: it lands above Solid 3 in paint order.
  const target = panel(page).getByRole('row').nth(2);
  const box = (await target.boundingBox())!;
  await panel(page).getByRole('row').first().dragTo(target, { targetPosition: { x: box.width / 2, y: box.height - 3 } });
  await expect.poll(() => names(page)).toEqual(['Solid 2', 'Solid 3', 'Solid 1']);
  await page.keyboard.press('Control+z');
  await expect.poll(() => names(page)).toEqual(['Solid 1', 'Solid 2', 'Solid 3']);
});

test('a locked layer is kept by delete, and says so', async ({ page }) => {
  await projectWithSolids(page, 2);
  await panel(page).getByRole('button', { name: 'Lock Solid 1' }).click();
  await expect.poll(async () => (await layers(page))[0]!.locked).toBe(true);
  await expect(panel(page).getByRole('button', { name: 'Unlock Solid 1' })).toHaveAttribute('aria-pressed', 'true');

  await panel(page).getByRole('row').first().click();
  await panel(page).getByRole('row').last().click({ modifiers: ['Shift'] });
  await page.keyboard.press('Delete');
  await expect.poll(() => names(page)).toEqual(['Solid 1']);
  await expect(page.getByText('1 locked layer was kept. Unlock to delete.')).toBeVisible();

  await panel(page).getByRole('row').first().click();
  await page.keyboard.press('Delete');
  await expect(page.getByText('That layer is locked. Unlock it to delete it.')).toBeVisible();
  expect(await names(page)).toEqual(['Solid 1']);
});

test('the context menu opens from the keyboard and returns focus to the row', async ({ page }) => {
  await projectWithSolids(page, 1);
  const r = panel(page).getByRole('row').first();
  await r.click();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Layer actions' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(r).toBeFocused();
});

test('the shortcuts dialog lists the Layers panel keys and Undo', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Help' }).click();
  await page.getByRole('menuitem', { name: /Keyboard shortcuts/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(dialog).toContainText('Layers panel');
  await expect(dialog).toContainText('Rename layer');
  await expect(dialog).toContainText('Undo');
});
