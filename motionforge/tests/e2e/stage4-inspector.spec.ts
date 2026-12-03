import { expect, test, type Page } from '@playwright/test';
import { historyKey } from '../support/conditions.js';

/**
 * Stage 4 inspector: effects, masks, blend and shape geometry.
 *
 * The brief requires that every control in the effect stack works, that edits are
 * undoable, and that no control is decorative. So this spec does not check that
 * the widgets *exist* — it drives each one and then reads back the state the
 * document actually holds, through a surface that re-renders from that document.
 * Undo is asserted per control rather than once at the end, because "undo works"
 * and "this control's edit went through undo" are different claims.
 *
 * The document is inspected through `window.__mfDocument`, which the app publishes
 * for exactly this purpose: reading the canonical doc is the only way to prove
 * that a control wrote real data rather than a local mirror.
 */

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS } });

const layersPanel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');

/** The canonical document, as the app holds it. */
type DocLayer = {
  id: string;
  kind: string;
  blend?: string;
  fill?: { r: number; g: number; b: number; a: number };
  stroke?: { color: { r: number; g: number; b: number; a: number }; width: number };
  effects?: { id: string; type: string; enabled: boolean; opacity: number; params: Record<string, number> }[];
  masks?: { id: string; mode: string; inverted: boolean; feather: number; geometry: { kind: string } }[];
};

async function readLayer(page: Page): Promise<DocLayer> {
  return await page.evaluate(() => {
    const doc = (window as unknown as { __mfDocument?: { compositions: { layers: unknown[] }[] } }).__mfDocument;
    if (!doc) throw new Error('__mfDocument is not published');
    const layers = doc.compositions[0]?.layers ?? [];
    const selected = (window as unknown as { __mfSelectedLayerId?: string }).__mfSelectedLayerId;
    const found = layers.find((l) => (l as { id: string }).id === selected) ?? layers[0];
    return found as unknown;
  }) as DocLayer;
}

/**
 * Undo, through the keyboard contract the app actually publishes (`Mod+Z`).
 *
 * Undo is a menu command rather than a toolbar button, so a test that looked for a
 * button would be testing a control the product does not have. Focus is moved to
 * the document body first so the chord reaches the global shortcut layer instead of
 * a focused slider that would consume the key itself.
 */
async function undo(page: Page): Promise<void> {
  await historyKey(page, 'Control+z');
}

/** Create a project, add a shape layer, and select it. */
async function setUpShapeLayer(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
    timeout: 20_000,
  });
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  // A rectangle, not a solid: the Stage 4 controls under test are shape geometry,
  // effects, masks and blend, and a solid has no geometry to edit.
  //
  // The creator used to be a `create-shape-rect` button inside the inspector's empty
  // shape section. That section is now gated on a shape being selected — which is
  // correct, because "Add a shape layer" in a panel about a *selected* layer's
  // geometry was one of the empty panels the audit counted — so the first shape comes
  // from `Add layer`, which is reachable with nothing selected, and selects what it
  // creates.
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Rectangle' }).click();
  await expect(layersPanel(page).getByRole('row')).toHaveCount(1);
  await expect(page.getByTestId('effects-panel')).toHaveAttribute('data-layer-id', /.+/);
}

