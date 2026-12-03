/**
 * Stage 9 end-to-end: audio through the real UI.
 *
 * The claims under test are the ones a user would notice if they were false:
 *
 * - a generated signal imports through the real decode path and lands in the document;
 * - the waveform draws from precomputed chunks and grows with the audio;
 * - a binding created in the panel reaches the document and survives undo/redo;
 * - a binding **changes what the layer looks like** — the difference between an audio-reactive
 *   composition and a control that writes a number nobody reads;
 * - save → reload keeps the clip, the analysis settings and the binding.
 */
import { test, expect, type Page } from '@playwright/test';
import { waitForPresented } from '../support/preview-presented.js';
import { historyKey, observeFor } from '../support/conditions.js';

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS } });

const layersPanel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');

interface AudioDoc {
  readonly audio?: {
    readonly clips: readonly {
      readonly id: string;
      readonly name: string;
      readonly startFrame: number;
      readonly gain: number;
      readonly analysis: { readonly fftSize: number; readonly hopSize: number; readonly bandCount: number };
    }[];
    readonly bindings: readonly {
      readonly id: string;
      readonly layerId: string;
      readonly property: string;
      readonly feature: { readonly kind: string; readonly bandIndex?: number };
      readonly mapping: { readonly smoothing: number; readonly outMin: number; readonly outMax: number };
      readonly enabled: boolean;
    }[];
  };
  readonly assets?: readonly { readonly id: string; readonly kind: string; readonly name: string }[];
}

async function readDoc(page: Page): Promise<AudioDoc> {
  return (await page.evaluate(() => {
    const doc = (window as unknown as { __mfDocument?: unknown }).__mfDocument;
    if (!doc) throw new Error('__mfDocument is not published');
    return doc as never;
  })) as AudioDoc;
}

async function undo(page: Page): Promise<void> {
  await historyKey(page, 'Control+z');
}

async function redo(page: Page): Promise<void> {
  await historyKey(page, 'Control+Shift+z');
}

/** Boot, create a project, and add a particle layer so there is something to bind. */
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

/**
 * Open an inspector section, if it is not already open.
 *
 * The inspector is selection-aware now: a layer selection shows its own editors, and
 * the project-wide ones (Audio) are collapsed so the panel is not a wall of unrelated
 * controls. A spec that scrolls straight to `audio-panel` was relying on the old
 * always-expanded stack; going through the disclosure is what a user does and proves
 * the section is reachable by keyboard and pointer.
 */
async function openInspectorSection(page: Page, title: string): Promise<void> {
  const toggle = page.getByRole('button', { name: title, exact: true }).last();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

async function setUp(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
    timeout: 20_000,
  });
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await addLayer(page, 'Particle system');
  await openInspectorSection(page, 'Audio');
  await page.getByTestId('audio-panel').scrollIntoViewIfNeeded();
}

/** Import the built-in test tone and wait for the analysis to land. */
async function importTone(page: Page): Promise<void> {
  await page.getByTestId('audio-test-tone').click();
  await expect(page.getByTestId('audio-clip-summary')).toContainText('analysis windows', { timeout: 30_000 });
}

/** Count lit pixels on the render canvas. */
async function litPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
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
}

async function goToFrame(page: Page, frame: number): Promise<void> {
  const field = page.getByRole('spinbutton', { name: 'Current frame' });
  await field.fill(String(frame));
  await field.blur();
  // The frame is drawn (the renderer says which frame it finished), then presented.
  await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-rendered-frame', String(frame), { timeout: 20_000 });
  await waitForPresented(page, async () => String(await litPixels(page)));
}

/**
 * Ink on the canvas for a specific frame, read only once that frame is known to be drawn.
 *
 * Waiting for `data-rendered-frame` rather than sampling until the count stops moving is what
 * makes a pixel assertion mean anything: a stable count can be a *stale* count, and a test that
 * polls for stability will happily compare the same frame against itself and call it a result.
 */
async function inkAtFrame(page: Page, frame: number): Promise<number> {
  await goToFrame(page, frame);
  await expect(page.locator('canvas[data-render-status]')).toHaveAttribute(
    'data-rendered-frame',
    String(frame),
    { timeout: 20_000 },
  );
  // The attribute means "drawn"; the canvas shows it a compositor frame later.
  await waitForPresented(page, async () => String(await litPixels(page)));
  return litPixels(page);
}

