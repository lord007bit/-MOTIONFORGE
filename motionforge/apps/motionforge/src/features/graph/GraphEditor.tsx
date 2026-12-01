/**
 * Animation graph editor.
 *
 * **Another view of the same tracks.** Curves are drawn from
 * `composition.tracks`; keys and handles are read from the canonical document
 * and every edit goes through `animCommands`. There is no second keyframe
 * representation and no independent curve evaluator — the curve is sampled with
 * `@mf/anim`'s `sampleKeys`, the identical function the renderer uses. That is
 * what makes "the graph and the timeline agree at every frame" true by
 * construction rather than by comparison.
 *
 * ## Axes
 *
 * Frame on X (the shared playhead axis), property value on Y. Pan and zoom are
 * independent per axis, held in the coordination layer with the rest of the
 * navigation state.
 *
 * ## R4.7
 *
 * - **Value / Speed views.** Speed is the curve's rate of change in units per second, sampled from
 *   the same `sampleKeys` (a centred difference over one frame), so it cannot disagree with the
 *   value curve. Keys are shown on the speed curve but are edited in the value view.
 * - **Easing presets** for the selected keys (`keyCommands.applyEasing`), also F9 for ease in-out.
 * - **Frame selected keys** (F): zoom and pan so the selection — or every key — fills the view.
 * - Numeric key and handle entry: "Key properties" (`KeyframeControls`).
 */
