/**
 * Golden journeys J1–J8 (renovation R1.8, plan §10.2) — scaffolding.
 *
 * Each journey will eventually assert document state, canvas pixels and the exported artifact,
 * end to end. R1 lays down the structure so every later stage has a fixed place to make a journey
 * real, and so known defects are visible in the suite rather than only in a document:
 *
 *  - `test(...)`        — the part of the journey that works today, asserted for real.
 *  - `test.fail(...)`   — a step blocked by a **known, confirmed defect**. The assertion describes the
 *                         correct behaviour; it fails today, which Playwright counts as a pass. When
 *                         the owning stage fixes the defect the test starts passing, Playwright reports
 *                         it as an unexpected pass, and the fixer removes `.fail` deliberately.
 *  - `test.fixme(...)`  — a journey (or step) not yet written. The body lists the steps and the
 *                         stage that owns them. It is skipped, never silently green.
 *
 * Defect and gap IDs refer to `MotionForge - Audit and Renovation Plan.md` §4.
 */
import { readFileSync } from 'node:fs';
import { expect, test, type Download, type Page } from '@playwright/test';
import { decodePng } from './png-decode.js';
import { waitForPresented } from '../support/preview-presented.js';
import { projectRecords, waitForAutosavedLayers } from '../support/project-records.js';
import { savedSequenceFrames, startExport, videoCentrePixels, waitForExportDialog } from './export-dialog.js';
import { observeFor } from '../support/conditions.js';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });

interface DocLike {
  readonly id: string;
  readonly compositions: readonly { readonly layers: readonly { readonly id: string; readonly kind: string; readonly name: string }[] }[];
}

const readDoc = (page: Page) => page.evaluate(() => (window as unknown as { __mfDocument: DocLike }).__mfDocument);
const selectedId = (page: Page) => page.evaluate(() => (window as unknown as { __mfSelectedLayerId?: string | null }).__mfSelectedLayerId ?? null);
const layersPanel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');

async function createProject(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
}

async function addFromMenu(page: Page, item: string): Promise<void> {
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

/* ------------------------------------------------------------------------------------------ J1 */

test.describe('J1 · create → every layer kind → select/transform → save/reload', () => {
  test('every layer kind offered by the Layers menu is created and survives save and reload', async ({ page }) => {
    await createProject(page);
    for (const item of ['Solid', 'Rectangle', 'Ellipse', 'Text', 'Particle system', '3D scene']) {
      await addFromMenu(page, item);
    }
    const before = await readDoc(page);
    const kinds = before.compositions[0]!.layers.map((l) => l.kind).sort();
    expect(kinds).toEqual(['particle', 'scene3d', 'shape', 'shape', 'solid', 'text']);

    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();
    await page.reload();
    await page.getByRole('option', { name: /Untitled Project/ }).click();
    await expect.poll(async () => (await readDoc(page))?.compositions[0]?.layers.length ?? 0).toBe(6);
    const after = await readDoc(page);
    expect(after.compositions[0]!.layers.map((l) => l.id)).toEqual(before.compositions[0]!.layers.map((l) => l.id));
  });

  // The R1 `test.fail` for BUG-02 (a rectangle selected by a viewport click) is superseded by the
  // per-kind tests below, which cover the rectangle and every other kind and pass since R2.3.

  // GAP-01, fixed in R3.2: the R1 `test.fail` here became this real assertion.
  test('a layer can be deleted from the Layers panel, and the delete undoes [GAP-01]', async ({ page }) => {
    await createProject(page);
    await addFromMenu(page, 'Solid');
    await addFromMenu(page, 'Rectangle');
    const row = layersPanel(page).getByRole('row').first();
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete layer' }).click();
    await expect.poll(async () => (await readDoc(page)).compositions[0]!.layers.map((l) => l.kind)).toEqual(['shape']);
    await expect(layersPanel(page).getByRole('row')).toHaveCount(1);
    // The selection does not point at a layer that is gone.
    expect(await selectedId(page)).toBeNull();

    // The keyboard path: Delete on the focused row.
    await layersPanel(page).getByRole('row').first().click();
    await page.keyboard.press('Delete');
    await expect(layersPanel(page).getByRole('row')).toHaveCount(0);

    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await readDoc(page)).compositions[0]!.layers.map((l) => l.kind)).toEqual(['solid', 'shape']);
  });

  /**
   * BUG-02: every kind the Layers menu creates is clickable in the viewport, shows a selection
   * outline captioned with its kind, and a press on empty canvas clears the selection. Each kind is
   * tried alone so no other layer can be the thing that was hit.
   */
  for (const [item, kindLabel] of [
    ['Solid', 'Solid'],
    ['Rectangle', 'Shape'],
    ['Ellipse', 'Shape'],
    ['Text', 'Text'],
    ['Particle system', 'Particles'],
    ['3D scene', '3D scene'],
  ] as const) {
    test(`a ${item} layer is selected by clicking it in the viewport [BUG-02]`, async ({ page }) => {
      await createProject(page);
      await addFromMenu(page, item);
      // A particle system has no live particles on frame 0; give it a second of emission. Every
      // other kind stays on frame 0: moving the playhead re-evaluates, which hid BUG-19.
      if (item === 'Particle system') await page.getByRole('spinbutton', { name: 'Current frame' }).fill('30');
      const id = (await readDoc(page)).compositions[0]!.layers.at(-1)!.id;
      // Select through the panel first, only to learn where the layer is drawn.
      await layersPanel(page).getByRole('row').first().click();
      const overlay = page.getByTestId('selection-overlay');
      await expect(overlay).toHaveAttribute('data-kind', kindLabel);
      const box = await overlay.locator('polygon').boundingBox();
      const art = await page.locator('div[role="img"]').first().boundingBox();
      if (!box || !art) throw new Error('selection outline not drawn');

      // The 3D layer fills the frame, so the corner hits it; for every other kind it is empty canvas.
      await page.mouse.click(art.x + 4, art.y + 4);
      await expect.poll(() => selectedId(page)).toBe(item === '3D scene' ? id : null);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect.poll(() => selectedId(page), { timeout: 3_000 }).toBe(id);
      await expect(overlay).toBeVisible();
    });
  }

  /**
   * BUG-19: the first text layer in a session is evaluated before its font face registers. The
   * renderer re-evaluated when the face arrived, but the selection evaluation did not, so the text
   * was drawn with no outline and could not be clicked until the playhead moved. The playhead is
   * deliberately never touched here.
   */
  test('a new text layer is outlined and clickable without moving the playhead [BUG-19]', async ({ page }) => {
    await createProject(page);
    await addFromMenu(page, 'Text');
    const id = (await readDoc(page)).compositions[0]!.layers.at(-1)!.id;
    await layersPanel(page).getByRole('row').first().click();
    const overlay = page.getByTestId('selection-overlay');
    await expect(overlay).toHaveAttribute('data-kind', 'Text');
    const box = await overlay.locator('polygon').boundingBox();
    const art = await page.locator('div[role="img"]').first().boundingBox();
    if (!box || !art) throw new Error('selection outline not drawn');
    expect(box.width).toBeGreaterThan(10);
    await page.mouse.click(art.x + 4, art.y + 4);
    await expect.poll(() => selectedId(page)).toBe(null);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(() => selectedId(page), { timeout: 3_000 }).toBe(id);
    await expect(page.getByRole('spinbutton', { name: 'Current frame' })).toHaveValue('0');
  });

  test('every layer kind is selected from the keyboard, with the same outline and label [BUG-02]', async ({ page }) => {
    await createProject(page);
    const kinds = [
      ['Solid', 'Solid'],
      ['Rectangle', 'Shape'],
      ['Text', 'Text'],
      ['Particle system', 'Particles'],
      ['3D scene', '3D scene'],
    ] as const;
    for (const [item] of kinds) await addFromMenu(page, item);
    await page.getByRole('spinbutton', { name: 'Current frame' }).fill('30');
    const layers = (await readDoc(page)).compositions[0]!.layers;
    expect(layers).toHaveLength(kinds.length);
    const overlay = page.getByTestId('selection-overlay');
    for (const [i, [, kindLabel]] of kinds.entries()) {
      const layer = layers[i]!;
      const row = layersPanel(page).getByRole('row', { name: new RegExp(layer.name) }).first();
      await row.focus();
      await page.keyboard.press(i % 2 === 0 ? 'Enter' : ' ');
      await expect.poll(() => selectedId(page), { message: `${layer.name} selected from the keyboard` }).toBe(layer.id);
      await expect(overlay).toHaveAttribute('data-kind', kindLabel);
      await expect(overlay).toHaveAttribute('data-selected', 'true');
    }
  });

  test('dragging a shape moves it and one undo reverts the whole drag [BUG-02]', async ({ page }) => {
    await createProject(page);
    await addFromMenu(page, 'Ellipse');
    await layersPanel(page).getByRole('row').first().click();
    const before = (await page.evaluate(() => (window as unknown as { __mfDocument: { compositions: { layers: { transform: { x: number; y: number } }[] }[] } }).__mfDocument.compositions[0]!.layers.at(-1)!.transform));
    const box = await page.getByTestId('selection-overlay').locator('polygon').boundingBox();
    if (!box) throw new Error('selection outline not drawn');
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    for (let i = 1; i <= 8; i += 1) await page.mouse.move(cx + i * 10, cy + i * 5);
    await page.mouse.up();
    const xy = () => page.evaluate(() => {
      const t = (window as unknown as { __mfDocument: { compositions: { layers: { transform: { x: number; y: number } }[] }[] } }).__mfDocument.compositions[0]!.layers.at(-1)!.transform;
      return { x: t.x, y: t.y };
    });
    await expect.poll(async () => (await xy()).x).toBeGreaterThan(before.x + 20);
    expect((await xy()).y).toBeGreaterThan(before.y + 10);
    await page.keyboard.press('Control+z');
    await expect.poll(xy).toEqual({ x: before.x, y: before.y });
  });

  /**
   * J1 completion (R8.5): a layer moved with the viewport handles is exported where the preview
   * shows it. Each kind is tried alone on frame 30 (particles have live particles then). The
   * measure is the centre of the bright pixels (luma > 90: the default layers are bright, the
   * near-black background and the dim safe-area guides are not), as a fraction of the frame, in
   * the on-screen artboard (screenshotted with nothing selected, so no outline is captured) and in
   * the exported 1920×1080 still. They must agree within 2 % of the frame, and the
   * export must show the layer moved right and down from where it was created.
   */
  const inkCentre = (png: { width: number; height: number; pixels: Uint8Array }) => {
    let n = 0; let sx = 0; let sy = 0;
    for (let y = 0; y < png.height; y += 2) {
      for (let x = 0; x < png.width; x += 2) {
        const i = (y * png.width + x) * 4;
        const luma = 0.2126 * png.pixels[i]! + 0.7152 * png.pixels[i + 1]! + 0.0722 * png.pixels[i + 2]!;
        if (luma > 90) { n += 1; sx += x; sy += y; }
      }
    }
    return n === 0 ? null : { x: sx / n / png.width, y: sy / n / png.height };
  };
  for (const item of ['Rectangle', 'Ellipse', 'Text', 'Particle system']) {
    test(`a ${item} moved with the viewport handles is exported where the preview shows it [J1 R8.5]`, async ({ page }) => {
      test.setTimeout(180_000);
      await createProject(page);
      await addFromMenu(page, item);
      const frame = page.getByRole('spinbutton', { name: 'Current frame' });
      await frame.fill('30');
      await frame.press('Enter');
      await layersPanel(page).getByRole('row').first().click();
      const overlay = page.getByTestId('selection-overlay');
      await expect(overlay).toBeVisible();
      const box = await overlay.locator('polygon').boundingBox();
      const art = await page.locator('div[role="img"]').first().boundingBox();
      if (!box || !art) throw new Error('selection outline not drawn');
      const artboard = page.locator('div[role="img"]').first();

      // Where it was created, in the preview.
      const start = { x: (box.x + box.width / 2 - art.x) / art.width, y: (box.y + box.height / 2 - art.y) / art.height };

      const transform = () => readDoc(page).then((d) => JSON.stringify((d.compositions[0]!.layers.at(-1) as unknown as { transform: unknown }).transform));
      const created = await transform();

      // Drag it a fifth of the frame right and a sixth down with the handles' move gesture.
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      for (let i = 1; i <= 10; i += 1) await page.mouse.move(cx + (art.width / 5) * (i / 10), cy + (art.height / 6) * (i / 10));
      await page.mouse.up();
      await expect.poll(transform).not.toBe(created);

      // Deselect by pressing empty canvas (top-left; the layer went right and down) so the
      // screenshot holds only rendered pixels.
      await page.mouse.click(art.x + 4, art.y + 4);
      await expect.poll(() => selectedId(page)).toBeNull();
      await waitForPresented(page, async () => JSON.stringify(inkCentre(decodePng(await artboard.screenshot()))));
      const preview = inkCentre(decodePng(await artboard.screenshot()));
      if (!preview) throw new Error('nothing drawn in the preview');

      await page.getByRole('button', { name: 'Export media' }).click();
      const download = page.waitForEvent('download', { timeout: 150_000 });
      await startExport(page, { format: 'still', stillFrame: 30 });
      const queue = page.getByTestId('export-queue');
      await expect(queue.getByText('Done', { exact: false })).toBeVisible({ timeout: 150_000 });
      await queue.getByRole('button', { name: 'Save' }).first().click();
      const exported = decodePng(new Uint8Array(readFileSync((await (await download).path())!)));
      expect(exported.width).toBe(1920);
      const file = inkCentre(exported);
      if (!file) throw new Error('nothing drawn in the export');

      const near = (a: number, b: number) => Math.abs(a - b) <= 0.02;
      expect(near(file.x, preview.x) && near(file.y, preview.y), `export centre ${JSON.stringify(file)} vs preview ${JSON.stringify(preview)}`).toBe(true);
      expect(file.x, `moved right from ${start.x.toFixed(3)}`).toBeGreaterThan(start.x + 0.1);
      expect(file.y, `moved down from ${start.y.toFixed(3)}`).toBeGreaterThan(start.y + 0.08);
    });
  }
});

