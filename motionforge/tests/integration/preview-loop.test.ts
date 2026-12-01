import { describe, expect, it } from 'vitest';
import { createProject, addLayer, primaryComposition } from '@mf/doc';
import { sequentialIdSource } from '@mf/core';
import type { ProjectDocument } from '@mf/doc';
import type { RenderPlan } from '@mf/render';
import type { WorkerDiagnostics, WorkerMetrics } from '@mf/runtime';
import { createPreviewLoop, type PreviewSnapshot } from '../../apps/motionforge/src/renderer/PreviewLoop.js';
import type { RendererClient, RendererEvents, RendererError } from '../../apps/motionforge/src/renderer/RendererClient.js';

/**
 * Preview-loop behaviour that needs no GPU: what gets submitted, what is
 * suppressed, and how failures are reported.
 *
 * These are the rules that decide whether "the picture is correct" can happen at
 * all — a loop that submits nothing, or that keeps submitting identical frames,
 * or that swallows an error and reports success, would defeat the pixel tests
 * even though the renderer itself is fine. A stub client stands in for the
 * worker so the loop can be driven deterministically.
 */

const ids = sequentialIdSource();
const now = (): Date => new Date('2026-01-01T00:00:00.000Z');

function makeDoc(layerCount = 1): ProjectDocument {
  let doc = createProject({ name: 'Loop', ids, now, width: 256, height: 256 });
  for (let i = 0; i < layerCount; i += 1) {
    doc = addLayer(doc, { ids, name: `S${String(i)}`, kind: 'solid' });
  }
  return doc;
}

/** Fake gamepad diagnostic so snapshots are realistic. */
const DIAGNOSTICS: WorkerDiagnostics = {
  state: 'ready',
  vendor: 'test',
  architecture: 'virtual',
  description: '',
  preferredFormat: 'bgra8unorm',
  maxTextureDimension2D: 8192,
  width: 256,
  height: 256,
  unavailableReason: null,
  deviceLossCount: 0,
};

const METRICS: WorkerMetrics = {
  framesSubmitted: 1,
  framesRendered: 1,
  framesSkipped: 0,
  lastCpuMs: 1,
  meanCpuMs: 1,
  draws: 1,
  vertexBytes: 144,
  resourcesAlive: 2,
  resourcesCreated: 2,
  resourcesDisposed: 0,
  estimatedAliveBytes: 1024,
  peakAlive: 1024,
};

interface Harness {
  readonly client: RendererClient;
  readonly events: RendererEvents;
  readonly snapshots: PreviewSnapshot[];
  readonly submitted: { plan: RenderPlan; signature: string }[];
  readonly resizes: { width: number; height: number }[];
  readonly disposals: number;
  failInit(error: RendererError): void;
  resolveInit(): void;
  readonly initCalls: number;
}

function createHarness(): Harness {
  let resolveInit: (d: WorkerDiagnostics) => void = () => {};
  let rejectInit: (e: unknown) => void = () => {};
  const submitted: { plan: RenderPlan; signature: string }[] = [];
  const resizes: { width: number; height: number }[] = [];
  let disposals = 0;
  let initCalls = 0;

  const events: RendererEvents = {};

  const client: RendererClient = {
    get terminated() { return false; },
    init: () => {
      initCalls += 1;
      return new Promise<WorkerDiagnostics>((resolve, reject) => {
        resolveInit = resolve;
        rejectInit = reject;
      });
    },
    render: (plan, signature) => {
      submitted.push({ plan, signature });
      // The worker acknowledges asynchronously; mirror that so status settles.
      queueMicrotask(() => { events.onRendered?.(signature, METRICS); });
    },
    resize: (width, height) => { resizes.push({ width, height }); },
    requestStats: () => { events.onMetrics?.(METRICS, DIAGNOSTICS); },
    /**
     * The preview loop never calls `rasterise` — that path belongs to export. It is present so the
     * double satisfies the interface rather than to model behaviour, and it rejects loudly if the
     * preview ever starts using it, which would mean rendering had acquired a second output path.
     */
    rasterise: () =>
      Promise.reject(new Error('the preview loop must not rasterise: export owns that path')),
    dispose: async () => { disposals += 1; },
  };

  return {
    client,
    events,
    snapshots: [],
    submitted,
    resizes,
    get disposals() { return disposals; },
    get initCalls() { return initCalls; },
    failInit: (error) => { rejectInit(error); },
    resolveInit: () => { resolveInit(DIAGNOSTICS); },
  };
}

