/**
 * R4.4: layer bars — move, trim and slip in time, by pointer, keyboard and Inspector fields.
 *
 * Keyboard equivalents (R4 acceptance "every timeline drag has a keyboard equivalent"):
 *   bar body drag   → Alt+←/→ (Shift ×10) on the focused bar
 *   edge trim drag  → Alt+[ / Alt+] (trim to the playhead), or the Inspector's In / Out fields
 *   Ctrl+drag slip  → Ctrl+Alt+←/→, or the Inspector's "Content starts at frame"
 * Each gesture is one undo entry.
 */
import { expect, test, type Page } from '@playwright/test';

test.use({
  launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'] },
  viewport: { width: 1600, height: 1000 },
});

interface DocLike {
  compositions: Array<{
    id: string;
    layers: Array<{ id: string; kind: string; inPoint?: number; outPoint?: number; startFrame?: number }>;
    tracks: Array<{ layerId: string; property: string; keys: Array<{ frame: number }> }>;
  }>;
}
const readDoc = (page: Page) => page.evaluate(() => (window as unknown as { __mfDocument: DocLike }).__mfDocument);
const layer0 = async (page: Page) => (await readDoc(page)).compositions[0]!.layers[0]!;
const timing = async (page: Page) => {
  const l = await layer0(page);
  return { in: l.inPoint ?? null, out: l.outPoint ?? null, start: l.startFrame ?? null };
};
const xKeys = async (page: Page) => (await readDoc(page)).compositions[0]!.tracks.find((t) => t.property === 'transform.x')?.keys.map((k) => k.frame) ?? [];
const layersPanel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');

async function solidKeyedAtZero(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Solid', exact: true }).click();
  await layersPanel(page).getByRole('row').first().click();
  await page.getByRole('button', { name: 'Set Position X keyframe at frame 0', exact: true }).click();
}

async function setPlayhead(page: Page, frame: number): Promise<void> {
  const ruler = page.getByRole('slider', { name: 'Playhead position' });
  await ruler.focus();
  await page.keyboard.press('Home');
  for (let i = 0; i < Math.floor(frame / 10); i += 1) await page.keyboard.press('Shift+ArrowRight');
  for (let i = 0; i < frame % 10; i += 1) await page.keyboard.press('ArrowRight');
  await expect(ruler).toHaveAttribute('aria-valuenow', String(frame));
}

const bar = (page: Page) => page.getByTestId('timeline').getByRole('button', { name: /time bar/ }).first();

test('a layer bar moves and trims by keyboard, each one undo entry; a move carries the keys', async ({ page }) => {
  test.setTimeout(90_000);
  await solidKeyedAtZero(page);
  await expect(bar(page)).toHaveAccessibleName(/^Solid 1 time bar, frames 0 to 299$/);

  // Move: Shift+Alt+→ ten frames, Alt+→ one. Keys and the layer's time offset go with it.
  await bar(page).focus();
  await page.keyboard.press('Shift+Alt+ArrowRight');
  await page.keyboard.press('Alt+ArrowRight');
  expect(await timing(page)).toEqual({ in: 11, out: null, start: 11 });
  expect(await xKeys(page)).toEqual([11]);
  await expect(bar(page)).toBeFocused();
  await page.keyboard.press('Control+z');
  expect(await timing(page)).toEqual({ in: 10, out: null, start: 10 });
  await page.keyboard.press('Control+z');
  expect(await timing(page)).toEqual({ in: null, out: null, start: null });
  expect(await xKeys(page)).toEqual([0]);

  // A move that would push the key before frame 0 is refused, with a reason.
  await bar(page).focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.getByText('Layer not moved: one of its keys would move before frame 0.')).toBeVisible();

  // Trim to the playhead: Alt+[ sets the in point at 20, Alt+] makes 40 the last visible frame.
  await setPlayhead(page, 20);
  await bar(page).focus();
  await page.keyboard.press('Alt+BracketLeft');
  await setPlayhead(page, 40);
  await bar(page).focus();
  await page.keyboard.press('Alt+BracketRight');
  expect(await timing(page)).toEqual({ in: 20, out: 41, start: null });
  expect(await xKeys(page)).toEqual([0]); // trimming does not move content
  await expect(bar(page)).toHaveAccessibleName(/frames 20 to 40$/);
  await page.keyboard.press('Control+z');
  expect(await timing(page)).toEqual({ in: 20, out: null, start: null });
});