/* ------------------------------------------------------------------------------------------ J2 */

test.describe('J2 · keyframes → scrub → precomp → PNG sequence', () => {
  /**
   * R3.6: precompose a layer, animate inside the precomp, and export the **outer** composition as a
   * PNG sequence — with the precomp at 29.97 fps nested in a 30 fps host, so the frame mapping is
   * visible in the file. Host frame k shows precomp frame ⌊k · 30000/1001 / 30⌋ = ⌊0.999·k⌋, i.e.
   * k − 1 for 1 ≤ k ≤ 999: host frames 0 and 1 both show precomp frame 0. A same-index mapping (the
   * bug class BUG-12 belongs to) would move the solid between them; it must not move.
   *
   * Inside the precomp the solid's X is keyed linearly 40 → 140 over frames 0–10, 10 px a frame, so
   * the red solid's left edge in exported host frame k is at 40 + 10·max(0, k − 1) (+ the constant
   * offset of the 1:1 placement, which is zero because the precomp is the host's size).
   */
  test('precompose, animate inside, nest at 29.97 in 30 fps, export the outer comp as PNGs [GAP-03, BUG-12, BUG-23]', async ({ page }) => {
    test.setTimeout(240_000); // a 12-frame sequence export on SwiftShader, plus the UI journey
    await createProject(page);

    // A small, short host keeps the sequence cheap on SwiftShader: 320×180, 12 frames at 30 fps.
    await page.keyboard.press('Control+k');
    let dialog = page.getByRole('dialog', { name: /^Composition settings — Composition 1$/ });
    await dialog.getByLabel('Width', { exact: true }).fill('320');
    await dialog.getByLabel('Height', { exact: true }).fill('180');
    await dialog.getByLabel('Duration (frames)', { exact: true }).fill('12');
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(dialog).toBeHidden();

    // A 20×20 pure red solid.
    await addFromMenu(page, 'Solid');
    await layersPanel(page).getByRole('row').first().click();
    for (const [axis, v] of [['X', '20'], ['Y', '20']] as const) {
      const f = page.getByRole('spinbutton', { name: `Size ${axis}`, exact: true });
      await f.fill(v);
      await f.press('Enter');
    }
    const hex = page.getByRole('textbox', { name: 'Colour', exact: true });
    await hex.fill('#ff0000');
    await hex.press('Enter');

    // Precompose it from the row's context menu: one undo entry, and the new ref layer is selected.
    await layersPanel(page).getByRole('row').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Precompose layer' }).click();
    await expect.poll(async () => (await readDoc(page)).compositions.length).toBe(2);
    expect((await readDoc(page)).compositions[0]!.layers.map((l) => l.kind)).toEqual(['composition-ref']);
    await page.getByRole('button', { name: 'Edit' }).click();
    await expect(page.getByRole('menuitem', { name: /^Undo Precompose “Solid 1”/ })).toBeVisible();
    await page.keyboard.press('Escape');

    // Enter it from the keyboard (Mod+Enter on the selected ref row); the breadcrumb shows the path.
    await layersPanel(page).getByRole('row').first().focus();
    await page.keyboard.press('Control+Enter');
    const crumbs = page.getByRole('navigation', { name: 'Composition path' });
    await expect(crumbs).toBeVisible();
    await expect(crumbs.locator('[aria-current="page"]')).toHaveText(/^Precomp/);

    // Inside: key X linearly 40 → 140 over frames 0–10.
    await layersPanel(page).getByRole('row', { name: /Solid 1/ }).click();
    const x = page.getByRole('spinbutton', { name: 'X', exact: true });
    await x.fill('40');
    await x.press('Enter');
    await page.getByRole('button', { name: 'Set Position X keyframe at frame 0', exact: true }).click();
    await page.getByRole('slider', { name: 'Playhead position' }).first().focus();
    for (let i = 0; i < 10; i += 1) await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('slider', { name: 'Playhead position' }).first()).toHaveAttribute('aria-valuenow', '10');
    await x.fill('140');
    await x.press('Enter');

    // The precomp runs at 29.97 (30000/1001). Mouse path this time: the bar's settings button.
    await page.getByTestId('composition-bar').getByRole('button', { name: 'Composition settings' }).click();
    dialog = page.getByRole('dialog', { name: /^Composition settings — Precomp/ });
    await dialog.getByLabel('Frame rate', { exact: true }).selectOption('29.97');
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(dialog).toBeHidden();
    const inner = (await readDoc(page)) as unknown as {
      compositions: readonly { settings: { fpsNumerator: number; fpsDenominator: number }; tracks: readonly { property: string; keys: readonly { frame: number; value: number }[] }[] }[];
    };
    expect(inner.compositions[1]!.settings).toMatchObject({ fpsNumerator: 30000, fpsDenominator: 1001 });
    expect(inner.compositions[1]!.tracks.find((t) => t.property === 'transform.x')!.keys.map((k) => [k.frame, k.value])).toEqual([[0, 40], [10, 140]]);

    // Back out through the breadcrumb, then export the outer composition as a PNG sequence.
    await crumbs.getByRole('button', { name: 'Composition 1' }).click();
    await expect(crumbs).toBeHidden();
    await page.getByRole('button', { name: 'Export media' }).click();
    const outerId = await page.evaluate(() => (window as unknown as { __mfDocument: { compositions: { id: string }[] } }).__mfDocument.compositions[0]!.id);
    await expect(page.getByRole('combobox', { name: 'Composition', exact: true }), 'the export defaults to the composition being edited').toHaveValue(outerId);
    await expect(page.getByTestId('export-composition-summary')).toContainText('320×180, 12 frames at 30 fps');
    await page.getByRole('combobox', { name: 'Export size' }).selectOption('1');
    await startExport(page, { format: 'sequence' });
    const queue = page.getByTestId('export-queue');
    await expect(queue.getByText('Done', { exact: false })).toBeVisible({ timeout: 150_000 });

    const downloads: Download[] = [];
    page.on('download', (d) => { downloads.push(d); });
    await queue.getByRole('button', { name: 'Save 12 files' }).click(); // BUG-25: there was no button
    await expect.poll(() => downloads.length, { timeout: 30_000 }).toBe(12);
    const named = await Promise.all(downloads.map(async (d) => ({ name: d.suggestedFilename(), bytes: new Uint8Array(readFileSync((await d.path())!)) })));
    named.sort((a, b) => a.name.localeCompare(b.name));

    /** The left edge of the red solid on the middle of its rows, or −1 when there is no red. */
    const redLeft = (bytes: Uint8Array): number => {
      const png = decodePng(bytes);
      expect(png.width).toBe(320);
      for (let y = 0; y < png.height; y += 1) {
        for (let xx = 0; xx < png.width; xx += 1) {
          const i = (y * png.width + xx) * 4;
          if (png.pixels[i]! > 200 && png.pixels[i + 1]! < 60 && png.pixels[i + 2]! < 60) return xx;
        }
      }
      return -1;
    };
    const lefts = named.map((f) => redLeft(f.bytes));
    expect(lefts.every((l) => l >= 0), `every frame shows the solid: ${String(lefts)}`).toBe(true);
    const origin = lefts[0]!;
    const expected = Array.from({ length: 12 }, (_, k) => origin + 10 * Math.min(10, Math.max(0, Math.floor((k * 30000) / (1001 * 30)))));
    expect(lefts, 'host frame k shows precomp frame ⌊0.999·k⌋ (frames 0 and 1 identical)').toEqual(expected);
  });

  /**
   * R4 (GAP-05): colour animation, keyed entirely from the property tree, exports with the values
   * the preview shows. Red at frame 0 → green at frame 10, interpolated in linear light, so frame 5
   * is encode(½) = 188 on both red and green (an sRGB-space mix would give 128). Preview and export
   * are both compared with that golden value at frames 0, 5 and 10, and with each other.
   */
  for (const packaging of ['files', 'zip'] as const) {
  test(packaging === 'files'
    ? 'key a colour in the property tree, scrub, export: preview and PNGs agree at 3 frames [GAP-05]'
    : 'the same colour journey exported as one ZIP: unzip opens it, and its PNGs agree with the preview at 3 frames [GAP-09 R7.4]', async ({ page }) => {
    test.setTimeout(240_000);
    await createProject(page);
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: /^Composition settings — Composition 1$/ });
    await dialog.getByLabel('Width', { exact: true }).fill('320');
    await dialog.getByLabel('Height', { exact: true }).fill('180');
    await dialog.getByLabel('Duration (frames)', { exact: true }).fill('12');
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(dialog).toBeHidden();

    // A solid that covers the whole frame, pure red.
    await addFromMenu(page, 'Solid');
    await layersPanel(page).getByRole('row').first().click();
    for (const axis of ['X', 'Y'] as const) {
      const f = page.getByRole('spinbutton', { name: `Size ${axis}`, exact: true });
      await f.fill('2000');
      await f.press('Enter');
    }
    const hex = page.getByRole('textbox', { name: 'Colour', exact: true });
    await hex.fill('#ff0000');
    await hex.press('Enter');

    // Animate › Solid › Colour, from the keyboard: stopwatch at frame 0.
    const animate = page.locator('section[data-section="animate"]');
    await animate.locator('button[aria-expanded]').first().click();
    const tree = page.getByTestId('property-tree');
    await tree.getByRole('button', { name: 'Solid', exact: true }).click();
    const stopwatch = tree.getByRole('button', { name: 'Animate Solid Colour', exact: true });
    await stopwatch.focus();
    await page.keyboard.press('Enter');
    await expect(tree.getByRole('button', { name: 'Stop animating Solid Colour', exact: true })).toHaveAttribute('aria-pressed', 'true');

    // Frame 10: green, typed into the tree's colour field (an edit of an animated property keys it).
    const playhead = page.getByRole('slider', { name: 'Playhead position' }).first();
    const seek = async (frame: number) => {
      await playhead.focus();
      await page.keyboard.press('Home');
      for (let i = 0; i < frame; i += 1) await page.keyboard.press('ArrowRight');
      await expect(playhead).toHaveAttribute('aria-valuenow', String(frame));
    };
    await seek(10);
    const treeHex = tree.getByRole('textbox', { name: 'Solid Colour', exact: true });
    await treeHex.fill('#00ff00');
    await treeHex.press('Enter');
    await expect(tree.getByRole('button', { name: 'Remove Solid Colour key at frame 10', exact: true })).toBeVisible();

    const doc = (await readDoc(page)) as unknown as { compositions: { typedTracks?: { property: string; valueType: string; keys: { frame: number; value: number[] }[] }[] }[] };
    const track = doc.compositions[0]!.typedTracks!.find((t) => t.property === 'solid.color')!;
    expect(track.valueType).toBe('color');
    expect(track.keys.map((k) => [k.frame, k.value])).toEqual([[0, [1, 0, 0, 1]], [10, [0, 1, 0, 1]]]);

    // Scrub: the preview's centre pixel at frames 0, 5 and 10.
    const canvas = page.locator('canvas[data-render-status]');
    const previewAt = async (frame: number): Promise<number[]> => {
      await seek(frame);
      await expect(canvas).toHaveAttribute('data-rendered-frame', String(frame), { timeout: 20_000 });
      await expect(canvas).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });
      const centre = () => page.evaluate(() => {
        const c = document.querySelector('canvas[data-render-status]') as HTMLCanvasElement;
        const scratch = document.createElement('canvas');
        scratch.width = c.width;
        scratch.height = c.height;
        const ctx = scratch.getContext('2d')!;
        ctx.drawImage(c, 0, 0);
        const d = ctx.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data;
        return [d[0]!, d[1]!, d[2]!];
      });
      // The attribute means "drawn"; the canvas shows it a compositor frame later.
      await waitForPresented(page, async () => String(await centre()));
      return centre();
    };
    const GOLDEN: Record<number, number[]> = { 0: [255, 0, 0], 5: [188, 188, 0], 10: [0, 255, 0] };
    const near = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]!) <= 2);
    const preview: Record<number, number[]> = {};
    for (const f of [0, 5, 10]) {
      preview[f] = await previewAt(f);
      expect(near(preview[f]!, GOLDEN[f]!), `preview frame ${String(f)}: ${String(preview[f])} vs ${String(GOLDEN[f])}`).toBe(true);
    }

    // Export the sequence and decode the same frames.
    await page.getByRole('button', { name: 'Export media' }).click();
    await page.getByRole('combobox', { name: 'Export size' }).selectOption('1');
    await startExport(page, { format: 'sequence', packaging });
    const queue = page.getByTestId('export-queue');
    await expect(queue.getByText('Done', { exact: false })).toBeVisible({ timeout: 150_000 });
    const files = await savedSequenceFrames(page, queue, 12, packaging);
    for (const f of [0, 5, 10]) {
      const png = decodePng(files[f]!.bytes);
      const i = (Math.floor(png.height / 2) * png.width + Math.floor(png.width / 2)) * 4;
      const exported = [png.pixels[i]!, png.pixels[i + 1]!, png.pixels[i + 2]!];
      expect(near(exported, GOLDEN[f]!), `export frame ${String(f)} (${files[f]!.name}): ${String(exported)} vs ${String(GOLDEN[f])}`).toBe(true);
      expect(near(exported, preview[f]!), `export frame ${String(f)} matches the preview`).toBe(true);
    }

    // R7.5: a still exports the frame asked for (before R7 it was always frame 0).
    await startExport(page, { format: 'still', stillFrame: 5 });
    await expect(queue.getByText('Still (PNG) — frame 5')).toBeVisible();
    await expect(queue.getByTestId('export-job-succeeded')).toHaveCount(2, { timeout: 60_000 });
    const stillDownload = page.waitForEvent('download');
    await queue.getByTestId('export-job-succeeded').filter({ hasText: 'frame 5' }).getByRole('button', { name: 'Save', exact: true }).click();
    const still = await stillDownload;
    expect(still.suggestedFilename()).toMatch(/-0005\.png$/);
    const stillPng = decodePng(new Uint8Array(readFileSync((await still.path())!)));
    const si = (Math.floor(stillPng.height / 2) * stillPng.width + Math.floor(stillPng.width / 2)) * 4;
    const stillPixel = [stillPng.pixels[si]!, stillPng.pixels[si + 1]!, stillPng.pixels[si + 2]!];
    expect(near(stillPixel, GOLDEN[5]!), `still at frame 5: ${String(stillPixel)} vs ${String(GOLDEN[5])}`).toBe(true);
  });
  }

});

