import { expect, test, type Page } from '@playwright/test';

/**
 * 4K / tiled export, verified against a full-frame reference.
 *
 * ## What makes this a real test of tiling
 *
 * Correct dimensions prove nothing — every one of the bugs found while building this passed a
 * dimensions check. What is asserted here is:
 *
 *  1. **No seam error.** Every pixel within a band of each tile boundary matches a single-pass
 *     render of the same frame. The first broken version of the tile transform produced a 175/255
 *     discontinuity at every boundary and still produced an image of exactly the right size.
 *  2. **Peak memory is a fraction of the frame.** Measured directly from the device's resource
 *     tracker during the tiling phase, not inferred. An earlier measurement reported 4× the frame
 *     because it never released tracker records for destroyed tiles — the number was an artefact of
 *     the harness, which is why it is asserted rather than recorded.
 *  3. **The stitched 4K frame is a valid PNG** that decodes back byte for byte.
 *  4. **The same tiled source feeds a verified video encode**, so stitching and encoding are
 *     exercised together rather than separately.
 *
 * ## What the edge-coverage verdict means
 *
 * Eight pixels out of two million differ from the single-pass reference by up to 171/255 on a scene
 * with rotated rectangles. They lie on the anti-aliased edge of a rotated rect, 10–520 pixels from
 * the nearest tile boundary. The cause is that a triangle's edge is sampled at different sub-pixel
 * positions in a 512×512 viewport than in a 1920×1080 one — a property of the raster rule, not of
 * the tiling arithmetic. The seam check is exactly zero, and the verdict distinguishes the two
 * cases so the report cannot claim "pixel-identical" when it is not.
 */

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS } });
test.setTimeout(300_000);

type TiledResult = Awaited<ReturnType<NonNullable<Window['__exportTiled']>['run']>>;

async function runTiled(
  page: Page,
  options: { width?: number; height?: number; tileSize?: number; frames?: number } = {},
): Promise<TiledResult> {
  await page.goto('/gpu-fixtures/export-tiled.html');
  await page.waitForFunction(() => typeof window.__exportTiled !== 'undefined', undefined, { timeout: 60_000 });
  return page.evaluate((opts) => window.__exportTiled!.run(opts), options);
}

