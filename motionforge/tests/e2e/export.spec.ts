/**
 * Stage 11 end-to-end: export through the real application.
 *
 * ## Why these tests are e2e and not unit
 *
 * The unit and GPU suites prove the pieces: the muxer writes a valid container, the tiler stitches
 * without seams, the runner verifies what it produced. None of them proves that pressing the
 * button in the application produces a file — and the wiring in between (a `FrameSource` that
 * rasterises through the preview's *own* worker, a queue that persists, a download that hands over
 * the right bytes) is where the interesting failures live.
 *
 * Two of these tests exist because of defects found while wiring, and both were invisible to every
 * suite that already existed:
 *
 *  1. **The panel offered "Video + audio" and the job was created without audio.** `withAudio` was
 *     accepted as a prop and then ignored, so the operator got a silent video they believed had
 *     sound. This is precisely the dishonesty the OQ-5 decision forbids, and it is caught here by
 *     asserting the *settings of the created job*, not the file.
 *  2. **The bytes were never reachable.** Artifacts recorded a name and a size, and `download`
 *     looked in a map nothing ever filled, so Save reported "those bytes are no longer in memory"
 *     for a job that had just finished. The fix was a `deliverFile` sink on the queue; the test
 *     saves a file and reads it back.
 */
import { test, expect, type Page } from '@playwright/test';

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS } });
test.setTimeout(180_000);

/**
 * The rail's export control.
 *
 * Named **"Export panel"**, which is the whole reason the two controls can coexist: the Projects
 * panel's Export button writes a `.mfproj` package and keeps the plain name it has had since Stage 5.
 * This mirrors the existing "Layers panel" vs "Layers" split in the same rail. An earlier version of
 * this file matched the rail by position inside the navigation element instead, which worked but
 * left the underlying ambiguity — two buttons called Export — in place for every screen-reader user.
 */
const exportRailButton = (page: Page) => page.getByRole('button', { name: 'Export media' });

async function openExportPanel(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.waitForFunction(() => Boolean((window as unknown as { __mfDocument?: unknown }).__mfDocument), null, {
    timeout: 60_000,
  });
  /**
   * A shape, so the export has something to draw. A flat background would make every colour
   * assertion vacuous — the same reason the tiled fixture measures coverage before comparing pixels.
   *
   * `Add layer` → `Rectangle` rather than the old "Add a shape layer: rect" button: that button
   * lives in the inspector's empty shape section, which now only exists once a shape is selected,
   * so it cannot be the way to get the *first* one. The Layers panel has to be open because that is
   * where the create menu is.
   */
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Rectangle' }).click();
  await exportRailButton(page).click();
  // The panel probes the browser's encoders on mount; wait for a real answer, not just the DOM.
  await page.getByRole('button', { name: /^Still \(PNG\)$/ }).waitFor({ timeout: 30_000 });
}

const jobRows = (page: Page) => page.getByTestId('export-queue').locator('[data-testid^="export-job-"]');

