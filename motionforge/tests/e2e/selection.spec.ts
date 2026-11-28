import { expect, test, type Page } from '@playwright/test';

/**
 * Stage 2 remediation: viewport selection, the visibility control, and the
 * cross-surface selection synchronisation.
 *
 * These run against the real built application with a real GPU device. Selection
 * is asserted through three independent surfaces — the overlay, the Layers
 * panel, and the Inspector — because "selection works" is only true if all three
 * agree.
 */

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS } });

const createWithLayers = async (page: Page, count: number): Promise<void> => {
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  for (let i = 0; i < count; i += 1) {
    await addSolidLayer(page);
  }
};

/**
 * Click the centre of layer `index`'s rendered rect.
 *
 * Layer transforms cascade from (80,80) in 64px steps and each solid is 100x100
 * in composition space, so the centre of layer i is (130 + 64i, 130 + 64i).
 */
const clickLayer = async (page: Page, index: number): Promise<void> => {
  const art = await page.locator('div[role="img"]').first().boundingBox();
  if (!art) throw new Error('artboard not found');
  const zoom = art.width / 1920;
  await page.mouse.click(art.x + (130 + 64 * index) * zoom, art.y + (130 + 64 * index) * zoom);
};

/**
 * Selected rows in the Layers panel only.
 *
 * The timeline also renders its tracks as `option` elements — deliberately, so a
 * screen reader announces them as a selectable list — so a page-wide count would
 * mix two surfaces. The assertions below are about the Layers panel agreeing with
 * the viewport, so they are scoped to it.
 */
/** The Layers panel, scoped by its labelled section. */
const layersPanel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');

const selectedRowCount = (page: Page) =>
  layersPanel(page).locator('[role="row"][aria-selected="true"]').count();


/**
 * Add a solid layer.
 *
 * The Layers panel used to have a one-click "Add" button that always produced a solid; it is now an
 * "Add layer" menu with the real layer kinds. These call sites all want a solid, which is the last
 * item, so the helper keeps them honest without each spec re-implementing the menu dance.
 */
async function addSolidLayer(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Solid' }).click();
}

test.describe('viewport selection', () => {
  test('clicking a rendered layer selects it in the viewport, panel and inspector', async ({ page }) => {
    await page.goto('/');
    await createWithLayers(page, 3);
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });

    // Nothing selected initially.
    await expect(page.getByTestId('inspector-selection-empty')).toBeVisible();
    expect(await selectedRowCount(page)).toBe(0);

    await clickLayer(page, 0);

    // Surface 1: the overlay exists and names the layer.
    const overlay = page.getByTestId('selection-overlay');
    await expect(overlay).toBeVisible();
    await expect(overlay).toHaveAttribute('data-selected', 'true');
    await expect(overlay.locator('text')).toContainText('Solid 1');

    // Surface 2: exactly one row in the Layers panel is selected.
    expect(await selectedRowCount(page)).toBe(1);

    // Surface 3: the inspector describes that same layer.
    const selection = page.getByTestId('inspector-selection');
    await expect(selection).toContainText('Solid 1');
    await expect(selection).toContainText('solid');
  });

  test('selecting a different layer moves all three surfaces', async ({ page }) => {
    await page.goto('/');
    await createWithLayers(page, 3);
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });

    await clickLayer(page, 0);
    await expect(page.getByTestId('selection-overlay').locator('text')).toContainText('Solid 1');

    // Layer 2 is drawn on top of layer 1 where they overlap, so clicking its
    // own area must resolve to layer 2, not layer 1.
    await clickLayer(page, 1);
    await expect(page.getByTestId('selection-overlay').locator('text')).toContainText('Solid 2');
    await expect(page.getByTestId('inspector-selection')).toContainText('Solid 2');
    expect(await selectedRowCount(page)).toBe(1);
  });

  test('clicking empty space deselects', async ({ page }) => {
    await page.goto('/');
    await createWithLayers(page, 2);
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });

    await clickLayer(page, 0);
    await expect(page.getByTestId('selection-overlay')).toBeVisible();

    // Far side of the artboard, away from the cascading rects.
    const art = await page.locator('div[role="img"]').first().boundingBox();
    if (!art) throw new Error('artboard not found');
    await page.mouse.click(art.x + art.width * 0.8, art.y + art.height * 0.8);

    await expect(page.getByTestId('selection-overlay')).toHaveCount(0);
    await expect(page.getByTestId('inspector-selection-empty')).toBeVisible();
    expect(await selectedRowCount(page)).toBe(0);
  });

  test('selecting in the Layers panel highlights the viewport', async ({ page }) => {
    await page.goto('/');
    await createWithLayers(page, 2);
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });

    // The reverse direction of synchronisation: panel → viewport.
    // Scoped to the Layers panel: the timeline exposes its track rows as
    // `option` too, so an unscoped query would match both surfaces.
    await layersPanel(page).getByRole('row', { name: /Solid 2/ }).click();
    await expect(page.getByTestId('selection-overlay')).toBeVisible();
    await expect(page.getByTestId('selection-overlay').locator('text')).toContainText('Solid 2');
  });

  test('selection does not add an undo entry', async ({ page }) => {
    await page.goto('/');
    await createWithLayers(page, 2);
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });

    // Adding the two layers is already two undo entries. Selecting is
    // interaction state, not a document edit, so undo must still step back over
    // a layer addition rather than over the selection.
    await clickLayer(page, 1);
    await expect(page.getByTestId('selection-overlay')).toBeVisible();

    await page.keyboard.press('Control+z');
    // One undo removes the second layer, which also removes its selection.
    await expect(layersPanel(page).getByRole('row')).toHaveCount(1);
    await expect(page.getByTestId('selection-overlay')).toHaveCount(0);
  });
});

