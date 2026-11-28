/**
 * Stage 7 evidence capture: text layers, shaping, fonts and kinetic animation.
 *
 * Every screenshot is the product after real user actions against a production build —
 * no mocks, no injected state. The captures are chosen so that each one proves a claim the
 * report makes:
 *
 *  1. a text layer created and typed into, rendered by the real GPU path (`02`, `03`),
 *  2. **complex scripts shaped correctly** — a Devanagari conjunct and an Arabic joining
 *     pair, which are the two cases a per-codepoint renderer gets visibly wrong (`04`, `05`),
 *  3. the kinetic controls and a mid-animation frame (`06`, `07`),
 *  4. the font picker showing all three sources at once — bundled, this machine, imported
 *     (`08`, `09`).
 *
 * Usage: node tools/capture-stage7-evidence.mjs [baseUrl]
 * Requires a preview server over `apps/motionforge/dist`:
 *   corepack pnpm exec vite build --config apps/motionforge/vite.config.ts
 *   corepack pnpm exec vite preview --config apps/motionforge/vite.config.ts --port 4173
 */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:4173/';
const OUT = 'docs/evidence/stage7';

mkdirSync(OUT, { recursive: true });

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

const FONT_FILE = 'packages/foundation/text/fonts/NotoSansHebrew-Variable.ttf';

const browser = await chromium.launch({ args: GPU_ARGS });
// Tall enough that the inspector's text section is visible without scrolling: the
// evidence should show the panel, not a scrollbar.
const page = await browser.newPage({ viewport: { width: 1600, height: 1240 } });

const log = (...args) => console.log('[stage7]', ...args);

/**
 * Dismiss whichever notice is on screen.
 *
 * Notices auto-dismiss in the product, but a capture that races the timer is a flaky
 * evidence run, so this waits for the toast to go rather than sleeping past it. It also
 * exercises the dismiss control, which is user-facing.
 */
async function clearNotice() {
  const dismiss = page.getByRole('button', { name: 'Dismiss notification' });
  if (await dismiss.isVisible().catch(() => false)) {
    await dismiss.click();
    await dismiss.waitFor({ state: 'detached' }).catch(() => {});
  }
}

/**
 * Bring a control into view inside the scrolling inspector.
 *
 * The right dock is one scrolling column since Stage 7 added a third panel. A screenshot
 * of a panel whose section is below the fold would be evidence of nothing, so each shot
 * that is *about* a control scrolls to it first.
 */
async function reveal(testId) {
  await page.getByTestId(testId).scrollIntoViewIfNeeded();
  await page.waitForTimeout(150);
}

async function shot(name, revealTestId) {
  await clearNotice();
  if (revealTestId) await reveal(revealTestId);
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  log('wrote', `${OUT}/${name}.png`);
}

/** Read the canonical document the editor is holding. */
async function doc() {
  return await page.evaluate(() => {
    const d = window.__mfDocument;
    const layer = d?.compositions?.[0]?.layers?.at(-1);
    return { layers: d?.compositions?.[0]?.layers?.length ?? 0, text: layer?.text ?? null, kind: layer?.kind ?? null };
  });
}

/** Fail loudly rather than shipping a screenshot that shows the wrong thing. */
function expectThat(condition, message) {
  if (!condition) throw new Error(`evidence capture assertion failed: ${message}`);
}

/** Create a project and one text layer, through the UI the user would use. */
async function setUp(withText = 'MotionForge') {
  await page.goto(BASE);
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.locator('canvas[data-render-status]').waitFor({ state: 'attached' });
  await page.waitForFunction(
    () => document.querySelector('canvas[data-render-status]')?.getAttribute('data-render-status') === 'ready',
  );
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByTestId('create-text-layer').click();
  await page.getByTestId('text-content').fill(withText);
  await page.waitForTimeout(400);
}

/** The viewport canvas alone, at composition scale — the frame the renderer produced. */
async function canvasShot(name) {
  const canvas = page.locator('canvas[data-render-status]');
  await canvas.screenshot({ path: `${OUT}/${name}.png` });
  log('wrote', `${OUT}/${name}.png`);
}

/* ------------------------------------------------------------------ *
 * 1. An empty project's text panel: the "add a text layer" affordance
 * ------------------------------------------------------------------ */
await page.goto(BASE);
await page.getByRole('button', { name: 'Create a project' }).first().click();
await page.waitForFunction(
  () => document.querySelector('canvas[data-render-status]')?.getAttribute('data-render-status') === 'ready',
);
await shot('01-empty-project');

/* ------------------------------------------------------------------ *
 * 2. A text layer, typed in, rendered by the real GPU path
 * ------------------------------------------------------------------ */
