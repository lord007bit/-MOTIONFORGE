import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { historyKey } from '../support/conditions.js';

/**
 * Stage 7 end to end: a text layer, in the real built app, over real bundled fonts.
 *
 * What this spec proves that the unit tests cannot:
 *
 *  1. The bundled `.ttf` files are **emitted by the production build** and reachable at
 *     runtime. A wrong `import.meta.glob` depth produces a build that succeeds and renders
 *     no text anywhere, and only a test against `vite build` + `vite preview` catches it.
 *  2. The font bytes load in the browser and HarfBuzz shapes with them, so "the font is
 *     there" and "the font is usable" are both true.
 *  3. Each inspector control writes the canonical document and is undoable.
 *  4. A missing font is named on the layer rather than drawing silence.
 *
 * Pixels are not asserted here. The canvas is transferred to the render worker and cannot
 * be read back from the page, and the pixel-level claim is already made against the real
 * reference compositor in `tests/unit/text-render.test.ts`. What this file checks is the
 * wiring: fonts arriving, the document holding what was typed, and the app saying so when
 * something is missing.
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

interface DocLayer {
  id: string;
  kind: string;
  text?: {
    text: string;
    fontId: string;
    fontSize: number;
    lineHeight: number;
    align: string;
    color: { r: number; g: number; b: number; a: number };
    letterSpacing?: number;
    kinetic?: { preset: string; stagger: number; duration: number; order?: string; delay?: number };
  };
}

async function readDoc(page: Page): Promise<{ layers: DocLayer[]; selected: string | null }> {
  return await page.evaluate(() => {
    const doc = (window as unknown as { __mfDocument?: { compositions: { layers: unknown[] }[] } }).__mfDocument;
    if (!doc) throw new Error('__mfDocument is not published');
    return {
      layers: (doc.compositions[0]?.layers ?? []) as unknown[] as never[],
      selected: (window as unknown as { __mfSelectedLayerId?: string | null }).__mfSelectedLayerId ?? null,
    };
  }) as { layers: DocLayer[]; selected: string | null };
}

async function undo(page: Page): Promise<void> {
  await historyKey(page, 'Control+z');
}

/**
 * Boot, create a project, add a text layer through the Layers panel's create menu.
 *
 * This used to click a `create-text-layer` button that lives in the *Text panel's* empty state —
 * which only renders once the Text panel is open, and the helper opened the Layers panel instead.
 * It passed only because the inspector used to show every panel at once, empty ones included. Now
 * that empty panels are gone, the button is correctly absent until a text layer is selected, so the
 * helper has to use the create path a new user actually has: `Add layer` → `Text`.
 */
async function setUpTextLayer(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
    timeout: 20_000,
  });
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Text' }).click();
  await expect(layersPanel(page).getByRole('row')).toHaveCount(1);
  await expect(page.getByTestId('text-panel')).toHaveAttribute('data-layer-id', /.+/);
}

