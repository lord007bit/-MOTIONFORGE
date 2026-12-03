import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconButton, EmptyState, Button } from '@mf/ui';
import type { Composition, ProjectDocument } from '@mf/doc';
import { evaluateFrame, type ImagePixelSource, type Scene3DEnvironmentSource, type Scene3DModelSource } from '@mf/eval';
import { Icon } from '../../lib/icons.js';
import { usePreviewLoop, type PreviewLoopRender3D } from '../../renderer/usePreviewLoop.js';
import type { RendererClient } from '../../renderer/RendererClient.js';
import { hitTestAtPointer, nodeBounds, nodeForLayer, nodeKindLabel } from '../viewport/hitTest.js';
import { skipSummary, type SkipEntry } from './skip-presentation.js';
import { SelectionOverlay } from '../viewport/SelectionOverlay.js';
import {
  DEFAULT_SNAP_STEP, ghostCorners, gizmoHandles, hitGizmo, rotateDelta, scaleDelta, translateDelta,
  type GizmoHandle, type GizmoHandleId, type SnapConfig,
} from '../viewport/gizmo.js';
import { useCoordination, useDispatch } from '../../app/coordination/store.js';
import styles from './Viewport.module.css';
import { createGraphGeometryRenderer } from '../../renderer/graph-pixels.js';

export interface ViewportProps {
  readonly project: ProjectDocument | null;
  /**
   * Told the worker client once it exists.
   *
   * Export runs through the **same** worker the preview uses — a second client would create a
   * second `GPUDevice`, which the P5 ownership contract forbids and which would mean exported
   * pixels came from a renderer the preview was never compared against. The client is created
   * inside `usePreviewLoop` (it owns the worker's lifecycle), so it has to be surfaced somehow; a
   * callback rather than a context keeps the dependency one-way and explicit.
   */
  readonly onRendererReady?: (client: RendererClient | null) => void;
  readonly composition: Composition | null;
  readonly hasProject: boolean;
  readonly frame: number;
  readonly onCreateProject: () => void;
  /**
   * Add the first layer, from the viewport itself.
   *
   * The audit's §3.10 found two empty states stacked on one another: the artboard said nothing and
   * a tertiary-grey sentence beside it said something almost invisible, with **no action bound to
   * it**. The fix the audit named is "give it an action", so the composition-empty guidance now
   * offers the same create the Layers panel does. Optional because the viewport must stay usable
   * without a document.
   */
  readonly onAddFirstLayer?: () => void;
  /** Open the built-in sample, the fastest route to a composition with something in it. */
  readonly onOpenSample?: () => void;
  /**
   * Decoded image assets. Passed down rather than fetched here: the cache belongs to
   * the app, and the Viewport must stay a pure view of what it is given.
   */
  readonly imagePixels?: ImagePixelSource;
  /** Parsed 3D models (R6.5), passed down for the reason `imagePixels` is. */
  readonly models?: Scene3DModelSource;
  /** Decoded environment maps (R6.7), passed down as `models` is. */
  readonly environments?: Scene3DEnvironmentSource;
  /**
   * Font id → why it is not available.
   *
   * Passed in for the same reason `imagePixels` is: the Viewport must not fetch, and a
   * missing font is a fact about the session, not about this panel. The hit-test
   * evaluation and the rendered frame then agree about which layers exist — the failure
   * this prevents is selecting a layer whose text drew nothing, or the reverse.
   */
  readonly textUnavailable?: ReadonlyMap<string, string>;
  /**
   * Bumped whenever the set of loaded font *faces* changes.
   *
   * `textUnavailable` alone is not enough: a font that loads **successfully** never enters
   * that map, so the map's identity does not change and the render effect below never
   * re-runs. The result was that text evaluated before its font registered stayed
   * unrendered for the life of the document unless something else happened to re-render —
   * measured at 20 s with no recovery, fixed the moment the playhead moved.
   *
   * This counter is the only signal that says "a face became available, evaluate again".
   */
  readonly fontVersion?: number;
  /**
   * True while the playhead is moving, so particle drawing uses the draft budget.
   *
   * Threaded from the app rather than guessed here: "the playhead is moving" is a fact about
   * the transport, and the Viewport has no business inferring it from consecutive frames. The
   * *effect* is only on how many instances are drawn — particle positions are identical either
   * way — so a scrub and the frame it settles on show the same effect at different densities,
   * never two different animations.
   */
  readonly animated?: boolean;
  /**
   * Render the frame's 3D layers. Absent means 3D layers are reported as skipped in the caption
   * rather than previewed.
   *
   * Threaded from the app so preview and export use **one** `Scene3DRuntime`. That is what makes
   * the exported picture the picture the author was looking at: two runtimes would be two devices,
   * two caches and two chances to disagree about lighting or shadows, and the disagreement would
   * only surface after an export.
   */
  readonly render3d?: PreviewLoopRender3D;
  /**
   * Receives the preview's not-drawn layers whenever they change, so other surfaces (the
   * inspector) can present the same facts the viewport caption does.
   */
  readonly onSkippedLayers?: (skips: readonly SkipEntry[]) => void;
  /**
   * Audio-driven property values for the current frame, keyed `layerId::property`.
   *
   * Passed in already computed, from the app's grid cache, for the same reason `imagePixels`
   * is: the Viewport must not analyse anything, and the evaluator must not know audio exists.
   * The values arrive as ordinary numbers and are merged into the resolver's track map, so a
   * binding-driven property is indistinguishable from a keyframed one downstream.
   */
  readonly bindingValues?: ReadonlyMap<string, number> | undefined;
  readonly degradedReasons: readonly string[];
  /** Shared selection state. Owned by the app, not local to this panel. */
  readonly selectedLayerId: string | null;
  readonly onSelectionChange: (id: string | null) => void;
  /** Double-click on a precomp layer enters the composition it shows (R3.6). */
  readonly onEnterComposition?: (layerId: string) => void;
  /**
   * Commit a completed transform gesture. One call per drag, so a drag produces
   * exactly one undo entry rather than one per pointer move.
   */
  readonly onTransformCommit?: (delta: {
    x: number;
    y: number;
    scaleX: number;
    scaleY: number;
    rotationDeg: number;
    /** Composition-space centre the scale/rotate was measured about (the selection's centre). */
    pivot?: { x: number; y: number };
  }) => void;
}

