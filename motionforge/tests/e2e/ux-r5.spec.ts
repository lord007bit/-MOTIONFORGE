/**
 * R5 UX track (plan §6.2) for the surfaces R5 added or changed: the effect stack and presets, track
 * mattes in the inspector and the layer row, and the graph editor's stopwatch and *View on canvas*.
 *
 * Three parts:
 *
 * 1. **Keyboard-only walkthrough** (asserting, runs everywhere). Layers are set up with the mouse;
 *    every R5 workflow is then done with the keyboard alone. Each control is focused, checked to be
 *    in the tab order (not `tabindex=-1`, not disabled), and operated with Enter, Space, the arrow
 *    keys or Shift+F10. The result is read back from the canonical document.
 * 2. **axe scan** (asserting, runs everywhere) of the same states in the dark and light themes:
 *    no WCAG 2.2 A/AA violations.
 * 3. **Screenshots** at 1440, 1024 and 900 px wide, in both themes. This is a capture tool, like
 *    `ux-r4.spec.ts`: set `MF_CAPTURE_EVIDENCE=1` to write `docs/evidence/renovation/r5-ux/`.
 *    In CI the files go to the uploaded `test-results/evidence/…`.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { CAPTURE_EVIDENCE, evidencePath } from '../support/evidence-path.js';
import { settled } from '../support/conditions.js';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 240_000 });

const OUT = 'docs/evidence/renovation/r5-ux';

interface DocLayer {
  id: string;
  name: string;
  matte?: { layerId: string; mode: string };
  effects?: { type: string; enabled: boolean }[];
}
interface DocTrack { layerId: string; property: string }
interface Doc { compositions: { layers: DocLayer[]; typedTracks?: DocTrack[] }[]; graphs?: { outputNodeId: string; nodes: { id: string; type: string }[] }[] }

const readDoc = (page: Page) => page.evaluate(() => (window as unknown as { __mfDocument: unknown }).__mfDocument) as Promise<Doc>;
const layerNamed = async (page: Page, name: string) => (await readDoc(page)).compositions[0]!.layers.find((l) => l.name === name)!;
const layersPanel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');
const rowFor = (page: Page, name: string) => layersPanel(page).getByRole('row', { name: new RegExp(`${name}(?!\\d)`) });
const effectsPanel = (page: Page) => page.getByTestId('effects-panel');
const nodeInspector = (page: Page) => page.locator('aside[aria-label="Node inspector"]');

async function addSolid(page: Page): Promise<string> {
  const before = new Set((await readDoc(page)).compositions[0]!.layers.map((l) => l.id));
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Solid', exact: true }).click();
  await expect(layersPanel(page).getByRole('row')).toHaveCount(before.size + 1);
  return (await readDoc(page)).compositions[0]!.layers.find((l) => !before.has(l.id))!.name;
}

/** Two solids ("matte" over "subject"), a 640×360 composition. Nothing is selected. */
async function setUp(page: Page): Promise<{ subject: string; matte: string }> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.waitForFunction(() => Boolean((window as unknown as { __mfDocument?: unknown }).__mfDocument));
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: /^Composition settings — Composition 1$/ });
  await dialog.getByLabel('Width', { exact: true }).fill('640');
  await dialog.getByLabel('Height', { exact: true }).fill('360');
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(dialog).toBeHidden();
  const subject = await addSolid(page);
  const matte = await addSolid(page);
  return { subject, matte };
}

/** Focus a control and check it is reachable with Tab: in the tab order and enabled. */
async function focusTabbable(control: Locator): Promise<void> {
  await expect(control).toBeEnabled();
  expect(await control.evaluate((el) => (el as HTMLElement).tabIndex), 'in the tab order').toBeGreaterThanOrEqual(0);
  await control.focus();
  await expect(control).toBeFocused();
}

