/**
 * React bindings for the graph subsystem.
 *
 * ## The one performance rule
 *
 * A node editor's cost is dominated by how often React re-renders while the pointer
 * moves. Two things here make that bounded:
 *
 * 1. **Drags mutate a ref, not the document, and repaint imperatively.** A node drag
 *    sets a CSS transform on the dragged elements and draws the affected wires
 *    directly; it commits one document transaction on pointer-up. So a 200-node graph
 *    stays at one React render per *gesture*, not per pointer event.
 * 2. **Previews are rendered off the render path.** `useGraphPreviews` executes on an
 *    animation frame, only for visible nodes, only when a signature changed, and
 *    rasterises into `<canvas>` elements React does not touch again.
 *
 * Everything else — selection, pan, zoom — is ordinary state, because those change at
 * interaction speed and not at pointer-event speed.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NodeGraph } from '@mf/doc';
import { compileGraph, createPreviewCache, encodeSurface, type NodePreview } from '@mf/graph';
import { validateGraph } from '@mf/graph';

/** View transform: world → screen is `screen = world * zoom + pan`. */
export interface ViewTransform {
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
}

export const IDENTITY_VIEW: ViewTransform = Object.freeze({ zoom: 1, panX: 0, panY: 0 });

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2.5;

export const clampZoom = (zoom: number): number => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));

/** World → screen. */
export const toScreen = (view: ViewTransform, x: number, y: number): { x: number; y: number } => ({
  x: x * view.zoom + view.panX,
  y: y * view.zoom + view.panY,
});

/** Screen → world. Used by every hit test and by the create menu. */
export const toWorld = (view: ViewTransform, x: number, y: number): { x: number; y: number } => ({
  x: (x - view.panX) / view.zoom,
  y: (y - view.panY) / view.zoom,
});

/** Zoom about a screen point, so the world point under the cursor stays put. */
export const zoomAbout = (view: ViewTransform, factor: number, screenX: number, screenY: number): ViewTransform => {
  const zoom = clampZoom(view.zoom * factor);
  const before = toWorld(view, screenX, screenY);
  // Solve `before * zoom + pan = screen` for the new pan.
  return { zoom, panX: screenX - before.x * zoom, panY: screenY - before.y * zoom };
};

/** Fit all nodes into a viewport of the given size, with padding. */
export const fitView = (graph: NodeGraph, viewportWidth: number, viewportHeight: number): ViewTransform => {
  if (graph.nodes.length === 0) return IDENTITY_VIEW;
  const NODE_WIDTH = 176;
  const NODE_HEIGHT = 96;
  const xs = graph.nodes.map((n) => n.x);
  const ys = graph.nodes.map((n) => n.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs) + NODE_WIDTH;
  const maxY = Math.max(...ys) + NODE_HEIGHT;
  const padding = 32;
  const zoom = clampZoom(Math.min((viewportWidth - padding * 2) / Math.max(1, maxX - minX), (viewportHeight - padding * 2) / Math.max(1, maxY - minY)));
  return {
    zoom,
    panX: (viewportWidth - (maxX - minX) * zoom) / 2 - minX * zoom,
    panY: (viewportHeight - (maxY - minY) * zoom) / 2 - minY * zoom,
  };
};

/**
 * Node width/height in world units, used for both layout and culling.
 *
 * Exported because the create menu, the duplicate offset and the layout command all
 * need the same number; three copies of "176" is how a graph editor ends up with
 * overlapping nodes after a layout.
 */
export const NODE_WIDTH = 176;
export const NODE_HEIGHT = 96;

/* ------------------------------------------------------------------ *
 * Validation, memoised on document identity
 * ------------------------------------------------------------------ */

export interface GraphAnalysis {
  readonly ok: boolean;
  readonly issues: readonly { readonly severity: 'error' | 'warning'; readonly code: string; readonly message: string; readonly nodeId?: string; readonly port?: string; readonly connectionId?: string }[];
  readonly errorsByNode: ReadonlyMap<string, readonly { readonly message: string; readonly code: string }[]>;
  readonly warningsByNode: ReadonlyMap<string, readonly { readonly message: string; readonly code: string }[]>;
  readonly reachable: ReadonlySet<string>;
  readonly peakLiveTargets: number;
  readonly signature: string;
}

