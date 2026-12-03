/**
 * R8.2: reflow at 320 CSS px (WCAG 2.2 SC 1.4.10).
 *
 * 320 px is a phone in portrait and a 1280 px window at 400 % zoom. At that width no control may be
 * lost: every visible button, field and slider must be reachable, which means not cut off by an
 * ancestor that clips (`overflow: hidden` / `clip`), and either on screen or inside something the
 * user can scroll (the page itself, a scrolling list, the timeline's own 2-D track area, which SC
 * 1.4.10 exempts as content that needs two-dimensional layout).
 *
 * The measure walks each control's ancestors in the page: the first scroll container ends the walk
 * (the control can be scrolled to), a clipping ancestor the control overflows is a loss. The page
 * counts as a scroll container only when it can scroll vertically; it may never scroll sideways.
 */
import { expect, test, type Page } from '@playwright/test';
import { settled } from '../support/conditions.js';

test.use({ viewport: { width: 320, height: 640 } });

interface Lost { readonly name: string; readonly why: string }

async function lostControls(page: Page): Promise<Lost[]> {
  return page.evaluate(() => {
    const controls = [...document.querySelectorAll<HTMLElement>('button, input, select, textarea, [role="slider"], [role="tab"], a[href]')];
    const lost: { name: string; why: string }[] = [];
    const scrolls = (el: Element, axis: 'x' | 'y'): boolean => {
      const s = getComputedStyle(el);
      const o = axis === 'x' ? s.overflowX : s.overflowY;
      return o === 'auto' || o === 'scroll';
    };
    const clips = (el: Element, axis: 'x' | 'y'): boolean => {
      const s = getComputedStyle(el);
      const o = axis === 'x' ? s.overflowX : s.overflowY;
      return o === 'hidden' || o === 'clip';
    };
    const pageScrollsY = getComputedStyle(document.body).overflowY !== 'hidden' && getComputedStyle(document.documentElement).overflowY !== 'hidden';
    for (const c of controls) {
      const box = c.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue; // not rendered (hidden drawer, collapsed)
      if (getComputedStyle(c).visibility === 'hidden') continue;
      if (c.closest('[aria-hidden="true"], [hidden], [inert]')) continue;
      // The skip link waits off-screen until focused; a separate test shows it appears on focus.
      if (c.matches('a[href^="#"]') && /^Skip to/.test(c.textContent ?? '')) continue;
      const name = (c.getAttribute('aria-label') ?? c.textContent ?? c.getAttribute('name') ?? c.id ?? c.tagName).trim().slice(0, 40) || c.tagName;
      let why: string | null = null;
      for (const axis of ['x', 'y'] as const) {
        // A control is lost when its centre is cut off: a mostly visible control can still be
        // pressed, and the playhead slider deliberately runs under the clipped track area.
        const mid = axis === 'x' ? box.left + box.width / 2 : box.top + box.height / 2;
        const lo = mid;
        const hi = mid;
        let reachable = false;
        for (let a = c.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
          const r = a.getBoundingClientRect();
          const alo = axis === 'x' ? r.left : r.top;
          const ahi = axis === 'x' ? r.right : r.bottom;
                    if (scrolls(a, axis) && (axis === 'x' ? a.scrollWidth > a.clientWidth : a.scrollHeight > a.clientHeight)) { reachable = true; break; }
          if (clips(a, axis) && (lo < alo - 2 || hi > ahi + 2)) { why = `${axis === 'x' ? 'cut off sideways' : 'cut off vertically'} by <${a.tagName.toLowerCase()} class="${a.className.toString().slice(0, 40)}">`; break; }
        }
        if (why) break;
        if (reachable) continue;
        const limit = axis === 'x' ? window.innerWidth : window.innerHeight;
        if ((axis === 'x' || !pageScrollsY) && (lo < -2 || hi > limit + 2)) { why = `outside the ${String(limit)} px window ${axis === 'x' ? 'sideways' : 'vertically, and the page does not scroll'}`; break; }
      }
      if (why) lost.push({ name, why });
    }
    return lost;
  });
}

async function openEditor(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('main')).toBeVisible();
  await settled(page);
  // The creation toast is transient; close it so it is not counted as covering anything.
  const close = page.getByRole('button', { name: /Dismiss|Close notification/ });
  if (await close.count()) await close.first().click();
}

