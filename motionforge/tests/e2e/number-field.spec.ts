/**
 * The inspector's numeric fields, end to end.
 *
 * The brief's requirement is specific and testable: **one undo entry per completed drag.** That is
 * the whole reason `NumberField` lives in `@mf/ui` and takes gesture callbacks instead of a single
 * `onChange` — a per-panel implementation would have to duplicate pointer bookkeeping and would get
 * it wrong. So this spec drags a real label with a real mouse and then counts undo entries by
 * pressing undo once and checking whether the value went all the way back.
 *
 * It also covers the keyboard path, because a scrub that only works with a mouse is half a control.
 */
import { test, expect, type Page } from '@playwright/test';

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];
test.use({ launchOptions: { args: GPU_ARGS } });

async function bootWithShape(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
    timeout: 20_000,
  });
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Rectangle' }).click();
  /* The new layer is selected automatically, so the inspector is already showing transform. */
  await expect(page.getByTestId('inspector-transform')).toBeVisible();
}

const xField = (page: Page) => page.getByRole('spinbutton', { name: 'X', exact: true });

test.describe('inspector number fields', () => {
  test('the six transform fields are real spinbuttons with accessible names', async ({ page }) => {
    await bootWithShape(page);
    for (const label of ['X', 'Y', 'Scale X', 'Scale Y', 'Rotation', 'Opacity']) {
      await expect(page.getByRole('spinbutton', { name: label, exact: true })).toBeVisible();
    }
  });

  test('a drag on the label scrubs the value and leaves exactly one undo entry', async ({ page }) => {
    await bootWithShape(page);
    const before = await xField(page).inputValue();

    const handle = page.getByTestId('inspector-transform.x-scrub');
    const box = await handle.boundingBox();
    expect(box, 'the label must be draggable, so it must have a box').not.toBeNull();

    /* A slow drag with many intermediate moves: this is what would produce dozens of history
       entries if the field committed on every pointer move. */
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 10; i += 1) {
      await page.mouse.move(box!.x + box!.width / 2 + i * 8, box!.y + box!.height / 2);
    }
    await page.mouse.up();

    const after = await xField(page).inputValue();
    expect(Number(after), 'the drag must change the value').not.toBe(Number(before));

    /* One undo returns the whole drag, not one step of it. */
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+z');
    await expect(xField(page)).toHaveValue(before);
  });

  test('arrow keys step the value, and Shift steps further', async ({ page }) => {
    await bootWithShape(page);
    const start = Number(await xField(page).inputValue());

    await xField(page).focus();
    await page.keyboard.press('ArrowUp');
    await expect(xField(page)).toHaveValue(String(start + 1));

    /* Shift is the coarse modifier: ×10. */
    await page.keyboard.press('Shift+ArrowUp');
    await expect(xField(page)).toHaveValue(String(start + 11));

    await page.keyboard.press('ArrowDown');
    await expect(xField(page)).toHaveValue(String(start + 10));
  });

  test('typed entry commits and Escape is not required to keep it', async ({ page }) => {
    await bootWithShape(page);
    await xField(page).fill('321');
    await page.keyboard.press('Enter');
    await expect(xField(page)).toHaveValue('321');

    /* And the edit reached the document, not just the input. */
    const docValue = await page.evaluate(() => {
      const doc = (window as unknown as { __mfDocument?: { compositions: { layers: { transform: { x: number } }[] }[] } })
        .__mfDocument;
      return doc?.compositions[0]?.layers[0]?.transform.x ?? null;
    });
    expect(docValue).toBe(321);
  });

  test('opacity is clamped, so the field cannot write an illegal value', async ({ page }) => {
    await bootWithShape(page);
    const opacity = page.getByRole('spinbutton', { name: 'Opacity', exact: true });
    await opacity.fill('5');
    await page.keyboard.press('Enter');
    await expect(opacity).toHaveValue('1');

    await opacity.fill('-3');
    await page.keyboard.press('Enter');
    await expect(opacity).toHaveValue('0');
  });
});
