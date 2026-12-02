/**
 * A lazily-created 3D renderer that export can borrow.
 *
 * ## The problem this solves
 *
 * Before this file existed, **no 3D pixel ever reached the application.** The 3D viewport drew a
 * grid (CSS) and nothing else, the 2-D composition viewport never received 3D pixels, and export
 * produced a file containing only the background. Every 3D pixel test in the repository drove
 * `renderScene` directly from a fixture, so all of them passed while the product showed nothing.
 *
 * The measurement that exposed it: a composition containing a freshly created 3D layer (a lit cube,
 * a key light and a camera) exported to a 1920×1080 PNG with **exactly one colour** — 2 073 600 px
 * of `#0D0D0F` — and the job reported `Done`.
 *
 * ## Why it lives here rather than inside the export runtime
 *
 * `Scene3DRuntime` creates its own `GPUDevice` and holds a three.js bridge. Constructing one per
 * export job would leak a device per job; constructing it eagerly at startup would pay the three.js
 * cost for every user, including those who never open a 3D layer. So it is created **on first use**
 * and kept for the session, and the export borrows it through the `render3d` option.
 *
 * ## Why the disposal is explicit
 *
 * A `GPUDevice` that is never dropped keeps its memory until the page closes. `dispose()` releases
 * the render targets, the bridge and the device; `useScene3DForExport` calls it on unmount.
 */
import { Scene3DRuntime } from '../platform/scene3d-runtime.js';
import type { Scene3DNode } from '@mf/ir';
import type { Scene3DRenderLike } from './export-runtime.js';

export interface Scene3DExportRenderer {
  /**
   * Render every 3D layer in one frame.
   *
   * Never throws for a capability reason: a runtime that cannot start returns an empty render map,
   * and the export reports each layer as skipped with the runtime's own explanation. A throw here
   * would fail the whole export, which is the wrong response to "this browser has no WebGPU" when
   * the rest of the composition is perfectly renderable.
   */
  readonly renderNodes: (nodes: readonly Scene3DNode[]) => Promise<{
    readonly renders: ReadonlyMap<string, Scene3DRenderLike>;
    readonly skipped: readonly { readonly layerId: string; readonly reason: string }[];
  }>;
  /** True once a bridge exists and the device is ready. */
  readonly isReady: () => boolean;
  /** Why it is not ready, for a status line. `null` when it is. */
  readonly unavailableReason: () => string | null;
  readonly dispose: () => void;
}

export function createScene3DExportRenderer(): Scene3DExportRenderer {
  let runtime: Scene3DRuntime | null = null;
  let starting: Promise<void> | null = null;
  let disposed = false;

  const ensure = async (): Promise<Scene3DRuntime | null> => {
    if (disposed) return null;
    /**
     * A runtime that is still starting is awaited by every caller, not only the first (BUG-48).
     * Returning it straight away answered a concurrent request "not ready", and the preview kept
     * that answer: the second of two requests at start-up is usually the one that matters.
     */
    if (runtime) {
      if (starting) await starting;
      return disposed ? null : runtime;
    }

    const created = new Scene3DRuntime({
      createBridge: async (device) => {
        /**
         * Deferred import for the same reason the viewport does it: three is ~1 MB, and the
         * export path should not put it in the main chunk for a user who never exports a 3D
         * composition.
         */
        const { createThreeBridge } = await import('../features/viewport3d/threeRenderer.js');
        return createThreeBridge(device);
      },
    });
    runtime = created;
    starting = created
      .initialise()
      .then(() => undefined)
      .catch(() => {
        /** Not ready is a state, not a crash — see `renderNodes`. */
      });
    await starting;
    return created;
  };

  return {
    async renderNodes(nodes) {
      if (nodes.length === 0) return { renders: new Map(), skipped: [] };
      const active = await ensure();
      if (!active) {
        return {
          renders: new Map(),
          skipped: nodes.map((node) => ({ layerId: node.id, reason: 'the export 3D renderer has been disposed' })),
        };
      }
      if (!active.isReady) {
        const reason = active.unavailableReason ?? 'the 3D renderer is not ready';
        return {
          renders: new Map(),
          skipped: nodes.map((node) => ({ layerId: node.id, reason })),
        };
      }
      const outcome = await active.renderLayers(nodes);
      return { renders: outcome.renders, skipped: outcome.skipped };
    },

    isReady() {
      return runtime?.isReady ?? false;
    },

    unavailableReason() {
      if (disposed) return 'The export 3D renderer has been disposed.';
      if (!runtime) return 'The export 3D renderer has not been started yet.';
      return runtime.unavailableReason;
    },

    dispose() {
      disposed = true;
      runtime?.dispose();
      runtime = null;
      starting = null;
    },
  };
}
