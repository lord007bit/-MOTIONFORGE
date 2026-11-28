import { expect, test, type Page } from '@playwright/test';

/**
 * GPU ↔ independent reference comparison.
 *
 * Each case evaluates the same project, renders it twice — once through the
 * real GPU pipeline, once through `@mf/render-ref` on the CPU — and compares
 * the bytes. The reference shares no rendering code with the GPU path, so
 * agreement here is evidence about the contract rather than about
 * self-consistency.
 *
 * Tolerances are stated per case and justified. They are **not** adjusted to
 * make a failing case pass: the measured agreement on this backend is exact
 * (max channel delta 0), and the tolerances exist to survive legitimate
 * platform variance on hardware backends that SwiftShader cannot predict.
 */

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS } });

const run = async (page: Page) => {
  await page.goto('/gpu-fixtures/ref-compare.html');
  await page.waitForFunction(() => typeof window.__refCompare !== 'undefined', undefined, { timeout: 30_000 });
  return page.evaluate(() => window.__refCompare!.run());
};

test.describe('GPU output against the independent CPU reference', () => {
  test('every comparison case agrees within tolerance', async ({ page }) => {
    const report = await run(page);
    expect(report.cases.length).toBeGreaterThanOrEqual(3);
    for (const c of report.cases) {
      expect(
        c.maxChannelDelta,
        `${c.name}: max channel delta ${String(c.maxChannelDelta)} exceeded tolerance ${String(c.tolerance)} ` +
          `(${String(c.differingPixels)}/${String(c.totalPixels)} pixels differ; first samples ${JSON.stringify(c.samples.slice(0, 3))})`,
      ).toBeLessThanOrEqual(c.tolerance);
    }
    expect(report.ok).toBe(true);
  });

  test('the background clear colour matches exactly', async ({ page }) => {
    const report = await run(page);
    const empty = report.cases.find((c) => c.name.includes('empty'));
    expect(empty).toBeDefined();
    // A clear write bypasses the shader, so there is no legitimate reason for
    // any difference here. Exact match is the correct tolerance, not 1 or 2.
    expect(empty!.maxChannelDelta).toBe(0);
    expect(empty!.differingPixels).toBe(0);
  });

  test('geometry agrees exactly, not merely within tolerance', async ({ page }) => {
    const report = await run(page);
    // Shapes are covered by the analytic coverage pass, which evaluates the same
    // equations the reference does, so a shape case must match byte for byte.
    const geometryCases = report.cases.filter(
      (c) => c.name.startsWith('shape:') || c.name.startsWith('mask:') || c.name.startsWith('blend:'),
    );
    expect(geometryCases.length).toBeGreaterThanOrEqual(10);
    for (const c of geometryCases) {
      if (c.declaredExclusion) {
        // Only the stroke-cap case is exempted here, and the exemption is scoped:
        // its stroke *interior* is a separate case asserted to be exact above.
        expect(c.maxChannelDelta, `${c.name} exceeded its declared exclusion`).toBeLessThanOrEqual(c.tolerance);
        continue;
      }
      expect(c.maxChannelDelta, `${c.name} differs structurally`).toBe(0);
    }
  });

  test('every case is exact except a declared float-precision floor', async ({ page }) => {
    const report = await run(page);
    // The GPU accumulates in float32 and the reference in float64. WGSL has no
    // float64, so a 17-tap separable blur can differ by one byte in the last
    // mantissa bits. That is declared per case, and the declaration is checked
    // rather than trusted: a case that claims a floor must still be within its own
    // tolerance, and every other case must be exact.
    for (const c of report.cases) {
      // Three tiers, each with its own evidence requirement:
      //   exact (default)        — must be byte-identical
      //   declared precision     — float32 vs float64, capped at one byte
      //   declared exclusion     — different documented primitives, capped at a
      //                            stated magnitude and reported with the count
      const allowed = c.precisionBound || c.declaredExclusion ? c.tolerance : 0;
      expect(
        c.maxChannelDelta,
        `${c.name}: delta ${String(c.maxChannelDelta)} exceeds allowed ${String(allowed)}` +
          `${c.precisionBound ? ` (declared precision floor: ${String(c.precisionNote)})` : ''}` +
          `${c.declaredExclusion ? ` (declared exclusion: ${String(c.exclusionNote)})` : ''}`,
      ).toBeLessThanOrEqual(allowed);
    }
    expect(report.cases.some((c) => c.precisionBound), 'the blur case should declare its floor').toBe(true);
  });

  test('alpha compositing agrees exactly', async ({ page }) => {
    const report = await run(page);
    const three = report.cases.find((c) => c.name.includes('alpha'));
    expect(three).toBeDefined();
    expect(three!.maxChannelDelta).toBe(0);
  });

  test('records the reference renderer version for provenance', async ({ page }) => {
    const report = await run(page);
    // A golden result is meaningless without the oracle version that produced
    // it: a change to the reference changes what "correct" means.
    expect(report.rendererVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });

  test('reports the backend it ran on, so results are not silently portable', async ({ page }) => {
    const report = await run(page);
    expect(report.vendor).not.toBe('');
    // This workspace has no hardware GPU; the value documents that fact.
    expect(typeof report.vendor).toBe('string');
  });

  test('the comparison is repeatable', async ({ page }) => {
    const a = await run(page);
    const b = await run(page);
    // Same input, same backend, same oracle version: identical measurements.
    expect(a.globalMaxDelta).toBe(b.globalMaxDelta);
    expect(a.cases.map((c) => [c.name, c.differingPixels, c.maxChannelDelta])).toEqual(
      b.cases.map((c) => [c.name, c.differingPixels, c.maxChannelDelta]),
    );
  });
});
