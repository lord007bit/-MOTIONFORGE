import { evaluateFrame } from '@mf/eval';
import { createSceneCache } from '@mf/scene3d';
import { depthProject } from '../../apps/motionforge/gpu-fixtures/depth-project.js';
import type { Scene3DNode } from '@mf/ir';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Scene3DRuntime } from '../../apps/motionforge/src/platform/scene3d-runtime.js';
import type { TargetBudget } from '@mf/gpu';

/** Isolate actual runtime target accounting/cleanup without pretending this renders pixels. */
function harness() {
  vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 1, TEXTURE_BINDING: 2, COPY_SRC: 4 });
  const events: string[] = [];
  let serial = 0;
  const createTexture = vi.fn(() => { const id = ++serial; return { id, destroy: () => events.push(`color:${id}`) }; });
  const runtime = new Scene3DRuntime({ createBridge: () => { throw new Error('not initialised by this unit test'); } });
  const internals = runtime as unknown as {
    device: unknown; bridge: unknown; cache: unknown; budget: TargetBudget;
    ensureTarget(id: string, width: number, height: number): { texture: { id: number } } | null;
    dropGpuResources(): void;
  };
  internals.device = { native: { createTexture } };
  internals.bridge = { releaseTarget: (texture: { id: number }) => events.push(`depth:${texture.id}`) };
  return { runtime, internals, events, createTexture };
}
afterEach(() => vi.unstubAllGlobals());
describe('runtime color + depth target ownership', () => {
  it('charges both attachments: one 4K pair fits, a larger pair is refused', () => {
    const { internals, createTexture } = harness();
    expect(internals.ensureTarget('4k', 3840, 2160)).not.toBeNull();
    expect(internals.budget.stats().bytesHeld).toBe(66_355_200);
    expect(internals.ensureTarget('too-large', 4096, 2160)).toBeNull();
    expect(createTexture).toHaveBeenCalledTimes(1);
  });
  it('BUG-45: the colour target encodes to sRGB on write, so its readback is display-ready', () => {
    // The readback goes straight to an ImageData (viewport) and to the compositor as sRGB image
    // bytes (preview, export). A plain rgba8unorm target stored linear light there, unencoded.
    const { internals, createTexture } = harness();
    internals.ensureTarget('a', 64, 64);
    expect(createTexture).toHaveBeenCalledWith(expect.objectContaining({ format: 'rgba8unorm-srgb' }));
  });
  it('releases bridge attachments before colors on resize and deletion', () => {
    const { internals, runtime, events } = harness();
    internals.ensureTarget('a', 64, 64);
    internals.ensureTarget('a', 128, 128);
    runtime.releaseLayer('a');
    expect(events).toEqual(['depth:1', 'color:1', 'depth:2', 'color:2']);
    expect(internals.budget.stats().bytesHeld).toBe(0);
  });
  it('drops every bridge attachment and reservation on GPU cleanup', () => {
    const { internals, events } = harness();
    internals.ensureTarget('a', 64, 64); internals.ensureTarget('b', 64, 64);
    internals.dropGpuResources();
    expect(events).toEqual(['depth:1', 'color:1', 'depth:2', 'color:2']);
    expect(internals.budget.stats().entries).toBe(0);
  });
  it('eviction releases the depth attachment as well as the color', () => {
    const { internals, events } = harness();
    internals.ensureTarget('a', 3840, 2160); internals.budget.unpin('a');
    expect(internals.ensureTarget('b', 3840, 2160)).not.toBeNull();
    expect(events).toEqual(['depth:1', 'color:1']);
    expect(internals.budget.stats().bytesHeld).toBe(66_355_200);
  });
});

it('cached targets stay pinned while in use', () => {
  const { internals } = harness();
  internals.ensureTarget('a', 64, 64); internals.budget.unpin('a');
  internals.ensureTarget('a', 64, 64);
  expect(internals.budget.oldestEvictable()).toBeNull();
});
it('failed partition readback restores the graph and releases its target pin', async () => {
  const { internals, runtime, createTexture } = harness();
  const restore = vi.fn();
  internals.device = { state: 'ready', native: { createTexture } };
  const cache = createSceneCache(); internals.cache = cache;
  internals.bridge = {
    renderer: { backend: { isWebGPUBackend: true }, setSize() {}, setRenderTarget() {}, render() {} },
    attachTarget: () => ({}), partition: () => restore,
    readTarget: async () => { throw new Error('injected readback failure'); },
  };
  const evaluated = evaluateFrame(depthProject(),0); if(!evaluated.ok) throw new Error(evaluated.detail);
  const scene = evaluated.frame.nodes[0] as Scene3DNode;
  const result = await runtime.renderLayers([scene]);
  expect(result.skipped[0]?.reason).toContain('injected readback failure');
  expect(restore).toHaveBeenCalledTimes(1);
  expect(internals.budget.oldestEvictable()).toBe(scene.id);
  runtime.releaseLayer(scene.id); cache.dispose();
});
