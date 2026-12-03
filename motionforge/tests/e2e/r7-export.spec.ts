/**
 * R7 acceptance through the application: MP4 read-back, ZIP sequences that unzip tools open
 * (in memory and streamed to a picked file), exact work-area frames, and per-composition audio
 * (J6 extended): a composition exports its own clips and its precomps', timed to it.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { chooseExport, startExport, waitForExportDialog } from './export-dialog.js';
import { decodePng } from './png-decode.js';
import { readZip, zipSourceFromBytes } from '../../packages/engine/export/src/zip.js';
import { demuxMp4 } from '../../packages/engine/export/src/mp4-read.js';
import { observeFor } from '../support/conditions.js';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });

const layersPanel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');
const queue = (page: Page) => page.getByTestId('export-queue');

async function createProject(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
}

/** The Inspector's Audio section toggle: "Audio", then the active composition's clip count. */
const audioSection = (page: Page) => page.getByRole('button', { name: /^Audio( \d+ clips?)?$/ });

/** Expand the Audio section (it is collapsed by default for a non-audio selection). */
async function openAudioSection(page: Page): Promise<void> {
  const toggle = audioSection(page);
  await expect(toggle).toHaveCount(1);
  // Its open state can carry over from the previous selection, so click only when closed.
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

async function addFromMenu(page: Page, item: string): Promise<void> {
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

async function compositionSettings(page: Page, name: string, settings: { width: number; height: number; frames: number }): Promise<void> {
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: `Composition settings — ${name}` });
  await dialog.getByLabel('Width', { exact: true }).fill(String(settings.width));
  await dialog.getByLabel('Height', { exact: true }).fill(String(settings.height));
  await dialog.getByLabel('Duration (frames)', { exact: true }).fill(String(settings.frames));
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(dialog).toBeHidden();
}

type Doc = {
  compositions: { id: string; name: string; layers: { id: string; kind: string; startFrame?: number }[]; workArea?: { start: number; end: number } }[];
  audio?: { clips: { id: string; name: string; compositionId: string; startFrame: number }[] };
};
const readDoc = (page: Page) => page.evaluate(() => (window as unknown as { __mfDocument: unknown }).__mfDocument) as Promise<Doc>;

/** Wait for the newest job to finish, then return the bytes of its single file. */
async function saveOnly(page: Page, timeout = 300_000): Promise<{ name: string; bytes: Buffer }> {
  const rows = queue(page).locator('[data-testid^="export-job-"]');
  // Wait until the job ends either way, then require success, so a failure reports its own message.
  await expect(rows.last()).toHaveAttribute('data-testid', /export-job-(succeeded|failed|cancelled)/, { timeout });
  await expect(rows.last(), await rows.last().innerText()).toHaveAttribute('data-testid', 'export-job-succeeded', { timeout: 1 });
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await rows.last().getByRole('button', { name: 'Save', exact: true }).click();
  const d = await download;
  return { name: d.suggestedFilename(), bytes: readFileSync((await d.path())!) };
}

/** `unzip -t` (every entry's CRC checked by the tool) and extract; returns the files in name order. */
function unzipTool(bytes: Buffer): { report: string; files: { name: string; bytes: Buffer }[] } {
  const dir = mkdtempSync(join(tmpdir(), 'r7-zip-'));
  const archive = join(dir, 'archive.zip');
  writeFileSync(archive, bytes);
  const report = execFileSync('unzip', ['-t', archive], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const out = join(dir, 'out');
  execFileSync('unzip', ['-q', archive, '-d', out]);
  const names = readdirSync(out).sort();
  return { report, files: names.map((name) => ({ name, bytes: readFileSync(join(out, name)) })) };
}

/** A mono 16-bit WAV of a sine. */
function wav(frequency: number, seconds: number, amplitude: number, sampleRate = 48_000): Buffer {
  const n = Math.round(seconds * sampleRate);
  const buffer = Buffer.alloc(44 + n * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + n * 2, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i += 1) buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * frequency * i) / sampleRate) * amplitude * 32767), 44 + i * 2);
  return buffer;
}

