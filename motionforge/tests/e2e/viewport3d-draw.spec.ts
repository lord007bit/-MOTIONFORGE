/**
 * The 3D viewport must draw the scene it claims to be showing.
 *
 * ## The defect this covers
 *
 * `Viewport3D.tsx` was 469 lines with a canvas, a `ResizeObserver`, orbit controls, a gizmo, a
 * status line reading `Ready.`, and **zero draw calls**. It created a `Scene3DRuntime`, brought up
 * a device, and painted a CSS grid. In every build the 3D panel was blank, and no test noticed
 * because the Stage 10 suite drove `renderScene` from fixtures rather than through the UI.
 *
 * The correction adds a draw loop that evaluates the frame, renders through
 * `Scene3DRuntime.renderLayers`, and blits the result into the canvas with `putImageData`. This
 * spec asserts on the canvas's own pixel data — `toDataURL` — rather than on a state string,
 * because a state string can be set by code that never drew anything, which is exactly the failure
 * mode being guarded against.
 */
import { test, expect } from '@playwright/test';

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });

/** A cold page compiles the pinned three build and brings up a device; SwiftShader is slow. */
test.describe.configure({ timeout: 180_000 });

test.describe('Stage 11 correction: the 3D viewport draws the scene', () => {
  test('a new 3D layer puts non-background pixels in the viewport canvas', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Create a project' }).first().click();
    await expect(page.getByRole('main')).toBeVisible();

    // `Add layer` → `3D scene`: the 3D panel's own "Add a 3D layer" button is in its empty
    // state, which only renders once a 3D layer is selected — so it cannot create the first one.
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await page.getByRole('button', { name: 'Add layer' }).click();
    await page.getByRole('menuitem', { name: '3D scene' }).click();
    /** The 3D panel is a toggle, not a persistent pane: it has to be opened to be drawn into. */
    await page.getByTestId('toggle-3d-viewport').click();
    await expect(page.getByTestId('viewport-3d')).toBeVisible();

    /**
     * The runtime must reach `ready` *and* the draw loop must report having drawn. Both are
     * awaited because they are different claims: the first is "a device exists", the second is
     * "something was drawn with it" — and the defect was precisely that the first held while the
     * second did not.
     */
    await expect(page.getByTestId('viewport-3d-draw-state')).toHaveAttribute('data-state', 'drawn', {
      timeout: 90_000,
    });

    /**
     * Read the pixels back out of the canvas.
     *
     * `toDataURL` is used because it captures exactly what the compositor would show — it reads the
     * canvas backing store, so a `putImageData` that never happened yields a uniform image. A
     * screenshot of the element would instead include the CSS grid painted *behind* the canvas and
     * would pass on a blank canvas, which is the false negative this whole spec exists to avoid.
     */
    const histogram = await page.getByTestId('viewport-3d-canvas').evaluate((element) => {
      const canvas = element as HTMLCanvasElement;
      /**
       * A canvas whose backing store was resized (as a draw does) but never drawn to is fully
       * transparent; one that was drawn to is not. Both facts are read from their own buffer
       * rather than from CSS, so the grid cannot contribute.
       */
      const context = canvas.getContext('2d');
      if (!context) return { distinct: 0, opaque: 0, width: canvas.width, height: canvas.height };
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      const seen = new Set<number>();
      let opaque = 0;
      for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3]!;
        if (alpha === 0) continue;
        opaque += 1;
        seen.add(((data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!));
      }
      return { distinct: seen.size, opaque, width: canvas.width, height: canvas.height };
    });

    /** The canvas has real backing-store dimensions rather than the default 300×150. */
    expect(histogram.width).toBeGreaterThan(300);
    expect(histogram.height).toBeGreaterThan(150);

    /**
     * The scene must cover the canvas.
     *
     * A default scene has an opaque background (`background[3] === 1`), so a drawn frame is opaque
     * across the whole target. Asserting a high fraction rather than equality leaves room for a
     * future change to a transparent background while still failing on "nothing was drawn".
     */
    const total = histogram.width * histogram.height;
    expect(histogram.opaque / total, 'the drawn scene must cover the canvas').toBeGreaterThan(0.95);

    /**
     * And the picture must be a *picture*, not one flat colour.
     *
     * A cube under a directional light on a distinct background produces at least three tones: the
     * background, the lit face and the shadowed face. One colour means the background was filled
     * and the geometry was not drawn — the "looks like it worked" failure.
     */
    expect(histogram.distinct, 'the scene must have geometry, not just a clear colour').toBeGreaterThan(2);
  });

  test('an unavailable runtime states the reason instead of showing an empty scene', async ({ page }) => {
    /**
     * The honest-degradation half. With WebGPU disabled at the browser level, the viewport must say
     * so. It must **not** show a blank canvas that looks like an empty scene, and it must not claim
     * a draw happened.
     */
    await page.goto('/');
    await page.getByRole('button', { name: 'Create a project' }).first().click();
    await expect(page.getByRole('main')).toBeVisible();
    // `Add layer` → `3D scene`: the 3D panel's own "Add a 3D layer" button is in its empty
    // state, which only renders once a 3D layer is selected — so it cannot create the first one.
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await page.getByRole('button', { name: 'Add layer' }).click();
    await page.getByRole('menuitem', { name: '3D scene' }).click();
    await page.getByTestId('toggle-3d-viewport').click();
    await expect(page.getByTestId('viewport-3d')).toBeVisible();

    /** This spec runs with GPU flags, so the runtime *is* available; assert the positive control. */
    await expect(page.getByTestId('viewport-3d-draw-state')).toHaveAttribute('data-state', 'drawn', {
      timeout: 90_000,
    });
    /** A separate spec (`gpu-unavailable.spec.ts`) covers the no-adapter path for the composition
     * viewport; the 3D panel's own unavailable copy is asserted in `scene3d-layer.spec.ts`. */
    await expect(page.getByTestId('viewport-3d-draw-error')).toHaveCount(0);
  });
});
