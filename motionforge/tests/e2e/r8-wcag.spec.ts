/**
 * R8.2: WCAG 2.2 AA, measured over what the renovation added (R2–R8).
 *
 * Stage 12 scanned seven states of the application as it was then (first run, workspace, text
 * inspector, export, node graph). Every panel since — effects, the 3D view and scene inspector, model
 * animation, audio, key properties, still export, composition settings, the command palette — is new
 * surface, and the Stage 12 review left "popup/panel state review" open. This file closes it with:
 *
 * 1. **An axe scan** (WCAG 2.0/2.1/2.2 A+AA tags, no rule disabled, nothing excluded) of each of those
 *    states in both themes, and at 320 px.
 * 2. **SC 2.4.11 Focus not obscured (minimum)**, measured: Tab through the whole editor, and for every
 *    element that takes focus, probe its visible box with `elementFromPoint`. Some part of it must be
 *    the element itself, not the sticky top bar, a drawer, a scrim or a toast drawn on top.
 * 3. **SC 2.5.8 Target size (minimum)**, measured: every visible target is at least 24 × 24 CSS px, or
 *    meets the spacing exception (a 24 px circle on its centre touches no other target or circle).
 * 4. **SC 2.4.7 Focus visible and SC 1.4.11 Non-text contrast**, measured over the whole tab order in
 *    both themes: every stop draws an indicator, at 3:1 against its backdrop, in one colour.
 * 5. **SC 1.4.12 Text spacing**, measured: with the criterion's overrides no text is clipped.
 *
 * The checklist these feed is `docs/renovation/R8_RESULTS.md` § R8.2.
 */
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { settled } from '../support/conditions.js';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 300_000 });

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

interface Finding { readonly state: string; readonly id: string; readonly impact: string | null | undefined; readonly nodes: readonly string[] }

async function scan(page: Page, state: string): Promise<Finding[]> {
  const result = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  return result.violations.map((v) => ({ state, id: v.id, impact: v.impact, nodes: v.nodes.map((n) => `${n.target.join(' ')} — ${(n.failureSummary ?? '').split('\n').slice(1).join(' ').trim()}`) }));
}

const setTheme = (page: Page, theme: string) => page.evaluate((t) => { document.documentElement.dataset['theme'] = t; }, theme);
const layersGrid = (page: Page) => page.getByRole('grid', { name: 'Composition layers' });

/** A project with one Solid layer, selected: the inspector, effects and audio sections all show. */
async function projectWithLayer(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Solid', exact: true }).click();
  await layersGrid(page).getByRole('row').first().click();
  await settled(page);
}

for (const theme of ['dark', 'light']) {
  test(`axe finds nothing in the panels and dialogs added since Stage 12 (${theme}) [R8.2]`, async ({ page }) => {
    await projectWithLayer(page);
    await setTheme(page, theme);
    const findings: Finding[] = [];

    // Effects (R5) with one effect open, the audio section (R7) with a clip, and a key (R4).
    await page.getByTestId('add-effect-glow').click();
    await page.getByRole('button', { name: 'Glow parameters', exact: true }).click();
    const audioSection = page.getByRole('button', { name: /^Audio( \d+ clips?)?$/ });
    if ((await audioSection.getAttribute('aria-expanded')) === 'false') await audioSection.click();
    await page.getByTestId('audio-test-tone').click();
    await page.getByRole('button', { name: 'Set Position X keyframe at frame 0', exact: true }).click();
    await settled(page);
    findings.push(...(await scan(page, 'layer: effects, audio, key')));

    await page.keyboard.press('Control+k');
    await expect(page.getByRole('dialog', { name: /^Composition settings — / })).toBeVisible();
    findings.push(...(await scan(page, 'composition settings')));
    await page.keyboard.press('Escape');

    await page.locator('body').click({ position: { x: 5, y: 500 } });
    await page.keyboard.press('F1');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
    findings.push(...(await scan(page, 'command palette')));
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Help' }).click();
    await page.getByRole('menuitem', { name: /Keyboard shortcuts/ }).click();
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
    findings.push(...(await scan(page, 'keyboard shortcuts')));
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Export media', exact: true }).click();
    await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption('still');
    await settled(page);
    findings.push(...(await scan(page, 'export: still (R7)')));
    await page.getByRole('button', { name: 'Export media', exact: true }).click();

    // The 3D view and scene inspector (R6), with the keyboard navigation of R8.2.
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await page.getByRole('button', { name: 'Add layer' }).click();
    await page.getByRole('menuitem', { name: '3D scene' }).click();
    await page.getByTestId('toggle-3d-viewport').click();
    await expect(page.getByTestId('viewport-3d-draw-state')).toHaveAttribute('data-state', 'drawn', { timeout: 120_000 });
    findings.push(...(await scan(page, '3D view and scene inspector')));

    expect(findings).toEqual([]);
  });
}