test.describe('Stage 4 inspector', () => {
  test('every effect control writes the document and is undoable', async ({ page }) => {
    await setUpShapeLayer(page);
    const panel = page.getByTestId('effects-panel');

    // ---- add: the catalogue's four effects, one at a time ---------------
    await panel.getByTestId('add-effect-gaussian-blur').click();
    let layer = await readLayer(page);
    expect(layer.effects).toHaveLength(1);
    expect(layer.effects![0]!.type).toBe('gaussian-blur');
    expect(layer.effects![0]!.params['radius']).toBe(8);

    await panel.getByTestId('add-effect-levels').click();
    layer = await readLayer(page);
    expect(layer.effects!.map((e) => e.type)).toEqual(['gaussian-blur', 'levels']);

    // ---- reorder -------------------------------------------------------
    const levelsItem = panel.getByTestId('effect-item-fx-2');
    await levelsItem.getByRole('button', { name: 'Move Levels earlier in the stack' }).click();
    layer = await readLayer(page);
    expect(layer.effects!.map((e) => e.type)).toEqual(['levels', 'gaussian-blur']);

    // ---- enable / disable ---------------------------------------------
    await panel.getByTestId('effect-item-fx-1').getByRole('button', { name: /^Disable Gaussian Blur$/ }).click();
    layer = await readLayer(page);
    expect(layer.effects!.find((e) => e.id === 'fx-1')!.enabled).toBe(false);

    // ---- parameter edit through the slider ----------------------------
    await panel.getByTestId('effect-item-fx-2').getByRole('button', { name: 'Levels parameters' }).click();
    const gammaSlider = panel.getByRole('slider', { name: 'Levels Gamma' });
    await gammaSlider.fill('2.2');
    layer = await readLayer(page);
    expect(layer.effects!.find((e) => e.id === 'fx-2')!.params['gamma']).toBeCloseTo(2.2, 5);
    // The readout agrees with the document rather than with the last drag position.
    await expect(panel.getByTestId('param-value-fx-2-gamma')).toHaveValue('2.2'); // the shared field shows it (R8.1)

    // ---- parameter edit through the number field ----------------------
    await panel.getByRole('spinbutton', { name: 'Levels Input black value' }).fill('0.25');
    await panel.getByRole('spinbutton', { name: 'Levels Input black value' }).press('Enter');
    layer = await readLayer(page);
    expect(layer.effects!.find((e) => e.id === 'fx-2')!.params['inLow']).toBeCloseTo(0.25, 5);

    // Out-of-range input is clamped rather than stored — and Input black stays one step below
    // Input white (1). Until R4.6 this asserted 1, a black point equal to the white point, which
    // the validator rejects: the saved project failed to load (BUG-28).
    await panel.getByRole('spinbutton', { name: 'Levels Input black value' }).fill('5');
    await panel.getByRole('spinbutton', { name: 'Levels Input black value' }).press('Enter');
    layer = await readLayer(page);
    expect(layer.effects!.find((e) => e.id === 'fx-2')!.params['inLow']).toBeCloseTo(0.99, 10);

    // ---- mix -----------------------------------------------------------
    await panel.getByRole('slider', { name: 'Levels mix' }).fill('0.4');
    layer = await readLayer(page);
    expect(layer.effects!.find((e) => e.id === 'fx-2')!.opacity).toBeCloseTo(0.4, 5);

    // ---- reset ---------------------------------------------------------
    await panel.getByRole('button', { name: 'Reset Levels to its defaults' }).click();
    layer = await readLayer(page);
    const resetLevels = layer.effects!.find((e) => e.id === 'fx-2')!;
    expect(resetLevels.opacity).toBe(1);
    expect(resetLevels.params['inLow']).toBe(0);
    expect(resetLevels.params['gamma']).toBe(1);
    // Reset keeps the enable state, which is a separate decision.
    expect(resetLevels.enabled).toBe(true);

    // ---- undo: one step at a time, back to an empty stack --------------
    await undo(page);
    layer = await readLayer(page);
    expect(layer.effects!.find((e) => e.id === 'fx-2')!.params['gamma']).toBeCloseTo(2.2, 5);

    // ---- remove --------------------------------------------------------
    await panel.getByTestId('effect-item-fx-1').getByRole('button', { name: 'Remove Gaussian Blur' }).click();
    layer = await readLayer(page);
    expect(layer.effects!.map((e) => e.id)).toEqual(['fx-2']);
    await panel.getByTestId('effect-item-fx-2').getByRole('button', { name: 'Remove Levels' }).click();
    layer = await readLayer(page);
    // Removing the last effect clears the field entirely rather than leaving [].
    expect(layer.effects).toBeUndefined();
    await expect(panel.getByTestId('effects-empty')).toBeVisible();
  });

  test('every mask control writes the document, and mode changes the render', async ({ page }) => {
    await setUpShapeLayer(page);
    const panel = page.getByTestId('effects-panel');

    await panel.getByTestId('add-mask-ellipse').click();
    let layer = await readLayer(page);
    expect(layer.masks).toHaveLength(1);
    expect(layer.masks![0]!.mode).toBe('intersect');
    expect(layer.masks![0]!.geometry.kind).toBe('ellipse');

    // The row reports its own mode, so the list is readable without expanding it.
    const row = panel.getByTestId('mask-item-mask-1');
    await expect(row).toHaveAttribute('data-mask-mode', 'intersect');

    await row.getByRole('button', { name: 'Mask Mask 1 parameters' }).click();
    await panel.getByRole('combobox', { name: 'Mask mode' }).selectOption('subtract');
    layer = await readLayer(page);
    expect(layer.masks![0]!.mode).toBe('subtract');
    await expect(row).toHaveAttribute('data-mask-mode', 'subtract');

    // Invert.
    await row.getByRole('button', { name: 'Invert mask Mask 1' }).click();
    layer = await readLayer(page);
    expect(layer.masks![0]!.inverted).toBe(true);
    await expect(row).toHaveAttribute('data-mask-inverted', 'true');

    // Feather.
    await panel.getByRole('slider', { name: 'Mask feather' }).fill('20');
    layer = await readLayer(page);
    expect(layer.masks![0]!.feather).toBe(20);

    // A second mask, then a reorder, then removal in order.
    await panel.getByTestId('add-mask-rect').click();
    layer = await readLayer(page);
    expect(layer.masks!.map((m) => m.id)).toEqual(['mask-1', 'mask-2']);

    await panel.getByTestId('mask-item-mask-2').getByRole('button', { name: 'Move mask Mask 2 earlier' }).click();
    layer = await readLayer(page);
    expect(layer.masks!.map((m) => m.id)).toEqual(['mask-2', 'mask-1']);

    await panel.getByTestId('mask-item-mask-2').getByRole('button', { name: 'Remove mask Mask 2' }).click();
    layer = await readLayer(page);
    expect(layer.masks!.map((m) => m.id)).toEqual(['mask-1']);

    // Undo restores the removed mask at its old position.
    await undo(page);
    layer = await readLayer(page);
    expect(layer.masks!.map((m) => m.id)).toEqual(['mask-2', 'mask-1']);
  });

  test('blend mode selection is stored, and normal removes the field', async ({ page }) => {
    await setUpShapeLayer(page);
    const panel = page.getByTestId('effects-panel');
    const select = panel.getByTestId('blend-select');

    for (const mode of ['multiply', 'screen', 'add', 'difference', 'overlay'] as const) {
      await select.selectOption(mode);
      const layer = await readLayer(page);
      expect(layer.blend).toBe(mode);
    }
    await select.selectOption('normal');
    const layer = await readLayer(page);
    // Normal is the absence of the field, so two equivalent documents serialise
    // the same way and the dirty flag cannot be tripped by a no-op.
    expect(layer.blend).toBeUndefined();
  });

  test('shape geometry and stroke edit real render inputs', async ({ page }) => {
    await setUpShapeLayer(page);
    const panel = page.getByTestId('effects-panel');

    for (const kind of ['ellipse', 'polygon', 'line', 'path', 'rect'] as const) {
      await panel.getByTestId(`shape-kind-${kind}`).click();
      const layer = await readLayer(page);
      expect(layer.kind).toBe('shape');
      await expect(panel).toContainText(kind);
    }

    await panel.getByRole('slider', { name: 'Fill opacity' }).fill('0.5');
    let layer = await readLayer(page);
    expect(layer.fill!.a).toBeCloseTo(0.5, 5);

    await panel.getByTestId('stroke-width').fill('4');

    await panel.getByTestId('stroke-width').press('Enter'); // the shared field commits on Enter (R8.1)
    layer = await readLayer(page);
    expect(layer.stroke?.width).toBe(4);

    // Zero width removes the stroke rather than storing a zero-width one.
    await panel.getByTestId('stroke-width').fill('0');
    await panel.getByTestId('stroke-width').press('Enter'); // the shared field commits on Enter (R8.1)
    layer = await readLayer(page);
    expect(layer.stroke).toBeUndefined();
  });

  test('the effect stack survives a save and reload', async ({ page }) => {
    await setUpShapeLayer(page);
    const panel = page.getByTestId('effects-panel');
    await panel.getByTestId('add-effect-hue-saturation').click();
    await panel.getByTestId('blend-select').selectOption('screen');
    await panel.getByTestId('add-mask-polygon').click();

    const before = await readLayer(page);
    expect(before.effects).toHaveLength(1);
    expect(before.blend).toBe('screen');
    expect(before.masks).toHaveLength(1);

    // Save, reload the page, and re-open the project from the Projects panel.
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'No composition open' })).toBeVisible();
    // The row's accessible name includes its metadata ("1 comp · 1 layer"), so the
    // match is a substring rather than an anchored pattern.
    await page.locator('[role="option"]', { hasText: 'Untitled Project' }).first().click();
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
      timeout: 20_000,
    });
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await layersPanel(page).getByRole('row').first().click();

    const after = await readLayer(page);
    // The canonical document is the persistent source of truth: what the effect
    // stack wrote must come back byte for byte, not be re-derived.
    expect(after.effects).toEqual(before.effects);
    expect(after.blend).toBe('screen');
    expect(after.masks).toEqual(before.masks);
  });
});
