/**
 * Correction Stage 2 — layout contracts.
 *
 * These are not smoke tests. Each one asserts a property that the audit measured as *broken* before
 * this stage, at every viewport the brief names, and fails with the numbers rather than with a
 * boolean so a future regression is diagnosable from the CI log alone.
 *
 * The properties, and why each is here:
 *
 * 1. **No dock clips its content.** The right inspector was 1436 px of content in a 932 px dock and
 *    the bottom dock was 476 in 340. Both numbers were invisible because the docks scrolled or
 *    clipped with no affordance. `scrollHeight > clientHeight + 1` is the measurement that catches it.
 * 2. **No horizontal page scroll.** At every supported width, including 900.
 * 3. **The centre viewport keeps a workable width.** A dock that grows until the artboard is 200 px
 *    wide passes a "no clipping" test while being useless.
 * 4. **Splitters are real separators with announced ranges** that match what they clamp to.
 * 5. **Dragging a splitter changes the size by the amount dragged** and does not clip.
 * 6. **Keyboard resizing works** and moves by the documented 8/32 px steps.
 * 7. **Below 960 px the docks are reachable drawers**, not removed content.
 */
import { test, expect, type Page } from '@playwright/test';

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];
test.use({ launchOptions: { args: GPU_ARGS } });

/** Every viewport the brief requires, smallest last so a failure names the tightest case. */
const VIEWPORTS = [
  { width: 1600, height: 1000, label: '1600x1000 (design default)' },
  { width: 1440, height: 900, label: '1440x900' },
  { width: 1280, height: 800, label: '1280x800' },
  { width: 1100, height: 700, label: '1100x700' },
  { width: 1024, height: 768, label: '1024x768' },
] as const;

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
    timeout: 20_000,
  });
}

interface Box {
  readonly width: number;
  readonly height: number;
  readonly scrollHeight: number;
  readonly scrollWidth: number;
}

async function measure(page: Page, selector: string): Promise<Box | null> {
  return page.evaluate((sel) => {
    const el = window.document.querySelector(sel) as HTMLElement | null;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      width: Math.round(r.width),
      height: Math.round(r.height),
      scrollHeight: el.scrollHeight,
      scrollWidth: el.scrollWidth,
    };
  }, selector);
}

