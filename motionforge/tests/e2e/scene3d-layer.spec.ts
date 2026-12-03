/**
 * Stage 10 end-to-end: a 3D layer through the real UI.
 *
 * The claims a user would notice if they were false:
 *
 * - creating a 3D layer produces a scene with something in it, not an empty viewport;
 * - the viewport opens and its runtime is genuinely ready (not silently degraded);
 * - adding a primitive through the toolbar reaches the document;
 * - the gizmo moves an object **in the document**, which is what makes the change undoable;
 * - undo restores the previous transform;
 * - a scene survives save and reload.
 *
 * The gizmo assertion exists because of a real defect: the first implementation's
 * `updateSceneObject` compared `next.transform === current.transform` by reference, so a
 * copy-and-mutate caller was treated as a no-op. The buttons ran without error and changed
 * nothing — the exact failure mode an end-to-end test catches and a unit test of the command in
 * isolation would not, because the command was only wrong for the way the viewport called it.
 */
import { test, expect, type Page } from '@playwright/test';

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS } });

interface SceneObjectDoc {
  readonly id: string;
  readonly name: string;
  readonly primitive: string;
  readonly transform: { readonly position: readonly number[]; readonly rotationDeg: readonly number[]; readonly scale: readonly number[] };
}

interface Doc {
  readonly compositions: readonly {
    readonly layers: readonly {
      readonly id: string;
      readonly kind: string;
      readonly scene?: {
        readonly objects: readonly SceneObjectDoc[];
        readonly lights: readonly unknown[];
        readonly cameras: readonly unknown[];
        readonly shadowsEnabled: boolean;
        readonly ambientIntensity: number;
      };
    }[];
  }[];
}

const readDoc = (page: Page): Promise<Doc> =>
  page.evaluate(() => (window as unknown as { __mfDocument?: unknown }).__mfDocument) as Promise<Doc>;

const threeD = (doc: Doc) => doc.compositions[0]?.layers.find((l) => l.kind === 'scene3d');

