/**
 * A 3-D layer must appear in an exported file.
 *
 * ## Why this file did not exist until the correction stage
 *
 * Stage 10 shipped a 3-D subsystem with a golden suite of six scenes, a lighting study, a DPR study
 * and a determinism check. Every one of them drove `renderScene` from `gpu-fixtures/scene3d-golden`,
 * which calls the renderer directly. **No test in the repository put a 3-D layer into the
 * application and looked at a pixel.** So all of them passed while:
 *
 *  - the 3-D viewport drew a grid and nothing else (no draw call existed in `Viewport3D.tsx`),
 *  - the composition viewport never received 3-D pixels, and
 *  - export produced a file containing only the composition background, reporting `Done`.
 *
 * The measured evidence: exporting a composition with one 3-D layer (a lit cube, a key light, a
 * camera) gave a 1920×1080 PNG with **one colour** across 2 073 600 pixels.
 *
 * This test is deliberately end-to-end through the UI, because the failure was precisely that the
 * unit and fixture layers were healthy while the product showed nothing.
 *
 * ## Why the assertion is on pixel variety, not file size
 *
 * The defect's file differed from an empty export by **zero bytes**: the encoder encoded a frame
 * that was a single flat colour, and a single flat colour compresses to almost nothing regardless of
 * what it is. Size cannot distinguish "a cube" from "nothing"; distinct colours can.
 */
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { distinctColours, countDistinctColours } from './png-decode.js';
import { startExport, waitForExportDialog } from './export-dialog.js';

/**
 * Software WebGPU, matching every other spec that exercises the GPU in this repository. Without
 * these flags Chromium exposes no adapter, `Scene3DRuntime` reports itself unavailable, and the
 * export degrades to the honest skip path — which is a different claim from "the export drew the
 * scene".
 */
const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });

/**
 * Export renders 3-D on the GPU through SwiftShader: ~800 ms per frame warm, plus a several-second
 * cold start for the device and the pinned three build. The default 30 s budget is for UI
 * assertions, not for a GPU pipeline.
 */
test.describe.configure({ timeout: 240_000 });

async function openProject(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('main')).toBeVisible();
}

/** Export the composition as a still and return the PNG bytes the user would save. */
async function exportStill(page: Page): Promise<Buffer> {
  await page.getByRole('button', { name: 'Export media' }).click();
  const download = page.waitForEvent('download', { timeout: 150_000 });
  await startExport(page, { format: 'still' });
  await expect(page.getByTestId('export-queue').getByText('Done', { exact: false })).toBeVisible({
    timeout: 150_000,
  });
  await page.getByTestId('export-queue').getByRole('button', { name: 'Save' }).first().click();
  const file = await download;
  return readFileSync((await file.path())!);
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

test.describe('Stage 11 correction: 3-D content reaches an exported file', () => {
  test('a composition with one 3-D layer exports pixels for that layer', async ({ page }) => {
    await openProject(page);
    /**
     * A 3-D layer created through the UI exactly as a user creates it. `New 3D layer` writes a box,
     * a directional light and a camera — the smallest scene that can produce a lit silhouette.
     */
    await addScene3DLayer(page);
    await expect(page.getByTestId('scene3d-panel')).toContainText('Objects');

    const bytes = await exportStill(page);

    /** PNG structure: signature, then width and height as big-endian u32 at offsets 16 and 20. */
    expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(bytes.readUInt32BE(16)).toBe(1920);
    expect(bytes.readUInt32BE(20)).toBe(1080);

    /**
     * The export must not report the layer as skipped **when it rendered**. A skip note here would
     * mean the file was produced by drawing nothing — the defect, wearing a warning.
     */
    const queueText = await page.getByTestId('export-queue').innerText();
    expect(queueText).not.toContain('not drawn');

    /**
     * A rendered cube under a directional light separates into at least the background, the lit
     * faces and the shadowed faces. The measured value for this scene is **4** distinct colours;
     * a blank composition is exactly **1**. The threshold of 2 sits above the defect and well below
     * the fix, so it fails on "background only" and tolerates a lighting change.
     */
    expect(countDistinctColours(bytes), 'a 3-D scene must add colour to the frame').toBeGreaterThan(2);
  });

  test('a 3-D layer and a shape layer both appear, composited', async ({ page }) => {
    /**
     * The layering case, which is the one that proves the 3-D pixels are **composited** rather than
     * pasted over everything: a rect added first, then a 3-D layer. Both must be visible and the
     * composition background must still be there.
     */
    await openProject(page);
    // The create path is the Layers panel's menu; the inspector's own "Add a shape
    // layer" buttons only exist once a shape is selected.
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await page.getByRole('button', { name: 'Add layer' }).click();
    await page.getByRole('menuitem', { name: 'Rectangle' }).click();
    await addScene3DLayer(page);

    const bytes = await exportStill(page);
    const colours = distinctColours(bytes);

    /**
     * One colour for the composition background, one for the rect's fill, and at least two for the
     * lit cube. Asserting a floor of four rather than an exact count keeps this about "everything is
     * present" rather than about the shading model; the measured value for this scene is **5**.
     */
    expect(colours.size, 'the rect and the cube must both be in the file').toBeGreaterThanOrEqual(4);
  });
});