/* ------------------------------------------------------------------------------------------ J3 */

/** Builds a solid → output graph whose colour is #00ff00 on a fresh Solid layer, through the UI. */
async function buildGreenGraphLayer(page: Page, afterCreate?: () => Promise<void>): Promise<void> {
  await createProject(page);
  if (afterCreate) await afterCreate();
  await addFromMenu(page, 'Solid');
  await layersPanel(page).getByRole('row').first().click();
  await page.getByRole('button', { name: 'Add node graph' }).click();

  const graphCanvas = page.getByRole('application', { name: /Node graph canvas/ });
  const addGraphNode = async (type: string, fx: number, fy: number) => {
    const box = await graphCanvas.boundingBox();
    if (!box) throw new Error('graph canvas has no box');
    await page.mouse.dblclick(box.x + Math.round(box.width * fx), box.y + Math.round(box.height * fy));
    const dialog = page.getByRole('dialog', { name: 'Add a node' });
    await dialog.getByRole('textbox', { name: 'Search nodes' }).fill(type.split('.')[1]!);
    await dialog.locator(`[data-node-type="${type}"]`).click();
    await expect(dialog).toHaveCount(0);
  };
  await addGraphNode('source.solid', 0.3, 0.35);
  await addGraphNode('output.result', 0.55, 0.35);
  const out = await page.locator('[data-node-id] [data-port="out"][data-direction="out"]').first().boundingBox();
  const into = await page.locator('[data-node-id] [data-port="in"][data-direction="in"]').first().boundingBox();
  if (!out || !into) throw new Error('ports not laid out');
  await page.mouse.move(out.x + out.width / 2, out.y + out.height / 2);
  await page.mouse.down();
  await page.mouse.move(into.x + into.width / 2, into.y + into.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.locator('[data-node-id]').first().click({ position: { x: 60, y: 8 } });
  await page.locator('aside[aria-label="Node inspector"]').locator('#param-color').fill('#00ff00');
  await page.locator('[data-node-id]').nth(1).click({ position: { x: 60, y: 8 }, button: 'right' });
  await page.getByRole('menuitem', { name: 'Use as graph output' }).click();
}

test.describe('J3 · graph layer → animate parameters → preview → export parity', () => {
  test.describe.configure({ timeout: 180_000 });

  /**
   * BUG-01 decode-back check (R2.1). A graph whose output is a loud #00ff00 solid is attached to a
   * layer; the **preview** (a screenshot of the GPU canvas) and the **exported PNG** (decoded here)
   * must both show it at the composition centre, and agree with each other.
   *
   * Tolerance: ±6 per 8-bit channel. Both paths start from the same CPU graph pixels
   * (`renderer/graph-pixels.ts`) and composite in linear light; the preview is then scaled to the
   * on-screen artboard and captured by a screenshot, the export is read back at full size. The
   * measured difference is reported by the assertion message when it fails.
   */
  test('graph output appears in the preview and in the exported PNG, matching [BUG-01]', async ({ page }) => {
    await buildGreenGraphLayer(page);

    // Preview: the GPU canvas, captured as the user sees it.
    const canvas = page.locator('canvas[data-render-status]').first();
    /**
     * A point 12 % right of and below the centre, not the centre itself. The layer is selected, and
     * since R5.1 a graph layer is outlined like any other (viewport hit-testing), so a screenshot
     * of the canvas includes the anchor ring the transform gizmo draws at the centre. The fill is
     * uniform, so the offset point tests the same thing in the preview and in the exported file.
     */
    const centreOf = (png: { width: number; height: number; pixels: Uint8Array }) => {
      const i = (Math.floor(png.height * 0.62) * png.width + Math.floor(png.width * 0.62)) * 4;
      return [png.pixels[i]!, png.pixels[i + 1]!, png.pixels[i + 2]!];
    };
    await expect.poll(async () => centreOf(decodePng(await canvas.screenshot()))[1], { timeout: 15_000 }).toBeGreaterThan(240);
    const preview = centreOf(decodePng(await canvas.screenshot()));

    // Export: a still PNG, decoded back.
    await page.getByRole('button', { name: 'Export media' }).click();
    const download = page.waitForEvent('download', { timeout: 150_000 });
    await startExport(page, { format: 'still' });
    const queue = page.getByTestId('export-queue');
    await expect(queue.getByText('Done', { exact: false })).toBeVisible({ timeout: 150_000 });
    await expect(queue.getByTestId('export-skipped-layers'), 'the graph layer must not be reported as skipped').toHaveCount(0);
    await queue.getByRole('button', { name: 'Save' }).first().click();
    const exported = decodePng(new Uint8Array(readFileSync((await (await download).path())!)));
    expect(exported.width).toBe(1920);
    const file = centreOf(exported);

    expect(file[0], `exported centre ${String(file)} is the graph colour`).toBeLessThanOrEqual(6);
    expect(file[1]).toBeGreaterThanOrEqual(249);
    expect(file[2]).toBeLessThanOrEqual(6);
    for (let c = 0; c < 3; c += 1) {
      expect(Math.abs(file[c]! - preview[c]!), `channel ${String(c)}: preview ${String(preview)} vs export ${String(file)}`).toBeLessThanOrEqual(6);
    }
  });

  /**
   * The same graph layer through a **WebM (VP9)** export, decoded back by the browser's own video
   * decoder at t = 0.5 s and read from a canvas.
   *
   * Tolerance: ±24 per 8-bit channel against the PNG reference colour (0, 255, 0). VP9 is lossy and
   * stores 4:2:0 limited-range YUV, so a saturated primary does not survive bit-exactly (measured:
   * (0, 255, 11)). Before BUG-18 was fixed it decoded as (0, 215, 1) — a BT.601 conversion read as
   * BT.709 — and the export's own verifier rejected the file; 24 fails on that, and on any wrong,
   * missing or black layer.
   *
   * What J3 covers where: every CPU node category, preview path vs export frame source, exact
   * (tolerance 0) — `tests/unit/graph-export-parity.test.ts`. GPU preview vs decoded PNG (±6) and
   * decoded WebM (±24) — here.
   */
  test('graph output survives a WebM export, decoded back [BUG-01, BUG-18]', async ({ page }) => {
    // 300 frames at 1080p through VP9 on SwiftShader: about three minutes locally.
    test.setTimeout(480_000);
    await buildGreenGraphLayer(page);
    await page.getByRole('button', { name: 'Export media' }).click();
    const download = page.waitForEvent('download', { timeout: 400_000 });
    await startExport(page, { format: 'video', codec: 'vp9' });
    const queue = page.getByTestId('export-queue');
    await expect(queue.getByText('Done', { exact: false }).first()).toBeVisible({ timeout: 400_000 });
    await expect(queue.getByTestId('export-skipped-layers'), 'the graph layer must not be reported as skipped').toHaveCount(0);
    await queue.getByRole('button', { name: 'Save' }).first().click();
    const bytes = readFileSync((await (await download).path())!);
    expect(bytes.subarray(0, 4).toString('hex'), 'a WebM (EBML) file').toBe('1a45dfa3');

    const centre = await page.evaluate(async (b64: string) => {
      const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const video = document.createElement('video');
      video.muted = true;
      video.src = URL.createObjectURL(new Blob([raw], { type: 'video/webm' }));
      await new Promise<void>((resolve, reject) => {
        video.onloadeddata = () => resolve();
        video.onerror = () => reject(new Error(`video decode failed: ${String(video.error?.message)}`));
      });
      // Wait for the seeked frame to be presented, not just `seeked` (see J5's decode).
      const presented = new Promise<void>((resolve) => {
        const v = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
        if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(() => resolve());
        setTimeout(resolve, 3000);
      });
      video.currentTime = Math.min(0.5, video.duration / 2 || 0);
      await new Promise<void>((resolve) => { video.onseeked = () => resolve(); });
      await presented;
      const c = document.createElement('canvas');
      c.width = video.videoWidth;
      c.height = video.videoHeight;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(video, 0, 0);
      const d = ctx.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data;
      return { rgb: [d[0]!, d[1]!, d[2]!], width: c.width };
    }, bytes.toString('base64'));

    expect(centre.width).toBe(1920);
    const reference = [0, 255, 0];
    for (let c = 0; c < 3; c += 1) {
      expect(Math.abs(centre.rgb[c]! - reference[c]!), `channel ${String(c)}: decoded WebM centre ${String(centre.rgb)}`).toBeLessThanOrEqual(24);
    }
  });

  /**
   * R5.1 (GAP-05, GAP-06): a **graph parameter** animated from the node inspector renders the same
   * per-frame values in the preview and in the export. The solid node's colour is keyed green at
   * frame 0 with the inspector's stopwatch and red at frame 10 by editing the field with the
   * playhead there (an edit of an animated parameter keys it). Graph colours are linear, so frame
   * 5 is encode(½) = 188 on red and green — the same golden value as the R4 property-tree test, and
   * the same ±2 tolerance: both paths render the graph through `createGraphFrameRenderer` and
   * composite in linear light.
   */
  for (const output of ['png', 'mp4'] as const) {
  test(output === 'png'
    ? 'animate a graph parameter from the node inspector: preview and PNGs agree at 3 frames [GAP-05, GAP-06]'
    : 'animated graph parameters through an MP4 export: decoded frames agree with the preview at 3 frames [R7.3]', async ({ page }) => {
    test.setTimeout(240_000);
    await buildGreenGraphLayer(page, async () => {
      await page.keyboard.press('Control+k');
      const dialog = page.getByRole('dialog', { name: /^Composition settings — Composition 1$/ });
      await dialog.getByLabel('Width', { exact: true }).fill('320');
      await dialog.getByLabel('Height', { exact: true }).fill('180');
      await dialog.getByLabel('Duration (frames)', { exact: true }).fill('12');
      await dialog.getByRole('button', { name: 'Apply' }).click();
      await expect(dialog).toBeHidden();
    });

    const inspector = page.locator('aside[aria-label="Node inspector"]');
    // The solid node is the selected one after `buildGreenGraphLayer` right-clicked the output; select it again.
    await page.locator('[data-node-id]').first().click({ position: { x: 60, y: 8 } });
    await expect(inspector.getByTestId('graph-param-animation-hint')).toContainText('frame 0');
    const stopwatch = inspector.getByRole('button', { name: 'Animate Colour', exact: true });
    await stopwatch.focus();
    await page.keyboard.press('Enter');
    await expect(inspector.getByRole('button', { name: 'Stop animating Colour', exact: true })).toHaveAttribute('aria-pressed', 'true');

    const playhead = page.getByRole('slider', { name: 'Playhead position' }).first();
    const seek = async (frame: number) => {
      await playhead.focus();
      await page.keyboard.press('Home');
      for (let i = 0; i < frame; i += 1) await page.keyboard.press('ArrowRight');
      await expect(playhead).toHaveAttribute('aria-valuenow', String(frame));
    };
    await seek(10);
    await inspector.locator('#param-color').fill('#ff0000');
    await expect(inspector.getByRole('button', { name: 'Stop animating Colour', exact: true })).toHaveText('◆');

    // The keys are on the host layer at graph.<node>.<param>, linear RGBA; the authored value is untouched.
    const doc = (await readDoc(page)) as unknown as {
      compositions: { layers: { id: string; graphId?: string }[]; typedTracks?: { layerId: string; property: string; valueType: string; keys: { frame: number; value: number[] }[] }[] }[];
      graphs: { id: string; nodes: { id: string; type: string; params: Record<string, unknown> }[] }[];
    };
    const host = doc.compositions[0]!.layers.find((l) => l.graphId)!;
    const solid = doc.graphs.find((g) => g.id === host.graphId)!.nodes.find((n) => n.type === 'source.solid')!;
    const track = doc.compositions[0]!.typedTracks!.find((t) => t.property === `graph.${solid.id}.color`)!;
    expect(track.layerId).toBe(host.id);
    expect(track.valueType).toBe('color');
    expect(track.keys.map((k) => [k.frame, k.value])).toEqual([[0, [0, 1, 0, 1]], [10, [1, 0, 0, 1]]]);
    expect(solid.params.color).toEqual([0, 1, 0, 1]);

    // Scrub: the preview's centre pixel at frames 0, 5 and 10.
    const canvas = page.locator('canvas[data-render-status]');
    const previewAt = async (frame: number): Promise<number[]> => {
      await seek(frame);
      await expect(canvas).toHaveAttribute('data-rendered-frame', String(frame), { timeout: 20_000 });
      await expect(canvas).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });
      const centre = () => page.evaluate(() => {
        const c = document.querySelector('canvas[data-render-status]') as HTMLCanvasElement;
        const scratch = document.createElement('canvas');
        scratch.width = c.width;
        scratch.height = c.height;
        const ctx = scratch.getContext('2d')!;
        ctx.drawImage(c, 0, 0);
        const d = ctx.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data;
        return [d[0]!, d[1]!, d[2]!];
      });
      await waitForPresented(page, async () => String(await centre()));
      return centre();
    };
    const GOLDEN: Record<number, number[]> = { 0: [0, 255, 0], 5: [188, 188, 0], 10: [255, 0, 0] };
    const near = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]!) <= 2);
    const preview: Record<number, number[]> = {};
    for (const f of [0, 5, 10]) {
      preview[f] = await previewAt(f);
      expect(near(preview[f]!, GOLDEN[f]!), `preview frame ${String(f)}: ${String(preview[f])} vs ${String(GOLDEN[f])}`).toBe(true);
    }
    // While animated, the inspector shows the value at the playhead (frame 10 here: red).
    await expect(inspector.locator('#param-color')).toHaveValue('#ff0000');

    // Export the sequence and decode the same frames.
    await page.getByRole('button', { name: 'Export media' }).click();
    await page.getByRole('combobox', { name: 'Export size' }).selectOption('1');
    await startExport(page, output === 'png' ? { format: 'sequence' } : { format: 'video', container: 'mp4' });
    const queue = page.getByTestId('export-queue');
    await expect(queue.getByText('Done', { exact: false })).toBeVisible({ timeout: 150_000 });
    await expect(queue.getByTestId('export-skipped-layers'), 'the graph layer must not be reported as skipped').toHaveCount(0);
    if (output === 'mp4') {
      /**
       * MP4 (R7.3), decoded by the browser's own player at the same frames. Lossy 4:2:0 video of a
       * flat colour: ±16 per channel (the runner's own read-back allows a mean error of 12).
       */
      const download = page.waitForEvent('download', { timeout: 60_000 });
      await queue.getByRole('button', { name: 'Save', exact: true }).first().click();
      const bytes = new Uint8Array(readFileSync((await (await download).path())!));
      expect(Buffer.from(bytes.subarray(4, 8)).toString('latin1'), 'an MP4 (ftyp) file').toBe('ftyp');
      const decoded = await videoCentrePixels(page, bytes, 'video/mp4', [0, 5, 10], 30);
      const nearVideo = (a: readonly number[], b: readonly number[]) => b.every((v, i) => Math.abs(a[i]! - v) <= 16);
      [0, 5, 10].forEach((f, n) => {
        expect(decoded[n]![3], 'a decoded frame was drawn').toBe(255);
        expect(nearVideo(decoded[n]!, GOLDEN[f]!), `MP4 frame ${String(f)}: ${String(decoded[n])} vs ${String(GOLDEN[f])}`).toBe(true);
        expect(nearVideo(decoded[n]!, preview[f]!), `MP4 frame ${String(f)} matches the preview`).toBe(true);
      });
      return;
    }
    const files = await savedSequenceFrames(page, queue, 12, 'files');
    for (const f of [0, 5, 10]) {
      const png = decodePng(files[f]!.bytes);
      const i = (Math.floor(png.height / 2) * png.width + Math.floor(png.width / 2)) * 4;
      const exported = [png.pixels[i]!, png.pixels[i + 1]!, png.pixels[i + 2]!];
      expect(near(exported, GOLDEN[f]!), `export frame ${String(f)} (${files[f]!.name}): ${String(exported)} vs ${String(GOLDEN[f])}`).toBe(true);
      expect(near(exported, preview[f]!), `export frame ${String(f)} matches the preview`).toBe(true);
    }
  });
  }
  /**
   * R5.5 "View on canvas": the selected node's output replaces the graph's on the main canvas,
   * as a preview only. The graph's output node is set to opacity 0, so the canvas shows no green;
   * viewing the solid node shows it; the document's output is never changed; turning the view off
   * (or closing the editor) returns to the real output.
   */
  test('view a graph node on the canvas without changing the graph output [R5.5]', async ({ page }) => {
    await buildGreenGraphLayer(page);
    const inspector = page.locator('aside[aria-label="Node inspector"]');
    const centreGreen = async () => {
      const canvas = page.locator('canvas[data-render-status]');
      await expect(canvas).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });
      const read = () => page.evaluate(() => {
        const c = document.querySelector('canvas[data-render-status]') as HTMLCanvasElement;
        const scratch = document.createElement('canvas');
        scratch.width = c.width;
        scratch.height = c.height;
        const ctx = scratch.getContext('2d')!;
        ctx.drawImage(c, 0, 0);
        return ctx.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data[1]!;
      });
      await waitForPresented(page, async () => String(await read()));
      return read();
    };
    await expect.poll(centreGreen, { timeout: 20_000 }).toBeGreaterThan(240);

    // The output node (second) at opacity 0: nothing of the graph on the canvas.
    await page.locator('[data-node-id]').nth(1).click({ position: { x: 60, y: 8 } });
    await expect(inspector.getByTestId('graph-view-on-canvas'), 'the output node has no image of its own to view').toHaveCount(0);
    await inspector.locator('#param-opacity').fill('0');
    await inspector.locator('#param-opacity').press('Enter'); // the shared field commits on Enter (R8.1)
    await expect.poll(centreGreen, { timeout: 20_000 }).toBeLessThan(40);

    // View the solid node: green again, and the document still names the output node.
    await page.locator('[data-node-id]').first().click({ position: { x: 60, y: 8 } });
    await inspector.getByTestId('graph-view-on-canvas').click();
    await expect(inspector.getByTestId('graph-view-on-canvas')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(centreGreen, { timeout: 20_000 }).toBeGreaterThan(240);
    const doc = (await readDoc(page)) as unknown as { graphs: { outputNodeId: string; nodes: { id: string; type: string }[] }[] };
    expect(doc.graphs[0]!.nodes.find((n) => n.id === doc.graphs[0]!.outputNodeId)!.type, 'the saved output is unchanged').toBe('output.result');

    // Off again: back to the real (transparent) output.
    await inspector.getByTestId('graph-view-on-canvas').click();
    await expect.poll(centreGreen, { timeout: 20_000 }).toBeLessThan(40);
    // On, then close the editor: the view does not outlive it.
    await inspector.getByTestId('graph-view-on-canvas').click();
    await expect.poll(centreGreen, { timeout: 20_000 }).toBeGreaterThan(240);
    await page.keyboard.press('Control+4');
    await expect.poll(centreGreen, { timeout: 20_000 }).toBeLessThan(40);
  });
});

