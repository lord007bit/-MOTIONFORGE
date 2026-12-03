/**
 * R6.1, R6.2, R6.6: direct manipulation in the 3D viewport, and on-demand rendering.
 *
 * - Clicking the picture selects what is under the pointer (an object, a light glyph or a camera
 *   glyph); shift-click adds; clicking empty space clears. The outliner follows.
 * - Dragging a gizmo handle transforms the selection, as **one** undo entry, and the change is in
 *   the document (it survives save and reload).
 * - An idle viewport renders nothing: the render counter on the canvas stays put while nothing
 *   that affects the picture changes, and moves when the picture does (M-15).
 *
 * Positions come from the overlay's own data attributes (CSS pixels relative to the canvas), so
 * the test clicks where the app draws a handle or a glyph, not at a hard-coded pixel.
 */
import { expect, test, type Page } from '@playwright/test';
import { observeFor } from '../support/conditions.js';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 240_000 });

type Vec3 = readonly [number, number, number];
interface Doc {
  readonly compositions: readonly { readonly layers: readonly { readonly kind: string; readonly scene?: {
    readonly objects: readonly { readonly id: string; readonly name: string; readonly transform: { readonly position: Vec3; readonly rotationDeg: Vec3; readonly scale: Vec3 } }[];
    readonly lights: readonly { readonly id: string; readonly transform: { readonly position: Vec3 } }[];
    readonly cameras: readonly { readonly id: string }[];
  } }[] }[];
}
const readDoc = (page: Page) => page.evaluate(() => (window as unknown as { __mfDocument?: unknown }).__mfDocument) as Promise<Doc>;
const scene = async (page: Page) => (await readDoc(page)).compositions[0]!.layers.find((l) => l.kind === 'scene3d')!.scene!;

const canvas = (page: Page) => page.getByTestId('viewport-3d-canvas');
const renders = async (page: Page) => Number(await canvas(page).getAttribute('data-render-count'));
const hierarchy = (page: Page) => page.locator('[aria-label="Scene hierarchy"]');

async function openScene(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.waitForFunction(() => Boolean((window as unknown as { __mfDocument?: unknown }).__mfDocument), null, { timeout: 60_000 });
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: '3D scene' }).click();
  await page.getByTestId('toggle-3d-viewport').click();
  await expect(page.getByTestId('viewport-3d')).toBeVisible();
  await settle(page);
}

/** Wait until the picture on screen is the current one. */
async function settle(page: Page): Promise<void> {
  await expect(page.getByTestId('viewport-3d-draw-state')).toHaveAttribute('data-state', 'drawn', { timeout: 120_000 });
}

/** A canvas-relative CSS point, as page coordinates. */
async function at(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  const box = (await canvas(page).boundingBox())!;
  return { x: box.x + x, y: box.y + y };
}

async function clickCanvas(page: Page, x: number, y: number, modifiers: ('Shift')[] = []): Promise<void> {
  const p = await at(page, x, y);
  await page.mouse.move(p.x, p.y);
  for (const m of modifiers) await page.keyboard.down(m);
  await page.mouse.down();
  await page.mouse.up();
  for (const m of modifiers) await page.keyboard.up(m);
}

/**
 * Dolly out so the default light (3, 5, 4) is in front of the editor camera: at the default orbit
 * distance of 6 the eye is at (3.7, 3, 3.7) and the light is behind it, with no glyph on screen.
 */
async function zoomOut(page: Page): Promise<void> {
  const box = (await canvas(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 500);
  await settle(page);
  await expect(page.locator('[data-target^="light:"]')).toHaveCount(1);
}

async function grab(page: Page, handle: string): Promise<[number, number]> {
  const value = await page.locator(`[data-handle="${handle}"]`).getAttribute('data-grab');
  const [x, y] = value!.split(',').map(Number) as [number, number];
  return [x, y];
}

async function drag(page: Page, from: [number, number], by: [number, number]): Promise<void> {
  const a = await at(page, from[0], from[1]);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i += 1) await page.mouse.move(a.x + (by[0] * i) / 8, a.y + (by[1] * i) / 8);
  await page.mouse.up();
}

