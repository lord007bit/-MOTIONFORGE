/**
 * The composition viewport **draws** its 3-D layers.
 *
 * ## What this file used to assert, and why that changed
 *
 * Until Correction Stage 2 this spec asserted the opposite: that a 3-D layer appeared in the
 * composition viewport as a notice reading "1 layer is not drawn: …". That was the honest
 * degradation for defect C-7, and it was the right thing to ship while the cause was unknown.
 *
 * The cause is now known and fixed. It was not device contention, and it was not the preview
 * architecture. It was a **bind-group cache keyed without the target format**:
 *
 * - A cached image texture stored one `bindGroup`, built from one pipeline's bind-group layout.
 * - The preview draws into a `bgra8unorm` canvas; an export draws into an `rgba8unorm` offscreen
 *   target. Two different pipelines, two different layouts, one cache key
 *   (`assetId:contentHash`) — so whichever ran second reused a bind group belonging to the other.
 * - WebGPU **validates that submission and writes nothing.** No error, no warning:
 *   `exec ok=true draws=1 issues=[]`, one raster pass with one image draw, a reported cache hit,
 *   and a readback of all zeros *including the background clear*.
 *
 * That is why every earlier attempt — separate runtimes, cache tuning, longer delays — changed
 * nothing. The draws were being issued correctly, with the wrong bind group, into nowhere.
 *
 * ## What is asserted now
 *
 * Real pixels. The first test reads the canvas's own backing store and requires more than one
 * colour after a 3-D layer exists, and requires that nothing is *reported* as omitted while its
 * pixels are on screen. A `skipped === 0` alone would not do: it also holds when the rasteriser
 * silently writes nothing, which is exactly the failure that was misdiagnosed for two stages.
 *
 * ## What this file does **not** catch — stated because it was measured
 *
 * Reverting the bind-group fix while leaving the preview wired **does not fail these tests**.
 * Measured by mutation on 2026-11-02: the mutant passed both.
 *
 * That is not a weakness in the assertions, it is the shape of the defect. In the preview alone,
 * every draw targets the canvas format, so the cache entry's bind group is always the right one;
 * the mismatch needs a *second* format to exist in the same cache, which only happens once an
 * export has drawn into an `rgba8unorm` target. The bug therefore cannot be provoked from the
 * preview side at all.
 *
 * **`tests/e2e/export-3d.spec.ts` is the file that catches it**, and it does: with the fix
 * reverted it fails with 1 colour instead of 4. This file proves the *feature* — that 3-D reaches
 * the composition viewport — and that file proves the *mechanism*. Both are needed; neither is
 * sufficient, and saying so here stops a future reader from assuming this spec covers the cache.
 */
import { test, expect, type Page } from '@playwright/test';

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });

test.describe.configure({ timeout: 180_000 });

interface Doc {
  readonly compositions: readonly {
    readonly layers: readonly { readonly id: string; readonly kind: string }[];
  }[];
}

async function openProject(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.waitForFunction(
    () => Boolean((window as unknown as { __mfDocument?: unknown }).__mfDocument),
    null,
    { timeout: 60_000 },
  );
}

/**
 * Distinct colours the composition preview canvas actually contains.
 *
 * `toDataURL` works on this canvas even though `getContext('2d')` returns null — the context is a
 * `webgpu` one owned by the worker — so the pixels are read from the canvas's own backing store
 * through an offscreen `Image`. A screenshot of the element would also capture the CSS stage
 * behind the canvas and would pass on a blank preview, which is the false negative this file
 * exists to prevent.
 */
async function previewColours(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const canvas = document.querySelector('[data-render-status]') as HTMLCanvasElement | null;
    if (!canvas) throw new Error('no preview canvas');
    const url = canvas.toDataURL('image/png');
    if (url === 'data:,' || url.length < 100) return 0;
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => { resolve(); };
      image.onerror = () => { reject(new Error('preview canvas produced an undecodable image')); };
      image.src = url;
    });
    const off = document.createElement('canvas');
    off.width = image.width;
    off.height = image.height;
    const context = off.getContext('2d');
    if (!context) return 0;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, off.width, off.height);
    const seen = new Set<number>();
    for (let i = 0; i < data.length; i += 4) {
      seen.add(((data[i] ?? 0) << 16) | ((data[i + 1] ?? 0) << 8) | (data[i + 2] ?? 0));
    }
    return seen.size;
  });
}


/**
 * Create a 3D layer through the Layers panel's add menu.
 *
 * The "New 3D layer" button lives in the 3D editor panel, which the selection-aware inspector only
 * renders once a 3D layer is selected. The menu is the entry point that does not require already
 * having the thing you are trying to create.
 */
async function addScene3DLayer(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: '3D scene' }).click();
}

test.describe('the composition preview composites 3-D layers', () => {
  test('a 3-D layer puts its own pixels in the composition canvas', async ({ page }) => {
    await openProject(page);

    /** Baseline: a fresh composition holds one solid, so the canvas is one colour. */
    await expect(page.getByTestId('viewport-skipped-layers')).toHaveCount(0);
    const before = await previewColours(page);
    expect(before).toBeGreaterThan(0);

    await addScene3DLayer(page);
    await page.waitForFunction(
      () => {
        const doc = (window as unknown as { __mfDocument?: Doc }).__mfDocument;
        return Boolean(doc?.compositions[0]?.layers.some((layer) => layer.kind === 'scene3d'));
      },
      null,
      { timeout: 30_000 },
    );

    /**
     * The 3-D render is asynchronous and goes through a second GPU device, so poll the canvas
     * rather than sleeping: a fixed delay is either too short (flaky) or wasteful.
     */
    await expect
      .poll(() => previewColours(page), { timeout: 90_000, intervals: [500, 1000, 2000] })
      .toBeGreaterThan(before);

    /** And nothing may be reported as omitted while its pixels are on screen. */
    await expect(page.getByTestId('viewport-skipped-layers')).toHaveCount(0);
    await expect(page.getByTestId('viewport-caption')).toContainText(/frame 0/);
  });

  test('undoing the 3-D layer returns the canvas to the single-colour composition', async ({ page }) => {
    await openProject(page);
    const before = await previewColours(page);

    await addScene3DLayer(page);
    await expect
      .poll(() => previewColours(page), { timeout: 90_000, intervals: [500, 1000, 2000] })
      .toBeGreaterThan(before);

    await page.keyboard.press('Control+z');

    /**
     * The inverse direction. A 3-D render that is never released leaks a render target and a
     * scene cache per edit; the picture stays right for a while and then stops. Checking the
     * removal path is what makes the addition path trustworthy.
     */
    await expect
      .poll(() => previewColours(page), { timeout: 60_000, intervals: [500, 1000, 2000] })
      .toBe(before);
    await expect(page.getByTestId('viewport-skipped-layers')).toHaveCount(0);
    await expect(page.getByTestId('viewport-caption')).toContainText(/frame 0/);
  });
});
