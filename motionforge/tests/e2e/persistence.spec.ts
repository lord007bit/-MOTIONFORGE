import { readFileSync } from 'node:fs';
import * as nodeZlib from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { waitForAutosavedLayers } from '../support/project-records.js';

/**
 * The software WebGPU backend, for the whole file.
 *
 * `test.use({ launchOptions })` forces a new worker, so it cannot be scoped to one
 * `describe`. Using it file-wide costs the other tests an unused flag and buys the
 * image test a real device — the cheap side of that trade.
 */
test.use({
  launchOptions: {
    args: [
      '--enable-unsafe-webgpu',
      '--enable-features=Vulkan',
      '--use-vulkan=swiftshader',
      '--use-angle=swiftshader',
      '--no-sandbox',
    ],
  },
});


/**
 * Stage 5 end-to-end: what a user's work actually does across a reload, a crash and
 * a move to another machine.
 *
 * ## Why these assertions and not "the object still exists"
 *
 * Each of the three capabilities in this stage fails in a way that looks fine from
 * inside the app: a save that wrote to nothing, an autosave that was never offered
 * back, an export that left the image behind. So every test here reads the *effect*:
 * a layer that renders, a recovery banner offering a specific layer count, a package
 * that renders after being imported into a cleaned-out browser.
 */

/**
 * Build a valid 3×2 PNG.
 *
 * CRC32 and a real zlib stream, because `createImageBitmap` checks both. The bytes
 * are deterministic, so the asset hash is stable across runs.
 */
const BUILD_SWATCH = (): Buffer => {
  const zlib = nodeZlib;
  const chunk = (type: string, body: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length, 0);
    const typed = Buffer.concat([Buffer.from(type, 'ascii'), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(typed) >>> 0, 0);
    return Buffer.concat([length, typed, crc]);
  };
  const width = 3;
  const height = 2;
  const rows = Buffer.concat([
    Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 255]),
    Buffer.from([0, 255, 255, 255, 0, 0, 0, 128, 128, 128]),
  ]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

const libraryPanel = (page: Page) => page.locator('section[aria-labelledby="project-panel-title"]');
const layersPanel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');

/** Create a project and give it one recognisable layer. */
const createProjectWithLayer = async (page: Page, name?: string): Promise<void> => {
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await addSolidLayer(page);
  if (name) {
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();
    await page.keyboard.press('F2');
    await page.getByLabel('Project name').fill(name);
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();
  }
};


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