test('axe finds nothing at 320 px, editor and drawer [R8.2]', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await projectWithLayer(page);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('drawer-scrim')).toHaveCount(0);
  const findings = await scan(page, '320: editor, layer selected');
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await settled(page);
  findings.push(...(await scan(page, '320: Layers drawer')));
  expect(findings).toEqual([]);
});

/**
 * Tab through everything; return each focus stop that is wholly hidden by something else.
 * A stop counts as visible when any of nine points over its on-screen box hits the element itself
 * (or something inside it). Off-screen stops count as hidden: the browser scrolls focus into view,
 * so one left off-screen is under a fixed layer or outside a clipping ancestor.
 */
async function obscuredFocus(page: Page, stops = 400): Promise<string[]> {
  const hidden: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < stops; i += 1) {
    await page.keyboard.press('Tab');
    const r = await page.evaluate(async () => {
      // Judge where focus comes to rest: the skip link, for one, slides in on focus.
      await Promise.race([Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))), new Promise((res) => { setTimeout(res, 1000); })]);
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return { key: 'body', name: 'body', visible: true };
      const path: string[] = [];
      for (let e: Element | null = el; e && path.length < 6; e = e.parentElement) path.push(`${e.tagName}${e.id ? `#${e.id}` : ''}:${[...(e.parentElement?.children ?? [])].indexOf(e)}`);
      const name = `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}"`;
      const b = el.getBoundingClientRect();
      const x0 = Math.max(0, b.left), x1 = Math.min(innerWidth, b.right), y0 = Math.max(0, b.top), y1 = Math.min(innerHeight, b.bottom);
      if (x1 - x0 < 1 || y1 - y0 < 1) return { key: path.join('/'), name: `${name} off-screen at ${Math.round(b.left)},${Math.round(b.top)}`, visible: false };
      let visible = false;
      for (const fx of [0.1, 0.5, 0.9]) for (const fy of [0.1, 0.5, 0.9]) {
        const hit = document.elementFromPoint(x0 + (x1 - x0) * fx, y0 + (y1 - y0) * fy);
        if (hit && (hit === el || el.contains(hit))) visible = true;
      }
      const top = document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2);
      return { key: path.join('/'), name: visible ? name : `${name} under <${top?.tagName.toLowerCase()} class="${top?.className.toString().slice(0, 40)}">`, visible };
    });
    if (seen.has(r.key)) break; // back where we started: the whole cycle has been walked
    seen.add(r.key);
    if (!r.visible) hidden.push(r.name);
  }
  expect(seen.size, 'the walk visited the editor').toBeGreaterThan(20);
  return hidden;
}

for (const [w, h] of [[1440, 900], [320, 640]] as const) {
  test(`every focus stop stays at least partly visible at ${w} px (SC 2.4.11) [R8.2]`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await projectWithLayer(page);
    if (w < 960) {
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('drawer-scrim')).toHaveCount(0);
    }
    await page.locator('body').click({ position: { x: 2, y: h - 2 } });
    expect(await obscuredFocus(page)).toEqual([]);
  });
}