import { memo, useCallback, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { Composition, DocumentKeyframe, ProjectDocument } from '@mf/doc';
import { sampleKeys, type Keyframe } from '@mf/anim';
import { useCoordination, useDispatch, useCoordinationStore } from '../../app/coordination/store.js';
import { keyId, selectedKeyIds } from '../../app/coordination/selectors.js';
import { animCommands, keyCollisionMessage, keyMoveCollisions } from '../../commands/animCommands.js';
import { EASING_PRESETS, presetOfSegment } from '@mf/anim';
import { keyCommands, parseKeyId, type KeyRef } from '../../commands/keyCommands.js';
import styles from './Graph.module.css';
import { KeyframeControls } from './KeyframeControls.js';

export interface GraphEditorProps {
  readonly composition: Composition | null;
  readonly onCommand: (label: string, fn: (doc: ProjectDocument) => ProjectDocument) => void;
  /** Shows a status notice — used when a key move is refused because it would land on a key. */
  readonly onNotice?: (message: string) => void;
  /**
   * Key the selected layer's position at the playhead.
   *
   * The empty state used to be a sentence telling the user to go and find a control in another
   * panel. An empty state that explains the next action *and offers it* is the brief's requirement,
   * and this is the smallest honest version: it keys X and Y together, which is what a first curve
   * needs, and it goes through `animCommands.setKey` like every other keying path.
   */
  readonly onKeyPosition?: (() => void) | undefined;
  /** The project, to probe edits that can be refused (easing a locked layer's keys). */
  readonly document?: ProjectDocument | null;
}

type GraphView = 'value' | 'speed';

/** Distinct hues per property so six curves are separable at a glance. */
const CURVE_COLOR: Record<string, string> = {
  'transform.x': 'var(--mf-curve-x)',
  'transform.y': 'var(--mf-curve-y)',
  'transform.scaleX': 'var(--mf-curve-scale-x)',
  'transform.scaleY': 'var(--mf-curve-scale-y)',
  'transform.rotationDeg': 'var(--mf-curve-rotation)',
  'transform.opacity': 'var(--mf-curve-opacity)',
};

const PAD_L = 44;
const PAD_R = 12;
const PAD_T = 12;
const PAD_B = 20;

interface ViewBox {
  readonly frameMin: number;
  readonly frameMax: number;
  readonly valueMin: number;
  readonly valueMax: number;
  readonly w: number;
  readonly h: number;
}

/**
 * Memoised: the app shell re-renders on every playhead step, and the graph has nothing that moves
 * with the playhead except `GraphPlayhead` / `PlayheadFrame`, which subscribe themselves.
 */
export const GraphEditor = memo(GraphEditorImpl);

function GraphEditorImpl({ composition, onCommand, onKeyPosition, onNotice, document }: GraphEditorProps) {
  const dispatch = useDispatch();
  const store = useCoordinationStore();
  const selectedIds = useCoordination(selectedKeyIds);
  const activeLayer = useCoordination((s) => s.selection.anchor?.layerId ?? s.selection.layerIds[0] ?? null);
  // The playhead is read where it is drawn (`PlayheadFrame`, `GraphPlayhead`) and imperatively in
  // handlers, so a playhead step does not re-render the whole graph (R4 200-layer measurement).
  const coordinationStore = useCoordinationStore();
  const playheadNow = (): number => coordinationStore.getState().playhead;
  const pan = useCoordination((s) => s.graphPan);
  const zoom = useCoordination((s) => s.graphZoom);

  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [view, setView] = useState<GraphView>('value');
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<{ kind: 'key' | 'handle'; id: string; frame: number; property: string; layerId: string; which?: 'in' | 'out'; startHandle?: { frame: number; value: number } } | null>(null);

  const width = 960;
  // The viewBox is a fixed coordinate space; the element scales to its box via
  // preserveAspectRatio="none". 200 keeps the plot area tall enough for five
  // value ticks without the axis labels crowding.
  const height = 200;

  /** Tracks shown: the selected layer's animated properties (or all if none). */
  const tracks = useMemo(() => {
    if (!composition) return [];
    const withKeys = composition.tracks.filter((t) => t.keys.length > 0);
    const scoped = activeLayer ? withKeys.filter((t) => t.layerId === activeLayer) : withKeys;
    return scoped.length > 0 ? scoped : withKeys;
  }, [composition, activeLayer]);

  const fps = composition ? composition.settings.fpsNumerator / composition.settings.fpsDenominator : 30;
  /** Rate of change at `frame`, units per second: a centred difference of the sampled curve. */
  const speedAt = useCallback((keys: readonly Keyframe[], frame: number): number | null => {
    const a = sampleKeys(keys, frame - 0.5);
    const b = sampleKeys(keys, frame + 0.5);
    return a === null || b === null ? null : (b - a) * fps;
  }, [fps]);

  /** Value range across the visible tracks, padded so curves are not clipped. */
  const range = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    if (view === 'speed') {
      const last = composition?.settings.durationFrames ?? 0;
      for (const t of tracks) {
        for (let f = 0; f <= last; f += 1) {
          const v = speedAt(t.keys as readonly Keyframe[], f);
          if (v === null) continue;
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { lo: -1, hi: 1 };
      if (hi - lo < 1e-6) { lo -= 1; hi += 1; }
      const pad = (hi - lo) * 0.12;
      return { lo: lo - pad, hi: hi + pad };
    }
    for (const t of tracks) {
      for (const k of t.keys) {
        if (k.value < lo) lo = k.value;
        if (k.value > hi) hi = k.value;
        if (k.inHandle) { lo = Math.min(lo, k.inHandle.value); hi = Math.max(hi, k.inHandle.value); }
        if (k.outHandle) { lo = Math.min(lo, k.outHandle.value); hi = Math.max(hi, k.outHandle.value); }
      }
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { lo: 0, hi: 1 };
    if (hi - lo < 1e-6) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.12;
    return { lo: lo - pad, hi: hi + pad };
  }, [tracks, view, speedAt, composition]);

  const duration = Math.max(1, composition?.settings.durationFrames ?? 300);

  const box: ViewBox = useMemo(() => {
    const span = duration / zoom.x;
    const frameMin = pan.x;
    const frameMax = pan.x + span;
    const vSpan = (range.hi - range.lo) / zoom.y;
    const centre = (range.lo + range.hi) / 2 + pan.y;
    return {
      frameMin,
      frameMax,
      valueMin: centre - vSpan / 2,
      valueMax: centre + vSpan / 2,
      w: width,
      h: height,
    };
  }, [duration, zoom.x, zoom.y, pan.x, pan.y, range.lo, range.hi]);

  const xFor = useCallback(
    (frame: number): number => PAD_L + ((frame - box.frameMin) / (box.frameMax - box.frameMin)) * (width - PAD_L - PAD_R),
    [box, width],
  );
  const yFor = useCallback(
    (value: number): number => PAD_T + (1 - (value - box.valueMin) / (box.valueMax - box.valueMin)) * (height - PAD_T - PAD_B),
    [box, height],
  );
  /**
   * Each curve's polyline, sampled once per visible frame. Memoised on what it depends on — the
   * tracks, the view box, the plot size and the view — and **not** the playhead: R4's 200-layer
   * measurement found the graph re-sampling every curve on every playhead step (600 curves × 300
   * frames ≈ 125 ms a step), the largest single cost of scrubbing a heavy project.
   */
  const curvePoints = useMemo(() => {
    const out = new Map<(typeof tracks)[number], string>();
    const framesOut = Math.max(1, Math.ceil(box.frameMax - box.frameMin));
    for (const track of tracks) {
      const keys = track.keys as readonly Keyframe[];
      const pts: string[] = [];
      for (let i = 0; i <= framesOut; i += 1) {
        const frame = box.frameMin + i;
        // Sampled with the SAME function the renderer uses — the graph cannot
        // disagree with the evaluated output because it is not a second model.
        const v = view === 'speed' ? speedAt(keys, frame) : sampleKeys(keys, frame);
        if (v === null) continue;
        pts.push(`${xFor(frame).toFixed(2)},${yFor(v).toFixed(2)}`);
      }
      out.set(track, pts.join(' '));
    }
    return out;
  }, [tracks, box, view, speedAt, xFor, yFor]);

  const frameFor = useCallback(
    (px: number): number => box.frameMin + ((px - PAD_L) / (width - PAD_L - PAD_R)) * (box.frameMax - box.frameMin),
    [box, width],
  );
  const valueFor = useCallback(
    (py: number): number => box.valueMin + (1 - (py - PAD_T) / (height - PAD_T - PAD_B)) * (box.valueMax - box.valueMin),
    [box, height],
  );

  /** Local pointer coordinates in SVG space. */
  const localPoint = (event: ReactPointerEvent<SVGSVGElement | SVGElement>): { x: number; y: number } => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * width,
      y: ((event.clientY - rect.top) / rect.height) * height,
    };
  };

  // --- pan ---------------------------------------------------------------
  const panning = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const onBackgroundPointerDown = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (event.button !== 0) return;
    dispatch({ type: 'setFocus', surface: 'graph' });
    panning.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onBackgroundPointerMove = (event: ReactPointerEvent<SVGSVGElement>): void => {
    const pan0 = panning.current;
    if (!pan0) return;
    const framePerPx = (box.frameMax - box.frameMin) / (width - PAD_L - PAD_R);
    const valuePerPx = (box.valueMax - box.valueMin) / (height - PAD_T - PAD_B);
    dispatch({
      type: 'setGraphPan',
      x: pan0.panX - (event.clientX - pan0.x) * framePerPx,
      y: pan0.panY + (event.clientY - pan0.y) * valuePerPx,
    });
  };
  const onWheel = (event: React.WheelEvent<SVGSVGElement>): void => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
    dispatch({ type: 'setGraphZoom', x: zoom.x * factor, y: zoom.y * factor });
  };

  // --- key drag ----------------------------------------------------------
  const startKeyDrag = (
    event: ReactPointerEvent,
    layerId: string,
    property: string,
    key: DocumentKeyframe,
  ): void => {
    event.stopPropagation();
    dispatch({ type: 'setFocus', surface: 'graph' });
    const additive = event.shiftKey || event.metaKey || event.ctrlKey;
    dispatch({ type: 'selectKey', layerId, property, frame: key.frame, additive });
    if (additive) return;
    dragRef.current = { kind: 'key', id: keyId({ layerId, property, frame: key.frame }), frame: key.frame, property, layerId };
    dispatch({
      type: 'beginDrag',
      drag: {
        kind: 'keyframes',
        origin: { x: event.clientX, y: event.clientY },
        startFrame: playheadNow(),
        delta: { frames: 0, x: 0, y: 0 },
        moved: false,
      },
    });
    (event.target as Element).setPointerCapture?.(event.pointerId);
  };

  const startHandleDrag = (
    event: ReactPointerEvent,
    layerId: string,
    property: string,
    key: DocumentKeyframe,
    which: 'in' | 'out',
    handle: { frame: number; value: number },
  ): void => {
    event.stopPropagation();
    dispatch({ type: 'setFocus', surface: 'graph' });
    dragRef.current = { kind: 'handle', id: keyId({ layerId, property, frame: key.frame }), frame: key.frame, property, layerId, which, startHandle: handle };
    dispatch({
      type: 'beginDrag',
      drag: {
        kind: 'handle',
        origin: { x: event.clientX, y: event.clientY },
        startFrame: playheadNow(),
        delta: { frames: 0, x: 0, y: 0 },
        moved: false,
      },
    });
    (event.target as Element).setPointerCapture?.(event.pointerId);
  };

  /**
   * Track the drag delta. The document is deliberately NOT touched here: a drag
   * that wrote on every pointer move would create one undo entry per pixel. The
   * transient delta lives in the coordination layer and is committed once, on
   * release.
   */
  const onDragMove = (event: ReactPointerEvent<SVGSVGElement>): void => {
    const drag = dragRef.current;
    if (!drag) return;
    const pt = localPoint(event);
    const frame = Math.round(frameFor(pt.x));
    dispatch({ type: 'dragTo', x: event.clientX, y: event.clientY, frames: frame - drag.frame });
  };

  const endDrag = (event: ReactPointerEvent<SVGSVGElement>): void => {
    panning.current = null;
    const drag = dragRef.current;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!drag) return;

    const state = store.getState();
    const delta = state.drag?.delta.frames ?? 0;
    dispatch({ type: 'endDrag' });
    if (!composition) return;

    if (drag.kind === 'key') {
      if (delta === 0) return;
      const { layerId, property, frame } = drag;
      const selectedFrames = [...store.getState().selection.keys]
        .filter((k) => k.layerId === layerId && k.property === property)
        .map((k) => k.frame);
      const frames = selectedFrames.includes(frame) ? selectedFrames : [frame];
      const collisions = keyMoveCollisions(composition, layerId, property, frames, delta);
      if (collisions.length > 0) {
        onNotice?.(keyCollisionMessage(collisions));
        return;
      }
      onCommand(`Move ${String(frames.length)} key${frames.length === 1 ? '' : 's'}`, (doc) =>
        animCommands.moveKeys(doc, layerId, property, frames, delta),
      );
      return;
    }

    if (drag.kind === 'handle' && drag.which && drag.startHandle) {
      const pt = localPoint(event);
      const handle = { frame: Math.round(frameFor(pt.x)), value: valueFor(pt.y) };
      if (handle.frame === drag.startHandle.frame && Math.abs(handle.value - drag.startHandle.value) < 1e-9) return;
      const { layerId, property, frame, which } = drag;
      onCommand(`Move ${which} handle`, (doc) => animCommands.setHandle(doc, layerId, property, frame, which, handle));
    }
  };

  if (!composition) {
    return <div className={styles.graph}><p className={styles.empty}>No composition open.</p></div>;
  }

  /**
   * Delete/Backspace deletes the selected keys, from the graph exactly as from
   * the timeline.
   *
   * Both surfaces read the one coordination selection, so this is not a second
   * delete path with its own rules — it is the same rule reached from a different
   * place. Editable targets are excluded for the same reason as in the timeline.
   */
  const onGraphKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    if (plain && event.key.toLowerCase() === 'f') { event.preventDefault(); event.stopPropagation(); frameSelection(); return; }
    if (plain && event.key === 'F9') { event.preventDefault(); event.stopPropagation(); applyEasing('ease-in-out'); return; }
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    const selected = [...selectedIds];
    if (selected.length === 0) return;
    const parsed = selected
      .map((id) => {
        const [layerId, property, frame] = id.split('::');
        return layerId && property && frame !== undefined
          ? { layerId, property, frame: Number(frame) }
          : null;
      })
      .filter((k): k is { layerId: string; property: string; frame: number } => k !== null);
    if (parsed.length === 0) return;
    event.preventDefault();
    onCommand(
      `Delete ${String(parsed.length)} key${parsed.length === 1 ? '' : 's'}`,
      (doc) => parsed.reduce((acc, k) => animCommands.removeKey(acc, k.layerId, k.property, k.frame), doc),
    );
    dispatch({ type: 'clearKeySelection' });
  };

  const selectedRefs = (): KeyRef[] => [...selectedIds].map(parseKeyId).filter((k): k is KeyRef => k !== null);

  /** Apply an easing preset to the selected keys' segments, as one undo entry. */
  const applyEasing = (presetId: string): void => {
    const refs = selectedRefs();
    if (refs.length === 0) { onNotice?.('Select keys to ease first.'); return; }
    const compId = composition.id as string;
    if (document) {
      const probe = keyCommands.applyEasing(document, compId, refs, presetId);
      if (!probe) return;
      if ('refused' in probe) { onNotice?.(probe.refused); return; }
      onCommand(probe.label, (doc) => {
        const r = keyCommands.applyEasing(doc, compId, refs, presetId);
        return r && 'doc' in r ? r.doc : doc;
      });
    }
  };

  /**
   * Zoom and pan so the selected keys (or every key shown) fill the plot. The segments touching a
   * selected key are framed too, sampled per frame so an overshoot is not cut off: framing one
   * key right after easing it shows the eased segment, not ten frames around a dot.
   */
  const frameSelection = (): void => {
    const valueAt = (keys: readonly Keyframe[], f: number): number =>
      (view === 'speed' ? speedAt(keys, f) : sampleKeys(keys, f)) ?? 0;
    const chosen: { frame: number; value: number }[] = [];
    for (const t of tracks) {
      const keys = t.keys as readonly Keyframe[];
      keys.forEach((k, i) => {
        if (selectedIds.size > 0 && !selectedIds.has(`${t.layerId}::${t.property}::${String(k.frame)}`)) return;
        const from = keys[i - 1]?.frame ?? k.frame;
        const to = keys[i + 1]?.frame ?? k.frame;
        for (let f = from; f <= to; f += 1) chosen.push({ frame: f, value: valueAt(keys, f) });
        chosen.push({ frame: k.frame, value: valueAt(keys, k.frame) });
      });
    }
    if (chosen.length === 0) return;
    let f0 = Infinity;
    let f1 = -Infinity;
    let v0 = Infinity;
    let v1 = -Infinity;
    for (const c of chosen) {
      if (c.frame < f0) f0 = c.frame;
      if (c.frame > f1) f1 = c.frame;
      if (c.value < v0) v0 = c.value;
      if (c.value > v1) v1 = c.value;
    }
    if (f1 - f0 < 10) { const mid = (f0 + f1) / 2; f0 = mid - 5; f1 = mid + 5; }
    const fPad = (f1 - f0) * 0.08;
    const full = range.hi - range.lo;
    if (v1 - v0 < full * 0.02) { const mid = (v0 + v1) / 2; v0 = mid - full * 0.05; v1 = mid + full * 0.05; }
    const vSpan = (v1 - v0) * 1.24;
    dispatch({ type: 'setGraphZoom', x: duration / (f1 - f0 + 2 * fPad), y: full / vSpan });
    dispatch({ type: 'setGraphPan', x: f0 - fPad, y: (v0 + v1) / 2 - (range.lo + range.hi) / 2 });
  };

  /** The easing the selected keys share, for the picker's displayed value ('' when mixed or none). */
  const sharedEasing = (() => {
    const ids = new Set<string | null>();
    for (const t of tracks) {
      t.keys.forEach((k, i) => {
        if (!selectedIds.has(`${t.layerId}::${t.property}::${String(k.frame)}`)) return;
        const next = t.keys[i + 1];
        if (next) ids.add(presetOfSegment(k as Keyframe, next as Keyframe));
      });
    }
    return ids.size === 1 ? ([...ids][0] ?? '') : '';
  })();

  if (tracks.length === 0) {
    return (
      <div className={styles.graph} data-testid="graph-editor">
        <div className={styles.header}>
          <h2 className={styles.title}>Graph</h2>
        </div>
        <div className={styles.empty} data-testid="graph-empty">
          <p>
            {activeLayer
              ? 'No animation on this layer yet. A curve needs at least two keys.'
              : 'No animation yet. Select a layer, then key its position to draw a curve.'}
          </p>
          {activeLayer && onKeyPosition ? (
            <button type="button" className={styles.fitButton} onClick={onKeyPosition}>
              Key position at frame <PlayheadFrame />
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  const frameTicks = niceTicks(box.frameMin, box.frameMax, 8);
  const valueTicks = niceTicks(box.valueMin, box.valueMax, 5);

  return (
    <div className={styles.graph} data-testid="graph-editor" onKeyDown={onGraphKeyDown}>
      <div className={styles.header}>
        <h2 className={styles.title}>Graph</h2>
        <span className={styles.subtitle}>
          {String(tracks.length)} curve{tracks.length === 1 ? '' : 's'} · frame <PlayheadFrame />
        </span>
        <div className={styles.headerTools}>
          <div className={styles.viewToggle} role="group" aria-label="Graph shows">
            {(['value', 'speed'] as const).map((v) => (
              <button
                key={v}
                type="button"
                className={styles.viewButton}
                aria-pressed={view === v}
                title={v === 'value' ? 'Value graph: the property over time' : 'Speed graph: how fast it changes, in units per second'}
                onClick={() => {
                  if (v === view) return;
                  setView(v);
                  // Value and speed have different units: keep the time axis, reset the vertical one.
                  dispatch({ type: 'setGraphPan', x: pan.x, y: 0 });
                  dispatch({ type: 'setGraphZoom', x: zoom.x, y: 1 });
                }}
              >
                {v === 'value' ? 'Value' : 'Speed'}
              </button>
            ))}
          </div>
          <select
            className={styles.easingSelect}
            aria-label="Easing for selected keys"
            title="Apply an easing to the segments leaving the selected keys (F9: ease in and out)"
            value={sharedEasing}
            disabled={selectedIds.size === 0}
            onChange={(e) => { if (e.currentTarget.value) applyEasing(e.currentTarget.value); }}
            data-testid="graph-easing"
          >
            <option value="" disabled>{selectedIds.size === 0 ? 'Easing: select keys' : 'Easing…'}</option>
            {EASING_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
          <button
            type="button"
            className={styles.fitButton}
            aria-keyshortcuts="F"
            title="Zoom to the selected keys, or to every key when none is selected (F)"
            onClick={frameSelection}
          >
            Frame selected
          </button>
          <button
            type="button"
            className={styles.fitButton}
            onClick={() => {
              dispatch({ type: 'setGraphPan', x: 0, y: 0 });
              dispatch({ type: 'setGraphZoom', x: 1, y: 1 });
            }}
          >
            Fit
          </button>
        </div>
      </div>

      <KeyframeControls composition={composition} onCommand={onCommand} />
      <svg
        ref={svgRef}
        className={styles.canvas}
        viewBox={`0 0 ${String(width)} ${String(height)}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={view === 'speed' ? 'Speed graph' : 'Animation graph'}
        data-view={view}
        onPointerDown={onBackgroundPointerDown}
        onPointerMove={(e) => { onBackgroundPointerMove(e); onDragMove(e); }}
        onPointerUp={endDrag}
        onWheel={onWheel}
        data-testid="graph-svg"
      >
        {/* grid */}
        {frameTicks.map((t) => (
          <g key={`f${String(t)}`}>
            <line className={styles.gridLine} x1={xFor(t)} y1={PAD_T} x2={xFor(t)} y2={height - PAD_B} />
            <text className={styles.axisLabel} x={xFor(t)} y={height - 6} textAnchor="middle">{String(t)}</text>
          </g>
        ))}
        {valueTicks.map((t) => (
          <g key={`v${String(t)}`}>
            <line className={styles.gridLine} x1={PAD_L} y1={yFor(t)} x2={width - PAD_R} y2={yFor(t)} />
            <text className={styles.axisLabel} x={PAD_L - 6} y={yFor(t) + 3} textAnchor="end">{formatTick(t)}</text>
          </g>
        ))}

        {/* playhead */}
        <GraphPlayhead xFor={xFor} bottom={height - PAD_B} />

        {/* curves */}
        {tracks.map((track) => {
          const color = CURVE_COLOR[track.property] ?? 'var(--mf-text-secondary)';
          const keys = track.keys as readonly Keyframe[];
          return (
            <g key={`${track.layerId}:${track.property}`}>
              <polyline className={styles.curve} points={curvePoints.get(track) ?? ''} style={{ stroke: color }} data-testid="graph-curve" />
              {view === 'speed' && track.keys.map((k) => (
                <circle
                  key={k.frame}
                  className={styles.speedKey}
                  cx={xFor(k.frame)}
                  cy={yFor(speedAt(keys, k.frame) ?? 0)}
                  r={2.5}
                  style={{ fill: color }}
                  data-testid="graph-speed-key"
                />
              ))}
              {view === 'value' && track.keys.map((k) => {
                const id = `${track.layerId}::${track.property}::${String(k.frame)}`;
                const isSel = selectedIds.has(id);
                return (
                  <g key={id}>
                    {/* tangent handles for bezier keys */}
                    {k.outHandle && (
                      <>
                        <line
                          className={styles.handleArm}
                          x1={xFor(k.frame)} y1={yFor(k.value)}
                          x2={xFor(k.outHandle.frame)} y2={yFor(k.outHandle.value)}
                          style={{ stroke: color }}
                        />
                        <circle
                          className={styles.handleKnob}
                          cx={xFor(k.outHandle.frame)} cy={yFor(k.outHandle.value)} r={3}
                          style={{ stroke: color }}
                          data-testid="graph-handle"
                          onPointerDown={(e) => startHandleDrag(e, track.layerId, track.property, k, 'out', k.outHandle!)}
                        />
                      </>
                    )}
                    {k.inHandle && (
                      <>
                        <line
                          className={styles.handleArm}
                          x1={xFor(k.frame)} y1={yFor(k.value)}
                          x2={xFor(k.inHandle.frame)} y2={yFor(k.inHandle.value)}
                          style={{ stroke: color }}
                        />
                        <circle
                          className={styles.handleKnob}
                          cx={xFor(k.inHandle.frame)} cy={yFor(k.inHandle.value)} r={3}
                          style={{ stroke: color }}
                          data-testid="graph-handle"
                          onPointerDown={(e) => startHandleDrag(e, track.layerId, track.property, k, 'in', k.inHandle!)}
                        />
                      </>
                    )}
                    <rect
                      className={styles.graphKey}
                      x={xFor(k.frame) - 3.5}
                      y={yFor(k.value) - 3.5}
                      width={7}
                      height={7}
                      data-selected={isSel}
                      data-testid="graph-key"
                      data-key-id={id}
                      style={{ stroke: color }}
                      onPointerDown={(e) => startKeyDrag(e, track.layerId, track.property, k)}
                      onPointerEnter={() => { setHoveredKey(id); }}
                      onPointerLeave={() => { setHoveredKey(null); }}
                    />
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>

      <footer className={styles.legend}>
        {tracks.map((t) => (
          <span key={`${t.layerId}:${t.property}`} className={styles.legendItem}>
            <span className={styles.swatch} style={{ background: CURVE_COLOR[t.property] ?? 'var(--mf-text-secondary)' }} />
            {t.property.replace('transform.', '')}
          </span>
        ))}
        {hoveredKey && <span className={styles.hoverReadout}>{hoveredKey.split('::').slice(1).join(' · ')}</span>}
      </footer>
    </div>
  );
}

/** Ticks at a 1/2/5 × 10^n interval covering the range. */
function niceTicks(min: number, max: number, count: number): number[] {
  const span = max - min;
  if (!(span > 0)) return [min];
  const rough = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const first = Math.ceil(min / step) * step;
  const out: number[] = [];
  for (let v = first; v <= max; v += step) out.push(Number(v.toFixed(6)));
  return out;
}

const formatTick = (v: number): string => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Number(v.toFixed(2))));

/** The current frame as text; subscribes on its own so its parent need not. */
function PlayheadFrame() {
  return <>{String(useCoordination((s) => s.playhead))}</>;
}

/** The playhead line and head in the plot; the only part of the graph that moves with it. */
function GraphPlayhead({ xFor, bottom }: { readonly xFor: (frame: number) => number; readonly bottom: number }) {
  const x = xFor(useCoordination((s) => s.playhead));
  return (
    <>
      <line className={styles.playhead} x1={x} y1={0} x2={x} y2={bottom} />
      <polygon className={styles.playheadHead} points={`${String(x - 4)},0 ${String(x + 4)},0 ${String(x)},6`} />
    </>
  );
}
