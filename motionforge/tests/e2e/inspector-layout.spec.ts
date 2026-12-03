import { expect, test } from '@playwright/test';

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });

/**
 * The inspector's geometry, measured rather than eyeballed.
 *
 * Three defects lived here at once and each one produced a picture that looked like a
 * different bug:
 *
 *  1. `.shell` declared three grid rows for four children, so the `1fr` track went to the
 *     identity row instead of the section column. The identity row measured **371 px**
 *     tall and the sections overflowed their container, drawing rows over the headings.
 *  2. `NumberField` was nested inside one track of the two-column key/value grid, so its
 *     own two-track layout gave the label about 30 px and every name was clipped to an
 *     ellipsis: `Scale X` → `Sc…`, `Rotation` → `Ro…`, `Opacity` → `O…`.
 *  3. The disclosure titled `Transform` contained a second `<h3>Transform</h3>` directly
 *     beneath it, so the header looked like an empty section followed by a real one.
 *
 * All three are geometry claims, so all three are asserted as numbers.
 */
test.describe('the inspector lays its own content out', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Open the sample project' }).first().click();
    await expect(page.locator('[role="region"][aria-label="Inspector"]')).toBeVisible();
    await page.getByRole('button', { name: 'Select Title in timeline', exact: true }).click();
    await expect(page.getByTestId('inspector-transform')).toBeVisible();
  });

  test('the scrolling section column gets the dock, not the identity row', async ({ page }) => {
    /**
     * Measured as **heights**, not as a row count.
     *
     * The first version of this assertion compared
     * `getComputedStyle().gridTemplateRows.split(' ').length` against the child count. That
     * can never fail: the computed value lists every track *including implicit ones*, so the
     * browser always reports as many rows as there are children. It passed against a
     * reintroduced three-row template, which is how the mistake was found.
     *
     * What actually went wrong was which child got the `1fr` track. So the assertion is
     * about that: the identity row must be one text line tall, and the scrolling column
     * must get what is left.
     */
    const geometry = await page.evaluate(() => {
      const shell = document.querySelector('[role="region"][aria-label="Inspector"]') as HTMLElement;
      const children = [...shell.children] as HTMLElement[];
      const identity = children[2]!;
      const sections = children[children.length - 1]!;
      return {
        identityHeight: identity.getBoundingClientRect().height,
        sectionsHeight: sections.getBoundingClientRect().height,
        sectionsScrollHeight: sections.scrollHeight,
        shellHeight: shell.getBoundingClientRect().height,
      };
    });
    /**
     * One text line plus padding. It measured **371 px** with three row tracks, and **13 px**
     * with the fourth track restored but the identity row still starved — so the bound is
     * two-sided: a collapsed row hides the selected layer's name just as thoroughly as an
     * oversized one pushes the sections out.
     */
    expect(geometry.identityHeight).toBeGreaterThan(24);
    expect(geometry.identityHeight).toBeLessThan(60);
    /** The section column takes the remaining space, so it is most of the dock. */
    expect(geometry.sectionsHeight / geometry.shellHeight).toBeGreaterThan(0.7);
    /** And it scrolls its own content rather than spilling it outside itself. */
    expect(geometry.sectionsScrollHeight).toBeGreaterThanOrEqual(geometry.sectionsHeight - 1);
  });

  test('every transform label is drawn in full', async ({ page }) => {
    /**
     * Clipping is invisible to `textContent` — the DOM still holds `Scale X` while the
     * screen shows `Sc…`. Comparing scroll width against client width is what actually
     * detects it.
     */
    const labels = await page.evaluate(() => {
      // Scoped to the Properties section: since R4.2 the Animate section's property tree also has
      // number fields ("Transform Position X" …), mounted while that section is collapsed.
      const els = [...document.querySelectorAll('section[data-section="properties"] .mf-number-label')] as HTMLElement[];
      return els.map((el) => ({
        text: el.textContent ?? '',
        width: el.clientWidth,
        /**
         * A name that wrapped has more than one line in it: count the text's line boxes. (Box
         * height over line height miscounts since R8.2 gave the label a 24 px minimum height,
         * the SC 2.5.8 target size, for one 16 px line.)
         */
        lines: (() => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
        })(),
        /** A name that was clipped lost ink, which `textContent` cannot see. */
        clipped: el.scrollWidth > el.clientWidth + 1,
      }));
    });
    // R3 added the layer's anchor (and, for solids, Size) to the same section; they must be
    // readable too.
    expect(labels.map((l) => l.text)).toEqual(['X', 'Y', 'Scale X', 'Scale Y', 'Rotation', 'Opacity', 'Anchor X', 'Anchor Y']);

    /**
     * Neither clipped nor wrapped.
     *
     * The first version of this test only checked `scrollWidth > clientWidth`, and a
     * reintroduced layout defect passed it: with the label track starved to a few pixels
     * the names *wrapped* instead of over-flowing (`Scale X` as `S/c/a/l/e/X`, one
     * character per line), so there was nothing to scroll and nothing to detect. Width is
     * the measurement that actually distinguishes a readable label from an unreadable one.
     */
    for (const label of labels) {
      expect(label.clipped, `${label.text} is clipped`).toBe(false);
      expect(label.width, `${label.text} is only ${String(label.width)} px wide`).toBeGreaterThan(48);
      expect(label.lines, `${label.text} wrapped onto ${String(label.lines)} lines`).toBeLessThanOrEqual(1);
    }

    for (const name of ['Scale X', 'Scale Y', 'Rotation', 'Opacity']) {
      await expect(page.getByRole('spinbutton', { name, exact: true })).toBeVisible();
    }

    // R4.2's property tree (Animate section): once open, its labels must be readable too.
    await page.locator('section[data-section="animate"] button[aria-expanded]').first().click();
    const tree = await page.evaluate(() =>
      ([...document.querySelectorAll('[data-testid="property-tree"] .mf-number-label')] as HTMLElement[])
        .filter((el) => el.offsetParent !== null)
        .map((el) => ({
          text: el.textContent ?? '',
          clipped: el.scrollWidth > el.clientWidth + 1,
          lines: (() => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
          })(),
        })));
    for (const label of tree) {
      expect(label.clipped, `tree label ${label.text} is clipped`).toBe(false);
      expect(label.lines, `tree label ${label.text} wrapped onto ${String(label.lines)} lines`).toBeLessThanOrEqual(1);
    }
  });

  test('the transform section is titled once', async ({ page }) => {
    await expect(page.getByRole('heading', { name: 'Transform', exact: true })).toHaveCount(1);
  });
});