test('a layer bar moves and trims by pointer, one undo entry per drag', async ({ page }) => {
  test.setTimeout(90_000);
  await solidKeyedAtZero(page);
  // Start the layer at 30 so it can move both ways, and the in handle is clear of the key.
  await bar(page).focus();
  for (let i = 0; i < 3; i += 1) await page.keyboard.press('Shift+Alt+ArrowRight');
  expect(await timing(page)).toEqual({ in: 30, out: null, start: 30 });

  // Drag the body right: start and key move by the same amount.
  const box = (await bar(page).boundingBox())!;
  const cy = box.y + box.height / 2;
  await page.mouse.move(box.x + 80, cy);
  await page.mouse.down();
  await page.mouse.move(box.x + 140, cy, { steps: 8 });
  await expect(bar(page)).toHaveAttribute('data-dragging', 'move');
  await page.mouse.up();
  const moved = await timing(page);
  expect(moved.in).toBeGreaterThan(30);
  expect(await xKeys(page)).toEqual([moved.in]);
  await page.keyboard.press('Control+z');
  expect(await timing(page)).toEqual({ in: 30, out: null, start: 30 });

  // Drag the in handle right: the in point moves, the key stays.
  const b2 = (await bar(page).boundingBox())!;
  // The in handle straddles the left edge (above the key at the in point).
  await page.mouse.move(b2.x + 1, cy);
  await page.mouse.down();
  await page.mouse.move(b2.x + 62, cy, { steps: 8 });
  await page.mouse.up();
  const trimmed = await timing(page);
  expect(trimmed.in).toBeGreaterThan(30);
  expect(trimmed.start).toBe(30);
  expect(await xKeys(page)).toEqual([30]);
  await page.keyboard.press('Control+z');
  expect(await timing(page)).toEqual({ in: 30, out: null, start: 30 });
});

test('the Inspector sets in / out exactly, and a precomp slips by keyboard, pointer and field', async ({ page }) => {
  test.setTimeout(120_000);
  await solidKeyedAtZero(page);
  const section = page.locator('section[data-section="timing"]');
  await section.locator('button[aria-expanded]').first().click();
  const inField = page.getByRole('spinbutton', { name: 'In frame', exact: true });
  await inField.fill('5');
  await inField.press('Enter');
  const outField = page.getByRole('spinbutton', { name: 'Out frame', exact: true });
  await outField.fill('99');
  await outField.press('Enter');
  expect(await timing(page)).toEqual({ in: 5, out: 100, start: null });
  await expect(section).toContainText('Visible for 95 frames.');
  // Out before In is held one frame after it, never stored as an invalid range.
  await outField.fill('2');
  await outField.press('Enter');
  expect(await timing(page)).toEqual({ in: 5, out: 6, start: null });

  // Precompose: the ref layer's bar can slip its content under the fixed window.
  await layersPanel(page).getByRole('row').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Precompose layer' }).click();
  await expect.poll(async () => (await layer0(page)).kind).toBe('composition-ref');
  const before = await timing(page);
  await bar(page).focus();
  await page.keyboard.press('Control+Alt+ArrowRight');
  await page.keyboard.press('Shift+Control+Alt+ArrowRight');
  expect(await timing(page)).toEqual({ ...before, start: (before.start ?? 0) + 11 });
  await expect(bar(page)).toHaveAccessibleName(new RegExp(`content starts at frame ${String((before.start ?? 0) + 11)}$`));

  // Ctrl+drag the body: slip, not move — in and out stay.
  const box = (await bar(page).boundingBox())!;
  const cy = box.y + box.height / 2;
  await page.keyboard.down('Control');
  await page.mouse.move(box.x + box.width / 2, cy);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 50, cy, { steps: 6 });
  await expect(bar(page)).toHaveAttribute('data-dragging', 'slip');
  await page.mouse.up();
  await page.keyboard.up('Control');
  const slipped = await timing(page);
  expect({ in: slipped.in, out: slipped.out }).toEqual({ in: before.in, out: before.out });
  expect(slipped.start).toBeLessThan((before.start ?? 0) + 11);

  // The Inspector field sets it exactly.
  const startField = page.getByRole('spinbutton', { name: 'Content starts at frame', exact: true });
  if (!(await startField.isVisible())) await section.locator('button[aria-expanded]').first().click();
  await startField.fill('12');
  await startField.press('Enter');
  expect((await timing(page)).start).toBe(12);
});
