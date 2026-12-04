import { expect, test, type Page } from '@playwright/test';
import { waitForPresented } from '../support/preview-presented.js';
import { historyKey } from '../support/conditions.js';

/**
 * R5.3 / R5.4 UI reachability: the new effects (glow, gradient ramp, fill, tint), the presets, the
 * effect colours and option switches, and track mattes from both the inspector and the layer row.
 *
 * Every control is driven through the UI, its effect on the canonical document is read back
 * (`window.__mfDocument`), and the preview's pixels are checked, so a control that wrote the
 * document but did not reach the renderer fails here. The exact GPU↔reference agreement of each
 * effect and matte mode is the parity suite's job (`tests/gpu/reference-comparison.spec.ts`); the
 * values asserted here are the closed-form results of `docs/specs/effects-and-blending.md` §3.2 and
 * §5.6 for an opaque full-frame solid, ±3 per channel for the preview's 8-bit canvas readback.
 */

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 120_000 });

interface Rgba { r: number; g: number; b: number; a: number }
interface DocLayer {
  id: string;
  name: string;
  kind: string;
  visible: boolean;
  matte?: { layerId: string; mode: string };
  effects?: { id: string; type: string; enabled: boolean; opacity: number; params: Record<string, number>; color?: Rgba; secondaryColor?: Rgba }[];
}