test.describe('R8.2: every control is reachable at 320 px', () => {
  test('the editor, with nothing open, loses no control and never scrolls sideways', async ({ page }) => {
    await openEditor(page);
    expect(await lostControls(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    // Text is content too: the empty-composition card (its sentence and both actions) fits the stage.
    const card = await page.getByTestId('viewport-empty-composition').boundingBox();
    expect(card && card.x >= 0 && card.x + card.width <= 320, `empty-composition card at ${JSON.stringify(card)}`).toBe(true);
  });

  test('the editor with a layer selected (timeline row, graph, selection) loses no control', async ({ page }) => {
    await openEditor(page);
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await page.getByRole('button', { name: 'Add layer' }).click();
    await page.getByRole('menuitem', { name: 'Rectangle', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('drawer-scrim')).toHaveCount(0);
    await settled(page);
    // The graph offers its first action for the selected layer; the timeline shows the layer's row.
    await expect(page.getByRole('button', { name: /^Key position/ })).toBeVisible();
    expect(await lostControls(page)).toEqual([]);
    const ruler = await page.getByRole('slider', { name: 'Playhead position' }).boundingBox();
    expect(ruler && ruler.height >= 20, `the ruler is drawn whole: ${JSON.stringify(ruler)}`).toBe(true);
    // The graph keeps its whole minimum height inside the dock, not cut off by the dock's bottom.
    const dock = await page.locator('[data-dock="bottom"]').boundingBox();
    const graph = await page.getByTestId('graph-editor').boundingBox();
    expect(dock && graph && graph.height >= 120 && graph.y + graph.height <= dock.y + dock.height + 1, `graph ${JSON.stringify(graph)} in dock ${JSON.stringify(dock)}`).toBe(true);
  });

  for (const panel of ['Project', 'Media', 'Layers panel', 'Appearance', 'Export media']) {
    test(`the ${panel} drawer loses no control`, async ({ page }) => {
      await openEditor(page);
      if (panel === 'Appearance') {
        // Appearance needs a selected layer to show its controls.
        await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
        await page.getByRole('button', { name: 'Add layer' }).click();
        await page.getByRole('menuitem', { name: 'Rectangle', exact: true }).click();
        await page.keyboard.press('Escape'); // close the Layers drawer, as a user would
        await expect(page.getByTestId('drawer-scrim')).toHaveCount(0);
      }
      await page.getByRole('button', { name: panel, exact: true }).click();
      await settled(page); // the drawer slides in
      expect(await lostControls(page)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      // The drawer itself fits between the rail and the right edge (its header actions included).
      const drawer = await page.locator('[data-open="true"]').first().boundingBox();
      expect(drawer && drawer.x >= 40 && drawer.x + drawer.width <= 321, `drawer at ${JSON.stringify(drawer)}`).toBe(true);
    });
  }

  test('the top bar stays on screen while the editor scrolls under it', async ({ page }) => {
    await openEditor(page);
    // Scroll whatever scrolls the bar's column (at 320 the shell stacks its regions and scrolls) to
    // the bottom. There must be such a scroller, or there is nothing to stay on screen over.
    const scrolled = await page.getByRole('banner').evaluate((bar) => {
      for (let el = bar.parentElement; el; el = el.parentElement) {
        if (el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) {
          el.scrollTop = el.scrollHeight;
          return el.scrollTop;
        }
      }
      const root = document.scrollingElement!;
      root.scrollTop = root.scrollHeight;
      return root.scrollTop;
    });
    expect(scrolled, 'the editor is taller than 640 px at 320 wide, so it scrolls').toBeGreaterThan(0);
    await settled(page);
    const bar = (await page.getByRole('banner').boundingBox())!;
    expect(bar.y, 'the bar is pinned to the top, not scrolled away').toBeGreaterThanOrEqual(-0.5);
    expect(bar.y).toBeLessThanOrEqual(0.5);
    // And it is the bar a person sees there, not something scrolled over it.
    const file = (await page.getByRole('button', { name: 'File', exact: true }).boundingBox())!;
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('header, [role="banner"]') !== null, [file.x + file.width / 2, file.y + file.height / 2]);
    expect(hit, 'the File menu button is on top at its own position').toBe(true);
  });

  test('the skip link appears on screen when it receives focus', async ({ page }) => {
    // From the keyboard, as it is used: it is the first tab stop and slides in on :focus-visible.
    await page.goto('/');
    await expect(page.getByRole('banner')).toBeVisible();
    const skip = page.getByRole('link', { name: /^Skip to/ });
    await page.keyboard.press('Tab');
    await expect(skip).toBeFocused();
    await settled(page);
    const box = await skip.boundingBox();
    expect(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 320, `skip link at ${JSON.stringify(box)}`).toBe(true);
  });

  test('the inspector drawer, with a layer selected, loses no control', async ({ page }) => {
    await openEditor(page);
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await page.getByRole('button', { name: 'Add layer' }).click();
    await page.getByRole('menuitem', { name: 'Rectangle', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('drawer-scrim')).toHaveCount(0);
    await page.getByRole('button', { name: 'Show inspector' }).click();
    await settled(page);
    expect(await lostControls(page)).toEqual([]);
  });
});