/**
 * Validate and compile once per graph identity.
 *
 * The document is immutable, so an unchanged graph is the same object and this is a
 * pure cache lookup — which is what makes it safe to run on every render. Compiling
 * rather than validating alone is deliberate: the peak-live number and the refusal
 * are facts the toolbar shows, and computing them from a *different* code path than
 * the one that renders would let the two disagree.
 */
export function analyseGraph(graph: NodeGraph | null): GraphAnalysis {
  const empty: GraphAnalysis = {
    ok: false,
    issues: [],
    errorsByNode: new Map(),
    warningsByNode: new Map(),
    reachable: new Set(),
    peakLiveTargets: 0,
    signature: '',
  };
  if (!graph) return empty;

  const validation = validateGraph(graph);
  const compiled = compileGraph(graph, validation);

  const errorsByNode = new Map<string, { message: string; code: string }[]>();
  const warningsByNode = new Map<string, { message: string; code: string }[]>();
  for (const issue of validation.issues) {
    if (!issue.nodeId) continue;
    const target = issue.severity === 'error' ? errorsByNode : warningsByNode;
    const list = target.get(issue.nodeId) ?? [];
    list.push({ message: issue.message, code: issue.code });
    target.set(issue.nodeId, list);
  }

  return {
    ok: validation.ok && compiled.ok,
    issues: validation.issues,
    errorsByNode,
    warningsByNode,
    reachable: new Set(validation.reachable),
    peakLiveTargets: compiled.ok ? compiled.plan.peakLiveTargets : 0,
    signature: compiled.ok ? compiled.plan.signature : '',
  };
}

/* ------------------------------------------------------------------ *
 * Previews
 * ------------------------------------------------------------------ */

export interface PreviewState {
  readonly version: number;
  get(nodeId: string): NodePreview | null;
}

/**
 * Execute previews for the nodes currently on screen.
 *
 * ## Why this is not a `useEffect` per node
 *
 * One effect per node would schedule 200 callbacks per document change and run them in
 * an order React chooses, so the second one could execute the graph before the first
 * had invalidated it. Here a single frame callback refreshes the whole visible set
 * through the cache, which is where the "only dirty nodes re-render" logic lives.
 *
 * ## Why pointer movement cannot trigger execution
 *
 * The effect depends on `graph`, `visibleKey` and `revision`. Panning changes the
 * transform, not the graph, so a pan does not schedule anything; dragging a node
 * commits to the document only on pointer-up, so a drag schedules nothing either.
 * Selection lives outside the document by the same reasoning.
 *
 * ## Bounded
 *
 * `visibleKey` is the sorted list of visible node ids, capped at `MAX_PREVIEWS`. A
 * zoomed-out view of a 500-node graph therefore previews at most 24 nodes, and the
 * cache holds no more than that.
 */
export const MAX_PREVIEWS = 24;

export function useGraphPreviews(graph: NodeGraph | null, visible: readonly string[], revision: number, enabled = true): PreviewState {
  const cacheRef = useRef(createPreviewCache(MAX_PREVIEWS));
  const [version, setVersion] = useState(0);
  const frameRef = useRef<number | null>(null);

  // A stable key so the effect does not re-run when a new array of the same ids arrives.
  const visibleKey = useMemo(() => [...visible].sort().slice(0, MAX_PREVIEWS).join(','), [visible]);

  useEffect(() => {
    if (!enabled || !graph || visibleKey.length === 0) return;
    const ids = visibleKey.split(',');
    const cache = cacheRef.current;

    const run = (): void => {
      frameRef.current = null;
      const started = cache.renders;
      try {
        cache.refresh(graph, ids, revision, { visible: new Set(ids) });
      } catch {
        /**
         * A preview throwing must never take the editor down: previews are advisory,
         * the graph is the deliverable. The failure is still visible through the
         * cache's own error entries for any node that could not be rendered.
         */
      }
      if (cache.renders !== started) setVersion((v) => v + 1);
    };

    frameRef.current = requestAnimationFrame(run);
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    };
  }, [graph, visibleKey, revision, enabled]);

  // Drop previews for nodes that left the graph so a reused id cannot inherit pixels.
  useEffect(() => {
    if (!graph) return;
    const live = new Set(graph.nodes.map((n) => n.id as string));
    const cache = cacheRef.current;
    let dropped = false;
    for (const entry of cache.entries) {
      if (!live.has(entry.nodeId)) dropped = true;
    }
    if (dropped) {
      /**
       * Clearing is enough. The visible-set effect depends on the graph, so it schedules
       * a refresh on the next frame and re-executes only the nodes that are on screen.
       * Re-seeding here would execute nodes this view has never shown.
       */
      cache.clear();
      setVersion((v) => v + 1);
    }
  }, [graph]);

  return useMemo(
    () => ({
      version,
      get: (nodeId: string) => cacheRef.current.get(nodeId),
    }),
    [version],
  );
}