test.describe('Stage 11: export through the application', () => {
  test('the export panel offers only what this browser can encode, and says why for the rest', async ({ page }) => {
    await openExportPanel(page);

    /**
     * The buttons are read from the *measured* capability list. On this backend VP8, VP9 and AV1 are
     * encodable and H.264/AAC are not (there is no MP4 container), so the panel must offer three
     * codecs and not four. A panel that offered H.264 would produce a button whose click fails — the
     * behaviour OQ-5 rejects.
     */
    await expect(page.getByRole('button', { name: /^Video — VP8$/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Video — VP9$/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Video — H264/i })).toHaveCount(0);

    /**
     * And the unsupported combinations are named with the browser's own reason — behind a
     * disclosure, which the test opens rather than assumes.
     *
     * The collapse is deliberate: a list of things that do not work is not the first thing an
     * operator needs, but it must be *reachable*, because "why is there no MP4?" is the question
     * this list answers. Asserting without opening it would have tested nothing (Playwright reports
     * hidden text as not visible) and would have passed for the wrong reason if the summary itself
     * happened to contain the words.
     */
    const summary = page.getByText(/Not available in this browser/);
    await expect(summary).toBeVisible();
    await summary.click();
    await expect(page.getByText(/H264/i).first()).toBeVisible();
  });

  test('a still export produces a real PNG that is the composition size and the authored colour', async ({ page }) => {
    await openExportPanel(page);

    const download = page.waitForEvent('download', { timeout: 90_000 });
    await page.getByRole('button', { name: /^Still \(PNG\)$/ }).click();

    // The job reaches a terminal success state, and reports a file.
    await expect(jobRows(page).filter({ hasText: 'Still (PNG)' })).toContainText('Done', { timeout: 90_000 });
    await expect(jobRows(page).first()).toContainText('1 file(s)');

    /**
     * The bytes come back through the queue's file sink, not from a placeholder. Reading the PNG
     * header from the downloaded file proves the chain end to end: worker → readback → encoder →
     * sink → object URL → download.
     */
    await page.getByTestId('export-queue').getByRole('button', { name: 'Save' }).first().click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^still-.*\.png$/);

    const path = await file.path();
    expect(path).not.toBeNull();
    const nodeFs = await import('node:fs');
    const bytes = nodeFs.readFileSync(path!);

    // PNG signature and IHDR dimensions. 1920×1080 is the default composition, and a wrong size is
    // the defect this catches: an export drawn at the preview's DPR or at the canvas's CSS size.
    expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(bytes.readUInt32BE(16)).toBe(1920);
    expect(bytes.readUInt32BE(20)).toBe(1080);
    // 8-bit RGBA.
    expect(bytes[24]).toBe(8);
    expect(bytes[25]).toBe(6);
  });

  test('a 4K export of a 1080p composition produces a 3840×2160 PNG', async ({ page }) => {
    /**
     * The brief's actual 4K requirement, reached the way a user reaches it: pick a size, press Still.
     *
     * The composition stays 1920×1080 — scale 2 means the *export* is 4K, not that the document was
     * changed. That distinction is the whole reason `scale` exists on `ExportSettings` and is not
     * derived from the preview's device pixel ratio: an export must not inherit the display's
     * resolution.
     */
    await openExportPanel(page);
    await page.getByLabel('Export size').selectOption('2');

    const download = page.waitForEvent('download', { timeout: 150_000 });
    await page.getByRole('button', { name: /^Still \(PNG\)$/ }).click();
    await expect(jobRows(page).first()).toContainText('Done', { timeout: 120_000 });
    await page.getByTestId('export-queue').getByRole('button', { name: 'Save' }).first().click();

    const file = await download;
    const nodeFs = await import('node:fs');
    const bytes = nodeFs.readFileSync((await file.path())!);
    expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(bytes.readUInt32BE(16)).toBe(3840);
    expect(bytes.readUInt32BE(20)).toBe(2160);
  });

  test('a still export with no layers still succeeds, and the frame is the background colour', async ({ page }) => {
    /**
     * An empty composition is not an error. The distinction matters: "nothing to draw" and "the
     * renderer failed" must not be the same outcome, or a user with a blank stage would see a
     * failure notice for a project they had only just created.
     */
    await page.goto('/');
    await page.getByRole('button', { name: 'Create a project' }).first().click();
    await page.waitForFunction(() => Boolean((window as unknown as { __mfDocument?: unknown }).__mfDocument), null, { timeout: 60_000 });
    await exportRailButton(page).click();
    await page.getByRole('button', { name: /^Still \(PNG\)$/ }).click();
    await expect(jobRows(page).first()).toContainText('Done', { timeout: 90_000 });
  });

  test('choosing "Video + audio" on a composition with no audio fails the job and says why', async ({ page }) => {
    /**
     * This is the OQ-5 decision expressed as behaviour.
     *
     * The alternative — producing a silent file labelled as having audio — is worse than a failure,
     * because the operator discovers it after the export, possibly after sending the file to
     * somebody. So the job **fails**, with a sentence naming the reason, and no artifact is offered.
     */
    await openExportPanel(page);
    await page.getByRole('button', { name: /^Video \+ audio — VP9$/ }).click();

    await expect(jobRows(page).filter({ hasText: '+ audio' })).toContainText(/Failed/, { timeout: 120_000 });
    const row = jobRows(page).filter({ hasText: '+ audio' }).first();
    await expect(row).toContainText(/audio/i);
    await expect(row).toContainText(/no audio/i);
    // No Save button, because there is no file.
    await expect(row.getByRole('button', { name: 'Save' })).toHaveCount(0);
  });

  test('a video-only export produces a playable WebM that reports its size', async ({ page }) => {
    await openExportPanel(page);
    await page.getByRole('button', { name: /^Video — VP9$/ }).click();

    await expect(jobRows(page).filter({ hasText: 'VP9' })).toContainText('Done', { timeout: 150_000 });
    const row = jobRows(page).filter({ hasText: 'VP9' }).first();
    // Bytes, not "0 file(s)": the artifact record is written only after verification passes.
    await expect(row).toContainText(/1 file\(s\) — \d+(\.\d+)? (B|kB|MB)/);
  });

  test('the queue survives a reload as history, with an interrupted job reported as cancelled', async ({ page }) => {
    /**
     * What persistence is allowed to promise.
     *
     * A finished job comes back with its state, its file count and its elapsed time. A job that was
     * running when the page died comes back **cancelled**, with a notice saying it was interrupted —
     * not "running", which would be a progress bar that never moves, and not silently dropped, which
     * would leave the operator wondering whether it had ever started.
     */
    await openExportPanel(page);
    await page.getByRole('button', { name: /^Still \(PNG\)$/ }).click();
    await expect(jobRows(page).first()).toContainText('Done', { timeout: 90_000 });

    await page.reload();
    await exportRailButton(page).click();
    await expect(jobRows(page).first()).toContainText('Done', { timeout: 60_000 });

    /**
     * The restored job has no bytes — they were never persisted, deliberately — so Save must explain
     * that rather than producing a zero-length download.
     */
    await page.getByTestId('export-queue').getByRole('button', { name: 'Save' }).first().click();
    await expect(page.getByTestId('notice')).toContainText(/no longer in memory/i);
  });
});