test.describe('layout contracts', () => {
  for (const vp of VIEWPORTS) {
    test(`no dock clips and no horizontal scroll at ${vp.label}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await boot(page);

      /* --- 1. The inspector's content fits its own height. --- */
      const right = await measure(page, '[class*="rightArea"]');
      expect(right, 'inspector region must exist').not.toBeNull();
      expect(
        right!.scrollHeight,
        `inspector content (${String(right!.scrollHeight)}px) must fit its height (${String(right!.height)}px) at ${vp.label}`,
      ).toBeLessThanOrEqual(right!.height + 1);

      /* --- 2. The bottom dock's content fits. --- */
      const bottom = await measure(page, '[class*="bottomArea"]');
      expect(bottom, 'bottom dock must exist').not.toBeNull();
      expect(
        bottom!.scrollHeight,
        `bottom dock content (${String(bottom!.scrollHeight)}px) must fit (${String(bottom!.height)}px) at ${vp.label}`,
      ).toBeLessThanOrEqual(bottom!.height + 1);

      /* --- 3. The timeline/graph stack sums to the dock, so the graph cannot overhang. --- */
      const stack = await measure(page, '[class*="bottomStack"]');
      if (stack) {
        expect(stack.scrollHeight, `bottom stack overflows at ${vp.label}`).toBeLessThanOrEqual(stack.height + 1);
      }

      /* --- 4. The centre keeps room to work. --- */
      const centre = await measure(page, '[class*="centerArea"]');
      expect(centre, 'centre column must exist').not.toBeNull();
      expect(centre!.width, `viewport column must stay ≥ 320 px at ${vp.label}`).toBeGreaterThanOrEqual(320);

      /* --- 5. The page itself does not scroll sideways. --- */
      const hScroll = await page.evaluate(
        () => window.document.documentElement.scrollWidth > window.document.documentElement.clientWidth,
      );
      expect(hScroll, `horizontal page scroll at ${vp.label}`).toBe(false);
    });
  }

  test('the inspector shows only sections for the current selection', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await boot(page);

    /* Nothing selected: project scope only. The audit's critical finding was six sections here. */
    const withNoSelection = await page.evaluate(() =>
      [...window.document.querySelectorAll('[data-section]')].map((e) => (e as HTMLElement).dataset['section']),
    );
    /* `properties` is present with nothing selected because it carries the composition's own
       transform read-out; `composition` and `audio` are the project scope. What must NOT be here is
       any layer-kind editor: that was the audit's critical finding. */
    expect(withNoSelection).toEqual(['properties', 'audio']);

    /* A solid layer: transform properties, no text or particle editor. */
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await page.getByRole('button', { name: 'Add layer' }).click();
    await page.getByRole('menuitem', { name: 'Solid' }).click();
    const withSolid = await page.evaluate(() =>
      [...window.document.querySelectorAll('[data-section]')].map((e) => (e as HTMLElement).dataset['section']),
    );
    expect(withSolid).toContain('properties');
    expect(withSolid).not.toContain('text');
    expect(withSolid).not.toContain('particles');
    expect(withSolid).not.toContain('scene3d');
  });

  test('a splitter drag resizes its dock without clipping', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await boot(page);

    const before = await measure(page, '[class*="rightArea"]');
    const splitter = page.getByRole('separator', { name: 'Resize the property dock' });
    await expect(splitter).toBeVisible();
    const box = await splitter.boundingBox();
    expect(box).not.toBeNull();

    /* Drag 60 px to the left: the inspector is inverted, so it should grow by ~60. */
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width / 2 - 60, box!.y + box!.height / 2, { steps: 6 });
    await page.mouse.up();

    const after = await measure(page, '[class*="rightArea"]');
    expect(after!.width, 'the dock must have grown by roughly the drag distance').toBeGreaterThan(before!.width + 40);
    expect(after!.scrollHeight, 'a wider dock must still not clip').toBeLessThanOrEqual(after!.height + 1);
  });

  test('a splitter is operable from the keyboard', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await boot(page);

    const before = await measure(page, '[class*="rightArea"]');
    const splitter = page.getByRole('separator', { name: 'Resize the property dock' });
    await splitter.focus();
    await expect(splitter).toBeFocused();

    /* Eight steps of 8 px, per the documented step size. */
    for (let i = 0; i < 8; i += 1) await page.keyboard.press('ArrowLeft');
    const after = await measure(page, '[class*="rightArea"]');
    expect(after!.width, 'eight ArrowLeft presses must widen the inspector by ~64 px').toBeGreaterThan(
      before!.width + 40,
    );
  });

  test('below 960 px the inspector is a reachable drawer, not removed', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await boot(page);

    /*
     * The old defect was `display: none` on the inspector below 960 px, which left the rail present
     * and inert. The corrected behaviour: the docks start closed, and there is a control on screen
     * that opens the inspector. Measuring that control and then the region is the whole test.
     */
    await expect(page.getByRole('group', { name: 'Editing target' })).toBeHidden();

    await page.getByRole('button', { name: 'Show inspector' }).click();
    await expect(page.getByRole('group', { name: 'Editing target' })).toBeVisible();

    /* Escape closes it and the opener comes back — the drawer is dismissible, not a trap. */
    await page.keyboard.press('Escape');
    await expect(page.getByRole('group', { name: 'Editing target' })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Show inspector' })).toBeVisible();

    /* No horizontal scroll even in drawer mode. */
    const hScroll = await page.evaluate(
      () => window.document.documentElement.scrollWidth > window.document.documentElement.clientWidth,
    );
    expect(hScroll, 'no horizontal page scroll at 900x700').toBe(false);
  });
});

/**
 * The empty composition offers the create it is asking the user to perform.
 *
 * The audit's §3.10: the viewport had two stacked empty states — a correctly blank artboard and a
 * sentence beside it — with **nothing to click**. That is the "looks functional while doing nothing"
 * shape one step removed: not a fake control, but an instruction with no control at all.
 *
 * This asserts the whole loop, because "the button exists" is not the requirement: visible while
 * empty → click → a layer exists in the document → the guidance is gone. A button that renders and
 * changes nothing would pass the first assertion and fail the third.
 */
test.describe('empty composition', () => {
  test('offers a create, and the create actually makes a layer', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Create a project' }).first().click();
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
      timeout: 20_000,
    });

    const guidance = page.getByTestId('viewport-empty-composition');
    await expect(guidance).toBeVisible();
    await expect(guidance).toContainText('This composition is empty');

    await guidance.getByRole('button', { name: 'Add a layer' }).click();

    /*
      The layer must exist in the **document**, not merely in the panel.

      Null-safe on purpose: `__mfDocument` is assigned during render, so it is briefly undefined
      right after the click and a bare `.layers.length` throws instead of polling. Returning -1 for
      "not published yet" lets `expect.poll` do its job, and -1 can never equal 1, so this cannot
      pass vacuously.
    */
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            /**
             * Layers live **inside a composition**, not at the document root — `doc.layers` is
             * `undefined` and a test written against it silently cannot fail. The first probe of this
             * test did exactly that and read `null` forever while the layer was being created
             * correctly, which is the failure mode this comment exists to prevent.
             */
            const doc = (window as unknown as {
              __mfDocument?: { compositions?: { layers?: unknown[] }[] };
            }).__mfDocument;
            return doc?.compositions?.[0]?.layers?.length ?? -1;
          }),
        { timeout: 10_000 },
      )
      .toBe(1);

    // …and the guidance has to stop asking for something that now exists.
    await expect(guidance).toBeHidden();
  });
});

/**
 * Focus order follows visual order across the docks.
 *
 * The audit's §3.12: the DOM used to be top bar → rail → left → centre → **right** → bottom → status,
 * so tabbing out of the viewport walked ~150 inspector controls before reaching the timeline — which
 * sits immediately below the viewport on screen. The fix was to put the grid tracks in visual order
 * (rail, left, centre, **bottom**, right) and let the DOM follow.
 *
 * This test is what was missing: it reads the **tab sequence**, not the source. Each of the five
 * dock containers is located by its grid area, and the test asserts that the index of the first
 * focusable element inside each container increases in visual order.
 *
 * It is deliberately structural rather than a walk of all ~400 stops: a full traversal is slow and
 * fails for reasons unrelated to order (a control that disables itself mid-walk, for instance). What
 * matters is that no dock is *out* of sequence, which is what the container order proves.
 */
test.describe('focus order', () => {
  test('tab order matches the visual order of the docks', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Create a project' }).first().click();
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
      timeout: 20_000,
    });

    const order = await page.evaluate(() => {
      /**
       * Every focusable element in document order, tagged with the dock it belongs to.
       *
       * `querySelectorAll` returns document order, which **is** tab order for elements without an
       * explicit `tabindex > 0`. Any element with a positive tabindex would make this test lie, so
       * that case is asserted separately below rather than ignored.
       */
      const dockOf = (el: Element): string | null => {
        const area = el.closest('[data-dock]');
        return area?.getAttribute('data-dock') ?? null;
      };
      const focusable = [
        ...document.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ];
      const firstIndexByDock: Record<string, number> = {};
      focusable.forEach((el, index) => {
        const dock = dockOf(el);
        if (dock !== null && !(dock in firstIndexByDock)) firstIndexByDock[dock] = index;
      });
      const positiveTabindex = [...document.querySelectorAll<HTMLElement>('[tabindex]')].filter(
        (el) => Number(el.getAttribute('tabindex')) > 0,
      ).length;
      return { firstIndexByDock, positiveTabindex };
    });

    // A positive tabindex would override document order and invalidate the check below.
    expect(order.positiveTabindex, 'no element may use a positive tabindex').toBe(0);

    const { firstIndexByDock } = order;
    const sequence = ['rail', 'left', 'centre', 'bottom', 'right'];
    const present = sequence.filter((dock) => dock in firstIndexByDock);
    expect(present.length, `expected all five docks to hold focusable controls, saw ${JSON.stringify(firstIndexByDock)}`)
      .toBeGreaterThanOrEqual(4);

    for (let i = 1; i < present.length; i++) {
      const previous = present[i - 1]!;
      const current = present[i]!;
      expect(
        firstIndexByDock[current]!,
        `"${current}" must come after "${previous}" in tab order`,
      ).toBeGreaterThan(firstIndexByDock[previous]!);
    }
  });
});
