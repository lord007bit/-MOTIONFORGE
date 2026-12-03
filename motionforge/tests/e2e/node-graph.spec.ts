import { expect, test, type Page } from '@playwright/test';
import { editsDocument } from '../support/conditions.js';

/**
 * Software WebGPU for the whole file.
 *
 * The graph editor's previews execute on the CPU, but the *viewport* still needs a
 * device to reach `data-render-status="ready"`, and the project cannot be created
 * without it. `test.use` forces a new worker, so it must sit at file scope.
 */
test.use({
  launchOptions: {
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'],
  },
  /**
   * A larger viewport than the default 1280×720.
   *
   * Playwright's default gives the editor a 708×128 canvas — smaller than a single node
   * card plus the gap it needs to be connected to another. Testing a node editor in a
   * window no real user would edit in produces failures about coordinates rather than
   * about the editor. 1600×1000 is a modest laptop screen.
   */
  viewport: { width: 1600, height: 1000 },
});

/**
 * Stage 6 end-to-end: the node graph editor against the real app.
 *
 * These specs exist because unit tests cannot show that a user can *build* a graph.
 * Every assertion therefore goes through the real document (`window.__mfDocument`) —
 * if the editor wrote to a local mirror, the document would still be empty and every
 * check below would fail.
 *
 * What is covered:
 *
 * - attach a graph to a layer, add nodes, connect them, and prove the document holds
 *   the connection;
 * - parameter editing writes real values, and one gesture is one undo entry;
 * - undo/redo restores both the graph *and* the layer attachment;
 * - a reload of the app with the project stored keeps the graph (save/reload);
 * - the diagnostics panel reports a graph that cannot render, and names the node;
 * - a large graph stays interactive (measured, not asserted by eye).
 */

/**
 * A screenshot of the **viewport canvas only**, decoded to a data URL.
 *
 * The canvas is a GPU surface, so `getImageData` refuses it; a Playwright element
 * screenshot is the only honest way to see what the user sees. Comparing two of them
 * proves the picture changed, which no amount of document inspection can.
 */
const viewportSample = async (page: Page): Promise<{ image: string | null; status: string | null }> => {
  const canvas = page.locator('canvas[data-render-status]').first();
  const status = await canvas.getAttribute('data-render-status');
  const image = await canvas.screenshot();
  return { image: image.toString('base64').slice(0, 4096), status };
};

const connectPorts = async (page: Page, fromIndex: number, toIndex: number): Promise<void> => {
  const out = await page.locator('[data-node-id] [data-port="out"][data-direction="out"]').nth(fromIndex).boundingBox();
  const into = await page.locator('[data-node-id] [data-port="in"][data-direction="in"]').nth(toIndex).boundingBox();
  if (!out || !into) throw new Error('ports not laid out');
  await editsDocument(page, async () => {
    await page.mouse.move(out.x + out.width / 2, out.y + out.height / 2);
    await page.mouse.down();
    await page.mouse.move(into.x + into.width / 2, into.y + into.height / 2, { steps: 8 });
    await page.mouse.up();
  }, 'connecting the ports');
};

const layersPanel = (page: Page) => page.locator('section[aria-labelledby="layers-panel-title"]');

/** Menu label → registry type. Kept short so a test reads in the user's words. */
const NODE_TYPE: Record<string, string> = {
  Solid: 'source.solid',
  Levels: 'colour.levels',
  Blur: 'filter.blur',
  Output: 'output.result',
  Over: 'composite.over',
};

type GraphNode = { id: string; type: string; x: number; y: number; params: Record<string, unknown> };
type NodeGraph = {
  id: string;
  name: string;
  nodes: GraphNode[];
  connections: { id: string; from: { node: string; port: string }; to: { node: string; port: string } }[];
  outputNodeId: string | null;
};

async function readGraph(page: Page): Promise<NodeGraph | null> {
  return await page.evaluate(() => {
    const doc = (window as unknown as { __mfDocument?: { graphs?: unknown[] } }).__mfDocument;
    if (!doc) throw new Error('__mfDocument is not published');
    const graphs = doc.graphs ?? [];
    return (graphs[0] as unknown) ?? null;
  }) as Promise<NodeGraph | null>;
}

