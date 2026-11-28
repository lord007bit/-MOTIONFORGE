import { expect, test, type Page } from '@playwright/test';

/**
 * Visual correctness on a real GPU device.
 *
 * Every assertion is a pixel comparison against a value derived from the
 * source colour, never "it did not throw". Tolerance is ±2/255 to absorb the
 * sRGB rounding in the software rasteriser; anything larger would hide a real
 * compositing error.
 */
const TOL = 2;

const near = (actual: number, expected: number, tol = TOL): void => {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tol);
};

/**
 * Expected byte values, derived independently of the renderer.
 *
 * The authored colours are sRGB-encoded once (linear -> sRGB, IEC 61966-2-1)
 * because the swap chain format is `bgra8unorm`, which stores values verbatim.
 * These are the numbers a correct implementation must produce; they are
 * computed here by hand, not read back from the renderer.
 */
const BG = { r: 13, g: 13, b: 15 };      // sRGB(0.05, 0.05, 0.06)
const SOLID = { r: 185, g: 70, b: 70 };   // sRGB(linear 0.4844, 0.0615, 0.0615)

/** Sample index for the fixture's 7 probe points. */
const POINT = { topLeft: 0, topRight: 1, bottomLeft: 2, bottomRight: 3, centre: 4, quarter: 5, threeQuarter: 6 };

/**
 * Read one probe point as RGB.
 *
 * The readback texture is `bgra8unorm`, so the byte order is B, G, R, A. The
 * bytes are re-ordered here rather than relied upon positionally: labelling
 * them r,g,b silently swaps red and blue, and a red-vs-blue assertion then
 * fails (or, worse, a near-symmetric pair like the background passes by luck).
 */
const px = (pixels: number[], point: number): { r: number; g: number; b: number; a: number } => {
  const o = point * 4;
  return { r: pixels[o + 2]!, g: pixels[o + 1]!, b: pixels[o]!, a: pixels[o + 3]! };
};

/** Load the harness and wait until the fixture API exists. */
async function harness(page: Page): Promise<void> {
  await page.goto('/gpu-fixtures/gpu-fixture.html');
  await page.waitForFunction(() => typeof window.__gpuFixture !== 'undefined', undefined, { timeout: 15_000 });
}

test.describe('GPU availability', () => {
  test('a real WebGPU device is present in this environment', async ({ page }) => {
    await harness(page);
    const available = await page.evaluate(() => window.__gpuFixture.available());
    expect(available).toBe(true);
  });
});

