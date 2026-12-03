/**
 * Timeline editor.
 *
 * A real timeline: tracks bound to stable `(layerId, property)` paths, keyframes
 * read from the canonical document, and every edit issued as a command.
 *
 * ## What this component does NOT own
 *
 * - **No keyframe data.** Keys are read from `composition.tracks` and drawn.
 * - **No playhead.** The playhead lives in the coordination layer; this panel
 *   dispatches `setPlayhead`. Neither this component nor the graph editor holds a
 *   frame number of its own.
 * - **No selection.** Selection is in the coordination layer; rows and keys ask
 *   the derived selectors whether they are selected.
 *
 * ## Snapping
 *
 * Snap thresholds are a **proposal** (`SNAP_PX`), documented as such, and
 * configurable. They snap in *screen pixels*, not frames, so the feel is the same
 * at every zoom level — snapping in frames would make the timeline feel sticky
 * when zoomed in and useless when zoomed out.
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { Composition, Layer, ProjectDocument } from '@mf/doc';
import { formatTimecode, rational } from '@mf/anim';
import { timelineTrackLabel } from '../../commands/layerProperties.js';
import { useCoordination, useCoordinationStore, useDispatch } from '../../app/coordination/store.js';
import { layerSpan, layerTimeCommands, type TimeEdit } from '../../commands/layerTimeCommands.js';
import { LayerBar } from './LayerBar.js';
import { keyCommands, keyIdOf, parseKeyId, timelineTracks, type KeyClipboard, type KeyRef } from '../../commands/keyCommands.js';
import { activeLayerId, timelineSelection } from '../../app/coordination/selectors.js';
import { useTransport } from './useTransport.js';
import { MarkerStrip } from './MarkerStrip.js';
import { TransportIcon } from './TransportIcons.js';
import { adjacentMarkerFrame, transportCommands, type TransportEdit } from '../../commands/transportCommands.js';
import {
  clampScroll,
  followPlayhead,
  scrollbarThumb,
  scrollForThumb,
  tickFrames,
  visibleFrameCount,
  wheelAction,
  zoomAbout,
  zoomToFit,
} from './timeline-viewport.js';
import styles from './Timeline.module.css';

/**
 * Snap threshold in screen pixels.
 *
 * PROPOSAL, not a measured constant: 6px is the conventional drag-snap distance
 * in desktop editors and is comfortably larger than a pointer jitter while
 * remaining smaller than a keyframe marker (9px). It is configurable through the
 * `snapPx` prop so a future preference can change it without touching the
 * snapping logic.
 */
export const SNAP_PX = 6;

export interface TimelineEditorProps {
  /** Kept for future property reads; all edits go through `onCommand`. */
  readonly document: ProjectDocument | null;
  readonly composition: Composition | null;
  readonly onCommand: (label: string, fn: (doc: ProjectDocument) => ProjectDocument) => void;
  readonly snapPx?: number;
  /** Shows a status notice — used when a key move is refused because it would land on a key. */
  readonly onNotice?: (message: string, level?: 'info' | 'warning') => void;
}

const ROW_H = 24;
/** Ruler height in CSS pixels; must match `.ruler` in Timeline.module.css. */
const RULER_H = 24;
/** The work area / marker strip under the ruler (R4.5); a wheel over it zooms, as over the ruler. */
const STRIP_H = 18;
const TRACK_HEADER_W = 168;