test('clicking the picture selects; shift-click adds; empty space clears; the outliner follows', async ({ page }) => {
  await openScene(page);
  await zoomOut(page);
  const box = (await canvas(page).boundingBox())!;
  const objectButton = hierarchy(page).getByRole('button', { name: /Box/ }).first();

  // The default box sits at the orbit target, the centre of the picture.
  await clickCanvas(page, box.width / 2, box.height / 2);
  await expect(objectButton).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-outline^="object:"]')).toHaveCount(1);
  await expect(page.getByRole('group', { name: /translate gizmo for Box/ })).toBeVisible();

  // The light is drawn as a glyph; shift-clicking it adds it to the selection.
  const light = page.locator('[data-target^="light:"]');
  const lx = Number(await light.getAttribute('data-x'));
  const ly = Number(await light.getAttribute('data-y'));
  await clickCanvas(page, lx, ly, ['Shift']);
  await expect(light).toHaveClass(/is-selected/);
  await expect(objectButton).toHaveAttribute('aria-pressed', 'true');
  const lightButton = hierarchy(page).getByRole('button', { name: /directional/ });
  await expect(lightButton).toHaveAttribute('aria-pressed', 'true');

  // A plain click on the camera glyph replaces the selection. Asserted, not conditional: the
  // acceptance criterion names cameras, so a glyph off screen must fail rather than skip.
  const camera = page.locator('[data-target^="camera:"]');
  await expect(camera).toHaveCount(1);
  const cx = Number(await camera.getAttribute('data-x'));
  const cy = Number(await camera.getAttribute('data-y'));
  expect(cx > 0 && cy > 0 && cx < box.width && cy < box.height, `camera glyph at ${String(cx)}, ${String(cy)} in ${String(box.width)}×${String(box.height)}`).toBe(true);
  await clickCanvas(page, cx, cy);
  await expect(camera).toHaveClass(/is-selected/);
  await expect(objectButton).toHaveAttribute('aria-pressed', 'false');
  await expect(hierarchy(page).getByRole('button', { name: /perspective/ })).toHaveAttribute('aria-pressed', 'true');

  // Empty space clears.
  await clickCanvas(page, 12, 12);
  await expect(objectButton).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-outline]')).toHaveCount(0);

  // The outliner selects too, and the picture agrees.
  await objectButton.click();
  await expect(page.locator('[data-outline^="object:"]')).toHaveCount(1);
});

test('a gizmo drag is one undo entry in the document, and survives save and reload', async ({ page }) => {
  await openScene(page);
  const box = (await canvas(page).boundingBox())!;
  await clickCanvas(page, box.width / 2, box.height / 2);
  await expect(page.getByTestId('viewport-3d-gizmo')).toHaveAttribute('data-mode', 'translate');
  const start = (await scene(page)).objects[0]!.transform;

  // Translate along X: one drag, many pointer moves.
  await drag(page, await grab(page, 'translate-x'), [60, 0]);
  await expect.poll(async () => (await scene(page)).objects[0]!.transform.position[0]).not.toBe(start.position[0]);
  const moved = (await scene(page)).objects[0]!.transform;
  expect(Math.abs(moved.position[0] - start.position[0])).toBeGreaterThan(0.2);
  expect(moved.position[1]).toBeCloseTo(start.position[1], 9);
  expect(moved.position[2]).toBeCloseTo(start.position[2], 9);

  // One Ctrl+Z restores the start exactly: the eight moves were one entry.
  await canvas(page).focus();
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await scene(page)).objects[0]!.transform.position[0]).toBe(start.position[0]);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(async () => (await scene(page)).objects[0]!.transform.position[0]).toBe(moved.position[0]);

  // Rotate about Z, then scale uniformly, each one entry.
  await page.getByRole('button', { name: 'rotate', exact: true }).click();
  await settle(page);
  await drag(page, await grab(page, 'rotate-z'), [-30, -40]);
  await expect.poll(async () => (await scene(page)).objects[0]!.transform.rotationDeg[2]).not.toBe(0);
  await page.getByRole('button', { name: 'scale', exact: true }).click();
  await drag(page, await grab(page, 'scale-uniform'), [40, 0]);
  await expect.poll(async () => (await scene(page)).objects[0]!.transform.scale[0]).toBeGreaterThan(1.2);
  const final = (await scene(page)).objects[0]!.transform;
  expect(final.scale[1]).toBeCloseTo(final.scale[0], 9);

  // Escape during a drag cancels it: no change and no entry.
  await page.mouse.move(0, 0);
  const [gx, gy] = await grab(page, 'scale-x');
  const g = await at(page, gx, gy);
  await page.mouse.move(g.x, g.y);
  await page.mouse.down();
  await page.mouse.move(g.x + 50, g.y, { steps: 4 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect((await scene(page)).objects[0]!.transform.scale).toEqual(final.scale);

  // Save, reload, reopen: the transform is the document's.
  await page.getByRole('button', { name: 'Save project' }).click();
  await expect(page.getByText('Project saved.')).toBeVisible();
  await page.reload();
  await page.getByRole('option', { name: /Untitled Project/ }).first().click();
  await page.waitForFunction(() => Boolean((window as unknown as { __mfDocument?: unknown }).__mfDocument), null, { timeout: 60_000 });
  const reloaded = (await scene(page)).objects[0]!.transform;
  expect(reloaded.position).toEqual(final.position);
  expect(reloaded.rotationDeg).toEqual(final.rotationDeg);
  expect(reloaded.scale).toEqual(final.scale);
});

