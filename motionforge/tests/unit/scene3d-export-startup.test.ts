/**
 * BUG-48: a render requested while the 3D runtime is still starting waits for it.
 *
 * `createScene3DExportRenderer` (used by the composition preview and by export) starts its
 * runtime on the first request and awaits the start-up there. A second request made meanwhile
 * found the runtime object already set and went straight on, saw `isReady === false`, and came
 * back "the 3D renderer is not ready". In the preview that answer is final until something else
 * changes: in J4 a reloaded 3D layer intermittently stayed undrawn, because the request made when
 * the model finished parsing was the one that arrived during start-up.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Scene3DNode } from '@mf/ir';

const startup: { release: () => void } = { release: () => undefined };

vi.mock('../../apps/motionforge/src/platform/scene3d-runtime.js', () => ({
  Scene3DRuntime: class {
    isReady = false;
    unavailableReason: string | null = null;
    initialise(): Promise<void> {
      return new Promise<void>((resolve) => {
        startup.release = () => { this.isReady = true; resolve(); };
      });
    }
    renderLayers(nodes: readonly Scene3DNode[]) {
      return Promise.resolve({ renders: new Map(nodes.map((n) => [n.id, { width: 1, height: 1, pixels: new Uint8ClampedArray(4), contentHash: n.id }])), renderCount: nodes.length, skipped: [] });
    }
    dispose(): void {}
  },
}));

const { createScene3DExportRenderer } = await import('../../apps/motionforge/src/app/scene3d-export.js');

describe('BUG-48: concurrent requests during 3D start-up', () => {
  it('both requests made before the runtime is ready are rendered, not refused', async () => {
    const renderer = createScene3DExportRenderer();
    const node = { id: 'layer-a', kind: 'scene3d' } as unknown as Scene3DNode;
    const first = renderer.renderNodes([node]);
    const second = renderer.renderNodes([node]);
    await new Promise((r) => setTimeout(r, 0));
    startup.release();
    const [a, b] = await Promise.all([first, second]);
    expect(a.skipped).toEqual([]);
    expect(b.skipped, 'the request made during start-up must wait for it').toEqual([]);
    expect(b.renders.has('layer-a')).toBe(true);
    renderer.dispose();
  });
});