/* ------------------------------------------------------------------------------------------ J4 */

test.describe('J4 · 3D layer → pick, gizmo, animate, import glTF → preview and export', () => {
  /**
   * R6 (GAP-08). The whole 3D path a user takes, through the UI only: import a glTF model into the
   * media library, place it (a new 3D layer with the model, a key light and a camera), pick it in
   * the 3D viewport, drag it with the gizmo (one undo entry), animate its X from the property tree,
   * then compare the composition preview with an exported PNG sequence at two frames, and reload.
   *
   * What is compared, and the tolerances. The model is `tests/fixtures/models/textured-crate.glb`:
   * a cube with an orange/blue checker texture and a red roof (a second mesh). Each picture is
   * reduced to (a) the horizontal centre of the pixels that differ from the background, as a
   * fraction of the width, and (b) the share of those pixels in each colour family. Preview and
   * export draw at different sizes, so exact pixels cannot be compared; these measures are size-free.
   * Centre within 0.02 of the width, family shares within 0.08. The animation must move the centre
   * right by more than 0.05 of the width between the two frames, in both.
   */
  const STUDIO_HDR = readFileSync('tests/fixtures/environments/studio-small-03-256.hdr');
  const STUDIO_EXR = readFileSync('tests/fixtures/environments/studio-small-03-256.exr');
  const CRATE = readFileSync('tests/fixtures/models/textured-crate.glb');

  interface Measure { readonly centreX: number; readonly coverage: number; readonly orange: number; readonly blue: number; readonly red: number }
  const LIN = Array.from({ length: 256 }, (_, v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  /**
   * The pictures are display-referred (sRGB bytes); each pixel is decoded to linear before its hue
   * ratios are taken. The texture's orange (235, 120, 20) has linear green/red ≈ 0.23, the roof's
   * red ≈ 0.06, and blue dominates. Before BUG-45 the 3D layer reached the screen without its sRGB
   * encoding — the orange showed as (77, 19, 3) — and decoding that a second time put it under 0.1,
   * in the red band, which is how this journey found the bug.
   */
  const measure = (pixels: ArrayLike<number>, width: number, height: number): Measure => {
    const bg = [pixels[0]!, pixels[1]!, pixels[2]!];
    let n = 0, sumX = 0, orange = 0, blue = 0, red = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4;
        const r = pixels[i]!, g = pixels[i + 1]!, b = pixels[i + 2]!;
        if (Math.abs(r - bg[0]!) + Math.abs(g - bg[1]!) + Math.abs(b - bg[2]!) < 40) continue;
        n += 1;
        sumX += x;
        // Hue ratios are taken in linear light, where lighting scales every channel alike; in
        // sRGB a dimly lit orange and a brightly lit red can have the same green/red ratio.
        const lr = LIN[r]!, lg = LIN[g]!, lb = LIN[b]!;
        if (lr > 0.02 && lg >= lr * 0.12 && lg <= lr * 0.45 && lb < lg * 0.5) orange += 1;
        else if (lr > 0.02 && lg < lr * 0.1 && lb < lr * 0.1) red += 1;
        if (lb > 0.02 && lb > lr * 2 && lb > lg * 1.5) blue += 1;
      }
    }
    return { centreX: n === 0 ? -1 : sumX / n / width, coverage: n / (width * height), orange: orange / Math.max(1, n), blue: blue / Math.max(1, n), red: red / Math.max(1, n) };
  };

  test('import a glTF, place it, pick and drag it, animate it; viewport, preview, PNG and WebM export agree; it survives reload [GAP-08, R6]', async ({ page }) => {
    test.setTimeout(720_000);
    await createProject(page);
    // Small and short, so the 3D sequence export stays cheap on SwiftShader: 320×180, 11 frames.
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: /^Composition settings — Composition 1$/ });
    await dialog.getByLabel('Width', { exact: true }).fill('320');
    await dialog.getByLabel('Height', { exact: true }).fill('180');
    await dialog.getByLabel('Duration (frames)', { exact: true }).fill('11');
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(dialog).toBeHidden();

    // Import: parsed and measured before it is stored, and said so.
    await page.getByRole('button', { name: 'Media', exact: true }).click();
    await page.getByTestId('import-model-input').setInputFiles({ name: 'textured-crate.glb', mimeType: 'model/gltf-binary', buffer: CRATE });
    await expect(page.getByText('Imported “textured-crate.glb”.')).toBeVisible({ timeout: 20_000 });
    const media = page.locator('section[aria-labelledby="media-panel-title"]');
    await expect(page.getByTestId('media-summary')).toContainText('1 model');
    await expect(media.getByText('3D model · 18 triangles · 2 meshes')).toBeVisible();

    // Place: a new 3D layer with the model, a light and a camera, selected.
    await media.getByRole('button', { name: 'Place textured-crate.glb in a 3D layer' }).click();
    type SceneDoc = { assets?: { id: string; kind: string }[]; compositions: { tracks: { property: string; keys: { frame: number; value: number }[] }[]; layers: { id: string; kind: string; scene?: { objects: { id: string; name: string; primitive: string; modelAssetId?: string; transform: { position: number[] } }[]; lights: unknown[]; cameras: unknown[] } }[] }[] };
    const doc = () => page.evaluate(() => (window as unknown as { __mfDocument: unknown }).__mfDocument) as Promise<SceneDoc>;
    await expect.poll(async () => (await doc()).compositions[0]!.layers.filter((l) => l.kind === 'scene3d').length).toBe(1);
    const placed = await doc();
    const layer = placed.compositions[0]!.layers.find((l) => l.kind === 'scene3d')!;
    expect(layer.scene!.objects.map((o) => [o.name, o.primitive])).toEqual([['textured-crate', 'model']]);
    expect(layer.scene!.lights).toHaveLength(1);
    expect(layer.scene!.cameras).toHaveLength(1);
    const objectId = layer.scene!.objects[0]!.id;
    expect(placed.assets?.find((a) => a.id === layer.scene!.objects[0]!.modelAssetId)?.kind).toBe('model');
    const x = async () => (await doc()).compositions[0]!.layers.find((l) => l.id === layer.id)!.scene!.objects[0]!.transform.position[0]!;

    // Pick it in the 3D viewport: click empty space (clears), then the model at the orbit target.
    await page.getByTestId('toggle-3d-viewport').click();
    const canvas3d = page.getByTestId('viewport-3d-canvas');
    const drawn = () => expect(page.getByTestId('viewport-3d-draw-state')).toHaveAttribute('data-state', 'drawn', { timeout: 120_000 });
    await drawn();
    const box = (await canvas3d.boundingBox())!;
    const clickAt = async (cx: number, cy: number) => {
      await page.mouse.move(box.x + cx, box.y + cy);
      await page.mouse.down();
      await page.mouse.up();
    };
    await clickAt(12, 12);
    const hierarchyButton = page.locator('[aria-label="Scene hierarchy"]').getByRole('button', { name: /textured-crate/ }).first();
    await expect(hierarchyButton).toHaveAttribute('aria-pressed', 'false');
    await clickAt(box.width / 2, box.height / 2);
    await expect(hierarchyButton).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('viewport-3d-model-info')).toContainText('18 triangles, 2 meshes, 1 texture');

    // Drag the X handle: many pointer moves, one undo entry.
    const grab = (await page.locator('[data-handle="translate-x"]').getAttribute('data-grab'))!.split(',').map(Number) as [number, number];
    const from = { x: box.x + grab[0], y: box.y + grab[1] };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i += 1) await page.mouse.move(from.x + i * 6, from.y);
    await page.mouse.up();
    await expect.poll(x).not.toBe(0);
    const dragged = await x();
    expect(Math.abs(dragged)).toBeGreaterThan(0.1);
    await canvas3d.focus();
    await page.keyboard.press('Control+z');
    await expect.poll(x).toBe(0);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(x).toBe(dragged);

    // Animate X from the property tree: key at frame 0 (the dragged value), then dragged + 1.5 at frame 10.
    await page.getByTestId('toggle-3d-viewport').click();
    const animate = page.locator('section[data-section="animate"]');
    if ((await animate.locator('button[aria-expanded]').first().getAttribute('aria-expanded')) !== 'true') await animate.locator('button[aria-expanded]').first().click();
    const tree = page.getByTestId('property-tree');
    await tree.getByRole('button', { name: 'textured-crate', exact: true }).click();
    const path = `object.${objectId}.position.x`;
    await tree.getByRole('button', { name: 'Animate textured-crate Position X', exact: true }).click();
    const playhead = page.getByRole('slider', { name: 'Playhead position' }).first();
    const seek = async (frame: number) => {
      await playhead.focus();
      await page.keyboard.press('Home');
      for (let i = 0; i < frame; i += 1) await page.keyboard.press('ArrowRight');
      await expect(playhead).toHaveAttribute('aria-valuenow', String(frame));
    };
    await seek(10);
    const field = tree.getByRole('spinbutton', { name: 'textured-crate Position X', exact: true });
    // Type a value with three decimals and expect exactly it: typing the full-precision sum and
    // rounding both sides failed whenever the dragged value fell on a rounding edge (…775).
    const typed = Number((dragged + 1.5).toFixed(3));
    await field.fill(String(typed));
    await field.press('Enter');
    await expect.poll(async () => (await doc()).compositions[0]!.tracks.find((t) => t.property === path)?.keys.map((k) => [k.frame, Number(k.value.toFixed(3))]))
      .toEqual([[0, Number(dragged.toFixed(3))], [10, typed]]);

    // The preview at frames 0 and 10.
    const preview = page.locator('canvas[data-render-status]');
    const previewAt = async (frame: number): Promise<Measure> => {
      await seek(frame);
      await expect(preview).toHaveAttribute('data-rendered-frame', String(frame), { timeout: 60_000 });
      await expect(preview).toHaveAttribute('data-render-status', 'ready', { timeout: 60_000 });
      const read = () => page.evaluate(() => {
        const c = document.querySelector('canvas[data-render-status]') as HTMLCanvasElement;
        const scratch = document.createElement('canvas');
        scratch.width = c.width;
        scratch.height = c.height;
        const ctx = scratch.getContext('2d')!;
        ctx.drawImage(c, 0, 0);
        return { width: c.width, height: c.height, data: Array.from(ctx.getImageData(0, 0, c.width, c.height).data) };
      });
      await waitForPresented(page, async () => { const r = await read(); return String(r.data.reduce((a, v, i) => (a + v * (i % 97)) % 1_000_003, 0)); });
      const r = await read();
      return measure(r.data, r.width, r.height);
    };
    const shown = { 0: await previewAt(0), 10: await previewAt(10) };
    for (const m of Object.values(shown)) {
      expect(m.coverage, 'the model is in the preview').toBeGreaterThan(0.01);
      expect(m.orange, 'its texture is in the preview').toBeGreaterThan(0.15);
      expect(m.blue).toBeGreaterThan(0.15);
    }
    expect(shown[10].centreX - shown[0].centreX, 'the animation moves it right in the preview').toBeGreaterThan(0.05);

    // The 3D viewport, through the scene camera, at the same two frames. It renders at its own
    // canvas size and aspect, so its centre is not comparable with the composition's; the colour
    // shares are, and the animation must move the model right here too.
    await page.getByTestId('toggle-3d-viewport').click();
    await drawn();
    await page.getByRole('button', { name: 'scene camera', exact: true }).click();
    await expect(canvas3d).toHaveAttribute('data-view', 'camera');
    // Nothing selected, so no selection highlight is in the picture.
    await clickAt(12, 12);
    await expect(hierarchyButton).toHaveAttribute('aria-pressed', 'false');
    const viewportAt = async (frame: number): Promise<Measure> => {
      const before = Number(await canvas3d.getAttribute('data-render-count'));
      await seek(frame);
      await expect.poll(async () => Number(await canvas3d.getAttribute('data-render-count')), { timeout: 60_000 }).toBeGreaterThan(before);
      await drawn();
      const r = await canvas3d.evaluate((c: HTMLCanvasElement) => ({ width: c.width, height: c.height, data: Array.from(c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data) }));
      return measure(r.data, r.width, r.height);
    };
    const inViewport = { 10: await viewportAt(10), 0: await viewportAt(0) };
    for (const f of [0, 10] as const) {
      const detail = `frame ${String(f)}: viewport ${JSON.stringify(inViewport[f])} vs preview ${JSON.stringify(shown[f])}`;
      for (const k of ['orange', 'blue', 'red'] as const) expect(Math.abs(inViewport[f][k] - shown[f][k]), `${k}, ${detail}`).toBeLessThan(0.08);
    }
    expect(inViewport[10].centreX - inViewport[0].centreX, 'the animation moves it right in the viewport').toBeGreaterThan(0.05);
    await page.getByTestId('toggle-3d-viewport').click();

    // Export the sequence and decode the same frames.
    await page.getByRole('button', { name: 'Export media' }).click();
    await page.getByRole('combobox', { name: 'Export size' }).selectOption('1');
    await startExport(page, { format: 'sequence' });
    const queue = page.getByTestId('export-queue');
    await expect(queue.getByText('Done', { exact: false })).toBeVisible({ timeout: 240_000 });
    expect(await queue.innerText()).not.toContain('not drawn');
    const downloads: Download[] = [];
    page.on('download', (d) => { downloads.push(d); });
    await queue.getByRole('button', { name: 'Save 11 files' }).click();
    await expect.poll(() => downloads.length, { timeout: 30_000 }).toBe(11);
    const files = await Promise.all(downloads.map(async (d) => ({ name: d.suggestedFilename(), bytes: new Uint8Array(readFileSync((await d.path())!)) })));
    files.sort((a, b) => a.name.localeCompare(b.name));
    for (const f of [0, 10] as const) {
      const png = decodePng(files[f]!.bytes);
      const exported = measure(png.pixels, png.width, png.height);
      const p = shown[f];
      const detail = `frame ${String(f)}: export ${JSON.stringify(exported)} vs preview ${JSON.stringify(p)}`;
      expect(Math.abs(exported.centreX - p.centreX), detail).toBeLessThan(0.02);
      for (const k of ['orange', 'blue', 'red'] as const) expect(Math.abs(exported[k] - p[k]), `${k}, ${detail}`).toBeLessThan(0.08);
      expect(exported.coverage / p.coverage, detail).toBeGreaterThan(0.8);
      expect(exported.coverage / p.coverage, detail).toBeLessThan(1.25);
    }

    // The same two frames through a WebM (VP9) export, decoded back by the browser. VP9 stores
    // 4:2:0 chroma, which smears colour across the checker's edges, so the colour shares get a wider
    // tolerance than the PNG's; the position and the coverage do not.
    const webmDownload = page.waitForEvent('download', { timeout: 300_000 });
    await startExport(page, { format: 'video', codec: 'vp9' });
    await expect(queue.getByText('Done', { exact: false })).toHaveCount(2, { timeout: 300_000 });
    expect(await queue.innerText()).not.toContain('not drawn');
    await queue.getByRole('button', { name: 'Save', exact: true }).first().click();
    const webm = readFileSync((await (await webmDownload).path())!);
    expect(webm.subarray(0, 4).toString('hex'), 'a WebM (EBML) file').toBe('1a45dfa3');
    const frames = await page.evaluate(async (b64: string) => {
      const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const video = document.createElement('video');
      video.muted = true;
      video.src = URL.createObjectURL(new Blob([raw], { type: 'video/webm' }));
      await new Promise<void>((resolve, reject) => {
        video.onloadeddata = () => resolve();
        video.onerror = () => reject(new Error(`video decode failed: ${String(video.error?.message)}`));
      });
      const grab = async (frame: number) => {
        // Wait for the seeked frame to be presented, not just `seeked` (see J5's decode).
        const presented = new Promise<void>((resolve) => {
          const v = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
          if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(() => resolve());
          setTimeout(resolve, 3000);
        });
        video.currentTime = (frame + 0.5) / 30;
        await new Promise<void>((resolve) => { video.onseeked = () => resolve(); });
        await presented;
        const c = document.createElement('canvas');
        c.width = video.videoWidth;
        c.height = video.videoHeight;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(video, 0, 0);
        return { width: c.width, height: c.height, data: Array.from(ctx.getImageData(0, 0, c.width, c.height).data) };
      };
      return [await grab(0), await grab(10)];
    }, webm.toString('base64'));
    for (const [i, f] of ([0, 10] as const).entries()) {
      const v = measure(frames[i]!.data, frames[i]!.width, frames[i]!.height);
      const p = shown[f];
      const detail = `frame ${String(f)}: WebM ${JSON.stringify(v)} vs preview ${JSON.stringify(p)}`;
      expect(frames[i]!.width, detail).toBe(320);
      expect(Math.abs(v.centreX - p.centreX), detail).toBeLessThan(0.02);
      for (const k of ['orange', 'blue', 'red'] as const) expect(Math.abs(v[k] - p[k]), `${k}, ${detail}`).toBeLessThan(0.12);
      expect(v.coverage / p.coverage, detail).toBeGreaterThan(0.8);
      expect(v.coverage / p.coverage, detail).toBeLessThan(1.25);
    }

    // While a job runs the preview pauses its 3D layers; once the jobs are done it draws them again.
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await expect(page.getByText(/paused while an export runs/)).toHaveCount(0, { timeout: 30_000 });
    const afterExport = await previewAt(0);
    expect(afterExport.orange, 'the preview draws the model again after the exports').toBeGreaterThan(0.15);

    // Save and reload: the model, its transform and its animation are the document's; the bytes
    // come back from storage and the model draws again.
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();
    await page.reload();
    await page.getByRole('option', { name: /Untitled Project/ }).first().click();
    await page.waitForFunction(() => Boolean((window as unknown as { __mfDocument?: unknown }).__mfDocument), null, { timeout: 60_000 });
    expect(await x()).toBe(dragged);
    expect((await doc()).compositions[0]!.tracks.find((t) => t.property === path)?.keys).toHaveLength(2);
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    // The bytes are read back and parsed after the document opens; until then the preview says the
    // model is not loaded. That note must clear by itself — a model that never reloads fails here.
    await expect(page.getByText(/the model for “textured-crate” is not loaded/)).toHaveCount(0, { timeout: 60_000 });
    const again = await previewAt(0);
    expect(again.orange, 'the reloaded model draws, textured').toBeGreaterThan(0.15);
    expect(Math.abs(again.centreX - shown[0].centreX)).toBeLessThan(0.02);
  });

  test('a file that is not a glTF model, or is over a cap, is refused with a sentence and stores nothing', async ({ page }) => {
    await createProject(page);
    await page.getByRole('button', { name: 'Media', exact: true }).click();
    await page.getByTestId('import-model-input').setInputFiles({ name: 'notes.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from('these are not the bytes of a model') });
    await expect(page.getByText('“notes.glb” was not imported.')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/not a glTF model/)).toBeVisible();
    // A real model with a texture reference to a separate file cannot travel with the project.
    const json = JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'crate.bin', byteLength: 12 }], meshes: [] });
    await page.getByTestId('import-model-input').setInputFiles({ name: 'split.gltf', mimeType: 'model/gltf+json', buffer: Buffer.from(json) });
    await expect(page.getByText('“split.gltf” was not imported.')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/separate file \(crate\.bin\)/)).toBeVisible();
    await expect(page.locator('section[aria-labelledby="media-panel-title"]').getByText('No media yet')).toBeVisible();
  });

  /**
   * F4: compressed models import through the Media panel as they are — Draco (the decoder is
   * fetched from the build on first use) and meshopt — and measure as the same crate.
   */
  test('Draco- and meshopt-compressed models import and measure like the uncompressed crate [F4]', async ({ page }) => {
    await createProject(page);
    await page.getByRole('button', { name: 'Media', exact: true }).click();
    const media = page.locator('section[aria-labelledby="media-panel-title"]');
    for (const name of ['textured-crate-draco.glb', 'textured-crate-meshopt.glb']) {
      await page.getByTestId('import-model-input').setInputFiles({ name, mimeType: 'model/gltf-binary', buffer: readFileSync(`tests/fixtures/models/${name}`) });
      await expect(page.getByText(`Imported “${name}”.`)).toBeVisible({ timeout: 30_000 });
    }
    await expect(page.getByTestId('media-summary')).toContainText('2 models');
    await expect(media.getByText('3D model · 18 triangles · 2 meshes')).toHaveCount(2);
  });

  /**
   * R6.7 (the HDRI gate was met, ADR-0023). The single CC0 studio map, imported through the Media
   * panel, lights the selected 3D layer: the preview gets brighter, "Show as background" puts the
   * studio behind the scene, the change undoes and redoes, and after save and reload the map is
   * decoded again from storage and lights the scene by itself. A file that is not a Radiance map
   * is refused with a sentence.
   */
  test('import an HDR environment, light a 3D layer with it, show it as background, undo/redo, reload, tone map, export a still [R6.7, F3]', async ({ page }) => {
    test.setTimeout(300_000);
    await createProject(page);
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: /^Composition settings — Composition 1$/ });
    await dialog.getByLabel('Width', { exact: true }).fill('320');
    await dialog.getByLabel('Height', { exact: true }).fill('180');
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(dialog).toBeHidden();
    await addFromMenu(page, '3D scene');
    type EnvDoc = { assets?: { id: string; kind: string; name: string }[]; compositions: { layers: { id: string; kind: string; scene?: { environment?: { assetId: string; intensity: number; background: boolean } | null } }[] }[] };
    const doc = () => page.evaluate(() => (window as unknown as { __mfDocument: unknown }).__mfDocument) as Promise<EnvDoc>;
    const environment = async () => (await doc()).compositions[0]!.layers.find((l) => l.kind === 'scene3d')!.scene!.environment ?? null;
    await expect.poll(async () => (await doc()).compositions[0]!.layers.filter((l) => l.kind === 'scene3d').length).toBe(1);

    const canvas = page.locator('canvas[data-render-status]');
    type Look = { mean: number; corner: number[]; centre: number[] };
    const sum = (px: number[]) => px.reduce((a, b) => a + b, 0);
    /**
     * The preview's mean brightness, its top-left pixel and its centre pixel, read once the preview
     * shows what `ready` describes. A 3D frame publishes only when its asynchronous 3D render
     * finishes (about half a second on SwiftShader), so `ready` plus two agreeing reads can still be
     * the previous picture. Each step therefore polls for the picture it expects, and a defect
     * fails as a timeout that carries the last measurement.
     */
    const read = (): Promise<Look> => page.evaluate(() => {
      const c = document.querySelector('canvas[data-render-status]') as HTMLCanvasElement;
      const scratch = document.createElement('canvas');
      scratch.width = c.width;
      scratch.height = c.height;
      const ctx = scratch.getContext('2d')!;
      ctx.drawImage(c, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let total = 0;
      for (let i = 0; i < d.length; i += 4) total += d[i]! + d[i + 1]! + d[i + 2]!;
      const mid = (Math.floor(c.height / 2) * c.width + Math.floor(c.width / 2)) * 4;
      return { mean: total / (d.length / 4) / 3, corner: [d[0]!, d[1]!, d[2]!], centre: [d[mid]!, d[mid + 1]!, d[mid + 2]!] };
    });
    const lookUntil = async (what: string, ok: (l: Look) => boolean): Promise<Look> => {
      let last: Look | null = null;
      await expect.poll(async () => {
        await expect(canvas).toHaveAttribute('data-render-status', 'ready', { timeout: 60_000 });
        await waitForPresented(page, async () => JSON.stringify(await read()));
        last = await read();
        return ok(last);
      }, { message: `${what}; last ${JSON.stringify(last)}`, timeout: 60_000, intervals: [250, 500, 1000] }).toBe(true);
      return last!;
    };
    // The 3D layer drawn (its grey cube at the centre), not the composition background before it.
    const unlit = await lookUntil('the 3D layer is drawn', (l) => sum(l.centre) > 150);

    // Refused with a sentence, and nothing stored.
    await page.getByRole('button', { name: 'Media', exact: true }).click();
    const media = page.locator('section[aria-labelledby="media-panel-title"]');
    await page.getByTestId('import-environment-input').setInputFiles({ name: 'notes.hdr', mimeType: 'image/vnd.radiance', buffer: Buffer.from('not a radiance file') });
    await expect(page.getByText('“notes.hdr” was not imported.')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/neither a Radiance \.hdr file .* nor an OpenEXR file/)).toBeVisible();
    await expect(media.getByText('No media yet')).toBeVisible();

    // Imported: decoded and measured before it is stored.
    await page.getByTestId('import-environment-input').setInputFiles({ name: 'studio.hdr', mimeType: 'image/vnd.radiance', buffer: STUDIO_HDR });
    await expect(page.getByText('Imported “studio.hdr”.')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('media-summary')).toContainText('1 environment map');
    await expect(media.getByText('HDR environment · 256×128')).toBeVisible();
    // F2: the same light as OpenEXR imports too, and says which format it is.
    await page.getByTestId('import-environment-input').setInputFiles({ name: 'studio.exr', mimeType: 'image/x-exr', buffer: STUDIO_EXR });
    await expect(page.getByText('Imported “studio.exr”.')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('media-summary')).toContainText('2 environment maps');
    await expect(media.getByText('HDR environment · OpenEXR · 256×128')).toBeVisible();

    // Used on the selected 3D layer: one undoable edit, declared in the manifest.
    await media.getByRole('button', { name: 'Light the selected 3D layer with studio.hdr' }).click();
    await expect.poll(environment).toMatchObject({ intensity: 1, background: false });
    const assetId = (await environment())!.assetId;
    expect((await doc()).assets?.find((a) => a.id === assetId)?.kind).toBe('environment');
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await expect(page.getByTestId('scene3d-environment-status')).toHaveText('Lit by studio.hdr.', { timeout: 30_000 });
    const lit = await lookUntil(`the studio brightens the scene (unlit mean ${String(unlit.mean)})`, (l) => l.mean > unlit.mean * 1.15);
    // Checked after the lit picture is on screen, so it describes that frame, not one before it.
    await expect(page.getByText(/environment map is not loaded/)).toHaveCount(0);

    // The studio behind the scene, instead of the layer's clear colour.
    await page.getByTestId('scene3d-environment-background').check();
    await expect.poll(environment).toMatchObject({ background: true });
    const behind = await lookUntil(`the studio shows behind the scene (corner was ${String(lit.corner)})`, (l) => sum(l.corner) > sum(lit.corner) + 30);

    // Undo the background, then the environment; redo both. (Shortcuts are not taken from a focused
    // form control, so focus leaves the checkbox first, as in the other journeys.)
    await layersPanel(page).getByRole('row').first().focus();
    await page.keyboard.press('Control+z');
    await expect.poll(environment).toMatchObject({ background: false });
    await page.keyboard.press('Control+z');
    await expect.poll(environment).toBeNull();
    await page.keyboard.press('Control+Shift+z');
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(environment).toMatchObject({ assetId, background: true });

    // Save and reload: the map's bytes come back from storage and light the scene again.
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();
    await page.reload();
    await page.getByRole('option', { name: /Untitled Project/ }).first().click();
    await page.waitForFunction(() => Boolean((window as unknown as { __mfDocument?: unknown }).__mfDocument), null, { timeout: 60_000 });
    expect(await environment()).toEqual({ assetId, intensity: 1, background: true });
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await layersPanel(page).getByRole('row').first().click();
    await expect(page.getByTestId('scene3d-environment-status')).toHaveText('Lit by studio.hdr.', { timeout: 60_000 });
    const reloaded = await lookUntil(`after reload the picture matches (mean before ${String(behind.mean)})`, (l) => Math.abs(l.mean - behind.mean) < 3);
    await expect(page.getByText(/environment map is not loaded/)).toHaveCount(0);

    // F3: tone mapping. ACES rolls the bright studio off (the picture changes), two stops down
    // darkens it, and the export below is compared with this tone-mapped preview.
    type ToneDoc = { compositions: { layers: { kind: string; scene?: { toneMapping?: { operator: string; exposure: number } | null } }[] }[] };
    const toneMapping = async () => ((await doc()) as unknown as ToneDoc).compositions[0]!.layers.find((l) => l.kind === 'scene3d')!.scene!.toneMapping ?? null;
    await expect(page.getByTestId('scene3d-tone-mapping-exposure')).toHaveCount(0);
    await page.getByTestId('scene3d-tone-mapping-operator').selectOption('aces');
    await expect.poll(toneMapping).toEqual({ operator: 'aces', exposure: 0 });
    const aces = await lookUntil(`ACES changes the picture (was ${JSON.stringify(reloaded)})`, (l) => Math.abs(l.mean - reloaded.mean) > 3);
    await page.getByTestId('scene3d-tone-mapping-exposure').fill('-2');
    await expect.poll(toneMapping).toEqual({ operator: 'aces', exposure: -2 });
    const mapped = await lookUntil(`two stops down darkens it (ACES mean ${String(aces.mean)})`, (l) => l.mean < aces.mean - 5);

    // Export draws with the same decoded map: a still PNG matches the preview, background included.
    await page.getByRole('button', { name: 'Export media' }).click();
    await page.getByRole('combobox', { name: 'Export size' }).selectOption('1');
    const stillDownload = page.waitForEvent('download', { timeout: 120_000 });
    await startExport(page, { format: 'still' });
    const queue = page.getByTestId('export-queue');
    await expect(queue.getByText('Done', { exact: false })).toBeVisible({ timeout: 120_000 });
    expect(await queue.innerText()).not.toContain('not loaded');
    await queue.getByRole('button', { name: 'Save' }).first().click();
    const still = decodePng(new Uint8Array(readFileSync((await (await stillDownload).path())!)));
    let stillSum = 0;
    for (let i = 0; i < still.pixels.length; i += 4) stillSum += still.pixels[i]! + still.pixels[i + 1]! + still.pixels[i + 2]!;
    const exported = { mean: stillSum / (still.pixels.length / 4) / 3, corner: [still.pixels[0]!, still.pixels[1]!, still.pixels[2]!] };
    const exportDetail = `export ${JSON.stringify(exported)} vs preview ${JSON.stringify(mapped)}`;
    expect(Math.abs(exported.mean - mapped.mean), exportDetail).toBeLessThan(4);
    for (let c = 0; c < 3; c += 1) expect(Math.abs(exported.corner[c]! - mapped.corner[c]!), exportDetail).toBeLessThan(6);
  });
});

