/**
 * R4.6: multi-track key editing in the timeline, by keyboard and by pointer.
 *
 * Covers the R4 acceptance criteria "a multi-key drag across tracks is one undo entry and preserves
 * relative timing" and "every timeline drag has a keyboard equivalent":
 *   key drag      → Alt+←/→ (1 frame), Shift+Alt+←/→ (10 frames)
 *   playhead drag → ←/→ on the ruler (Shift for 10)
 * plus copy/paste of keys at the playhead and delete, each one undo entry.
 */
import { expect, test, type Page } from '@playwright/test';

test.use({
  launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'] },
  viewport: { width: 1600, height: 1000 },
});

const keyIds = async (page: Page): Promise<string[]> =>
  (await page.getByTestId('timeline').locator('[data-key-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-key-id') ?? '')))
    .map((id) => id.split('::').slice(1).join('@'))
    .sort();

async function solidWithXYKeys(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Solid', exact: true }).click();
  await page.getByRole('grid', { name: 'Composition layers' }).getByRole('row').first().click();
  await page.getByRole('button', { name: 'Set Position X keyframe at frame 0', exact: true }).click();
  // Y keyed at frame 5, so the two keys have a spacing to preserve.
  const ruler = page.getByRole('slider', { name: 'Playhead position' });
  await ruler.focus();
  for (let i = 0; i < 5; i += 1) await page.keyboard.press('ArrowRight');
  await expect(ruler).toHaveAttribute('aria-valuenow', '5');
  await page.getByRole('button', { name: 'Set Position Y keyframe at frame 5', exact: true }).click();
  const timeline = page.getByTestId('timeline');
  await timeline.getByRole('button', { name: /^Expand / }).first().click();
  // Close the graph editor (Ctrl+4) so the timeline has room for the property rows.
  await page.locator('body').click({ position: { x: 5, y: 500 } });
  await page.keyboard.press('Control+4');
  await expect(page.locator('[data-graph="closed"]')).toHaveCount(1);
  await expect(timeline.getByRole('button', { name: /^Keyframe Position Y frame 5 value/ })).toBeInViewport();
}

/** Select the X@x and Y@y sub-row keys with the keyboard only (Enter, then Shift+Enter). */
async function selectXY(page: Page, x: number, y: number): Promise<void> {
  const timeline = page.getByTestId('timeline');
  await timeline.getByRole('button', { name: new RegExp(`^Keyframe Position X frame ${String(x)} value`) }).focus();
  await page.keyboard.press('Enter');
  await timeline.getByRole('button', { name: new RegExp(`^Keyframe Position Y frame ${String(y)} value`) }).focus();
  await page.keyboard.press('Shift+Enter');
  await expect(timeline.locator('[data-selected="true"][data-interpolation]')).toHaveCount(2);
}

test('keys selected on two tracks nudge, copy/paste and delete by keyboard, each one undo entry', async ({ page }) => {
  test.setTimeout(90_000);
  await solidWithXYKeys(page);
  expect(await keyIds(page)).toEqual(['transform.x@0', 'transform.y@5']);  // expanded: sub-row keys only

  await selectXY(page, 0, 5);
  // Nudge: Shift+Alt+→ ten frames, Alt+→ one; spacing (5 frames) preserved.
  await page.keyboard.press('Shift+Alt+ArrowRight');
  await page.keyboard.press('Alt+ArrowRight');
  expect(await keyIds(page)).toEqual(['transform.x@11', 'transform.y@16']);
  // Focus followed the key it was on (Y, focused last by selectXY), so the next arrow press acts on it.
  await expect(page.getByTestId('timeline').getByRole('button', { name: /^Keyframe Position Y frame 16 value/ })).toBeFocused();
  // The nudged keys are still selected.
  await expect(page.getByTestId('timeline').locator('[data-selected="true"][data-interpolation]')).toHaveCount(2);
  // Each nudge moved both tracks in one entry: one undo puts both back one frame.
  await page.keyboard.press('Control+z');
  expect(await keyIds(page)).toEqual(['transform.x@10', 'transform.y@15']);
  await selectXY(page, 10, 15);

  // Nudging before frame 0 is refused as a whole, with a message.
  for (let i = 0; i < 2; i += 1) await page.keyboard.press('Shift+Alt+ArrowLeft');
  await expect(page.getByText('Keys not moved: a key would move before frame 0.')).toBeVisible();
  expect(await keyIds(page)).toEqual(['transform.x@0', 'transform.y@5']);

  // Copy, move the playhead to 30, paste: X@30 and Y@35.
  await page.keyboard.press('Control+c');
  const ruler = page.getByRole('slider', { name: 'Playhead position' });
  await ruler.focus();
  await page.keyboard.press('Home');
  for (let i = 0; i < 3; i += 1) await page.keyboard.press('Shift+ArrowRight');
  await expect(ruler).toHaveAttribute('aria-valuenow', '30');
  await page.getByTestId('timeline').getByRole('button', { name: /^Keyframe Position X frame 0 value/ }).focus();
  await page.keyboard.press('Control+v');
  expect(await keyIds(page)).toEqual(['transform.x@0', 'transform.x@30', 'transform.y@35', 'transform.y@5']);
  // The paste did not also paste a layer (the global Ctrl+V): still one layer.
  await expect(page.getByRole('grid', { name: 'Composition layers' }).getByRole('row')).toHaveCount(1);

  // The pasted keys are selected; Delete removes both; one undo restores both.
  await page.keyboard.press('Delete');
  expect(await keyIds(page)).toEqual(['transform.x@0', 'transform.y@5']);
  await page.keyboard.press('Control+z');
  expect(await keyIds(page)).toHaveLength(4);
});