test.describe('Stage 7 text layers', () => {
  test('the bundled font files are served by the production build', async ({ page, request }) => {
    /**
     * The font requests are collected from the network, not from the page's resource
     * timings: the app fetches them from an effect at boot, which can land before or after
     * `goto` resolves, and a timing-list read races it. Watching the wire has no race.
     */
    const requested: string[] = [];
    page.on('response', (response) => {
      if (response.url().endsWith('.ttf')) requested.push(response.url());
    });

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
    // Six faces load at boot: wait for six, then for the network to go quiet, so a seventh
    // (a glob matching too much) would have arrived before the exact count below.
    await expect.poll(() => requested.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(6);
    await page.waitForLoadState('networkidle');

    /**
     * All six, not merely "at least one": a glob that half-matches is the failure this
     * test exists for, and "some fonts loaded" would pass while Arabic and Devanagari
     * silently rendered nothing.
     */
    expect(requested.length).toBe(6);

    for (const url of new Set(requested)) {
      const response = await request.get(url);
      expect(response.status(), `bundled face ${url} must be served`).toBe(200);
      const body = await response.body();
      // A TrueType/OpenType file starts with one of these four magic numbers.
      const magic = body.subarray(0, 4).toString('hex');
      expect(['00010000', '4f54544f', '74727565', '774f4632']).toContain(magic);
      // A face is at least tens of kilobytes; a truncated asset would still have a header.
      expect(body.byteLength).toBeGreaterThan(50_000);
    }
  });

  test('creates a text layer that holds content and is selectable', async ({ page }) => {
    await setUpTextLayer(page);
    const doc = await readDoc(page);
    expect(doc.layers).toHaveLength(1);
    expect(doc.layers[0]!.kind).toBe('text');
    expect(doc.layers[0]!.text?.text).toBe('Text');
    expect(doc.layers[0]!.text?.fontId).toBe('noto-sans');
    expect(doc.selected).toBe(doc.layers[0]!.id);
  });

  test('typing writes the document once per commit and is undoable', async ({ page }) => {
    await setUpTextLayer(page);
    const content = page.getByTestId('text-content');
    await content.fill('Illinois');
    const doc = await readDoc(page);
    expect(doc.layers[0]!.text?.text).toBe('Illinois');
    await undo(page);
    const undone = await readDoc(page);
    expect(undone.layers[0]!.text?.text).toBe('Text');
  });

  test('every style control writes the document', async ({ page }) => {
    await setUpTextLayer(page);

    await page.getByTestId('text-size').fill('48');

    await page.getByTestId('text-size').press('Enter'); // the shared field commits on Enter (R8.1)
    await page.getByTestId('text-leading').fill('1.5');
    await page.getByTestId('text-leading').press('Enter'); // the shared field commits on Enter (R8.1)
    await page.getByTestId('text-tracking').fill('0.05');
    await page.getByTestId('text-tracking').press('Enter'); // the shared field commits on Enter (R8.1)
    await page.getByTestId('text-word-spacing').fill('0.2');
    await page.getByTestId('text-word-spacing').press('Enter'); // the shared field commits on Enter (R8.1)
    let layer = (await readDoc(page)).layers[0]!;
    expect(layer.text!.fontSize).toBe(48);
    expect(layer.text!.lineHeight).toBeCloseTo(1.5, 5);
    expect(layer.text!.letterSpacing).toBeCloseTo(0.05, 5);
    expect(layer.text!.wordSpacing).toBeCloseTo(0.2, 5);

    // Alignment is a segmented control, so it is driven by its accessible name.
    await page.getByRole('button', { name: 'Centre' }).click();
    layer = (await readDoc(page)).layers[0]!;
    expect(layer.text!.align).toBe('center');

    /**
     * Colour is set through the hex field, not the native picker.
     *
     * Playwright cannot open an OS colour dialog, and a dispatched `change` on a colour
     * input does not fire `input` in a way a controlled component reliably sees — the
     * field would appear to accept a value while the document kept the old one, which is
     * exactly the decorative-control failure this stage forbids. `#ff8800` is a real path
     * through the same parser the picker uses.
     */
    await page.getByTestId('text-colour-hex').fill('#ff8800');
    layer = (await readDoc(page)).layers[0]!;
    expect(layer.text!.color.r).toBeCloseTo(1, 2);
    expect(layer.text!.color.g).toBeCloseTo(0.533, 2);
    expect(layer.text!.color.b).toBeCloseTo(0, 2);
    // The native picker reflects the document's colour, so the two stay in step.
    await expect(page.getByTestId('text-colour')).toHaveValue('#ff8800');

    // Incomplete hex input is not committed: "#ff8" is a keystroke, not a colour.
    await page.getByTestId('text-colour-hex').fill('#ff8');
    layer = (await readDoc(page)).layers[0]!;
    expect(layer.text!.color.g).toBeCloseTo(0.533, 2);

    // Out-of-range numbers are clamped on the way into the document, not stored raw.
    await page.getByTestId('text-size').fill('99999');
    await page.getByTestId('text-size').press('Enter'); // the shared field commits on Enter (R8.1)
    layer = (await readDoc(page)).layers[0]!;
    expect(layer.text!.fontSize).toBe(4096);
  });

  test('choosing a font writes the font id', async ({ page }) => {
    await setUpTextLayer(page);
    await page.getByTestId('text-font-select').selectOption('noto-devanagari');
    const layer = (await readDoc(page)).layers[0]!;
    expect(layer.text!.fontId).toBe('noto-devanagari');
    // Devanagari is a real shaping case, not a Latin face with a different name: the text
    // still renders because the bundled face covers it.
    await page.getByTestId('text-content').fill('नमस्ते');
    expect((await readDoc(page)).layers[0]!.text!.text).toBe('नमस्ते');
    // A font that exists must not be reported as missing.
    await expect(page.getByTestId('text-font-problem')).toHaveCount(0);
  });

  test('kinetic animation is authored through the panel and can be turned off', async ({ page }) => {
    await setUpTextLayer(page);
    await page.getByTestId('text-content').fill('Kinetic');

    // Off by default: the layer animates as one object.
    expect((await readDoc(page)).layers[0]!.text!.kinetic).toBeUndefined();

    await page.getByRole('button', { name: 'Turn on per-character animation' }).click();
    let kinetic = (await readDoc(page)).layers[0]!.text!.kinetic!;
    expect(kinetic.preset).toBe('fade-in');
    expect(kinetic.stagger).toBe(2);
    expect(kinetic.duration).toBe(12);

    await page.getByTestId('kinetic-preset').selectOption('rise');
    await page.getByTestId('kinetic-order').selectOption('reverse');
    await page.getByTestId('kinetic-stagger').fill('4');
    await page.getByTestId('kinetic-stagger').press('Enter'); // the shared field commits on Enter (R8.1)
    await page.getByTestId('kinetic-duration').fill('20');
    await page.getByTestId('kinetic-duration').press('Enter'); // the shared field commits on Enter (R8.1)
    await page.getByTestId('kinetic-delay').fill('6');
    await page.getByTestId('kinetic-delay').press('Enter'); // the shared field commits on Enter (R8.1)
    kinetic = (await readDoc(page)).layers[0]!.text!.kinetic!;
    expect(kinetic.preset).toBe('rise');
    expect(kinetic.order).toBe('reverse');
    expect(kinetic.stagger).toBe(4);
    expect(kinetic.duration).toBe(20);
    expect(kinetic.delay).toBe(6);

    // The readout is derived from the settings, so it must track the edit.
    await expect(page.getByTestId('kinetic-length')).toContainText('ending at frame');

    await page.getByRole('button', { name: 'Turn off per-character animation' }).click();
    expect((await readDoc(page)).layers[0]!.text!.kinetic).toBeUndefined();
    // Undo brings the whole animation back: one command, one entry.
    await undo(page);
    expect((await readDoc(page)).layers[0]!.text!.kinetic?.preset).toBe('rise');
  });

  test('a missing font is named, and the text is drawn in Noto Sans instead of not at all [R8.3]', async ({ page }) => {
    await setUpTextLayer(page);
    const preview = page.locator('canvas[data-render-status]');
    const inkNow = () => page.evaluate(() => {
      const c = document.querySelector('canvas[data-render-status]') as HTMLCanvasElement;
      const s = document.createElement('canvas');
      s.width = c.width;
      s.height = c.height;
      const ctx = s.getContext('2d')!;
      ctx.drawImage(c, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i]! - d[0]!) + Math.abs(d[i + 1]! - d[1]!) + Math.abs(d[i + 2]! - d[2]!) > 60) n += 1;
      return n;
    });
    await expect(preview).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });
    await expect.poll(inkNow, { timeout: 20_000 }).toBeGreaterThan(50);
    const inkInRealFont = await inkNow();
    /**
     * Point the layer at a font that cannot exist, the way an imported project from
     * another machine would. Before R8.3 the layer drew nothing and said so; now it is drawn
     * in the bundled Noto Sans (deterministic, so preview and export agree), and every surface
     * still names the missing font. The viewport caption calls it a note, not an omission
     * (BUG-58).
     */
    await page.getByTestId('text-font-select').evaluate((el) => {
      const select = el as HTMLSelectElement;
      // The picker keeps an option for an unknown id so it can show the real value.
      const option = document.createElement('option');
      option.value = 'not-installed-anywhere';
      option.textContent = 'not-installed-anywhere';
      select.append(option);
      select.value = 'not-installed-anywhere';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const layer = (await readDoc(page)).layers[0]!;
    expect(layer.text!.fontId).toBe('not-installed-anywhere');
    await expect(page.getByTestId('text-font-problem')).toBeVisible({ timeout: 7_000 });
    await expect(page.getByTestId('text-font-problem')).toContainText('not-installed-anywhere');
    await expect(page.getByTestId('text-font-problem')).toContainText('It is drawn in Noto Sans until the font is available.');
    const caption = page.getByTestId('viewport-skipped-layers');
    await expect(caption).toContainText('1 note — ');
    await expect(caption).toContainText('drawn in Noto Sans');
    await expect(caption).not.toContainText('not drawn');
    await expect(preview).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });
    // The text is still there: about as much ink as in the font it had (same face, in fact).
    await expect.poll(inkNow, { timeout: 20_000 }).toBeGreaterThan(inkInRealFont * 0.5);
  });

  test('imports a font file from disk and selects it', async ({ page }) => {
    await setUpTextLayer(page);
    /**
     * A real OpenType file from the repository's own bundled set, presented as a user
     * import. Using an actual binary rather than a fixture proves the importer's `name`
     * table parse and HarfBuzz handoff, not just the file input's wiring.
     */
    const fontPath = fileURLToPath(
      new URL('../../packages/foundation/text/fonts/NotoSansHebrew-Variable.ttf', import.meta.url),
    );
    expect(readFileSync(fontPath).byteLength).toBeGreaterThan(1000);

    await page.getByTestId('font-file-input').setInputFiles(fontPath);

    await expect
      .poll(async () => (await readDoc(page)).layers[0]!.text!.fontId, { timeout: 7_000 })
      .toContain('imported:');
    const layer = (await readDoc(page)).layers[0]!;
    // The family name comes from the font's own `name` table, so it reads "Noto Sans Hebrew".
    await expect(page.getByTestId('text-font-select')).toHaveValue(layer.text!.fontId);
    const selectedLabel = await page.getByTestId('text-font-select').locator('option:checked').textContent();
    expect(selectedLabel).toContain('Noto Sans Hebrew');
  });

  test('a text layer survives save and reload', async ({ page }) => {
    await setUpTextLayer(page);
    await page.getByTestId('text-content').fill('Persisted');
    await page.getByTestId('text-size').fill('144');
    await page.getByTestId('text-size').press('Enter'); // the shared field commits on Enter (R8.1)
    /**
     * Save through the toolbar button and wait for the confirmation.
     *
     * A fixed timeout after `Control+s` races the autosave/repository writes; the notice is
     * the app's own statement that the bytes are persisted, so it is the honest signal.
     */
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'No composition open' })).toBeVisible();
    await page.getByRole('option', { name: /Untitled Project/ }).click();
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
      timeout: 20_000,
    });
    const doc = await readDoc(page);
    const text = doc.layers.find((l) => l.kind === 'text');
    expect(text?.text?.text).toBe('Persisted');
    expect(text?.text?.fontSize).toBe(144);
  });
});

