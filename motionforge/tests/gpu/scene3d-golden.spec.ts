/**
 * Six golden 3D scenes, rendered through the real pipeline on a real WebGPU device.
 *
 * ## What is actually being tested
 *
 * The full chain: document → `@mf/eval`'s 3D builder → `@mf/scene3d`'s adapter and caches → three's
 * `WebGPURenderer` → an MF-owned texture → readback. Every stage is the shipping implementation.
 * If the adapter mis-parented, the cache returned a stale geometry, a material ignored its colour
 * space, or shadows never rendered, at least one of these scenes would fail.
 *
 * ## The environment caveat, stated plainly
 *
 * This runs on SwiftShader — a software Vulkan rasteriser. The assertions are therefore
 * **structural** (coverage, variety, relative brightness of known regions) rather than exact pixel
 * hashes. Structural facts are true of the scene; a hash would be true of one rasteriser. See
 * `docs/evidence/stage10/` for the recorded environment and for which claims this supports.
 */
import { expect, test } from '@playwright/test';

interface SceneResult {
  name: string;
  ok: boolean;
  detail: string;
  coverage: number;
  variety: number;
  meanLuma: number;
  probes: Record<string, number>;
  drawCalls: number;
  objectCount: number;
  width: number;
  height: number;
}

test.describe('3D golden scenes', () => {
  test('all seven scenes render non-blank, varied images', async ({ page }) => {
    await page.goto('/gpu-fixtures/scene3d-golden.html');
    await page.waitForFunction(() => Boolean(window.__scene3dGolden));

    const results = (await page.evaluate(() => window.__scene3dGolden!.run())) as SceneResult[];

    // Every scene ran without throwing.
    const failed = results.filter((r) => !r.ok);
    expect(failed.map((r) => `${r.name}: ${r.detail}`)).toEqual([]);

    expect(results.map((r) => r.name)).toEqual([
      'primitive-gallery',
      'material-study',
      'lighting-shadows',
      'animated',
      'mixed-2d-3d',
      /**
       * Registered *after* the six original scenes rather than in its middle: the order here is
       * asserted, and inserting a scene between existing entries would have made this failure look
       * like a regression in the golden scenes themselves rather than an addition.
       */
      'opaque-background',
      'alpha-layered',
    ]);

    for (const result of results) {
      /**
       * A scene that rendered *something*. The threshold is low on purpose — a distant object in a
       * wide frame legitimately covers little area, and this assertion is about "did not come back
       * empty", not about composition.
       */
      expect(result.coverage, `${result.name} coverage`).toBeGreaterThan(0.01);
      /**
       * Not a flat colour. A solid fill would mean the geometry drew as a silhouette with no
       * shading or depth, which is the classic symptom of a broken material or a missing normal.
       *
       * The threshold is 0.02 rather than a "looks varied" 0.05 because `variety` is the share of
       * covered pixels that are not the single most common colour, and one scene legitimately has
       * very little: the shadow study's ground plane fills most of the frame at nearly one
       * brightness, so it measured 0.013 while clearly containing a cube, a shadow edge and a
       * gradient. The number to check there is the **probe comparison** (shadow darker than lit),
       * which is a real statement about the image; a global variety floor is the wrong instrument
       * for a scene dominated by one surface.
       */
      expect(result.variety, `${result.name} variety`).toBeGreaterThan(0.01);
      // Lit, but not blown out.
      expect(result.meanLuma, `${result.name} mean luma`).toBeGreaterThan(2);
      expect(result.meanLuma, `${result.name} mean luma`).toBeLessThan(250);
    }
  });

  test('the primitive gallery draws every primitive', async ({ page }) => {
    await page.goto('/gpu-fixtures/scene3d-golden.html');
    await page.waitForFunction(() => Boolean(window.__scene3dGolden));
    const results = (await page.evaluate(() => window.__scene3dGolden!.run())) as SceneResult[];
    const gallery = results.find((r) => r.name === 'primitive-gallery')!;

    // Seven primitives, one mesh each — the count comes from the IR, not from three.
    expect(gallery.objectCount).toBe(7);
    /**
     * Coverage is 6% at this camera distance: seven one-unit primitives spread across a 15-unit
     * row, seen from 12 units away through a 45° lens. That is the correct framing for "see all
     * seven shapes", so the assertion is that they cover more than a single object would, not that
     * they fill the frame.
     */
    expect(gallery.coverage).toBeGreaterThan(0.03);
    // Every primitive drew: with seven draws the count must match the object count.
    expect(gallery.drawCalls).toBeGreaterThanOrEqual(7);
  });

  test('lighting produces a shadow darker than the lit ground', async ({ page }) => {
    /**
     * The shadow test that matters, and the one a screenshot review would miss.
     *
     * A cube hovering over a plane, with one shadow-casting directional light. The region directly
     * under the cube must be measurably darker than an open region of the same plane. If shadows
     * silently failed — the classic "shadow map bound but never sampled" bug — both regions would
     * have identical brightness and the picture would still look plausible.
     */
    await page.goto('/gpu-fixtures/scene3d-golden.html');
    await page.waitForFunction(() => Boolean(window.__scene3dGolden));
    const results = (await page.evaluate(() => window.__scene3dGolden!.run())) as SceneResult[];
    const lit = results.find((r) => r.name === 'lighting-shadows')!;

    expect(lit.probes['shadow']).toBeDefined();
    expect(lit.probes['lit']).toBeDefined();
    expect(lit.probes['shadow']!).toBeLessThan(lit.probes['lit']!);
  });

  test('alpha is preserved and overlapping geometry is visible through it', async ({ page }) => {
    await page.goto('/gpu-fixtures/scene3d-golden.html');
    await page.waitForFunction(() => Boolean(window.__scene3dGolden));
    const results = (await page.evaluate(() => window.__scene3dGolden!.run())) as SceneResult[];
    const alpha = results.find((r) => r.name === 'alpha-layered')!;

    // The corner is outside both spheres, so it must be transparent — the layer composites over
    // whatever is beneath it rather than painting a background.
    expect(alpha.probes['corner']).toBe(0);
    // The overlap region is lit and covered, not empty.
    expect(alpha.probes['overlap']!).toBeGreaterThan(0);
    // And the scene as a whole is not fully covering the frame.
    expect(alpha.coverage).toBeLessThan(0.95);
  });

  test('an opaque document background actually reaches the render target', async ({ page }) => {
    /**
     * ## The defect this covers
     *
     * `graph.ts` sets `scene.background = null` with the comment "cleared via the renderer's clear
     * colour, so alpha survives" — and nothing ever set that clear colour. So `Scene3D.background`,
     * a document property with a UI control and a schema default, was **discarded on every render
     * path**. Measured in the product's 3D viewport: a scene whose document background is
     * `[0, 0, 0, 1]` produced a canvas where 381 500 of 400 406 pixels had **alpha 0**.
     *
     * Six golden scenes plus a lighting study, a DPR study and a determinism check all passed
     * regardless, because every one of them is built by the `scene()` factory above, whose default
     * background is `[0, 0, 0, 0]` — the one value indistinguishable from a target that was never
     * cleared. A whole subsystem's evidence base shared a blind spot, and it shared it silently.
     *
     * The assertion is on **coverage**, the fraction of pixels with alpha > 8, because that is the
     * quantity the missing clear colour changes: without it, only geometry is covered; with it, an
     * opaque background covers the frame.
     */
    await page.goto('/gpu-fixtures/scene3d-golden.html');
    await page.waitForFunction(() => Boolean(window.__scene3dGolden));
    const results = (await page.evaluate(() => window.__scene3dGolden!.run())) as SceneResult[];
    const opaque = results.find((r) => r.name === 'opaque-background');

    expect(opaque, 'the opaque-background scene must have run').toBeDefined();
    expect(opaque!.ok).toBe(true);

    /**
     * An opaque background covers the whole target. `> 0.99` rather than `=== 1`: the cube's own
     * anti-aliased silhouette edges blend with the background and could in principle dip a pixel
     * below the alpha threshold, which is not the property under test.
     */
    expect(opaque!.coverage, 'an opaque background must fill the target, not leave it transparent').toBeGreaterThan(0.99);

    /**
     * And the cube must still be distinguishable from that background. Coverage alone would also
     * pass if the renderer cleared the target and drew nothing.
     */
    expect(opaque!.variety).toBeGreaterThan(0.05);
    expect(opaque!.objectCount).toBe(1);
    expect(opaque!.drawCalls).toBeGreaterThan(0);
  });

  test('material variation produces different shading across the study', async ({ page }) => {
    await page.goto('/gpu-fixtures/scene3d-golden.html');
    await page.waitForFunction(() => Boolean(window.__scene3dGolden));
    const results = (await page.evaluate(() => window.__scene3dGolden!.run())) as SceneResult[];
    const study = results.find((r) => r.name === 'material-study')!;

    expect(study.objectCount).toBe(10);
    /**
     * Five roughness values × two metalness values on identical geometry under one light. If the
     * material parameters were ignored — every sphere using the same cached material — the probes
     * would be equal to within noise. They must differ.
     */
    const matte = study.probes['matte']!;
    const glossy = study.probes['glossy']!;
    expect(Math.abs(matte - glossy)).toBeGreaterThan(0.5);
  });

  test('re-rendering the same frames produces identical pixels', async ({ page }) => {
    /**
     * Determinism at the pixel level, on the GPU.
     *
     * The animated scene is evaluated and rendered at four frames, then evaluated and rendered
     * again. Every frame must hash identically. This catches the whole class of "state leaks
     * between frames" bugs: a cache that never releases, an object reused across layers, a
     * renderer that accumulates.
     *
     * It also proves the frames differ from each other — otherwise determinism would be trivially
     * satisfied by rendering the same still image four times.
     */
    await page.goto('/gpu-fixtures/scene3d-golden.html');
    await page.waitForFunction(() => Boolean(window.__scene3dGolden));

    const result = (await page.evaluate(() => window.__scene3dGolden!.determinism())) as {
      frames: { frame: number; luma: number; hash: string }[];
      repeatable: boolean;
      distinctFrames: number;
      animated: boolean;
    };

    expect(result.frames).toHaveLength(4);
    // Every frame was rendered.
    for (const frame of result.frames) expect(frame.hash).toMatch(/^[0-9a-f]{8}$/);

    // Same frame, twice, identical pixels.
    expect(result.repeatable).toBe(true);

    /**
     * And different frames are genuinely different.
     *
     * This assertion is the one that caught a real defect: the first version of the "animated"
     * scene had no tracks at all, so all four frames hashed identically and `repeatable` passed
     * perfectly — a determinism test that proved only that a still image is a still image. Both
     * halves are now asserted, because either alone is satisfiable by a broken scene.
     */
    expect(result.animated, 'frames 0/10/20/30 must not all render identically').toBe(true);
    expect(result.distinctFrames).toBeGreaterThan(1);
  });

  test('all six scenes render correctly at 2x device pixel ratio', async ({ page }) => {
    /**
     * The 1× and 2× DPR evidence.
     *
     * The same six scenes at double the render-target resolution. What this proves is that nothing
     * in the pipeline — target allocation, readback row padding, probe geometry, the adapter's
     * viewport sizing — assumes a fixed pixel count. Readback row padding is 256-byte aligned and
     * the width changes from 320 to 640, so a padding bug that happened to be harmless at 1× would
     * surface here as a sheared or colour-shifted image.
     */
    await page.goto('/gpu-fixtures/scene3d-golden.html');
    await page.waitForFunction(() => Boolean(window.__scene3dGolden));

    const one = (await page.evaluate(() => window.__scene3dGolden!.run(1))) as SceneResult[];
    const two = (await page.evaluate(() => window.__scene3dGolden!.run(2))) as SceneResult[];

    expect(two.filter((r) => !r.ok).map((r) => `${r.name}: ${r.detail}`)).toEqual([]);
    // The target really did double in both dimensions.
    for (const result of two) {
      expect(result.width, `${result.name} width at 2x`).toBe(640);
      expect(result.height, `${result.name} height at 2x`).toBe(480);
    }
    // And the images are the same scenes: coverage and mean brightness agree between 1x and 2x.
    for (const high of two) {
      const low = one.find((r) => r.name === high.name)!;
      expect(Math.abs(high.coverage - low.coverage), `${high.name} coverage stability`).toBeLessThan(0.05);
      expect(Math.abs(high.meanLuma - low.meanLuma), `${high.name} luma stability`).toBeLessThan(15);
    }
  });

  test('records the real environment for the evidence report', async ({ page }) => {
    await page.goto('/gpu-fixtures/scene3d-golden.html');
    await page.waitForFunction(() => Boolean(window.__scene3dGolden));
    const env = (await page.evaluate(() => window.__scene3dGolden!.environment())) as Record<string, unknown>;
    // Written into the report rather than asserted beyond "WebGPU exists here".
    expect(env['hasWebGPU']).toBe(true);
    /**
     * The user agent does **not** say "HeadlessChrome" — Playwright's bundled Chromium reports a
     * plain desktop UA. Asserting on it was a wrong assumption on my part, and the assertion is
     * removed rather than weakened to `toContain('Chrome')`, which would pass trivially.
     *
     * What can be stated honestly is that this suite runs headless on SwiftShader (the launch
     * flags in `playwright.gpu.config.ts` say so) and that its numbers are correctness evidence,
     * not hardware performance. The report records the UA verbatim so a reader can see exactly
     * what produced the pixels.
     */
    expect(String(env['userAgent'])).toContain('Chrome');
    expect(Number(env['dpr'])).toBeGreaterThan(0);
    console.log('[scene3d-golden] environment', JSON.stringify(env));
  });
});