/**
 * Pointer slack for hit-testing, in CSS pixels. A 1 px line or a small glyph is otherwise
 * a target only a steady hand can click; converted to composition pixels per zoom so it
 * feels the same at 25 % and 400 %.
 */
const HIT_SLACK_CSS_PX = 4;

/** Cursor per gizmo handle, so the pointer says what a drag will do before it starts. */
const HANDLE_CURSOR: Readonly<Record<string, string>> = {
  nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
  n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
  rotate: 'crosshair', move: 'move', x: 'ew-resize', y: 'ns-resize',
};

const ZOOM_STEPS = [0.125, 0.25, 0.33, 0.5, 0.67, 1, 1.5, 2] as const;


/** Transform tools, in the conventional V/M/S/R order. */
const TOOLS = [
  { id: 'select', label: 'Select', glyph: '⌖', key: '1' },
  { id: 'move', label: 'Move', glyph: '✥', key: '2' },
  { id: 'scale', label: 'Scale', glyph: '⤢', key: '3' },
  { id: 'rotate', label: 'Rotate', glyph: '↻', key: '4' },
] as const;

/**
 * The composition stage.
 *
 * The canvas is transferred to the render worker, which owns the GPU device and
 * draws the evaluated frame into it. Nothing here draws pixels: this component
 * only decides the artboard size, the zoom, and which frame to ask for. If the
 * GPU is unavailable the canvas stays blank and the reason is stated — a
 * CSS-drawn imitation would misrepresent what the renderer actually produced.
 */
