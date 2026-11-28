import { expect, test, type Page } from '@playwright/test';

/**
 * H-12 / R.3 — the **production** particle compute kernel against the CPU reference.
 *
 * The requirement is not "a GPU kernel exists". It is that the shipped kernel, in `@mf/gpu`, agrees
 * with `simulateParticles` on the cases that can be compared exactly — and that the budget controls
 * still bound it.
 *
 * Position is required to agree **exactly** (`PARTICLE_POSITION_TOLERANCE = 0`). Velocity is allowed
 * the documented `√n` drift, because the CPU accumulates in doubles between stores and the GPU in
 * `f32` registers. Both halves matter: a position tolerance would hide a transposed axis or a missed
 * step, which are the defects a kernel actually has.
 *
 * The rig lives in a fixture page rather than in `page.evaluate`, because the `@mf/*` aliases only
 * resolve inside the Vite module graph.
 */

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS } });

const load = async (page: Page) => {
  await page.goto('/gpu-fixtures/particle-compute.html');
  await page.waitForFunction(() => typeof window.__particleCompute !== 'undefined', undefined, { timeout: 30_000 });
};

test.describe('deferred H-12 experiment: exact parity is not established', () => {
  test.beforeEach(() => {
    test.fail(true, 'Owner deferred H-12: ADR-0007; unchanged zero-position tolerance. An unexpected pass requires review.');
  });
  test('one step under gravity agrees with the CPU position for position', async ({ page }) => {
    await load(page);
    const report = await page.evaluate(() => window.__particleCompute!.run('gravity', 1));
    expect(report.ok, report.message ?? '').toBe(true);
    expect(report.compared).toBeGreaterThan(100);
    // Position exactly: any difference is a defect, not drift.
    expect(report.maxAbsDeltaX).toBeLessThanOrEqual(0);
    expect(report.maxAbsDeltaY).toBeLessThanOrEqual(0);
    expect(report.aliveMismatches).toBe(0);
  });

  test('sixty steps under gravity still agree on position exactly', async ({ page }) => {
    await load(page);
    const report = await page.evaluate(() => window.__particleCompute!.run('gravity', 60));
    expect(report.ok, report.message ?? '').toBe(true);
    expect(report.compared).toBe(256);
    expect(report.identityMismatches).toBe(0);
    expect(report.aliveMismatches).toBe(0);
    expect(report.maxAbsDeltaX).toBeLessThanOrEqual(0);
    expect(report.maxAbsDeltaY).toBeLessThanOrEqual(0);
    // Velocity drifts by the measured √n amount; the tolerance is the one parity.ts derives.
    expect(report.maxAbsDeltaVy).toBeLessThanOrEqual(1e-3);
  });

  test('an off-centre attractor agrees with the CPU', async ({ page }) => {
    await load(page);
    const report = await page.evaluate(() => window.__particleCompute!.run('attract', 10));
    expect(report.ok, report.message ?? '').toBe(true);
    expect(report.compared).toBe(256);
    expect(report.identityMismatches).toBe(0);
    expect(report.aliveMismatches).toBe(0);
    expect(report.maxAbsDeltaX).toBeLessThanOrEqual(0);
    expect(report.maxAbsDeltaY).toBeLessThanOrEqual(0);
  });

  test('drag agrees with the CPU', async ({ page }) => {
    await load(page);
    const report = await page.evaluate(() => window.__particleCompute!.run('drag', 10));
    expect(report.ok, report.message ?? '').toBe(true);
    expect(report.compared).toBe(256);
    expect(report.identityMismatches).toBe(0);
    expect(report.aliveMismatches).toBe(0);
    expect(report.maxAbsDeltaX).toBeLessThanOrEqual(0);
    expect(report.maxAbsDeltaY).toBeLessThanOrEqual(0);
  });

  test('turbulence agrees with the CPU, which needs the evolution slot', async ({ page }) => {
    /**
     * This is the case that proves the spec change was necessary: without an `evolution` slot a
     * kernel cannot reproduce `noise3(..., time × evolution)`, and every particle diverges. It is
     * also the only case that exercises the value-noise hash, which is reproduced bit for bit in
     * WGSL rather than approximated.
     */
    await load(page);
    const report = await page.evaluate(() => window.__particleCompute!.run('turbulence', 10));
    expect(report.ok, report.message ?? '').toBe(true);
    // Position tolerance remains zero for turbulence too.
    expect(report.maxAbsDeltaX).toBeLessThanOrEqual(0);
    expect(report.maxAbsDeltaY).toBeLessThanOrEqual(0);
  });

  test('a procedural emitter ignores forces on both sides', async ({ page }) => {
    await load(page);
    const report = await page.evaluate(() => window.__particleCompute!.run('procedural', 10));
    expect(report.ok, report.message ?? '').toBe(true);
    expect(report.compared).toBe(256);
    expect(report.identityMismatches).toBe(0);
    expect(report.aliveMismatches).toBe(0);
    expect(report.maxAbsDeltaX).toBeLessThanOrEqual(0);
    expect(report.maxAbsDeltaY).toBeLessThanOrEqual(0);
  });
});

test.describe('the budget still bounds the accelerated path', () => {
  test('the test device meets the kernel limits', async ({ page }) => {
    await load(page);
    const report = await page.evaluate(() => window.__particleCompute!.capability());
    expect(report.ok, report.message ?? '').toBe(true);
    expect(report.maxWorkgroupSizeX).toBeGreaterThanOrEqual(64);
    expect(report.storageBuffers).toBeGreaterThanOrEqual(4);
  });

  test('dispatch covers simulation capacity; draw budgets are smaller', async ({ page }) => {
    /**
     * `particleBudget(mode, capacity)` is a **draw** fraction: the simulation always runs at full
     * capacity so a draft frame agrees with a final one about where every particle is. A GPU path
     * that dispatched the budgeted count *and* simulated that many would make draft and final
     * disagree — a regression the CPU path does not have. So the assertion is that the dispatch is
     * sized by capacity and that the budget is reported separately.
     */
    await load(page);
    const report = await page.evaluate(() => window.__particleCompute!.budget());
    expect(report.capacity).toBeGreaterThan(0);
    expect(report.dispatchGroups).toBe(Math.ceil(report.capacity / 64));
    expect(report.draftDraw).toBeLessThan(report.capacity);
    expect(report.previewDraw).toBe(154);
    expect(report.draftDraw).toBe(64);
    expect(report.finalDraw).toBe(report.capacity);
  });
});


test('precision probe records unmodified CPU versus f32 arithmetic', async ({ page }, testInfo) => {
  await load(page);
  const rows = await page.evaluate(() => window.__particleCompute.precisionProbe());
  console.log('PRECISION', JSON.stringify(rows));
  await testInfo.attach('precision.json', { body: JSON.stringify(rows, null, 2), contentType: 'application/json' });
  expect(rows).toHaveLength(2);
  for (const row of rows) expect(row.count).toBe(256);
  expect(rows[0]!.cpuMismatches).toBeGreaterThan(0);
  expect(rows[0]!.separateF32Mismatches).toBe(0);
  expect(rows[1]!.cpuMismatches).toBe(0);
});