/* ------------------------------------------------------------------------------------------ J5 */

test.describe('J5 · text, mask, effect stack and track matte → WebM and MP4 → decode back', () => {
  /**
   * R5.3/R5.4 (GAP-07). A text layer gets a rectangle mask, a two-effect stack (Fill green, then
   * Glow) and an alpha track matte from a solid covering the left half of the frame — all through
   * the UI. Each step must change the preview the way it says (the fill turns the glyphs green, the
   * mask removes some of them, the matte removes everything right of centre), and then a WebM
   * export, decoded back by the browser at frame 15, must show the same picture.
   *
   * What is compared is the count of green pixels in each half rather than exact glyph geometry,
   * which belongs to the text and parity suites. Tolerances: the decoded right half (beyond a 12 px
   * guard band for VP9's 4:2:0 chroma and ringing at the matte edge) holds at most 0.5 % green; the
   * decoded left half's green count is within 35 % of the preview's — lossy compression moves glyph
   * edges and the glow's soft halo across the colour threshold, but a missing matte (right half
   * green), missing mask, missing fill (white text) or missing layer each fail by far more.
   */
  for (const container of ['webm', 'mp4'] as const) {
  test(container === 'webm'
    ? 'text + mask + fill/glow stack + track matte: preview, then WebM decoded back [GAP-07, BUG-18]'
    : 'the same journey through an MP4 export, decoded back and compared with the preview [R7.3]', async ({ page }) => {
    test.setTimeout(360_000);
    await createProject(page);
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: /^Composition settings — Composition 1$/ });
    await dialog.getByLabel('Width', { exact: true }).fill('320');
    await dialog.getByLabel('Height', { exact: true }).fill('180');
    await dialog.getByLabel('Duration (frames)', { exact: true }).fill('30');
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(dialog).toBeHidden();

    /** Select a layer by its row; open its "Effects and masks" section (collapsed for text) if needed. */
    const selectRow = async (layer: { id: string; name: string }) => {
      await layersPanel(page).getByRole('row', { name: new RegExp(`${layer.name}(?!\\d)`) }).click();
      const toggle = page.locator('section[data-section="shape"]').locator('button[aria-expanded]').first();
      if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
      await expect(page.getByTestId('effects-panel')).toHaveAttribute('data-layer-id', layer.id);
    };
    type J5Layer = { id: string; name: string; visible: boolean; matte?: { layerId: string; mode: string }; effects?: { id: string; type: string }[]; masks?: unknown[] };
    const docLayers = async () => (await readDoc(page)).compositions[0]!.layers as unknown as J5Layer[];
    const addAndSelect = async (item: string): Promise<J5Layer> => {
      const before = new Set((await docLayers()).map((l) => l.id));
      await addFromMenu(page, item);
      await expect(layersPanel(page).getByRole('row')).toHaveCount(before.size + 1);
      const added = (await docLayers()).find((l) => !before.has(l.id))!;
      await selectRow(added);
      return added;
    };
    const setNumber = async (name: string, value: number) => {
      const f = page.getByRole('spinbutton', { name, exact: true });
      await f.fill(String(value));
      await f.press('Enter');
    };

    /** Green pixels left of x = 148 and right of x = 172 (composition px) in an RGBA frame. */
    const countGreen = (d: ArrayLike<number>, width: number, height: number) => {
      const k = width / 320;
      let left = 0;
      let right = 0;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const i = (y * width + x) * 4;
          if (!(d[i + 1]! > 150 && d[i]! < 110 && d[i + 2]! < 110)) continue;
          if (x < 148 * k) left += 1;
          else if (x > 172 * k) right += 1;
        }
      }
      return { left, right, half: Math.round(148 * k) * height };
    };
    const countGreenSource = countGreen.toString();
    const canvas = page.locator('canvas[data-render-status]');
    const previewGreen = async () => {
      await expect(canvas).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });
      const read = () => page.evaluate((src: string) => {
        const c = document.querySelector('canvas[data-render-status]') as HTMLCanvasElement;
        const scratch = document.createElement('canvas');
        scratch.width = c.width;
        scratch.height = c.height;
        const ctx = scratch.getContext('2d')!;
        ctx.drawImage(c, 0, 0);
        // eslint-disable-next-line no-new-func
        const count = new Function(`return (${src})`)() as (d: ArrayLike<number>, w: number, h: number) => { left: number; right: number; half: number };
        return count(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
      }, countGreenSource);
      await waitForPresented(page, async () => JSON.stringify(await read()));
      return read();
    };

    // The text: large enough to run past the mask's 120 × 80 rectangle and across the centre.
    const text = await addAndSelect('Text');
    await page.getByTestId('text-content').fill('MMMM');
    await page.getByTestId('text-size').fill('96');
    await page.getByTestId('text-size').press('Enter'); // the shared field commits on Enter (R8.1)
    await setNumber('X', 20);
    await setNumber('Y', 50);

    // Effect stack: Fill (green) then Glow.
    const panel = page.getByTestId('effects-panel');
    await panel.getByTestId('add-effect-fill').click();
    const fillId = (await docLayers()).find((l) => l.id === text.id)!.effects![0]!.id;
    await panel.getByTestId(`effect-item-${fillId}`).getByRole('button', { name: 'Fill parameters', exact: true }).click();
    await panel.getByTestId(`effect-colour-${fillId}-color`).fill('#00ff00');
    await panel.getByTestId('add-effect-glow').click();
    expect((await docLayers()).find((l) => l.id === text.id)!.effects!.map((e) => e.type)).toEqual(['fill', 'glow']);
    let green = await previewGreen();
    const unmasked = green.left + green.right;
    expect(green.right, `the green text crosses the centre: ${JSON.stringify(green)}`).toBeGreaterThan(200);
    expect(green.left).toBeGreaterThan(200);

    // Mask: a rectangle on the text layer removes part of it.
    await panel.getByTestId('add-mask-rect').click();
    expect((await docLayers()).find((l) => l.id === text.id)!.masks).toHaveLength(1);
    await expect.poll(async () => { const g = await previewGreen(); return g.left + g.right; }, { timeout: 20_000, message: 'the mask removes some of the text' }).toBeLessThan(unmasked * 0.9);
    green = await previewGreen();
    const masked = green.left + green.right;
    expect(masked, 'but not all of it').toBeGreaterThan(200);

    // The matte: a solid over the left half (160 × 180, centred at x = 80).
    const matte = await addAndSelect('Solid');
    await setNumber('Size X', 160);
    await setNumber('Size Y', 180);
    await setNumber('Anchor X', 80);
    await setNumber('Anchor Y', 90);
    await setNumber('X', 80);
    await setNumber('Y', 90);
    await selectRow(text);
    await panel.getByTestId('track-matte-layer').selectOption(matte.id);
    const layersNow = await docLayers();
    expect(layersNow.find((l) => l.id === text.id)!.matte).toEqual({ layerId: matte.id, mode: 'alpha' });
    expect(layersNow.find((l) => l.id === matte.id)!.visible, 'the matte layer is hidden').toBe(false);
    await expect.poll(async () => (await previewGreen()).right, { timeout: 20_000, message: 'nothing of the text right of the matte' }).toBe(0);
    const preview = await previewGreen();
    expect(preview.left, `the left half keeps its text: ${JSON.stringify(preview)}`).toBeGreaterThan(100);

    // WebM (VP9), or MP4 with its preferred codec (R7.3), decoded back at frame 15.
    await page.getByRole('button', { name: 'Export media' }).click();
    await page.getByRole('combobox', { name: 'Export size' }).selectOption('1');
    const download = page.waitForEvent('download', { timeout: 300_000 });
    await startExport(page, container === 'webm' ? { format: 'video', codec: 'vp9' } : { format: 'video', container: 'mp4' });
    const queue = page.getByTestId('export-queue');
    await expect(queue.getByText('Done', { exact: false }).first()).toBeVisible({ timeout: 300_000 });
    await expect(queue.getByTestId('export-skipped-layers'), 'no layer is skipped').toHaveCount(0);
    await queue.getByRole('button', { name: 'Save' }).first().click();
    const bytes = readFileSync((await (await download).path())!);
    if (container === 'webm') expect(bytes.subarray(0, 4).toString('hex'), 'a WebM (EBML) file').toBe('1a45dfa3');
    else expect(bytes.subarray(4, 8).toString('latin1'), 'an MP4 (ftyp) file').toBe('ftyp');

    const decoded = await page.evaluate(async ({ b64, src, type }: { b64: string; src: string; type: string }) => {
      const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const video = document.createElement('video');
      video.muted = true;
      video.src = URL.createObjectURL(new Blob([raw], { type }));
      await new Promise<void>((resolve, reject) => {
        video.onloadeddata = () => resolve();
        video.onerror = () => reject(new Error(`video decode failed: ${String(video.error?.message)}`));
      });
      // `seeked` can fire before the seeked frame is ready to draw (headless Chromium), and drawing
      // then reads an empty canvas. Wait for the frame itself to be presented (bounded), and check
      // below that a frame was drawn at all, so "no frame" cannot pass or fail as "no green".
      const presented = new Promise<void>((resolve) => {
        const v = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
        if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(() => resolve());
        setTimeout(resolve, 3000);
      });
      video.currentTime = 15.5 / 30;
      await new Promise<void>((resolve) => { video.onseeked = () => resolve(); });
      await presented;
      const c = document.createElement('canvas');
      c.width = video.videoWidth;
      c.height = video.videoHeight;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(video, 0, 0);
      // eslint-disable-next-line no-new-func
      const count = new Function(`return (${src})`)() as (d: ArrayLike<number>, w: number, h: number) => { left: number; right: number; half: number };
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      return { width: c.width, cornerAlpha: data[3]!, ...count(data, c.width, c.height) };
    }, { b64: bytes.toString('base64'), src: countGreenSource, type: container === 'webm' ? 'video/webm' : 'video/mp4' });

    expect(decoded.width).toBe(320);
    expect(decoded.cornerAlpha, 'a decoded frame was drawn (the background is opaque)').toBe(255);
    // Scale the preview's count to the export's pixel grid (the canvas is at device scale).
    const expectedLeft = (preview.left * decoded.half) / preview.half;
    expect(decoded.right, `decoded right half ${JSON.stringify(decoded)}`).toBeLessThanOrEqual(decoded.half * 0.005);
    expect(Math.abs(decoded.left - expectedLeft), `decoded left ${String(decoded.left)} vs preview ${expectedLeft.toFixed(0)}`).toBeLessThanOrEqual(expectedLeft * 0.35);
  });
  }
});

