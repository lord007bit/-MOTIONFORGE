import { expect, test, type Page } from '@playwright/test';

/**
 * Ten-step end-to-end authoring workflow.
 *
 * Every other spec checks one surface. This one checks that the surfaces form a
 * single product: a project is created, animated, edited in the timeline, edited
 * in the graph, transformed in the viewport with a gizmo, saved, reloaded, and
 * still evaluates to the same thing at the same frame.
 *
 * ## Why the steps assert through the UI rather than through internals
 *
 * A test that reads a store would pass even if the panel stopped rendering. Each
 * assertion below reads what the user would see — a spinbutton value, a timeline
 * keyframe marker, the graph's key count, the aria-valuenow of the scrubber —
 * because that is the surface the brief requires to be true.
 *
 * ## Determinism of the assertions
 *
 * The workflow pins the frame explicitly (Home, then ArrowRight ×n) rather than
 * letting playback run, so no assertion depends on timing. The one exception is
 * the transport step in `app.spec.ts`, which is deliberately about time.
 */

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS } });

const layersPanel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');
const ruler = (page: Page) => page.getByRole('slider', { name: 'Playhead position' });
const timeline = (page: Page) => page.getByTestId('timeline');

/** Seek exactly, using the ruler's keyboard contract rather than a pixel click. */
const seekTo = async (page: Page, frame: number): Promise<void> => {
  await ruler(page).focus();
  await page.keyboard.press('Home');
  for (let i = 0; i < frame; i += 1) await page.keyboard.press('ArrowRight');
  await expect(ruler(page)).toHaveAttribute('aria-valuenow', String(frame));
};

const inspectorValue = async (page: Page, label: string): Promise<string> =>
  await page.getByRole('spinbutton', { name: label, exact: true }).inputValue();


/**
 * Add a solid layer.
 *
 * The Layers panel used to have a one-click "Add" button that always produced a solid; it is now an
 * "Add layer" menu with the real layer kinds. These call sites all want a solid, which is the last
 * item, so the helper keeps them honest without each spec re-implementing the menu dance.
 */
async function addSolidLayer(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Solid' }).click();
}