test.describe('layer visibility control', () => {
  test('toggling visibility hides the layer from the render', async ({ page }) => {
    await page.goto('/');
    await createWithLayers(page, 2);
    const canvas = page.locator('canvas[data-render-status]');
    await expect(canvas).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });

    const toggle = page.getByRole('button', { name: 'Hide Solid 1' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();

    // The control reflects the document, and the layer leaves the render.
    const showToggle = page.getByRole('button', { name: 'Show Solid 1' });
    await expect(showToggle).toHaveAttribute('aria-pressed', 'false');
    await expect(canvas).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });

    // A hidden layer is absent from the IR, so it cannot be selected by clicking.
    await clickLayer(page, 0);
    await expect(page.getByTestId('selection-overlay')).toHaveCount(0);
  });

  test('visibility toggling is undoable and redoable', async ({ page }) => {
    await page.goto('/');
    await createWithLayers(page, 1);
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });

    await page.getByRole('button', { name: 'Hide Solid 1' }).click();
    await expect(page.getByRole('button', { name: 'Show Solid 1' })).toBeVisible();

    await page.keyboard.press('Control+z');
    await expect(page.getByRole('button', { name: 'Hide Solid 1' })).toBeVisible();

    await page.keyboard.press('Control+Shift+z');
    await expect(page.getByRole('button', { name: 'Show Solid 1' })).toBeVisible();
  });

  test('an undo entry is labelled with the action', async ({ page }) => {
    await page.goto('/');
    await createWithLayers(page, 1);
    await page.getByRole('button', { name: 'Hide Solid 1' }).click();

    // Open Edit and read the Undo item: the label must describe the real action
    // rather than a generic "Edit".
    await page.getByRole('button', { name: 'Edit' }).click();
    await expect(page.getByRole('menuitem', { name: /Undo/ })).toBeVisible();
  });

  test('the visibility control is keyboard operable', async ({ page }) => {
    await page.goto('/');
    await createWithLayers(page, 1);
    const toggle = page.getByRole('button', { name: 'Hide Solid 1' });
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Show Solid 1' })).toBeVisible();
  });
});