/**
 * Every visible target under 24 × 24 that also fails the spacing exception. Inline links in running
 * text are exempt by the criterion; so are two timeline targets that SC 2.5.8's "equivalent"
 * exception covers: key diamonds (the Key properties fields and the per-property key buttons set the
 * same values; `stage12-key-properties` tests them), layer time bars (the inspector's In / Out /
 * Start frame fields, `r4-layer-timing`) and the 12 px timeline scrollbar (the Current frame field
 * scrolls the view to any frame, tested below). Those equivalents are themselves measured here.
 */
async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const sel = 'button, input:not([type="hidden"]), select, textarea, a[href], [role="slider"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="option"], [tabindex="0"]';
    const all = [...document.querySelectorAll<HTMLElement>(sel)].filter((el) => {
      const b = el.getBoundingClientRect();
      if (b.width === 0 || b.height === 0 || getComputedStyle(el).visibility === 'hidden') return false;
      if (el.closest('[aria-hidden="true"], [hidden], [inert]')) return false;
      if (b.right <= 0 || b.bottom <= 0 || b.left >= innerWidth || b.top >= innerHeight) return false;
      // The skip link sits off-screen until focused.
      if (el.matches('a[href^="#"]') && /^Skip to/.test(el.textContent ?? '')) return false;
      return true;
    });
    // A target nested in another target is part of it (a field's inner stepper is the field's own).
    const targets = all.filter((el) => !all.some((o) => o !== el && o.contains(el) && o.tagName !== 'DIV'));
    // A target's pointer area includes an absolutely positioned ::before / ::after laid over it:
    // the workspace seams are 1 px lines with a 24 px hit area made that way.
    const hitBox = (el: HTMLElement): DOMRect => {
      const b = el.getBoundingClientRect();
      let { left, top, right, bottom } = b;
      for (const pseudo of ['::before', '::after']) {
        const s = getComputedStyle(el, pseudo);
        if (s.content === 'none' || s.position !== 'absolute' || s.pointerEvents === 'none') continue;
        const px = (v: string): number => (v.endsWith('px') ? Number.parseFloat(v) : 0);
        left = Math.min(left, b.left + px(s.left)); top = Math.min(top, b.top + px(s.top));
        right = Math.max(right, b.right - px(s.right)); bottom = Math.max(bottom, b.bottom - px(s.bottom));
      }
      return new DOMRect(left, top, right - left, bottom - top);
    };
    const boxes = targets.map((el) => ({ el, b: hitBox(el) }));
    const exempt = (el: HTMLElement): boolean =>
      el.matches('[data-testid^="key-"], [data-key-id], [data-keyframe]') ||
      // A layer's time bar: the inspector's In / Out / Start frame fields set the same values.
      (el.getAttribute('aria-label') ?? '').includes(' time bar, frames ') ||
      // The timeline's scrollbar: the Current frame field scrolls the view (tested below).
      el.matches('[role="scrollbar"][aria-label="Scroll timeline"]') ||
      (el.tagName === 'A' && getComputedStyle(el).display === 'inline' && (el.parentElement?.textContent ?? '').trim().length > (el.textContent ?? '').trim().length + 20);
    const small = boxes.filter(({ el, b }) => (b.width < 24 - 0.01 || b.height < 24 - 0.01) && !exempt(el));
    const circleHitsRect = (cx: number, cy: number, r: DOMRect): boolean => {
      const nx = Math.max(r.left, Math.min(cx, r.right)), ny = Math.max(r.top, Math.min(cy, r.bottom));
      return (nx - cx) ** 2 + (ny - cy) ** 2 < 12 * 12;
    };
    const failing: string[] = [];
    for (const { el, b } of small) {
      const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
      const crowded = boxes.some(({ el: o, b: ob }) => {
        if (o === el) return false;
        const oSmall = small.some((s) => s.el === o);
        if (oSmall) {
          const ox = ob.left + ob.width / 2, oy = ob.top + ob.height / 2;
          return (ox - cx) ** 2 + (oy - cy) ** 2 < 24 * 24;
        }
        return circleHitsRect(cx, cy, ob);
      });
      if (crowded) failing.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.getAttribute('title') ?? el.textContent ?? '').trim().slice(0, 40)}" ${Math.round(b.width)}×${Math.round(b.height)}`);
    }
    return failing;
  });
}