test.describe('ten-step authoring workflow', () => {
  test('create → layer → select → orient → animate → scrub → graph → gizmo → keys → persist', async ({ page }) => {
    /* ---------------- 1. Create a project ------------------------------- */
    await page.goto('/');
    await page.getByRole('button', { name: 'Create a project' }).first().click();
    await expect(page.getByRole('banner')).toContainText('Untitled Project');
    await expect(page.getByRole('heading', { name: 'No composition open' })).toHaveCount(0);
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
      timeout: 20_000,
    });

    /* ---------------- 2. Add two layers -------------------------------- */
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await addSolidLayer(page);
    await addSolidLayer(page);
    await expect(layersPanel(page).getByRole('row')).toHaveCount(2);
    await expect(layersPanel(page).getByRole('row', { name: /Solid 1/ })).toBeVisible();
    await expect(layersPanel(page).getByRole('row', { name: /Solid 2/ })).toBeVisible();

    /* ---------------- 3. Select a layer in the Layers panel ------------- */
    await layersPanel(page).getByRole('row', { name: /Solid 1/ }).click();
    await expect(page.getByTestId('inspector-selection')).toContainText('Solid 1');
    await expect(layersPanel(page).locator('[role="row"][aria-selected="true"]')).toHaveCount(1);
    // The timeline mirrors the same single selection.
    await expect(timeline(page).locator('button[aria-label^="Select "][aria-pressed="true"]')).toHaveCount(1);

    // Baseline orientation, so later steps are assertions rather than guesses.
    expect(await inspectorValue(page, 'X')).toBe('80');
    expect(await inspectorValue(page, 'Rotation')).toBe('0');

    /* ---------------- 4. Animate: key X at 0, edit value at 30, key ----- */
    await seekTo(page, 0);
    await page.getByRole('button', { name: /^Set Position X keyframe at frame 0$/ }).click();
    await expect(timeline(page).getByTestId('keyframe')).toHaveCount(1);

    await seekTo(page, 30);
    const x = page.getByRole('spinbutton', { name: 'X', exact: true });
    await x.fill('420');
    await x.blur();

    // Editing an *animated* property at an unkeyed frame writes a key there.
    // Writing the static instead would be invisible — the track overrides it on
    // every frame it covers — so the field would accept 420 and immediately read
    // 80 back, which is the inert-control failure the brief forbids. The keying
    // button's own state confirms the same key from the other surface.
    await expect(timeline(page).getByTestId('keyframe')).toHaveCount(2);
    await expect(x).toHaveValue('420');
    await expect(page.getByRole('button', { name: /^Remove Position X keyframe at frame 30$/ })).toBeVisible();

    /* ---------------- 5. Scrub: the value is interpolated, not stepped -- */
    await seekTo(page, 15);
    // Linear between 80 @0 and 420 @30 is 250 at frame 15. Exact: the evaluator
    // is deterministic and the inspector reads the same resolution order the
    // renderer does.
    expect(await inspectorValue(page, 'X')).toBe('250');

    /* ---------------- 6. Graph editor shows the same curve -------------- */
    const graph = page.getByTestId('graph-editor');
    await expect(graph).toBeVisible();
    await expect(graph).toContainText('1 curve');
    await expect(page.getByTestId('graph-svg')).toBeVisible();
    // Two keys on one curve, drawn from the canonical track.
    await expect(page.getByTestId('graph-key')).toHaveCount(2);
    // The shared playhead is drawn in the graph too, at the same frame.
    await expect(graph).toContainText('frame 15');

    /* ---------------- 7. Transform with a viewport gizmo ---------------- */
    await page.getByRole('button', { name: 'Move tool' }).click();
    await expect(page.getByRole('button', { name: 'Move tool' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('gizmo-overlay')).toBeVisible();

    // The gizmo writes a *key at the playhead*, so the animated value is not
    // silently overridden for a single frame: after the drag, frame 15 is keyed.
    const art = await page.getByTestId('viewport-artboard').boundingBox();
    if (!art) throw new Error('artboard not found');
    const zoom = art.width / 1920;
    // Centre of the 100x100 solid at its interpolated position (250, 80 at frame 15).
    const cx = art.x + (250 + 50) * zoom;
    const cy = art.y + (80 + 50) * zoom;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 40 * zoom, cy, { steps: 6 });
    await page.mouse.up();

    await expect(ruler(page)).toHaveAttribute('aria-valuenow', '15');
    const afterDrag = Number(await inspectorValue(page, 'X'));
    expect(afterDrag).toBeGreaterThan(250);

    /* ---------------- 8. Undo restores the pre-drag value --------------- */
    await page.keyboard.press('Control+z');
    expect(await inspectorValue(page, 'X')).toBe('250');

    /* ---------------- 9. Delete a key in the timeline, undo it ---------- */
    // Deletion is a real command: the key leaves the timeline, the curve changes,
    // and one Ctrl+Z brings both back. `Delete` is bound to the surface that owns
    // focus, so the key is clicked (which focuses the timeline) before pressing it.
    await expect(timeline(page).getByTestId('keyframe')).toHaveCount(2);
    const lastKey = timeline(page).getByTestId('keyframe').last();
    await lastKey.click();
    await page.keyboard.press('Delete');
    await expect(timeline(page).getByTestId('keyframe')).toHaveCount(1);
    // With the frame-30 key gone the curve holds 80 everywhere, including frame 15.
    await expect(ruler(page)).toHaveAttribute('aria-valuenow', '15');
    expect(await inspectorValue(page, 'X')).toBe('80');

    await page.keyboard.press('Control+z');
    await expect(timeline(page).getByTestId('keyframe')).toHaveCount(2);
    expect(await inspectorValue(page, 'X')).toBe('250');

    /* ---------------- 10. Save, reload, reopen: data intact ------------- */
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();
    await page.keyboard.press('F2');
    await page.getByLabel('Project name').fill('Workflow Reel');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();

    await page.reload();
    await expect(page.getByRole('heading', { name: 'No composition open' })).toBeVisible();
    await page.getByRole('option', { name: /Workflow Reel/ }).click();
    await expect(page.getByRole('banner')).toContainText('Workflow Reel');
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
      timeout: 20_000,
    });

    // The animation survived the round trip: same track, same two keys.
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await layersPanel(page).getByRole('row', { name: /Solid 1/ }).click();
    await expect(timeline(page).getByTestId('keyframe')).toHaveCount(2);

    // …and evaluates to the same value at the same frame.
    await seekTo(page, 15);
    expect(await inspectorValue(page, 'X')).toBe('250');
    await seekTo(page, 30);
    expect(await inspectorValue(page, 'X')).toBe('420');
  });
});