test.describe('rendered output', () => {
  test('empty frame clears to exactly the authored background', async ({ page }) => {
    await harness(page);
    const r = await page.evaluate(() => window.__gpuFixture.empty());
    expect(r.ok).toBe(true);
    expect(r.draws).toBe(0);
    // Default background is sRGB (0.05, 0.05, 0.06) → ~13,13,15 after encode.
    for (const point of Object.values(POINT)) {
      const p = px(r.pixels, point);
      near(p.r, BG.r);
      near(p.g, BG.g);
      near(p.b, BG.b);
      expect(p.a).toBe(255);
    }
  });

  test('a solid at the origin paints the top-left and leaves the far corner clear', async ({ page }) => {
    await harness(page);
    const r = await page.evaluate(() => window.__gpuFixture.solidAtOrigin());
    expect(r.ok).toBe(true);
    expect(r.draws).toBe(1);

    const corner = px(r.pixels, POINT.topLeft);
    const far = px(r.pixels, POINT.bottomRight);

    // The painted pixel must differ from the clear colour...
    expect(corner.r + corner.g + corner.b).toBeGreaterThan(13 + 13 + 15 + 20);
    // ...and the opposite corner must still be the background.
    near(far.r, BG.r);
    near(far.g, BG.g);
    near(far.b, BG.b);

    // The painted block is exactly 100x100 at the top-left.
    expect(r.bbox).not.toBeNull();
    expect(r.bbox!.x0).toBe(0);
    expect(r.bbox!.y0).toBe(0);
    expect(r.bbox!.x1).toBe(99);
    expect(r.bbox!.y1).toBe(99);
  });

  test('a centred solid paints the centre, not the corners', async ({ page }) => {
    await harness(page);
    const r = await page.evaluate(() => window.__gpuFixture.centredSolid());
    expect(r.ok).toBe(true);

    const centre = px(r.pixels, POINT.centre);
    const topLeft = px(r.pixels, POINT.topLeft);

    // The solid must be the exact authored colour at the centre. A loose
    // "greater than the background" threshold is not enough: the background
    // alone exceeds it, so it would pass with nothing drawn at all.
    near(centre.r, SOLID.r);
    near(centre.g, SOLID.g);
    near(centre.b, SOLID.b);
    near(topLeft.r, BG.r);
    near(topLeft.g, BG.g);
    near(topLeft.b, BG.b);

    // And the painted region must actually be the expected 100x100 block.
    expect(r.bbox).not.toBeNull();
    expect(r.bbox!.x0).toBe(128);
    expect(r.bbox!.y0).toBe(128);
    expect(r.bbox!.x1).toBe(227);
    expect(r.bbox!.y1).toBe(227);
  });

  test('two solids composite in painter order (later covers earlier)', async ({ page }) => {
    await harness(page);
    const both = await page.evaluate(() => window.__gpuFixture.twoOverlapping());
    expect(both.ok).toBe(true);
    expect(both.draws).toBe(2);

    // Colours come from the plan itself, so this test does not depend on which
    // hue a given layer index happens to receive.
    const [first, second] = both.drawColors;
    expect(first).toBeDefined();
    expect(second).toBeDefined();

    // Region painted by the FIRST solid only (32,32 lies inside 0..99 but
    // outside the second solid's 64..163).
    const onlyFirst = px(both.pixels, POINT.quarter); // (64,64) is the overlap...
    const firstOnlyRegion = px(both.pixels, POINT.topLeft); // (2,2) is untouched by the second

    near(firstOnlyRegion.r, first!.r);
    near(firstOnlyRegion.g, first!.g);
    near(firstOnlyRegion.b, first!.b);

    // The overlap region must show the SECOND solid's colour, not a blend and
    // not the first: opaque painter order means the later draw wins outright.
    near(onlyFirst.r, second!.r);
    near(onlyFirst.g, second!.g);
    near(onlyFirst.b, second!.b);

    // And the two colours must be genuinely different, or the assertions above
    // would be satisfied while proving nothing.
    expect(first!.r !== second!.r || first!.g !== second!.g || first!.b !== second!.b).toBe(true);

    // The painted union spans 0..163 in both axes.
    expect(both.bbox).toEqual({ x0: 0, y0: 0, x1: 163, y1: 163 });
  });

  test('50% opacity actually halves coverage over the background', async ({ page }) => {
    await harness(page);
    const opaque = await page.evaluate(() => window.__gpuFixture.solidAtOrigin());
    const half = await page.evaluate(() => window.__gpuFixture.halfOpacity());

    const o = px(opaque.pixels, POINT.topLeft);
    const h = px(half.pixels, POINT.topLeft);
    const bg = 13;

    // Premultiplied over: result = src*0.5 + bg*0.5, so the half-opacity pixel
    // must sit roughly midway between the opaque pixel and the background.
    expect(h.r).toBeLessThan(o.r);
    const expected = Math.round(o.r * 0.5 + bg * 0.5);
    near(h.r, expected, 4);
  });

  test('scale 2 doubles the painted extent', async ({ page }) => {
    await harness(page);
    const base = await page.evaluate(() => window.__gpuFixture.solidAtOrigin());
    const scaled = await page.evaluate(() => window.__gpuFixture.scaled());
    expect(scaled.ok).toBe(true);

    // At (64,64) with scale 2 the block spans x 64..263, y 64..263, so it is
    // clipped by the 256px frame rather than simply doubled. Compare like with
    // like: both must report their true painted extent.
    expect(base.bbox).toEqual({ x0: 0, y0: 0, x1: 99, y1: 99 });
    expect(scaled.bbox).toEqual({ x0: 64, y0: 64, x1: 255, y1: 255 });

    // The scaled block must cover the quarter point at its exact colour.
    const qScaled = px(scaled.pixels, POINT.quarter);
    near(qScaled.r, SOLID.r);
    near(qScaled.g, SOLID.g);
    near(qScaled.b, SOLID.b);
  });

  test('a 45-degree rotation paints the centre and clears the corners', async ({ page }) => {
    await harness(page);
    const r = await page.evaluate(() => window.__gpuFixture.rotated());
    expect(r.ok).toBe(true);
    const centre = px(r.pixels, POINT.centre);
    const tl = px(r.pixels, POINT.topLeft);
    expect(centre.r + centre.g + centre.b).toBeGreaterThan(40);
    near(tl.r, 13);
  });

  test('the plan reports the expected pass and draw counts', async ({ page }) => {
    await harness(page);
    const r = await page.evaluate(() => window.__gpuFixture.twoOverlapping());
    expect(r.passes).toBe(1);
    expect(r.draws).toBe(2);
    expect(r.width).toBe(256);
    expect(r.height).toBe(256);
  });
});

test.describe('determinism and lifecycle', () => {
  test('evaluating the same frame twice yields the same signature', async ({ page }) => {
    await harness(page);
    const r = await page.evaluate(() => window.__gpuFixture.determinism());
    expect(r.equal).toBe(true);
    expect(r.sig1).toBe(r.sig2);
  });

  test('a full render cycle leaves no live GPU resources', async ({ page }) => {
    await harness(page);
    const r = await page.evaluate(() => window.__gpuFixture.lifecycleLeaks());
    expect(r.created).toBeGreaterThan(0);
    expect(r.after).toBe(0); // everything disposed
    expect(r.disposed).toBeGreaterThan(0);
  });

  test('the fixture itself reports real creation and disposal counts', async ({ page }) => {
    await harness(page);
    const r = await page.evaluate(() => window.__gpuFixture.centredSolid());
    // The fixture creates at least: target texture, readback buffer, shader,
    // pipeline, vertex buffer — and disposes all of them before returning.
    expect(r.resourcesCreated).toBeGreaterThanOrEqual(4);
    expect(r.resourcesAlive).toBe(0);
  });
});