test.describe('Stage 11: tiled / 4K export', () => {
  test('exports a 1920×1080 frame in 12 tiles with no seam error against a full-frame reference', async ({ page }) => {
    const result = await runTiled(page, { width: 1920, height: 1080, tileSize: 512, frames: 6 });

    expect(result.ok, `stage=${result.stage} message=${result.message}`).toBe(true);
    expect(result.layout).not.toBeNull();
    expect(result.layout!.totalTiles).toBe(12);
    expect(result.layout!.tilesX).toBe(4);
    expect(result.layout!.tilesY).toBe(3);

    // ---- the seam check, which is the reason tiling is testable at all ---------------------
    expect(result.reference).not.toBeNull();
    expect(result.reference!.available, 'a full-frame reference must be rendered, not skipped').toBe(true);
    const seams = result.reference!.seams!;
    expect(seams.ok, `seam verification failed: ${seams.reason ?? ''}`).toBe(true);
    expect(seams.worstSeamError, 'no pixel inside the seam band may differ').toBe(0);
    expect(seams.uncoveredPixels, 'every pixel must be written by exactly one tile').toBe(0);
    expect(seams.meanAbsError).toBeLessThan(0.01);

    /**
     * The verdict must be one of the two honest outcomes. `edge-coverage` is acceptable and is
     * reported with its count; `seam` would be a failure. Asserting the verdict — rather than just
     * `ok` — is what stops the report from overstating a partial match as pixel-identical.
     */
    expect(['identical', 'edge-coverage']).toContain(seams.verdict);
    if (seams.verdict === 'edge-coverage') {
      // Differences are confined to a handful of rasterised edges, not spread across the frame.
      expect(seams.differingPixels).toBeLessThan(64);
      expect(seams.worstPixel).not.toBeNull();
      expect(seams.worstPixel!.distanceToSeam, 'differing pixels must not be at a seam').toBeGreaterThan(2);
    }

    // ---- the scene must not be empty ------------------------------------------------------
    expect(result.coverage).not.toBeNull();
    expect(result.coverage!.drawsPerFrame).toBeGreaterThan(5);
    expect(result.coverage!.nonBackgroundFraction).toBeGreaterThan(0.05);

    // ---- the stitched 4K frame is a real, verifiable PNG ----------------------------------
    expect(result.stillExport).not.toBeNull();
    expect(result.stillExport!.pngBytes).toBeGreaterThan(1000);
    expect(result.stillExport!.verified, 'the 4K PNG must decode back exactly').toBe(true);
    expect(result.stillExport!.meanAbsError).toBe(0);

    // ---- and it feeds a verified video encode ---------------------------------------------
    expect(result.videoExport).not.toBeNull();
    expect(result.videoExport!.verificationOk, `failing checks: ${JSON.stringify(result.videoExport!.checks.filter((c) => c.status === 'fail'))}`).toBe(true);
    expect(result.videoExport!.frames).toBeGreaterThan(0);
    expect(result.videoExport!.peakFramesInFlight).toBe(1);

    console.log(`TILED|${JSON.stringify({
      target: result.target,
      tiles: result.layout!.totalTiles,
      seams,
      memory: result.memory,
      still: result.stillExport,
      video: { frames: result.videoExport!.frames, bytes: result.videoExport!.bytes, perFrameEncodeMs: result.videoExport!.perFrameEncodeMs },
      deviceLimit: result.deviceLimit,
    })}`);
  });

  test('exports a true 4K (3840×2160) frame, pixel-identical to a single-pass reference', async ({ page }) => {
    /**
     * The actual requirement, at the actual size: 3840×2160 is 33.2 MB as one colour attachment,
     * and it is rendered here as twelve 1024×1024 tiles.
     *
     * At this tile size and with this scene the stitched result is **pixel-identical** to the
     * single-pass reference — `differingPixels: 0`. That is the strongest available statement about
     * a tiled render, and it is only checkable because a reference is rendered independently.
     */
    const result = await runTiled(page, { width: 3840, height: 2160, tileSize: 1024, frames: 3 });

    expect(result.ok, `stage=${result.stage} message=${result.message}`).toBe(true);
    expect(result.target).toEqual({ width: 3840, height: 2160 });
    expect(result.layout!.totalTiles).toBe(12);

    const seams = result.reference!.seams!;
    expect(seams.ok).toBe(true);
    expect(seams.worstSeamError).toBe(0);
    expect(seams.uncoveredPixels).toBe(0);
    expect(seams.verdict).toBe('identical');
    expect(seams.differingPixels).toBe(0);

    // 4K peak memory is a quarter of the frame, not the whole frame.
    expect(result.memory!.peakFractionOfFullFrame).toBeLessThan(0.3);
    expect(result.memory!.releasedAfterwards).toBe(true);

    // And the 4K PNG decodes back exactly.
    expect(result.stillExport!.verified).toBe(true);
    expect(result.stillExport!.pngBytes).toBeGreaterThan(50_000);

    console.log(`TRUE4K|${JSON.stringify({ tiles: result.layout!.totalTiles, seams, memory: result.memory, pngBytes: result.stillExport!.pngBytes })}`);
  });

  test('the exported colours match the independent CPU compositor, not just the GPU reference', async ({ page }) => {
    /**
     * ## The bug this test exists for
     *
     * The fixture applied `linearToSrgb` to every byte after reading a tile back, on the theory that
     * `rgba8unorm` carries linear values. It does not: `PlanExecutor` builds its raster pipeline with
     * `encode: format !== INTERMEDIATE_FORMAT`, so drawing into a byte format already emits sRGB. The
     * readback was encoded twice, and a 0.25/0.50/0.75 fill came out as 137/188/224 instead of
     * 64/128/191 — a mean error of **53/255** across the frame.
     *
     * Every existing test passed while that was true, including the 4K one that reported
     * `verdict: 'identical', differingPixels: 0`. The reason is structural: `verifyTiles` compares
     * the stitched frame with a single-pass render made by the *same* rasteriser, so both sides of
     * that comparison were double-encoded and agreed perfectly with each other.
     *
     * A self-consistent comparison cannot find a systematic error. This one compares against
     * `@mf/render-ref`, which composites in linear light on the CPU and shares no rendering code
     * with the GPU path, so a wrong transfer function cannot cancel out.
     */
    const result = await runTiled(page, { width: 512, height: 512, tileSize: 256, frames: 3 });
    expect(result.ok, `stage=${result.stage} message=${result.message}`).toBe(true);

    const colour = result.colour!;
    expect(colour.available, `colour comparison unavailable: ${colour.reason ?? ''}`).toBe(true);

    /**
     * The primary assertion: **no differing pixel in a flat region.**
     *
     * Not "a small number of pixels differ" — that would let the double encode through at a reduced
     * count. Flat means the reference has no colour transition within one pixel of the sample, so
     * there is no raster-rule explanation available. The double encode produces 248,652 of them
     * (measured with the fix reverted); a correct pipeline produces exactly zero, because sampling a
     * flat region through a correct transfer function is exact.
     */
    expect(
      colour.flatPixels,
      `differing pixels in flat regions; worst at (${String(colour.samples[0]?.x ?? 0)},${String(colour.samples[0]?.y ?? 0)}) ` +
        `GPU ${JSON.stringify(colour.samples[0]?.gpu ?? [])} vs reference ${JSON.stringify(colour.samples[0]?.reference ?? [])}`,
    ).toBe(0);

    // The remaining differences are all on colour transitions — one-pixel raster-rule variance.
    expect(colour.edgePixels).toBe(colour.differingPixels);
    expect(colour.differingPixels / (512 * 512)).toBeLessThan(0.001);

    /**
     * The mean is asserted separately because it catches a *small* systematic shift that leaves the
     * flat-pixel count at zero — for example a rounding difference in the transfer function that
     * stays under the per-pixel tolerance everywhere. 53.3 with the bug, 0.008 correct.
     */
    expect(colour.meanAbsError).toBeLessThan(0.5);

    // And the background must be the authored colour, not a brightened version of it.
    const background = colour.samples.find((s) => s.x === 256 && s.y === 256);
    expect(background).toBeDefined();
    expect(background!.gpu).toEqual(background!.reference);

    console.log(`COLOUR|${JSON.stringify({ mean: colour.meanAbsError, max: colour.maxAbsError, differing: colour.differingPixels, edge: colour.edgePixels, flat: colour.flatPixels, centre: background!.gpu })}`);
  });

  test('peak memory during tiling is a fraction of the full frame', async ({ page }) => {
    const result = await runTiled(page, { width: 1920, height: 1080, tileSize: 512, frames: 4 });
    expect(result.ok, `stage=${result.stage} message=${result.message}`).toBe(true);

    const memory = result.memory!;
    /**
     * The claim tiling is for: rendering in tiles does not need the frame's memory.
     *
     * The bound is a small constant times one tile — the colour attachment plus the readback buffer
     * — not a fraction of the frame chosen after seeing the number. Two tiles' worth plus the fixed
     * pipeline is what the design implies, and anything much above that means something full-frame
     * is being allocated somewhere despite the plan being remapped.
     */
    expect(memory.peakBytesObserved).toBeGreaterThan(0);
    expect(memory.peakFractionOfFullFrame).toBeLessThan(0.5);
    expect(memory.tilesPlusOverhead).toBeLessThan(4);

    // And nothing leaked: after the tiling phase only the fixed pipeline resources remain.
    expect(memory.aliveAfterTiling).toBeLessThanOrEqual(4);
    expect(memory.releasedAfterwards).toBe(true);
    expect(memory.msPerTile).toBeGreaterThan(0);
  });

  test('a larger tile count costs proportionally more time but no more peak memory', async ({ page }) => {
    /**
     * The scaling property: tile size is a time/memory trade, and memory must not grow with the
     * number of tiles. If peak rose with tile count, the per-tile resources would not be released.
     */
    const small = await runTiled(page, { width: 1920, height: 1080, tileSize: 256, frames: 3 });
    expect(small.ok, `stage=${small.stage} message=${small.message}`).toBe(true);
    const large = await runTiled(page, { width: 1920, height: 1080, tileSize: 512, frames: 3 });
    expect(large.ok, `stage=${large.stage} message=${large.message}`).toBe(true);

    // 256px tiles = 8×5 = 40 tiles; 512px = 4×3 = 12.
    expect(small.layout!.totalTiles).toBeGreaterThan(large.layout!.totalTiles);

    // Peak memory is per-tile, so the smaller tiles need *less*. The point is that it does not
    // scale with the tile count.
    expect(small.memory!.peakBytesObserved).toBeLessThanOrEqual(large.memory!.peakBytesObserved);
    // Both are still fractions of the frame.
    expect(small.memory!.peakFractionOfFullFrame).toBeLessThan(0.5);
    expect(large.memory!.peakFractionOfFullFrame).toBeLessThan(0.5);

    // Both stitched outputs match their references.
    expect(small.reference!.seams!.ok).toBe(true);
    expect(large.reference!.seams!.ok).toBe(true);
  });
});