/** A layer row's accessible name starts with the layer name; "Solid 1" must not match "Solid 10". */
const rowName = (name: string) => new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`);
const layersPanel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');

async function layers(page: Page): Promise<DocLayer[]> {
  return page.evaluate(() => (window as unknown as { __mfDocument: { compositions: { layers: unknown[] }[] } }).__mfDocument.compositions[0]!.layers as never);
}
const layerNamed = async (page: Page, name: string): Promise<DocLayer> => (await layers(page)).find((l) => l.name === name)!;

/** A 320×180 composition (cheap on SwiftShader) with one full-frame red solid, selected. */
async function setUp(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: /^Composition settings — Composition 1$/ });
  await dialog.getByLabel('Width', { exact: true }).fill('320');
  await dialog.getByLabel('Height', { exact: true }).fill('180');
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(dialog).toBeHidden();
  await addSolid(page, '#ff0000', 2000);
}

/** A `size`² solid of `hex`, added on top, selected, and centred on the 320×180 frame. */
async function addSolid(page: Page, hex: string, size: number): Promise<void> {
  const before = new Set((await layers(page).catch(() => [] as DocLayer[])).map((l) => l.id));
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Solid', exact: true }).click();
  await expect(layersPanel(page).getByRole('row')).toHaveCount(before.size + 1);
  // Adding does not select it: pick the new layer's row by name.
  const added = (await layers(page)).find((l) => !before.has(l.id))!;
  await layersPanel(page).getByRole('row', { name: rowName(added.name) }).click();
  await expect(page.getByTestId('effects-panel')).toHaveAttribute('data-layer-id', added.id);
  const fill = async (name: string, value: number) => {
    const f = page.getByRole('spinbutton', { name, exact: true });
    await f.fill(String(value));
    await f.press('Enter');
  };
  await fill('Size X', size);
  await fill('Size Y', size);
  // Centred: new layers cascade from an offset, which would leave a "full-frame" solid short.
  await fill('Anchor X', size / 2);
  await fill('Anchor Y', size / 2);
  await fill('X', 160);
  await fill('Y', 90);
  const colour = page.getByRole('textbox', { name: 'Colour', exact: true });
  await colour.fill(hex);
  await colour.press('Enter');
}

/** Expand an effect's parameter body (collapsed by default). */
async function openEffect(page: Page, id: string, label: string): Promise<void> {
  const toggle = page.getByTestId(`effect-item-${id}`).getByRole('button', { name: `${label} parameters`, exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

async function undo(page: Page): Promise<void> {
  await historyKey(page, 'Control+z');
}

/**
 * Pixels of the preview canvas at composition coordinates (the canvas is the 320×180 frame at the
 * device scale), read in the page — copying the whole canvas out per read is too slow to poll.
 * Waits for the current document to be drawn and presented first.
 */
async function sample(page: Page, points: readonly (readonly [number, number])[]): Promise<number[][]> {
  const canvas = page.locator('canvas[data-render-status]');
  await expect(canvas).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });
  const read = (pts: readonly (readonly [number, number])[]) => page.evaluate((p) => {
    const c = document.querySelector('canvas[data-render-status]') as HTMLCanvasElement;
    const scratch = document.createElement('canvas');
    scratch.width = c.width;
    scratch.height = c.height;
    const ctx = scratch.getContext('2d')!;
    ctx.drawImage(c, 0, 0);
    const k = c.width / 320;
    return p.map(([x, y]) => {
      const d = ctx.getImageData(Math.min(c.width - 1, Math.round(x * k)), Math.min(c.height - 1, Math.round(y * k)), 1, 1).data;
      return [d[0]!, d[1]!, d[2]!];
    });
  }, pts as [number, number][]);
  await waitForPresented(page, async () => String(await read([[160, 90]])));
  return read(points);
}

const centre = async (page: Page) => (await sample(page, [[160, 90]]))[0]!;
const near = (a: readonly number[], b: readonly number[], tol = 3) => a.every((v, i) => Math.abs(v - b[i]!) <= tol);

/** How many canvas pixels are "the red solid", and how many there are: the matte tests count them. */
async function redCount(page: Page): Promise<{ red: number; total: number }> {
  await sample(page, []);
  return page.evaluate(() => {
    const c = document.querySelector('canvas[data-render-status]') as HTMLCanvasElement;
    const scratch = document.createElement('canvas');
    scratch.width = c.width;
    scratch.height = c.height;
    const ctx = scratch.getContext('2d')!;
    ctx.drawImage(c, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let red = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! > 200 && d[i + 1]! < 60 && d[i + 2]! < 60) red += 1;
    return { red, total: d.length / 4 };
  });
}

const POLL = { timeout: 20_000 };

/** sRGB encode of a linear value, to 8 bits: the closed-form expectations below. */
const encode8 = (v: number) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
/** The linear ramp's t at composition point p for start (0, 0) → end (320, 180). */
const rampT = (x: number, y: number) => Math.min(1, Math.max(0, (x * 320 + y * 180) / (320 * 320 + 180 * 180)));

test.describe('R5 effects: glow, gradient ramp, fill, tint', () => {
  test('fill and tint: colours from the UI reach the document and the preview, and undo [GAP-07]', async ({ page }) => {
    await setUp(page);
    const panel = page.getByTestId('effects-panel');
    expect(near(await centre(page), [255, 0, 0]), 'the red solid').toBe(true);

    // Fill: default white at full strength replaces the colour.
    await panel.getByTestId('add-effect-fill').click();
    let solid = (await layers(page))[0]!;
    const fill = solid.effects![0]!;
    expect(fill.type).toBe('fill');
    await expect.poll(() => centre(page).then(String), POLL).toBe('255,255,255');

    // Its colour and opacity: blue at ½ is a linear-light mix, (½, 0, ½) → encode(½) = 188.
    await openEffect(page, fill.id, 'Fill');
    await panel.getByTestId(`effect-colour-${fill.id}-color`).fill('#0000ff');
    await panel.getByTestId(`effect-colour-alpha-${fill.id}-color`).fill('0.5');
    solid = (await layers(page))[0]!;
    expect(solid.effects![0]!.color).toEqual({ r: 0, g: 0, b: 1, a: 0.5 });
    await expect.poll(async () => String(await centre(page)), POLL).toMatch(/^(18[5-9]|19[01]),[0-3],(18[5-9]|19[01])$/);

    // Tint after it: luminance maps black → green. L of linear (½, 0, ½) is ½·(0.2126 + 0.0722)
    // = 0.1424, so the result is (0, encode(0.1424), 0) = (0, 105, 0).
    await panel.getByTestId('add-effect-tint').click();
    const tint = (await layers(page))[0]!.effects![1]!;
    expect(tint.type).toBe('tint');
    await openEffect(page, tint.id, 'Tint');
    await panel.getByTestId(`effect-colour-${tint.id}-secondaryColor`).fill('#00ff00');
    expect((await layers(page))[0]!.effects![1]!.secondaryColor).toEqual({ r: 0, g: 1, b: 0, a: 1 });
    await expect.poll(() => centre(page).then((c) => near(c, [0, 105, 0], 4)), POLL).toBe(true);

    // Disabling the tint goes back to the fill's result; undo re-enables it.
    await panel.getByTestId(`effect-item-${tint.id}`).getByRole('button', { name: /^Disable Tint$/ }).click();
    await expect.poll(async () => String(await centre(page)), POLL).toMatch(/^(18[5-9]|19[01]),[0-3],(18[5-9]|19[01])$/);
    await undo(page);
    expect((await layers(page))[0]!.effects![1]!.enabled).toBe(true);
    await expect.poll(() => centre(page).then((c) => near(c, [0, 105, 0], 4)), POLL).toBe(true);
  });

  test('gradient ramp: spans the composition, the shape switch writes the document [GAP-07]', async ({ page }) => {
    await setUp(page);
    const panel = page.getByTestId('effects-panel');
    await panel.getByTestId('add-effect-gradient-ramp').click();
    const ramp = (await layers(page))[0]!.effects![0]!;
    expect(ramp.type).toBe('gradient-ramp');
    // A new ramp spans its composition: (0, 0) → (320, 180).
    expect([ramp.params['startX'], ramp.params['startY'], ramp.params['endX'], ramp.params['endY']]).toEqual([0, 0, 320, 180]);
    // Black → white in linear light: the top-left is black, the bottom-right white, the middle
    // encode(½) = 188.
    // Linear: the projection onto start → end, t = (p − s)·(e − s) / |e − s|², black → white in
    // linear light. Near the top-left corner t ≈ 0.002 (encode = 6), the middle encode(½) = 188, and
    // halfway along the top edge t = 51200 / 134800 = 0.380 → 166.
    const points = [[0.5, 0.5], [319.5, 179.5], [160, 90], [160, 0.5], [80, 135]] as const;
    const got = await sample(page, points);
    // `sample` reads canvas pixel px = round(x·k). The frame is rendered at composition size and
    // scaled up to the canvas, so that pixel shows composition texel floor((px + ½) / k), centred
    // ½ further on. Compare against the ramp there: at a fit zoom that is not a whole number (150 %
    // once the R8 dock grows with a 1000 px window) the pixel nearest (0.5, 0.5) shows texel 1, and
    // the sRGB curve is steep enough near black for that to move the value from 6 to 17.
    const k = await page.locator('canvas[data-render-status]').evaluate((c) => (c as HTMLCanvasElement).width / 320);
    const at = (u: number, max: number) => Math.min(max - 1, Math.floor((Math.min(max * k - 1, Math.round(u * k)) + 0.5) / k)) + 0.5;
    points.forEach(([x, y], i) => {
      const v = encode8(rampT(at(x, 320), at(y, 180)));
      expect(near(got[i]!, [v, v, v], 3), `linear ramp at (${String(x)}, ${String(y)}): ${String(got[i])} vs ${String(v)}`).toBe(true);
    });
    expect(encode8(rampT(160, 90))).toBe(188);

    // The shape is a switch (an option param, not a slider): Radial from the top-left corner.
    await openEffect(page, ramp.id, 'Gradient Ramp');
    await panel.getByTestId(`param-option-${ramp.id}-shape-1`).click();
    expect((await layers(page))[0]!.effects![0]!.params['shape']).toBe(1);
    await expect(panel.getByTestId(`param-option-${ramp.id}-shape-1`)).toHaveAttribute('aria-pressed', 'true');
    // Radial: distance from the start over |e − s| = 367.2. Halfway along the top edge that is
    // 160 / 367.2 = 0.436 → encode = 177; at the centre it is ½ again.
    await expect.poll(async () => String((await sample(page, [[160, 0.5]]))[0]), POLL).toMatch(/^(17[4-9]|180),/);
    const [rTop, rMid] = await sample(page, [[160, 0.5], [160, 90]]);
    expect(near(rTop!, [177, 177, 177], 3), `radial top-middle ${String(rTop)}`).toBe(true);
    expect(near(rMid!, [188, 188, 188], 3), `radial centre ${String(rMid)}`).toBe(true);
    await undo(page);
    expect((await layers(page))[0]!.effects![0]!.params['shape']).toBe(0);
  });

  test('glow brightens the surroundings of a bright layer; presets add their stacks [GAP-07]', async ({ page }) => {
    await setUp(page);
    // A small white square on top of a black background (the red solid recoloured).
    const background = (await layers(page))[0]!;
    const colour = page.getByRole('textbox', { name: 'Colour', exact: true });
    await colour.fill('#000000');
    await colour.press('Enter');
    await addSolid(page, '#ffffff', 40);
    const square = (await layers(page)).find((l) => l.id !== background.id)!;
    const panel = page.getByTestId('effects-panel');
    await expect(panel).toHaveAttribute('data-layer-id', square.id);

    expect(near(await centre(page), [255, 255, 255]), 'the square is centred').toBe(true);
    // 24 px right of centre: 4 px outside the 40 px square (its edge is at +20). With sigma = r/3 = 4
    // the glow there is about ½·erfc(4 / (4√2)) = 0.16 linear → ~110; without it, black.
    const probe = async () => (await sample(page, [[184, 90]]))[0]![0]!;
    expect(await probe(), 'black outside the square').toBeLessThanOrEqual(3);

    await panel.getByTestId('add-effect-glow').click();
    const glow = (await layers(page)).find((l) => l.id === square.id)!.effects![0]!;
    expect(glow.type).toBe('glow');
    expect(glow.params).toMatchObject({ radius: 12, threshold: 0.5, intensity: 1 });
    await expect.poll(probe, { ...POLL, message: 'the glow reaches past the square' }).toBeGreaterThan(60);
    expect(await probe(), 'and fades with the gaussian tail').toBeLessThan(160);
    expect(near(await centre(page), [255, 255, 255]), 'the square stays white').toBe(true);

    // Removing it removes the light.
    await panel.getByTestId(`effect-item-${glow.id}`).getByRole('button', { name: 'Remove Glow' }).click();
    await expect.poll(probe, POLL).toBeLessThanOrEqual(3);

    // Presets: one click adds the whole stack, in order, with its colours.
    await panel.getByTestId('add-preset-neon').click();
    let stack = (await layers(page)).find((l) => l.id === square.id)!.effects!;
    expect(stack.map((e) => e.type)).toEqual(['fill', 'glow']);
    expect(stack[0]!.color).toEqual({ r: 0.1, g: 1, b: 0.85, a: 1 });
    await panel.getByTestId('add-preset-duotone').click();
    stack = (await layers(page)).find((l) => l.id === square.id)!.effects!;
    expect(stack.map((e) => e.type)).toEqual(['fill', 'glow', 'tint']);
    // One undo entry per preset.
    await undo(page);
    expect((await layers(page)).find((l) => l.id === square.id)!.effects!.map((e) => e.type)).toEqual(['fill', 'glow']);
  });
});

test.describe('R5 track mattes', () => {
  test('set from the inspector and the layer row; every mode renders; clearing re-shows the matte [GAP-07]', async ({ page }) => {
    await setUp(page);
    const fill = (await layers(page))[0]!;
    // The matte: a 60×60 white solid in the middle, added above the red one.
    await addSolid(page, '#ffffff', 60);
    const matteLayer = (await layers(page)).find((l) => l.id !== fill.id)!;
    expect(near(await centre(page), [255, 255, 255]), 'the matte square is centred').toBe(true);

    // Select the red solid; its inspector offers the other layer.
    await layersPanel(page).getByRole('row', { name: rowName(fill.name) }).click();
    const panel = page.getByTestId('effects-panel');
    await expect(panel).toHaveAttribute('data-layer-id', fill.id);
    const all = (await redCount(page)).total;
    await expect(panel.getByTestId('track-matte-mode')).toBeDisabled();
    await panel.getByTestId('track-matte-layer').selectOption(matteLayer.id);

    let red = await layerNamed(page, fill.name);
    expect(red.matte).toEqual({ layerId: matteLayer.id, mode: 'alpha' });
    expect((await layerNamed(page, matteLayer.name)).visible, 'choosing a matte hides it').toBe(false);
    await expect(layersPanel(page).getByTestId(`layer-matte-${fill.id}`)).toBeVisible();
    await expect(layersPanel(page).getByTestId(`layer-matte-source-${matteLayer.id}`)).toBeVisible();

    // Alpha: the red shows only inside the 60×60 square (scaled to the canvas).
    const counts: Record<string, number> = {};
    const settle = async (expected: (n: number) => boolean) => {
      await expect.poll(async () => expected((await redCount(page)).red), POLL).toBe(true);
      return (await redCount(page)).red;
    };
    counts['alpha'] = await settle((n) => n > 0 && n < all * 0.2);
    const square = counts['alpha'];

    // Alpha inverted, from the inspector: everything but the square.
    await panel.getByTestId('track-matte-mode').selectOption('alpha-inverted');
    expect((await layerNamed(page, fill.name)).matte?.mode).toBe('alpha-inverted');
    counts['alpha-inverted'] = await settle((n) => n > all * 0.8);
    expect(Math.abs(counts['alpha-inverted'] + square - all), `inverted + alpha cover the frame (${JSON.stringify(counts)}, ${String(all)})`).toBeLessThan(all * 0.02);

    // Luma, from the layer row's badge menu: white is bright, so luma matches alpha here.
    await layersPanel(page).getByTestId(`layer-matte-${fill.id}`).click();
    await page.getByRole('menuitem', { name: /Luma matte from/ }).click();
    expect((await layerNamed(page, fill.name)).matte?.mode).toBe('luma');
    counts['luma'] = await settle((n) => Math.abs(n - square) < all * 0.01);
    await layersPanel(page).getByTestId(`layer-matte-${fill.id}`).click();
    await page.getByRole('menuitem', { name: /Luma inverted from/ }).click();
    counts['luma-inverted'] = await settle((n) => Math.abs(n - counts['alpha-inverted']!) < all * 0.01);
    await expect(layersPanel(page).getByTestId(`layer-matte-${fill.id}`)).toHaveAccessibleName(/^Track matte: Luma inverted from /);

    // Clearing re-shows the matte layer (it is no longer used) and the full red returns.
    await panel.getByTestId('track-matte-layer').selectOption('');
    red = await layerNamed(page, fill.name);
    expect(red.matte).toBeUndefined();
    expect((await layerNamed(page, matteLayer.name)).visible).toBe(true);
    await expect(layersPanel(page).getByTestId(`layer-matte-${fill.id}`)).toHaveCount(0);

    // Undo brings the matte back, hidden again.
    await undo(page);
    expect((await layerNamed(page, fill.name)).matte).toEqual({ layerId: matteLayer.id, mode: 'luma-inverted' });
    expect((await layerNamed(page, matteLayer.name)).visible).toBe(false);
  });

  test('a single layer gets the empty state, not a dead control', async ({ page }) => {
    await setUp(page);
    const panel = page.getByTestId('effects-panel');
    await expect(panel.getByTestId('track-matte-empty')).toBeVisible();
    await expect(panel.getByTestId('track-matte-layer')).toHaveCount(0);
  });
});