for (const [w, h] of [[1440, 900], [320, 640]] as const) {
  test(`every target is 24 px or spaced as if it were, at ${w} px (SC 2.5.8) [R8.2]`, async ({ page }) => {
    // The key is set at desktop width, where the inspector is docked; then the window narrows.
    await projectWithLayer(page);
    await page.getByRole('button', { name: 'Set Position X keyframe at frame 0', exact: true }).click();
    await page.setViewportSize({ width: w, height: h });
    if (w < 960) {
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('drawer-scrim')).toHaveCount(0);
    }
    await settled(page);
    expect(await smallTargets(page)).toEqual([]);
  });
}

test('the timeline scrollbar\'s equivalent: typing a frame scrolls the view to it (SC 2.5.8) [R8.2]', async ({ page }) => {
  await projectWithLayer(page);
  const zoomIn = page.getByRole('button', { name: 'Zoom in timeline' });
  for (let i = 0; i < 6 && (await zoomIn.isEnabled()); i += 1) await zoomIn.click();
  const scrollbar = page.getByRole('scrollbar', { name: 'Scroll timeline' });
  await expect(scrollbar).toHaveAttribute('aria-valuenow', '0');
  await expect(scrollbar).not.toHaveAttribute('aria-disabled', 'true'); // zoomed in: there is somewhere to scroll
  const frame = page.getByRole('spinbutton', { name: 'Current frame' });
  const last = Number(await frame.getAttribute('max'));
  await frame.fill(String(last));
  await frame.press('Enter');
  await expect.poll(async () => Number(await scrollbar.getAttribute('aria-valuenow')), { message: 'the view followed the typed frame' }).toBeGreaterThan(0);
  const box = (await page.getByRole('spinbutton', { name: 'Current frame' }).boundingBox())!;
  expect(box.height, 'the equivalent control is itself a 24 px target').toBeGreaterThanOrEqual(24);
});

/**
 * SC 2.4.7 Focus visible and SC 1.4.11 Non-text contrast, measured over the whole tab order: every
 * element that takes focus from the keyboard matches `:focus-visible` and draws an indicator (an
 * outline or a box-shadow ring) that is not there unfocused, in a colour at least 3:1 against the
 * background behind it. Stage 12 checked focus styles in sampled states; this walks every stop.
 */
interface FocusStop { readonly key: string; readonly name: string; readonly problem: string | null; readonly ring: string }