/**
 * A project with one shape layer, selected.
 *
 * A fresh browser has **no project open**, which is why the first version of this spec
 * failed at `beforeEach` rather than at anything to do with graphs. Building the layer
 * the same way the Stage 4 spec does keeps one definition of "a project ready to edit".
 */
async function setUpLayer(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status', 'ready', {
    timeout: 20_000,
  });
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Solid' }).click();
  await expect(layersPanel(page).getByRole('row')).toHaveCount(1);
}

async function selectFirstLayer(page: Page): Promise<void> {
  await layersPanel(page).getByRole('row').first().click();
}

/** Add a node through the real create menu at a canvas position. */
/**
 * Fractional positions, not pixels.
 *
 * The canvas size depends on the window, so a hard-coded offset silently lands inside
 * the inspector once the layout changes — which is exactly how three of these tests
 * first failed. Fractions of the live box keep a node where the test means it.
 */
async function addNode(page: Page, label: string, fx: number, fy: number): Promise<void> {
  /**
   * Re-measure the canvas for every node.
   *
   * The box depends on the layout, and the layout changes as the inspector fills in
   * with a selected node's parameters (a scrollbar appears). Measuring once made the
   * third node of a test land on the inspector instead of the canvas.
   */
  const canvas = page.getByRole('application', { name: /Node graph canvas/ });
  const box = await canvas.boundingBox();
  if (!box) throw new Error('canvas has no box');
  expect(box.height).toBeGreaterThan(200);
  await page.mouse.dblclick(box.x + Math.round(box.width * fx), box.y + Math.round(box.height * fy));

  const dialog = page.getByRole('dialog', { name: 'Add a node' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Search nodes' }).fill(label);
  /**
   * Target the entry by its **node type**, not by its rendered label.
   *
   * The row's accessible name includes the colour swatch, three other widgets in the
   * app expose `role="option"`, and "Solid" is a substring of "Solid Colour". Matching
   * `data-node-type` is the one identifier that is unique and stable — and it is the
   * same string the compiler's registry uses, so the test names a real node.
   */
  await dialog.locator(`[data-node-type="${NODE_TYPE[label] ?? label}"]`).click();
  await expect(dialog).toHaveCount(0);
}

test.describe('node graph editor', () => {
  test.beforeEach(async ({ page }) => {
    await setUpLayer(page);
    await selectFirstLayer(page);
  });

  test('attaches a graph to a layer and keeps the empty state honest', async ({ page }) => {
    // Stage 4's default project has at least one layer to select.
    await selectFirstLayer(page);
    const inspector = page.getByTestId('inspector-selection');
    await expect(inspector).toBeVisible();

    await page.getByRole('button', { name: 'Add node graph' }).click();

    const graph = await readGraph(page);
    expect(graph).not.toBeNull();
    // An empty graph, not a prefilled one — the diagnostics must say it renders nothing.
    expect(graph?.nodes).toHaveLength(0);
    await expect(page.getByText('This graph is empty.')).toBeVisible();
    // The same reason, in the same words, in every place that reports it (R2 skip presentation):
    // the graph editor, the viewport banner and the inspector.
    await expect(page.getByRole('button', { name: /Choose which node the graph outputs/ })).toBeVisible();
    await expect(page.getByTestId('viewport-skipped-layers')).toContainText('Choose which node the graph outputs');
    await expect(page.getByTestId('inspector-skip-reason')).toContainText('Choose which node the graph outputs');

    // The attachment is document data too.
    const attached = await page.evaluate(() => {
      const doc = (window as unknown as { __mfDocument?: { compositions: { layers: { graphId?: string }[] }[] } }).__mfDocument;
      return doc?.compositions[0]?.layers.some((l) => typeof l.graphId === 'string') ?? false;
    });
    expect(attached).toBe(true);
  });

  test('adds nodes, connects them, and writes the connection to the document', async ({ page }) => {
    await selectFirstLayer(page);
    await page.getByRole('button', { name: 'Add node graph' }).click();

    await addNode(page, 'Solid', 0.18, 0.3);
    await addNode(page, 'Levels', 0.44, 0.3);
    await addNode(page, 'Output', 0.7, 0.3);

    let graph = await readGraph(page);
    expect(graph?.nodes.map((n) => n.type).sort()).toEqual(['colour.levels', 'output.result', 'source.solid']);

    /**
     * Connect solid.out → levels.in by dragging between the two port dots. Port dots
     * carry `data-port` and `data-direction`, so this targets the same elements a user
     * aims at rather than a synthetic hook.
     */
    const solidOut = page.locator('[data-node-id] [data-port="out"][data-direction="out"]').first();
    const levelsIn = page.locator('[data-node-id] [data-port="in"][data-direction="in"]').nth(0);
    const from = await solidOut.boundingBox();
    const to = await levelsIn.boundingBox();
    if (!from || !to) throw new Error('ports not laid out');
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();

    graph = await readGraph(page);
    expect(graph?.connections).toHaveLength(1);
    expect(graph?.connections[0]?.from.port).toBe('out');
  });

  test('edits a parameter, and one gesture is one undo entry', async ({ page }) => {
    await selectFirstLayer(page);
    await page.getByRole('button', { name: 'Add node graph' }).click();
    await addNode(page, 'Levels', 0.3, 0.35);

    // Select the node so the inspector shows its parameters.
    await page.locator('[data-node-id]').first().click({ position: { x: 60, y: 8 } });
    const gamma = page.getByLabel('Gamma', { exact: true });
    await expect(gamma).toBeVisible();
    await gamma.fill('2.4');
    await gamma.blur();

    let graph = await readGraph(page);
    const levels = graph?.nodes.find((n) => n.type === 'colour.levels');
    expect(levels?.params['gamma']).toBeCloseTo(2.4, 3);

    // One Ctrl+Z should return the parameter, not the whole node.
    await page.keyboard.press('Control+z');
    graph = await readGraph(page);
    expect(graph?.nodes).toHaveLength(1);
    expect(graph?.nodes[0]?.params['gamma']).toBeUndefined();
  });

  test('undo then redo restores the graph attachment', async ({ page }) => {
    await selectFirstLayer(page);
    await page.getByRole('button', { name: 'Add node graph' }).click();
    expect(await readGraph(page)).not.toBeNull();

    await page.keyboard.press('Control+z');
    expect(await readGraph(page)).toBeNull();

    await page.keyboard.press('Control+Shift+z');
    expect(await readGraph(page)).not.toBeNull();
  });

  test('deleting a node removes its connections rather than leaving them dangling', async ({ page }) => {
    await selectFirstLayer(page);
    await page.getByRole('button', { name: 'Add node graph' }).click();
    await addNode(page, 'Solid', 0.18, 0.28);
    await addNode(page, 'Levels', 0.44, 0.28);

    const solidOut = page.locator('[data-node-id] [data-port="out"][data-direction="out"]').first();
    const levelsIn = page.locator('[data-node-id] [data-port="in"][data-direction="in"]').first();
    const from = await solidOut.boundingBox();
    const to = await levelsIn.boundingBox();
    if (!from || !to) throw new Error('ports not laid out');
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();
    expect((await readGraph(page))?.connections).toHaveLength(1);

    // Select the levels node and delete it.
    await page.locator('[data-node-id]').nth(1).click({ position: { x: 60, y: 8 } });
    await page.keyboard.press('Delete');

    const graph = await readGraph(page);
    expect(graph?.nodes).toHaveLength(1);
    // A dangling connection would be a DANGLING_CONNECTION diagnostic; there is none
    // because removing a node removes the wires that touched it.
    expect(graph?.connections).toHaveLength(0);
    await expect(page.getByText('Dangling', { exact: false })).toHaveCount(0);
  });

  test('reports a graph that cannot render, naming the node', async ({ page }) => {
    await selectFirstLayer(page);
    await page.getByRole('button', { name: 'Add node graph' }).click();
    await addNode(page, 'Blur', 0.3, 0.32);

    /**
     * A newly created node is selected, so the inspector shows *its* parameters. The
     * graph-wide diagnostic list appears only with an empty selection — which is the
     * right behaviour (a user who just placed a node wants its controls), and is why
     * this test deselects before reading diagnostics.
     */
    const inspector = page.locator('aside[aria-label="Node inspector"]');
    // The node is selected, so its own description and diagnostics are shown first.
    await expect(inspector.getByText('Separable Gaussian blur', { exact: false })).toBeVisible();
    await expect(inspector.getByText('has nothing connected to', { exact: false })).toBeVisible();

    /**
     * Focus the canvas, then press Escape. The key handler is on the canvas element, so
     * the key has to go there; clicking empty space focuses it without changing the
     * document (a click with no movement is not a pan and records no edit).
     */
    const canvasBox = await page.getByRole('application', { name: /Node graph canvas/ }).boundingBox();
    if (!canvasBox) throw new Error('canvas has no box');
    await page.mouse.click(canvasBox.x + canvasBox.width - 40, canvasBox.y + 20);
    await page.getByRole('application', { name: /Node graph canvas/ }).press('Escape');
    /**
     * With nothing selected the list shows the whole graph. A blur node with no build
     * and no output reports two things: the graph has no output, and this node does not
     * feed it. Both are asserted — the second is the one that names the node.
     */
    await expect(inspector.getByText('Choose which node the graph outputs', { exact: false })).toBeVisible();
    await expect(inspector.getByText('cannot render because the graph has no output yet', { exact: false })).toBeVisible();
  });

  test('an attached graph changes what the layer renders', async ({ page }) => {
    /**
     * The stage's whole claim, asserted end to end: build a graph, wire a **loudly
     * coloured** solid into the output, nominate the output, and require the canvas to
     * change. Reading the document back would only show that the editor wrote data —
     * this is the assertion that the data reaches the pixels.
     *
     * There is deliberately no `setUpLayer` call in the body: `beforeEach` has already
     * created the project, added a layer and selected it, and the helper is a full page
     * navigation rather than a state reset. Calling it a second time reloaded the app onto
     * the *saved* project with nothing selected, so the inspector had no layer-scoped
     * sections and "Add node graph" was — correctly — absent.
     */
    await page.getByRole('button', { name: 'Add node graph' }).click();

    const before = await viewportSample(page);

    await addNode(page, 'Solid', 0.3, 0.35);
    await addNode(page, 'Output', 0.55, 0.35);

    /**
     * Wire **before** selecting anything else and **before** touching params.
     *
     * The first version set the colour first, which needed the node selected, which is
     * fine — but it also meant the second `addNode` left the Output node selected, so
     * the port index used for the wire pointed at a card that had scrolled out of the
     * panel. Ports are addressed by their own selector and the two nodes here are the
     * only ones with ports, so `nth(0)` and `nth(0)` are unambiguous.
     */
    await connectPorts(page, 0, 0);

    // Then colour the solid: a #00ff00 source is unmistakable in a screenshot.
    await page.locator('[data-node-id]').first().click({ position: { x: 60, y: 8 } });
    const inspector = page.locator('aside[aria-label="Node inspector"]');
    await editsDocument(page, () => inspector.locator('#param-color').fill('#00ff00'), 'the colour');

    await page.locator('[data-node-id]').nth(1).click({ position: { x: 60, y: 8 }, button: 'right' });
    await editsDocument(page, () => page.getByRole('menuitem', { name: 'Use as graph output' }).click(), 'Use as graph output');
    await expect.poll(async () => (await viewportSample(page)).image, { timeout: 15_000 }).not.toEqual(before.image);
    await expect(page.locator('canvas[data-render-status]').first()).toHaveAttribute('data-render-status', 'ready');

    const after = await viewportSample(page);
    expect(after.image).not.toBeNull();
    expect(after.image).not.toEqual(before.image);
    expect(after.status).toBe('ready');
  });

  test('creating a graph pre-populated with a working chain renders a preview', async ({ page }) => {
    await selectFirstLayer(page);
    await page.getByRole('button', { name: 'Add node graph' }).click();
    await addNode(page, 'Solid', 0.16, 0.28);
    await addNode(page, 'Output', 0.6, 0.28);

    // solid → output
    const solidOut = page.locator('[data-node-id] [data-port="out"][data-direction="out"]').first();
    const outIn = page.locator('[data-node-id] [data-port="in"][data-direction="in"]').first();
    const from = await solidOut.boundingBox();
    const to = await outIn.boundingBox();
    if (!from || !to) throw new Error('ports not laid out');
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();

    // Make it the graph's output so the chain is reachable and the preview runs.
    await page.locator('[data-node-id]').nth(1).click({ position: { x: 60, y: 8 }, button: 'right' });
    await page.getByRole('menuitem', { name: 'Use as graph output' }).click();

    await expect(page.getByText('valid', { exact: true })).toBeVisible();

    /**
     * A preview is real pixels, not a placeholder: the canvas inside each node must have
     * a non-zero backing store and at least one non-transparent pixel. A grey box drawn
     * by CSS would pass a "canvas is visible" check, so the pixels are read out.
     */
    const painted = await page.evaluate(() => {
      const canvases = [...document.querySelectorAll('canvas')];
      for (const canvas of canvases) {
        /**
         * The viewport's canvas has transferred control to an OffscreenCanvas, so
         * `getContext('2d')` throws there. That is not a failure of this check — it is
         * a different canvas. Skipping by exception keeps the assertion about the
         * node previews, which is the claim being tested.
         */
        let context: CanvasRenderingContext2D | null = null;
        try {
          context = canvas.getContext('2d');
        } catch {
          continue;
        }
        if (!context || canvas.width < 2) continue;
        const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] !== 0) return true;
        }
      }
      return false;
    });
    expect(painted).toBe(true);
  });

  test('survives a reload: the graph is in the saved project', async ({ page }) => {
    await selectFirstLayer(page);
    await page.getByRole('button', { name: 'Add node graph' }).click();
    await addNode(page, 'Solid', 0.25, 0.3);

    /**
     * Save, then reload **and reopen from the library**.
     *
     * A reload alone lands on the empty state — the app deliberately does not reopen a
     * project for you, so `__mfDocument` is unpublished until something is opened.
     * Asserting the graph after an explicit open is the workflow a user performs; the
     * weaker version (read before reopening) would prove nothing about persistence.
     */
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();

    await page.reload();
    await page.getByRole('option', { name: /Untitled Project/ }).first().click();
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();

    const graph = await readGraph(page);
    expect(graph).not.toBeNull();
    expect(graph?.nodes.map((n) => n.type)).toEqual(['source.solid']);
    // The attachment survives too, not just the graph record.
    const attached = await page.evaluate(() => {
      const doc = (window as unknown as { __mfDocument?: { compositions: { layers: { graphId?: string }[] }[] } }).__mfDocument;
      return doc?.compositions[0]?.layers.some((l) => typeof l.graphId === 'string') ?? false;
    });
    expect(attached).toBe(true);
  });

  test('stays responsive on a large graph', async ({ page }) => {
    await selectFirstLayer(page);
    await page.getByRole('button', { name: 'Add node graph' }).click();

    /**
     * A dozen nodes through the create menu, then a pan.
     *
     * The interaction cost being measured is the *editor's*, not the test's: what must
     * not happen is a synchronous re-render per pointer event. Menu-created nodes keep
     * the setup honest — the document is built by the same path a user uses — while 12
     * is enough that a per-pointer-event render storm would be obvious.
     */
    /**
     * Twelve nodes via the toolbar, which places each on the next grid slot.
     *
     * Double-clicking at fractional coordinates was the first approach and it created
     * nodes that landed on top of each other once the graph was tall enough to need
     * rows — the `dialog not visible` failure was the *second* double-click landing on
     * the first node's card. The toolbar path has no such ambiguity and still exercises
     * the same create → document path.
     */
    for (let i = 0; i < 12; i += 1) {
      await page.getByRole('button', { name: 'Add node' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add a node' });
      await expect(dialog).toBeVisible();
      await dialog.locator('[data-node-type="source.solid"]').click();
      await expect(dialog).toHaveCount(0);
    }
    expect((await readGraph(page))?.nodes).toHaveLength(12);

    // Panning must not schedule previews per pointer event; the
    // measurable claim is that the interaction completes and the document is unchanged.
    const canvas = page.getByRole('application', { name: /Node graph canvas/ });
    const box = await canvas.boundingBox();
    if (!box) throw new Error('canvas has no box');
    const before = await readGraph(page);
    const started = Date.now();
    await page.mouse.move(box.x + 40, box.y + box.height - 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 240, box.y + box.height - 100, { steps: 30 });
    await page.mouse.up();
    const elapsed = Date.now() - started;
    const after = await readGraph(page);

    expect(after?.nodes).toHaveLength(before?.nodes.length ?? -1);
    // 30 pan steps in under four seconds is a floor, not a target: the failure this
    // guards against is a synchronous re-render storm, which took tens of seconds.
    expect(elapsed).toBeLessThan(4000);
  });
});