test('a pointer drag of keys on two tracks moves both, keeps spacing, and is one undo entry', async ({ page }) => {
  test.setTimeout(90_000);
  await solidWithXYKeys(page);
  await selectXY(page, 0, 5);
  const timeline = page.getByTestId('timeline');
  const y5 = timeline.getByRole('button', { name: /^Keyframe Position Y frame 5 value/ });
  await y5.scrollIntoViewIfNeeded();
  const box = (await y5.boundingBox())!;
  const x0 = box.x + box.width / 2;
  const y0 = box.y + box.height / 2;
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  // 80 px right, in small steps like a hand; the exact frame depends on zoom and snapping.
  await page.mouse.move(x0 + 80, y0, { steps: 10 });
  await page.mouse.up();
  const ids = await keyIds(page);
  const x = Number(ids.find((i) => i.startsWith('transform.x@'))!.split('@')[1]);
  const y = Number(ids.find((i) => i.startsWith('transform.y@'))!.split('@')[1]);
  expect(x).toBeGreaterThan(0);
  expect(y - x).toBe(5); // relative timing preserved across tracks
  await page.keyboard.press('Control+z');
  expect(await keyIds(page)).toEqual(['transform.x@0', 'transform.y@5']);
});

test('a marquee selects keys across tracks; Ctrl+A selects every key; both then act by keyboard', async ({ page }) => {
  test.setTimeout(90_000);
  await solidWithXYKeys(page);
  const timeline = page.getByTestId('timeline');
  const x0 = (await timeline.getByRole('button', { name: /^Keyframe Position X frame 0 value/ }).boundingBox())!;
  const y5 = (await timeline.getByRole('button', { name: /^Keyframe Position Y frame 5 value/ }).boundingBox())!;
  // From an empty spot on the X lane, right of both keys, down-left past the Y key.
  const start = { x: y5.x + 80, y: x0.y + x0.height / 2 };
  const end = { x: x0.x - 2, y: y5.y + y5.height / 2 + 4 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 4 });
  await expect(timeline.getByTestId('key-marquee')).toBeVisible();
  await page.mouse.move(end.x, end.y, { steps: 4 });
  await page.mouse.up();
  await expect(timeline.getByTestId('key-marquee')).toHaveCount(0);
  await expect(timeline.locator('[data-selected="true"][data-interpolation]')).toHaveCount(2);
  // The marquee left focus in the timeline: the nudge reaches it.
  await page.keyboard.press('Alt+ArrowRight');
  expect(await keyIds(page)).toEqual(['transform.x@1', 'transform.y@6']);

  // A click on an empty lane clears the key selection.
  await page.mouse.click(start.x, start.y);
  await expect(timeline.locator('[data-key-id][data-selected="true"]')).toHaveCount(0);

  // Ctrl+A in the timeline selects every key (not every layer); Delete removes them; one undo.
  await page.keyboard.press('Control+a');
  await expect(timeline.locator('[data-selected="true"][data-interpolation]')).toHaveCount(2);
  await page.keyboard.press('Delete');
  expect(await keyIds(page)).toEqual([]);
  await page.keyboard.press('Control+z');
  expect(await keyIds(page)).toEqual(['transform.x@1', 'transform.y@6']);
});
