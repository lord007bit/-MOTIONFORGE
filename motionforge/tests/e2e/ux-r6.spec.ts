/**
 * R6 UX track (plan §6.2) for the surfaces R6 added or changed: the 3D media rows (models and
 * environment maps), the 3D viewport's outliner, gizmo controls and material texture slots, and the
 * scene panel's environment controls.
 *
 * Three parts, as `ux-r5.spec.ts`:
 *
 * 1. **Keyboard-only walkthrough** (asserting, runs everywhere). Files are chosen with
 *    `setInputFiles` (the OS file dialog is not part of the page); every R6 workflow after that is
 *    done with the keyboard alone. Each control is focused, checked to be in the tab order, and
 *    operated with Enter, Space or the arrow keys. The result is read back from the document.
 * 2. **axe scan** (asserting, runs everywhere) of three R6 states in the dark and light themes:
 *    no WCAG 2.2 A/AA violations.
 * 3. **Screenshots** at 1440, 1024 and 900 px wide, in both themes: a capture tool. Set
 *    `MF_CAPTURE_EVIDENCE=1` to write `docs/evidence/renovation/r6-ux/`.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { CAPTURE_EVIDENCE, evidencePath } from '../support/evidence-path.js';
import { encodePng } from '../golden/png.js';
import { settled } from '../support/conditions.js';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 300_000 });

const OUT = 'docs/evidence/renovation/r6-ux';
const CRATE = readFileSync('tests/fixtures/models/textured-crate.glb');
const STUDIO_HDR = readFileSync('tests/fixtures/environments/studio-small-03-256.hdr');
/** A 4×4 checker, built here so the file is verifiably valid. */
const CHECKER = (() => {
  const px = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < 16; i += 1) {
    const on = ((i % 4) + Math.floor(i / 4)) % 2 === 0;
    px.set(on ? [240, 240, 240, 255] : [30, 30, 30, 255], i * 4);
  }
  return encodePng(4, 4, px);
})();

type Vec3 = [number, number, number];
interface SceneObject { id: string; name: string; transform: { position: Vec3 }; material: { baseColorTextureId: string | null } }
interface SceneLayer { id: string; kind: string; scene?: { objects: SceneObject[]; environment?: { assetId: string; intensity: number; background: boolean } | null } }
interface Doc { assets?: { id: string; kind: string; name: string }[]; compositions: { layers: SceneLayer[] }[] }

const readDoc = (page: Page) => page.evaluate(() => (window as unknown as { __mfDocument: unknown }).__mfDocument) as Promise<Doc>;
const sceneLayer = async (page: Page) => (await readDoc(page)).compositions[0]!.layers.find((l) => l.kind === 'scene3d') ?? null;
const layersPanel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');
const media = (page: Page) => page.locator('section[aria-labelledby="media-panel-title"]');
const hierarchy = (page: Page) => page.locator('[aria-label="Scene hierarchy"]');

/** Focus a control and check it is reachable with Tab: in the tab order and enabled. */
async function focusTabbable(control: Locator): Promise<void> {
  await expect(control).toBeEnabled();
  expect(await control.evaluate((el) => (el as HTMLElement).tabIndex), 'in the tab order').toBeGreaterThanOrEqual(0);
  await control.focus();
  await expect(control).toBeFocused();
}