async function startLoop(): Promise<{ loop: ReturnType<typeof createPreviewLoop>; harness: Harness }> {
  const harness = createHarness();
  const loop = createPreviewLoop({
    client: harness.client,
    onSnapshot: (snapshot) => { harness.snapshots.push(snapshot); },
    events: harness.events,
  });
  const initPromise = loop.init({} as OffscreenCanvas);
  await Promise.resolve();
  harness.resolveInit();
  await initPromise;
  return { loop, harness };
}

describe('preview loop submission rules', () => {
  it('submits a frame for an explicit frame number', async () => {
    const { loop, harness } = await startLoop();
    loop.present(makeDoc(1), 0);

    expect(harness.submitted).toHaveLength(1);
    expect(harness.submitted[0]?.plan.passes.flatMap((p) => (p.kind === 'raster' ? p.draws : []))).toHaveLength(1);
  });

  it('suppresses an identical frame presented twice', async () => {
    const { loop, harness } = await startLoop();
    const doc = makeDoc(1);

    loop.present(doc, 0);
    loop.present(doc, 0);

    // The second call must not reach the worker: redundant rendering is
    // suppressed by signature equality, not by a timer.
    expect(harness.submitted).toHaveLength(1);
  });

  it('re-submits when the frame changes', async () => {
    const { loop, harness } = await startLoop();
    const doc = makeDoc(1);

    loop.present(doc, 0);
    loop.present(doc, 1);

    expect(harness.submitted).toHaveLength(2);
  });

  it('re-submits when the document changes at the same frame', async () => {
    const { loop, harness } = await startLoop();
    loop.present(makeDoc(1), 0);
    loop.present(makeDoc(2), 0);

    expect(harness.submitted).toHaveLength(2);
    expect(harness.submitted[1]?.plan.passes.flatMap((p) => (p.kind === 'raster' ? p.draws : []))).toHaveLength(2);
  });

  it('never derives the frame from a clock', async () => {
    // Two presentations of the same document at the same explicit frame are
    // identical however much wall-clock time passes between them. If the loop
    // consulted a clock, the signature would differ and a second frame would be
    // submitted.
    const { loop, harness } = await startLoop();
    const doc = makeDoc(1);
    loop.present(doc, 7);
    const firstSignature = harness.submitted[0]?.signature;
    await new Promise((r) => setTimeout(r, 25));
    loop.present(doc, 7);

    expect(harness.submitted).toHaveLength(1);
    expect(harness.submitted[0]?.signature).toBe(firstSignature);
  });
});

describe('preview loop status and failure reporting', () => {
  it('reaches ready after init resolves', async () => {
    const { loop, harness } = await startLoop();
    expect(loop.snapshot().status).toBe('ready');
    expect(harness.snapshots.some((s) => s.status === 'initialising')).toBe(true);
  });

  it('reports unavailable when init rejects, without throwing', async () => {
    const harness = createHarness();
    const loop = createPreviewLoop({
      client: harness.client,
      onSnapshot: (s) => { harness.snapshots.push(s); },
      events: harness.events,
    });

    const pending = loop.init({} as OffscreenCanvas);
    await Promise.resolve();
    harness.failInit({ code: 'GPU_UNAVAILABLE', message: 'No adapter.', recoverable: false });
    await pending;

    const snapshot = loop.snapshot();
    expect(snapshot.status).toBe('unavailable');
    expect(snapshot.error?.code).toBe('GPU_UNAVAILABLE');
    expect(snapshot.error?.message).toBe('No adapter.');
  });

  it('refuses to submit after init failed', async () => {
    const harness = createHarness();
    const loop = createPreviewLoop({
      client: harness.client,
      onSnapshot: () => {},
      events: harness.events,
    });
    const pending = loop.init({} as OffscreenCanvas);
    await Promise.resolve();
    harness.failInit({ code: 'GPU_UNAVAILABLE', message: 'No adapter.', recoverable: false });
    await pending;

    loop.present(makeDoc(1), 0);
    expect(harness.submitted).toHaveLength(0);
  });

  it('settles back to ready when the worker acknowledges a frame', async () => {
    const { loop } = await startLoop();
    loop.present(makeDoc(1), 0);
    await Promise.resolve();

    expect(loop.snapshot().status).toBe('ready');
    expect(loop.snapshot().metrics?.framesRendered).toBe(1);
  });

  it('surfaces a worker error without leaving rendering state', async () => {
    const { loop, harness } = await startLoop();
    loop.present(makeDoc(1), 0);
    harness.events.onError?.({ code: 'DEVICE_LOST_OTHER', message: 'Device gone.', recoverable: true });

    const snapshot = loop.snapshot();
    expect(snapshot.status).toBe('error');
    expect(snapshot.error?.message).toBe('Device gone.');
  });

  it('recovers: a later good frame renders after an error', async () => {
    const { loop, harness } = await startLoop();
    loop.present(makeDoc(1), 0);
    harness.events.onError?.({ code: 'COMPILE_FAILED', message: 'bad frame', recoverable: true });
    expect(loop.snapshot().status).toBe('error');

    // The next present must not be blocked by the error state.
    loop.present(makeDoc(2), 1);
    await Promise.resolve();

    expect(loop.snapshot().status).toBe('ready');
    expect(harness.submitted).toHaveLength(2);
  });

  it('reports an evaluation failure as an error rather than a panic', async () => {
    // A composition whose settings are beyond the IR limit fails evaluation, so
    // the loop must report a diagnostic and submit nothing.
    const { loop, harness } = await startLoop();
    const doc = makeDoc(1);
    const comp = primaryComposition(doc)!;
    const oversize: ProjectDocument = {
      ...doc,
      compositions: [{ ...comp, settings: { ...comp.settings, width: 100_000, height: 100_000 } }],
    };

    loop.present(oversize, 0);

    expect(harness.submitted).toHaveLength(0);
    expect(loop.snapshot().status).toBe('error');
    expect(loop.snapshot().error?.message).toMatch(/exceeds/i);
  });
});

