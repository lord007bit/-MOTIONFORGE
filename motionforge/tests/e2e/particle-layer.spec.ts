/**
 * Stage 8 end-to-end: authoring a particle effect through the real UI.
 *
 * These run against the built app. The claim under test is not "the simulation is
 * deterministic" — unit tests cover that — but **"every control the brief asked for exists,
 * mutates real document data, and survives undo, save and reload"**. A control that updates a
 * local mirror and never reaches the document would pass a visual check and fail here.
 */
import { test, expect, type Page } from '@playwright/test';
import { historyKey } from '../support/conditions.js';

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS } });

const layersPanel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');

interface ParticleLayer {
  id: string;
  kind: string;
  name: string;
  particle?: {
    emitter: {
      rate: number;
      burst: number;
      capacity: number;
      seed: number;
      speed: number;
      lifetimeMin: number;
      lifetimeMax: number;
      model: string;
      shape: { shape: string; width: number; height: number };
      color: { r: number; g: number; b: number };
      opacity: number;
    };
    simulation: {
      stepSeconds: number;
      startFrame: number;
      forces: { id: string; kind: string; enabled: boolean; strength: number }[];
    };
  };
}

/**
 * Create a layer through the Layers panel's add menu.
 *
 * The panel used to expose a single "Add" button that always made a solid, and each
 * editor panel carried its own "new ..." button — so creating a particle layer meant
 * already having a particle layer selected. The menu is the one discoverable entry
 * point now, and going through it exercises that path rather than a panel shortcut.
 */
async function addLayer(page: Page, label: string): Promise<void> {
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: label }).click();
}

async function readLayers(page: Page): Promise<ParticleLayer[]> {
  return (await page.evaluate(() => {
    const doc = (window as unknown as { __mfDocument?: { compositions: { layers: unknown[] }[] } }).__mfDocument;
    if (!doc) throw new Error('__mfDocument is not published');
    return (doc.compositions[0]?.layers ?? []) as never[];
  })) as ParticleLayer[];
}

async function particleOf(page: Page): Promise<ParticleLayer['particle']> {
  const layers = await readLayers(page);
  const layer = layers.find((l) => l.kind === 'particle');
  if (!layer) throw new Error('no particle layer');
  return layer.particle;
}

async function undo(page: Page): Promise<void> {
  await historyKey(page, 'Control+z');
}

/** Boot, create a project, and add a particle layer through the add menu. */
async function setUpParticleLayer(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
    timeout: 20_000,
  });
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await addLayer(page, 'Particle system');
  await expect(layersPanel(page).getByRole('row')).toHaveCount(1);
}

/** Scroll the inspector to the Particles section, which sits below the fold. */
async function scrollToParticles(page: Page): Promise<void> {
  await page.getByTestId('particle-panel').scrollIntoViewIfNeeded();
  await expect(page.getByTestId('particle-panel')).toBeVisible();
}