export function TimelineEditor({ document, composition, onCommand, snapPx = SNAP_PX, onNotice }: TimelineEditorProps) {
  const dispatch = useDispatch();
  /**
   * Label of a property row, from the property registry (R4.1) through the document, so a graph
   * parameter is named by its node and parameter rather than its path (R5.5).
   */
  const trackLabel = (layer: Layer, property: string): string =>
    document ? timelineTrackLabel(document, layer, property) : property;
  /** Live offset of the keys being dragged, so the whole selection moves under the pointer. */
  const dragFrames = useCoordination((s) => (s.drag?.kind === 'keyframes' ? s.drag.delta.frames : 0));
  /** Copied keys (R4.6). App state like the layer clipboard: keys mean nothing to other programs. */
  const [keyClipboard, setKeyClipboard] = useState<KeyClipboard | null>(null);
  const { keyIds } = useCoordination(timelineSelection);
  const activeLayer = useCoordination(activeLayerId);
  const playhead = useCoordination((s) => s.playhead);
  const zoom = useCoordination((s) => s.timelineZoom);
  const scroll = useCoordination((s) => s.timelineScroll);
  const expanded = useCoordination((s) => s.expandedLayers);
  const transport = useTransport(composition);
  const store = useCoordinationStore();

  const bodyRef = useRef<HTMLDivElement>(null);
  const tracksId = useId();

  const duration = composition?.settings.durationFrames ?? 0;
  const fps = composition
    ? rational(composition.settings.fpsNumerator, composition.settings.fpsDenominator)
    : rational(30, 1);

  /**
   * Measured lane width (BUG-07). It used to be read from `bodyRef` inside a `useMemo` keyed on zoom
   * and scroll, so it was 800 on first render (the ref was still null) and never updated when the
   * panel was resized. A ResizeObserver keeps it current.
   */
  const [laneWidth, setLaneWidth] = useState(800 - TRACK_HEADER_W);
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return undefined;
    const measure = (): void => { setLaneWidth(Math.max(1, el.clientWidth - TRACK_HEADER_W)); };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => { observer.disconnect(); };
  }, [composition !== null]);

  /** Frames currently visible, derived from the measured lane width and zoom. */
  const visibleFrames = visibleFrameCount(laneWidth, zoom);

  // Keep the stored scroll legal when the duration, the zoom or the panel width changes.
  useEffect(() => {
    const legal = clampScroll(scroll, duration, laneWidth, zoom);
    if (legal !== scroll) dispatch({ type: 'setTimelineScroll', scroll: legal });
  }, [scroll, duration, laneWidth, zoom, dispatch]);

  const setZoomAbout = useCallback(
    (nextZoom: number, anchorLaneX: number) => {
      dispatch({ type: 'setTimelineZoom', zoom: nextZoom });
      // Read back the clamped zoom so the anchor maths uses the value actually stored.
      const stored = store.getState().timelineZoom;
      dispatch({ type: 'setTimelineScroll', scroll: zoomAbout(scroll, zoom, stored, anchorLaneX, duration, laneWidth) });
    },
    [dispatch, store, scroll, zoom, duration, laneWidth],
  );
  /** Zoom buttons anchor on the playhead when it is on screen, otherwise on the lane centre. */
  const zoomAnchor = (): number => {
    const x = (playhead - scroll) * zoom;
    return x >= 0 && x <= laneWidth ? x : laneWidth / 2;
  };

  const xForFrame = useCallback(
    (frame: number): number => TRACK_HEADER_W + (frame - scroll) * zoom,
    [scroll, zoom],
  );
  const frameForX = useCallback(
    (x: number): number => Math.round((x - TRACK_HEADER_W) / zoom + scroll),
    [scroll, zoom],
  );

  /**
   * Each layer's tracks as the timeline lists them, built once per composition change. Built per
   * layer per render before, which re-scanned every track for every layer on every playhead step
   * (R4 200-layer measurement).
   */
  const tracksByLayer = useMemo(() => {
    const out = new Map<string, ReturnType<typeof timelineTracks>>();
    if (!composition) return out;
    for (const l of composition.layers) out.set(l.id as string, timelineTracks(composition, l.id as string));
    return out;
  }, [composition]);

  const layerRows = useMemo(() => {
    const layers = composition?.layers ?? [];
    const rows: { layer: Layer; index: number }[] = [];
    layers.forEach((layer, index) => rows.push({ layer, index }));
    return rows;
  }, [composition]);

  /** Snap a frame to a nearby key boundary within the pixel threshold. */
  const snapFrame = useCallback(
    (frame: number, exclude: ReadonlySet<string> = new Set(), barOf?: string): number => {
      if (!composition) return frame;
      // R4.6: keys of every track (scalar and typed) on every layer, the playhead, the ends, the
      // markers and the work area, so a key can be lined up with anything visible on the timeline.
      // R4.4: a layer bar (`barOf`) also snaps to the other layers' in/out points and the end, and
      // ignores its own keys (they move with it).
      const candidates: number[] = [0, duration > 0 ? duration - 1 : 0, playhead];
      if (barOf !== undefined) candidates.push(duration);
      for (const layer of composition.layers) {
        if (barOf !== undefined) {
          if (layer.id === barOf) continue;
          const span = layerSpan(composition, layer);
          candidates.push(span.start, span.end);
        }
        for (const track of timelineTracks(composition, layer.id as string)) {
          for (const k of track.keys) {
            if (!exclude.has(keyIdOf({ layerId: track.layerId, property: track.property, frame: k.frame }))) candidates.push(k.frame);
          }
        }
      }
      for (const m of composition.markers ?? []) candidates.push(m.frame);
      if (composition.workArea) candidates.push(composition.workArea.start, composition.workArea.end - 1);
      const threshold = snapPx / zoom;
      let best = frame;
      let bestDist = threshold;
      for (const c of candidates) {
        const d = Math.abs(c - frame);
        if (d < bestDist) {
          bestDist = d;
          best = c;
        }
      }
      return best;
    },
    [composition, duration, playhead, snapPx, zoom],
  );

  // --- scrubbing ---------------------------------------------------------
  const scrubbing = useRef(false);
  const seekTo = useCallback(
    (clientX: number) => {
      const el = bodyRef.current;
      if (!el || duration === 0) return;
      const rect = el.getBoundingClientRect();
      const frame = frameForX(clientX - rect.left);
      const clamped = Math.max(0, Math.min(duration - 1, frame));
      dispatch({ type: 'setPlayhead', frame: clamped, max: duration - 1 });
    },
    [duration, dispatch, frameForX],
  );

  /**
   * Playhead follow (BUG-06). Runs when the playhead moves — playback, keyboard seeks, the frame
   * field, Go to end — but not while the pointer is scrubbing the ruler, where paging the view under
   * the pointer would make the next pointer move land somewhere unexpected.
   */
  useEffect(() => {
    if (scrubbing.current) return;
    const state = store.getState();
    const next = followPlayhead(state.timelineScroll, playhead, duration, laneWidth, state.timelineZoom);
    if (next !== state.timelineScroll) dispatch({ type: 'setTimelineScroll', scroll: next });
    // Deliberately keyed on the playhead alone: a user scroll must not snap back to it.
  }, [playhead]);

  /**
   * Wheel and trackpad (BUG-06). Registered natively because React's `onWheel` is passive and cannot
   * `preventDefault`, which a zoom gesture must do to stop the page zooming.
   */
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return undefined;
    const onWheel = (event: WheelEvent): void => {
      const state = store.getState();
      const rect = el.getBoundingClientRect();
      const overRuler = event.clientY - rect.top < RULER_H + STRIP_H;
      const action = wheelAction(
        event,
        { scroll: state.timelineScroll, zoom: state.timelineZoom, durationFrames: duration, laneWidth },
        Math.max(0, event.clientX - rect.left - TRACK_HEADER_W),
        overRuler,
      );
      if (action.kind === 'none') return;
      event.preventDefault();
      if (action.kind === 'zoom') dispatch({ type: 'setTimelineZoom', zoom: action.zoom });
      dispatch({ type: 'setTimelineScroll', scroll: action.scroll });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => { el.removeEventListener('wheel', onWheel); };
  }, [store, dispatch, duration, laneWidth, composition !== null]);

  // --- horizontal scrollbar -----------------------------------------------
  const scrollbarRef = useRef<HTMLDivElement>(null);
  const [trackWidth, setTrackWidth] = useState(0);
  useLayoutEffect(() => {
    const el = scrollbarRef.current;
    if (!el) return undefined;
    const measure = (): void => { setTrackWidth(el.clientWidth); };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => { observer.disconnect(); };
  }, [composition !== null]);
  const thumb = scrollbarThumb(scroll, duration, laneWidth, zoom, trackWidth);
  const thumbDrag = useRef<{ startX: number; startLeft: number } | null>(null);
  const onScrollbarPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!thumb.scrollable) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    let startLeft = thumb.left;
    if (x < thumb.left || x > thumb.left + thumb.width) {
      // A click on the track centres the thumb there, then the same gesture keeps dragging.
      startLeft = Math.max(0, Math.min(trackWidth - thumb.width, x - thumb.width / 2));
      dispatch({ type: 'setTimelineScroll', scroll: scrollForThumb(startLeft, thumb.width, trackWidth, duration, laneWidth, zoom) });
    }
    thumbDrag.current = { startX: event.clientX, startLeft };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onScrollbarPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = thumbDrag.current;
    if (!drag) return;
    const left = drag.startLeft + (event.clientX - drag.startX);
    dispatch({ type: 'setTimelineScroll', scroll: scrollForThumb(left, thumb.width, trackWidth, duration, laneWidth, zoom) });
  };
  const onScrollbarPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    thumbDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const onScrollbarKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const page = visibleFrames * 0.9;
    const stepFrames = Math.max(1, visibleFrames * 0.1);
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = scroll + stepFrames;
    else if (event.key === 'ArrowLeft') next = scroll - stepFrames;
    else if (event.key === 'PageDown') next = scroll + page;
    else if (event.key === 'PageUp') next = scroll - page;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = Number.POSITIVE_INFINITY;
    if (next === null) return;
    event.preventDefault();
    const legal = next === Number.POSITIVE_INFINITY
      ? clampScroll(duration * 2, duration, laneWidth, zoom)
      : clampScroll(next, duration, laneWidth, zoom);
    dispatch({ type: 'setTimelineScroll', scroll: legal });
  };

  const onRulerPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.currentTarget.setPointerCapture(event.pointerId);
    scrubbing.current = true;
    dispatch({ type: 'setFocus', surface: 'timeline' });
    seekTo(event.clientX);
  };
  const onRulerPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (scrubbing.current) seekTo(event.clientX);
  };
  const endScrub = (event: ReactPointerEvent<HTMLDivElement>): void => {
    scrubbing.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  // --- keyframe interaction ----------------------------------------------
  const dragRef = useRef<{ startX: number; refs: readonly KeyRef[]; lead: number } | null>(null);

  const selectedRefs = (): KeyRef[] => [...keyIds].map(parseKeyId).filter((k): k is KeyRef => k !== null);

  /**
   * Keyboard focus after a key edit. A key's button is keyed by its frame, so moving the focused
   * key unmounts it and focus would fall to <body>, where the next Alt+→ reaches nothing. After the
   * edit lands, focus goes to the moved (or first pasted) key, else to the panel itself.
   */
  const panelRef = useRef<HTMLDivElement>(null);
  const refocusRef = useRef<{ readonly want: string | null; readonly before: Composition | null } | null>(null);
  useLayoutEffect(() => {
    const pending = refocusRef.current;
    const panel = panelRef.current;
    if (!pending || !panel || composition === pending.before) return; // edit not rendered yet
    refocusRef.current = null;
    // Matched on the dataset, not a selector: ids hold user-chosen layer ids and need no escaping.
    const el = pending.want
      ? [...panel.querySelectorAll<HTMLElement>('[data-key-id]')].find((e) => e.dataset['keyId'] === pending.want) ?? null
      : null;
    const active = globalThis.document.activeElement;
    if (el) el.focus({ preventScroll: true });
    else if (!active || active === globalThis.document.body || !active.isConnected) panel.focus({ preventScroll: true });
  });

  /**
   * Marquee selection (R4.6). Press on an empty lane and drag: every key whose centre is inside the
   * rectangle is selected, across tracks and layers (Shift/Ctrl adds to the selection). A click on
   * an empty lane, without dragging, clears the key selection. Coordinates are client pixels; the
   * drawn rectangle is converted into the scrolling tracks region.
   */
  const tracksRef = useRef<HTMLDivElement>(null);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number; additive: boolean } | null>(null);
  const beginMarquee = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (!target.classList.contains(styles.lane ?? '')) return; // keys, headers and buttons keep their own press
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const additive = event.shiftKey || event.metaKey || event.ctrlKey;
    setMarquee({ x0: event.clientX, y0: event.clientY, x1: event.clientX, y1: event.clientY, additive });
  };
  const moveMarquee = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!marquee) return;
    setMarquee({ ...marquee, x1: event.clientX, y1: event.clientY });
  };
  const endMarquee = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!marquee) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    const m = { ...marquee, x1: event.clientX, y1: event.clientY };
    setMarquee(null);
    // The press prevented default focus handling; give the panel focus so the keyboard (nudge,
    // copy, delete) acts on what was just selected.
    panelRef.current?.focus({ preventScroll: true });
    const [left, right] = [Math.min(m.x0, m.x1), Math.max(m.x0, m.x1)];
    const [top, bottom] = [Math.min(m.y0, m.y1), Math.max(m.y0, m.y1)];
    if (right - left < 3 && bottom - top < 3) {
      if (!m.additive) dispatch({ type: 'clearKeySelection' });
      return;
    }
    const inside = new Set<string>(m.additive ? keyIds : []);
    for (const el of tracksRef.current?.querySelectorAll<HTMLElement>('[data-key-id]') ?? []) {
      const r = el.getBoundingClientRect();
      // The diamond is drawn at the button's left edge plus half the diamond (see .key::after).
      const cx = r.left + 6;
      const cy = r.top + r.height / 2;
      if (cx >= left && cx <= right && cy >= top && cy <= bottom) inside.add(el.dataset['keyId'] ?? '');
    }
    const refs = [...inside].map(parseKeyId).filter((k): k is KeyRef => k !== null);
    dispatch(refs.length > 0 ? { type: 'selectKeys', keys: refs } : { type: 'clearKeySelection' });
  };
  const marqueeBox = (() => {
    const host = tracksRef.current;
    if (!marquee || !host) return null;
    const r = host.getBoundingClientRect();
    return {
      left: Math.min(marquee.x0, marquee.x1) - r.left,
      top: Math.min(marquee.y0, marquee.y1) - r.top + host.scrollTop,
      width: Math.abs(marquee.x1 - marquee.x0),
      height: Math.abs(marquee.y1 - marquee.y0),
    };
  })();

  /** Run a layer timing edit (R4.4) as one undo entry; show a refusal. */
  const selectedLayerIds = useCoordination((s) => s.selection.layerIds);
  const runTimeEdit = (make: (doc: ProjectDocument) => TimeEdit): void => {
    if (!document) return;
    const probe = make(document);
    if (!probe) return;
    if ('refused' in probe) { onNotice?.(probe.refused); return; }
    onCommand(probe.label, (doc) => {
      const r = make(doc);
      return r && 'doc' in r ? r.doc : doc;
    });
  };

  /** Run a work area / marker edit (R4.5) as one undo entry; show a refusal. */
  const runTransportEdit = (make: (doc: ProjectDocument) => TransportEdit): void => {
    if (!document) return;
    const probe = make(document);
    if (!probe) return;
    if ('refused' in probe) { onNotice?.(probe.refused); return; }
    onCommand(probe.label, (doc) => {
      const r = make(doc);
      return r && 'doc' in r ? r.doc : doc;
    });
  };

  /** Run a key edit as one undo entry; show a refusal; keep the resulting keys selected. */
  const runKeyEdit = (
    make: (doc: ProjectDocument) => ReturnType<typeof keyCommands.moveKeys>,
    follow?: (focused: KeyRef) => KeyRef,
  ): void => {
    if (!document) return;
    const probe = make(document);
    if (!probe) return;
    if ('refused' in probe) { onNotice?.(probe.refused); return; }
    const active = globalThis.document.activeElement as HTMLElement | null;
    const focused = active && panelRef.current?.contains(active) ? parseKeyId(active.dataset['keyId'] ?? '') : null;
    const want = focused && follow ? keyIdOf(follow(focused)) : probe.keys[0] ? keyIdOf(probe.keys[0]) : null;
    refocusRef.current = { want, before: composition };
    onCommand(probe.label, (doc) => {
      const r = make(doc);
      return r && 'doc' in r ? r.doc : doc;
    });
    dispatch(probe.keys.length > 0 ? { type: 'selectKeys', keys: probe.keys } : { type: 'clearKeySelection' });
  };

  const beginKeyDrag = (
    event: ReactPointerEvent,
    layerId: string,
    property: string,
    frame: number,
  ): void => {
    event.stopPropagation();
    if (!composition) return;
    dispatch({ type: 'setFocus', surface: 'timeline' });

    const additive = event.shiftKey || event.metaKey || event.ctrlKey;
    if (additive) {
      dispatch({ type: 'selectKey', layerId, property, frame, additive });
      return;
    }
    // BUG-10 (multi-track): pressing on a selected key drags the **whole** selection, across tracks
    // and layers, and leaves it selected. Pressing on an unselected key selects just that key.
    const id = keyIdOf({ layerId, property, frame });
    const refs = keyIds.has(id) ? selectedRefs() : [{ layerId, property, frame }];
    if (!keyIds.has(id)) dispatch({ type: 'selectKey', layerId, property, frame });

    dragRef.current = { startX: event.clientX, refs, lead: frame };
    dispatch({
      type: 'beginDrag',
      drag: {
        kind: 'keyframes',
        origin: { x: event.clientX, y: event.clientY },
        startFrame: playhead,
        delta: { frames: 0, x: 0, y: 0 },
        moved: false,
      },
    });
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveKeyDrag = (event: ReactPointerEvent): void => {
    const drag = dragRef.current;
    if (!drag) return;
    const rawDelta = Math.round((event.clientX - drag.startX) / zoom);
    if (rawDelta === 0) return;
    // Snap the *lead* key, then apply the snapped delta to the whole group so
    // relative spacing is preserved.
    const lead = drag.lead;
    // Alt drags without snapping.
    const snappedLead = event.altKey ? lead + rawDelta : snapFrame(lead + rawDelta, new Set(drag.refs.map(keyIdOf)));
    // Never past frame 0: the earliest dragged key stops there and the rest keep their spacing.
    const earliest = Math.min(...drag.refs.map((r) => r.frame));
    const delta = Math.max(-earliest, snappedLead - lead);
    dispatch({ type: 'dragTo', x: event.clientX, y: event.clientY, frames: delta });
  };

  const endKeyDrag = (event: ReactPointerEvent): void => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!drag) return;

    // The committed delta is read from the coordination layer — the same value
    // the drag was tracking — so what is committed is exactly what was applied.
    const delta = store.getState().drag?.delta.frames ?? 0;
    dispatch({ type: 'endDrag' });

    if (delta === 0 || !composition) return; // A click, not a drag: no command, no undo entry.
    const compId = composition.id as string;
    runKeyEdit((doc) => keyCommands.moveKeys(doc, compId, drag.refs, delta), (r) => ({ ...r, frame: r.frame + delta }));
  };

  /**
   * Delete the selected keys.
   *
   * The selection is the coordination layer's, not this component's, so deleting
   * here deletes exactly what the graph editor highlights — there is no second
   * notion of "what is selected". One command for the whole set, so a multi-key
   * delete is one undo entry, and `removeKey` decides each key's restored value
   * through `resolveOnKeyRemoval`.
   */
  const deleteSelectedKeys = (): boolean => {
    const refs = selectedRefs();
    if (refs.length === 0 || !composition) return false;
    const compId = composition.id as string;
    runKeyEdit((doc) => keyCommands.deleteKeys(doc, compId, refs));
    return true;
  };

  /**
   * Delete/Backspace deletes the selected keys.
   *
   * Bound on this panel rather than globally, and ignored while focus is in an
   * editable element, so typing a value into the Inspector and pressing Backspace
   * edits the field instead of destroying animation. The handler is on the panel
   * container, which means the keys work whenever the timeline owns focus — the
   * surface where the selection is visible.
   */
  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
    const handled = (): void => { event.preventDefault(); event.stopPropagation(); };
    const mod = event.ctrlKey || event.metaKey;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (deleteSelectedKeys()) event.preventDefault();
      return;
    }
    if (!composition) return;
    const compId = composition.id as string;
    // R4.5: work area (B / N at the playhead), markers (M adds; J / K go to previous / next), loop (L).
    if (!mod && !event.altKey && !event.shiftKey) {
      const k = event.key.toLowerCase();
      if (k === 'b') { handled(); runTransportEdit((doc) => transportCommands.setWorkAreaStart(doc, compId, playhead)); return; }
      if (k === 'n') { handled(); runTransportEdit((doc) => transportCommands.setWorkAreaEnd(doc, compId, playhead)); return; }
      if (k === 'm') { handled(); runTransportEdit((doc) => transportCommands.addMarker(doc, compId, playhead)); return; }
      if (k === 'l') { handled(); transport.toggleLoop(); return; }
      if (k === 'j' || k === 'k') {
        handled();
        const target = adjacentMarkerFrame(composition, playhead, k === 'k' ? 1 : -1);
        if (target !== null) dispatch({ type: 'setPlayhead', frame: target, max: Math.max(1, duration) - 1 });
        return;
      }
    }
    // R4.6 keyboard equivalent of a key drag: Alt+←/→ nudges the selection 1 frame, Shift for 10.
    if (event.altKey && !mod && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      const refs = selectedRefs();
      if (refs.length === 0) return;
      handled();
      const step = (event.shiftKey ? 10 : 1) * (event.key === 'ArrowLeft' ? -1 : 1);
      runKeyEdit((doc) => keyCommands.moveKeys(doc, compId, refs, step), (r) => ({ ...r, frame: r.frame + step }));
      return;
    }
    // R4.7: F9 eases the selected keys' segments in and out (the graph editor offers every preset).
    if (!mod && !event.altKey && !event.shiftKey && event.key === 'F9') {
      const refs = selectedRefs();
      if (refs.length === 0) return;
      handled();
      runKeyEdit((doc) => keyCommands.applyEasing(doc, compId, refs, 'ease-in-out'));
      return;
    }
    // Select every key in the composition: the keyboard equivalent of a marquee around everything.
    if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a') {
      const all = composition.layers.flatMap((l) =>
        timelineTracks(composition, l.id as string).flatMap((t) => t.keys.map((k) => ({ layerId: t.layerId, property: t.property, frame: k.frame }))));
      if (all.length === 0) return; // nothing to select: let the global Select all layers run
      handled();
      dispatch({ type: 'selectKeys', keys: all });
      return;
    }
    // Copy / paste keys. Only when there are keys to copy, or copied keys to paste; otherwise the
    // global shortcut (copy / paste layers) gets the event.
    if (mod && !event.altKey && event.key.toLowerCase() === 'c' && keyIds.size > 0 && document) {
      handled();
      const clip = keyCommands.copyKeys(document, compId, selectedRefs());
      if (clip) {
        setKeyClipboard(clip);
        onNotice?.(clip.entries.length === 1 ? 'Copied 1 key.' : `Copied ${String(clip.entries.length)} keys.`, 'info');
      }
      return;
    }
    if (mod && !event.altKey && event.key.toLowerCase() === 'v' && keyClipboard) {
      handled();
      const clip = keyClipboard;
      runKeyEdit((doc) => keyCommands.pasteKeys(doc, compId, clip, playhead, activeLayer));
    }
  };

  if (!composition) {
    return (
      <div className={styles.timeline} data-testid="timeline">
        <p className={styles.empty}>No composition open.</p>
      </div>
    );
  }

  const totalDuration = Math.max(1, duration);

  return (
    <div
      className={styles.timeline}
      data-testid="timeline"
      data-focus-owner="timeline"
      ref={panelRef}
      tabIndex={-1}
      onKeyDown={onPanelKeyDown}
    >
      <div className={styles.transport}>
        <button
          type="button"
          className={styles.transportButton}
          aria-label="Go to start"
          onClick={() => { dispatch({ type: 'setPlayhead', frame: 0, max: totalDuration - 1 }); }}
        >
          <TransportIcon name="start" />
        </button>
        <button
          type="button"
          className={styles.transportButton}
          aria-label="Step back one frame"
          onClick={() => { dispatch({ type: 'setPlayhead', frame: playhead - 1, max: totalDuration - 1 }); }}
        >
          <TransportIcon name="stepBack" />
        </button>
        <button
          type="button"
          className={styles.transportButton}
          aria-label={transport.playing ? 'Pause' : 'Play'}
          aria-pressed={transport.playing}
          onClick={() => { transport.toggle(); }}
        >
          <TransportIcon name={transport.playing ? 'pause' : 'play'} />
        </button>
        <button
          type="button"
          className={styles.transportButton}
          aria-label="Step forward one frame"
          onClick={() => { dispatch({ type: 'setPlayhead', frame: playhead + 1, max: totalDuration - 1 }); }}
        >
          <TransportIcon name="step" />
        </button>
        <button
          type="button"
          className={styles.transportButton}
          aria-label="Go to end"
          onClick={() => { dispatch({ type: 'setPlayhead', frame: totalDuration - 1, max: totalDuration - 1 }); }}
        >
          <TransportIcon name="end" />
        </button>
        <button
          type="button"
          className={styles.transportButton}
          aria-label="Loop playback"
          aria-pressed={transport.loop}
          aria-keyshortcuts="L"
          title={`Loop ${composition.workArea ? 'the work area' : 'the composition'} (L)`}
          onClick={() => { transport.toggleLoop(); }}
        >
          <TransportIcon name="loop" />
        </button>
        <span className={styles.transportDivider} aria-hidden="true" />
        <button
          type="button"
          className={styles.transportButton}
          aria-label="Set work area start at playhead"
          aria-keyshortcuts="B"
          title="Work area starts at the playhead (B)"
          onClick={() => { runTransportEdit((doc) => transportCommands.setWorkAreaStart(doc, composition.id as string, playhead)); }}
        >
          <TransportIcon name="waStart" />
        </button>
        <button
          type="button"
          className={styles.transportButton}
          aria-label="Set work area end at playhead"
          aria-keyshortcuts="N"
          title="Work area ends at the playhead (N)"
          onClick={() => { runTransportEdit((doc) => transportCommands.setWorkAreaEnd(doc, composition.id as string, playhead)); }}
        >
          <TransportIcon name="waEnd" />
        </button>
        {composition.workArea && (
          <button
            type="button"
            className={styles.transportButton}
            aria-label="Clear work area"
            title="Play and export the whole composition again"
            onClick={() => { runTransportEdit((doc) => transportCommands.clearWorkArea(doc, composition.id as string)); }}
          >
            <TransportIcon name="waClear" />
          </button>
        )}
        <button
          type="button"
          className={styles.transportButton}
          aria-label="Add marker at playhead"
          aria-keyshortcuts="M"
          title="Add a marker at the playhead (M). J / K go to the previous / next marker."
          onClick={() => { runTransportEdit((doc) => transportCommands.addMarker(doc, composition.id as string, playhead)); }}
        >
          <TransportIcon name="marker" />
        </button>
        <span className={styles.timecode} data-testid="timeline-timecode">
          {formatTimecode(playhead, fps)}
        </span>
        <label className={styles.frameField}>
          <span className={styles.frameLabel}>frame</span>
          <input
            type="number"
            className={styles.frameInput}
            // UX-12 (R8): wide enough for the composition's last frame, whatever its digit count.
            style={{ ['--frame-digits' as string]: String(Math.max(3, String(Math.max(0, totalDuration - 1)).length)) }}
            value={playhead}
            min={0}
            max={totalDuration - 1}
            aria-label="Current frame"
            onChange={(e) => {
              dispatch({ type: 'setPlayhead', frame: Number(e.target.value), max: totalDuration - 1 });
            }}
          />
        </label>
        <span className={styles.hint}>
          {String(playhead)} / {String(totalDuration - 1)} · {String(fps.num / fps.den)} fps
        </span>
        <div className={styles.zoomControls}>
          <button
            type="button"
            className={styles.zoomFit}
            aria-label="Zoom timeline to fit"
            title="Show the whole composition"
            onClick={() => {
              const fit = zoomToFit(totalDuration, laneWidth);
              dispatch({ type: 'setTimelineZoom', zoom: fit.zoom });
              dispatch({ type: 'setTimelineScroll', scroll: fit.scroll });
            }}
          >
            Fit
          </button>
          <button
            type="button"
            className={styles.zoomButton}
            aria-label="Zoom out timeline"
            onClick={() => { setZoomAbout(zoom / 1.5, zoomAnchor()); }}
          >
            −
          </button>
          <button
            type="button"
            className={styles.zoomButton}
            aria-label="Zoom in timeline"
            onClick={() => { setZoomAbout(zoom * 1.5, zoomAnchor()); }}
          >
            +
          </button>
        </div>
      </div>

      <div className={styles.body} ref={bodyRef}>
        {/* Ruler ------------------------------------------------------- */}
        {/*
          The ruler is a real slider: it exposes the playhead position,
          its bounds and a readable value text to assistive technology, and it
          supports arrow/Home/End seeking. A scrub surface that is only a mouse
          target is not operable without a pointer.
        */}
        <div
          className={styles.ruler}
          role="slider"
          tabIndex={0}
          aria-label="Playhead position"
          aria-valuemin={0}
          aria-valuemax={Math.max(0, totalDuration - 1)}
          aria-valuenow={playhead}
          aria-valuetext={`Frame ${String(playhead)}`}
          onPointerDown={onRulerPointerDown}
          onPointerMove={onRulerPointerMove}
          onPointerUp={endScrub}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') {
              e.preventDefault();
              dispatch({ type: 'setPlayhead', frame: playhead + (e.shiftKey ? 10 : 1), max: totalDuration - 1 });
            }
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              dispatch({ type: 'setPlayhead', frame: playhead - (e.shiftKey ? 10 : 1), max: totalDuration - 1 });
            }
            if (e.key === 'Home') {
              e.preventDefault();
              dispatch({ type: 'setPlayhead', frame: 0, max: totalDuration - 1 });
            }
            if (e.key === 'End') {
              e.preventDefault();
              dispatch({ type: 'setPlayhead', frame: totalDuration - 1, max: totalDuration - 1 });
            }
            // Standard slider "large step": one screenful, so the keyboard alone can travel a long
            // composition (with follow, the view pages along with the playhead).
            if (e.key === 'PageDown' || e.key === 'PageUp') {
              e.preventDefault();
              const pageFrames = Math.max(1, Math.floor(visibleFrames * 0.9));
              dispatch({ type: 'setPlayhead', frame: playhead + (e.key === 'PageDown' ? pageFrames : -pageFrames), max: totalDuration - 1 });
            }
          }}
          data-testid="timeline-ruler"
        >
          <div className={styles.rulerCorner} />
          <div className={styles.rulerTicks}>
            {tickFrames(scroll, visibleFrames, zoom, totalDuration).map((frame) => (
              <div
                key={frame}
                className={styles.tick}
                style={{ left: (frame - scroll) * zoom }}
                data-frame={frame}
              >
                {/*
                  The label is a sibling of the hairline, not its child.

                  It used to be inside `.tick`, a 1px-wide element whose own background is
                  `--mf-border-strong`. That made the computed background behind each glyph the
                  *border* colour (#3a3b43) rather than the ruler's `--mf-surface-2`, which measured
                  4.08:1 in dark and 3.27:1 in light — below AA — and was the only reason the
                  contrast audit kept reporting 11 failures after the token fix.

                  Visually the label always sat over the ruler, because the 1px line cannot cover a
                  3-character glyph. But nothing in the DOM said so, which means every contrast
                  tool, every accessibility audit and every future reader was told the wrong thing.
                  Splitting the element makes the structure match the picture.
                */}
                <span className={styles.tickLine} aria-hidden="true" />
                <span className={styles.tickLabel}>{String(frame)}</span>
              </div>
            ))}
            {composition.workArea && (
              <>
                <div className={styles.rulerOutside} aria-hidden="true" style={{ left: 0, width: Math.max(0, xForFrame(composition.workArea.start) - TRACK_HEADER_W) }} />
                <div className={styles.rulerOutside} aria-hidden="true" style={{ left: Math.max(0, xForFrame(composition.workArea.end) - TRACK_HEADER_W), right: 0 }} />
              </>
            )}
          </div>
        </div>

        <MarkerStrip
          duration={totalDuration}
          zoom={zoom}
          workArea={composition.workArea}
          markers={composition.markers ?? []}
          xForFrame={(f) => xForFrame(f) - TRACK_HEADER_W}
          snap={(f) => snapFrame(f)}
          onSetWorkArea={(start, end) => { runTransportEdit((doc) => transportCommands.setWorkArea(doc, composition.id as string, start, end)); }}
          onMoveWorkArea={(delta) => { runTransportEdit((doc) => transportCommands.moveWorkArea(doc, composition.id as string, delta)); }}
          onClearWorkArea={() => { runTransportEdit((doc) => transportCommands.clearWorkArea(doc, composition.id as string)); }}
          onGoTo={(frame) => { dispatch({ type: 'setPlayhead', frame, max: totalDuration - 1 }); }}
          onMoveMarker={(id, frame) => { runTransportEdit((doc) => transportCommands.moveMarker(doc, composition.id as string, id, frame)); }}
          onRenameMarker={(id, name) => { runTransportEdit((doc) => transportCommands.renameMarker(doc, composition.id as string, id, name)); }}
          onRemoveMarker={(id) => { runTransportEdit((doc) => transportCommands.removeMarker(doc, composition.id as string, id)); }}
        />

        {/* Tracks ------------------------------------------------------ */}
        <div
          className={styles.tracks}
          id={tracksId}
          role="region"
          aria-label="Layer track"
          ref={tracksRef}
          onPointerDown={beginMarquee}
          onPointerMove={moveMarquee}
          onPointerUp={endMarquee}
          onPointerCancel={() => { setMarquee(null); }}
        >
          {marqueeBox && <div className={styles.marquee} data-testid="key-marquee" style={marqueeBox} aria-hidden="true" />}
          {layerRows.map(({ layer }) => {
            const isExpanded = expanded.includes(layer.id);
            const isActive = layer.id === activeLayer;
            const propertyTracks = tracksByLayer.get(layer.id as string) ?? [];
            /** Where a key is drawn: dragged keys follow the pointer before the move is committed. */
            const shownFrame = (id: string, frame: number) => (dragFrames !== 0 && keyIds.has(id) ? frame + dragFrames : frame);

            return (
              <div key={layer.id} className={styles.track} data-layer-id={layer.id}>
                <div
                  className={styles.trackHeader}
                  data-active={isActive}
                  role="group"
                  aria-label={`${layer.name} timeline controls`}
                >
                  <button
                    type="button"
                    className={styles.disclosure}
                    aria-expanded={isExpanded}
                    aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${layer.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      dispatch({ type: 'toggleExpanded', layerId: layer.id });
                    }}
                  >
                    {isExpanded ? '▾' : '▸'}
                  </button>
                  <button type="button" className={styles.trackName}
                    aria-label={`Select ${layer.name} in timeline`} aria-pressed={isActive}
                    onClick={() => { dispatch({ type: 'selectLayer', layerId: layer.id }); }}
                  >{layer.name}</button>
                  <span className={styles.trackCount}>
                    {propertyTracks.length > 0 ? String(propertyTracks.reduce((n, t) => n + t.keys.length, 0)) : ''}
                  </span>
                </div>

                <div className={styles.lane} style={{ height: ROW_H }}>
                  {/* R4.4: the layer's time bar — move, trim, slip (pointer and keyboard). */}
                  {(() => {
                    const span = layerSpan(composition, layer);
                    const compId = composition.id as string;
                    const id = layer.id as string;
                    return (
                      <LayerBar
                        layer={layer}
                        start={span.start}
                        end={span.end}
                        zoom={zoom}
                        playhead={playhead}
                        selected={selectedLayerIds.includes(id)}
                        xForFrame={(f) => xForFrame(f) - TRACK_HEADER_W}
                        snap={(f) => snapFrame(f, new Set(), id)}
                        onSelect={(additive) => {
                          dispatch(additive
                            ? { type: 'selectLayers', layerIds: selectedLayerIds.includes(id) ? selectedLayerIds.filter((l) => l !== id) : [...selectedLayerIds, id], anchorId: id }
                            : { type: 'selectLayer', layerId: id });
                        }}
                        onMove={(delta) => {
                          // A selected bar moves every selected layer, as a selected key moves the selection.
                          const ids = selectedLayerIds.includes(id) ? selectedLayerIds : [id];
                          runTimeEdit((doc) => layerTimeCommands.moveLayers(doc, compId, ids, delta));
                        }}
                        onTrim={(edge, frame) => { runTimeEdit((doc) => layerTimeCommands.trimLayer(doc, compId, id, edge, frame)); }}
                        onSlip={(delta) => { runTimeEdit((doc) => layerTimeCommands.slipLayer(doc, compId, id, delta)); }}
                      />
                    );
                  })()}
                  {/* Summary keys on the collapsed layer row. */}
                  {!isExpanded &&
                    propertyTracks.flatMap((track) =>
                      track.keys.map((k) => {
                        const id = `${layer.id}::${track.property}::${String(k.frame)}`;
                        return (
                          <button
                            key={id}
                            type="button"
                            className={styles.key}
                            data-selected={keyIds.has(id)}
                            data-testid="keyframe"
                            data-key-id={id}
                            style={{ left: xForFrame(shownFrame(id, k.frame)) - TRACK_HEADER_W }}
                            title={`${trackLabel(layer, track.property)} @ ${String(k.frame)}`}
                            aria-label={`Keyframe ${trackLabel(layer, track.property)} frame ${String(k.frame)}`}
                            onClick={(e) => { if (e.detail === 0) dispatch({ type: 'selectKey', layerId: layer.id, property: track.property, frame: k.frame, additive: e.shiftKey }); }}
                            onPointerDown={(e) => beginKeyDrag(e, layer.id, track.property, k.frame)}
                            onPointerMove={moveKeyDrag}
                            onPointerUp={endKeyDrag}
                          />
                        );
                      }),
                    )}
                </div>

                {isExpanded &&
                  propertyTracks.map((track) => (
                    <div key={track.property} className={styles.subRow}>
                      <div className={styles.subHeader}>
                        {trackLabel(layer, track.property)}
                      </div>
                      <div className={styles.lane} style={{ height: ROW_H }}>
                        {track.keys.map((k) => {
                          const id = `${layer.id}::${track.property}::${String(k.frame)}`;
                          return (
                            <button
                              key={id}
                              type="button"
                              className={styles.key}
                              data-selected={keyIds.has(id)}
                              data-interpolation={k.interpolation}
                              data-testid="keyframe"
                              data-key-id={id}
                              style={{ left: xForFrame(shownFrame(id, k.frame)) - TRACK_HEADER_W }}
                              aria-label={`Keyframe ${trackLabel(layer, track.property)} frame ${String(k.frame)} value ${k.valueText}`}
                              onClick={(e) => { if (e.detail === 0) dispatch({ type: 'selectKey', layerId: layer.id, property: track.property, frame: k.frame, additive: e.shiftKey }); }}
                            onPointerDown={(e) => beginKeyDrag(e, layer.id, track.property, k.frame)}
                              onPointerMove={moveKeyDrag}
                              onPointerUp={endKeyDrag}
                            />
                          );
                        })}
                      </div>
                    </div>
                  ))}
              </div>
            );
          })}
        </div>

        {/* Horizontal scrollbar (BUG-06) -------------------------------- */}
        <div
          ref={scrollbarRef}
          className={styles.scrollbar}
          role="scrollbar"
          tabIndex={thumb.scrollable ? 0 : -1}
          aria-label="Scroll timeline"
          aria-orientation="horizontal"
          aria-controls={tracksId}
          aria-valuemin={0}
          aria-valuemax={Math.max(0, totalDuration - 1)}
          aria-valuenow={Math.round(scroll)}
          aria-valuetext={`Frames ${String(Math.round(scroll))} to ${String(Math.min(totalDuration - 1, Math.round(scroll + visibleFrames)))}`}
          aria-disabled={!thumb.scrollable}
          data-testid="timeline-scrollbar"
          onPointerDown={onScrollbarPointerDown}
          onPointerMove={onScrollbarPointerMove}
          onPointerUp={onScrollbarPointerUp}
          onPointerCancel={onScrollbarPointerUp}
          onKeyDown={onScrollbarKeyDown}
        >
          {thumb.scrollable && (
            <div className={styles.scrollThumb} style={{ left: thumb.left, width: thumb.width }} data-testid="timeline-scroll-thumb" />
          )}
        </div>

        {/* Playhead ---------------------------------------------------- */}
        {/* Hidden, not clamped, when scrolled out of view: a playhead pinned to the edge would lie. */}
        <div
          className={styles.playhead}
          style={{ left: xForFrame(playhead) }}
          hidden={playhead < scroll || playhead > scroll + visibleFrames}
          data-testid="timeline-playhead"
          data-frame={playhead}
          aria-hidden="true"
        />
      </div>
    </div>
  );
}
