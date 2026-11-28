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
  useMemo,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { Composition, Layer, ProjectDocument } from '@mf/doc';
import { formatTimecode, rational } from '@mf/anim';
import { useCoordination, useCoordinationStore, useDispatch } from '../../app/coordination/store.js';
import { animCommands } from '../../commands/animCommands.js';
import { activeLayerId, timelineSelection } from '../../app/coordination/selectors.js';
import { useTransport } from './useTransport.js';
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
}

const ROW_H = 24;
const TRACK_HEADER_W = 168;

/** Properties shown as sub-rows when a layer is expanded. */
const PROPERTY_LABELS: Record<string, string> = {
  'transform.x': 'Position X',
  'transform.y': 'Position Y',
  'transform.scaleX': 'Scale X',
  'transform.scaleY': 'Scale Y',
  'transform.rotationDeg': 'Rotation',
  'transform.opacity': 'Opacity',
};

export function TimelineEditor({ document: _document, composition, onCommand, snapPx = SNAP_PX }: TimelineEditorProps) {
  void _document;
  const dispatch = useDispatch();
  const { keyIds } = useCoordination(timelineSelection);
  const activeLayer = useCoordination(activeLayerId);
  const playhead = useCoordination((s) => s.playhead);
  const zoom = useCoordination((s) => s.timelineZoom);
  const scroll = useCoordination((s) => s.timelineScroll);
  const expanded = useCoordination((s) => s.expandedLayers);
  const transport = useTransport(composition);
  const store = useCoordinationStore();

  const bodyRef = useRef<HTMLDivElement>(null);

  const duration = composition?.settings.durationFrames ?? 0;
  const fps = composition
    ? rational(composition.settings.fpsNumerator, composition.settings.fpsDenominator)
    : rational(30, 1);

  /** Frames currently visible, derived from zoom and scroll. */
  const visibleFrames = useMemo(() => {
    const width = bodyRef.current?.clientWidth ?? 800;
    return Math.max(1, (width - TRACK_HEADER_W) / zoom);
  }, [zoom, scroll]);

  const xForFrame = useCallback(
    (frame: number): number => TRACK_HEADER_W + (frame - scroll) * zoom,
    [scroll, zoom],
  );
  const frameForX = useCallback(
    (x: number): number => Math.round((x - TRACK_HEADER_W) / zoom + scroll),
    [scroll, zoom],
  );

  const layerRows = useMemo(() => {
    const layers = composition?.layers ?? [];
    const rows: { layer: Layer; index: number }[] = [];
    layers.forEach((layer, index) => rows.push({ layer, index }));
    return rows;
  }, [composition]);

  /** Snap a frame to a nearby key boundary within the pixel threshold. */
  const snapFrame = useCallback(
    (frame: number, layerId: string | null, exclude: readonly number[] = []): number => {
      if (!composition) return frame;
      const candidates: number[] = [0, duration > 0 ? duration - 1 : 0, playhead];
      for (const track of composition.tracks) {
        if (layerId && track.layerId !== layerId) continue;
        for (const k of track.keys) if (!exclude.includes(k.frame)) candidates.push(k.frame);
      }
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
  const dragRef = useRef<{ startX: number; frames: readonly number[]; layerId: string; property: string } | null>(null);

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
    dispatch({ type: 'selectKey', layerId, property, frame, additive });
    if (additive) return;

    // Collect every selected key in this track so a drag moves the whole
    // selection, and one undo entry covers all of it.
    const selected = [...keyIds]
      .map((id) => id.split('::'))
      .filter((p) => p[0] === layerId && p[1] === property)
      .map((p) => Number(p[2]));
    const frames = selected.includes(frame) ? selected : [frame];

    dragRef.current = { startX: event.clientX, frames, layerId, property };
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
    const lead = drag.frames[0] ?? 0;
    const snappedLead = snapFrame(lead + rawDelta, drag.layerId, drag.frames);
    const delta = snappedLead - lead;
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

    if (delta === 0) return; // A click, not a drag: no command, no undo entry.
    const frames = [...drag.frames];
    const { layerId, property } = drag;
    onCommand(
      `Move ${String(frames.length)} key${frames.length === 1 ? '' : 's'}`,
      (doc) => animCommands.moveKeys(doc, layerId, property, frames, delta),
    );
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
    const selected = [...keyIds];
    if (selected.length === 0) return false;
    const parsed = selected
      .map((id) => {
        const [layerId, property, frame] = id.split('::');
        return layerId && property && frame !== undefined
          ? { layerId, property, frame: Number(frame) }
          : null;
      })
      .filter((k): k is { layerId: string; property: string; frame: number } => k !== null);
    if (parsed.length === 0) return false;
    onCommand(
      `Delete ${String(parsed.length)} key${parsed.length === 1 ? '' : 's'}`,
      (doc) => parsed.reduce((acc, k) => animCommands.removeKey(acc, k.layerId, k.property, k.frame), doc),
    );
    dispatch({ type: 'clearKeySelection' });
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
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    const target = event.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
    if (deleteSelectedKeys()) event.preventDefault();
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
      onKeyDown={onPanelKeyDown}
    >
      <div className={styles.transport}>
        <button
          type="button"
          className={styles.transportButton}
          aria-label="Go to start"
          onClick={() => { dispatch({ type: 'setPlayhead', frame: 0, max: totalDuration - 1 }); }}
        >
          ⏮
        </button>
        <button
          type="button"
          className={styles.transportButton}
          aria-label={transport.playing ? 'Pause' : 'Play'}
          aria-pressed={transport.playing}
          onClick={() => { transport.toggle(); }}
        >
          {transport.playing ? '⏸' : '▶'}
        </button>
        <button
          type="button"
          className={styles.transportButton}
          aria-label="Step forward one frame"
          onClick={() => { dispatch({ type: 'setPlayhead', frame: playhead + 1, max: totalDuration - 1 }); }}
        >
          ⏵
        </button>
        <button
          type="button"
          className={styles.transportButton}
          aria-label="Go to end"
          onClick={() => { dispatch({ type: 'setPlayhead', frame: totalDuration - 1, max: totalDuration - 1 }); }}
        >
          ⏭
        </button>
        <span className={styles.timecode} data-testid="timeline-timecode">
          {formatTimecode(playhead, fps)}
        </span>
        <label className={styles.frameField}>
          <span className={styles.frameLabel}>frame</span>
          <input
            type="number"
            className={styles.frameInput}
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
            className={styles.zoomButton}
            aria-label="Zoom out timeline"
            onClick={() => { dispatch({ type: 'setTimelineZoom', zoom: zoom / 1.5 }); }}
          >
            −
          </button>
          <button
            type="button"
            className={styles.zoomButton}
            aria-label="Zoom in timeline"
            onClick={() => { dispatch({ type: 'setTimelineZoom', zoom: zoom * 1.5 }); }}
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
          }}
          data-testid="timeline-ruler"
        >
          <div className={styles.rulerCorner} />
          <div className={styles.rulerTicks}>
            {tickFrames(visibleFrames, zoom).map((frame) => (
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
          </div>
        </div>

        {/* Tracks ------------------------------------------------------ */}
        <div className={styles.tracks} role="region" aria-label="Layer track">
          {layerRows.map(({ layer }) => {
            const isExpanded = expanded.includes(layer.id);
            const isActive = layer.id === activeLayer;
            const propertyTracks = composition.tracks.filter((t) => t.layerId === layer.id);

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
                            style={{ left: xForFrame(k.frame) - TRACK_HEADER_W }}
                            title={`${PROPERTY_LABELS[track.property] ?? track.property} @ ${String(k.frame)}`}
                            aria-label={`Keyframe ${PROPERTY_LABELS[track.property] ?? track.property} frame ${String(k.frame)}`}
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
                        {PROPERTY_LABELS[track.property] ?? track.property}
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
                              style={{ left: xForFrame(k.frame) - TRACK_HEADER_W }}
                              aria-label={`Keyframe ${PROPERTY_LABELS[track.property] ?? track.property} frame ${String(k.frame)} value ${String(k.value)}`}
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

        {/* Playhead ---------------------------------------------------- */}
        <div
          className={styles.playhead}
          style={{ left: xForFrame(playhead) }}
          data-testid="timeline-playhead"
          data-frame={playhead}
          aria-hidden="true"
        />
      </div>
    </div>
  );
}

/**
 * Ruler ticks at a spacing that keeps labels readable at the current zoom.
 *
 * Chosen from a fixed ladder rather than a continuous formula so tick positions
 * are stable while zooming — a continuously recomputed interval makes the ruler
 * crawl.
 */
function tickFrames(visible: number, zoom: number): number[] {
  const ladder = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 3000];
  const minPx = 60;
  const step = ladder.find((s) => s * zoom >= minPx) ?? ladder[ladder.length - 1]!;
  const frames: number[] = [];
  const count = Math.ceil(visible / step) + 1;
  for (let i = 0; i < count; i += 1) frames.push(i * step);
  return frames;
}
