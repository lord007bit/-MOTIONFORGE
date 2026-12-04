/**
 * R8 UX track: the UX issues the R1 inventory (`docs/renovation/UX_INVENTORY.md`) assigned to R8,
 * checked on the R8 captures (`docs/evidence/renovation/r8-ux/`), and the timing defect found
 * while checking UX-07.
 *
 * - UX-06: with the default layout the graph editor took the bottom dock and the timeline showed
 *   its transport, ruler and markers but not one whole layer row, at 1024 × 768 and at 1600 × 1000.
 *   Now all three rows of the sample show beside the curve editor at every size, and beside the
 *   node graph editor wherever the window has room for both (from 749 px tall).
 * - UX-07 / BUG-69: a notice covers part of the viewport. It fades after a few seconds, which is a
 *   time limit (SC 2.2.1) that could be neither turned off nor extended.
 * - UX-11: with nothing selected the inspector said "Composition" twice in a row: the identity
 *   line and the first section's title.
 * - UX-12: the transport's frame field clipped three digits (evidence that it no longer does).
 */
import { expect, test, type Page } from '@playwright/test';

// SwiftShader, as `stage12-spacing-focus` uses: BUG-70 must see the same layout (a WebGPU canvas, not
// the no-adapter state). The other tests here do not depend on it.
test.use({ launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'] } });

async function openSample(page: Page, size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open the sample project' }).first().click();
  // Layout only: no GPU is needed, so wait for the project rather than for a rendered frame.
  await expect(page.getByRole('banner')).toContainText('Sample — Animated title');
  await expect(page.getByTestId('timeline').locator('[data-layer-id]')).toHaveCount(3);
}

/**
 * Hit-test a layer row at the middle of its header and on its last pixel row (the hairline): the
 * graph or the scrollbar on top, or a track list that clips the row by even a pixel, fails this —
 * layout boxes alone would not (a 134 px timeline clipped the second row by 2 px and a probe at
 * +22 px missed it).
 */
async function wholeRows(page: Page): Promise<number> {
  const tracks = page.getByTestId('timeline').locator('[data-layer-id]');
  let whole = 0;
  for (let i = 0; i < await tracks.count(); i++) {
    const shown = await tracks.nth(i).evaluate((el) => {
      const r = el.getBoundingClientRect();
      const probe = (y: number) => { const hit = document.elementFromPoint(r.left + 40, y); return hit !== null && el.contains(hit); };
      return probe(r.top + 12) && probe(r.top + 24);
    });
    if (!shown) break;
    whole += 1;
  }
  return whole;
}

/** Give the first layer a node graph, so the node graph editor takes the graph slot. */
async function openNodeGraph(page: Page): Promise<number> {
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByRole('grid', { name: 'Composition layers' }).getByRole('row').first().click();
  await page.getByRole('button', { name: 'Add node graph' }).click();
  const canvas = page.getByRole('application', { name: /Node graph canvas/ });
  await expect(canvas).toBeVisible();
  return (await canvas.boundingBox())?.height ?? 0;
}

for (const size of [{ width: 1600, height: 1000 }, { width: 1024, height: 768 }, { width: 1280, height: 720 }]) {
  test(`UX-06: every layer row of the sample shows whole in the timeline beside the curve editor (${String(size.width)}×${String(size.height)}) [R8]`, async ({ page }) => {
    await openSample(page, size);
    await expect(page.getByTestId('timeline').locator('[data-layer-id]')).toHaveCount(3);
    await expect(page.locator('[data-graph]'), 'the graph editor is open by default').toHaveAttribute('data-graph', 'open');
    expect(await wholeRows(page), 'whole layer rows on screen').toBe(3);
    // The height the timeline gains comes out of the docks above it: the longest of them, the
    // export form, must still scroll its action into view and be able to press it.
    await page.getByRole('button', { name: 'Export media', exact: true }).click();
    const start = page.getByRole('button', { name: 'Start export' });
    await start.scrollIntoViewIfNeeded();
    const reachable = await start.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return hit !== null && el.contains(hit);
    });
    expect(reachable, 'Start export scrolls into view and is not covered').toBe(true);
  });
}


for (const size of [{ width: 1600, height: 1000 }, { width: 1024, height: 768 }, { width: 1280, height: 720 }]) {
  const roomy = size.height >= 749;
  test(`UX-06: beside the node graph editor the canvas keeps 200 px and the timeline shows ${roomy ? 'every row' : 'two whole rows'} (${String(size.width)}×${String(size.height)}) [R8]`, async ({ page }) => {
    await openSample(page, size);
    const canvasHeight = await openNodeGraph(page);
    expect(canvasHeight, 'the node graph canvas keeps its 200 px floor').toBeGreaterThanOrEqual(200);
    // At 720 px the window has no height to spare: the node graph keeps its floor and the timeline
    // two whole rows, with the third one scroll away. From 749 px the dock grows and all three show.
    expect(await wholeRows(page), 'whole layer rows on screen').toBe(roomy ? 3 : 2);
  });
}