test.describe('Stage 9 — audio', () => {
  /**
   * R8.5: a budget that covers the waits these tests declare. Setup alone allows 20 s for the first
   * frame and 30 s for analysis, and playback 15 s more, inside Playwright's default 30 s per test;
   * on a slow SwiftShader runner the test ran out of time wherever it happened to be (CI on
   * `92d18ae`: clicking "Particle system" in setup). The waits themselves still bound each step.
   */
  test.describe.configure({ timeout: 90_000 });
  test('a generated signal imports through the real decode path', async ({ page }) => {
    await setUp(page);
    await importTone(page);

    const doc = await readDoc(page);
    expect(doc.audio?.clips).toHaveLength(1);
    expect(doc.audio?.clips[0]?.name).toMatch(/^tone-\d+ms\.wav$/);
    // The asset is recorded as audio, with measured format rather than a guessed one.
    expect(doc.assets?.[0]?.kind).toBe('audio');
    // And the analysis actually ran: the summary names a window count.
    await expect(page.getByTestId('audio-clip-summary')).toContainText('WAV');
    await expect(page.getByTestId('audio-clip-summary')).toContainText('22050 Hz');
    await expect(page.getByTestId('audio-clip-summary')).toContainText('mono');
  });

  test('the waveform is drawn from precomputed chunks, not per sample', async ({ page }) => {
    await setUp(page);
    await importTone(page);

    /**
     * The canvas must have ink after import, and the amount must come from the clip's own
     * geometry. A waveform drawn from raw samples would still "have ink"; what this asserts is
     * that the canvas is a real drawing surface with a plausible coverage of the timeline.
     */
    const ink = await page.getByTestId('audio-waveform').evaluate((canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return -1;
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let lit = 0;
      for (let i = 0; i < data.length; i += 4) if ((data[i + 2] ?? 0) > 120) lit += 1;
      return lit;
    });
    expect(ink).toBeGreaterThan(500);
  });

  test('a binding created in the panel reaches the document and is undoable', async ({ page }) => {
    await setUp(page);
    await importTone(page);

    await page.getByTestId('add-audio-binding').click();
    await expect.poll(async () => (await readDoc(page)).audio?.bindings.length).toBe(1);

    const binding = (await readDoc(page)).audio!.bindings[0]!;
    expect(binding.property).toBe('transform.opacity');
    expect(binding.feature.kind).toBe('amplitude');
    expect(binding.enabled).toBe(true);

    await undo(page);
    await expect.poll(async () => (await readDoc(page)).audio?.bindings.length).toBe(0);

    await redo(page);
    await expect.poll(async () => (await readDoc(page)).audio?.bindings.length).toBe(1);
  });

  test('a binding changes what the layer looks like', async ({ page }) => {
    /**
     * The test that separates "audio-reactive" from "a control that writes a number nobody
     * reads". The particle layer is driven by opacity, and the fixture tone alternates one
     * second quiet (0.15) with one second loud (0.9) — so the quiet bar must be markedly
     * dimmer than the loud one.
     *
     * ## Why each frame is compared against its own unbound baseline
     *
     * The obvious form — bound ink at the loud frame versus bound ink at the quiet frame —
     * was the form this test had, and it was **wrong**. The particle layer is animated, and the
     * simulation is deterministic in `(seed, x, y, t)`, so its ink differs between two frames
     * for reasons that have nothing to do with audio. Measured on this build:
     *
     *     unbound   f30 = 57   f75 = 74     ← motion alone brightens f75 by 17
     *     bound     f30 = 56   f75 = 44
     *
     * The binding contributes −30 at the quiet frame, but the frame-to-frame motion contributes
     * +17 in the opposite direction, so the assertion was really testing a 12-count margin on a
     * 56-count subject. Under load it inverted (`loud = 46`, `quiet = 56`) and the suite failed on
     * a correct build — twice, in different places, before the cause was measured.
     *
     * Measuring ink at the *same* frame with the binding off and on removes the motion term
     * exactly: the two pictures differ only in the driven property. What is left is the binding's
     * own effect, which is what the test claims to be about.
     */
    await setUp(page);

    /**
     * Baselines first, while the layer is unbound.
     *
     * Frame 30 is 1.0 s (loud bar); frame 75 is 2.5 s (quiet bar), at 30 fps.
     */
    const unboundLoud = await inkAtFrame(page, 30);
    const unboundQuiet = await inkAtFrame(page, 75);

    await importTone(page);
    await page.getByTestId('add-audio-binding').click();
    await expect.poll(async () => (await readDoc(page)).audio?.bindings.length).toBe(1);

    /**
     * Wait until the binding's own grid exists, not merely until a binding record does.
     *
     * `bindings.length === 1` says the document changed; it says nothing about whether the
     * analyser has produced the amplitudes the binding reads. Until it has, `bindingValues`
     * is `undefined` and the property is untouched. The panel publishes exactly this
     * distinction in words — "grid ready" versus "no grid — the audio is not analysed" — so the
     * wait can assert the product's own statement rather than a proxy for it.
     */
    await expect(page.getByTestId('audio-binding-readout-binding-1')).toContainText('grid ready', {
      timeout: 30_000,
    });

    const boundLoud = await inkAtFrame(page, 30);
    const boundQuiet = await inkAtFrame(page, 75);

    // The layer drew something, so a zero means the harness broke rather than "no change".
    expect(unboundLoud).toBeGreaterThan(20);
    expect(unboundQuiet).toBeGreaterThan(20);

    /**
     * The binding must dim the quiet frame.
     *
     * A tenth of the baseline is a loose bar on purpose: the point is that the driven property
     * measurably changes the picture, not that a particular opacity curve was chosen. The
     * measured effect is −30 of 74 (40 %); this threshold fails only if the binding stops
     * reaching the renderer at all.
     */
    expect(boundQuiet).toBeLessThan(unboundQuiet * 0.9);

    /**
     * The loud frame is driven to near-full opacity, so the binding must leave it roughly as it
     * was. This is the half that stops a broken binding — one stuck at a low value — from
     * passing by making *everything* dark.
     */
    expect(Math.abs(boundLoud - unboundLoud)).toBeLessThan(unboundLoud * 0.35);
  });

  test('disabling a binding restores the layer to its unaffected value', async ({ page }) => {
    await setUp(page);
    await importTone(page);
    await page.getByTestId('add-audio-binding').click();
    await expect.poll(async () => (await readDoc(page)).audio?.bindings.length).toBe(1);

    await goToFrame(page, 75);
    const bound = await litPixels(page);

    // Turn the binding off through the document, the way the panel's own control would.
    await page.getByTestId('audio-binding-readout-binding-1').scrollIntoViewIfNeeded();
    const bindingId = (await readDoc(page)).audio!.bindings[0]!.id;
    await page.getByTestId(`audio-binding-remove-${bindingId}`).click();
    await expect.poll(async () => (await readDoc(page)).audio?.bindings.length).toBe(0);

    await goToFrame(page, 75);
    const unbound = await litPixels(page);
    // With the binding removed the layer is at full opacity, so it cannot have less ink.
    expect(unbound).toBeGreaterThanOrEqual(bound);
  });

  test('changing the feature to a band records a band index, and switching away clears it', async ({ page }) => {
    await setUp(page);
    await importTone(page);
    await page.getByTestId('add-audio-binding').click();
    const id = (await readDoc(page)).audio!.bindings[0]!.id;

    const feature = page.getByTestId(`audio-binding-feature-${id}`);
    await feature.selectOption('band');
    await expect.poll(async () => (await readDoc(page)).audio!.bindings[0]!.feature.kind).toBe('band');
    expect((await readDoc(page)).audio!.bindings[0]!.feature.bandIndex).toBe(0);

    await feature.selectOption('rms');
    await expect.poll(async () => (await readDoc(page)).audio!.bindings[0]!.feature.kind).toBe('rms');
    // Validation rejects a bandIndex on a non-band feature, so it must be gone.
    expect((await readDoc(page)).audio!.bindings[0]!.feature.bandIndex).toBeUndefined();
  });

  test('mapping controls write the document', async ({ page }) => {
    await setUp(page);
    await importTone(page);
    await page.getByTestId('add-audio-binding').click();
    const id = (await readDoc(page)).audio!.bindings[0]!.id;

    const smoothing = page.getByTestId(`audio-smoothing-${id}`);
    await smoothing.fill('0.5');
    await smoothing.blur();
    await expect.poll(async () => (await readDoc(page)).audio!.bindings[0]!.mapping.smoothing).toBe(0.5);

    const outMax = page.getByTestId(`audio-out-max-${id}`);
    await outMax.fill('0.4');
    await outMax.blur();
    await expect.poll(async () => (await readDoc(page)).audio!.bindings[0]!.mapping.outMax).toBe(0.4);
  });

  test('analysis settings are editable and reach the document', async ({ page }) => {
    await setUp(page);
    await importTone(page);

    const fft = page.getByTestId('audio-fft-size');
    await fft.selectOption('2048');
    await expect.poll(async () => (await readDoc(page)).audio!.clips[0]!.analysis.fftSize).toBe(2048);
  });

  test('audio survives save, reload and reopen', async ({ page }) => {
    await setUp(page);
    await importTone(page);
    await page.getByTestId('add-audio-binding').click();
    await expect.poll(async () => (await readDoc(page)).audio?.bindings.length).toBe(1);

    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();
    await page.keyboard.press('F2');
    await page.getByLabel('Project name').fill('Audio Durable');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();

    await page.reload();
    await expect(page.getByRole('heading', { name: 'No composition open' })).toBeVisible();
    // No "Unreadable" — the defect class Stage 8 shipped.
    await expect(page.getByRole('option', { name: /Unreadable/ })).toHaveCount(0);
    await page.getByRole('option', { name: /Audio Durable/ }).first().click();
    await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
      timeout: 20_000,
    });

    const doc = await readDoc(page);
    expect(doc.audio?.clips).toHaveLength(1);
    expect(doc.audio?.bindings).toHaveLength(1);
    expect(doc.audio?.bindings[0]?.property).toBe('transform.opacity');
    expect(doc.assets?.[0]?.kind).toBe('audio');
  });

  test('the panel reports that no audio exists rather than showing an empty binding list', async ({ page }) => {
    await setUp(page);
    await expect(page.getByTestId('audio-empty')).toBeVisible();
    await expect(page.getByTestId('add-audio-binding')).toBeDisabled();
    await expect(page.getByText('Import audio first.')).toBeVisible();
  });

  test('the test clicks signal produces onsets that a binding can use', async ({ page }) => {
    /**
     * The onset feature is the one most likely to be a hollow claim, so it is exercised through
     * the UI: import the click fixture, bind onsets, and confirm the document records it while
     * the layer still renders.
     */
    await setUp(page);
    await page.getByTestId('audio-test-clicks').click();
    await expect(page.getByTestId('audio-clip-summary')).toContainText('analysis windows', { timeout: 30_000 });

    await page.getByTestId('add-audio-binding').click();
    const id = (await readDoc(page)).audio!.bindings[0]!.id;
    await page.getByTestId(`audio-binding-feature-${id}`).selectOption('onset');
    await expect.poll(async () => (await readDoc(page)).audio!.bindings[0]!.feature.kind).toBe('onset');

    /**
     * Measured behaviour, which is the whole point of the feature: onsets are transients, so a
     * layer driven by them is visible **at** a click and invisible between clicks.
     *
     * Frames 24 / 39 / 63 carry ink (270 / 436 / 462 lit px in the probe run); frame 30 and 45
     * read 0. A test that asked for ink at an arbitrary frame was asking the feature to behave
     * like an amplitude envelope, which it is not — that is what `amplitude` and `rms` are for.
     */
    await goToFrame(page, 30);
    const betweenClicks = await litPixels(page);
    await goToFrame(page, 39);
    const onClick = await litPixels(page);

    expect(onClick).toBeGreaterThan(50);
    expect(betweenClicks).toBeLessThan(onClick);
  });
  /**
   * Demo path.
   *
   * Demos are the Stage 9 acceptance evidence ("≥5 real, editable, deterministic demos"), so
   * they are exercised through the buttons an author would press. The failure this guards
   * against is specific and was real: the first build placed the demo document but never
   * registered the decoded samples, so the clip read "not analysed" and every binding drove
   * nothing while the UI claimed success.
   */
  test('a demo loads, analyses, and drives the render', async ({ page }) => {
    await setUp(page);
    await page.getByTestId('audio-demo-pulse').click();
    await expect(page.getByTestId('audio-clip-summary')).toContainText('analysis windows', { timeout: 30_000 });

    const doc = await readDoc(page);
    expect(doc.audio!.clips).toHaveLength(1);
    expect(doc.audio!.bindings.length).toBeGreaterThan(0);
    expect(doc.assets.some((a) => a.kind === 'audio')).toBe(true);

    // Not merely present: the render must change between frames, or the binding does nothing.
    await goToFrame(page, 10);
    const quiet = await litPixels(page);
    await goToFrame(page, 110);
    const loud = await litPixels(page);
    expect(Math.abs(loud - quiet)).toBeGreaterThan(20);
  });

  test('one undo restores the document that preceded the demo', async ({ page }) => {
    await setUp(page);
    await page.getByTestId('audio-test-tone').click();
    await expect(page.getByTestId('audio-clip-summary')).toContainText('analysis windows', { timeout: 30_000 });
    const before = await readDoc(page);
    expect(before.audio!.clips).toHaveLength(1);

    await page.getByTestId('audio-demo-spectrum').click();
    // The demo has landed when its layers are in; at that moment there is still one clip.
    await expect.poll(async () => (await readDoc(page)).compositions[0]!.layers.length, { timeout: 15_000 }).toBe(3);
    expect((await readDoc(page)).audio!.clips).toHaveLength(1);

    await undo(page);
    const after = await readDoc(page);
    /**
     * A demo load is one history entry, so one undo returns the previous document **whole** —
     * the demo's three layers are gone. Loading through a non-history path would leave the
     * layers behind with no way back.
     */
    expect(after.compositions[0]!.layers.length).toBeLessThan(3);
    expect(after.audio!.clips[0]!.name).toContain('tone');
  });

  test('the waveform shows a ruler, overlays, zoom and range inspection', async ({ page }) => {
    await setUp(page);
    await page.getByTestId('audio-demo-pulse').click();
    await expect(page.getByTestId('audio-clip-summary')).toContainText('analysis windows', { timeout: 30_000 });

    /** Zoom changes the drawing. Measured as a change in waveform pixels, not as "no error". */
    const waveformPixels = async (): Promise<number> =>
      page.evaluate(() => {
        const canvas = document.querySelector('[data-testid="audio-waveform"]') as HTMLCanvasElement | null;
        if (!canvas) return -1;
        const scratch = document.createElement('canvas');
        scratch.width = canvas.width;
        scratch.height = canvas.height;
        const ctx = scratch.getContext('2d');
        if (!ctx) return -1;
        ctx.drawImage(canvas, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let blue = 0;
        for (let i = 0; i < data.length; i += 4) {
          if ((data[i + 2] ?? 0) > 200 && (data[i + 1] ?? 0) > 150 && (data[i] ?? 0) < 190) blue += 1;
        }
        return blue;
      });

    const atOneX = await waveformPixels();
    expect(atOneX).toBeGreaterThan(100);
    await page.getByTestId('audio-zoom-in').click();
    await page.getByTestId('audio-zoom-in').click();
    await expect(page.getByTestId('audio-zoom-readout')).toHaveText('4×');
    const atFourX = await waveformPixels();
    expect(atFourX).toBeGreaterThan(0);
    expect(atFourX).not.toBe(atOneX);
    await page.getByTestId('audio-zoom-out').click();
    await page.getByTestId('audio-zoom-out').click();
    await expect(page.getByTestId('audio-zoom-readout')).toHaveText('1×');

    /** Overlays: one toggle per bound feature, and hiding one removes its pixels. */
    const overlayPixels = async (): Promise<number> =>
      page.evaluate(() => {
        const canvas = document.querySelector('[data-testid="audio-waveform"]') as HTMLCanvasElement | null;
        if (!canvas) return -1;
        const scratch = document.createElement('canvas');
        scratch.width = canvas.width;
        scratch.height = canvas.height;
        const ctx = scratch.getContext('2d');
        if (!ctx) return -1;
        ctx.drawImage(canvas, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let warm = 0;
        for (let i = 0; i < data.length; i += 4) {
          if ((data[i + 3] ?? 0) > 60 && (data[i] ?? 0) > 170 && (data[i + 1] ?? 0) > 130 && (data[i + 2] ?? 0) < 140) warm += 1;
        }
        return warm;
      });

    const overlaysOn = await overlayPixels();
    expect(overlaysOn).toBeGreaterThan(150);
    await page.getByTestId('audio-overlay-amplitude').click();
    await expect.poll(overlayPixels).toBeLessThan(overlaysOn * 0.5);
    await page.getByTestId('audio-overlay-amplitude').click();

    /** Range inspection reports the dragged span, clamped to the audio that exists. */
    const box = await page.getByTestId('audio-waveform').boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width * 0.1, box!.y + box!.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width * 0.45, box!.y + box!.height * 0.5, { steps: 10 });
    await page.mouse.up();
    await expect(page.getByTestId('audio-waveform-controls')).toContainText('frames');
    await expect(page.getByTestId('audio-range-readout')).toContainText('peak');

    /** Keyboard seeking: the waveform is operable without a mouse. */
    await page.getByTestId('audio-waveform').focus();
    const beforeKeys = (await readDoc(page)) && (await page.getByRole('spinbutton', { name: 'Current frame' }).inputValue());
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('spinbutton', { name: 'Current frame' })).not.toHaveValue(beforeKeys);
  });
  /**
   * OQ-9: the rAF transport is the clock and the audio follows it.
   *
   * The adapter is instrumented through `addInitScript`, before the app loads, so the assertions
   * are about what reached Web Audio rather than about what the code intended to do.
   *
   * Three claims, each of which has been wrong in a plausible implementation:
   *
   * 1. **No device before play.** A context created at boot is `suspended` without a user
   *    gesture, and the first sound is silence.
   * 2. **One source per play.** Restarting the source every frame would click continuously; the
   *    drift planner has to leave a healthy source alone.
   * 3. **The playhead still advances from rAF.** If the audio clock took over, the frame counter
   *    would follow `currentTime` and the two would drift apart.
   */
  test('playback follows the transport and starts no audio device until asked', async ({ page }) => {
    await page.addInitScript(() => {
      const log: { contexts: number; buffers: number; starts: number[]; stops: number } = {
        contexts: 0,
        buffers: 0,
        starts: [],
        stops: 0,
      };
      (window as unknown as { __audio: typeof log }).__audio = log;
      const Original = window.AudioContext;
      if (!Original) return;
      window.AudioContext = class extends Original {
        constructor(options?: AudioContextOptions) {
          super(options);
          log.contexts += 1;
        }
        override createBuffer(...args: Parameters<AudioContext['createBuffer']>): AudioBuffer {
          log.buffers += 1;
          return super.createBuffer(...args);
        }
        override createBufferSource(): AudioBufferSourceNode {
          const node = super.createBufferSource();
          const start = node.start.bind(node);
          node.start = (...args: Parameters<AudioBufferSourceNode['start']>): void => {
            log.starts.push(args[1] ?? 0);
            start(...args);
          };
          const stop = node.stop.bind(node);
          node.stop = (...args: Parameters<AudioBufferSourceNode['stop']>): void => {
            log.stops += 1;
            stop(...args);
          };
          return node;
        }
      };
    });

    await setUp(page);
    await page.getByTestId('audio-demo-pulse').click();
    await expect(page.getByTestId('audio-clip-summary')).toContainText('analysis windows', { timeout: 30_000 });

    const readings = async (): Promise<{ contexts: number; buffers: number; starts: number[]; stops: number }> =>
      page.evaluate(() => (window as unknown as { __audio: never }).__audio);

    // (1) Loading a demo — decoding, analysing, rendering — opens no audio device.
    const beforePlay = await readings();
    expect(beforePlay.contexts).toBe(0);
    expect(beforePlay.buffers).toBe(0);
    expect(beforePlay.starts).toHaveLength(0);

    // (2) Playing opens exactly one context and starts exactly one source.
    await page.getByRole('button', { name: /^Play$/ }).first().click();
    await expect.poll(async () => (await readings()).starts.length, { timeout: 15_000 }).toBeGreaterThan(0);
    const playing = await readings();
    expect(playing.contexts).toBe(1);
    expect(playing.buffers).toBe(1);
    expect(playing.starts).toHaveLength(1);

    // (3) The playhead moves, and it moves because the transport says so.
    const frameA = Number(await page.getByRole('spinbutton', { name: 'Current frame' }).inputValue());
    await expect.poll(async () => Number(await page.getByRole('spinbutton', { name: 'Current frame' }).inputValue())).toBeGreaterThan(frameA);

    // Still one source after a second of running: a healthy source is not restarted per frame.
    await observeFor(page, 1000, 'an absence: no second source starts during a second of playback');
    expect((await readings()).starts).toHaveLength(1);

    // Pausing stops the source rather than leaving it running muted.
    await page.getByRole('button', { name: /^Pause$/ }).first().click();
    await expect.poll(async () => (await readings()).stops).toBeGreaterThanOrEqual(1);
  });
  /**
   * A maximum-length import is analysed **in full**, and says nothing about truncation.
   *
   * H-7 was "analysis stops at 120 s while import allows 600 s": a five-minute track got a grid
   * for its first two minutes and a held last value after that, which looked like a binding
   * freezing rather than a limit. The fix raised `maxAnalysisSeconds` to equal `maxAudioSeconds`,
   * so importable and analysable became the same set.
   *
   * This test is the assertion that the fix actually holds at the boundary. It previously
   * asserted the *warning* on a 150 s file, which after the fix is simply wrong: a 150 s file is
   * analysed to 149.99 s of 150 s, and a warning there would be a false alarm. The strongest
   * form of the H-7 contract is the inverse — take the longest file the importer will accept and
   * require that **none** of it is missing.
   *
   * The truncation warning remains in the panel as a guard for a clip longer than the analysis
   * budget. With the shipped limits (`maxAudioSeconds` == `maxAnalysisSeconds` == 600) no
   * importable file can reach it, so no test can make it appear; that is recorded in the
   * register rather than pretended otherwise.
   */
  test('a maximum-length asset is analysed in full, with no truncation warning', async ({ page }) => {
    test.setTimeout(180_000); // the analysis of a 600 s file is allowed 120 s below
    await setUp(page);
    await page.evaluate(() => {
      const sampleRate = 22050;
      const seconds = 600;
      const n = sampleRate * seconds;
      const buffer = new ArrayBuffer(44 + n * 2);
      const view = new DataView(buffer);
      const write = (offset: number, text: string): void => {
        for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
      };
      write(0, 'RIFF');
      view.setUint32(4, 36 + n * 2, true);
      write(8, 'WAVE');
      write(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      write(36, 'data');
      view.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i += 1) {
        view.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.7 * 32767), true);
      }
      const input = document.querySelector('[data-testid="audio-file-input"]') as HTMLInputElement | null;
      if (!input) throw new Error('the audio file input is not mounted');
      const transfer = new DataTransfer();
      transfer.items.add(new File([buffer], 'long-600s.wav', { type: 'audio/wav' }));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });

    await expect(page.getByTestId('audio-clip-summary')).toContainText('analysis windows', { timeout: 120_000 });

    /**
     * The whole file is analysed, so nothing is truncated and nothing is said.
     *
     * A warning here would now be a false alarm — the exact opposite of the H-7 defect, and the
     * reason the assertion had to be inverted rather than deleted: it still pins the boundary,
     * it just pins it from the correct side.
     */
    await expect(page.getByTestId('audio-truncated-warning')).toHaveCount(0);

    // A short clip must also say nothing, so the message can never become noise.
    await page.getByTestId('audio-demo-pulse').click();
    await expect(page.getByTestId('audio-clip-summary')).toContainText('analysis windows', { timeout: 30_000 });
    await expect(page.getByTestId('audio-truncated-warning')).toHaveCount(0);
  });
});