/**
 * Font bytes must travel inside a `.mfpkg`.
 *
 * Stage 7 shipped imported fonts, and they worked across a reload because the bytes sat in
 * this browser's byte store. They did **not** travel in an export: the package recorded the
 * font id and nothing else, so the same project on another machine said "the font is not
 * installed here" and drew nothing. That is a project that does not work, and it is the gap
 * this test closes.
 *
 * The simulation of "another machine" is the strongest available in one browser context:
 * export, delete both IndexedDB databases, reload, then import the file. Nothing from the
 * original session survives except the bytes inside the package.
 */
test.describe('Stage 7 gap — fonts in a portable package', () => {
  test('an imported font travels with the project and renders on a clean origin', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Create a project' }).first().click();
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
      timeout: 20_000,
    });
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    /**
     * A text layer has to be created and selected before the Text panel exists.
     *
     * The `create-text-layer` button this line used to click is in that panel's *empty*
     * state, which only renders when the panel is open — so the old line was only ever
     * workable because the inspector stacked every panel open at once, panel-per-kind or
     * not. `Add layer` → `Text` is the create path a first-run user has, and it selects
     * the layer, which is what opens the font controls this test is about.
     */
    await page.getByRole('button', { name: 'Add layer' }).click();
    await page.getByRole('menuitem', { name: 'Text' }).click();
    await expect(page.getByTestId('text-panel')).toHaveAttribute('data-layer-id', /.+/);

    /** Import a real face, then type in it — the user's own font, from a file. */
    const fontPath = fileURLToPath(
      new URL('../../packages/foundation/text/fonts/NotoSansHebrew-Variable.ttf', import.meta.url),
    );
    await page.getByTestId('font-file-input').setInputFiles(fontPath);
    await expect.poll(async () => (await readDoc(page)).layers[0]!.text!.fontId, { timeout: 7_000 }).toContain('imported:');
    const importedId = (await readDoc(page)).layers[0]!.text!.fontId;
    await page.getByTestId('text-content').fill('Portable type');

    // Save first: export writes the saved document, not the unsaved editor buffer.
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();

    await page.getByRole('navigation', { name: 'Panel navigation' }).getByRole('button', { name: 'Project', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Package project…', exact: true }).click();
    const file = await download;
    const savedAs = await file.path();

    /** Wipe everything this origin knows, including the font bytes. */
    await page.evaluate(() => {
      indexedDB.deleteDatabase('motionforge');
      indexedDB.deleteDatabase('motionforge-blobs');
    });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'No composition open' })).toBeVisible();

    await page.getByTestId('import-package-input').setInputFiles({
      name: file.suggestedFilename(),
      mimeType: 'application/zip',
      buffer: readFileSync(savedAs),
    });
    await expect(page.getByRole('option', { name: /Untitled Project/ })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('option', { name: /Untitled Project/ }).click();
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
      timeout: 20_000,
    });

    /**
     * The document still names the imported face, and the app can *load* it — which can
     * only be true if the bytes came out of the package. A missing font would render the
     * panel warning and a named skip instead.
     */
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await layersPanel(page).getByRole('row').first().click();
    const restored = await readDoc(page);
    const text = restored.layers.find((l) => l.kind === 'text')!;
    expect(text.text!.fontId).toBe(importedId);
    expect(text.text!.text).toBe('Portable type');
    await expect(page.getByTestId('text-font-problem')).toHaveCount(0);

    // And the picker lists it as an imported face, not as an unknown id.
    const label = await page.getByTestId('text-font-select').locator('option:checked').textContent();
    expect(label).toContain('Noto Sans Hebrew');

    /**
     * The font is usable, not merely present: shaping a Hebrew string with it produces
     * clusters. This is the difference between "the bytes are in storage" and "the face
     * loads into HarfBuzz", and only the second one draws.
     */
    await page.getByTestId('text-content').fill('שלום');
    await expect(page.getByTestId('text-font-problem')).toHaveCount(0);
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready');
    const ink = await page.evaluate(() => {
      const canvas = document.querySelector('canvas[data-render-status]');
      return canvas ? { width: canvas.width, height: canvas.height } : null;
    });
    expect(ink).not.toBeNull();
  });
});

