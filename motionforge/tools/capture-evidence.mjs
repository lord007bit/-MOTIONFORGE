/**
 * Stage 3 evidence capture.
 *
 * Drives the running app and writes the screenshots the Stage 3 brief asks for:
 * timeline, graph editor, all three gizmos, and a failure diagnostic. Also pulls
 * the live GPU identity so the report can state exactly which backend produced
 * the pixels — SwiftShader is named as such wherever it appears, never presented
 * as a physical GPU.
 *
 * Usage: node tools/capture-evidence.mjs [baseUrl]
 * Requires the dev server (default http://127.0.0.1:5199).
 */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:5199/';
const OUT = 'docs/evidence/stage3';

mkdirSync(OUT, { recursive: true });

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

const run = async () => {
  const browser = await chromium.launch({ args: GPU_ARGS });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  await page.goto(BASE);

  // Real backend identity, recorded rather than assumed.
  const adapter = await page.evaluate(async () => {
    const gpu = navigator.gpu;
    if (!gpu) return { available: false };
    const a = await gpu.requestAdapter();
    if (!a) return { available: true, adapter: null };
    const info = a.info ?? {};
    return {
      available: true,
      vendor: info.vendor ?? 'unknown',
      architecture: info.architecture ?? 'unknown',
      device: info.device ?? 'unknown',
      description: info.description ?? 'unknown',
    };
  });
  console.log('adapter:', JSON.stringify(adapter));

  const ruler = page.getByRole('slider', { name: 'Playhead position' });
  const seek = async (frame) => {
    await ruler.focus();
    await page.keyboard.press('Home');
    for (let i = 0; i < frame; i += 1) await page.keyboard.press('ArrowRight');
  };

  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.getByRole('button', { name: 'Layers', exact: true }).click();
  for (let i = 0; i < 3; i += 1) await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.locator('section[aria-labelledby="layers-panel-title"]').getByRole('option').first().click();
  await page.locator('canvas[data-render-status]').waitFor();
  await page.waitForFunction(() => document.querySelector('canvas[data-render-status]')?.getAttribute('data-render-status') === 'ready', undefined, { timeout: 30000 });
  await page.keyboard.press('Escape');
  // Dismiss the notification so it does not cover the inspector.
  const dismiss = page.getByRole('button', { name: 'Dismiss notification' });
  if (await dismiss.count()) await dismiss.click();

  // Animate X and Rotation so the timeline and graph have curves to draw.
  const key = async (frame, label) => {
    await seek(frame);
    await page.getByRole('button', { name: new RegExp(`^(Set|Remove) ${label} keyframe at frame ${frame}$`) }).click();
  };
  await key(0, 'Position X');
  await key(60, 'Position X');
  await key(120, 'Position X');
  await key(0, 'Rotation');
  await key(90, 'Rotation');

  // Move the keys to distinct values so the curves are not flat.
  const edit = async (frame, label, value) => {
    await seek(frame);
    const field = page.getByRole('spinbutton', { name: label, exact: true });
    await field.fill(String(value));
    await field.blur();
    await page.waitForTimeout(60);
  };
  await edit(60, 'X', 900);
  await edit(120, 'X', 300);
  await edit(90, 'Rotation', 180);

  await seek(45);
  await page.screenshot({ path: `${OUT}/timeline-and-graph.png` });

  // Graph editor, isolated.
  const graph = page.getByTestId('graph-editor');
  await graph.scrollIntoViewIfNeeded();
  await graph.screenshot({ path: `${OUT}/graph-editor.png` });

  // Timeline, isolated.
  await page.getByTestId('timeline').screenshot({ path: `${OUT}/timeline.png` });

  // All three gizmos on a selected, animated layer.
  const art = await page.getByTestId('viewport-artboard').boundingBox();
  if (!art) throw new Error('artboard not found');
  const zoom = art.width / 1920;
  const frame = await page.evaluate(() => 45);
  void frame;

  for (const tool of ['Move', 'Scale', 'Rotate']) {
    await page.getByRole('button', { name: `${tool} tool` }).click();
    await page.waitForTimeout(80);
    await page.getByTestId('viewport-artboard').screenshot({ path: `${OUT}/gizmo-${tool.toLowerCase()}.png` });
  }

  // Undo evidence: one drag, one undo entry, back to the pre-drag reading.
  //
  // The grab point is the gizmo's own move handle, read from the overlay rather
  // than assumed. An earlier version of this script computed it from the
  // Inspector's X/Y and missed: the layer is rotated 90 degrees about its own
  // origin, so the solid occupies [x-100, x] x [y, y+100] — the handle is the
  // only honest source of where the layer actually is on screen.
  await page.getByRole('button', { name: 'Move tool' }).click();
  await page.waitForTimeout(120);
  const xField = page.getByRole('spinbutton', { name: 'X', exact: true });
  const before = await xField.inputValue();
  const handle = await page.getByTestId('gizmo-overlay').locator('[data-handle="move"]').evaluate((el) => ({
    cx: Number(el.getAttribute('cx')),
    cy: Number(el.getAttribute('cy')),
  }));
  const grabX = art.x + handle.cx * zoom;
  const grabY = art.y + handle.cy * zoom;
  await page.mouse.move(grabX, grabY);
  await page.mouse.down();
  await page.mouse.move(grabX + 40, grabY, { steps: 6 });
  await page.waitForTimeout(80);
  const ghost = await page.getByTestId('gizmo-ghost').count();
  if (ghost !== 1) throw new Error('dragging the move handle produced no preview ghost');
  await page.screenshot({ path: `${OUT}/gizmo-drag-preview.png` });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const after = await xField.inputValue();
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(150);
  const undone = await xField.inputValue();
  if (after === before) throw new Error(`gizmo move did not change X (stayed ${before}); the drag missed the handle`);
  if (undone !== before) throw new Error(`undo did not restore X: expected ${before}, got ${undone}`);
  console.log(`gizmo move: ${before} -> ${after} -> undo ${undone}  (one gesture = one undo entry)`);
  await page.keyboard.press('Control+Shift+z');
  await page.waitForTimeout(120);
  console.log(`redo: ${await xField.inputValue()}`);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(120);
  await page.screenshot({ path: `${OUT}/undo-evidence.png` });

  // Failure diagnostic: the app with WebGPU disabled must state the reason
  // rather than draw an imitation.
  const degradedBrowser = await chromium.launch({ args: ['--disable-features=Vulkan', '--no-sandbox'] });
  const degraded = await degradedBrowser.newPage({ viewport: { width: 1200, height: 800 } });
  await degraded.goto(BASE);
  await degraded.getByRole('button', { name: 'Create a project' }).first().click();
  await degraded.waitForTimeout(1500);
  await degraded.screenshot({ path: `${OUT}/failure-diagnostic.png` });
  await degradedBrowser.close();

  console.log('evidence written to', OUT);
  await browser.close();
};

void run();