describe('preview loop lifecycle', () => {
  it('forwards resize dimensions to the client', async () => {
    const { loop, harness } = await startLoop();
    loop.resize(320, 180);
    expect(harness.resizes).toEqual([{ width: 320, height: 180 }]);
  });

  it('publishes metrics from a stats request', async () => {
    const { loop } = await startLoop();
    loop.refreshStats();
    expect(loop.snapshot().metrics?.resourcesAlive).toBe(2);
  });

  it('disposes the client exactly once and marks itself disposed', async () => {
    const { loop, harness } = await startLoop();
    await loop.dispose();
    await loop.dispose();

    expect(harness.disposals).toBe(1);
    expect(loop.snapshot().status).toBe('disposed');
  });

  it('ignores presentations after disposal', async () => {
    const { loop, harness } = await startLoop();
    await loop.dispose();
    loop.present(makeDoc(1), 0);
    expect(harness.submitted).toHaveLength(0);
  });
});

describe('graph skip reasons in the preview (BUG-09)', () => {
  it('names the graph problem even when no graph produced pixels', async () => {
    /**
     * The only graph cannot run (it reads its layer through Layer Input). Before R2 the loop passed
     * `graphReasons` only when *some* pixels existed, so this — the common failing case — showed
     * the evaluator's generic "produced no image" instead of the reason.
     */
    const { graphLink, graphNode, projectWithGraph, solidGraph } = await import('../support/graph-docs.js');
    const graph = {
      ...solidGraph(),
      nodes: [graphNode('layer', 'input.layer'), graphNode('out', 'output.result')],
      connections: [graphLink('c1', 'layer', 'out')],
    } as ReturnType<typeof solidGraph>;
    const { loop } = await startLoop();
    loop.present(projectWithGraph(graph), 0);
    const reasons = loop.snapshot().skippedLayers.map((s) => s.reason);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/Layer Input/);
  });
});

describe('graph edits reach the viewport (BUG-03)', () => {
  it('re-submits the frame when only a graph parameter changes', async () => {
    /**
     * A graph's output is published under a stable `graph:<id>`, and the frame signature used to
     * ignore image pixels ("an asset's pixels never change"). Changing a graph colour therefore
     * left the signature equal and the loop skipped the frame: the viewport kept the old picture.
     */
    const { projectWithGraph, solidGraph } = await import('../support/graph-docs.js');
    const { loop, harness } = await startLoop();
    // One document, then the same document with only the graph colour changed (same ids).
    const doc = projectWithGraph(solidGraph([0.9, 0.1, 0.1, 1]));
    const edited = { ...doc, graphs: [solidGraph([0.9, 0.5, 0.1, 1])] };
    loop.present(doc, 0);
    loop.present(edited, 0);
    expect(harness.submitted).toHaveLength(2);
    const keys = harness.submitted.map((s) =>
      s.plan.passes.flatMap((p) => (p.kind === 'raster' ? p.draws : [])).find((d) => d.image)?.image?.contentHash,
    );
    expect(keys[0]).toBeDefined();
    expect(keys[0]).not.toBe(keys[1]);
  });
});
