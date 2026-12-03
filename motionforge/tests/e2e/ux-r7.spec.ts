/**
 * R7 UX track (plan §6.2) for the surfaces R7 added or changed: the redesigned export dialog
 * (format, container, codec, audio, range, size, presets, the capability notes), the queue's job
 * states and save actions, and the Audio panel's per-composition view.
 *
 * Three parts, as `ux-r6.spec.ts`:
 *
 * 1. **Keyboard-only walkthrough** (asserting, runs everywhere): choose a format, set a still frame,
 *    start the export and save the file, with the keyboard alone. Each control is focused, checked
 *    to be in the tab order, and operated with the arrow keys, typing, Enter or Space.
 * 2. **axe scan** (asserting, runs everywhere) of three R7 states in the dark and light themes:
 *    no WCAG 2.2 A/AA violations.
 * 3. **Screenshots** at 1440, 1024 and 900 px wide, in both themes: a capture tool. Set
 *    `MF_CAPTURE_EVIDENCE=1` to write `docs/evidence/renovation/r7-ux/`.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { CAPTURE_EVIDENCE, evidencePath } from '../support/evidence-path.js';
import { settled } from '../support/conditions.js';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 300_000 });

const OUT = 'docs/evidence/renovation/r7-ux';
const layersPanel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');
const queue = (page: Page) => page.getByTestId('export-queue');

async function focusTabbable(control: Locator): Promise<void> {
  await expect(control).toBeEnabled();
  expect(await control.evaluate((el) => (el as HTMLElement).tabIndex), 'in the tab order').toBeGreaterThanOrEqual(0);
  await control.focus();
  await expect(control).toBeFocused();
}

/** A 320×180, 30-frame project with one solid and a generated test tone. */
async function setUp(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: /^Composition settings — / });
  await dialog.getByLabel('Width', { exact: true }).fill('320');
  await dialog.getByLabel('Height', { exact: true }).fill('180');
  await dialog.getByLabel('Duration (frames)', { exact: true }).fill('30');
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Solid', exact: true }).click();
  await layersPanel(page).getByRole('row').first().click();
  // The Inspector's Audio section is collapsed for a non-audio selection.
  const audioSection = page.getByRole('button', { name: /^Audio( \d+ clips?)?$/ });
  if ((await audioSection.getAttribute('aria-expanded')) === 'false') await audioSection.click();
  await page.getByTestId('audio-test-tone').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __mfDocument: { audio?: { clips: unknown[] } } }).__mfDocument.audio?.clips.length ?? 0)).toBe(1);
}

test('keyboard only: choose a still at frame 12, start it and save it from the queue [R7 UX]', async ({ page }) => {
  await setUp(page);
  const exportButton = page.getByRole('button', { name: 'Export media' });
  await focusTabbable(exportButton);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Format', exact: true })).toBeVisible();

  // Format: arrow keys on the closed select move through the options.
  const format = page.getByRole('combobox', { name: 'Format', exact: true });
  await focusTabbable(format);
  for (let i = 0; i < 3 && (await format.inputValue()) !== 'still'; i += 1) await page.keyboard.press('ArrowUp');
  await expect(format).toHaveValue('still');

  const frame = page.getByRole('spinbutton', { name: 'Still frame', exact: true });
  await focusTabbable(frame);
  await page.keyboard.press('Control+a');
  await page.keyboard.type('12');
  await expect(page.getByTestId('export-summary')).toContainText('frame 12');

  const start = page.getByRole('button', { name: 'Start export', exact: true });
  await focusTabbable(start);
  await page.keyboard.press('Enter');
  const done = queue(page).getByTestId('export-job-succeeded');
  await expect(done).toHaveCount(1, { timeout: 60_000 });
  await expect(done).toContainText('Still (PNG) — frame 12');

  const save = done.getByRole('button', { name: 'Save', exact: true });
  await focusTabbable(save);
  const download = page.waitForEvent('download');
  await page.keyboard.press('Space');
  expect((await download).suggestedFilename()).toMatch(/0012\.png$/);
});

/** The R7 states the axe scan and the screenshots cover. */
/**
 * Show the Export panel unless it is already showing. "Pressed" on the rail button means the chosen
 * panel, not a visible one: below the breakpoint the panel is a drawer that can be closed while it
 * stays chosen, and while the drawer is open its scrim covers the rail.
 */
