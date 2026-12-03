/**
 * BUG-47: an older 3D render that resolves late must not replace a newer frame.
 *
 * `present` starts an asynchronous 3D render for every call, and each continuation submitted its
 * own frame when it resolved. Two calls for the same frame — the second because the parsed models
 * (or decoded images) arrived — could resolve out of order, and then the picture from *before* the
 * models arrived stayed on screen for good: nothing else changes to trigger another frame. Found
 * by J4 after a reload: intermittently, the model never appeared and the caption kept saying it was
 * not loaded.
 */
import { describe, expect, it, vi } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import { createProject, primaryComposition, type ProjectDocument } from '@mf/doc';
import type { Scene3DNode, Scene3DRender } from '@mf/ir';
import { createPreviewLoop } from '../../apps/motionforge/src/renderer/PreviewLoop.js';
import type { RendererClient } from '../../apps/motionforge/src/renderer/RendererClient.js';
import { create3dLayer } from '../../apps/motionforge/src/commands/layerCommands.js';

type Outcome = { renders: ReadonlyMap<string, Scene3DRender>; skipped: { layerId: string; reason: string }[] };

function harness() {
  const ids = sequentialIdSource(0);
  const base = createProject({ name: 'Order', ids });
  const created = create3dLayer(base, primaryComposition(base)!.id as string, ids)!;
  const doc: ProjectDocument = created.doc;
  const layerId = created.layerId!;
  const submitted: string[] = [];
  const client = { render: vi.fn((_plan: unknown, signature: string) => { submitted.push(signature); }) } as unknown as RendererClient;
  const pending: { nodes: readonly Scene3DNode[]; resolve: (o: Outcome) => void }[] = [];
  const loop = createPreviewLoop({
    client,
    onSnapshot: () => undefined,
    render3d: (nodes) => new Promise<Outcome>((resolve) => { pending.push({ nodes, resolve }); }),
  });
  const pixels = (value: number, node: Scene3DNode): Outcome => ({
    renders: new Map([[layerId, { width: node.width, height: node.height, pixels: new Uint8ClampedArray(node.width * node.height * 4).fill(value), contentHash: `content-${String(value)}` } as Scene3DRender]]),
    skipped: [],
  });
  return { doc, loop, pending, submitted, pixels };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('BUG-47: 3D continuations publish in request order', () => {
  it('a stale render that resolves after a newer one is dropped; the newer picture stays', async () => {
    const { doc, loop, pending, submitted, pixels } = harness();
    loop.present(doc, 0); // e.g. before the models were parsed
    loop.present(doc, 0, undefined, undefined, false, undefined, new Map()); // the same frame again
    expect(pending).toHaveLength(2);
    pending[1]!.resolve(pixels(200, pending[1]!.nodes[0]!));
    await flush();
    expect(submitted).toHaveLength(1);
    const newer = submitted[0]!;
    pending[0]!.resolve(pixels(10, pending[0]!.nodes[0]!));
    await flush();
    expect(submitted, 'the late, older render must not be submitted over the newer one').toEqual([newer]);
  });

  it('renders that resolve in order are all submitted, so playback is never starved', async () => {
    const { doc, loop, pending, submitted, pixels } = harness();
    loop.present(doc, 0);
    loop.present(doc, 1);
    pending[0]!.resolve(pixels(10, pending[0]!.nodes[0]!));
    await flush();
    pending[1]!.resolve(pixels(200, pending[1]!.nodes[0]!));
    await flush();
    expect(submitted).toHaveLength(2);
    expect(new Set(submitted).size).toBe(2);
  });
});

describe('BUG-58: the preview keeps a drawn layer\'s note a note', () => {
  it('the evaluator\'s `drawn` survives the merge with the 3D runtime\'s outcome', async () => {
    const ids = sequentialIdSource(0);
    const base = createProject({ name: 'Notes', ids });
    const created = create3dLayer(base, primaryComposition(base)!.id as string, ids)!;
    const layerId = created.layerId!;
    // An environment map that has not decoded: the scene still draws, lit by its lights only.
    const doc = {
      ...created.doc,
      compositions: created.doc.compositions.map((c) => ({ ...c, layers: c.layers.map((l) => (l.id === layerId ? { ...l, scene: { ...l.scene!, environment: { assetId: 'asset-not-decoded', intensity: 1, background: false } } } : l)) })),
    } as ProjectDocument;
    const snapshots: { skippedLayers: readonly { layerId: string; reason: string; drawn?: true }[] }[] = [];
    let resolveRender: ((o: Outcome) => void) | null = null;
    const client = { render: vi.fn() } as unknown as RendererClient;
    const loop = createPreviewLoop({
      client,
      onSnapshot: (s) => { snapshots.push(s as never); },
      render3d: (nodes) => new Promise<Outcome>((resolve) => {
        const node = nodes[0]!;
        resolveRender = () => resolve({ renders: new Map([[layerId, { width: node.width, height: node.height, pixels: new Uint8ClampedArray(node.width * node.height * 4), contentHash: 'c' } as Scene3DRender]]), skipped: [] });
      }),
    });
    loop.present(doc, 0);
    resolveRender!({ renders: new Map(), skipped: [] });
    await flush();
    const last = snapshots.at(-1)!.skippedLayers;
    expect(last).toEqual([{ layerId, reason: 'the environment map is not loaded, so the scene is lit by its lights only', drawn: true }]);
  });
});
