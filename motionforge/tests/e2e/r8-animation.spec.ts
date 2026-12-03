/**
 * R8.8 acceptance in the browser: a glTF clip chosen in the model inspector plays in the preview,
 * the preview is frame-accurate under scrubbing (a frame reached from either side is the same
 * picture), and the PNG sequence export matches the preview at three frames.
 *
 * `animated-rig.glb` (tools/make-model-fixtures.mjs): an orange skinned arm bending at its elbow
 * and a blue morph-target flag moving up, clip "Bend", 2 s. At 30 fps, frame 0 is the rest pose,
 * frame 30 is the full 90° bend (the arm's top half points left, the flag is 0.3 m higher), and
 * frame 15 is half way. Preview and export draw at different sizes, so the measures are size-free:
 * the centroid of the orange pixels (x, as a fraction of the width) and of the blue pixels (y, as a
 * fraction of the height).
 */
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { decodePng } from './png-decode.js';
import { waitForPresented } from '../support/preview-presented.js';
import { savedSequenceFrames, startExport } from './export-dialog.js';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });

const RIG = readFileSync('tests/fixtures/models/animated-rig.glb');

interface Measure { readonly armX: number; readonly flagY: number; readonly arm: number; readonly flag: number }
const LIN = Array.from({ length: 256 }, (_, v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });

/** Orange: red dominant over green, blue least (linear light). Blue: blue dominant. */
function measure(pixels: ArrayLike<number>, width: number, height: number): Measure {
  let arm = 0, armX = 0, flag = 0, flagY = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const r = LIN[pixels[i]!]!, g = LIN[pixels[i + 1]!]!, b = LIN[pixels[i + 2]!]!;
      if (r > 0.02 && r > g * 2 && b < g) { arm += 1; armX += x; }
      else if (b > 0.02 && b > r * 2 && b > g * 1.5) { flag += 1; flagY += y; }
    }
  }
  return { armX: arm ? armX / arm / width : -1, flagY: flag ? flagY / flag / height : -1, arm: arm / (width * height), flag: flag / (width * height) };
}

type SceneDoc = { compositions: { layers: { id: string; kind: string; scene?: { objects: { id: string; animation?: unknown }[] } }[] }[] };
const readDoc = (page: Page) => page.evaluate(() => (window as unknown as { __mfDocument: unknown }).__mfDocument) as Promise<SceneDoc>;

