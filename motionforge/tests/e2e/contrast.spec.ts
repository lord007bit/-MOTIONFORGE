/**
 * Every visible text node in the running application clears its WCAG AA floor, in both themes.
 *
 * ## Why this is an end-to-end test and not a token test
 *
 * `tests/unit/token-contrast.test.ts` checks the palette: each foreground token against each
 * surface token. That is necessary and not sufficient, because it knows nothing about **which
 * background a text node is actually painted on**.
 *
 * The defect that proved it: after the token fix, 11 text nodes still measured below AA. They were
 * the timeline's ruler labels, and the cause was structural rather than chromatic — each label was
 * a **child of a 1px-wide element whose own background was `--mf-border-strong`**. Every contrast
 * tool, every accessibility audit and every reader of the DOM was told those labels sat on
 * `#3a3b43` (4.08:1 dark, 3.27:1 light). The picture was fine; the structure lied.
 *
 * No amount of checking token values could find that. Only measuring the rendered tree can.
 *
 * ## How the background is resolved
 *
 * Walk ancestors to the first one with an opaque computed background. A `position: absolute`
 * *sibling* drawn beneath a label is not an ancestor and is correctly ignored — a 1px hairline
 * behind a three-character glyph is not the glyph's background. The ruler fix made that
 * distinction true in the DOM as well as in the picture.
 *
 * ## Thresholds
 *
 * WCAG AA: 4.5:1 for normal text, 3:1 for text at ≥ 18.66 px or ≥ 14 px bold. Text below 10 px is
 * skipped — it is not used in this product, and including it would only invite lowering the bar.
 */
import { test, expect, type Page } from '@playwright/test';
import { settled } from '../support/conditions.js';

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });

test.describe.configure({ timeout: 180_000 });

interface Failure {
  readonly text: string;
  readonly foreground: string;
  readonly background: string;
  readonly ratio: number;
  readonly need: number;
  readonly fontSize: number;
}

/**
 * Measure every text node in the document.
 *
 * Runs in the page because it needs `getComputedStyle` on live elements. Deliberately returns the
 * numbers rather than a boolean, so a failure reports *which* pair failed and by how much.
 */
async function measureContrast(page: Page): Promise<{ checked: number; failures: Failure[] }> {
  return page.evaluate(() => {
    const parse = (colour: string): [number, number, number] => {
      const match = colour.match(/rgba?\(([^)]+)\)/);
      if (!match) return [0, 0, 0];
      const parts = match[1]!.split(',').slice(0, 3).map((n) => Number(n.trim()));
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
    };

    const channel = (value: number): number => {
      const srgb = value / 255;
      return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (rgb: [number, number, number]): number =>
      0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);

    const opaqueBackground = (element: Element): [number, number, number] => {
      let node: Element | null = element;
      while (node) {
        const background = getComputedStyle(node).backgroundColor;
        if (background !== 'rgba(0, 0, 0, 0)' && background !== 'transparent') {
          const alpha = background.startsWith('rgba')
            ? Number(background.match(/rgba\([^)]*,\s*([\d.]+)\)/)?.[1] ?? '1')
            : 1;
          if (alpha > 0.5) return parse(background);
        }
        node = node.parentElement;
      }
      return [16, 16, 18];
    };

    const failures: {
      text: string;
      foreground: string;
      background: string;
      ratio: number;
      need: number;
      fontSize: number;
    }[] = [];
    let checked = 0;

    for (const element of document.querySelectorAll('*')) {
      /** Only elements with their own direct text — not a whole container's aggregate. */
      const ownText = [...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim().length > 1)
        .map((node) => (node.textContent ?? '').trim())
        .join(' ');
      if (ownText.length === 0) continue;

      const style = getComputedStyle(element);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      if (Number(style.opacity) < 0.2) continue;

      const rect = (element as HTMLElement).getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;

      /*
       * SVG text is measured as it is painted (R2). Its colour is `fill`, not `color`, and its
       * `font-size` is in viewBox units, so the on-screen size is that times the screen CTM
       * scale. An opaque halo drawn under the glyphs (`paint-order: stroke`) is the background
       * the glyphs are read against, whatever the composition shows behind it. Before this, the
       * selection label measured as the theme's text colour at 33 px, which was neither its
       * colour nor its size.
       */
      const svgText = element instanceof SVGTextContentElement ? element : null;
      const scale = svgText ? Math.hypot(svgText.getScreenCTM()?.a ?? 1, svgText.getScreenCTM()?.b ?? 0) : 1;
      const fontSize = parseFloat(style.fontSize) * scale;
      if (fontSize < 10) continue;

      checked += 1;

      const halo = svgText && style.paintOrder.startsWith('stroke') && style.stroke.startsWith('rgb') && parseFloat(style.strokeWidth) * scale >= 2
        ? parse(style.stroke)
        : null;
      const foreground = parse(svgText ? style.fill : style.color);
      const background = halo ?? opaqueBackground(element);
      const [high, low] = [luminance(foreground), luminance(background)].sort((a, b) => b - a) as [number, number];
      const ratio = (high + 0.05) / (low + 0.05);
      const large = fontSize >= 24 || (fontSize >= 14 * 96 / 72 && Number(style.fontWeight) >= 700);
      const need = large ? 3 : 4.5;

      if (ratio < need) {
        failures.push({
          text: ownText.slice(0, 40),
          foreground: svgText ? style.fill : style.color,
          background: `rgb(${background.join(',')})`,
          ratio: Number(ratio.toFixed(2)),
          need,
          fontSize: Number(fontSize.toFixed(1)),
        });
      }
    }

    return { checked, failures };
  });
}

function setTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  return page.evaluate((next) => {
    document.documentElement.dataset['theme'] = next;
  }, theme);
}

test.describe('rendered text contrast', () => {
  test('clears WCAG AA in both themes', async ({ page }) => {
    await page.goto('/');
    /*
     * The sample project, not an empty one.
     *
     * This test used to open a blank project and rely on the inspector stacking six panels to reach
     * its sample size. The selection-aware inspector deliberately shows fewer nodes — that is the
     * fix, not a regression — so a blank project now legitimately measures around 80. The sample
     * project has three layers, keyframes, a populated layer list and a live curve editor, which is
     * a fair population to test text against, and it also means the light theme is measured with
     * real content rather than placeholders.
     */
    await page.getByRole('button', { name: 'Open the sample project' }).click();
    await expect(page.getByRole('main')).toBeVisible();

    /* Select the text layer, so the inspector is showing a full section set rather than an empty
       state — the state a user is actually in most of the time. */
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    /* Rows carry a visibility button inside them, so the option's computed name starts with the
       button's label. Selecting by the row's own text is stable against that. */
    await page.getByRole('grid', { name: 'Composition layers' }).getByText('Title', { exact: true }).click();
    /** Let the panels, the timeline and their labels settle before measuring. */
    await expect(page.getByTestId('inspector-selection')).toContainText('Title');
    await settled(page);

    for (const theme of ['dark', 'light'] as const) {
      await setTheme(page, theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await settled(page);

      const { checked, failures } = await measureContrast(page);

      /**
       * The sample size is asserted before the result.
       *
       * A selector change that matched nothing would otherwise turn this into a test that passes
       * by measuring zero text — the most common way a contrast suite becomes decorative.
       */
      /*
       * The floor is 60, not the 80 it used to be, and the reason is recorded rather than hidden.
       *
       * Removing four always-empty inspector panels removed their text nodes. A floor that assumes
       * the old, bloated layout would force a future author to re-add decorative content to pass a
       * contrast test, which is precisely backwards. 60 is well above zero — so a broken selector
       * still fails — while surviving the interface shrinking, which is the point of the fix.
       */
      expect(checked, `${theme}: only ${String(checked)} text nodes measured`).toBeGreaterThan(60);

      const report = failures
        .map((f) => `  "${f.text}" ${f.foreground} on ${f.background} = ${String(f.ratio)}:1 (need ${String(f.need)}, ${String(f.fontSize)}px)`)
        .join('\n');

      expect(failures, `${theme} theme, ${String(failures.length)} of ${String(checked)} text styles below AA:\n${report}`).toEqual([]);
    }
  });

  test('the timeline ruler labels are legible, which is what the structural fix was for', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Create a project' }).first().click();
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.getByRole('slider', { name: 'Playhead position' })).toBeVisible();
    await settled(page);

    /**
     * A targeted regression test.
     *
     * The generic sweep above would catch a relapse, but it reports "11 failures" rather than
     * naming the cause. This one is specific: the ruler's labels must have the **ruler** as their
     * painted background, not the 1px tick hairline they are positioned inside. Before the fix
     * `.tick` carried `--mf-border-strong` as its own background and the label was its child, so
     * every tool measured 4.08:1 against a colour a three-character glyph never covered.
     */
    const resolved = await page.evaluate(() => {
      const label = document.querySelector('[class*="tickLabel"]');
      if (!label) return null;
      let node: Element | null = label;
      while (node) {
        const background = getComputedStyle(node).backgroundColor;
        if (background !== 'rgba(0, 0, 0, 0)' && background !== 'transparent') {
          return { background, className: node.className };
        }
        node = node.parentElement;
      }
      return null;
    });

    expect(resolved, 'no ruler tick label found').not.toBeNull();
    /** The first opaque ancestor must be the ruler surface, not a tick line. */
    expect(resolved!.className).not.toContain('tick_');
    expect(resolved!.className).toContain('ruler');
  });
});