async function openExport(page: Page) {
  if (await page.getByRole('combobox', { name: 'Format', exact: true }).isVisible()) return;
  await closeDrawer(page); // an open Inspector drawer's scrim covers the rail
  await page.getByRole('button', { name: 'Export media' }).click();
  await expect(page.getByRole('combobox', { name: 'Format', exact: true })).toBeVisible();
}

/** At narrow widths the side panel is a drawer; close it so the stage and the Inspector take clicks. */
async function closeDrawer(page: Page) {
  const scrim = page.getByTestId('drawer-scrim');
  if (await scrim.isVisible()) await scrim.click();
}

async function r7States(page: Page) {
  await setUp(page);
  await openExport(page);
  // A finished still and a cancelled video, so the queue shows two states and their actions.
  await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption('still');
  await page.getByRole('button', { name: 'Start export', exact: true }).click();
  await expect(queue(page).getByTestId('export-job-succeeded')).toHaveCount(1, { timeout: 60_000 });
  await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption('video');
  await page.getByRole('button', { name: 'Start export', exact: true }).click();
  await queue(page).getByRole('button', { name: 'Cancel' }).first().click();
  await expect(queue(page).locator('[data-testid="export-job-cancelled"], [data-testid="export-job-succeeded"]')).toHaveCount(2, { timeout: 60_000 });
  return [
    {
      name: 'export-dialog',
      enter: async () => {
        await openExport(page);
        await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption('video');
        await page.getByRole('combobox', { name: 'Container', exact: true }).selectOption('mp4');
        for (const summary of ['What this browser can encode', /^Not available in this browser/]) {
          const details = page.locator('details', { has: page.locator('summary', { hasText: summary }) }).first();
          if ((await details.getAttribute('open')) === null) await details.locator('summary').click();
        }
        await page.getByText('What this browser can encode').scrollIntoViewIfNeeded();
      },
    },
    {
      name: 'export-queue',
      enter: async () => {
        await openExport(page);
        await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption('sequence');
        await page.getByRole('combobox', { name: 'Packaging', exact: true }).selectOption('zip');
        await queue(page).scrollIntoViewIfNeeded();
      },
    },
    {
      name: 'export-files',
      enter: async () => {
        await openExport(page);
        await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption('sequence');
        await page.getByRole('combobox', { name: 'Packaging', exact: true }).selectOption('files');
        // Chromium has a folder picker, so the "save to a folder" choice is on screen.
        const folder = page.getByLabel(/Save to a folder as they are written/);
        await folder.scrollIntoViewIfNeeded();
        await expect(folder).toBeVisible();
      },
    },
    {
      name: 'audio-per-composition',
      enter: async () => {
        await closeDrawer(page);
        const tabs = page.getByRole('tablist', { name: 'Compositions' });
        if ((await tabs.getByRole('tab').count()) < 2) await page.getByRole('button', { name: /New composition/ }).click();
        await tabs.getByRole('tab', { name: 'Composition 2', exact: true }).click();
        // Below the breakpoint the Inspector is a drawer too, closed until asked for.
        const showInspector = page.getByRole('button', { name: 'Show inspector', exact: true });
        if (await showInspector.isVisible()) await showInspector.click();
        const audioSection = page.getByRole('button', { name: /^Audio( \d+ clips?)?$/ });
        if ((await audioSection.getAttribute('aria-expanded')) === 'false') await audioSection.click();
        await expect(page.getByTestId('audio-other-compositions')).toBeVisible();
      },
    },
  ];
}