async function openProject(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.waitForFunction(() => Boolean((window as unknown as { __mfDocument?: unknown }).__mfDocument), null, {
    timeout: 60_000,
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

test.describe('3D layer and viewport', () => {
  test('creates a 3D layer with an object, a light and a camera', async ({ page }) => {
    await openProject(page);
    await addScene3DLayer(page);
    await page.waitForFunction(
      () => {
        const doc = (window as unknown as { __mfDocument?: Doc }).__mfDocument;
        return Boolean(doc?.compositions[0]?.layers.some((l) => l.kind === 'scene3d'));
      },
      null,
      { timeout: 20_000 },
    );

    const scene = threeD(await readDoc(page))?.scene;
    expect(scene).toBeDefined();
    /**
     * All three, not just one. A 3D layer with an object but no light renders black; with an object
     * and a light but no camera it renders through the default view camera, which is fine but loses
     * the "here is a camera you can animate" affordance. The creator adds all three because an
     * empty or unlit first experience is indistinguishable from a broken feature.
     */
    expect(scene!.objects.length).toBe(1);
    expect(scene!.lights.length).toBe(1);
    expect(scene!.cameras.length).toBe(1);
  });

  test('opens the viewport and the runtime reports ready', async ({ page }) => {
    await openProject(page);
    await addScene3DLayer(page);
    await page.getByTestId('toggle-3d-viewport').click();
    await expect(page.getByTestId('viewport-3d')).toBeVisible();

    /**
     * The runtime must reach `ready`. Two things are asserted: the overlay disappears (which only
     * happens on success) and the canvas exists at a sane size. A viewport that opened but never
     * initialised would show "Starting 3D…" forever and this would fail — which is better than a
     * test that only checked the container was in the DOM.
     */
    await page.waitForFunction(() => !document.querySelector('[data-testid="viewport-3d-status"]'), null, {
      timeout: 45_000,
    });
    const canvas = page.getByTestId('viewport-3d-canvas');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(100);
    expect(box?.height ?? 0).toBeGreaterThan(100);
  });

  test('adds a primitive from the viewport toolbar', async ({ page }) => {
    await openProject(page);
    await addScene3DLayer(page);
    await page.getByTestId('toggle-3d-viewport').click();
    await expect(page.getByTestId('viewport-3d')).toBeVisible();

    const before = threeD(await readDoc(page))!.scene!.objects.length;
    await page.getByRole('button', { name: 'Add sphere' }).click();
    await page.waitForFunction(
      (expected) => {
        const doc = (window as unknown as { __mfDocument?: Doc }).__mfDocument;
        const scene = doc?.compositions[0]?.layers.find((l) => l.kind === 'scene3d')?.scene;
        return (scene?.objects.length ?? 0) === expected;
      },
      before + 1,
      { timeout: 10_000 },
    );
    const after = threeD(await readDoc(page))!.scene!.objects;
    expect(after.length).toBe(before + 1);
    expect(after.some((o) => o.primitive === 'sphere')).toBe(true);
  });

  test('the gizmo moves the selected object in the document and undo restores it', async ({ page }) => {
    await openProject(page);
    await addScene3DLayer(page);
    await page.getByTestId('toggle-3d-viewport').click();
    await expect(page.getByTestId('viewport-3d')).toBeVisible();

    // Select the object from the hierarchy so the gizmo appears.
    const hierarchyButton = page.locator('[aria-label="Scene hierarchy"] button').first();
    await hierarchyButton.click();
    await expect(page.getByRole('group', { name: /translate gizmo/ })).toBeVisible();

    const start = threeD(await readDoc(page))!.scene!.objects[0]!.transform.position;
    await page.getByRole('button', { name: 'translate X plus' }).first().click();
    await page.waitForFunction(
      (original) => {
        const doc = (window as unknown as { __mfDocument?: Doc }).__mfDocument;
        const obj = doc?.compositions[0]?.layers.find((l) => l.kind === 'scene3d')?.scene?.objects[0];
        return (obj?.transform.position[0] ?? 0) !== original;
      },
      start[0]!,
      { timeout: 10_000 },
    );

    const moved = threeD(await readDoc(page))!.scene!.objects[0]!.transform.position;
    expect(moved[0]).toBe(start[0]! + 1);
    // The other axes are untouched.
    expect(moved[1]).toBe(start[1]);
    expect(moved[2]).toBe(start[2]);

    // Undo restores the original position — proof the gizmo went through the command path rather
    // than mutating a local copy of the scene.
    await page.keyboard.press('Control+z');
    await page.waitForFunction(
      (original) => {
        const doc = (window as unknown as { __mfDocument?: Doc }).__mfDocument;
        const obj = doc?.compositions[0]?.layers.find((l) => l.kind === 'scene3d')?.scene?.objects[0];
        return (obj?.transform.position[0] ?? 0) === original;
      },
      start[0]!,
      { timeout: 10_000 },
    );
    const restored = threeD(await readDoc(page))!.scene!.objects[0]!.transform.position;
    expect(restored[0]).toBe(start[0]!);
  });

  test('scene settings from the panel reach the document', async ({ page }) => {
    await openProject(page);
    await addScene3DLayer(page);

    const before = threeD(await readDoc(page))!.scene!.shadowsEnabled;
    await page.getByTestId('scene3d-shadows').click();
    await page.waitForFunction(
      (original) => {
        const doc = (window as unknown as { __mfDocument?: Doc }).__mfDocument;
        const scene = doc?.compositions[0]?.layers.find((l) => l.kind === 'scene3d')?.scene as
          | { shadowsEnabled: boolean }
          | undefined;
        return scene?.shadowsEnabled === !original;
      },
      before,
      { timeout: 10_000 },
    );
    expect(threeD(await readDoc(page))!.scene!.shadowsEnabled).toBe(!before);
  });

  test('a 3D scene survives save and reload', async ({ page }) => {
    await openProject(page);
    await addScene3DLayer(page);
    await page.getByRole('button', { name: 'Add sphere' }).count(); // no-op when the viewport is closed
    const saved = threeD(await readDoc(page))!.scene!;

    // Save, reload the page, reopen the project from the library.
    await page.getByRole('button', { name: 'Save' }).first().click();
    await expect(page.getByText('Project saved.').first()).toBeVisible();
    await page.reload();
    await page.waitForFunction(() => !document.body.innerText.includes('No saved projects'), null, { timeout: 30_000 });

    // Open the saved project through the library list.
    const projectButtons = page.locator('button').filter({ hasText: /Untitled/i });
    await projectButtons.first().click();
    await page.waitForFunction(() => Boolean((window as unknown as { __mfDocument?: unknown }).__mfDocument), null, {
      timeout: 30_000,
    });

    const reloaded = threeD(await readDoc(page))?.scene;
    expect(reloaded).toBeDefined();
    expect(reloaded!.objects.length).toBe(saved.objects.length);
    expect(reloaded!.lights.length).toBe(saved.lights.length);
    expect(reloaded!.cameras.length).toBe(saved.cameras.length);
    expect(reloaded!.objects[0]!.id).toBe(saved.objects[0]!.id);
  });
});
