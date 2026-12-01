/**
 * R4 UX evidence capture: the timeline and animation states R4 added, for the stage report
 * (`docs/renovation/R4_RESULTS.md`).
 *
 * A **capture tool** like `ux-r3.spec.ts`: it asserts only what is needed to be sure each picture
 * shows the state it is named after. In CI (`CI=true`) `evidencePath` writes to the untracked
 * `test-results/evidence/…`, uploaded as the `playwright-results` artifact. Locally:
 *
 *   MF_CAPTURE_EVIDENCE=1 corepack pnpm exec playwright test --config playwright.config.ts ux-r4.spec.ts
 *
 * Output: `docs/evidence/renovation/r4-ux/r4-*.jpg`.
 */
import { expect, test, type Page } from '@playwright/test';
import { CAPTURE_EVIDENCE, evidencePath } from '../support/evidence-path.js';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });
test.skip(!CAPTURE_EVIDENCE && process.env['CI'] !== 'true', 'capture tool: set MF_CAPTURE_EVIDENCE=1 to record the R4 UX evidence');

const OUT = 'docs/evidence/renovation/r4-ux';
const shot = (page: Page, name: string) => page.screenshot({ path: evidencePath(`${OUT}/${name}.jpg`), type: 'jpeg', quality: 80 });
const ruler = (page: Page) => page.getByRole('slider', { name: 'Playhead position' });

async function setPlayhead(page: Page, frame: number): Promise<void> {
  await ruler(page).focus();
  await page.keyboard.press('Home');
  for (let i = 0; i < Math.floor(frame / 10); i += 1) await page.keyboard.press('Shift+ArrowRight');
  for (let i = 0; i < frame % 10; i += 1) await page.keyboard.press('ArrowRight');
  await expect(ruler(page)).toHaveAttribute('aria-valuenow', String(frame));
}

/** A solid with X keyed 0 → 20, Y keyed at 10, a work area 10–59 and two markers. */
async function animatedSolid(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.waitForFunction(() => Boolean((window as unknown as { __mfDocument?: unknown }).__mfDocument));
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Solid', exact: true }).click();
  await page.getByRole('grid', { name: 'Composition layers' }).getByRole('row').first().click();
  await page.getByRole('button', { name: 'Set Position X keyframe at frame 0', exact: true }).click();
  await setPlayhead(page, 10);
  await page.getByRole('button', { name: 'Set Position Y keyframe at frame 10', exact: true }).click();
  await setPlayhead(page, 20);
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  await x.fill(String(Number(await x.inputValue()) + 300));
  await x.press('Enter');
  const tl = page.getByTestId('timeline');
  await setPlayhead(page, 10);
  await tl.focus(); await page.keyboard.press('b'); await page.keyboard.press('m');
  await setPlayhead(page, 59);
  await tl.focus(); await page.keyboard.press('n'); await page.keyboard.press('m');
  await expect(page.getByTestId('timeline-marker')).toHaveCount(2);
}

test('R4 timeline and animation states', async ({ page }) => {
  test.setTimeout(180_000);
  await animatedSolid(page);
  const timeline = page.getByTestId('timeline');

  // R4.2: the property tree, every registry property keyable.
  await shot(page, 'r4-inspector-property-tree');

  // R4.7: an eased segment in the value graph, the picker showing it, then the speed view.
  const graph = page.getByTestId('graph-editor');
  await graph.locator('[data-testid="graph-key"][data-key-id$="::transform.x::0"]').click();
  await graph.getByRole('combobox', { name: 'Easing for selected keys' }).selectOption({ label: 'Overshoot' });
  await graph.getByRole('button', { name: 'Frame selected', exact: true }).click();
  await shot(page, 'r4-graph-easing-overshoot');
  await graph.getByRole('button', { name: 'Speed', exact: true }).click();
  await expect(graph.getByTestId('graph-svg')).toHaveAccessibleName('Speed graph');
  await shot(page, 'r4-graph-speed-view');
  await graph.getByRole('button', { name: 'Value', exact: true }).click();

  // R4.6 / R4.5 / R4.4: timeline with the graph closed — property rows, keys on two tracks
  // selected, work area band, markers, transport, layer bar.
  await page.locator('body').click({ position: { x: 5, y: 500 } });
  await page.keyboard.press('Control+4');
  await expect(page.locator('[data-graph="closed"]')).toHaveCount(1);
  await timeline.getByRole('button', { name: /^Expand / }).first().click();
  await timeline.getByRole('button', { name: /^Keyframe Position X frame 20 value/ }).focus();
  await page.keyboard.press('Enter');
  await timeline.getByRole('button', { name: /^Keyframe Position Y frame 10 value/ }).focus();
  await page.keyboard.press('Shift+Enter');
  await expect(timeline.locator('[data-selected="true"][data-interpolation]')).toHaveCount(2);
  await shot(page, 'r4-timeline-multitrack-workarea-markers');

  // R4.5: export range from the work area.
  await page.getByRole('button', { name: 'Export media' }).click();
  await expect(page.getByRole('combobox', { name: 'Export frames' })).toBeVisible();
  await shot(page, 'r4-export-work-area-range');

  // UX track: the command palette with the keyboard map.
  await page.locator('body').click({ position: { x: 5, y: 500 } });
  await page.keyboard.press('F1');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox', { name: 'Search commands and shortcuts' }).fill('key');
  await expect(palette.getByRole('region', { name: 'Keyboard map' })).toBeVisible();
  await shot(page, 'r4-command-palette-keyboard-map');
  await page.keyboard.press('Escape');

  // Light theme: the timeline strip and transport.
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await shot(page, 'r4-light-timeline');
});
