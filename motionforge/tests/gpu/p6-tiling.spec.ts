import { expect, test, type Page } from '@playwright/test';

/**
 * P6 — high-resolution / tiling feasibility.
 *
 * Renders a frame wider than the device's texture limit by rendering tiles one
 * at a time, and checks the claims the approach depends on:
 *
 *  - an oversized single allocation genuinely fails (which is *why* tiling is
 *    needed, and proves the limit is real rather than assumed);
 *  - peak memory stays proportional to one tile, not the whole frame;
 *  - tile boundaries stitch correctly;
 *  - nothing leaks.
 *
 * There is no export pipeline and no tile scheduler here: this is a probe.
 */

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS } });

const run = async (page: Page, w: number, h: number, tile: number) => {
  await page.goto('/gpu-fixtures/p6-tiling.html');
  await page.waitForFunction(() => typeof window.__p6Fixture !== 'undefined', undefined, { timeout: 30_000 });
  return page.evaluate(([tw, th, t]) => window.__p6Fixture!.run(tw, th, t), [w, h, tile] as const);
};

test.describe('P6: tiling feasibility', () => {
  test('a frame wider than the device limit is tiled rather than allocated whole', async ({ page }) => {
    const r = await run(page, 10_000, 1_000, 2_048);
    expect(r.ok, `stage=${r.stage} message=${r.message ?? ''}`).toBe(true);

    expect(r.deviceLimit).toBeGreaterThan(0);
    expect(r.targetWidth).toBeGreaterThan(r.deviceLimit);

    const plan = r.plan!;
    expect(plan.totalTiles).toBeGreaterThan(1);
    expect(plan.tileWidth).toBeLessThanOrEqual(r.deviceLimit);

    // A full-frame allocation would need more than one tile's worth of bytes.
    expect(plan.bytesFullFrame).toBeGreaterThan(plan.bytesPerTile);
  });

  test('the oversized single allocation is rejected, proving the limit is real', async ({ page }) => {
    const r = await run(page, 10_000, 1_000, 2_048);
    expect(r.ok).toBe(true);

    // Without this the whole exercise could be theatre: if a full-frame texture
    // silently succeeded, tiling would not be necessary here at all.
    expect(r.oversizedRejected).toBe(true);
    expect(r.oversizedReason).toMatch(/exceed|maximum/i);
  });

  test('peak memory tracks one tile, not the whole frame', async ({ page }) => {
    const r = await run(page, 10_000, 1_000, 2_048);
    expect(r.ok).toBe(true);

    // The tracker reports bytes. Memory pressure is a byte question, so a peak
    // expressed as a resource count would be meaningless here.
    const peak = r.plan!.peakBytesObserved;
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThan(r.plan!.bytesFullFrame);

    // One tile plus its readback buffer is the expected working set, so the peak
    // should land within a small multiple of a single tile.
    expect(peak).toBeLessThanOrEqual(r.plan!.bytesPerTile * 2);
  });

  test('tile boundaries stitch correctly', async ({ page }) => {
    const r = await run(page, 10_000, 1_000, 2_048);
    expect(r.ok).toBe(true);

    expect(r.seamSamples.length).toBeGreaterThanOrEqual(3);
    expect(r.seamsMatch).toBe(true);
    for (const sample of r.seamSamples) {
      // A dropped or duplicated row at a seam shows up as a band-edge sample
      // disagreeing with the single-pass reference.
      expect(sample.tiled).toEqual(sample.single);
    }
  });

  test('every tile allocation is released', async ({ page }) => {
    const r = await run(page, 10_000, 1_000, 2_048);
    expect(r.ok).toBe(true);
    expect(r.resourcesReleased).toBe(true);
  });
});
