/**
 * R4.5 (GAP-04): work area, loop and markers.
 *
 * Acceptance: "work area and loop are respected by playback" (here) and "export can use the work
 * area as its range" (J8 in journeys.spec.ts). Keyboard equivalents of every drag in the strip:
 *   work-area edge drag  → B / N at the playhead
 *   work-area body drag  → Alt+←/→ (Shift ×10) on the focused band
 *   marker drag          → Alt+←/→ on the focused marker
 * Each gesture is one undo entry.
 */
import { expect, test, type Page } from '@playwright/test';
import { observeFor } from '../support/conditions.js';

test.use({
  launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'] },
  viewport: { width: 1600, height: 1000 },
});

interface DocLike {
  compositions: Array<{ workArea?: { start: number; end: number }; markers?: Array<{ id: string; frame: number; name: string }> }>;
}
const readDoc = (page: Page) => page.evaluate(() => (window as unknown as { __mfDocument: DocLike }).__mfDocument);
const workArea = async (page: Page) => (await readDoc(page)).compositions[0]!.workArea ?? null;
const markers = async (page: Page) => ((await readDoc(page)).compositions[0]!.markers ?? []).map((m) => [m.frame, m.name] as const);
const ruler = (page: Page) => page.getByRole('slider', { name: 'Playhead position' });
const playheadAt = async (page: Page) => Number(await ruler(page).getAttribute('aria-valuenow'));

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByTestId('marker-strip')).toBeVisible();
}

async function setPlayhead(page: Page, frame: number): Promise<void> {
  await ruler(page).focus();
  await page.keyboard.press('Home');
  for (let i = 0; i < Math.floor(frame / 10); i += 1) await page.keyboard.press('Shift+ArrowRight');
  for (let i = 0; i < frame % 10; i += 1) await page.keyboard.press('ArrowRight');
  await expect(ruler(page)).toHaveAttribute('aria-valuenow', String(frame));
}

/** Press a timeline shortcut with the panel focused (not the ruler, whose keys move the playhead). */
async function timelineKey(page: Page, key: string): Promise<void> {
  await page.getByTestId('timeline').focus();
  await page.keyboard.press(key);
}

const undo = async (page: Page) => { await page.getByTestId('timeline').focus(); await page.keyboard.press('Control+z'); };

test('work area by keyboard: B / N at the playhead, Alt+arrows slide, Delete clears; one undo entry each', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page);
  await setPlayhead(page, 20);
  await timelineKey(page, 'b');
  expect(await workArea(page)).toEqual({ start: 20, end: 300 });
  await setPlayhead(page, 49);
  await timelineKey(page, 'n');
  expect(await workArea(page), 'the end includes the playhead frame').toEqual({ start: 20, end: 50 });
  const band = page.getByRole('button', { name: 'Work area, frames 20 to 49' });
  await expect(band).toBeVisible();

  await band.focus();
  await page.keyboard.press('Shift+Alt+ArrowRight');
  await page.keyboard.press('Alt+ArrowLeft');
  expect(await workArea(page)).toEqual({ start: 29, end: 59 });
  await expect(page.getByRole('slider', { name: 'Playhead position' }), 'Alt+arrows on the band do not scrub').toHaveAttribute('aria-valuenow', '49');

  await undo(page);
  expect(await workArea(page)).toEqual({ start: 30, end: 60 });
  await undo(page);
  expect(await workArea(page)).toEqual({ start: 20, end: 50 });

  await page.getByRole('button', { name: 'Work area, frames 20 to 49' }).focus();
  await page.keyboard.press('Delete');
  expect(await workArea(page)).toBeNull();
  await expect(page.getByTestId('work-area')).toHaveCount(0);
  await undo(page);
  expect(await workArea(page)).toEqual({ start: 20, end: 50 });
});

