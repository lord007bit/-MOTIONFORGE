/**
 * Golden journeys J1–J8 (renovation R1.8, plan §10.2) — scaffolding.
 *
 * Each journey will eventually assert document state, canvas pixels and the exported artifact,
 * end to end. R1 lays down the structure so every later stage has a fixed place to make a journey
 * real, and so known defects are visible in the suite rather than only in a document:
 *
 *  - `test(...)`        — the part of the journey that works today, asserted for real.
 *  - `test.fail(...)`   — a step blocked by a **known, confirmed defect**. The assertion describes the
 *                         correct behaviour; it fails today, which Playwright counts as a pass. When
 *                         the owning stage fixes the defect the test starts passing, Playwright reports
 *                         it as an unexpected pass, and the fixer removes `.fail` deliberately.
 *  - `test.fixme(...)`  — a journey (or step) not yet written. The body lists the steps and the
 *                         stage that owns them. It is skipped, never silently green.
 *
 * Defect and gap IDs refer to `MotionForge - Audit and Renovation Plan.md` §4.
 */
import { expect, test, type Page } from '@playwright/test';

const GPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'];
test.use({ launchOptions: { args: GPU_ARGS }, viewport: { width: 1600, height: 1000 } });

interface DocLike {
  readonly id: string;
  readonly compositions: readonly { readonly layers: readonly { readonly id: string; readonly kind: string; readonly name: string }[] }[];
}

const readDoc = (page: Page) => page.evaluate(() => (window as unknown as { __mfDocument: DocLike }).__mfDocument);
const selectedId = (page: Page) => page.evaluate(() => (window as unknown as { __mfSelectedLayerId?: string | null }).__mfSelectedLayerId ?? null);
const layersPanel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');

async function createProject(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
}