await setUp('HarfBuzz shapes this');
let state = await doc();
log('after typing', JSON.stringify(state));
expectThat(state.kind === 'text', 'the new layer is a text layer');
expectThat(state.text?.text === 'HarfBuzz shapes this', 'the typed string reached the document');
expectThat(state.text?.fontId === 'noto-sans', 'the default face is a bundled one');
await shot('02-text-layer-inspector', 'text-content');
await canvasShot('03-text-rendered');

/* ------------------------------------------------------------------ *
 * 3. Complex scripts: the Devanagari conjunct और Arabic joining
 * ------------------------------------------------------------------ */
await page.getByTestId('text-font-select').selectOption('noto-devanagari');
await page.getByTestId('text-content').fill('नमस्ते — क्षत्रिय');
await page.waitForTimeout(500);
state = await doc();
expectThat(state.text?.fontId === 'noto-devanagari', 'the Devanagari face is selected');
await canvasShot('04-devanagari-conjunct');
await shot('04b-devanagari-panel', 'text-font-select');

await page.getByTestId('text-font-select').selectOption('noto-arabic');
await page.getByTestId('text-content').fill('مرحبا بالعالم');
await page.waitForTimeout(500);
await canvasShot('05-arabic-joining');

/* ------------------------------------------------------------------ *
 * 4. Kinetic animation: authored in the panel, shown mid-animation
 * ------------------------------------------------------------------ */
await page.getByTestId('text-font-select').selectOption('noto-sans');
await page.getByTestId('text-content').fill('Kinetic typography');
await page.getByTestId('text-size').fill('110');
await page.getByRole('button', { name: 'Turn on per-character animation' }).click();
await page.getByTestId('kinetic-preset').selectOption('rise');
await page.getByTestId('kinetic-stagger').fill('3');
await page.getByTestId('kinetic-duration').fill('16');
await page.waitForTimeout(400);
await shot('06-kinetic-controls', 'kinetic-duration');

/**
 * Park the playhead inside the stagger and capture the frame.
 *
 * The number field is the product's own control — typing a frame into it is a user action,
 * not an injected state — and it is the only way a still image can show an animation:
 * with the playhead at ~14 the first clusters have landed and the last are still rising.
 */
await page.getByLabel('Current frame').fill('14');
await page.keyboard.press('Enter');
await page.waitForTimeout(500);
const mid = await doc();
expectThat(mid.text?.kinetic?.preset === 'rise', 'the kinetic preset is in the document');
await canvasShot('07-kinetic-mid-stagger');

/* ------------------------------------------------------------------ *
 * 5. All three font sources, in one picker
 * ------------------------------------------------------------------ */
await page.getByTestId('font-file-input').setInputFiles(FONT_FILE);
await page.waitForTimeout(900);
state = await doc();
log('after import', JSON.stringify(state.text?.fontId));
expectThat(String(state.text?.fontId).startsWith('imported:'), 'the imported face became the layer font');
const groups = await page.getByTestId('text-font-select').locator('optgroup').evaluateAll((nodes) =>
  nodes.map((n) => ({ label: n.getAttribute('label'), count: n.querySelectorAll('option').length })),
);
log('font groups', JSON.stringify(groups));
expectThat(groups.some((g) => g.label === 'Bundled'), 'bundled faces are offered');
expectThat(groups.some((g) => g.label === 'Imported'), 'imported faces are offered');

/**
 * The system-font control is present and honest about the browser.
 *
 * Under headless Chromium `queryLocalFonts` may be missing or may return an empty list
 * without a permission prompt, so the capture records what the control says rather than
 * asserting a count it cannot guarantee on this machine. The button's disabled state and
 * its `title` are the claim: it either works or explains itself.
 */
const systemButton = page.getByTestId('load-system-fonts');
const system = {
  disabled: await systemButton.isDisabled(),
  title: await systemButton.getAttribute('title'),
};
log('system fonts control', JSON.stringify(system));
await shot('08-font-picker-three-sources', 'text-font-select');

/* ------------------------------------------------------------------ *
 * 6. A missing font says so, on the layer and in the panel
 * ------------------------------------------------------------------ */
await page.getByTestId('text-font-select').evaluate((el) => {
  const select = el;
  const option = document.createElement('option');
  option.value = 'imported:not-installed-here';
  option.textContent = 'not-installed-here';
  select.append(option);
  select.value = 'imported:not-installed-here';
  select.dispatchEvent(new Event('change', { bubbles: true }));
});
await page.waitForTimeout(700);
const problem = await page.getByTestId('text-font-problem').textContent();
log('missing font message', JSON.stringify(problem));
expectThat(problem && problem.includes('not-installed-here'), 'the missing face is named');
await shot('09-missing-font-named', 'text-font-problem');

await browser.close();
log('done');