/**
 * Decode an exported file's audio in the page and measure, per 20 ms window, the amplitude of each
 * test tone (Goertzel) on both channels. Tones are what the clips are, so the expected mix is
 * known exactly: 0.3 where a clip sounds, 0 where it does not.
 */
async function toneEnvelope(page: Page, bytes: Buffer, mime: string, frequencies: readonly number[]) {
  return page.evaluate(async ({ b64, mime: type, frequencies: freqs }) => {
    const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const ctx = new OfflineAudioContext(2, 1, 48_000);
    const audio = await ctx.decodeAudioData(raw.buffer.slice(0) as ArrayBuffer);
    void type;
    const window = 960;
    /**
     * Hann-windowed: with a plain 20 ms window a 0.3 tone at 440 Hz leaks about 0.02 into the
     * 660 Hz detector (4.4 bins away), the size of the "silent" bound. Hann side lobes are far
     * below it. Normalised by the window's sum, so a sine of amplitude A still reads A.
     */
    const hann = Float32Array.from({ length: window }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (window - 1)));
    const hannSum = hann.reduce((a, b) => a + b, 0);
    const amplitude = (data: Float32Array, start: number, f: number): number => {
      const k = (2 * Math.PI * f) / audio.sampleRate;
      const coeff = 2 * Math.cos(k);
      let s1 = 0;
      let s2 = 0;
      for (let i = 0; i < window; i += 1) {
        const s = data[start + i]! * hann[i]! + coeff * s1 - s2;
        s2 = s1;
        s1 = s;
      }
      return (2 * Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2))) / hannSum;
    };
    const left = audio.getChannelData(0);
    const right = audio.getChannelData(Math.min(1, audio.numberOfChannels - 1));
    const windows: { t: number; tones: Record<number, number>; rightTones: Record<number, number> }[] = [];
    for (let start = 0; start + window <= left.length; start += window) {
      const tones: Record<number, number> = {};
      const rightTones: Record<number, number> = {};
      for (const f of freqs) {
        tones[f] = amplitude(left, start, f);
        rightTones[f] = amplitude(right, start, f);
      }
      windows.push({ t: start / audio.sampleRate, tones, rightTones });
    }
    return { duration: audio.duration, channels: audio.numberOfChannels, sampleRate: audio.sampleRate, windows };
  }, { b64: bytes.toString('base64'), mime, frequencies });
}

type Envelope = Awaited<ReturnType<typeof toneEnvelope>>;
/** Every window wholly inside [from, to) seconds, a margin away from the edges. */
const inside = (env: Envelope, from: number, to: number) => env.windows.filter((w) => w.t >= from + 0.04 && w.t + 0.02 <= to - 0.04);
/** Tolerance for Opus at 128 kb/s on a 0.3 sine: ±0.03 (10 %), and below 0.02 for silence. */
function expectTone(env: Envelope, from: number, to: number, expected: Record<number, number>, label: string): void {
  const windows = inside(env, from, to);
  expect(windows.length, `${label}: windows in ${String(from)}–${String(to)} s`).toBeGreaterThan(5);
  for (const [f, amp] of Object.entries(expected)) {
    for (const side of ['tones', 'rightTones'] as const) {
      const values = windows.map((w) => w[side][Number(f)]!);
      const worst = amp === 0 ? Math.max(...values) : values.reduce((m, v) => (Math.abs(v - amp) > Math.abs(m - amp) ? v : m), values[0]!);
      if (amp === 0) expect(worst, `${label}: ${f} Hz silent in ${String(from)}–${String(to)} s (${side})`).toBeLessThan(0.02);
      else expect(Math.abs(worst - amp), `${label}: ${f} Hz at ${String(amp)} in ${String(from)}–${String(to)} s (${side}), worst ${worst.toFixed(4)}`).toBeLessThanOrEqual(0.03);
    }
  }
}
/** When a tone first passes half its level: the clip's start in the file. */
const onset = (env: Envelope, f: number) => env.windows.find((w) => w.tones[f]! > 0.15)?.t ?? Number.NaN;