test('a light is moved by dragging its gizmo, with snapping', async ({ page }) => {
  await openScene(page);
  await zoomOut(page);
  const light = page.locator('[data-target^="light:"]');
  await clickCanvas(page, Number(await light.getAttribute('data-x')), Number(await light.getAttribute('data-y')));
  await expect(light).toHaveClass(/is-selected/);
  await page.getByRole('button', { name: 'snap', exact: true }).click();
  const before = (await scene(page)).lights[0]!.transform.position;
  await drag(page, await grab(page, 'translate-y'), [0, -50]);
  await expect.poll(async () => (await scene(page)).lights[0]!.transform.position[1]).not.toBe(before[1]);
  const after = (await scene(page)).lights[0]!.transform.position;
  // Snapped to 0.25 world units.
  expect(Math.abs(((after[1] - before[1]) / 0.25) % 1)).toBeLessThan(1e-9);
});

test('R6.6: an idle viewport renders nothing; a change that affects the picture renders once it settles', async ({ page }) => {
  await openScene(page);
  await settle(page);
  const idle = await renders(page);
  expect(idle).toBeGreaterThan(0);

  // Idle: nothing.
  await observeFor(page, 3000, 'an idle period: no render may happen in three seconds');
  expect(await renders(page)).toBe(idle);

  // Selection is overlay only.
  await hierarchy(page).getByRole('button', { name: /Box/ }).first().click();
  await expect(hierarchy(page).getByRole('button', { name: /Box/ }).first()).toHaveAttribute('aria-pressed', 'true');
  await observeFor(page, 800, 'an absence: selecting does not render the scene');
  expect(await renders(page)).toBe(idle);

  // A playhead move over an unanimated scene does not change the picture.
  const field = page.getByRole('spinbutton', { name: 'Current frame' });
  await field.fill('40');
  await field.blur();
  await expect(field).toHaveValue('40');
  await observeFor(page, 1500, 'an absence: a playhead move over an unanimated scene does not render');
  expect(await renders(page)).toBe(idle);

  // An edit to the scene does, and an orbit does; each settles to a stable count.
  await page.getByRole('button', { name: 'translate X plus' }).first().click();
  await expect.poll(() => renders(page)).toBeGreaterThan(idle);
  await settle(page);
  const afterEdit = await renders(page);
  const box = (await canvas(page).boundingBox())!;
  await drag(page, [20, box.height - 20], [80, 0]);
  await expect.poll(() => renders(page)).toBeGreaterThan(afterEdit);
  await settle(page);
  const settled = await renders(page);
  // Coalesced: an 8-step orbit drag costs far fewer renders than pointer events.
  expect(settled - afterEdit).toBeLessThanOrEqual(8);
  await observeFor(page, 3000, 'an idle period after the orbit: no further renders');
  expect(await renders(page)).toBe(settled);
});

test('orbit drives the picture; the scene camera view draws through the document camera', async ({ page }) => {
  await openScene(page);
  const sample = () => canvas(page).evaluate((c: HTMLCanvasElement) => c.toDataURL());
  const before = await sample();
  await page.getByRole('button', { name: 'top', exact: true }).click();
  await settle(page);
  await expect.poll(sample).not.toBe(before);
  await page.getByRole('button', { name: 'scene camera', exact: true }).click();
  await expect(canvas(page)).toHaveAttribute('data-view', 'camera');
  await settle(page);
  const throughCamera = await sample();
  expect(throughCamera).not.toBe(before);
  await expect(page.getByTestId('viewport-3d-draw-state')).toContainText('Through');
});