async function focusIndicators(page: Page): Promise<{ stops: number; rings: Set<string>; problems: string[] }> {
  const seen = new Set<string>();
  const rings = new Set<string>();
  const problems: string[] = [];
  for (let i = 0; i < 400; i += 1) {
    await page.keyboard.press('Tab');
    const r = await page.evaluate(async (): Promise<FocusStop | null> => {
      await Promise.race([Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))), new Promise((res) => { setTimeout(res, 300); })]);
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const path: string[] = [];
      for (let e: Element | null = el; e && path.length < 6; e = e.parentElement) path.push(`${e.tagName}:${[...(e.parentElement?.children ?? [])].indexOf(e)}`);
      const name = `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}"`;
      const rgb = (c: string): number[] | null => {
        const m = /rgba?\(([^)]+)\)/.exec(c);
        if (!m) return null;
        const p = m[1]!.split(',').map((v) => Number.parseFloat(v));
        return p.length === 4 && p[3] === 0 ? null : p.slice(0, 3);
      };
      const lum = (c: number[]): number => {
        const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const ratio = (a: number[], b: number[]): number => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
      const ringOf = (e: Element): string | null => {
        const s = getComputedStyle(e);
        if (s.outlineStyle !== 'none' && Number.parseFloat(s.outlineWidth) > 0) return s.outlineColor;
        if (s.boxShadow !== 'none') {
          // The ring is the shadow's last (outermost) colour; any before it is a gap in the backdrop colour.
          const colours = s.boxShadow.match(/rgba?\([^)]+\)/g) ?? [];
          return colours[colours.length - 1] ?? null;
        }
        return null;
      };
      /** The colour behind the element: its ancestors' backgrounds, translucent ones composited. */
      const backdrop = (e: Element): number[] => {
        const layers: number[][] = [];
        for (let a: Element | null = e.parentElement; a; a = a.parentElement) {
          const m = /rgba?\(([^)]+)\)/.exec(getComputedStyle(a).backgroundColor);
          if (!m) continue;
          const p = m[1]!.split(',').map((v) => Number.parseFloat(v));
          const alpha = p.length === 4 ? p[3]! : 1;
          if (alpha === 0) continue;
          layers.push([p[0]!, p[1]!, p[2]!, alpha]);
          if (alpha === 1) break;
        }
        let out = [255, 255, 255];
        for (const [r, g, b, alpha] of layers.reverse()) out = [r!, g!, b!].map((v, k) => v * alpha! + out[k]! * (1 - alpha!));
        return out;
      };
      if (!el.matches(':focus-visible')) return { key: path.join('/'), name, problem: 'does not match :focus-visible', ring: '' };
      const focused = ringOf(el);
      el.blur();
      const unfocused = ringOf(el);
      el.focus();
      if (!focused || focused === unfocused) return { key: path.join('/'), name, problem: 'draws no focus indicator', ring: '' };
      const colour = rgb(focused);
      if (!colour) return { key: path.join('/'), name, problem: `indicator colour ${focused} is transparent`, ring: focused };
      const contrast = ratio(colour, backdrop(el));
      return { key: path.join('/'), name, problem: contrast < 3 ? `indicator ${focused} is ${contrast.toFixed(2)}:1 against its backdrop` : null, ring: focused };
    });
    if (!r) continue;
    if (seen.has(r.key)) break;
    seen.add(r.key);
    if (r.ring) rings.add(r.ring);
    if (r.problem) problems.push(`${r.name} ${r.problem}`);
  }
  return { stops: seen.size, rings, problems };
}

for (const theme of ['dark', 'light']) {
  test(`every focus stop draws a visible indicator at 3:1 (${theme}) (SC 2.4.7, 1.4.11) [R8.1, R8.2]`, async ({ page }) => {
    await projectWithLayer(page);
    await setTheme(page, theme);
    await page.locator('body').click({ position: { x: 2, y: 898 } });
    const { stops, rings, problems } = await focusIndicators(page);
    expect(stops, 'the walk visited the editor').toBeGreaterThan(60);
    expect(problems).toEqual([]);
    // Consistency (R8.1): one focus colour across the product, the theme's accent.
    expect([...rings], 'one focus colour').toHaveLength(1);
  });
}

/**
 * SC 1.4.12 Text spacing, measured: with the criterion's overrides (line height 1.5, paragraph
 * spacing 2 em, letter spacing 0.12 em, word spacing 0.16 em) no text in the editor is cut off by
 * a box that clips it. Text that is visually hidden for screen readers (a 1 px box) is skipped.
 */
test('the criterion\'s text spacing cuts off no text (SC 1.4.12) [R8.2]', async ({ page }) => {
  await projectWithLayer(page);
  await page.addStyleTag({ content: '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }' });
  await settled(page);
  const clipped = await page.evaluate(() => {
    const out: string[] = [];
    let checked = 0;
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      const b = el.getBoundingClientRect();
      if (b.width <= 1 || b.height <= 1) continue; // not rendered, or visually hidden for screen readers
      if (el.closest('[aria-hidden="true"], [hidden], [inert]')) continue;
      if (![...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').trim())) continue;
      checked += 1;
      const s = getComputedStyle(el);
      const clipX = (s.overflowX === 'hidden' || s.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 1;
      const clipY = (s.overflowY === 'hidden' || s.overflowY === 'clip') && el.scrollHeight > el.clientHeight + 1;
      if (clipX || clipY) out.push(`<${el.tagName.toLowerCase()}> "${(el.textContent ?? '').trim().slice(0, 40)}" ${el.scrollWidth}×${el.scrollHeight} in ${el.clientWidth}×${el.clientHeight}`);
    }
    return { out, checked };
  });
  expect(clipped.checked, 'the scan saw the editor\'s text').toBeGreaterThan(50);
  expect(clipped.out).toEqual([]);
});
