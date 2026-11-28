/**
 * Stage 6 evidence capture: the node graph editor, driven through the real UI.
 *
 * Every screenshot below is the product after a sequence of user actions against a
 * production build — no mocks, no injected state. A shot that shows a connected graph
 * with live previews therefore proves the whole chain: the create menu wrote document
 * data, the compiler produced passes, the CPU executor produced pixels, and the preview
 * cache painted them with a revision that matched.
 *
 * Usage: node tools/capture-stage6-evidence.mjs [baseUrl]
 * Requires a preview server (default http://127.0.0.1:4173/) — see the report for the
 * exact command.
 */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:4173/';
const OUT = 'docs/evidence/stage6';

mkdirSync(OUT, { recursive: true });

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

const NODE_TYPE = {
  Solid: 'source.solid',
  Levels: 'colour.levels',
  Blur: 'filter.blur',
  Output: 'output.result',
  Over: 'composite.over',
  Gradient: 'source.gradient',
};

const browser = await chromium.launch({ args: GPU_ARGS });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });

const log = (...args) => console.log('[stage6]', ...args);

async function shot(name) {
  await page.screenshot({ path: `${OUT}/${name}.png` });
  log('wrote', `${OUT}/${name}.png`);
}

/** Create a project and one shape layer, the same path a user takes. */
async function setUp() {
  await page.goto(BASE);
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.locator('canvas[data-render-status]').waitFor({ state: 'attached' });
  await page.waitForFunction(() => document.querySelector('canvas[data-render-status]')?.getAttribute('data-render-status') === 'ready');
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByTestId('create-shape-rect').click();
  await page.getByRole('button', { name: 'Add node graph' }).click();
  await page.waitForTimeout(200);
}