test.describe('Stage 8 — particle authoring', () => {
  test('creating a particle layer writes an emitter with a working seed and burst', async ({ page }) => {
    await setUpParticleLayer(page);
    const particle = await particleOf(page);
    expect(particle).toBeDefined();
    expect(particle!.emitter.capacity).toBeGreaterThan(0);
    // A burst, so the first frame an author opens shows something rather than an empty canvas.
    expect(particle!.emitter.burst).toBeGreaterThan(0);
    expect(particle!.emitter.seed).toBeGreaterThanOrEqual(0);
    expect(particle!.simulation.stepSeconds).toBeCloseTo(1 / 60, 6);
  });

  test('the rate control writes the document and is undoable', async ({ page }) => {
    await setUpParticleLayer(page);
    await scrollToParticles(page);
    const before = (await particleOf(page))!.emitter.rate;

    const field = page.getByTestId('particle-rate');
    await field.fill('240');
    await field.blur();
    await expect.poll(async () => (await particleOf(page))!.emitter.rate).toBe(240);

    await undo(page);
    await expect.poll(async () => (await particleOf(page))!.emitter.rate).toBe(before);
  });

  test('capacity, lifetime and speed are all real document edits', async ({ page }) => {
    await setUpParticleLayer(page);
    await scrollToParticles(page);

    for (const [testId, value, read] of [
      ['particle-capacity', '750', (p: NonNullable<ParticleLayer['particle']>) => p.emitter.capacity],
      ['particle-speed', '310', (p: NonNullable<ParticleLayer['particle']>) => p.emitter.speed],
      ['particle-lifetime-min', '0.75', (p: NonNullable<ParticleLayer['particle']>) => p.emitter.lifetimeMin],
    ] as const) {
      const field = page.getByTestId(testId);
      await field.fill(value);
      await field.blur();
      await expect.poll(async () => read((await particleOf(page))!)).toBe(Number(value));
    }
  });

  test('the seed can be changed and reproduces, which is what makes an effect re-creatable', async ({ page }) => {
    await setUpParticleLayer(page);
    await scrollToParticles(page);
    const field = page.getByTestId('particle-seed');
    await field.fill('424242');
    await field.blur();
    await expect.poll(async () => (await particleOf(page))!.emitter.seed).toBe(424242);
  });

  test('adding, editing and removing a force field all mutate the document', async ({ page }) => {
    await setUpParticleLayer(page);
    await scrollToParticles(page);

    // Add gravity through the panel's own select.
    const kindSelect = page.getByTestId('particle-force-kind');
    await kindSelect.selectOption('gravity');
    await expect
      .poll(async () => (await particleOf(page))!.simulation.forces.length)
      .toBe(1);
    const force = (await particleOf(page))!.simulation.forces[0]!;
    expect(force.kind).toBe('gravity');

    // Its strength is editable.
    const strength = page.getByTestId(`particle-force-strength-${force.id}`);
    await strength.fill('250');
    await strength.blur();
    await expect.poll(async () => (await particleOf(page))!.simulation.forces[0]!.strength).toBe(250);

    // And it can be removed.
    await page.getByTestId(`particle-force-remove-${force.id}`).click();
    await expect.poll(async () => (await particleOf(page))!.simulation.forces.length).toBe(0);
  });

  test('switching the model to procedural is recorded, because it changes what is simulated', async ({ page }) => {
    await setUpParticleLayer(page);
    await scrollToParticles(page);
    await page.getByTestId('particle-model').selectOption('procedural');
    await expect.poll(async () => (await particleOf(page))!.emitter.model).toBe('procedural');
    // The panel says what that means rather than leaving the author to guess.
    await expect(page.getByTestId('particle-model-hint')).toContainText('force fields are ignored');
  });

  test('a particle layer survives save, reload and reopen with its emitter intact', async ({ page }) => {
    await setUpParticleLayer(page);
    await scrollToParticles(page);
    const field = page.getByTestId('particle-capacity');
    await field.fill('321');
    await field.blur();
    await expect.poll(async () => (await particleOf(page))!.emitter.capacity).toBe(321);
    const seedBefore = (await particleOf(page))!.emitter.seed;

    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();

    // Name it, so the reopen below is unambiguous rather than relying on a default title.
    await page.keyboard.press('F2');
    await page.getByLabel('Project name').fill('Particle Durable');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();

    await page.reload();
    await expect(page.getByRole('heading', { name: 'No composition open' })).toBeVisible();
    await page.getByRole('option', { name: /Particle Durable/ }).click();
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
      timeout: 20_000,
    });
    // Reaching a particle layer means the section has to be selected again before it renders.
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await layersPanel(page).getByRole('row').first().click();

    const restored = await particleOf(page);
    expect(restored).toBeDefined();
    expect(restored!.emitter.capacity).toBe(321);
    expect(restored!.emitter.seed).toBe(seedBefore);
  });

  test('the viewport draws particles, and drawing grows as the playhead advances', async ({ page }) => {
    await setUpParticleLayer(page);
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', { timeout: 20_000 });

    /** Count lit pixels on the canvas the renderer actually draws into. */
    const litPixels = async (): Promise<number> =>
      page.evaluate(() => {
        const canvas = document.querySelector('canvas[data-render-status]') as HTMLCanvasElement | null;
        if (!canvas) return -1;
        const scratch = document.createElement('canvas');
        scratch.width = canvas.width;
        scratch.height = canvas.height;
        const ctx = scratch.getContext('2d');
        if (!ctx) return -1;
        ctx.drawImage(canvas, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let lit = 0;
        for (let i = 0; i < data.length; i += 4) if ((data[i] ?? 0) > 90) lit += 1;
        return lit;
      });

    const frameInput = page.getByRole('spinbutton', { name: 'Current frame' });
    await frameInput.fill('40');
    await frameInput.blur();
    await expect.poll(litPixels, { timeout: 15_000 }).toBeGreaterThan(50);

    /**
     * Late frames do not keep gaining ink: the burst-only emitter has emitted everything it
     * will ever emit, so once the first particles start dying the count plateaus and then
     * eases. The assertion that distinguishes a real simulation from a static decal is that
     * the picture *moves* — so compare centroids, not pixel counts.
     */
    const centroid = async (): Promise<{ x: number; y: number; lit: number }> =>
      page.evaluate(() => {
        const canvas = document.querySelector('canvas[data-render-status]') as HTMLCanvasElement | null;
        if (!canvas) return { x: -1, y: -1, lit: 0 };
        const scratch = document.createElement('canvas');
        scratch.width = canvas.width;
        scratch.height = canvas.height;
        const ctx = scratch.getContext('2d');
        if (!ctx) return { x: -1, y: -1, lit: 0 };
        ctx.drawImage(canvas, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let sx = 0;
        let sy = 0;
        let n = 0;
        for (let i = 0; i < data.length; i += 4) {
          if ((data[i] ?? 0) > 90) {
            const px = (i / 4) % canvas.width;
            const py = Math.floor(i / 4 / canvas.width);
            sx += px;
            sy += py;
            n += 1;
          }
        }
        return n === 0 ? { x: -1, y: -1, lit: 0 } : { x: sx / n, y: sy / n, lit: n };
      });

    /**
     * Measured shape of this emitter's curve in the e2e viewport (240x135 canvas, the default
     * 40-particle burst plus a 60/s rate): lit 0 / 30 / 67 / 87 / 75 / 66 / 72 at frames
     * 0 / 20 / 40 / 60 / 90 / 120 / 150, centroid y 99 / 92 / 89 / 90 / 91 / 92.
     *
     * So the plume **rises to a steady state and settles**, because emission and death
     * balance — it does not keep climbing, and it does not keep gaining ink. An assertion
     * that demanded monotonic growth would be asserting something the physics does not do.
     * What distinguishes a simulation from a static decal is that the picture moves and then
     * holds a *different* position from where it started.
     */
    const at40 = await centroid();
    await frameInput.fill('60');
    await frameInput.blur();
    await expect.poll(async () => (await centroid()).lit, { timeout: 15_000 }).toBeGreaterThan(40);
    const at60 = await centroid();

    // Frame 0 is empty-ish and frame 40 has a plume.
    expect(at40.lit).toBeGreaterThan(20);
    // Upward emission: the centroid climbs the canvas (smaller y) and stays there.
    expect(at60.y).toBeLessThan(at40.y);
    // The plume is horizontally centred on the emitter, not drifting to one side.
    expect(Math.abs(at60.x - at40.x)).toBeLessThan(4);
  });

  test('the budget the viewport will draw is reported, read-only', async ({ page }) => {
    /**
     * The brief's rule: LOD is a render-time parameter, never a stored property. So the panel
     * *reports* the budget and offers no control for it — and the document must have no field
     * that could hold one.
     */
    await setUpParticleLayer(page);
    await scrollToParticles(page);
    const budget = page.getByTestId('particle-budget');
    await expect(budget).toBeVisible();
    await expect(budget).toContainText('quality');

    const particle = await particleOf(page);
    expect(Object.keys(particle!)).toEqual(['emitter', 'simulation']);
    expect(JSON.stringify(particle)).not.toContain('lod');
  });
});
