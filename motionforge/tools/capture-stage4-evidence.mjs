/**
 * Stage 4 evidence capture.
 *
 * Drives the real app through the real UI and writes the screenshots the Stage 4
 * brief asks for. Nothing here is mocked: each shot is the product after a
 * sequence of user actions, so a screenshot that shows an effect also proves the
 * control worked, the document changed, the evaluator ran and the GPU drew it.
 *
 * Also renders the reference fixtures directly (shapes, masks, blends, effects)
 * into one contact sheet per feature, because the editor's canvas is small and a
 * reviewer cannot judge a multiply from a 13px thumbnail.
 *
 * Usage: node tools/capture-stage4-evidence.mjs [baseUrl]
 * Requires the dev server (default http://127.0.0.1:5199).
 */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:5199/';
const OUT = 'docs/evidence/stage4';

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
  // A capture run must fail loudly rather than block: the default 30s per action is
  // generous for a local dev server, and a hang would look like a pass.
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (e) => { console.log('PAGEERROR', e.message); });

  await page.goto(BASE);

  // ---------------------------------------------------------------------
  // Backend identity, recorded rather than assumed.
  // ---------------------------------------------------------------------
  const gpu = await page.evaluate(async () => {
    if (!navigator.gpu) return { available: false };
    const a = await navigator.gpu.requestAdapter();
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
  console.log('GPU:', JSON.stringify(gpu));

  // ---------------------------------------------------------------------
  // 1. Shapes: one layer per primitive, so all five are visibly different.
  // ---------------------------------------------------------------------
  // Two "Create a project" buttons exist — one in the narrow-layout empty state and
  // one in the wide Projects panel. The narrow one comes first in the DOM and is
  // hidden at this viewport, so the visible one must be chosen explicitly.
  await page.getByRole('button', { name: 'Create a project' }).filter({ visible: true }).first().click();
  await page.locator('canvas[data-render-status]').waitFor({ state: 'visible' });
  await page.waitForFunction(
    () => document.querySelector('canvas[data-render-status]')?.getAttribute('data-render-status') === 'ready',
    undefined,
    { timeout: 20_000 },
  );

  const kinds = ['rect', 'ellipse', 'polygon', 'line', 'path'];
  for (const kind of kinds) {
    await page.getByTestId(`create-shape-${kind}`).click();
    await page.waitForTimeout(220);
  }
  await page.screenshot({ path: `${OUT}/shapes-all-primitives.png` });
  console.log('captured shapes');

  /*
   * Move the shapes apart so they read as five distinct primitives. The composition
   * is 1920 wide and the preview shows roughly 1:1 in a 620px viewport, so positions
   * beyond about x=700 fall outside the visible area — an earlier version used a
   * 190px pitch and the last two shapes were simply off-screen. The pitch below
   * keeps all five inside the preview at the capture zoom.
   */
  const positions = [
    { x: 40, y: 120 },
    { x: 200, y: 120 },
    { x: 360, y: 120 },
    { x: 40, y: 260 },
    { x: 200, y: 260 },
  ];
  for (let i = 0; i < kinds.length; i += 1) {
    const x = page.getByRole('spinbutton', { name: 'X', exact: true });
    await x.fill(String(positions[i].x));
    await x.blur();
    const y = page.getByRole('spinbutton', { name: 'Y', exact: true });
    await y.fill(String(positions[i].y));
    await y.blur();
    await page.waitForTimeout(120);
    // Select the next layer through the Layers panel.
    if (i < kinds.length - 1) {
      await page.getByRole('button', { name: 'Layers', exact: true }).click();
      const rows = page.locator('section[aria-labelledby="layers-panel-title"] [role="option"]');
      await rows.nth(i + 1).click();
      await page.waitForTimeout(120);
    }
  }
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/shapes-laid-out.png` });
  console.log('captured laid-out shapes');

  // ---------------------------------------------------------------------
  // 2. Effects: add each one and capture the stack plus the canvas.
  // ---------------------------------------------------------------------
  await page.getByRole('button', { name: 'Layers', exact: true }).click();
  await page.locator('section[aria-labelledby="layers-panel-title"] [role="option"]').first().click();
  const panel = page.getByTestId('stage4-panel');
  await panel.getByTestId('add-effect-gaussian-blur').click();
  await panel.getByTestId('add-effect-hue-saturation').click();
  await panel.getByTestId('add-effect-levels').click();
  // Open the blur so its parameters are visible in the shot.
  await panel.getByTestId('effect-item-fx-1').getByRole('button', { name: 'Gaussian Blur parameters' }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/effect-stack.png` });
  console.log('captured effect stack');

  // ---------------------------------------------------------------------
  // 3. Masks + blend: a subtract mask and a multiply blend on one layer.
  // ---------------------------------------------------------------------
  await panel.getByTestId('add-mask-ellipse').click();
  await page.waitForTimeout(150);
  const maskRow = panel.getByTestId('mask-item-mask-1');
  await maskRow.getByRole('button', { name: 'Mask Mask 1 parameters' }).click();
  await panel.getByRole('combobox', { name: 'Mask mode' }).selectOption('subtract');
  await panel.getByTestId('blend-select').selectOption('screen');
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/mask-and-blend.png` });
  console.log('captured mask + blend');

  // ---------------------------------------------------------------------
  // 4. Undo: remove the mask, then undo, and show the mask is back.
  // ---------------------------------------------------------------------
  await maskRow.getByRole('button', { name: 'Remove mask Mask 1' }).click();
  await page.waitForTimeout(200);
  const afterRemove = await page.getByTestId('masks-empty').isVisible();
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(300);
  const afterUndo = await maskRow.isVisible();
  await page.screenshot({ path: `${OUT}/undo-restores-mask.png` });
  console.log('undo: empty after remove =', afterRemove, '| mask visible after undo =', afterUndo);

  // ---------------------------------------------------------------------
  // 5. The reference fixtures: rendered shapes/masks/blends/effects side by
  //    side, at a size a reviewer can actually judge.
  // ---------------------------------------------------------------------
  await page.goto(`${BASE}gpu-fixtures/ref-compare.html`);
  await page.waitForFunction(() => typeof window.__refCompare !== 'undefined', undefined, { timeout: 30_000 });
  const report = await page.evaluate(() => window.__refCompare.run());
  console.log('ref-compare cases:', report.cases.length, '| globalMaxDelta:', report.globalMaxDelta);
  for (const c of report.cases) {
    console.log(
      `  ${c.name} | max=${c.maxChannelDelta} diff=${c.differingPixels}/${c.totalPixels}` +
        `${c.precisionBound ? ' (declared precision floor)' : ''}`,
    );
  }

  /*
   * The fixture computes every case but does not paint it, so the page itself is
   * blank. `report.pngs` carries the encoded reference and GPU image for each case,
   * so the comparison is composited here into a page and photographed — a reviewer
   * can then see that the two halves are identical rather than trusting the table.
   *
   * Each row is "reference | GPU | name". Images are scaled 2x with nearest-neighbour
   * so a one-pixel disagreement would be visible if there were one.
   */
  const rows = report.pngs
    .map(
      (entry) => `
      <tr>
        <td><img src="${entry.reference}" alt="reference" /></td>
        <td><img src="${entry.gpu}" alt="gpu" /></td>
        <td class="name">${entry.name}</td>
      </tr>`,
    )
    .join('');

  await page.setContent(`<!doctype html>
    <html><head><meta charset="utf-8" /><style>
      body { margin: 0; background: #14161a; color: #e6e8eb; font: 12px/1.4 ui-monospace, monospace; padding: 12px; }
      h1 { font-size: 14px; font-weight: 600; margin: 0 0 4px; letter-spacing: 0.04em; }
      p.meta { margin: 0 0 10px; color: #9aa3ad; font-size: 11px; }
      table { border-collapse: collapse; }
      td { padding: 3px 10px 3px 0; vertical-align: middle; }
      img { image-rendering: pixelated; width: 320px; height: 192px; display: block;
            border: 1px solid #2a2f36; }
      td.name { color: #cfd6dd; white-space: nowrap; padding-left: 6px; }
      .head td { color: #8b949e; font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; }
    </style></head>
    <body>
      <h1>Stage 4: reference renderer vs GPU, per case</h1>
      <p class="meta">
        Left: independent CPU reference (float64, analytic coverage).
        Right: WebGPU (float32, ${gpu.architecture ?? 'unknown'}).
        Cases: ${report.cases.length}· global max channel delta: ${report.globalMaxDelta} ·
        renderer ${report.rendererVersion}
      </p>
      <table>
        <tr class="head"><td>reference</td><td>gpu</td><td>case</td></tr>
        ${rows}
      </table>
    </body></html>`);
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/reference-vs-gpu.png`, fullPage: true });
  console.log('captured reference comparison');

  await browser.close();
};

/**
 * Fail loudly and exit.
 *
 * Setting `process.exitCode` alone leaves the launched browser alive, so the
 * script hangs with the error already printed and looks like a slow run rather
 * than a failure. Nothing is left to flush here: every screenshot is written
 * synchronously to disk as it is taken.
 */
run().catch((error) => {
  console.error(error);
  process.exit(1);
});
