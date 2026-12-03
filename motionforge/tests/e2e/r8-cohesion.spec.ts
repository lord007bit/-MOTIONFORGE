/**
 * R8.1: one numeric field across the inspector.
 *
 * `@mf/ui` has had a `NumberField` since R3: it keeps what is typed until Enter or blur, clamps on
 * commit, steps with the arrow keys (Shift ×10), scrubs on its label and makes one undo entry per
 * edit. The R8.1 survey found five panels that do not use it: the Text panel's four style fields are
 * raw inputs, and the Particle panel, the model's Animation fields, the Audio panel and the layer's
 * In / Out / Start frame fields each define a field of their own. Those commit on every keystroke,
 * so one typed value is several undo entries, and the Text fields clamp while typing, so a value
 * whose first digit is below the minimum cannot be typed at all.
 */
import { expect, test, type Page } from '@playwright/test';
import { historyKey, settled } from '../support/conditions.js';

type Layer = { kind: string; text?: { lineHeight: number }; particle?: { emitter: { lifetimeMin: number } }; effects?: { id: string; params: Record<string, number> }[] };
const layers = (page: Page) => page.evaluate(() => (window as unknown as { __mfDocument: { compositions: { layers: unknown[] }[] } }).__mfDocument.compositions[0]!.layers) as Promise<Layer[]>;

type Named = { id: string; name: string };
const named = (page: Page) => layers(page) as unknown as Promise<Named[]>;
const rowName = (name: string) => new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`);

/** Add a layer and select *it* (adding does not select, and the grid's order is not creation order). */
async function addAndSelect(page: Page, item: string): Promise<void> {
  const before = new Set((await named(page)).map((l) => l.id));
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
  await expect.poll(async () => (await named(page)).length).toBe(before.size + 1);
  const added = (await named(page)).find((l) => !before.has(l.id))!;
  await page.getByRole('grid', { name: 'Composition layers' }).getByRole('row', { name: rowName(added.name) }).click();
  await settled(page);
}

async function newProject(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
}

/** Type a value key by key, as a person does, and press Enter. */
async function typeInto(page: Page, testId: string, value: string): Promise<void> {
  const field = page.getByTestId(testId);
  await field.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type(value);
  await page.keyboard.press('Enter');
}

test('Text: 0.5 can be typed into Leading, and is one undo entry [R8.1]', async ({ page }) => {
  await newProject(page);
  await addAndSelect(page, 'Text');
  const before = (await layers(page))[0]!.text!.lineHeight;
  await typeInto(page, 'text-leading', '0.5');
  await expect.poll(async () => (await layers(page))[0]!.text!.lineHeight, { message: 'the typed value, not 0.1 then 0.15' }).toBe(0.5);
  await historyKey(page, 'Control+z');
  await expect.poll(async () => (await layers(page))[0]!.text!.lineHeight, { message: 'one undo returns the whole edit' }).toBe(before);
});

test('Particles: a typed lifetime is one undo entry [R8.1]', async ({ page }) => {
  await newProject(page);
  await addAndSelect(page, 'Particle system');
  const before = (await layers(page))[0]!.particle!.emitter.lifetimeMin;
  await typeInto(page, 'particle-lifetime-min', '1.25');
  await expect.poll(async () => (await layers(page))[0]!.particle!.emitter.lifetimeMin).toBe(1.25);
  await historyKey(page, 'Control+z');
  await expect.poll(async () => (await layers(page))[0]!.particle!.emitter.lifetimeMin, { message: 'one undo returns the whole edit' }).toBe(before);
});

/** A Solid with a Glow, its parameters open. */
async function solidWithGlow(page: Page): Promise<void> {
  await newProject(page);
  await addAndSelect(page, 'Solid');
  const toggle = page.locator('section[data-section="shape"]').locator('button[aria-expanded]').first();
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  await page.getByTestId('add-effect-glow').click();
  await page.getByRole('button', { name: 'Glow parameters', exact: true }).click();
  await settled(page);
}
const radius = async (page: Page) => (await layers(page))[0]!.effects![0]!.params['radius'];

test('Effects: a typed parameter is one undo entry [R8.1]', async ({ page }) => {
  await solidWithGlow(page);
  const id = (await layers(page))[0]!.effects![0]!.id;
  await typeInto(page, `param-value-${id}-radius`, '37.5');
  await expect.poll(() => radius(page)).toBe(37.5);
  await historyKey(page, 'Control+z');
  await expect.poll(() => radius(page), { message: 'one undo returns the whole edit' }).toBe(12);
});

test('Effects: one slider drag is one undo entry [R8.1]', async ({ page }) => {
  await solidWithGlow(page);
  const slider = page.getByRole('slider', { name: 'Glow Radius', exact: true });
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.12, y);
  await page.mouse.down();
  for (const f of [0.3, 0.45, 0.6, 0.75]) await page.mouse.move(box.x + box.width * f, y, { steps: 3 });
  await page.mouse.up();
  await expect.poll(() => radius(page), { message: 'the drag moved the radius' }).toBeGreaterThan(50);
  await historyKey(page, 'Control+z');
  await expect.poll(() => radius(page), { message: 'one undo returns the whole drag' }).toBe(12);
});

test('every numeric field in the inspector is the shared field [R8.1]', async ({ page }) => {
  await newProject(page);
  const inspector = page.getByRole('region', { name: 'Inspector' });
  const strays = () => inspector.evaluate((root) => [...root.querySelectorAll('input[type="number"], input[inputmode="numeric"], input[inputmode="decimal"]')]
    .filter((i) => !i.classList.contains('mf-number-input'))
    .map((i) => i.getAttribute('aria-label') ?? i.getAttribute('data-testid') ?? i.id));
  const found: Record<string, string[]> = {};
  // Text, particles, audio (on the Solid), an effect's parameters (on the Solid) and the stroke
  // width (on the Rectangle).
  for (const item of ['Text', 'Particle system', 'Solid', 'Rectangle']) {
    await addAndSelect(page, item);
    // The "Effects and masks" / "Shape" section keeps its collapsed state across selections (it
    // starts collapsed for text), so open it.
    const toggle = page.locator('section[data-section="shape"]').locator('button[aria-expanded]').first();
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
    if (item === 'Solid') {
      // An effect, open, so its parameter fields show.
      await page.getByTestId('add-effect-glow').click();
      await page.getByRole('button', { name: 'Glow parameters', exact: true }).click();
      // The Audio section, with a clip so its fields show.
      const audioSection = page.getByRole('button', { name: /^Audio( \d+ clips?)?$/ });
      if ((await audioSection.getAttribute('aria-expanded')) === 'false') await audioSection.click();
      await page.getByTestId('audio-test-tone').click();
      await settled(page);
    }
    found[item] = await strays();
  }
  expect(found).toEqual({ Text: [], 'Particle system': [], Solid: [], Rectangle: [] });
});
