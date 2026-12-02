/**
 * Drive the export dialog (R7 UX track): choose the format and its options, then Start export.
 * One helper so every journey asks for an export the same way a person does.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Download, type Locator, type Page } from '@playwright/test';

export interface ExportChoice {
  readonly format: 'still' | 'sequence' | 'video';
  readonly container?: 'webm' | 'mp4';
  readonly codec?: 'vp8' | 'vp9' | 'av1' | 'h264';
  readonly audio?: 'none' | 'opus' | 'aac';
  readonly packaging?: 'files' | 'zip';
  readonly range?: 'composition' | 'workArea' | { readonly from: number; readonly to: number };
  readonly stillFrame?: number;
}

/** The dialog is ready once the browser's encoders have answered and the Format control exists. */
export async function waitForExportDialog(page: Page, timeout = 30_000): Promise<void> {
  await page.getByRole('combobox', { name: 'Format', exact: true }).waitFor({ timeout });
}

export async function chooseExport(page: Page, choice: ExportChoice): Promise<void> {
  await waitForExportDialog(page);
  await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption(choice.format);
  if (choice.format === 'video') {
    await page.getByRole('combobox', { name: 'Container', exact: true }).selectOption(choice.container ?? 'webm');
    if (choice.codec) await page.getByRole('combobox', { name: 'Video codec', exact: true }).selectOption(choice.codec);
    await page.getByRole('combobox', { name: 'Audio', exact: true }).selectOption(choice.audio ?? 'none');
  }
  if (choice.format === 'sequence' && choice.packaging) {
    await page.getByRole('combobox', { name: 'Packaging', exact: true }).selectOption(choice.packaging);
  }
  if (choice.format === 'still' && choice.stillFrame !== undefined) {
    await page.getByRole('spinbutton', { name: 'Still frame', exact: true }).fill(String(choice.stillFrame));
  }
  if (choice.format !== 'still' && choice.range !== undefined) {
    const range = page.getByRole('combobox', { name: 'Export frames', exact: true });
    if (typeof choice.range === 'string') {
      await range.selectOption(choice.range);
    } else {
      await range.selectOption('custom');
      await page.getByRole('spinbutton', { name: 'First frame', exact: true }).fill(String(choice.range.from));
      await page.getByRole('spinbutton', { name: 'Last frame', exact: true }).fill(String(choice.range.to));
    }
  }
}

/** Choose, then press Start export. */
export async function startExport(page: Page, choice: ExportChoice): Promise<void> {
  await chooseExport(page, choice);
  const button = page.getByRole('button', { name: 'Start export', exact: true });
  // A disabled button always says why (the summary line); fail with that rather than time out.
  await expect(button, `Start export is disabled: ${await page.getByTestId('export-summary').innerText().catch(() => '?')}`).toBeEnabled({ timeout: 30_000 });
  /**
   * Enqueuing is asynchronous (a ZIP to disk asks for the file first), so until the new row
   * exists, "the newest job" is still the previous one. Wait for it, so callers that then wait
   * for the newest job to finish cannot mistake the previous, already-finished job for it.
   */
  const rows = page.getByTestId('export-queue').locator('[data-testid^="export-job-"]');
  const before = await rows.count();
  await button.click();
  await expect(rows, 'the export was added to the queue').toHaveCount(before + 1, { timeout: 30_000 });
}

export interface SavedFile { readonly name: string; readonly bytes: Uint8Array }

/** `unzip -t` (the tool checks every entry's CRC) and extract; the files in name order. */
export function unzipWithTool(bytes: Uint8Array): { readonly report: string; readonly files: SavedFile[] } {
  const dir = mkdtempSync(join(tmpdir(), 'mf-zip-'));
  const archive = join(dir, 'archive.zip');
  writeFileSync(archive, bytes);
  const report = execFileSync('unzip', ['-t', archive], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const out = join(dir, 'out');
  execFileSync('unzip', ['-q', archive, '-d', out]);
  return { report, files: readdirSync(out).sort().map((name) => ({ name, bytes: new Uint8Array(readFileSync(join(out, name))) })) };
}

/**
 * Save a finished sequence and return its frames in order: N downloads for separate files, or
 * one ZIP that `unzip` must open without errors (R7.4).
 */
export async function savedSequenceFrames(page: Page, queue: Locator, frames: number, packaging: 'files' | 'zip'): Promise<SavedFile[]> {
  if (packaging === 'zip') {
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await queue.getByRole('button', { name: 'Save', exact: true }).first().click();
    const d = await download;
    expect(d.suggestedFilename()).toMatch(/\.zip$/);
    const { report, files } = unzipWithTool(new Uint8Array(readFileSync((await d.path())!)));
    expect(report).toContain('No errors detected in compressed data');
    expect(files).toHaveLength(frames);
    return files;
  }
  const downloads: Download[] = [];
  page.on('download', (d) => { downloads.push(d); });
  await queue.getByRole('button', { name: `Save ${String(frames)} files` }).click();
  await expect.poll(() => downloads.length, { timeout: 30_000 }).toBe(frames);
  const files = await Promise.all(downloads.map(async (d) => ({ name: d.suggestedFilename(), bytes: new Uint8Array(readFileSync((await d.path())!)) })));
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

/** Decode a video in the page and read the centre pixel at each frame (sampled mid-frame). */
export async function videoCentrePixels(page: Page, bytes: Uint8Array, mime: string, frames: readonly number[], fps: number): Promise<number[][]> {
  return page.evaluate(async ({ b64, type, at, rate }) => {
    const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const video = document.createElement('video');
    video.muted = true;
    video.src = URL.createObjectURL(new Blob([raw], { type }));
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error(`video decode failed: ${String(video.error?.message)}`));
    });
    const out: number[][] = [];
    for (const f of at) {
      const presented = new Promise<void>((resolve) => {
        const v = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
        if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(() => resolve());
        setTimeout(resolve, 3000);
      });
      video.currentTime = (f + 0.5) / rate;
      await new Promise<void>((resolve) => { video.onseeked = () => resolve(); });
      await presented;
      const c = document.createElement('canvas');
      c.width = video.videoWidth;
      c.height = video.videoHeight;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(video, 0, 0);
      const d = ctx.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data;
      out.push([d[0]!, d[1]!, d[2]!, d[3]!]);
    }
    return out;
  }, { b64: Buffer.from(bytes).toString('base64'), type: mime, at: [...frames], rate: fps });
}