/* ------------------------------------------------------------------------------------------ J6 */

test.describe('J6 · multi-clip audio → export → mixdown parity', () => {
  // J6 (two clips mixed into WebM and MP4, compared with the known mix; a precomp's audio joining at
  // its placement; each composition exporting only its own) is in tests/e2e/r7-export.spec.ts, with
  // the WAV and tone-measurement helpers it needs. A pre-R7.7 project's audio is checked to be the
  // same as before in tests/unit/composition-audio.test.ts (the v9 fixture through the v10 migration).
});

/* ------------------------------------------------------------------------------------------ J7 */

test.describe('J7 · crash recovery and two-tab guard', () => {
  /**
   * R8.5: one journey across the two protections, which were tested only piecemeal
   * (`persistence.spec.ts`, `project-two-tabs.spec.ts`). Every wait is a condition: the journal
   * row that holds the edit, the recovery banner, the lock's refusal notice. A crash is a page
   * closed without saving or unload handlers, in the same browser profile.
   *
   * 1. Save a project with one layer, add a second; autosave journals it (read from IndexedDB).
   * 2. Crash. A new tab offers the unsaved work back by its layer count; restoring keeps it unsaved.
   * 3. A second tab opens the same project: it is told another tab owns it; its explicit save and
   *    its autosave are both refused with that sentence, and the stored records do not change.
   * 4. The owner saves; the stored project has the recovered two layers.
   */
  test('an unsaved edit survives a crash and a second tab cannot overwrite the project [R8.5]', async ({ page, context }) => {
    test.setTimeout(180_000);
    await page.goto('/');
    await page.getByRole('button', { name: 'Create a project' }).first().click();
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();
    await page.keyboard.press('F2');
    await page.getByLabel('Project name').fill('J7 Reel');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await addFromMenu(page, 'Solid');
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.').first()).toBeVisible();
    await expect(layersPanel(page).getByRole('row')).toHaveCount(1);
    await expect.poll(async () => (await projectRecords(page)).filter((r) => r.key.startsWith('project:')).length).toBe(1);

    // 1. An unsaved second layer, journalled by autosave.
    await addFromMenu(page, 'Solid');
    await expect(layersPanel(page).getByRole('row')).toHaveCount(2);
    await waitForAutosavedLayers(page, 2);

    // 2. Crash, then come back in a new tab.
    await page.close({ runBeforeUnload: false });
    const back = await context.newPage();
    await back.goto('/');
    await back.getByRole('option', { name: /J7 Reel/ }).click();
    await back.getByRole('button', { name: 'Media', exact: true }).click();
    const banner = back.getByTestId('recovery-banner');
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toContainText('2 layers');
    await back.getByRole('button', { name: 'Restore unsaved changes' }).click();
    await back.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await expect(layersPanel(back).getByRole('row')).toHaveCount(2);
    await expect(back.locator('[data-dirty]').first()).toHaveAttribute('data-dirty', 'true');

    // 3. A second tab on the same project is refused, visibly, and writes nothing.
    const intruder = await context.newPage();
    await intruder.goto('/');
    await intruder.getByRole('option', { name: /J7 Reel/ }).click();
    await expect(intruder.getByTestId('project-conflict-warning')).toContainText('Another tab owns');
    const before = await projectRecords(back);
    await intruder.getByRole('button', { name: 'Layers panel', exact: true }).click();
    const intruderRows = await layersPanel(intruder).getByRole('row').count();
    await addFromMenu(intruder, 'Rectangle');
    await expect(layersPanel(intruder).getByRole('row'), 'the intruder holds an edit it could write').toHaveCount(intruderRows + 1);
    const intruderLayer = await intruder.evaluate(() => {
      const d = (window as unknown as { __mfDocument: { compositions: { layers: { id: string }[] }[] } }).__mfDocument;
      return d.compositions[0]!.layers.map((l) => l.id);
    });
    await intruder.getByRole('button', { name: 'Save project' }).click();
    await expect(intruder.getByText(/could not be written: Another tab owns/)).toBeVisible();
    // The edit's autosave runs after its debounce and is refused with the same sentence.
    await expect(intruder.getByText(/Autosave failed \(Another tab owns/).first()).toBeVisible({ timeout: 15_000 });
    // What "wrote nothing" means: the saved project is untouched and no record (project or
    // journal) holds the intruder's new layer. Comparing every record byte for byte also caught the
    // *owner* journaling its own recovered state on its debounce, which is correct and timing-bound.
    const after = await projectRecords(back);
    const saved = (records: typeof after) => records.find((r) => r.key.startsWith('project:'));
    expect(saved(after), 'the second tab did not overwrite the saved project').toEqual(saved(before));
    const added = intruderLayer.filter((id) => !JSON.stringify(before).includes(id));
    expect(added, 'the intruder has exactly one layer the owner does not').toHaveLength(1);
    expect(JSON.stringify(after), 'no record holds the intruder\'s layer').not.toContain(added[0]!);

    // 4. The owner saves what it recovered.
    await back.getByRole('button', { name: 'Save project' }).click();
    await expect(back.getByText('Project saved.').first()).toBeVisible();
    await expect.poll(async () => {
      const row = (await projectRecords(back)).find((r) => r.key.startsWith('project:'));
      return row ? (JSON.parse(row.value) as { compositions: { layers: unknown[] }[] }).compositions[0]!.layers.length : -1;
    }).toBe(2);
  });
});

/* ------------------------------------------------------------------------------------------ J8 */

test.describe('J8 · long timeline: zoom, scroll, edit the last frame, work-area export', () => {
  /**
   * The R2 part of J8 (BUG-06/07). The composition is the default one: no UI sets a duration yet, so
   * "long" comes from the zoom — at the store's maximum of 200 px/frame even the default duration is
   * tens of thousands of pixels wide. The ten-minute case is the same arithmetic and is asserted in
   * `tests/unit/timeline-viewport.test.ts`.
   */
  test('at max zoom the timeline scrolls to the last frame, which can be keyed [BUG-06/07]', async ({ page }) => {
    await createProject(page);
    await addFromMenu(page, 'Solid');
    await layersPanel(page).getByRole('row').first().click();
    const timeline = page.getByTestId('timeline');
    const doc = (await page.evaluate(() => (window as unknown as { __mfDocument: { compositions: { settings: { durationFrames: number } }[] } }).__mfDocument));
    const last = doc.compositions[0]!.settings.durationFrames - 1;

    const zoomIn = page.getByRole('button', { name: 'Zoom in timeline' });
    for (let i = 0; i < 14; i += 1) await zoomIn.click();
    const scrollbar = page.getByRole('scrollbar', { name: 'Scroll timeline' });
    await expect(page.getByTestId('timeline-scroll-thumb')).toBeVisible();

    // Keyboard: End on the scrollbar shows the final frame.
    await scrollbar.focus();
    await page.keyboard.press('End');
    const lastTick = timeline.locator(`[data-testid="timeline-ruler"] [data-frame="${String(last)}"]`);
    await expect(lastTick).toBeVisible();
    const lane = await timeline.locator('[data-testid="timeline-ruler"]').boundingBox();
    const tickBox = await lastTick.boundingBox();
    if (!lane || !tickBox) throw new Error('ruler not laid out');
    expect(tickBox.x).toBeLessThan(lane.x + lane.width);

    // Pointer: scrub onto the last frame, then key it.
    await page.mouse.click(tickBox.x + 2, tickBox.y + tickBox.height / 2);
    await expect(page.getByRole('slider', { name: 'Playhead position' }).first()).toHaveAttribute('aria-valuenow', String(last));
    await expect(page.getByTestId('timeline-playhead')).toBeVisible();
    await page.getByRole('button', { name: new RegExp(`^Set Position X keyframe at frame ${String(last)}$`) }).click();
    const key = timeline.getByTestId('keyframe');
    await expect(key).toHaveCount(1);
    await expect(key).toBeVisible();
    expect(await key.getAttribute('data-key-id')).toMatch(new RegExp(`::${String(last)}$`));

    // Wheel: shift + wheel scrolls back toward the start; Home on the ruler brings frame 0 back by
    // playhead follow, and the scrolled-away playhead is hidden rather than pinned to an edge.
    await page.mouse.move(lane.x + lane.width / 2, lane.y + 60);
    await page.keyboard.down('Shift');
    await page.mouse.wheel(0, -400);
    await page.keyboard.up('Shift');
    await expect(lastTick).toBeHidden();
    await expect(page.getByTestId('timeline-playhead')).toBeHidden();
    await timeline.getByTestId('timeline-ruler').focus();
    await page.keyboard.press('Home');
    await expect(timeline.locator('[data-testid="timeline-ruler"] [data-frame="0"]')).toBeVisible();
  });

  test('the visible frame range follows the panel width [BUG-07]', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 1000 });
    await createProject(page);
    await addFromMenu(page, 'Solid');
    for (let i = 0; i < 8; i += 1) await page.getByRole('button', { name: 'Zoom in timeline' }).click();
    const lastVisible = async () =>
      Math.max(...(await page.locator('[data-testid="timeline-ruler"] [data-frame]').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-frame'))))));
    const narrow = await lastVisible();
    await page.setViewportSize({ width: 1600, height: 1000 });
    await expect.poll(lastVisible).toBeGreaterThan(narrow);
  });

  /**
   * R4.5 (GAP-04): set a work area with the keyboard, export it, and get exactly its frames, named by
   * composition frame, with the content of those frames. The solid's colour runs red (0) → green (20)
   * in linear light, so frame 10 is the J2 golden (188, 188, 0) and frame 14 is visibly different.
   */
  test('a work area exports only its frames, named by composition frame [GAP-04 R4.5]', async ({ page }) => {
    test.setTimeout(240_000);
    await createProject(page);
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: /^Composition settings — Composition 1$/ });
    await dialog.getByLabel('Width', { exact: true }).fill('320');
    await dialog.getByLabel('Height', { exact: true }).fill('180');
    await dialog.getByLabel('Duration (frames)', { exact: true }).fill('24');
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(dialog).toBeHidden();

    await addFromMenu(page, 'Solid');
    await layersPanel(page).getByRole('row').first().click();
    for (const axis of ['X', 'Y'] as const) {
      const f = page.getByRole('spinbutton', { name: `Size ${axis}`, exact: true });
      await f.fill('2000');
      await f.press('Enter');
    }
    const hex = page.getByRole('textbox', { name: 'Colour', exact: true });
    await hex.fill('#ff0000');
    await hex.press('Enter');
    const animate = page.locator('section[data-section="animate"]');
    await animate.locator('button[aria-expanded]').first().click();
    const tree = page.getByTestId('property-tree');
    await tree.getByRole('button', { name: 'Solid', exact: true }).click();
    await tree.getByRole('button', { name: 'Animate Solid Colour', exact: true }).click();

    const playhead = page.getByRole('slider', { name: 'Playhead position' }).first();
    const seek = async (frame: number) => {
      await playhead.focus();
      await page.keyboard.press('Home');
      for (let i = 0; i < frame; i += 1) await page.keyboard.press('ArrowRight');
      await expect(playhead).toHaveAttribute('aria-valuenow', String(frame));
    };
    await seek(20);
    const treeHex = tree.getByRole('textbox', { name: 'Solid Colour', exact: true });
    await treeHex.fill('#00ff00');
    await treeHex.press('Enter');

    // Work area 10–14 from the keyboard: B at 10, N at 14 (the timeline panel, not the ruler, has focus).
    await seek(10);
    await page.getByTestId('timeline').focus();
    await page.keyboard.press('b');
    await seek(14);
    await page.getByTestId('timeline').focus();
    await page.keyboard.press('n');
    await expect(page.getByRole('button', { name: 'Work area, frames 10 to 14' })).toBeVisible();

    await page.getByRole('button', { name: 'Export media' }).click();
    const range = page.getByRole('combobox', { name: 'Export frames' });
    await expect(range, 'with a work area set, export defaults to it').toHaveValue('workArea');
    await expect(range.locator('option:checked')).toHaveText('Work area (10–14, 5 frames)');
    await page.getByRole('combobox', { name: 'Export size' }).selectOption('1');
    await startExport(page, { format: 'sequence' });
    const queue = page.getByTestId('export-queue');
    await expect(queue.getByText('Done', { exact: false })).toBeVisible({ timeout: 150_000 });
    const downloads: Download[] = [];
    page.on('download', (d) => { downloads.push(d); });
    await queue.getByRole('button', { name: 'Save 5 files' }).click();
    await expect.poll(() => downloads.length, { timeout: 30_000 }).toBe(5);
    await observeFor(page, 500, 'an absence: no sixth download follows the five');
    expect(downloads, 'exactly the work area’s frames, no more').toHaveLength(5);
    const files = await Promise.all(downloads.map(async (d) => ({ name: d.suggestedFilename(), bytes: new Uint8Array(readFileSync((await d.path())!)) })));
    files.sort((a, b) => a.name.localeCompare(b.name));
    expect(files.map((f) => /-(\d{4})\.png$/.exec(f.name)?.[1])).toEqual(['0010', '0011', '0012', '0013', '0014']);

    const centre = (bytes: Uint8Array): number[] => {
      const png = decodePng(bytes);
      const i = (Math.floor(png.height / 2) * png.width + Math.floor(png.width / 2)) * 4;
      return [png.pixels[i]!, png.pixels[i + 1]!, png.pixels[i + 2]!];
    };
    const first = centre(files[0]!.bytes);
    expect(first.every((v, i) => Math.abs(v - [188, 188, 0][i]!) <= 2), `file 0010 is composition frame 10: ${String(first)}`).toBe(true);
    const last = centre(files[4]!.bytes);
    expect(last[1]! - last[0]!, `file 0014 is later in the fade (greener): ${String(last)}`).toBeGreaterThan(40);
  });
});