/** Place a node on the grid via the toolbar's create menu. */
async function addNode(label) {
  await page.getByRole('button', { name: 'Add node' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a node' });
  await dialog.waitFor({ state: 'visible' });
  await dialog.locator(`[data-node-type="${NODE_TYPE[label] ?? label}"]`).click();
  await dialog.waitFor({ state: 'detached' });
}

/** Drag from one port dot to another. */
async function connect(fromSelector, toSelector, nthFrom = 0, nthTo = 0) {
  const from = await page.locator(fromSelector).nth(nthFrom).boundingBox();
  const to = await page.locator(toSelector).nth(nthTo).boundingBox();
  if (!from || !to) throw new Error('ports not laid out');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(150);
}

const OUT_PORT = '[data-node-id] [data-port="out"][data-direction="out"]';
const IN_PORT = '[data-node-id] [data-port="in"][data-direction="in"]';

await setUp();

/* ------------------------------------------------------------------ *
 * 1. The empty graph, and its honest diagnostics
 * ------------------------------------------------------------------ */
await shot('01-empty-graph');

/* ------------------------------------------------------------------ *
 * 2. A real chain: solid → levels → blur → output, connected by dragging
 * ------------------------------------------------------------------ */
await addNode('Solid');
await addNode('Levels');
await addNode('Blur');
await addNode('Output');

await connect(OUT_PORT, IN_PORT, 0, 0); // solid → levels
await connect(OUT_PORT, IN_PORT, 1, 1); // levels → blur
await connect(OUT_PORT, IN_PORT, 2, 2); // blur → output

// Nominate the output node so the chain is reachable and previews run.
await page.locator('[data-node-id]').nth(3).click({ position: { x: 60, y: 8 }, button: 'right' });
await page.getByRole('menuitem', { name: 'Use as graph output' }).click();
await page.waitForTimeout(900);

const state = await page.evaluate(() => {
  const graph = window.__mfDocument?.graphs?.[0];
  const previews = [...document.querySelectorAll('canvas')]
    .filter((c) => c.width > 8 && c.width < 400)
    .map((c) => {
      try {
        const ctx = c.getContext('2d');
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        let opaque = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i] > 0) opaque += 1;
        return { width: c.width, height: c.height, opaque };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  return {
    nodes: graph?.nodes?.length ?? 0,
    connections: graph?.connections?.length ?? 0,
    outputNodeId: graph?.outputNodeId ?? null,
    previews,
  };
});
log('graph state', JSON.stringify(state));

await shot('02-connected-chain');

/* ------------------------------------------------------------------ *
 * 2b. The same chain, composited into the viewport
 *
 * The editor previews prove a node computed something. This proves the
 * graph reached the frame: the layer's own rectangle is replaced by the
 * graph's full-frame output. Both are in the report because they answer
 * different questions, and a screenshot cannot show both at once.
 * ------------------------------------------------------------------ */
/**
 * Canvas-only, not the whole window.
 *
 * The full page at this point is byte-identical to shot 02 (same actions, same frame);
 * what the report needs is the viewport surface on its own, at the resolution a reader
 * can actually judge the graph's colour and coverage by.
 */
await page.locator('canvas[data-render-status]').first().screenshot({ path: `${OUT}/02b-chain-in-viewport.png` });
log('wrote', `${OUT}/02b-chain-in-viewport.png`);

/* ------------------------------------------------------------------ *
 * 3. Selection and the parameter inspector
 * ------------------------------------------------------------------ */
await page.locator('[data-node-id]').nth(1).click({ position: { x: 60, y: 8 } });
await page.waitForTimeout(250);
await shot('03-node-selected-parameters');

/* ------------------------------------------------------------------ *
 * 4. Diagnostics: a node that cannot render
 * ------------------------------------------------------------------ */
await addNode('Gradient');
await page.getByRole('application', { name: /Node graph canvas/ }).press('Escape');
await page.waitForTimeout(300);
await shot('04-diagnostics-unconnected-node');

/* ------------------------------------------------------------------ *
 * 5. Undo: one gesture, one entry
 *
 * Run **before** the layout steps on purpose. Auto layout is itself an undoable
 * gesture, so undoing after it correctly restores the *layout*, not the node — which
 * is what the first version of this script measured and misread as "undo did nothing".
 * ------------------------------------------------------------------ */
const beforeUndo = await page.evaluate(() => window.__mfDocument?.graphs?.[0]?.nodes?.length ?? 0);
await page.getByRole('application', { name: /Node graph canvas/ }).press('Control+z');
await page.waitForTimeout(300);
const afterUndo = await page.evaluate(() => window.__mfDocument?.graphs?.[0]?.nodes?.length ?? 0);
log('undo nodes', beforeUndo, '→', afterUndo);
if (afterUndo !== beforeUndo - 1) throw new Error(`undo did not remove the last node (${beforeUndo} → ${afterUndo})`);
await shot('05-after-undo');

// Redo puts it back, so the shots below show the full graph.
await page.getByRole('application', { name: /Node graph canvas/ }).press('Control+Shift+z');
await page.waitForTimeout(300);
const afterRedo = await page.evaluate(() => window.__mfDocument?.graphs?.[0]?.nodes?.length ?? 0);
log('redo nodes', afterUndo, '→', afterRedo);
if (afterRedo !== beforeUndo) throw new Error('redo did not restore the node');

/* ------------------------------------------------------------------ *
 * 6. Auto layout: the same document, tidied
 * ------------------------------------------------------------------ */
const canvasBox = await page.getByRole('application', { name: /Node graph canvas/ }).boundingBox();
await page.mouse.click(canvasBox.x + canvasBox.width - 60, canvasBox.y + 24, { button: 'right' });
await page.getByRole('menuitem', { name: 'Auto layout' }).click();
await page.waitForTimeout(400);
await page.mouse.click(canvasBox.x + canvasBox.width - 60, canvasBox.y + 24, { button: 'right' });
await page.getByRole('menuitem', { name: 'Frame all nodes' }).click();
await page.waitForTimeout(400);
await shot('06-auto-layout');

/* ------------------------------------------------------------------ *
 * 7. A larger graph, with per-node previews
 * ------------------------------------------------------------------ */
for (let i = 0; i < 5; i += 1) await addNode('Solid');
await page.waitForTimeout(900);
const large = await page.evaluate(() => ({
  nodes: window.__mfDocument?.graphs?.[0]?.nodes?.length ?? 0,
  connections: window.__mfDocument?.graphs?.[0]?.connections?.length ?? 0,
}));
log('larger graph', JSON.stringify(large));
await shot('07-larger-graph-previews');

/* ------------------------------------------------------------------ *
 * 8. Save and reload — the graph is project data
 * ------------------------------------------------------------------ */
await page.getByRole('button', { name: 'Save project' }).click();
await page.getByText('Project saved.').waitFor({ timeout: 10_000 });
await page.reload();
await page.getByRole('option', { name: /Untitled Project/ }).first().click();
await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
await page.waitForTimeout(800);
const reloaded = await page.evaluate(() => ({
  nodes: window.__mfDocument?.graphs?.[0]?.nodes?.length ?? 0,
  connections: window.__mfDocument?.graphs?.[0]?.connections?.length ?? 0,
  attached: window.__mfDocument?.compositions?.[0]?.layers?.some((l) => typeof l.graphId === 'string') ?? false,
}));
log('after reload', JSON.stringify(reloaded));
await shot('08-after-save-reload');

await browser.close();
log('done');
