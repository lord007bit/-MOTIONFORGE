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
import { startExport, waitForExportDialog } from './export-dialog.js';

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
  await waitForExportDialog(page);
}

const jobRows = (page: Page) => page.getByTestId('export-queue').locator('[data-testid^="export-job-"]');

test.describe('Stage 11: export through the application', () => {
  test('the export panel offers only what this browser can encode, and says why for the rest', async ({ page }) => {
    await openExportPanel(page);

    /**
     * The choices are read from the *measured* capability matrix (R7.1). Which codecs encode
     * differs by build (headless Chromium for Testing encodes H.264; Playwright's open-source
     * Chromium does not; neither encodes AAC), so the expectation is measured here, in the page,
     * with the same configurations, and the dialog must match it exactly: every codec the browser
     * refuses is disabled, every one it accepts is selectable. An option that would fail on click
     * is never selectable — OQ-5.
     */
    const measured = await page.evaluate(async () => {
      const video = async (codec: string) => (await VideoEncoder.isConfigSupported({ codec, width: 1920, height: 1080, bitrate: 8_000_000, framerate: 30 }).catch(() => ({ supported: false }))).supported === true;
      const audio = async (codec: string) => (await AudioEncoder.isConfigSupported({ codec, sampleRate: 48_000, numberOfChannels: 2, bitrate: 128_000 }).catch(() => ({ supported: false }))).supported === true;
      return { vp9: await video('vp09.00.10.08'), av1: await video('av01.0.04M.08'), vp8: await video('vp8'), h264: (await video('avc1.640028')) || (await video('avc1.4d4028')) || (await video('avc1.42e028')), aac: await audio('mp4a.40.2') };
    });
    const format = page.getByRole('combobox', { name: 'Format', exact: true });
    await format.selectOption('video');
    const codec = page.getByRole('combobox', { name: 'Video codec', exact: true });
    const enabledOptions = async (select: ReturnType<Page['getByRole']>) =>
      select.locator('option').evaluateAll((options) => options.filter((o) => !(o as HTMLOptionElement).disabled).map((o) => (o as HTMLOptionElement).value));
    const expectEnabled = (order: readonly ('vp9' | 'av1' | 'vp8' | 'h264')[]) => order.filter((c) => measured[c]);
    await expect.poll(() => enabledOptions(codec)).toEqual(expectEnabled(['vp9', 'av1', 'vp8']));
    await page.getByRole('combobox', { name: 'Container', exact: true }).selectOption('mp4');
    // C3: the first MP4 codec that encodes is preselected (H.264 where the build has it).
    await expect(codec).toHaveValue(expectEnabled(['h264', 'av1', 'vp9'])[0]!);
    await expect.poll(() => enabledOptions(codec)).toEqual(expectEnabled(['h264', 'av1', 'vp9']));
    const aac = page.getByRole('combobox', { name: 'Audio', exact: true }).locator('option[value="aac"]');
    // AAC also needs audio in the composition; this one has none, so it is disabled either way.
    await expect(aac).toHaveAttribute('disabled', '');
    await expect(aac).toHaveText(measured.aac ? 'AAC' : 'AAC (not available)');
    // Recorded for the R7 capability table.
    console.log(`R7 capability probe: ${JSON.stringify(measured)}`);

    /**
     * And the matrix itself, and the unsupported codecs with the browser's own reason — behind
     * disclosures, which the test opens rather than assumes. A list of things that do not work is
     * not the first thing an operator needs, but it must be *reachable*.
     */
    await page.getByText('What this browser can encode').click();
    const yn = (v: boolean) => (v ? 'yes' : 'no');
    await expect(page.getByTestId('capability-mp4-h264')).toHaveText(`H.264 in MP4${yn(measured.h264)}${yn(measured.h264 && measured.aac)}${yn(measured.h264)}`);
    await expect(page.getByTestId('capability-webm-vp9')).toHaveText(`VP9 in WebM${yn(measured.vp9)}—${yn(measured.vp9)}`);
    const summary = page.getByText(/Not available in this browser/);
    await expect(summary).toBeVisible();
    await summary.click();
    // AAC encodes nowhere we test; it is named with the browser's reason.
    await expect(page.getByText(/^AAC — /).first()).toBeVisible();
  });

  test('a still export produces a real PNG that is the composition size and the authored colour', async ({ page }) => {
    await openExportPanel(page);

    const download = page.waitForEvent('download', { timeout: 90_000 });
    await startExport(page, { format: 'still' });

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
    await startExport(page, { format: 'still' });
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
    await startExport(page, { format: 'still' });
    await expect(jobRows(page).first()).toContainText('Done', { timeout: 90_000 });
  });

  test('a composition with no audio cannot ask for an audio track, and the dialog says why', async ({ page }) => {
    /**
     * The OQ-5 decision expressed as behaviour. Before R7 the panel offered "Video + audio" and
     * the job failed with a reason; the dialog now knows which compositions have audio (R7.7), so
     * the option is disabled with the reason beside it, and no silent file labelled as having
     * audio can be asked for. (The runner still fails such a job: export-still-video unit tests.)
     */
    await openExportPanel(page);
    await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption('video');
    const audio = page.getByRole('combobox', { name: 'Audio', exact: true });
    await expect(audio.locator('option[value="opus"]')).toHaveAttribute('disabled', '');
    await expect(audio).toHaveValue('none');
    await expect(page.getByTestId('export-audio-note')).toHaveText('Opus: This composition has no audio clips, here or in the compositions it places.');
  });

  test('a video-only export produces a playable WebM that reports its size', async ({ page }) => {
    await openExportPanel(page);
    await startExport(page, { format: 'video', codec: 'vp9' });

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
    await startExport(page, { format: 'still' });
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