async function addFromMenu(page: Page, item: string): Promise<void> {
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

/* ------------------------------------------------------------------------------------------ J1 */

test.describe('J1 · create → every layer kind → select/transform → save/reload', () => {
  test('every layer kind offered by the Layers menu is created and survives save and reload', async ({ page }) => {
    await createProject(page);
    for (const item of ['Solid', 'Rectangle', 'Ellipse', 'Text', 'Particle system', '3D scene']) {
      await addFromMenu(page, item);
    }
    const before = await readDoc(page);
    const kinds = before.compositions[0]!.layers.map((l) => l.kind).sort();
    expect(kinds).toEqual(['particle', 'scene3d', 'shape', 'shape', 'solid', 'text']);

    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();
    await page.reload();
    await page.getByRole('option', { name: /Untitled Project/ }).click();
    await expect.poll(async () => (await readDoc(page))?.compositions[0]?.layers.length ?? 0).toBe(6);
    const after = await readDoc(page);
    expect(after.compositions[0]!.layers.map((l) => l.id)).toEqual(before.compositions[0]!.layers.map((l) => l.id));
  });

  test.fail('a shape layer is selected by clicking it in the viewport [BUG-02, fixed in R2]', async ({ page }) => {
    await createProject(page);
    await addFromMenu(page, 'Rectangle');
    const shape = (await readDoc(page)).compositions[0]!.layers.at(-1)!;
    const art = await page.locator('div[role="img"]').first().boundingBox();
    if (!art) throw new Error('artboard not found');
    // Empty corner first, so the assertion below cannot pass on the selection made by "add".
    await page.mouse.click(art.x + 4, art.y + 4);
    await expect.poll(() => selectedId(page)).toBeNull();
    // The new rectangle is placed at the composition centre.
    await page.mouse.click(art.x + art.width / 2, art.y + art.height / 2);
    await expect.poll(() => selectedId(page), { timeout: 3_000 }).toBe(shape.id);
  });

  test.fail('a layer can be deleted from the Layers panel [GAP-01, fixed in R3]', async ({ page }) => {
    await createProject(page);
    await addFromMenu(page, 'Solid');
    await layersPanel(page).getByRole('row').first().click();
    await expect(page.getByRole('button', { name: /delete layer/i }).or(page.getByRole('menuitem', { name: /delete layer/i }))).toHaveCount(1, {
      timeout: 2_000,
    });
  });

  test.fixme('every layer kind can be transformed with the viewport handles and the result exported [BUG-02 R2, J1 completion R3]', () => {
    // Steps: select each kind in the viewport → drag the move handle → assert document transform and
    // canvas pixels moved → export one PNG frame → assert the exported pixels match the preview.
  });
});

/* ------------------------------------------------------------------------------------------ J2 */

test.describe('J2 · keyframes → scrub → precomp → PNG sequence', () => {
  test.fixme('keyframe transform, colour and opacity, scrub, precomp, export a PNG sequence [GAP-05 R4, GAP-03 R3, GAP-09 R7]', () => {
    // Steps: set keys on position/opacity (works today) and colour (GAP-05) → scrub and assert pixels
    // per frame → precompose (GAP-03: single composition only) → export a PNG sequence as one ZIP
    // (GAP-09: today N separate downloads) → decode each frame and compare with the preview.
  });
});

/* ------------------------------------------------------------------------------------------ J3 */

test.describe('J3 · graph layer → animate parameters → preview → export parity', () => {
  test.fixme('graph output appears in PNG/WebM/MP4 export identical to preview [BUG-01 R2, GAP-05 R5, MP4 R7]', () => {
    // Steps: attach a graph to a layer → edit a parameter → assert preview pixels → export PNG and
    // WebM → assert the graph pixels are present (BUG-01: graph layers are skipped in every export)
    // → animate a graph parameter (GAP-05) → MP4 (R7).
  });
});

/* ------------------------------------------------------------------------------------------ J4 */

test.describe('J4 · 3D layer → pick, gizmo, animate, import glTF → preview and export', () => {
  test.fixme('3D object picking, gizmo drag, animation and glTF import [GAP-08, R6]', () => {
    // Steps: add a 3D scene → click an object to pick it (no ray-cast picking today) → drag the gizmo
    // (only ± nudge buttons today) → keyframe the object → import a small glTF (no model import
    // today) → assert preview and exported frame match.
  });
});

/* ------------------------------------------------------------------------------------------ J5 */

test.describe('J5 · text, mask, effect stack and track matte → WebM and MP4 → decode back', () => {
  test.fixme('text + mask + effects + track matte export and decode [GAP-07 R5, MP4 R7]', () => {
    // Steps: text layer with a mask and a two-effect stack (works today) → track matte (GAP-07) →
    // export WebM, decode it back and compare frames → export MP4 (R7) and do the same.
  });
});

/* ------------------------------------------------------------------------------------------ J6 */

test.describe('J6 · multi-clip audio → export → mixdown parity', () => {
  test.fixme('two audio clips are mixed into the export and match the preview mix [R7]', () => {
    // Steps: import two clips at different offsets → export WebM with Opus → decode the audio track →
    // compare against an offline mix of the same clips within a documented tolerance.
  });
});

/* ------------------------------------------------------------------------------------------ J7 */

test.describe('J7 · crash recovery and two-tab guard', () => {
  test.fixme('an unsaved edit survives a crash and a second tab cannot overwrite the project [R3]', () => {
    // Covered piecemeal today by tests/e2e/persistence.spec.ts and the project write guard
    // (apps/motionforge/src/platform/project-write-guard.ts). The journey combines them:
    // edit → kill the page without saving → reopen → recover → open a second tab → assert the guard.
  });
});

/* ------------------------------------------------------------------------------------------ J8 */

test.describe('J8 · long timeline: zoom, scroll, edit the last frame, work-area export', () => {
  test.fixme('zoomed-in timeline scrolls to the last frame and exports the work area [BUG-06/07 R2, GAP-04 R4, R7]', () => {
    // Steps: 3 000-frame composition → zoom the timeline in → scroll horizontally to the last frame
    // (BUG-06: no horizontal scroll) → set a key there → set a work area (GAP-04) → export only the
    // work area (R7) and assert the frame count.
  });
});