const setTheme = async (page: Page, theme: 'dark' | 'light') => {
  const current = await page.locator('html').getAttribute('data-theme');
  if (current !== theme) await page.getByRole('button', { name: `Switch to ${theme} theme` }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
};

test('R7 surfaces pass an axe WCAG 2.2 AA scan in both themes', async ({ page }) => {
  const states = await r7States(page);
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
  writeFileSync(evidencePath(`${OUT}/axe-r7.json`), `${JSON.stringify(records, null, 2)}\n`);
  expect(records.filter((r) => r.violations.length > 0)).toEqual([]);
});

test('every text button in the export panel holds its text and is at least 24 px tall, at 1440 and 900 px (BUG-55)', async ({ page }) => {
  const states = await r7States(page);
  const problems: string[] = [];
  for (const [width, height] of [[1440, 900], [900, 760]] as const) {
    await page.setViewportSize({ width, height });
    for (const state of states.filter((s) => s.name !== 'audio-per-composition')) {
      await state.enter();
      // A project preset is saved and chosen, so its Delete button is measured too.
      if ((await page.getByRole('button', { name: /^Delete preset/ }).count()) === 0) {
        await page.getByRole('textbox', { name: 'Preset name' }).fill(`Mine ${String(width)}`);
        await page.getByRole('button', { name: 'Save as preset', exact: true }).click();
        await page.getByTestId('export-preset').selectOption({ label: `Mine ${String(width)}` });
      }
      const panel = page.getByRole('region', { name: 'Export', exact: true });
      const panelBox = (await panel.boundingBox())!;
      const measured = await panel.locator('button:visible').evaluateAll((buttons, panelRight) =>
        buttons
          .filter((b) => (b.textContent ?? '').trim().length > 1)
          .map((b) => {
            const r = b.getBoundingClientRect();
            return { text: (b.textContent ?? '').trim(), scrollW: b.scrollWidth, clientW: b.clientWidth, h: r.height, right: r.right, panelRight };
          }), panelBox.x + panelBox.width);
      for (const b of measured) {
        if (b.scrollW > b.clientW + 1) problems.push(`${String(width)} px ${state.name}: "${b.text}" text is ${String(b.scrollW)} px in a ${String(b.clientW)} px button`);
        if (b.h < 24) problems.push(`${String(width)} px ${state.name}: "${b.text}" is ${b.h.toFixed(1)} px tall`);
        if (b.right > b.panelRight + 1) problems.push(`${String(width)} px ${state.name}: "${b.text}" ends past the panel edge`);
      }
      expect(measured.map((b) => b.text)).toEqual(expect.arrayContaining(['Start export', 'Save as preset', 'Clear finished', 'Save', 'Open']));
    }
  }
  expect(problems).toEqual([]);
});

test('the Audio panel\'s fields keep a 24 px target whatever the font (BUG-57)', async ({ page }) => {
  /**
   * CI's fonts drew these number fields 21 px tall (axe target-size, run 46930427283); locally they
   * happened to be 24 px. The size must come from the style, not the font, so this checks both the
   * rule (computed min-height) and the result.
   */
  const states = await r7States(page);
  await states.find((s) => s.name === 'export-dialog')!.enter();
  const fields = page.locator('input[data-testid^="audio-"]:visible');
  await expect(fields.first()).toBeVisible();
  const measured = await fields.evaluateAll((inputs) => inputs.map((i) => ({
    id: i.getAttribute('data-testid'),
    minHeight: parseFloat(getComputedStyle(i).minHeight) || 0,
    height: i.getBoundingClientRect().height,
  })));
  expect(measured.map((m) => m.id)).toEqual(expect.arrayContaining(['audio-clip-start', 'audio-clip-gain', 'audio-hop-size', 'audio-band-count']));
  expect(measured.filter((m) => m.minHeight < 24 || m.height < 24)).toEqual([]);
});

test.describe('R7 screenshots (capture tool)', () => {
  test.skip(!CAPTURE_EVIDENCE && process.env['CI'] !== 'true', 'capture tool: set MF_CAPTURE_EVIDENCE=1 to record the R7 UX evidence');

  test('R7 surfaces at 1440, 1024 and 900 px, dark and light', async ({ page }) => {
    test.setTimeout(600_000);
    const states = await r7States(page);
    for (const [width, height] of [[1440, 900], [1024, 768], [900, 760]] as const) {
      await page.setViewportSize({ width, height });
      for (const theme of ['dark', 'light'] as const) {
        await setTheme(page, theme);
        for (const state of states) {
          await state.enter();
          await settled(page);
          await page.screenshot({ path: evidencePath(`${OUT}/r7-${state.name}-${String(width)}-${theme}.jpg`), type: 'jpeg', quality: 72 });
        }
      }
    }
  });
});