export function Viewport({
  project,
  composition,
  hasProject,
  frame,
  onCreateProject,
  onAddFirstLayer,
  onOpenSample,
  degradedReasons,
  selectedLayerId,
  onSelectionChange,
  onEnterComposition,
  onTransformCommit,
  imagePixels,
  models,
  environments,
  bindingValues,
  textUnavailable,
  fontVersion,
  animated,
  render3d,
  onSkippedLayers,
  onRendererReady,
}: ViewportProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<number>(0.5);
  const [fitted, setFitted] = useState(true);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  const tool = useCoordination((s) => s.tool);
  const dispatchTool = useDispatch();

  /**
   * Publish zoom and pan into the shared coordination state.
   *
   * This is the fix for the hardcoded readout (UI audit §3.2). The toolbar and the status bar each
   * showed a zoom number, one of them derived from a `useState(50)` that nothing ever wrote, so they
   * disagreed — toolbar 33 %, status bar 50 % — and the wrong one looked exactly like a
   * measurement. There is now **one** value: this viewport computes it, the coordination store
   * holds it, and every readout selects it.
   *
   * The artboard remains the authority on *its own* transform, because rounding to a CSS pixel must
   * happen where the layout is; the store is the authority on what is *displayed*. They cannot
   * drift, because the value published here is the same variable the artboard sizes itself from.
   */
  useEffect(() => {
    dispatchTool({ type: 'setViewportView', zoom, panX: pan.x, panY: pan.y });
  }, [dispatchTool, zoom, pan]);
  const preview = usePreviewLoop({ ...(render3d === undefined ? {} : { render3d }) });
  const { attach, present, resize, snapshot, client } = preview;

  // One presentation for not-drawn layers (skip-presentation.ts): named, empty reasons dropped.
  const skipText = skipSummary(snapshot.skippedLayers, (id) => composition?.layers.find((l) => l.id === id)?.name);
  useEffect(() => {
    onSkippedLayers?.(snapshot.skippedLayers);
  }, [snapshot.skippedLayers, onSkippedLayers]);

  /**
   * Publish the usable worker client upward and withdraw it on failure or teardown.
   *
   * `onRendererReady` is deliberately not a dependency: the app passes an inline arrow, so including
   * it would re-run this effect on every render of an unrelated panel and hand the same client up
   * repeatedly. Client identity and renderer readiness are the dependencies.
   */
  const reportRenderer = useRef(onRendererReady);
  reportRenderer.current = onRendererReady;
  const rendererReady = snapshot.diagnostics !== null
    && (snapshot.diagnostics.state === 'ready' || snapshot.diagnostics.state === 'rendering')
    && (snapshot.status === 'ready' || snapshot.status === 'rendering');
  useEffect(() => {
    reportRenderer.current?.(rendererReady ? client : null);
    return () => { reportRenderer.current?.(null); };
  }, [client, rendererReady]);

  /**
   * Device pixel ratio.
   *
   * The backing buffer must be `cssSize × dpr` or the browser upscales a 1×
   * bitmap on a 2× display and the whole viewport — including sharp-edged
   * rectangles — turns soft. The canvas element keeps its CSS size; only the
   * buffer grows. Tracked reactively so moving a window between displays
   * re-sizes instead of silently blurring.
   */
  const [dpr, setDpr] = useState<number>(() =>
    typeof window === 'undefined' ? 1 : Math.max(1, window.devicePixelRatio || 1),
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const query = window.matchMedia(`(resolution: ${String(dpr)}dppx)`);
    const update = (): void => { setDpr(Math.max(1, window.devicePixelRatio || 1)); };
    query.addEventListener('change', update);
    window.addEventListener('resize', update);
    return () => {
      query.removeEventListener('change', update);
      window.removeEventListener('resize', update);
    };
  }, [dpr]);

  // CSS size: what the layout and the overlaid SVG use.
  const cssW = composition ? Math.max(1, Math.round(composition.settings.width * zoom)) : 0;
  const cssH = composition ? Math.max(1, Math.round(composition.settings.height * zoom)) : 0;
  // Backing-buffer size: what the GPU renders into. Never smaller than the CSS
  // size, and an exact multiple of it so no fractional scaling is introduced.
  const bufferW = Math.max(1, Math.round(cssW * dpr));
  const bufferH = Math.max(1, Math.round(cssH * dpr));

  // The canvas only exists once a composition is open, so this effect must
  // depend on that condition: `attach` alone is stable and would never re-run
  // after the element appears, leaving the worker unstarted.
  const canvasReady = hasProject && composition !== null;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    attach(canvas);
  }, [attach, canvasReady]);

  useEffect(() => {
    // The worker is told the *buffer* dimensions; it configures the swap chain
    // with them, so the rendered pixel grid matches the display's.
    if (bufferW > 0 && bufferH > 0) resize(bufferW, bufferH);
  }, [bufferW, bufferH, resize]);

  // Present an explicit frame. `frame` is the playhead value, never a wall
  // clock; the loop drops repeats by signature.
  useEffect(() => {
    if (!project || !composition) return;
    present(project, frame, imagePixels, textUnavailable, animated === true, bindingValues, models, environments);
    /**
     * `fontVersion` is a dependency even though it is not passed to `present`.
     *
     * It is a *trigger*, not an argument: when a font face finishes loading, the frame the
     * renderer already has is stale and nothing else in this list has changed. Without it,
     * text that evaluated before its face registered is never re-evaluated.
     */
  }, [project, composition, frame, present, imagePixels, textUnavailable, fontVersion, animated, bindingValues, models, environments]);

  // Fit-to-view: derive the zoom from the real available space.
  useEffect(() => {
    if (!fitted || !composition) return;
    const el = wrapRef.current;
    if (!el) return;
    const compute = (): void => {
      const availableW = el.clientWidth - 96;
      const availableH = el.clientHeight - 120;
      if (availableW <= 0 || availableH <= 0) return;
      const raw = Math.min(availableW / composition.settings.width, availableH / composition.settings.height);
      // Below the smallest step (a 1080p composition in a 320 px window, R8.2) fit uses the exact
      // ratio: falling back to the 12.5 % step made the artboard wider than the space, and the
      // viewport scrolled sideways with nothing a keyboard user could focus to scroll it.
      const snapped = [...ZOOM_STEPS].reverse().find((z) => z <= raw) ?? raw;
      setZoom(snapped);
      setPan({ x: 0, y: 0 });
    };
    compute();
    const observer = new ResizeObserver(compute);
    observer.observe(el);
    return () => { observer.disconnect(); };
  }, [fitted, composition]);

  /**
   * The evaluated frame used for hit-testing.
   *
   * This is the same `evaluateFrame` output the renderer receives, so selection
   * and pixels can never describe different geometry. It is computed on the
   * main thread because evaluation is pure and cheap; rendering still happens in
   * the worker.
   */
  const evaluated = useMemo(() => {
    if (!project || !composition) return null;
    // The same pixel source as the render: hit-testing a layer that draws and is not
    // hit-testable (or the reverse) is how selection feels broken.
    const result = evaluateFrame(project, frame, {
      ...(imagePixels ? { imagePixels } : {}),
      ...(models ? { models } : {}),
      // Graph layers are hit-testable exactly when they draw (R5.1); geometry only, no execution.
      graphFrame: createGraphGeometryRenderer(project),
      ...(bindingValues ? { bindingValues } : {}),
      ...(textUnavailable === undefined ? {} : { textUnavailable }),
    });
    return result.ok ? result.frame : null;
    /**
     * `fontVersion` is a trigger here for the same reason as in the render effect above (BUG-19).
     * Without it, a text layer evaluated before its face registered kept zero-glyph geometry in
     * *this* evaluation while the renderer redrew it correctly: the text was visible but had no
     * outline, could not be clicked, and the frame named no reason, until the playhead moved.
     */
  }, [project, composition, frame, imagePixels, models, textUnavailable, bindingValues, fontVersion]);

  const selectionNode = useMemo(
    () => (evaluated ? nodeForLayer(evaluated, selectedLayerId) : null),
    [evaluated, selectedLayerId],
  );
  const selectionBounds = useMemo(
    () => (selectionNode ? nodeBounds(selectionNode) : null),
    [selectionNode],
  );

  /**
   * Click-to-select. Composition coordinates come from the artboard's own
   * bounding box so zoom, pan and DPR are all accounted for by construction,
   * rather than by a hand-maintained offset.
   */
  const selectAt = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!evaluated) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const hit = hitTestAtPointer(
        evaluated,
        event.clientX - rect.left,
        event.clientY - rect.top,
        { zoom, panX: 0, panY: 0, compWidth: evaluated.width, compHeight: evaluated.height },
        HIT_SLACK_CSS_PX,
      );
      onSelectionChange(hit.layerId);
    },
    [evaluated, onSelectionChange, zoom],
  );

  /** Enter a precomp under the pointer, through the same hit-test as a click. */
  const enterAt = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!evaluated || !onEnterComposition || !composition) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const hit = hitTestAtPointer(
        evaluated,
        event.clientX - rect.left,
        event.clientY - rect.top,
        { zoom, panX: 0, panY: 0, compWidth: evaluated.width, compHeight: evaluated.height },
        HIT_SLACK_CSS_PX,
      );
      const layer = hit.layerId ? composition.layers.find((l) => l.id === hit.layerId) : undefined;
      if (layer?.kind === 'composition-ref') onEnterComposition(layer.id as string);
    },
    [evaluated, onEnterComposition, composition, zoom],
  );

  /**
   * Hover target, resolved through the same hit-test as selection so the
   * outline can never point at something a click would not select. Hidden,
   * locked-out and non-hit-testable nodes simply never produce a hit.
   */
  const [hoveredLayerId, setHoveredLayerId] = useState<string | null>(null);
  const hoverFrame = useRef<number | null>(null);
  const updateHover = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!evaluated || dragRef.current) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const hit = hitTestAtPointer(
        evaluated,
        event.clientX - rect.left,
        event.clientY - rect.top,
        { zoom, panX: 0, panY: 0, compWidth: evaluated.width, compHeight: evaluated.height },
        HIT_SLACK_CSS_PX,
      );
      // Coalesce to one update per frame: pointer moves arrive far faster than
      // the outline can meaningfully change.
      if (hoverFrame.current !== null) cancelAnimationFrame(hoverFrame.current);
      hoverFrame.current = requestAnimationFrame(() => {
        hoverFrame.current = null;
        setHoveredLayerId((current) => (current === hit.layerId ? current : hit.layerId));
      });
    },
    [evaluated, zoom],
  );

  // --- gizmo ------------------------------------------------------------
  const snap: SnapConfig = { enabled: true, step: DEFAULT_SNAP_STEP };
  const handles = useMemo<readonly GizmoHandle[]>(
    () => (selectionBounds && composition
      ? gizmoHandles(selectionBounds, tool, zoom, composition.settings.height)
      : []),
    [selectionBounds, tool, zoom, composition],
  );

  const gizmoDrag = useRef<{ handle: GizmoHandleId; from: { x: number; y: number } } | null>(null);
  /** Gizmo handle under the pointer, for cursor feedback only. */
  const [hoverHandle, setHoverHandle] = useState<GizmoHandleId | null>(null);
  /** Live preview of the pending transform; never written to the document. */
  const [gizmoPreview, setGizmoPreview] = useState<{
    x: number; y: number; scaleX: number; scaleY: number; rotationDeg: number;
  } | null>(null);

  /**
   * Composition point under the pointer.
   *
   * Derived from the artboard's own client rect, so zoom, pan and device pixel
   * ratio are all accounted for by construction rather than by a hand-kept
   * offset — the same rule selection uses.
   */
  const compPoint = useCallback(
    (event: React.PointerEvent<HTMLDivElement>): { x: number; y: number } | null => {
      if (!composition) return null;
      const rect = event.currentTarget.getBoundingClientRect();
      const z = zoom > 0 ? zoom : 1;
      return { x: (event.clientX - rect.left) / z, y: (event.clientY - rect.top) / z };
    },
    [composition, zoom],
  );



  /**
   * Gizmo delta for the current pointer position.
   *
   * Pure geometry from `gizmo.ts`; the document is untouched until release.
   */
  const currentDelta = useCallback(
    (point: { x: number; y: number }) => {
      const drag = gizmoDrag.current;
      if (!drag || !selectionBounds) return null;
      switch (tool) {
        case 'move':
        case 'select':
          return translateDelta(drag.handle, drag.from, point, snap);
        case 'scale':
          return scaleDelta(drag.handle, selectionBounds, drag.from, point, false);
        case 'rotate':
          return rotateDelta(selectionBounds, drag.from, point, 15);
        default:
          return null;
      }
    },
    [selectionBounds, tool],
  );

  const beginGizmoDrag = useCallback(
    (event: React.PointerEvent<HTMLDivElement>): boolean => {
      if (!selectionBounds || handles.length === 0) return false;
      const point = compPoint(event);
      if (!point) return false;
      const hit = hitGizmo(handles, point, zoom);
      if (!hit) return false;
      gizmoDrag.current = { handle: hit.id, from: point };
      // Suppress selection/pan handling for this gesture.
      dragRef.current = null;
      event.currentTarget.setPointerCapture(event.pointerId);
      return true;
    },
    [compPoint, handles, selectionBounds, zoom],
  );

  const zoomBy = useCallback((dir: 1 | -1): void => {
    setFitted(false);
    // The next step above or below the current zoom. The current zoom need not be a step: fit can
    // go below the smallest one, and zooming out from there stays put rather than jumping in.
    setZoom((current) => {
      const next = dir > 0 ? ZOOM_STEPS.find((z) => z > current + 1e-9) : [...ZOOM_STEPS].reverse().find((z) => z < current - 1e-9);
      return next ?? current;
    });
  }, []);

  /**
   * The keyboard alternative to drag-pan and the zoom buttons (R8.2; WCAG 2.2 SC 2.1.1, 2.5.7).
   *
   * On the focused view: arrows pan by 40 px (Shift: 160 px), and the view moves the way the arrow
   * points, as the 3D view's Shift+arrows do; `+` / `=` and `-` / `_` step the zoom; `0` fits. Only
   * when the view itself has focus, so keys meant for a control inside it are left alone.
   */
  const onWrapKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget || !composition) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const step = event.shiftKey ? 160 : 40;
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const move = moves[event.key];
    if (move) {
      setFitted(false);
      setPan((p) => ({ x: p.x + move[0], y: p.y + move[1] }));
    } else if (event.key === '+' || event.key === '=') {
      zoomBy(1);
    } else if (event.key === '-' || event.key === '_') {
      zoomBy(-1);
    } else if (event.key === '0') {
      setFitted(true);
    } else {
      return;
    }
    event.preventDefault();
  };

  // Pan with a pointer drag. Panning moves the artboard element only; the
  // rendered pixels are untouched, so it costs no GPU work.
  const dragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const movedRef = useRef(false);
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    setHoveredLayerId(null);
    // A gizmo handle takes precedence over panning: the user is grabbing
    // geometry, not the canvas.
    if (beginGizmoDrag(event)) return;
    dragRef.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y };
    movedRef.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (gizmoDrag.current) {
      const point = compPoint(event);
      const delta = point ? currentDelta(point) : null;
      setGizmoPreview(delta);
      return;
    }
    const drag = dragRef.current;
    if (!drag) {
      updateHover(event);
      const point = handles.length > 0 ? compPoint(event) : null;
      const handle = point ? hitGizmo(handles, point, zoom)?.id ?? null : null;
      setHoverHandle((current) => (current === handle ? current : handle));
      return;
    }
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    // A few pixels of slop separates a click from a pan, so selecting a layer
    // does not require holding perfectly still.
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) movedRef.current = true;
    setFitted(false);
    setPan({ x: drag.panX + dx, y: drag.panY + dy });
  };
  const endDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (gizmoDrag.current) {
      const delta = gizmoPreview;
      gizmoDrag.current = null;
      setGizmoPreview(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      // One commit per gesture. An unchanged delta commits nothing, so a click on
      // a handle does not fill the undo stack with no-ops.
      const moved =
        delta &&
        (delta.x !== 0 || delta.y !== 0 ||
          delta.scaleX !== 1 || delta.scaleY !== 1 ||
          delta.rotationDeg !== 0);
      if (moved) {
        const pivot = selectionBounds
          ? { x: (selectionBounds.minX + selectionBounds.maxX) / 2, y: (selectionBounds.minY + selectionBounds.maxY) / 2 }
          : undefined;
        onTransformCommit?.(pivot ? { ...delta, pivot } : delta);
      }
      return;
    }
    if (!dragRef.current) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!movedRef.current) selectAt(event);
  };

  const hoverNode = hoveredLayerId && hoveredLayerId !== selectedLayerId && evaluated
    ? nodeForLayer(evaluated, hoveredLayerId)
    : null;
  const hoverBounds = hoverNode ? nodeBounds(hoverNode) : null;
  const hoverPoints = hoverBounds
    ? hoverBounds.corners.map((c) => `${String(c.x)},${String(c.y)}`).join(' ')
    : null;

  const status = snapshot.status;
  /**
   * The frame the worker has finished drawing, published for anyone verifying a picture.
   *
   * `data-render-status="ready"` says the renderer is idle; it does **not** say which frame the
   * canvas holds, and a test that reads pixels while a frame is in flight reads the previous one.
   * That is exactly how `audio-layer.spec.ts` failed on a correct build under parallel load. With
   * this attribute a caller can wait for the frame it asked for and then read, instead of sampling
   * and hoping. Empty (`-1`) before the first frame lands.
   */
  const renderedFrame = snapshot.renderedFrame;
  const failed = status === 'unavailable' || status === 'error';
  const statusLabel = ((): string => {
    switch (status) {
      case 'idle': return 'Idle';
      case 'initialising': return 'Starting GPU…';
      case 'ready': return 'Ready';
      case 'rendering': return 'Rendering';
      case 'error': return 'Render error';
      case 'unavailable': return 'GPU unavailable';
      case 'disposed': return 'Stopped';
      default: return 'Idle';
    }
  })();

  return (
    <div className={styles['viewportRoot']} style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div className={styles['viewportToolbar']} role="toolbar" aria-label="Viewport controls">
        <IconButton label="Zoom out" onClick={() => { zoomBy(-1); }} disabled={!composition}><Icon.ZoomOut /></IconButton>
        <span className={styles['zoomLabel']} aria-live="polite">{Math.round(zoom * 100)}%</span>
        <IconButton label="Zoom in" onClick={() => { zoomBy(1); }} disabled={!composition}><Icon.ZoomIn /></IconButton>
        <IconButton label="Fit to view" pressed={fitted} onClick={() => { setFitted(true); }} disabled={!composition}><Icon.Fit /></IconButton>
        {/*
          Tool switcher. These change the active gizmo, and the gizmo in turn
          edits real project data through a command — so the control does what it
          says. Keys 1–4 also switch tools while the viewport has focus.
        */}
        <span className={styles['toolGroup']} role="group" aria-label="Transform tools">
          {TOOLS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={styles['toolButton']}
              data-tool={t.id}
              aria-pressed={tool === t.id}
              aria-label={`${t.label} tool`}
              title={`${t.label} (${String(t.key)})`}
              disabled={!composition}
              onClick={() => { dispatchTool({ type: 'setTool', tool: t.id }); }}
            >
              {t.glyph}
            </button>
          ))}
        </span>
        {composition && (
          <>
            <span className={styles['spacer']} />
            <span className={styles['zoomLabel']} style={{ minWidth: 0 }}>
              {composition.settings.width} × {composition.settings.height} · {composition.settings.durationFrames}f
            </span>
          </>
        )}
      </div>

      <div
        className={styles['viewportWrap']}
        ref={wrapRef}
        {...(composition
          ? {
              tabIndex: 0,
              role: 'group',
              'aria-label': 'Composition view. Arrow keys pan, Shift with the arrows pans further, plus and minus zoom, 0 fits.',
              onKeyDown: onWrapKeyDown,
            }
          : {})}
      >
        {!hasProject || !composition ? (
          <EmptyState
            title="No composition open"
            action={<Button variant="primary" onClick={onCreateProject}>Create a project</Button>}
          >
            Create a project or open one from the library to see its composition here.
          </EmptyState>
        ) : (
          <>
            <div
              className={styles['artboard']}
              data-testid="viewport-artboard"
              style={{
                width: cssW,
                height: cssH,
                transform: `translate(${String(pan.x)}px, ${String(pan.y)}px)`,
                /**
                 * Cursor feedback (R2 UX track): a handle shows what its drag does, a
                 * selectable layer shows a pointer, empty canvas shows the pan hand.
                 */
                cursor: gizmoDrag.current
                  ? HANDLE_CURSOR[gizmoDrag.current.handle] ?? 'grabbing'
                  : dragRef.current
                    ? 'grabbing'
                    : hoverHandle
                      ? HANDLE_CURSOR[hoverHandle] ?? 'pointer'
                      : hoveredLayerId
                        ? 'pointer'
                        : 'grab',
              }}
              onPointerDown={onPointerDown}
              onDoubleClick={enterAt}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerLeave={() => { setHoveredLayerId(null); setHoverHandle(null); }}
              onPointerCancel={endDrag}
              role="img"
              aria-label={`Composition ${composition.name}, ${String(composition.settings.width)} by ${String(composition.settings.height)}, frame ${String(frame)}`}
            >
              <canvas
                ref={canvasRef}
                className={styles['artboardCanvas']}
                width={bufferW}
                height={bufferH}
                style={{ width: cssW, height: cssH }}
                data-dpr={dpr}
                data-buffer={`${String(bufferW)}x${String(bufferH)}`}
                data-render-status={status}
                data-rendered-frame={renderedFrame ?? -1}
              />
              <div className={styles['safeArea']} aria-hidden="true" />
              {hoverPoints ? (
                <svg
                  className={styles['overlay']}
                  viewBox={`0 0 ${String(composition.settings.width)} ${String(composition.settings.height)}`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <polygon
                    className={styles['hoverOutline']}
                    points={hoverPoints}
                    data-testid="hover-outline"
                  />
                </svg>
              ) : null}
              {/*
                Gizmo overlay.

                Drawn in composition space like the selection outline, with handle
                sizes divided by zoom so they stay the same size on screen. During
                a drag a ghost outline shows the pending result — a preview, never
                a document write, so abandoning the gesture leaves no trace.
              */}
              {handles.length > 0 && (
                <svg
                  className={styles['overlay']}
                  viewBox={`0 0 ${String(composition.settings.width)} ${String(composition.settings.height)}`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                  data-testid="gizmo-overlay"
                  data-tool={tool}
                >
                  {gizmoPreview && selectionBounds && (
                    /*
                     * The ghost is the selection's own (possibly rotated) outline with the
                     * pending delta applied about its centre — exactly what release commits
                     * (`applyDeltaAboutPivot`). It used to be an axis-aligned rect scaled
                     * from the top-left, which disagreed with the commit for scale and rotate.
                     */
                    <polygon
                      className={styles['gizmoGhost']}
                      points={ghostCorners(selectionBounds, gizmoPreview).map((c) => `${String(c.x)},${String(c.y)}`).join(' ')}
                      data-testid="gizmo-ghost"
                    />
                  )}
                  {handles.filter((h) => h.kind !== 'move').map((h) => (
                    <rect
                      key={h.id}
                      className={styles['gizmoHandle']}
                      data-handle={h.id}
                      x={h.x - 5 / zoom}
                      y={h.y - 5 / zoom}
                      width={10 / zoom}
                      height={10 / zoom}
                    />
                  ))}
                  {handles.filter((h) => h.kind === 'move').map((h) => (
                    <circle
                      key={h.id}
                      className={styles['gizmoMove']}
                      data-handle={h.id}
                      cx={h.x}
                      cy={h.y}
                      r={(h.id === 'move' ? 9 : 5) / zoom}
                    />
                  ))}
                </svg>
              )}
              <SelectionOverlay
                bounds={selectionBounds}
                width={composition.settings.width}
                height={composition.settings.height}
                label={selectionNode ? (composition.layers.find((l) => l.id === selectedLayerId)?.name ?? null) : null}
                kind={selectionNode ? nodeKindLabel(selectionNode) : null}
                zoom={zoom}
              />
            </div>

            <p className={styles['caption']} data-testid="viewport-caption">
              <span className={styles['captionDot']} data-status={status} aria-hidden="true" />
              {failed
                ? `${snapshot.error?.message ?? 'The renderer could not draw this frame.'} Rendering requires WebGPU. No rendering fallback is shipped. Use a WebGPU-capable browser with graphics acceleration enabled, then reload; project editing and packaging remain available.`
                : `GPU preview · frame ${String(frame)} · ${statusLabel}`}
              {snapshot.compileMs > 0 && ` · compile ${snapshot.compileMs.toFixed(1)}ms`}
            </p>

            {/*
              A layer that was deliberately not drawn is **named here**, next to the picture it is
              missing from.

              This is the composition-viewport half of the silent-omission defect. Before the
              correction, `PreviewLoop` evaluated the frame, discarded its `skipped` list, and
              compiled a plan with no 3D pass; a composition containing a 3D layer previewed as a
              blank composition with a caption reading `GPU preview` and no hint that anything was
              missing. The same composition exported a file containing only its background, also
              reporting success.
            */}
            {skipText !== null && (
              <p className={styles['skipNotice']} role="status" data-testid="viewport-skipped-layers">
                {skipText}
              </p>
            )}
          </>
        )}

        {/*
          An empty composition now says what to do about it, and offers it.

          The audit (§3.10) found two empty states stacked: an artboard that was correctly blank, and
          a sentence beside it that was neither an action nor readable. Correcting the placement was
          only half of the fix the audit asked for — "give it an action rather than a sentence". This
          is a real control that calls the same create the Layers panel's menu does, so the first
          layer can be reached from the surface that is empty.

          It is deliberately *inside* the viewport wrap and above the caption, not drawn over the
          artboard: a decorative overlay on the frame would teach a user that dimmed text over the
          canvas is normal, which is exactly what the audit objected to.
        */}
        {hasProject && composition && composition.layers.length === 0 && (
          <div className={styles['emptyComposition']} data-testid="viewport-empty-composition">
            <p className={styles['emptyCompositionTitle']}>This composition is empty</p>
            <p className={styles['emptyCompositionBody']}>
              Add a layer to start drawing, or open the sample project to see what a finished
              composition looks like.
            </p>
            <div className={styles['emptyCompositionActions']}>
              {onAddFirstLayer ? (
                <Button variant="primary" onClick={onAddFirstLayer}>Add a layer</Button>
              ) : null}
              {onOpenSample ? (
                <Button variant="ghost" onClick={onOpenSample}>Open the sample project</Button>
              ) : null}
            </div>
          </div>
        )}

        {degradedReasons.length > 0 && (
          <div className={styles['noticeBar']} role="status">
            <Icon.Warning />
            <span>{degradedReasons[0]}</span>
          </div>
        )}
      </div>
    </div>
  );
}
