/**
 * R1 UX baseline capture (renovation R1, "UX track").
 *
 * Screenshots of every rail panel, in both themes, at three widths, on the sample project — the
 * visual reference later stages are compared against. This is a **capture tool**, not a
 * regression test: pixels are not asserted (font hinting and SwiftShader output vary by machine),
 * and the spec is skipped unless `MF_CAPTURE_EVIDENCE=1`, so the regular e2e run stays fast and
 * never writes into tracked paths.
 *
 *   MF_CAPTURE_EVIDENCE=1 corepack pnpm exec playwright test --config playwright.config.ts ux-baseline.spec.ts
 *
 * Output: `docs/evidence/renovation/<stage>-ux/<theme>-<width>x<height>-<panel>.jpg` (`MF_UX_STAGE`,
 * default `r1`), indexed in
 * `docs/renovation/UX_INVENTORY.md`. JPEG (quality 80) keeps the 32 images to a few megabytes.
 */
import { expect, test, type Page } from '@playwright/test';
import { CAPTURE_EVIDENCE, evidencePath } from '../support/evidence-path.js';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS } });

/**
 * Each stage recaptures next to the R1 baseline rather than over it (UX_INVENTORY.md, "How later
 * stages use this"): `MF_UX_STAGE=r2` writes to `r2-ux/`. The default stays `r1`.
 */
const STAGE = /^r[1-8]$/.test(process.env['MF_UX_STAGE'] ?? '') ? process.env['MF_UX_STAGE']! : 'r1';
const OUT = `docs/evidence/renovation/${STAGE}-ux`;
const WIDTHS = [
  { w: 1600, h: 1000 },
  { w: 1280, h: 800 },
  { w: 1024, h: 768 },
];
const PANELS = [
  { button: 'Project', slug: 'project' },
  { button: 'Media', slug: 'media' },
  { button: 'Layers panel', slug: 'layers' },
  { button: 'Appearance', slug: 'appearance' },
  { button: 'Export media', slug: 'export' },
];

async function setTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  const current = await page.locator('html').getAttribute('data-theme');
  if (current === theme) return;
  await page.getByRole('button', { name: `Switch to ${theme} theme` }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function showPanel(page: Page, label: string): Promise<void> {
  const rail = page.getByRole('navigation', { name: 'Panel navigation' });
  const button = rail.getByRole('button', { name: label, exact: true });
  if (!(await button.isVisible())) return;
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
}

test.skip(!CAPTURE_EVIDENCE, 'capture tool: set MF_CAPTURE_EVIDENCE=1 to record the R1 UX baseline');

for (const theme of ['dark', 'light'] as const) {
  test(`UX baseline · first run · ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Create a project' }).first()).toBeVisible();
    await setTheme(page, theme);
    await page.screenshot({ path: evidencePath(`${OUT}/${theme}-1600x1000-first-run.jpg`), type: 'jpeg', quality: 80 });
  });

  for (const { w, h } of WIDTHS) {
    test(`UX baseline · sample project · ${theme} · ${String(w)}x${String(h)}`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: w, height: h });
      await page.goto('/');
      await setTheme(page, theme);
      await page.getByRole('button', { name: 'Open the sample project' }).first().click();
      await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', { timeout: 30_000 });
      for (const panel of PANELS) {
        await showPanel(page, panel.button);
        await page.screenshot({
          path: evidencePath(`${OUT}/${theme}-${String(w)}x${String(h)}-${panel.slug}.jpg`),
          type: 'jpeg',
          quality: 80,
        });
      }
    });
  }
}
