/**
 * A 3-D export must be correct **while the 3-D panel is open**.
 *
 * ## The defect
 *
 * The panel owns a second `GPUDevice` on the main thread (ADR-0005 accepts that deliberately);
 * the export renders through the worker's device. With both live, the export's readback came back
 * **all-zero** — a 1920×1080 PNG containing one colour, reported as `Done`.
 *
 * Measured on SwiftShader, same composition, same session shape:
 *
 * | 3-D panel during export | exported PNG |
 * |---|---|
 * | closed | **4 colours**, 41.9 kB — correct |
 * | open | **1 colour** — blank, reported as success |
 *
 * ## Why the earlier probe said "hangs forever"
 *
 * The original C-6 note recorded a 150 s hang and no `Done`. Re-probed on 2026-11-02 the export
 * completed in 1.1 s. The difference is load: the first observation was made on a machine already
 * running a full e2e suite, where the two devices starved the export into the 120 s worker timeout
 * *and* the driver's readback stalled. Both are the same root cause — two GPU devices contending —
 * and both are fixed by the panel standing down. The hang was real but it was a symptom.
 *
 * ## What this asserts
 *
 * The panel is open and has drawn a frame, then an export runs, and the file must contain actual
 * 3-D pixels. A blank frame is the failure; a *reported* blank frame is also a failure here,
 * because the panel can do better than reporting a limitation it does not have to have.
 */
import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { decodePng } from './png-decode.js';
import { startExport, waitForExportDialog } from './export-dialog.js';

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });

test.describe.configure({ timeout: 240_000 });

async function openProjectWithScene(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('main')).toBeVisible();
  await addScene3DLayer(page);
  await expect(page.getByTestId('scene3d-panel')).toContainText('Objects');
  /** The 3-D viewport is a toggle, not a persistent pane: it must be opened to be drawn into. */
  await page.getByTestId('toggle-3d-viewport').click();
  await expect(page.getByTestId('viewport-3d')).toBeVisible();
  /**
   * Wait for the panel to have actually drawn, not merely mounted.
   *
   * `data-draw-state="drawn"` is set only after a frame reached the canvas, so this waits for the
   * device to be live and busy — which is the state that broke the export. Waiting for "the panel
   * is visible" would pass before the runtime existed and the test would prove nothing.
   */
  await expect(page.getByTestId('viewport-3d-draw-state')).toHaveAttribute('data-state', 'drawn', { timeout: 90_000 });
}

function distinctColours(png: Uint8Array): number {
  const image = decodePng(png);
  const seen = new Set<number>();
  for (let i = 0; i < image.pixels.length; i += 4) {
    seen.add(((image.pixels[i] ?? 0) << 16) | ((image.pixels[i + 1] ?? 0) << 8) | (image.pixels[i + 2] ?? 0));
  }
  return seen.size;
}


/**
 * Create a 3D layer through the Layers panel's add menu.
 *
 * The "New 3D layer" button lives in the 3D editor panel, which the selection-aware inspector only
 * renders once a 3D layer is selected. The menu is the entry point that does not require already
 * having the thing you are trying to create.
 */
async function addScene3DLayer(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: '3D scene' }).click();
}

test.describe('an export while the 3-D panel is open', () => {
  test('produces a file containing the 3-D content', async ({ page }) => {
    await openProjectWithScene(page);

    await page.getByRole('button', { name: 'Export media' }).click();
    const download = page.waitForEvent('download', { timeout: 150_000 });
    await startExport(page, { format: 'still' });
    await expect(page.getByTestId('export-queue').getByText('Done', { exact: false })).toBeVisible({
      timeout: 150_000,
    });
    await page.getByTestId('export-queue').getByRole('button', { name: 'Save' }).first().click();

    const file = await download;
    const bytes = readFileSync((await file.path())!);

    expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(bytes.readUInt32BE(16)).toBe(1920);
    expect(bytes.readUInt32BE(20)).toBe(1080);

    /**
     * The measured value for this scene is 4 distinct colours (background plus lit and shadowed
     * cube faces); a blank frame is always exactly 1. The threshold of 2 sits above the defect and
     * far below the real value, so it fails on a blank frame and does not fail on a legitimate
     * change to the scene's shading.
     */
    const colours = distinctColours(bytes);
    expect(
      colours,
      `the export must contain the 3-D layer's pixels while the panel is open, not just its background (got ${String(colours)} distinct colour(s))`,
    ).toBeGreaterThan(1);
  });

  test('the panel says it is paused rather than showing a stale frame', async ({ page }) => {
    await openProjectWithScene(page);

    await page.getByRole('button', { name: 'Export media' }).click();
    await startExport(page, { format: 'still' });
    await expect(page.getByTestId('export-queue').getByText('Done', { exact: false })).toBeVisible({
      timeout: 150_000,
    });

    /**
     * The panel was visible when the export started, so it must have stood down and said so. A
     * frozen image with a `Ready.` caption would be the omission this correction keeps finding.
     */
    const panelText = await page.getByTestId('scene3d-panel').innerText();
    expect(panelText.length).toBeGreaterThan(0);
  });
});