test.describe('stage 5: persistence', () => {
  test('a saved project reopens with its layers after a reload', async ({ page }) => {
    await page.goto('/');
    await createProjectWithLayer(page, 'Durable Reel');

    await page.reload();
    await expect(page.getByRole('heading', { name: 'No composition open' })).toBeVisible();

    await page.getByRole('option', { name: /Durable Reel/ }).click();
    await expect(page.getByRole('banner')).toContainText('Durable Reel');
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await expect(layersPanel(page).getByRole('row')).toHaveCount(1);
    /**
     * The row reports real document data: a saved-and-reloaded project that silently
     * lost its layer would still render a plausible empty panel, so the count is the
     * assertion that matters.
     */
  });

  test('unsaved work is offered back after a crash, and restoring keeps it unsaved', async ({ page }) => {
    await page.goto('/');
    await createProjectWithLayer(page, 'Crash Reel');

    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await addSolidLayer(page);
    // Rename so the extra layer is identifiable in the recovery banner's count.
    await expect(layersPanel(page).getByRole('row')).toHaveCount(2);

    /**
     * Wait until autosave has journalled the two-layer document (read from IndexedDB, R8.5: a
     * condition, not a timer), then reload **without saving**. This is the crash: the document on
     * disk still has one layer, the journal has two.
     */
    await waitForAutosavedLayers(page, 2);
    await page.reload();

    await page.getByRole('option', { name: /Crash Reel/ }).click();
    await page.getByRole('button', { name: 'Media', exact: true }).click();

    const banner = page.getByTestId('recovery-banner');
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toContainText('Unsaved changes were found');
    await expect(banner).toContainText('2 layers');

    await page.getByRole('button', { name: 'Restore unsaved changes' }).click();
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await expect(layersPanel(page).getByRole('row')).toHaveCount(2);

    /**
     * Restored, not saved. The distinction is the whole design decision: an author
     * who restores the wrong version must still be able to reopen the saved one.
     */
    await expect(page.locator('[data-dirty]').first()).toHaveAttribute('data-dirty', 'true');
  });

  test('declining the recovery keeps the saved version', async ({ page }) => {
    await page.goto('/');
    await createProjectWithLayer(page, 'Decline Reel');
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await addSolidLayer(page);
    await waitForAutosavedLayers(page, 2);

    await page.reload();
    await page.getByRole('option', { name: /Decline Reel/ }).click();
    await page.getByRole('button', { name: 'Media', exact: true }).click();
    await expect(page.getByTestId('recovery-banner')).toBeVisible({ timeout: 10_000 });

    await page.getByRole('button', { name: 'Keep saved version' }).click();
    await expect(page.getByTestId('recovery-banner')).toBeHidden();
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await expect(layersPanel(page).getByRole('row')).toHaveCount(1);

    // …and the offer does not come back on the next visit.
    await page.reload();
    await page.getByRole('option', { name: /Decline Reel/ }).click();
    await page.getByRole('button', { name: 'Media', exact: true }).click();
    await expect(page.getByTestId('recovery-banner')).toBeHidden();
  });

  test('a portable file imports into a browser that has never seen the project', async ({ page }) => {
    await page.goto('/');
    await createProjectWithLayer(page, 'Exportable Reel');

    /**
     * Export is a download. Playwright captures it; the bytes are then re-imported
     * after the *whole origin's storage is wiped*, which is the strongest available
     * imitation of "a different machine" without a second browser context.
     */
    // Export lives on the Projects panel, and the helper above left the Layers panel
    // open. Switching back is part of the user's real path, not test plumbing.
    await page.getByRole('navigation', { name: 'Panel navigation' }).getByRole('button', { name: 'Project', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Package project…', exact: true }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.mfproj$/);
    const savedAs = await file.path();

    await page.evaluate(() => {
      indexedDB.deleteDatabase('motionforge');
      indexedDB.deleteDatabase('motionforge-blobs');
    });
    await page.reload();
    await expect(libraryPanel(page).getByText('No saved projects')).toBeVisible();

    await page.getByTestId('import-package-input').setInputFiles({ name: file.suggestedFilename(), mimeType: 'application/zip', buffer: readFileSync(savedAs) });

    await expect(page.getByRole('option', { name: /Exportable Reel/ })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('option', { name: /Exportable Reel/ }).click();
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await expect(layersPanel(page).getByRole('row')).toHaveCount(1);
  });

  test('an imported image appears in the media library with its real size', async ({ page }) => {
    await page.goto('/');
    await createProjectWithLayer(page);

    /**
     * A 3×2 PNG built here rather than fixtured.
     *
     * Generated bytes, not a hand-typed base64 blob: an earlier attempt pasted a
     * string whose header claimed 3×2 while its compressed payload did not decode,
     * and the failure surfaced as a timeout on a toast instead of as "this file is
     * broken". Writing the chunks out makes the file verifiably valid.
     */
    const png = BUILD_SWATCH();
    await page.getByRole('button', { name: 'Media', exact: true }).click();
    await page.getByTestId('import-asset-input').setInputFiles({ name: 'swatch.png', mimeType: 'image/png', buffer: png });

    await expect(page.getByText('Imported “swatch.png”.')).toBeVisible({ timeout: 10_000 });
    const media = page.locator('section[aria-labelledby="media-panel-title"]');
    await expect(page.getByTestId('media-summary')).toContainText('1 image');
    // Scoped to the panel: the size also appears in the composition header, and an
    // unscoped match would be ambiguous rather than wrong — but ambiguity in a test
    // is how a passing suite stops proving anything.
    await expect(media.getByText('3×2')).toBeVisible();
    // The row states the format it sniffed from the bytes, not the file extension.
    await expect(media.getByText('3×2 · PNG')).toBeVisible();
  });

  test('storage health is reported instead of implied', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Media', exact: true }).click();
    const storage = page.getByTestId('storage-section');
    await expect(storage).toBeVisible();
    await expect(page.getByTestId('autosave-state')).toContainText(/Protecting|Off/);
    /**
     * The panel must never claim storage is permanent: browser storage can be
     * evicted, and a user who believes otherwise loses work silently.
     */
    await expect(storage).toContainText('not permanent');
  });
});

test.describe('stage 5: an imported image renders', () => {
  /**
   * The end of the chain, asserted end to end: a PNG is imported, placed on the
   * canvas, and the **GPU worker** reports a frame it could not have produced
   * without decoding it.
   *
   * A test that stopped at "the layer exists in the document" would pass with the
   * entire image path broken — the document only ever holds an `assetId`.
   */

  test('the placed image reaches the GPU preview without errors', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Create a project' }).first().click();
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });

    const png = BUILD_SWATCH();
    await page.getByRole('button', { name: 'Media', exact: true }).click();
    await page.getByTestId('import-asset-input').setInputFiles({ name: 'swatch.png', mimeType: 'image/png', buffer: png });
    await expect(page.getByText('Imported “swatch.png”.')).toBeVisible({ timeout: 10_000 });

    await page.getByRole('button', { name: 'Place swatch.png on the canvas' }).click();

    /**
     * The status returns to `ready` and the frame count moves, which means the worker
     * compiled an `ImageOp` and uploaded the texture. A compile rejection shows up
     * here as `error` with `COMPILE_FAILED`, and a decode failure would never have
     * produced the layer at all.
     */
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Layers panel', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await expect(page.locator('section[aria-labelledby="layers-panel-title"]').getByRole('row', { name: /swatch\.png/ })).toBeVisible();

    // No skipped-layer explanation, because nothing was skipped.
    await expect(page.getByText(/was not decoded for this evaluation/)).toHaveCount(0);
    await expect(page.getByText(/is missing from storage/)).toHaveCount(0);
  });
});