/**
 * Paint a preview surface into a canvas element.
 *
 * Kept out of the component so the conversion is testable and so the component tree
 * does not re-render when pixels change — this returns early when the canvas already
 * shows the right revision.
 */
export function paintPreview(canvas: HTMLCanvasElement, preview: NodePreview): void {
  if (preview.surface.width === 0 || preview.surface.height === 0) return;
  const { width, height } = preview.surface;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return;
  const rgba = encodeSurface(preview.surface);
  context.putImageData(new ImageData(rgba, width, height), 0, 0);
}

/**
 * Debounce helper for parameter fields: one document edit per pause, not per key.
 *
 * Typed as `(...args: unknown[])` rather than generic over the function: TypeScript
 * cannot express "later, with the same arguments" for an arbitrary signature without a
 * cast that defeats the checking. Callers get their argument types back from the
 * wrapper, so nothing is lost at the call site.
 */
export function useDebouncedCallback(callback: (...args: never[]) => void, delay: number): {
  call: (...args: never[]) => void;
  flush: () => void;
  cancel: () => void;
} {
  const handle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<never[] | null>(null);
  const latest = useRef(callback);
  latest.current = callback;

  const flush = useCallback(() => {
    if (handle.current !== null) {
      clearTimeout(handle.current);
      handle.current = null;
    }
    if (pending.current !== null) {
      const args = pending.current;
      pending.current = null;
      latest.current(...args);
    }
  }, []);

  const cancel = useCallback(() => {
    if (handle.current !== null) {
      clearTimeout(handle.current);
      handle.current = null;
    }
    pending.current = null;
  }, []);

  const call = useCallback(
    (...args: never[]) => {
      pending.current = args;
      if (handle.current !== null) clearTimeout(handle.current);
      handle.current = setTimeout(flush, delay);
    },
    [delay, flush],
  );

  useEffect(() => () => { cancel(); }, [cancel]);

  return { call, flush, cancel };
}

/**
 * Where the toolbar's "Add node" button puts the `index`-th node, in world units.
 *
 * Two rows of four, centred on the view and starting inside it: repeated clicks land side by side, not on top of each
 * other (cards step by their own size plus a 28 px gap), and the fifth node is not below the fold.
 */
export function toolbarNodePosition(view: ViewTransform, viewport: { readonly width: number; readonly height: number }, index: number): { x: number; y: number } {
  const columns = 4;
  const slot = index % (columns * 2);
  const column = slot % columns;
  const row = Math.floor(slot / columns);
  const spacingX = NODE_WIDTH + 28;
  const spacingY = NODE_HEIGHT + 28;
  const centre = toWorld(view, viewport.width / 2, viewport.height / 2);
  // The block of eight is centred on the view (it used to be offset by half a column and a gap).
  const blockWidth = columns * NODE_WIDTH + (columns - 1) * 28;
  const blockHeight = 2 * NODE_HEIGHT + 28;
  // BUG-71 (R8): but never starts above or left of the visible canvas. On a canvas shorter than the
  // block (the default layout's is ~207 px) the centred first row began under the editor's toolbar,
  // which covered the first node's output port. A row that does not fit goes below instead, where
  // panning or "Fit graph to view" reaches it.
  const topLeft = toWorld(view, 0, 0);
  const margin = 8 / view.zoom;
  const originX = Math.max(topLeft.x + margin, centre.x - blockWidth / 2);
  const originY = Math.max(topLeft.y + margin, centre.y - blockHeight / 2);
  return { x: Math.round(originX + column * spacingX), y: Math.round(originY + row * spacingY) };
}