/** A 640×360 project with the crate, the studio map and a checker image imported. Nothing placed. */
async function setUp(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.waitForFunction(() => Boolean((window as unknown as { __mfDocument?: unknown }).__mfDocument), null, { timeout: 60_000 });
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: /^Composition settings — Composition 1$/ });
  await dialog.getByLabel('Width', { exact: true }).fill('640');
  await dialog.getByLabel('Height', { exact: true }).fill('360');
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Media', exact: true }).click();
  await page.getByTestId('import-model-input').setInputFiles({ name: 'textured-crate.glb', mimeType: 'model/gltf-binary', buffer: CRATE });
  await expect(page.getByText('Imported “textured-crate.glb”.')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('import-environment-input').setInputFiles({ name: 'studio.hdr', mimeType: 'image/vnd.radiance', buffer: STUDIO_HDR });
  await expect(page.getByText('Imported “studio.hdr”.')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('import-asset-input').setInputFiles({ name: 'checker.png', mimeType: 'image/png', buffer: CHECKER });
  await expect(page.getByTestId('media-summary')).toContainText('1 environment map', { timeout: 20_000 });
  await expect(media(page).getByText('checker.png')).toBeVisible({ timeout: 20_000 });
}

test('R6 keyboard-only walkthrough: place a model, light it, outliner, nudge gizmo, texture slot, environment controls', async ({ page }) => {
  await setUp(page);

  // Media: place the model (a new 3D layer, selected), then light that layer with the studio.
  await focusTabbable(media(page).getByRole('button', { name: 'Place textured-crate.glb in a 3D layer', exact: true }));
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await sceneLayer(page))?.scene?.objects.map((o) => o.name)).toEqual(['textured-crate']);
  await focusTabbable(media(page).getByRole('button', { name: 'Light the selected 3D layer with studio.hdr', exact: true }));
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await sceneLayer(page))?.scene?.environment).toMatchObject({ intensity: 1, background: false });

  // Scene panel: intensity with the arrow keys (one 0.05 step), background with Space.
  await page.getByRole('button', { name: 'Layers panel', exact: true }).focus();
  await page.keyboard.press('Enter');
  const intensity = page.getByTestId('scene3d-environment-intensity');
  await focusTabbable(intensity);
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await sceneLayer(page))?.scene?.environment?.intensity).toBeCloseTo(1.05, 5);
  await focusTabbable(page.getByTestId('scene3d-environment-background'));
  await page.keyboard.press(' ');
  await expect.poll(async () => (await sceneLayer(page))?.scene?.environment?.background).toBe(true);
  await expect(page.getByTestId('scene3d-environment-status')).toHaveText('Lit by studio.hdr.', { timeout: 30_000 });

  // The 3D viewport: select from the outliner, nudge with the gizmo buttons, switch gizmo mode.
  await focusTabbable(page.getByTestId('toggle-3d-viewport'));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('viewport-3d')).toBeVisible();
  const item = hierarchy(page).getByRole('button', { name: /textured-crate/ }).first();
  await focusTabbable(item);
  await page.keyboard.press('Enter');
  await expect(item).toHaveAttribute('aria-pressed', 'true');
  const x = async () => (await sceneLayer(page))!.scene!.objects[0]!.transform.position[0];
  const before = await x();
  await focusTabbable(page.getByRole('button', { name: 'translate X plus', exact: true }));
  await page.keyboard.press('Enter');
  await expect.poll(x).toBeGreaterThan(before);
  const rotate = page.getByRole('group', { name: 'Gizmo' }).getByRole('button', { name: 'rotate', exact: true });
  await focusTabbable(rotate);
  await page.keyboard.press('Enter');
  await expect(rotate).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('group', { name: 'rotate gizmo for textured-crate' })).toBeVisible();

  await expect(page.getByTestId('viewport-3d-model-info')).toContainText('Materials come from the file');

  // Material texture slot (primitives; a model's materials come from its file): add a box from the
  // toolbar, then pick the checker with the arrow keys.
  await focusTabbable(page.getByRole('button', { name: 'Add box', exact: true }));
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await sceneLayer(page))!.scene!.objects.length).toBe(2);
  const box = hierarchy(page).getByRole('button', { name: /box/i }).first();
  if ((await box.getAttribute('aria-pressed')) !== 'true') { await focusTabbable(box); await page.keyboard.press('Enter'); }
  await expect(box).toHaveAttribute('aria-pressed', 'true');
  const slot = page.getByRole('combobox', { name: 'Base colour texture', exact: true });
  await focusTabbable(slot);
  const checkerId = await slot.locator('option', { hasText: 'checker' }).getAttribute('value');
  expect(checkerId).toBeTruthy();
  const choose = async () => {
    for (let i = 0; i < 4 && (await slot.inputValue()) !== checkerId; i += 1) await page.keyboard.press('ArrowDown');
  };
  await choose();
  await expect.poll(async () => (await sceneLayer(page))!.scene!.objects[1]!.material.baseColorTextureId).toBe(checkerId);
  // A library image is declared in the project by the assignment (BUG-50), so it is packaged.
  expect((await readDoc(page)).assets?.find((a) => a.id === checkerId)).toMatchObject({ kind: 'image', name: 'checker.png' });
});

/**
 * Below the docking breakpoint the Layers panel and the inspector fold behind rail buttons; the
 * states open what they need from the keyboard, as in R5.
 */