test('playback stays inside the work area: plays from its start, stops on its end, loops with L', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page);
  await setPlayhead(page, 10);
  await timelineKey(page, 'b');
  await setPlayhead(page, 14);
  await timelineKey(page, 'n');
  expect(await workArea(page)).toEqual({ start: 10, end: 15 });

  // Outside the work area (frame 100): play starts at the work area and stops on its last frame.
  await setPlayhead(page, 100);
  const play = page.getByRole('button', { name: 'Play', exact: true });
  await play.click();
  await expect(page.getByRole('button', { name: 'Play', exact: true }), 'playback ended by itself').toBeVisible({ timeout: 5_000 });
  expect(await playheadAt(page)).toBe(14);

  // Loop: L toggles the transport's Loop button; the playhead never leaves 10–14 and keeps going.
  await timelineKey(page, 'l');
  await expect(page.getByRole('button', { name: 'Loop playback' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  const seen = new Set<number>();
  for (let i = 0; i < 25; i += 1) {
    seen.add(await playheadAt(page));
    await observeFor(page, 40, 'sample the playing playhead about once a frame for a second');
  }
  await expect(page.getByRole('button', { name: 'Pause', exact: true }), 'still playing after a second: it looped').toBeVisible();
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  const frames = [...seen];
  expect(frames.every((f) => f >= 10 && f <= 14), `frames seen: ${String(frames.sort((a, b) => a - b))}`).toBe(true);
  expect(frames.length, 'it moved').toBeGreaterThan(1);
});

test('markers: M adds, J / K jump, Alt+arrows and drag move, F2 renames, Delete removes', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page);
  await setPlayhead(page, 30);
  await timelineKey(page, 'm');
  await setPlayhead(page, 90);
  await timelineKey(page, 'm');
  await timelineKey(page, 'm'); // a double press: refused, not a hidden second marker
  expect(await markers(page)).toEqual([[30, ''], [90, '']]);

  await setPlayhead(page, 60);
  await timelineKey(page, 'k');
  expect(await playheadAt(page)).toBe(90);
  await timelineKey(page, 'j');
  expect(await playheadAt(page)).toBe(30);

  // Keyboard move and rename.
  const m30 = page.getByRole('button', { name: 'Marker at frame 30' });
  await m30.focus();
  await page.keyboard.press('Alt+ArrowRight');
  expect(await markers(page)).toEqual([[31, ''], [90, '']]);
  await page.getByRole('button', { name: 'Marker at frame 31' }).focus();
  await page.keyboard.press('F2');
  const name = page.getByRole('textbox', { name: 'Name of the marker at frame 31' });
  await expect(name).toBeFocused();
  await name.fill('Beat');
  await name.press('Enter');
  expect(await markers(page)).toEqual([[31, 'Beat'], [90, '']]);

  // Pointer: click goes to the marker; a drag moves it by whole frames (Alt: no snapping).
  await setPlayhead(page, 0);
  const m90 = page.getByRole('button', { name: 'Marker at frame 90' });
  await m90.click();
  expect(await playheadAt(page)).toBe(90);
  const zoom = await page.evaluate(() => {
    const ticks = [...document.querySelectorAll('[data-testid="timeline-ruler"] [data-frame]')] as HTMLElement[];
    const a = ticks[0]!; const b = ticks[1]!;
    return (b.getBoundingClientRect().x - a.getBoundingClientRect().x) / (Number(b.dataset['frame']) - Number(a.dataset['frame']));
  });
  const box = (await m90.boundingBox())!;
  await page.keyboard.down('Alt');
  await page.mouse.move(box.x + 1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 1 + 10 * zoom, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  expect(await markers(page)).toEqual([[31, 'Beat'], [100, '']]);
  await undo(page);
  expect(await markers(page), 'the drag is one undo entry').toEqual([[31, 'Beat'], [90, '']]);

  await page.getByRole('button', { name: 'Marker “Beat” at frame 31' }).focus();
  await page.keyboard.press('Delete');
  expect(await markers(page)).toEqual([[90, '']]);
});

test('work area by pointer: drag an edge to resize, the body to slide; each drag one undo entry', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page);
  await setPlayhead(page, 20);
  await timelineKey(page, 'b');
  await setPlayhead(page, 59);
  await timelineKey(page, 'n');
  expect(await workArea(page)).toEqual({ start: 20, end: 60 });
  await setPlayhead(page, 0); // the playhead is a snap target; keep it away

  const band = page.getByTestId('work-area');
  const zoom = await page.evaluate(() => {
    const ticks = [...document.querySelectorAll('[data-testid="timeline-ruler"] [data-frame]')] as HTMLElement[];
    const a = ticks[0]!; const b = ticks[1]!;
    return (b.getBoundingClientRect().x - a.getBoundingClientRect().x) / (Number(b.dataset['frame']) - Number(a.dataset['frame']));
  });
  const drag = async (x: number, y: number, dx: number) => {
    await page.keyboard.down('Alt');
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
  };
  let b = (await band.boundingBox())!;
  // The end handle straddles the right edge.
  await drag(b.x + b.width - 1, b.y + b.height / 2, 10 * zoom);
  expect(await workArea(page)).toEqual({ start: 20, end: 70 });
  b = (await band.boundingBox())!;
  await drag(b.x + b.width / 2, b.y + b.height / 2, -5 * zoom);
  expect(await workArea(page)).toEqual({ start: 15, end: 65 });
  await undo(page);
  expect(await workArea(page)).toEqual({ start: 20, end: 70 });
  await undo(page);
  expect(await workArea(page)).toEqual({ start: 20, end: 60 });
});

/**
 * BUG-30: three of the four transport buttons drew nothing on a system without a font carrying the
 * Unicode media glyphs (⏮ ⏵ ⏭) — the Linux CI image among them. Every transport button now draws an
 * SVG icon; this checks each one has visible ink, not merely an accessible name.
 */
test('every transport button draws a visible icon [BUG-30]', async ({ page }) => {
  await open(page);
  const names = ['Go to start', 'Step back one frame', 'Play', 'Step forward one frame', 'Go to end', 'Loop playback', 'Set work area start at playhead', 'Set work area end at playhead', 'Add marker at playhead'];
  for (const name of names) {
    const button = page.getByRole('button', { name, exact: true });
    const ink = await button.evaluate((el) => {
      const svg = el.querySelector('svg');
      if (!svg) return { w: 0, h: 0, colour: '' };
      const r = svg.getBoundingClientRect();
      return { w: r.width, h: r.height, colour: getComputedStyle(svg).fill };
    });
    expect(ink.w, `${name}: icon width`).toBeGreaterThanOrEqual(10);
    expect(ink.h, `${name}: icon height`).toBeGreaterThanOrEqual(10);
    expect(ink.colour, `${name}: icon is painted`).not.toMatch(/^(none|transparent|rgba\(0, 0, 0, 0\))$/);
  }
});

test('the shortcuts dialog lists the timeline keys (UX track: a keyboard map)', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Help' }).click();
  await page.getByRole('menuitem', { name: /Keyboard shortcuts/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(dialog).toBeVisible();
  const timeline = dialog.locator('section').filter({ has: page.getByRole('heading', { name: 'Timeline', exact: true }) });
  for (const label of ['Work area start / end at the playhead', 'Add a marker at the playhead', 'Previous / next marker', 'Loop playback', 'Trim focused layer bar in / out to the playhead']) {
    await expect(timeline.getByText(label, { exact: true })).toBeVisible();
  }
});