test('a glTF clip plays in the preview, scrubs frame-accurately, and the PNG export matches the preview at three frames [R8.8]', async ({ page }) => {
  test.setTimeout(720_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
  await page.keyboard.press('Control+k');
  const settings = page.getByRole('dialog', { name: /^Composition settings — Composition 1$/ });
  await settings.getByLabel('Width', { exact: true }).fill('320');
  await settings.getByLabel('Height', { exact: true }).fill('180');
  await settings.getByLabel('Duration (frames)', { exact: true }).fill('31');
  await settings.getByRole('button', { name: 'Apply' }).click();
  await expect(settings).toBeHidden();

  await page.getByRole('button', { name: 'Media', exact: true }).click();
  await page.getByTestId('import-model-input').setInputFiles({ name: 'animated-rig.glb', mimeType: 'model/gltf-binary', buffer: RIG });
  await expect(page.getByText('Imported “animated-rig.glb”.')).toBeVisible({ timeout: 20_000 });
  const media = page.locator('section[aria-labelledby="media-panel-title"]');
  await media.getByRole('button', { name: 'Place animated-rig.glb in a 3D layer' }).click();
  await expect.poll(async () => (await readDoc(page)).compositions[0]!.layers.filter((l) => l.kind === 'scene3d').length).toBe(1);
  const animationOf = async () => (await readDoc(page)).compositions[0]!.layers.find((l) => l.kind === 'scene3d')!.scene!.objects[0]!.animation ?? null;
  expect(await animationOf(), 'a placed model is drawn at rest until a clip is chosen').toBeNull();

  // Choose the clip in the model inspector, from the keyboard-operable select.
  await page.getByTestId('toggle-3d-viewport').click();
  await expect(page.getByTestId('viewport-3d-draw-state')).toHaveAttribute('data-state', 'drawn', { timeout: 120_000 });
  await page.locator('[aria-label="Scene hierarchy"]').getByRole('button', { name: /animated-rig/ }).first().click();
  const clip = page.getByRole('combobox', { name: 'Animation clip' });
  await expect(clip.locator('option')).toHaveText(['None (at rest)', 'Bend (2.00 s)', 'Wave (1.00 s)']);
  await clip.selectOption({ label: 'Bend (2.00 s)' });
  await expect.poll(animationOf).toEqual({ clip: 0, speed: 1, offsetFrames: 0, loop: true });
  await page.getByTestId('toggle-3d-viewport').click();

  const playhead = page.getByRole('slider', { name: 'Playhead position' }).first();
  const preview = page.locator('canvas[data-render-status]');
  const seek = async (frame: number) => {
    await playhead.focus();
    await page.keyboard.press('Home');
    for (let i = 0; i < frame; i += 1) await page.keyboard.press('ArrowRight');
    await expect(playhead).toHaveAttribute('aria-valuenow', String(frame));
  };
  const seekBack = async (from: number, to: number) => {
    for (let i = from; i > to; i -= 1) await page.keyboard.press('ArrowLeft');
    await expect(playhead).toHaveAttribute('aria-valuenow', String(to));
  };
  const read = () => page.evaluate(() => {
    const c = document.querySelector('canvas[data-render-status]') as HTMLCanvasElement;
    const scratch = document.createElement('canvas');
    scratch.width = c.width;
    scratch.height = c.height;
    const ctx = scratch.getContext('2d')!;
    ctx.drawImage(c, 0, 0);
    return { width: c.width, height: c.height, data: Array.from(ctx.getImageData(0, 0, c.width, c.height).data) };
  });
  const shownAt = async (frame: number): Promise<Measure> => {
    await expect(preview).toHaveAttribute('data-rendered-frame', String(frame), { timeout: 60_000 });
    await expect(preview).toHaveAttribute('data-render-status', 'ready', { timeout: 60_000 });
    await waitForPresented(page, async () => { const r = await read(); return String(r.data.reduce((a, v, i) => (a + v * (i % 97)) % 1_000_003, 0)); });
    const r = await read();
    return measure(r.data, r.width, r.height);
  };

  const shown: Record<number, Measure> = {};
  for (const f of [0, 15, 30]) {
    await seek(f);
    shown[f] = await shownAt(f);
    expect(shown[f]!.arm, `frame ${String(f)}: the arm is in the preview`).toBeGreaterThan(0.002);
    expect(shown[f]!.flag, `frame ${String(f)}: the flag is in the preview`).toBeGreaterThan(0.002);
  }
  const s0 = shown[0]!, s15 = shown[15]!, s30 = shown[30]!;
  // The bend swings the arm's top half left, and the flag rises (screen y grows downward).
  expect(s15.armX, JSON.stringify(shown)).toBeLessThan(s0.armX - 0.005);
  expect(s30.armX, JSON.stringify(shown)).toBeLessThan(s15.armX - 0.005);
  expect(s15.flagY, JSON.stringify(shown)).toBeLessThan(s0.flagY - 0.005);
  expect(s30.flagY, JSON.stringify(shown)).toBeLessThan(s15.flagY - 0.005);

  // Frame-accurate scrub: frame 15 reached backwards from 30 is the picture reached forwards.
  await seek(30);
  await seekBack(30, 15);
  expect(await shownAt(15), 'frame 15 reached from frame 30').toEqual(s15);

  // Export the sequence as a ZIP and compare its frames 0, 15 and 30 with the preview.
  await page.getByRole('button', { name: 'Export media' }).click();
  await startExport(page, { format: 'sequence', packaging: 'zip' });
  const queue = page.getByTestId('export-queue');
  await expect(queue.getByText('Done', { exact: false })).toBeVisible({ timeout: 300_000 });
  expect(await queue.innerText()).not.toContain('not drawn');
  const files = await savedSequenceFrames(page, queue, 31, 'zip');
  expect(files).toHaveLength(31);
  for (const f of [0, 15, 30]) {
    const png = decodePng(files[f]!.bytes);
    const exported = measure(png.pixels, png.width, png.height);
    const p = shown[f]!;
    const detail = `frame ${String(f)}: export ${JSON.stringify(exported)} vs preview ${JSON.stringify(p)}`;
    expect(Math.abs(exported.armX - p.armX), detail).toBeLessThan(0.02);
    expect(Math.abs(exported.flagY - p.flagY), detail).toBeLessThan(0.02);
    expect(exported.arm / p.arm, detail).toBeGreaterThan(0.8);
    expect(exported.arm / p.arm, detail).toBeLessThan(1.25);
  }
});