async function openRail(page: Page, name: 'Media' | 'Layers panel', panel: Locator): Promise<void> {
  if (await panel.isVisible()) return;
  await page.getByRole('button', { name, exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(panel).toBeVisible();
}

/** The R6 states the axe scan and the screenshots cover, built once per page. */
async function r6States(page: Page): Promise<{ name: string; enter: () => Promise<void> }[]> {
  await setUp(page);
  await media(page).getByRole('button', { name: 'Place textured-crate.glb in a 3D layer', exact: true }).click();
  await expect.poll(async () => (await sceneLayer(page))?.scene?.objects.length).toBe(1);
  await media(page).getByRole('button', { name: 'Light the selected 3D layer with studio.hdr', exact: true }).click();
  await expect.poll(async () => (await sceneLayer(page))?.scene?.environment?.assetId).toBeTruthy();
  const viewport3d = page.getByTestId('viewport-3d');
  /** The viewport toggle is in the inspector, which folds behind a rail button below 1000 px. */
  const toggle3d = async () => {
    const toggle = page.getByTestId('toggle-3d-viewport');
    if (!(await toggle.isVisible())) {
      await page.getByRole('button', { name: 'Show inspector', exact: true }).focus();
      await page.keyboard.press('Enter');
    }
    await toggle.click();
    await page.keyboard.press('Escape');
  };
  const close3d = async () => {
    if (await viewport3d.isVisible()) await toggle3d();
    await expect(viewport3d).toBeHidden();
  };
  return [
    {
      name: 'media-3d-assets',
      enter: async () => {
        await page.keyboard.press('Escape');
        await close3d();
        await openRail(page, 'Media', media(page));
        await media(page).getByText('HDR environment · 256×128').scrollIntoViewIfNeeded();
        // Pointer off the rows: their actions fade in over 120 ms on hover, and a scan taken during
        // the fade measures a half-transparent button (seen once as contrast 1.14).
        await page.mouse.move(2, 2);
        await settled(page);
      },
    },
    {
      name: 'environment-controls',
      enter: async () => {
        await page.keyboard.press('Escape');
        await close3d();
        await openRail(page, 'Layers panel', layersPanel(page));
        await layersPanel(page).getByRole('row').first().click();
        // Below 1000 px the scene panel is in the inspector overlay; open it from the keyboard.
        const show = page.getByRole('button', { name: 'Show inspector', exact: true });
        if (await show.isVisible()) { await show.focus(); await page.keyboard.press('Enter'); }
        await expect(page.getByTestId('scene3d-environment-status')).toHaveText('Lit by studio.hdr.', { timeout: 30_000 });
        await page.getByTestId('scene3d-environment-status').scrollIntoViewIfNeeded();
      },
    },
    {
      name: 'viewport-3d-selection',
      enter: async () => {
        await page.keyboard.press('Escape');
        if (!(await viewport3d.isVisible())) await toggle3d();
        await expect(viewport3d).toBeVisible();
        if ((await sceneLayer(page))!.scene!.objects.length === 1) await page.getByRole('button', { name: 'Add box', exact: true }).click();
        await expect.poll(async () => (await sceneLayer(page))!.scene!.objects.length).toBe(2);
        // The box, so the material panel's texture slots are on screen (and scanned).
        const item = hierarchy(page).getByRole('button', { name: /box/i }).first();
        if ((await item.getAttribute('aria-pressed')) !== 'true') await item.click();
        await expect(page.getByTestId('viewport-3d-textures')).toBeVisible();
        await expect(page.getByTestId('viewport-3d-draw-state')).toHaveAttribute('data-state', 'drawn', { timeout: 120_000 });
      },
    },
  ];
}

const setTheme = async (page: Page, theme: 'dark' | 'light') => {
  const current = await page.locator('html').getAttribute('data-theme');
  if (current !== theme) await page.getByRole('button', { name: `Switch to ${theme} theme` }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
};

test('R6 surfaces pass an axe WCAG 2.2 AA scan in both themes', async ({ page }) => {
  const states = await r6States(page);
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
  writeFileSync(evidencePath(`${OUT}/axe-r6.json`), `${JSON.stringify(records, null, 2)}\n`);
  expect(records.filter((r) => r.violations.length > 0)).toEqual([]);
});

test.describe('R6 screenshots (capture tool)', () => {
  test.skip(!CAPTURE_EVIDENCE && process.env['CI'] !== 'true', 'capture tool: set MF_CAPTURE_EVIDENCE=1 to record the R6 UX evidence');

  test('R6 surfaces at 1440, 1024 and 900 px, dark and light', async ({ page }) => {
    test.setTimeout(600_000);
    const states = await r6States(page);
    for (const [width, height] of [[1440, 900], [1024, 768], [900, 760]] as const) {
      await page.setViewportSize({ width, height });
      for (const theme of ['dark', 'light'] as const) {
        await setTheme(page, theme);
        for (const state of states) {
          await state.enter();
          await settled(page);
          await page.screenshot({ path: evidencePath(`${OUT}/r6-${state.name}-${String(width)}-${theme}.jpg`), type: 'jpeg', quality: 72 });
        }
      }
    }
  });
});
