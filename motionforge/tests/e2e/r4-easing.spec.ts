/**
 * R4.7: easing presets on selected keys (graph picker and F9), the graph's Value / Speed views and
 * "Frame selected", each preset one undo entry. The numeric handle fields are in Key properties.
 */
import { expect, test, type Page } from '@playwright/test';

test.use({
  launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'] },
  viewport: { width: 1600, height: 1000 },
});

interface Key { frame: number; value: number; interpolation: string; outHandle?: { frame: number; value: number }; inHandle?: { frame: number; value: number } }
const xKeys = (page: Page) => page.evaluate(() => {
  const d = (window as unknown as { __mfDocument: { compositions: { tracks: { property: string; keys: Key[] }[] }[] } }).__mfDocument;
  return d.compositions[0]!.tracks.find((t) => t.property === 'transform.x')!.keys;
});

async function solidWithXRamp(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Solid', exact: true }).click();
  await page.getByRole('grid', { name: 'Composition layers' }).getByRole('row').first().click();
  await page.getByRole('button', { name: 'Set Position X keyframe at frame 0', exact: true }).click();
  const ruler = page.getByRole('slider', { name: 'Playhead position' });
  await ruler.focus();
  await page.keyboard.press('Home');
  for (let i = 0; i < 2; i += 1) await page.keyboard.press('Shift+ArrowRight');
  await expect(ruler).toHaveAttribute('aria-valuenow', '20');
  // An edit of an animated property keys it at the playhead.
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  const start = Number(await x.inputValue());
  await x.fill(String(start + 300));
  await x.press('Enter');
  await expect.poll(async () => (await xKeys(page)).map((k) => k.frame)).toEqual([0, 20]);
}

test('an easing preset from the graph, then F9 in the timeline; each one undo entry', async ({ page }) => {
  test.setTimeout(90_000);
  await solidWithXRamp(page);
  const [k0, k1] = await xKeys(page);
  const delta = k1!.value - k0!.value;

  const graph = page.getByTestId('graph-editor');
  const easing = graph.getByRole('combobox', { name: 'Easing for selected keys' });
  await expect(easing, 'nothing selected: nothing to ease').toBeDisabled();
  await graph.locator('[data-testid="graph-key"][data-key-id$="::transform.x::0"]').click();
  await expect(easing).toBeEnabled();
  await easing.selectOption({ label: 'Overshoot' });
  let keys = await xKeys(page);
  expect(keys[0]!.interpolation).toBe('bezier');
  expect(keys[0]!.outHandle!.frame).toBeCloseTo(0.34 * 20, 6);
  expect(keys[0]!.outHandle!.value).toBeCloseTo(k0!.value + 1.56 * delta, 6);
  expect(keys[1]!.inHandle!.frame).toBeCloseTo(0.64 * 20, 6);
  await expect(easing, 'the picker shows the segment’s easing').toHaveValue('back-out');

  // F9 from the timeline: ease in and out, on the same selection.
  await page.getByTestId('timeline').focus();
  await page.keyboard.press('F9');
  keys = await xKeys(page);
  expect(keys[0]!.outHandle!.frame).toBeCloseTo(0.42 * 20, 6);
  expect(keys[0]!.outHandle!.value).toBeCloseTo(k0!.value, 6);
  await expect(easing).toHaveValue('ease-in-out');

  // One undo entry each.
  await page.keyboard.press('Control+z');
  expect((await xKeys(page))[0]!.outHandle!.value).toBeCloseTo(k0!.value + 1.56 * delta, 6);
  await page.keyboard.press('Control+z');
  expect((await xKeys(page))[0]!.interpolation).toBe('linear');
});

test('Value / Speed views and Frame selected', async ({ page }) => {
  test.setTimeout(90_000);
  await solidWithXRamp(page);
  const graph = page.getByTestId('graph-editor');
  const svg = graph.getByTestId('graph-svg');
  await expect(svg).toHaveAccessibleName('Animation graph');
  await expect(graph.getByTestId('graph-key')).toHaveCount(2);

  // Speed of a linear ramp of 300 px over 20 frames at 30 fps: a flat 450 px/s, then 0.
  await graph.getByRole('button', { name: 'Speed', exact: true }).click();
  await expect(graph.getByRole('button', { name: 'Speed', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(svg).toHaveAccessibleName('Speed graph');
  await expect(graph.getByTestId('graph-speed-key')).toHaveCount(2);
  await expect(graph.getByTestId('graph-key'), 'keys are edited in the value view').toHaveCount(0);
  await expect(graph.locator('text').filter({ hasText: /^4\d\d$/ }).first(), 'the axis reaches the ramp’s speed').toBeVisible();

  await graph.getByRole('button', { name: 'Value', exact: true }).click();
  await expect(svg).toHaveAccessibleName('Animation graph');

  // Frame selected: with the frame-0 key selected, the view zooms in on it.
  const keyAt = async (id: string) => (await graph.locator(`[data-testid="graph-key"][data-key-id$="::transform.x::${id}"]`).boundingBox())!;
  const before = Math.abs((await keyAt('20')).x - (await keyAt('0')).x);
  await graph.getByRole('button', { name: 'Frame selected', exact: true }).click();
  const after = Math.abs((await keyAt('20')).x - (await keyAt('0')).x);
  expect(after, 'no selection: every key fills the view, so they spread apart').toBeGreaterThan(before * 3);
  await graph.getByRole('button', { name: 'Fit', exact: true }).click();
  expect(Math.abs((await keyAt('20')).x - (await keyAt('0')).x)).toBeCloseTo(before, 0);
});