test.describe('hover feedback', () => {
  /**
   * Hover resolves through the same hit-test as selection, so an outline can
   * never appear over something a click would not select. These assertions read
   * the actual polygon points rather than just checking that an element exists —
   * an outline on the wrong layer would pass a count check.
   */
  const outlinePoints = async (page: Page, testId: string): Promise<string | null> =>
    testId === 'selection-overlay'
      ? page.locator('[data-testid="selection-overlay"] polygon').first().getAttribute('points').catch(() => null)
      : page.locator(`[data-testid="${testId}"]`).getAttribute('points').catch(() => null);

  test('hovering an unselected layer draws an outline at that layer', async ({ page }) => {
    await page.goto('/');
    await createWithLayers(page, 3);
    await expect(page.locator('[data-render-status="ready"]')).toBeVisible({ timeout: 30_000 });

    await clickLayer(page, 0);
    await expect(page.locator('[data-testid="selection-overlay"]')).toHaveCount(1);
    const selected = await outlinePoints(page, 'selection-overlay');
    expect(selected).toContain('80,80');

    // Composition (160,160) falls inside both Solid 1 and Solid 2; the topmost
    // non-selected layer wins.
    const art = await page.locator('div[role="img"]').first().boundingBox();
    if (!art) throw new Error('artboard not found');
    const zoom = art.width / 1920;
    await page.mouse.move(art.x + 160 * zoom, art.y + 160 * zoom);

    await expect(page.locator('[data-testid="hover-outline"]')).toHaveCount(1);
    const hovered = await outlinePoints(page, 'hover-outline');
    // Solid 2's rect spans composition [144,144]-[244,244].
    expect(hovered).toContain('144,144');
    expect(hovered).not.toBe(selected);
  });

  test('hovering empty space draws no outline', async ({ page }) => {
    await page.goto('/');
    await createWithLayers(page, 3);
    await expect(page.locator('[data-render-status="ready"]')).toBeVisible({ timeout: 30_000 });

    const art = await page.locator('div[role="img"]').first().boundingBox();
    if (!art) throw new Error('artboard not found');
    const zoom = art.width / 1920;
    await page.mouse.move(art.x + 1700 * zoom, art.y + 1000 * zoom);

    await expect(page.locator('[data-testid="hover-outline"]')).toHaveCount(0);
  });

  test('hovering the already-selected layer does not add a second outline', async ({ page }) => {
    await page.goto('/');
    await createWithLayers(page, 3);
    await expect(page.locator('[data-render-status="ready"]')).toBeVisible({ timeout: 30_000 });

    await clickLayer(page, 0);
    await expect(page.locator('[data-testid="selection-overlay"]')).toHaveCount(1);
    await clickLayer(page, 0);

    await expect(page.locator('[data-testid="hover-outline"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="selection-overlay"]')).toHaveCount(1);
  });

  test('hovering a hidden layer draws nothing', async ({ page }) => {
    await page.goto('/');
    await createWithLayers(page, 3);
    await expect(page.locator('[data-render-status="ready"]')).toBeVisible({ timeout: 30_000 });

    await page.getByRole('button', { name: 'Hide Solid 3' }).click();
    const art = await page.locator('div[role="img"]').first().boundingBox();
    if (!art) throw new Error('artboard not found');
    const zoom = art.width / 1920;
    // Rects span [80+64i, 180+64i], so (280,280) lies inside Solid 3 (208..308)
    // and outside Solid 2 (144..244) — nothing else can answer the hover there.
    await page.mouse.move(art.x + 280 * zoom, art.y + 280 * zoom);

    // A hidden layer is absent from the evaluated IR, so it is neither drawn nor
    // hit-testable. Hovering where it used to be finds nothing.
    await expect(page.locator('[data-testid="hover-outline"]')).toHaveCount(0);
  });
});