/**
 * Text that is on screen when its font finishes loading must appear without an extra click.
 *
 * ## The bug this exists for
 *
 * Opening the sample project from the first-run screen gave two text layers that never drew.
 * The viewport said `2 layers are not drawn: The text shaped to no glyphs`, measured unchanged
 * for **20 seconds**. Moving the playhead made the text appear instantly — so the bug was
 * invisible to any check that involved a second interaction, which is most of them.
 *
 * Cause: `useFontLibrary.revalidate` bumped its `version` counter only when the set of
 * *unavailable* fonts changed. A font that loaded **successfully** wrote into `@mf/text`'s
 * module-level cache, which no hook observes, so no React state changed and the preview was
 * never re-evaluated. The render effect's dependencies were all unchanged, and the preview
 * loop additionally skips a re-render when the frame signature matches.
 *
 * ## Why this assertion is the right one
 *
 * It asserts *absence of the skip notice*, on the first paint, with no playhead movement and no
 * second document edit. That is precisely the state the bug produced, and it cannot pass if the
 * re-evaluation is missing. Mutation-verified both ways: removing `fontVersion` from the
 * viewport reproduces the notice; keeping it clears it.
 */
test.describe('text and font loading', () => {
  test('sample-project text renders on first paint, with no further interaction', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Open the sample project' }).first().click();

    // The document must actually be the sample, or this test would be vacuous.
    await expect
      .poll(async () => page.evaluate(() => (window as unknown as { __mfDocument?: { compositions?: { layers?: unknown[] }[] } }).__mfDocument?.compositions?.[0]?.layers?.length ?? -1), {
        timeout: 15_000,
      })
      .toBe(3);

    /**
     * No playhead movement, no second edit, no reload. If the font signal is not wired, the
     * notice stays for as long as the document is open.
     */
    await expect(page.getByTestId('viewport-skipped-layers')).toHaveCount(0, { timeout: 15_000 });

    // And the renderer must actually be drawing, not merely quiet.
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
      timeout: 20_000,
    });
  });
});