/** A solid → output graph on a new layer, wired with the mouse; the solid node selected. */
async function addGraphLayer(page: Page): Promise<string> {
  const name = await addSolid(page);
  await rowFor(page, name).click();
  await page.getByRole('button', { name: 'Add node graph' }).click();
  const canvas = page.getByRole('application', { name: /Node graph canvas/ });
  const add = async (type: string, fx: number) => {
    const box = (await canvas.boundingBox())!;
    await page.mouse.dblclick(box.x + Math.round(box.width * fx), box.y + Math.round(box.height * 0.35));
    const d = page.getByRole('dialog', { name: 'Add a node' });
    await d.getByRole('textbox', { name: 'Search nodes' }).fill(type.split('.')[1]!);
    await d.locator(`[data-node-type="${type}"]`).click();
    await expect(d).toHaveCount(0);
  };
  await add('source.solid', 0.3);
  await add('output.result', 0.55);
  const out = (await page.locator('[data-node-id] [data-port="out"][data-direction="out"]').first().boundingBox())!;
  const into = (await page.locator('[data-node-id] [data-port="in"][data-direction="in"]').first().boundingBox())!;
  await page.mouse.move(out.x + out.width / 2, out.y + out.height / 2);
  await page.mouse.down();
  await page.mouse.move(into.x + into.width / 2, into.y + into.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.locator('[data-node-id]').nth(1).click({ position: { x: 60, y: 8 }, button: 'right' });
  await page.getByRole('menuitem', { name: 'Use as graph output' }).click();
  return name;
}

test('R5 keyboard-only walkthrough: effect stack, presets (stack and per effect), mattes, graph stopwatch, View on canvas', async ({ page }) => {
  const { subject, matte } = await setUp(page);
  await rowFor(page, subject).click();
  const panel = effectsPanel(page);
  const id = (await layerNamed(page, subject)).id;
  await expect(panel).toHaveAttribute('data-layer-id', id);
  const types = async () => (await layerNamed(page, subject)).effects?.map((e) => e.type) ?? [];

  // Add an effect, then a preset (Enter and Space both activate).
  await focusTabbable(panel.getByRole('button', { name: 'Add Glow effect', exact: true }));
  await page.keyboard.press('Enter');
  await expect.poll(types).toEqual(['glow']);
  await focusTabbable(panel.getByRole('button', { name: 'Add the Neon preset', exact: true }));
  await page.keyboard.press(' ');
  await expect.poll(types).toEqual(['glow', 'fill', 'glow']);

  // Reorder: Fill one step earlier.
  await focusTabbable(panel.getByRole('button', { name: 'Move Fill earlier in the stack', exact: true }));
  await page.keyboard.press('Enter');
  await expect.poll(types).toEqual(['fill', 'glow', 'glow']);

  // Enable / disable.
  await focusTabbable(panel.getByRole('button', { name: 'Disable Fill', exact: true }));
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await layerNamed(page, subject)).effects![0]!.enabled).toBe(false);
  await expect(panel.getByRole('button', { name: 'Enable Fill', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await layerNamed(page, subject)).effects![0]!.enabled).toBe(true);

  // A parameter body opens from the keyboard and its fields take typed values.
  await focusTabbable(panel.getByRole('button', { name: 'Fill parameters', exact: true }));
  await page.keyboard.press('Enter');
  await expect(panel.getByRole('button', { name: 'Fill parameters', exact: true })).toHaveAttribute('aria-expanded', 'true');
  // Presets per effect: a named button in the body; Enter applies it to that effect only.
  await focusTabbable(panel.getByRole('button', { name: 'Apply the Neon cyan preset to Fill', exact: true }));
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await layerNamed(page, subject)).effects![0]!.color).toEqual({ r: 0.1, g: 1, b: 0.85, a: 1 });

  // Track matte from the inspector: the layer select, then the mode, with the arrow keys.
  const matteId = (await layerNamed(page, matte)).id;
  await focusTabbable(panel.getByRole('combobox', { name: 'Track matte layer' }));
  for (let i = 0; i < 5 && (await layerNamed(page, subject)).matte?.layerId !== matteId; i += 1) await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await layerNamed(page, subject)).matte).toEqual({ layerId: matteId, mode: 'alpha' });
  await focusTabbable(panel.getByRole('combobox', { name: 'Track matte mode' }));
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await layerNamed(page, subject)).matte?.mode).toBe('alpha-inverted');

  // Track matte from the layer row: Shift+F10 opens the row menu, arrows move, Enter picks.
  await rowFor(page, subject).focus();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Layer actions' });
  await expect(menu).toBeVisible();
  for (let i = 0; i < 30; i += 1) {
    const text = await page.evaluate(() => document.activeElement?.textContent ?? '');
    if (text.includes('Luma inverted from')) break;
    await page.keyboard.press('ArrowDown');
  }
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await layerNamed(page, subject)).matte).toEqual({ layerId: matteId, mode: 'luma-inverted' });
  // The badge on the row is a button: Enter opens the matte-only menu; Escape closes it.
  await focusTabbable(page.getByTestId(`layer-matte-${id}`));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu', { name: 'Track matte' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: 'Track matte' })).toHaveCount(0);

  // Graph editor: Tab selects a node, the stopwatch keys its colour, View on canvas toggles.
  const graphLayer = await addGraphLayer(page);
  const canvas = page.getByRole('application', { name: /Node graph canvas/ });
  await canvas.focus();
  // Escape clears the selection (the output is selected after "Use as graph output", and Tab from
  // the last node leaves the canvas by design); Tab then selects the first node.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await expect(nodeInspector(page)).toContainText('Solid Colour');
  await focusTabbable(nodeInspector(page).getByRole('button', { name: 'Animate Colour', exact: true }));
  await page.keyboard.press('Enter');
  const graphId = (await layerNamed(page, graphLayer)).id;
  await expect.poll(async () => (await readDoc(page)).compositions[0]!.typedTracks?.some((t) => t.layerId === graphId && /^graph\..+\.color$/.test(t.property))).toBe(true);
  const view = nodeInspector(page).getByTestId('graph-view-on-canvas');
  await focusTabbable(view);
  await page.keyboard.press(' ');
  await expect(view).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Enter');
  await expect(view).toHaveAttribute('aria-pressed', 'false');
});

