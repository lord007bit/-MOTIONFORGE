import { expect, test, type Page } from '@playwright/test';

/**
 * P5 (complete) — worker throughput, backpressure, cancellation, crash/recovery, cleanup,
 * preview coexistence.
 *
 * ## What this spec asserts versus what it records
 *
 * Two kinds of number come out of this fixture, and conflating them is how a benchmark becomes a
 * marketing claim:
 *
 *  - **Properties** are asserted. Backpressure must bound outstanding work; a cancelled run must
 *    stop; a terminated worker must be replaceable without a page reload; a dispose must complete
 *    cleanly; concurrent preview and export must both make progress. These are true or false.
 *  - **Times** are recorded, not asserted against a threshold. The renderer here is SwiftShader in
 *    a headless container. Asserting "p50 < 5 ms" would either be trivially true or fail on a
 *    loaded machine, and either way it would smuggle a hardware performance claim into a test.
 *
 * The report written from this run quotes the times with that caveat attached.
 */

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS } });
// The full measurement runs several multi-second phases: throughput, backpressure window,
// responsiveness window, cancellation, crash recovery and coexistence.
test.setTimeout(600_000);

type P5Result = Awaited<ReturnType<NonNullable<Window['__p5Throughput']>['run']>>;

async function measure(page: Page, options: { frames?: number; width?: number; height?: number; layers?: number } = {}): Promise<P5Result> {
  await page.goto('/gpu-fixtures/p5-throughput.html');
  await page.waitForFunction(() => typeof window.__p5Throughput !== 'undefined', undefined, { timeout: 60_000 });
  return page.evaluate((opts) => window.__p5Throughput!.run(opts), options);
}

test.describe('P5: worker throughput and lifecycle', () => {
  test('measures throughput, backpressure, responsiveness, cancellation, recovery, cleanup and coexistence', async ({ page }) => {
    /**
     * Sized for the software rasteriser. 1280×720 with eight layers takes well over ten minutes for
     * the full multi-phase run here, which makes the suite unusable and, worse, tempts a future
     * maintainer to disable it. 640×360 with eight layers exercises the same code paths — nine
     * triangle draws per frame, real backpressure, real worker lifecycle — in seconds.
     *
     * The absolute times are therefore *not* representative of 720p, and the report says so. The
     * properties (bounded outstanding work, recovery, cleanup, coexistence) do not depend on size.
     */
    const result = await measure(page, { frames: 60, width: 640, height: 360, layers: 8 });

    expect(result.ok, `stage=${result.stage} message=${result.message}`).toBe(true);

    // ---- environment, recorded so the caveat is checkable -------------------------------
    expect(result.environment).not.toBeNull();
    expect(result.environment!.vendor.length).toBeGreaterThan(0);
    expect(result.environment!.maxTextureDimension2D).toBeGreaterThan(0);
    // The caveat text must actually be present, not merely promised in a comment.
    expect(result.caveat).toContain('not a hardware performance claim');

    // ---- throughput: real numbers, no threshold claims -----------------------------------
    expect(result.throughput).not.toBeNull();
    const t = result.throughput!;
    expect(t.frames).toBe(60);
    expect(t.roundTripMs.n).toBe(60);
    // A round trip must be positive and finite: a zero would mean the measurement did not happen.
    expect(t.roundTripMs.p50).toBeGreaterThan(0);
    expect(Number.isFinite(t.roundTripMs.p99)).toBe(true);
    // Percentiles must be ordered; an unordered set means the sort or the quantile is wrong.
    expect(t.roundTripMs.min).toBeLessThanOrEqual(t.roundTripMs.p50);
    expect(t.roundTripMs.p50).toBeLessThanOrEqual(t.roundTripMs.p95);
    expect(t.roundTripMs.p95).toBeLessThanOrEqual(t.roundTripMs.p99);
    expect(t.effectiveFps).toBeGreaterThan(0);

    /**
     * The scene must actually be doing work. Two earlier versions of this fixture measured a scene
     * with no geometry (because `addLayer` creates no content) and then reported one draw for a
     * fifty-layer scene (because the draw counter narrowed itself to `never`). Both produced
     * confident, meaningless numbers. These four assertions are the guard against a third.
     */
    expect(t.drawsPerFrame).toBeGreaterThan(5);
    expect(t.passesPerFrame).toBeGreaterThanOrEqual(1);
    expect(t.vertexBytesPerFrame).toBeGreaterThan(0);

    // ---- backpressure -------------------------------------------------------------------
    expect(result.backpressure).not.toBeNull();
    const bp = result.backpressure!;
    /**
     * The property: outstanding work is bounded. The producer skips rather than queues, so the
     * number of frames in flight never exceeds one, regardless of how fast the producer runs.
     */
    expect(bp.maxOutstandingObserved).toBeLessThanOrEqual(1);
    expect(bp.engaged).toBe(true);
    expect(bp.submitted).toBeGreaterThan(0);

    // ---- responsiveness ------------------------------------------------------------------
    expect(result.responsiveness).not.toBeNull();
    const r = result.responsiveness!;
    expect(r.samples).toBeGreaterThan(50);
    // Recorded, not thresholded — but the verdict string must exist and be one of the honest ones.
    expect(r.verdict.length).toBeGreaterThan(10);

    // ---- cancellation --------------------------------------------------------------------
    expect(result.cancellation).not.toBeNull();
    expect(result.cancellation!.stopped).toBe(true);
    expect(result.cancellation!.cancelledAfterFrames).toBeGreaterThan(0);

    // ---- crash recovery ------------------------------------------------------------------
    expect(result.crashRecovery).not.toBeNull();
    const cr = result.crashRecovery!;
    expect(cr.crashed).toBe(true);
    expect(cr.recovered, `recovery failed: ${cr.message}`).toBe(true);
    expect(cr.deviceReacquired).toBe(true);
    // Recovery means frames actually render again, not just that a worker object exists.
    expect(cr.framesAfterRecovery).toBeGreaterThan(0);

    // ---- cleanup -------------------------------------------------------------------------
    expect(result.cleanup).not.toBeNull();
    const c = result.cleanup!;
    expect(c.disposedCleanly).toBe(true);
    expect(c.deviceDestroyed).toBe(true);
    // A long run must not allocate a new GPU resource per frame.
    expect(c.resourcesDoNotGrowPerFrame, `${String(c.resourcesCreatedTotal)} created vs ${String(c.resourcesAliveBeforeDispose)} alive`).toBe(true);

    // ---- preview coexistence --------------------------------------------------------------
    expect(result.coexistence).not.toBeNull();
    const co = result.coexistence!;
    expect(co.previewFramesDuringExport).toBeGreaterThan(0);
    expect(co.exportFramesDuringPreview).toBeGreaterThan(0);
    expect(co.previewEffectiveFps).toBeGreaterThan(0);
    expect(co.uiStayedResponsive).toBe(true);

    console.log(`P5|${JSON.stringify({
      env: result.environment,
      throughput: { frames: t.frames, roundTrip: t.roundTripMs, evaluateBatched: t.evaluateBatchedMs, compileBatched: t.compileBatchedMs, draws: t.drawsPerFrame, fps: t.effectiveFps },
      backpressure: bp,
      responsiveness: r,
      cancellation: result.cancellation,
      crashRecovery: cr,
      cleanup: c,
      coexistence: co,
      totalMs: result.timings.totalMs,
    })}`);
  });
});