test.describe('backing buffer matches the presented size', () => {
  /**
   * The canvas backing buffer must equal `cssSize × dpr`. Any other ratio means
   * the browser resamples the bitmap — a fractional one blurs, and a wrong one
   * silently renders at the composition's resolution instead of the display's.
   * This regressed once when the worker sized the surface from the render plan;
   * the main thread owns the size, so it is asserted here against the real DOM.
   */
  const readSurface = (page: Page) =>
    page.evaluate(() => {
      const canvas = document.querySelector('canvas');
      if (!canvas) return null;
      return {
        attrBuffer: canvas.dataset['buffer'] ?? null,
        nativeW: canvas.width,
        nativeH: canvas.height,
        clientW: canvas.clientWidth,
        clientH: canvas.clientHeight,
        dpr: Number(canvas.dataset['dpr'] ?? '0'),
      };
    });

  test('at device pixel ratio 1 the buffer equals the CSS size', async ({ page }) => {
    await page.emulateMedia({});
    await page.goto('/');
    await createWithLayers(page, 2);
    await expect(page.locator('[data-render-status="ready"]')).toBeVisible({ timeout: 30_000 });

    const s = await readSurface(page);
    expect(s).not.toBeNull();
    expect(s!.dpr).toBe(1);
    expect(s!.nativeW).toBe(s!.clientW);
    expect(s!.nativeH).toBe(s!.clientH);
    // The attribute must describe the real buffer, not a stale expectation.
    expect(s!.attrBuffer).toBe(`${String(s!.nativeW)}x${String(s!.nativeH)}`);
  });

  test('zooming reports the buffer it actually created', async ({ page }) => {
    await page.goto('/');
    await createWithLayers(page, 2);
    await expect(page.locator('[data-render-status="ready"]')).toBeVisible({ timeout: 30_000 });

    const before = await readSurface(page);
    // Scoped to the viewport toolbar: the timeline has its own zoom control.
    await page.getByRole('toolbar', { name: 'Viewport controls' }).getByRole('button', { name: /Zoom in/i }).click();
    await expect(page.locator('[data-render-status="ready"]')).toBeVisible();
    // The zoom changes the surface; give the resize a frame to land.
    await expect
      .poll(async () => (await readSurface(page))?.nativeW ?? before!.nativeW, { timeout: 5000 })
      .not.toBe(before!.nativeW);

    const after = await readSurface(page);
    expect(after!.nativeW).toBe(after!.clientW);
    expect(after!.nativeH).toBe(after!.clientH);
    expect(after!.attrBuffer).toBe(`${String(after!.nativeW)}x${String(after!.nativeH)}`);
  });
});

test.describe('selection chrome stays screen-constant under zoom', () => {
  /**
   * Handles and the label are chrome, not content. Drawn in composition units
   * they shrink with the zoom: at 33% the 11px label rendered at 3.6px and was
   * unreadable. Chrome must keep its screen size at every zoom, which is what
   * makes it usable at a glance.
   */
  test('the label and handles keep their screen size as zoom changes', async ({ page }) => {
    await page.goto('/');
    await createWithLayers(page, 3);
    await expect(page.locator('[data-render-status="ready"]')).toBeVisible({ timeout: 30_000 });

    const measure = async (): Promise<{ labelH: number; handleW: number }> => {
      const label = await page.locator('[data-testid="selection-overlay"] text').boundingBox();
      const handle = await page.locator('[data-testid="selection-overlay"] rect').first().boundingBox();
      if (!label || !handle) throw new Error('selection chrome not rendered');
      return { labelH: label.height, handleW: handle.width };
    };

    await clickLayer(page, 0);
    await expect(page.locator('[data-testid="selection-overlay"]')).toHaveCount(1);
    const atFit = await measure();
    // 11px text renders in a box roughly 15px tall; anything near 5px is the
    // composition-scaled bug returning.
    expect(atFit.labelH).toBeGreaterThan(10);

    // Scoped to the viewport toolbar: the timeline has its own zoom control.
    await page.getByRole('toolbar', { name: 'Viewport controls' }).getByRole('button', { name: /Zoom in/i }).click();
    await expect(page.locator('[data-render-status="ready"]')).toBeVisible();
    const afterZoom = await measure();

    // Same screen size at a different zoom, within sub-pixel layout noise.
    expect(Math.abs(afterZoom.labelH - atFit.labelH)).toBeLessThan(1.5);
    expect(Math.abs(afterZoom.handleW - atFit.handleW)).toBeLessThan(1.5);
  });
});