test('BUG-69 / UX-07: notices fade by default, and a setting keeps them until dismissed [R8]', async ({ page }) => {
  await openSample(page, { width: 1600, height: 1000 });
  const notice = page.getByTestId('notice');
  await expect(notice).toBeVisible();
  await expect(notice, 'by default an informational notice fades (UX-07)').toBeHidden({ timeout: 10_000 });

  await page.getByRole('button', { name: 'Appearance' }).click();
  const keep = page.getByRole('checkbox', { name: 'Keep notifications until I dismiss them' });
  await expect(keep).not.toBeChecked();
  await keep.check();

  // The setting survives a reload, then the next notice stays past the fade time.
  await page.reload();
  await page.getByRole('button', { name: 'Appearance' }).click();
  await expect(page.getByRole('checkbox', { name: 'Keep notifications until I dismiss them' })).toBeChecked();
  // Creating a project posts an informational notice.
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(notice).toBeVisible();
  const shownAt = Date.now();
  await expect.poll(async () => {
    const visible = await notice.isVisible();
    if (!visible) return 'gone';
    return Date.now() - shownAt > 7_000 ? 'kept' : 'waiting';
  }, { timeout: 15_000, intervals: [500], message: 'the notice is still there after the 5 s fade' }).toBe('kept');
  await page.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(notice).toBeHidden();
});

test('UX-11: with nothing selected the inspector does not name the composition twice [R8]', async ({ page }) => {
  await openSample(page, { width: 1600, height: 1000 });
  const inspector = page.getByRole('region', { name: 'Inspector' });
  const firstSection = inspector.locator('section[data-section="properties"] button[aria-expanded]').first();
  await expect(firstSection).toHaveAccessibleName(/Overview/);
  await expect(firstSection).not.toHaveAccessibleName(/^Composition$/);
});

test('UX-12: the transport frame field shows a three-digit frame whole [R8]', async ({ page }) => {
  await openSample(page, { width: 1024, height: 768 });
  const field = page.getByRole('textbox', { name: 'Current frame' }).or(page.getByRole('spinbutton', { name: 'Current frame' }));
  await field.fill('299');
  await field.press('Enter');
  await expect(field).toHaveValue('299');
  const fits = await field.evaluate((el) => (el as HTMLInputElement).scrollWidth <= (el as HTMLInputElement).clientWidth);
  expect(fits, 'the value is not cut off').toBe(true);
});

test.describe('BUG-70: a control scrolled into view keeps its focus ring on screen (SC 2.4.11) [R8]', () => {
  /**
   * Found by CI on `5bc0537`: `stage12-spacing-focus` at 320 × 256 measured a focused transform field
   * 0.5 px past the bottom of the window. Under the SC 1.4.12 spacing the layout is fractional and
   * scroll offsets are whole pixels, so a control scrolled "just into view" lands flush with the edge
   * (here 255.5) or half a pixel past it (CI), and either way its 4 px focus ring is cut off.
   */
  test('320 × 256, text spacing on: every transform field, focused, has its whole ring inside the window', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 256 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Project', exact: true }).click();
    await page.getByRole('button', { name: 'Open the sample project' }).click();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await page.getByRole('grid', { name: 'Composition layers' }).getByText('Title', { exact: true }).click();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Show inspector', exact: true }).click();
    await page.addStyleTag({ content: '* {letter-spacing: .12em !important; word-spacing: .16em !important; line-height: 1.5 !important;} p {margin-bottom: 2em !important;}' });
    const RING = 4;
    for (const label of ['X', 'Y', 'Scale X', 'Scale Y', 'Rotation', 'Opacity']) {
      const input = page.getByRole('spinbutton', { name: label, exact: true });
      // Focus scrolls the field into view itself, as Tab does; that scroll is what BUG-70 is about.
      // (Playwright's scrollIntoViewIfNeeded waits for the element to be still across frames and
      // timed out under parallel load while the 320 px layout settled.)
      await input.focus();
      await expect(input).toBeFocused();
      const ring = () => input.evaluate((el, r) => {
        const b = el.getBoundingClientRect();
        return { top: b.top - r >= 0, bottom: b.bottom + r <= window.innerHeight };
      }, RING);
      await expect.poll(ring, { message: `${label}: the whole focus ring is inside the window` }).toEqual({ top: true, bottom: true });
    }
  });
});