/**
 * Below the docking breakpoint the Layers panel and the inspector fold behind rail buttons (the
 * responsive layout, `layout-contracts.spec.ts`); open whichever a state needs.
 */
async function ensureLayers(page: Page): Promise<void> {
  if (await layersPanel(page).isVisible()) return;
  // From the keyboard: an open inspector overlay's scrim takes pointer events outside it.
  await page.getByRole('button', { name: 'Layers panel', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(layersPanel(page)).toBeVisible();
}
async function ensureInspector(page: Page): Promise<void> {
  const show = page.getByRole('button', { name: 'Show inspector', exact: true });
  // From the keyboard: the open Layers overlay's scrim takes pointer events outside it.
  if (await show.isVisible()) { await show.focus(); await page.keyboard.press('Enter'); }
  await expect(effectsPanel(page)).toBeVisible();
}

/** The R5 states the axe scan and the screenshots cover, built once per page. */
async function r5States(page: Page): Promise<{ name: string; enter: () => Promise<void> }[]> {
  const { subject, matte } = await setUp(page);
  await rowFor(page, subject).click();
  const panel = effectsPanel(page);
  await panel.getByTestId('add-preset-neon').click();
  await panel.getByTestId('add-effect-gradient-ramp').click();
  await panel.getByTestId('track-matte-layer').selectOption((await layerNamed(page, matte)).id);
  await panel.getByTestId('track-matte-mode').selectOption('luma');
  const graphLayer = await addGraphLayer(page);
  return [
    {
      name: 'effects-and-matte',
      enter: async () => {
        await page.keyboard.press('Escape');
        await ensureLayers(page);
        // The kind glyph, not the row centre: in the narrow overlay the centre is the matte badge.
        await rowFor(page, subject).locator('[class*="layerKindIcon"]').click();
        await ensureInspector(page);
        await expect(panel.getByTestId('track-matte-layer')).toBeVisible();
        await panel.getByTestId('track-matte-layer').scrollIntoViewIfNeeded();
      },
    },
    {
      name: 'effect-body-presets',
      enter: async () => {
        await page.keyboard.press('Escape');
        await ensureLayers(page);
        await rowFor(page, subject).locator('[class*="layerKindIcon"]').click();
        await ensureInspector(page);
        const toggle = panel.getByRole('button', { name: 'Fill parameters', exact: true });
        if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
        const presets = panel.getByRole('group', { name: 'Fill presets' });
        await expect(presets).toBeVisible();
        await presets.scrollIntoViewIfNeeded();
      },
    },
    {
      name: 'layer-row-matte-menu',
      enter: async () => {
        await ensureLayers(page);
        await rowFor(page, subject).click({ button: 'right' });
        await expect(page.getByRole('menu', { name: 'Layer actions' })).toBeVisible();
      },
    },
    {
      name: 'graph-stopwatch-view-on-canvas',
      enter: async () => {
        await page.keyboard.press('Escape');
        await ensureLayers(page);
        await rowFor(page, graphLayer).locator('[class*="layerKindIcon"]').click();
        // Narrow layouts: fold the Layers overlay away again, it covers the graph's first node.
        if ((page.viewportSize()?.width ?? 1440) < 1000) {
          await layersPanel(page).focus();
          await page.keyboard.press('Escape');
          if (await layersPanel(page).isVisible()) await page.mouse.click(820, 300); // the scrim
          await expect(layersPanel(page)).toBeHidden();
        }
        await page.locator('[data-node-id]').first().click({ position: { x: 60, y: 8 } });
        const view = nodeInspector(page).getByTestId('graph-view-on-canvas');
        if ((await view.getAttribute('aria-pressed')) !== 'true') await view.click();
        const stopwatch = nodeInspector(page).getByRole('button', { name: /^(Animate|Stop animating) Colour$/ });
        if ((await stopwatch.getAttribute('aria-label')) === 'Animate Colour') await stopwatch.click();
        await expect(view).toHaveAttribute('aria-pressed', 'true');
      },
    },
  ];
}

const setTheme = async (page: Page, theme: 'dark' | 'light') => {
  const current = await page.locator('html').getAttribute('data-theme');
  if (current !== theme) await page.getByRole('button', { name: `Switch to ${theme} theme` }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
};

test('R5 surfaces pass an axe WCAG 2.2 AA scan in both themes', async ({ page }) => {
  const states = await r5States(page);
  const records: { theme: string; state: string; violations: unknown[]; incomplete: number }[] = [];
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    for (const state of states) {
      await state.enter();
      const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
      records.push({
        theme,
        state: state.name,
        violations: result.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => ({ target: n.target, summary: n.failureSummary })) })),
        incomplete: result.incomplete.length,
      });
    }
  }
  writeFileSync(evidencePath(`${OUT}/axe-r5.json`), `${JSON.stringify(records, null, 2)}\n`);
  expect(records.filter((r) => r.violations.length > 0)).toEqual([]);
});

test.describe('R5 screenshots (capture tool)', () => {
  test.skip(!CAPTURE_EVIDENCE && process.env['CI'] !== 'true', 'capture tool: set MF_CAPTURE_EVIDENCE=1 to record the R5 UX evidence');

  test('R5 surfaces at 1440, 1024 and 900 px, dark and light', async ({ page }) => {
    const states = await r5States(page);
    for (const [width, height] of [[1440, 900], [1024, 768], [900, 760]] as const) {
      await page.setViewportSize({ width, height });
      for (const theme of ['dark', 'light'] as const) {
        await setTheme(page, theme);
        for (const state of states) {
          await state.enter();
          await settled(page);
          await page.screenshot({ path: evidencePath(`${OUT}/r5-${state.name}-${String(width)}-${theme}.jpg`), type: 'jpeg', quality: 72 });
        }
      }
    }
  });
});