test.describe('R7 export through the application', () => {
  test('J6 extended: two clips mix into WebM and MP4; a precomp\'s audio joins at its placement; each composition exports only its own [R7.3, R7.7]', async ({ page }) => {
    test.setTimeout(600_000);
    await createProject(page);
    await compositionSettings(page, 'Composition 1', { width: 320, height: 180, frames: 60 });
    await addFromMenu(page, 'Solid');
    await layersPanel(page).getByRole('row').first().click();
    await openAudioSection(page);

    // Two clips: 440 Hz for 1 s at frame 0, 880 Hz for 1 s at frame 30 (1 s at 30 fps).
    const input = page.getByTestId('audio-file-input');
    await input.setInputFiles({ name: 'a-440.wav', mimeType: 'audio/wav', buffer: wav(440, 1, 0.3) });
    await expect.poll(async () => (await readDoc(page)).audio?.clips.length ?? 0, { timeout: 30_000 }).toBe(1);
    await input.setInputFiles({ name: 'b-880.wav', mimeType: 'audio/wav', buffer: wav(880, 1, 0.3) });
    await expect.poll(async () => (await readDoc(page)).audio?.clips.length ?? 0, { timeout: 30_000 }).toBe(2);
    await page.getByTestId('audio-clip-select').selectOption({ label: 'b-880.wav' });
    const start = page.getByTestId('audio-clip-start');
    await start.fill('30');
    await start.press('Enter');
    await expect.poll(async () => (await readDoc(page)).audio!.clips.map((c) => [c.name, c.startFrame])).toEqual([['a-440.wav', 0], ['b-880.wav', 30]]);
    const main = (await readDoc(page)).compositions[0]!;
    expect((await readDoc(page)).audio!.clips.every((c) => c.compositionId === main.id), 'clips belong to the composition they were added in (schema v10)').toBe(true);

    // WebM + Opus.
    await page.getByRole('button', { name: 'Export media' }).click();
    await waitForExportDialog(page);
    await startExport(page, { format: 'video', container: 'webm', codec: 'vp9', audio: 'opus' });
    const webm = await saveOnly(page);
    expect(webm.bytes.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
    const webmEnv = await toneEnvelope(page, webm.bytes, 'video/webm', [440, 660, 880]);
    expect(webmEnv.channels).toBe(2);
    expect(Math.abs(webmEnv.duration - 2)).toBeLessThanOrEqual(0.05);
    expectTone(webmEnv, 0, 1, { 440: 0.3, 880: 0 }, 'WebM');
    expectTone(webmEnv, 1, 2, { 440: 0, 880: 0.3 }, 'WebM');
    expect(Math.abs(onset(webmEnv, 880) - 1), `880 Hz starts at 1 s ± 1 frame: ${String(onset(webmEnv, 880))}`).toBeLessThanOrEqual(1 / 30 + 0.02);

    // MP4 + Opus (AAC does not encode in these builds; the best MP4 video codec is preselected).
    await startExport(page, { format: 'video', container: 'mp4', audio: 'opus' });
    const mp4 = await saveOnly(page);
    expect(mp4.name).toMatch(/\.mp4$/);
    const demuxed = demuxMp4(new Uint8Array(mp4.bytes));
    expect(demuxed.ok, String(demuxed.error)).toBe(true);
    expect(demuxed.tracks.map((t) => t.type)).toEqual(['video', 'audio']);
    expect(demuxed.videoBlockCount).toBe(60);
    const mp4Env = await toneEnvelope(page, mp4.bytes, 'video/mp4', [440, 660, 880]);
    expectTone(mp4Env, 0, 1, { 440: 0.3, 880: 0 }, 'MP4');
    expectTone(mp4Env, 1, 2, { 440: 0, 880: 0.3 }, 'MP4');
    expect(Math.abs(onset(mp4Env, 880) - 1)).toBeLessThanOrEqual(1 / 30 + 0.02);

    // Composition 2 gets its own clip: 660 Hz for 0.5 s at its frame 0.
    await page.getByRole('button', { name: /New composition/ }).click();
    await expect(page.getByRole('tablist', { name: 'Compositions' }).getByRole('tab', { name: 'Composition 2', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await addFromMenu(page, 'Solid');
    await layersPanel(page).getByRole('row').first().click();
    await openAudioSection(page);
    await expect(audioSection(page), 'the section counts this composition\'s clips only').toHaveAccessibleName('Audio 0 clips');
    await expect(page.getByTestId('audio-empty')).toContainText('No audio in “Composition 2”');
    await expect(page.getByTestId('audio-other-compositions')).toContainText('2 clips in other compositions');
    await page.getByTestId('audio-file-input').setInputFiles({ name: 'c-660.wav', mimeType: 'audio/wav', buffer: wav(660, 0.5, 0.3) });
    await expect.poll(async () => (await readDoc(page)).audio?.clips.length ?? 0, { timeout: 30_000 }).toBe(3);
    const second = (await readDoc(page)).compositions[1]!;
    expect((await readDoc(page)).audio!.clips.find((c) => c.name === 'c-660.wav')!.compositionId).toBe(second.id);

    // Place Composition 2 in Composition 1, its content starting at frame 15 (0.5 s).
    await page.getByRole('tablist', { name: 'Compositions' }).getByRole('tab', { name: 'Composition 1', exact: true }).click();
    await page.getByLabel(/Composition to place in Composition 1/).selectOption({ label: 'Composition 2' });
    await page.getByRole('button', { name: 'Place Composition 2 as a layer' }).click();
    await expect.poll(async () => (await readDoc(page)).compositions[0]!.layers.some((l) => l.kind === 'composition-ref')).toBe(true);
    await layersPanel(page).getByRole('row').filter({ hasText: 'Composition 2' }).first().click();
    const timing = page.locator('section[data-section="timing"]');
    const startField = page.getByRole('spinbutton', { name: 'Content starts at frame', exact: true });
    if (!(await startField.isVisible())) await timing.locator('button[aria-expanded]').first().click();
    await startField.fill('15');
    await startField.press('Enter');
    await expect.poll(async () => (await readDoc(page)).compositions[0]!.layers.find((l) => l.kind === 'composition-ref')!.startFrame).toBe(15);

    // Composition 1 now has 440 + 660 in 0.5–1 s; 660 nowhere else.
    await page.getByRole('button', { name: 'Export media' }).click();
    await page.locator('#export-composition').selectOption({ label: 'Composition 1 (editing)' });
    await startExport(page, { format: 'video', container: 'webm', codec: 'vp9', audio: 'opus' });
    const withPrecomp = await toneEnvelope(page, (await saveOnly(page)).bytes, 'video/webm', [440, 660, 880]);
    expectTone(withPrecomp, 0, 0.5, { 440: 0.3, 660: 0, 880: 0 }, 'with precomp');
    expectTone(withPrecomp, 0.5, 1, { 440: 0.3, 660: 0.3, 880: 0 }, 'with precomp');
    expectTone(withPrecomp, 1, 2, { 440: 0, 660: 0, 880: 0.3 }, 'with precomp');
    expect(Math.abs(onset(withPrecomp, 660) - 0.5), `660 Hz starts at the placement (0.5 s): ${String(onset(withPrecomp, 660))}`).toBeLessThanOrEqual(1 / 30 + 0.02);

    // Composition 2 alone: only its own clip, at its own frame 0.
    await page.locator('#export-composition').selectOption({ label: 'Composition 2' });
    await startExport(page, { format: 'video', container: 'webm', codec: 'vp9', audio: 'opus', range: 'composition' });
    const alone = await toneEnvelope(page, (await saveOnly(page)).bytes, 'video/webm', [440, 660, 880]);
    expectTone(alone, 0, 0.5, { 440: 0, 660: 0.3, 880: 0 }, 'Composition 2 alone');
    expectTone(alone, 0.5, Math.min(2, alone.duration), { 440: 0, 660: 0, 880: 0 }, 'Composition 2 alone');
  });

  test('a work-area MP4 has exactly the work area\'s frames and timestamps, and plays back [R7.3, R7.5]', async ({ page }) => {
    test.setTimeout(300_000);
    await createProject(page);
    await compositionSettings(page, 'Composition 1', { width: 320, height: 180, frames: 60 });
    await addFromMenu(page, 'Rectangle');
    // Work area 10–39 by keyboard (B at 10, N at 39: the end includes the playhead frame).
    const playhead = page.getByRole('slider', { name: 'Playhead position' }).first();
    const seek = async (frame: number) => {
      await playhead.focus();
      await page.keyboard.press('Home');
      for (let i = 0; i < frame; i += 1) await page.keyboard.press('ArrowRight');
      await expect(playhead).toHaveAttribute('aria-valuenow', String(frame));
    };
    await seek(10);
    await page.getByTestId('timeline').focus();
    await page.keyboard.press('b');
    await seek(39);
    await page.getByTestId('timeline').focus();
    await page.keyboard.press('n');
    await expect.poll(async () => (await readDoc(page)).compositions[0]!.workArea).toEqual({ start: 10, end: 40 });

    await page.getByRole('button', { name: 'Export media' }).click();
    await startExport(page, { format: 'video', container: 'mp4', range: 'workArea' });
    const mp4 = await saveOnly(page);
    const demuxed = demuxMp4(new Uint8Array(mp4.bytes));
    expect(demuxed.ok, String(demuxed.error)).toBe(true);
    expect(demuxed.majorBrand).toBe('isom');
    expect(demuxed.tracks.map((t) => [t.type, t.width, t.height])).toEqual([['video', 320, 180]]);
    const times = demuxed.blocks.filter((b) => b.track === demuxed.tracks[0]!.number).map((b) => b.timeMs);
    expect(times.length).toBe(30);
    // 30 fps: frame k of the export at k/30 s, from 0 (the work area's first frame is the file's first).
    times.forEach((t, k) => { expect(Math.abs(t - (k * 1000) / 30), `frame ${String(k)} at ${String(t)} ms`).toBeLessThanOrEqual(1); });
    expect(Math.abs((demuxed.durationMs ?? 0) - 1000)).toBeLessThanOrEqual(1);

    // And the browser plays it: <video> reports the same duration.
    const played = await page.evaluate(async (b64) => {
      const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const video = document.createElement('video');
      video.muted = true;
      video.src = URL.createObjectURL(new Blob([raw], { type: 'video/mp4' }));
      await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error(String(video.error?.message))); });
      return { duration: video.duration, width: video.videoWidth };
    }, mp4.bytes.toString('base64'));
    expect(played.width).toBe(320);
    expect(Math.abs(played.duration - 1)).toBeLessThanOrEqual(1 / 30 + 0.001);
  });

  test('separate PNG files go straight into a picked folder, nothing kept to save; Open shows a still and a video in a new tab [R7.6, R7 UX]', async ({ page }) => {
    test.setTimeout(300_000);
    /**
     * The folder picker cannot be driven by a test, so it is replaced by one that returns a real
     * directory in the origin-private file system: `getFileHandle`, `createWritable` and the
     * read-back through `getFile()` are the browser's own.
     */
    await page.addInitScript(() => {
      (window as unknown as { showDirectoryPicker: unknown }).showDirectoryPicker = async (options: { mode: string }) => {
        (window as unknown as { __mfFolderMode: string }).__mfFolderMode = options.mode;
        return (await navigator.storage.getDirectory()).getDirectoryHandle('renders', { create: true });
      };
    });
    await createProject(page);
    await compositionSettings(page, 'Composition 1', { width: 320, height: 180, frames: 12 });
    await addFromMenu(page, 'Rectangle');
    await page.getByRole('button', { name: 'Export media' }).click();
    const compId = (await readDoc(page)).compositions[0]!.id;

    await chooseExport(page, { format: 'sequence', packaging: 'files', range: { from: 2, to: 11 } });
    await page.getByLabel(/Save to a folder as they are written/).check();
    await startExport(page, { format: 'sequence', packaging: 'files', range: { from: 2, to: 11 } });
    const rows = queue(page).locator('[data-testid^="export-job-"]');
    await expect(rows.last()).toHaveAttribute('data-testid', /export-job-(succeeded|failed)/, { timeout: 180_000 });
    await expect(rows.last(), await rows.last().innerText()).toHaveAttribute('data-testid', 'export-job-succeeded', { timeout: 1 });
    await expect(rows.last().getByTestId('export-saved-to')).toHaveText('Saved to “renders/”');
    await expect(rows.last().getByRole('button', { name: /^Save/ })).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __mfFolderMode: string }).__mfFolderMode)).toBe('readwrite');

    const written = await page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('renders');
      const out: { name: string; size: number; width: number; height: number }[] = [];
      for await (const [name, handle] of dir as unknown as AsyncIterable<[string, FileSystemFileHandle]>) {
        const file = await handle.getFile();
        const bitmap = await createImageBitmap(file);
        out.push({ name, size: file.size, width: bitmap.width, height: bitmap.height });
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    });
    expect(written.map((f) => f.name)).toEqual(Array.from({ length: 10 }, (_, i) => `sequence-${compId}-${String(i + 2).padStart(4, '0')}.png`));
    for (const f of written) expect([f.width, f.height, f.size > 100]).toEqual([320, 180, true]);

    // Open: a still, shown by the browser in a new tab, from the exported bytes.
    await startExport(page, { format: 'still', stillFrame: 3 });
    await expect(rows.last()).toHaveAttribute('data-testid', 'export-job-succeeded', { timeout: 120_000 });
    const stillTab = page.context().waitForEvent('page');
    await rows.last().getByRole('button', { name: `Open still-${compId}-0003.png`, exact: true }).click();
    const tab = await stillTab;
    await tab.waitForLoadState();
    expect(tab.url()).toMatch(/^blob:/);
    expect(await tab.evaluate(() => { const img = document.querySelector('img'); return img ? [img.naturalWidth, img.naturalHeight] : null; })).toEqual([320, 180]);
    await tab.close();

    // And a video, which the tab plays from the same kind of URL.
    await startExport(page, { format: 'video', container: 'mp4', audio: 'none', range: 'composition' });
    await expect(rows.last()).toHaveAttribute('data-testid', 'export-job-succeeded', { timeout: 180_000 });
    const videoTab = page.context().waitForEvent('page');
    await rows.last().getByRole('button', { name: /^Open .*\.mp4$/ }).click();
    const vtab = await videoTab;
    await vtab.waitForLoadState();
    expect(vtab.url()).toMatch(/^blob:/);
    await expect.poll(() => vtab.evaluate(() => { const v = document.querySelector('video'); return v ? [v.videoWidth, v.videoHeight] : null; }), { timeout: 30_000 }).toEqual([320, 180]);
    await vtab.close();
  });

  test('a 300-frame 1080p PNG sequence as one ZIP: unzip opens it, every entry\'s CRC holds, in memory and streamed to a picked file [R7.4, R7.6]', async ({ page }) => {
    test.setTimeout(1_200_000);
    /**
     * The save picker cannot be driven by a test, so it is replaced by one that returns a real
     * file in the origin-private file system: the stream, `createWritable`, and the read-back
     * through `getFile()` are the browser's own.
     */
    await page.addInitScript(() => {
      (window as unknown as { showSaveFilePicker: unknown }).showSaveFilePicker = async (options: { suggestedName: string }) => {
        (window as unknown as { __mfPickedName: string }).__mfPickedName = options.suggestedName;
        const dir = await navigator.storage.getDirectory();
        return dir.getFileHandle(options.suggestedName, { create: true });
      };
    });
    await createProject(page);
    await compositionSettings(page, 'Composition 1', { width: 1920, height: 1080, frames: 300 });
    await addFromMenu(page, 'Rectangle');
    await page.getByRole('button', { name: 'Export media' }).click();

    // In memory, then saved: one file.
    await startExport(page, { format: 'sequence', packaging: 'zip', range: 'composition' });
    const zip = await saveOnly(page, 900_000);
    expect(zip.name).toBe(`sequence-${(await readDoc(page)).compositions[0]!.id}-0000-0299.zip`);
    const tool = unzipTool(zip.bytes);
    expect(tool.report).toContain('No errors detected in compressed data');
    expect(tool.files).toHaveLength(300);
    const png = decodePng(new Uint8Array(tool.files[299]!.bytes));
    expect([png.width, png.height]).toEqual([1920, 1080]);
    const read = await readZip(zipSourceFromBytes(new Uint8Array(zip.bytes)));
    expect(read.ok, String(read.error)).toBe(true);
    expect(read.entries.map((e) => e.name)).toEqual(tool.files.map((f) => f.name));

    // Streamed: written to the picked file as each frame finishes; the queue says where.
    await page.getByRole('combobox', { name: 'Packaging', exact: true }).selectOption('zip');
    await page.getByLabel(/Save to disk as it is written/).check();
    const cdp = await page.context().newCDPSession(page);
    const heap = async () => {
      const usage = (await cdp.send('Runtime.getHeapUsage')) as { usedSize: number; backingStorageSize?: number };
      return usage.usedSize + (usage.backingStorageSize ?? 0);
    };
    const baseline = await heap();
    let peak = baseline;
    const rows = queue(page).locator('[data-testid^="export-job-"]');
    const before = await rows.count();
    await page.getByRole('button', { name: 'Start export', exact: true }).click();
    // The picker runs before the job is queued: wait for the new row (see `startExport`).
    await expect(rows).toHaveCount(before + 1, { timeout: 30_000 });
    const deadline = Date.now() + 900_000;
    while ((await rows.last().getAttribute('data-testid')) !== 'export-job-succeeded') {
      expect(Date.now(), 'the streamed export finishes').toBeLessThan(deadline);
      expect(await rows.last().getAttribute('data-testid')).not.toBe('export-job-failed');
      peak = Math.max(peak, await heap());
      await observeFor(page, 250, 'heap sampling interval while the streamed export runs');
    }
    const picked = await page.evaluate(() => (window as unknown as { __mfPickedName: string }).__mfPickedName);
    await expect(rows.last().getByTestId('export-saved-to')).toHaveText(`Saved to “${picked}”`);
    await expect(rows.last().getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    const streamed = Buffer.from(await page.evaluate(async (name) => {
      const file = await (await (await navigator.storage.getDirectory()).getFileHandle(name)).getFile();
      const bytes = new Uint8Array(await file.arrayBuffer());
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    }, picked), 'base64');
    const streamedTool = unzipTool(streamed);
    expect(streamedTool.report).toContain('No errors detected in compressed data');
    expect(streamedTool.files.map((f) => f.name)).toEqual(tool.files.map((f) => f.name));
    // The same frames, byte for byte, whichever sink they went to.
    expect(streamedTool.files.every((f, i) => f.bytes.equals(tool.files[i]!.bytes))).toBe(true);
    console.log(`R7.6 heap during a streamed 300-frame 1080p ZIP: baseline ${(baseline / 1048576).toFixed(1)} MiB, peak ${(peak / 1048576).toFixed(1)} MiB, archive ${(streamed.length / 1048576).toFixed(1)} MiB`);
  });
});
