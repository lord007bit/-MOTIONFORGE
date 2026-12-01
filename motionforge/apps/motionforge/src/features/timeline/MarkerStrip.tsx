/**
 * The work area and the markers (R4.5), drawn in a strip under the ruler.
 *
 * A strip of its own rather than children of the ruler: the ruler is a `slider`, whose children are
 * presentational in ARIA, so focusable markers inside it would be invisible to assistive technology.
 *
 * Work area — the band. Pointer: drag the body to slide it, drag an edge to set that edge.
 * Keyboard (band focused): Alt+←/→ slides it (Shift: 10), Delete clears it. Anywhere in the
 * timeline: B / N set its start / end at the playhead (the end is inclusive of the playhead frame).
 *
 * Markers — the flags. Pointer: click to go to the marker, drag to move it, double-click to rename.
 * Keyboard (marker focused): Enter goes to it, Alt+←/→ moves it (Shift: 10), F2 renames, Delete
 * removes. Anywhere in the timeline: M adds a marker at the playhead; J / K go to the previous /
 * next marker.
 *
 * Drags preview locally and commit once on release, so each drag is one undo entry. Snapping as for
 * keys; Alt disables it.
 */
import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { CompositionMarker, WorkArea } from '@mf/doc';
import styles from './Timeline.module.css';

export interface MarkerStripProps {
  readonly duration: number;
  readonly zoom: number;
  readonly workArea: WorkArea | undefined;
  readonly markers: readonly CompositionMarker[];
  /** Strip-relative x of a frame. */
  readonly xForFrame: (frame: number) => number;
  readonly snap: (frame: number) => number;
  readonly onSetWorkArea: (start: number, end: number) => void;
  readonly onMoveWorkArea: (delta: number) => void;
  readonly onClearWorkArea: () => void;
  readonly onGoTo: (frame: number) => void;
  readonly onMoveMarker: (id: string, frame: number) => void;
  readonly onRenameMarker: (id: string, name: string) => void;
  readonly onRemoveMarker: (id: string) => void;
}

type Drag =
  | { readonly kind: 'wa'; readonly mode: 'move' | 'start' | 'end'; readonly x: number; moved: boolean }
  | { readonly kind: 'marker'; readonly id: string; readonly frame: number; readonly x: number; moved: boolean };

export const markerLabel = (m: CompositionMarker): string => (m.name ? `Marker “${m.name}”` : 'Marker');

export function MarkerStrip(props: MarkerStripProps) {
  const { duration, zoom, workArea, markers, xForFrame, snap } = props;
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<{ start: number; end: number } | { id: string; frame: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const raw = (d: { readonly x: number }, clientX: number): number => Math.round((clientX - d.x) / zoom);

  /** Where the dragged thing lands for a pointer at `clientX`. */
  const resolve = (d: Drag, clientX: number, altKey: boolean): { start: number; end: number } | { id: string; frame: number } => {
    const r = raw(d, clientX);
    const s = (f: number): number => (altKey ? f : snap(f));
    if (d.kind === 'marker') return { id: d.id, frame: Math.max(0, Math.min(duration - 1, s(d.frame + r))) };
    const wa = workArea ?? { start: 0, end: duration };
    if (d.mode === 'start') return { start: Math.max(0, Math.min(wa.end - 1, s(wa.start + r))), end: wa.end };
    // The end is exclusive; snapping works on the last frame shown, as the band draws it.
    if (d.mode === 'end') return { start: wa.start, end: Math.min(duration, Math.max(wa.start + 1, s(wa.end - 1 + r) + 1)) };
    const byStart = s(wa.start + r) - wa.start;
    const byEnd = s(wa.end - 1 + r) - (wa.end - 1);
    const delta = Math.max(-wa.start, Math.min(duration - wa.end, byStart !== r ? byStart : byEnd));
    return { start: wa.start + delta, end: wa.end + delta };
  };

  const begin = (d: Drag) => (event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    (event.currentTarget.closest('[data-strip-item]') as HTMLElement | null)?.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { ...d, x: event.clientX };
  };
  const move = (event: ReactPointerEvent<HTMLElement>): void => {
    const d = drag.current;
    if (!d) return;
    if (Math.abs(event.clientX - d.x) >= 3) d.moved = true;
    if (d.moved) setPreview(resolve(d, event.clientX, event.altKey));
  };
  const end = (event: ReactPointerEvent<HTMLElement>): void => {
    const d = drag.current;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setPreview(null);
    if (!d) return;
    if (!d.moved) {
      if (d.kind === 'marker') props.onGoTo(d.frame);
      return;
    }
    const r = resolve(d, event.clientX, event.altKey);
    if ('id' in r) {
      if (d.kind === 'marker' && r.frame !== d.frame) props.onMoveMarker(r.id, r.frame);
    } else if (d.kind === 'wa') {
      const wa = workArea ?? { start: 0, end: duration };
      if (d.mode === 'move') { if (r.start !== wa.start) props.onMoveWorkArea(r.start - wa.start); } else if (r.start !== wa.start || r.end !== wa.end) props.onSetWorkArea(r.start, r.end);
    }
  };
  const cancel = (): void => { drag.current = null; setPreview(null); };

  const arrowStep = (event: ReactKeyboardEvent): number => {
    const arrow = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    return arrow * (event.shiftKey ? 10 : 1);
  };
  const handled = (event: ReactKeyboardEvent): void => { event.preventDefault(); event.stopPropagation(); };

  const onBandKey = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const step = arrowStep(event);
    if (event.altKey && !event.ctrlKey && !event.metaKey && step !== 0) { handled(event); props.onMoveWorkArea(step); return; }
    if (event.key === 'Delete' || event.key === 'Backspace') { handled(event); props.onClearWorkArea(); }
  };

  const onMarkerKey = (m: CompositionMarker) => (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    const step = arrowStep(event);
    if (event.altKey && !event.ctrlKey && !event.metaKey && step !== 0) {
      handled(event);
      const frame = Math.max(0, Math.min(duration - 1, m.frame + step));
      if (frame !== m.frame) props.onMoveMarker(m.id, frame);
      return;
    }
    if (event.key === 'F2') { handled(event); setRenaming(m.id); return; }
    if (event.key === 'Delete' || event.key === 'Backspace') { handled(event); props.onRemoveMarker(m.id); return; }
    // Enter / Space are the button's own click (go to the marker); stop them reaching the panel.
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
  };

  const wa = preview && 'start' in preview ? preview : workArea;
  const dragging = drag.current?.kind === 'wa' && preview ? drag.current.mode : undefined;

  return (
    <div className={styles.markerStrip} role="group" aria-label="Work area and markers" data-testid="marker-strip">
      <div className={styles.markerStripCorner}>
        <span className={styles.markerStripLabel}>{wa ? `Work ${String(wa.start)}–${String(wa.end - 1)}` : 'Markers'}</span>
      </div>
      <div className={styles.markerStripLane}>
        {wa && (
          <div
            className={styles.workArea}
            data-strip-item
            data-testid="work-area"
            data-start={workArea?.start}
            data-end={workArea?.end}
            data-dragging={dragging}
            role="button"
            tabIndex={0}
            aria-roledescription="work area"
            aria-label={`Work area, frames ${String(wa.start)} to ${String(wa.end - 1)}`}
            aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Delete"
            title={`Work area ${String(wa.start)}–${String(wa.end - 1)}. Drag to slide, drag an edge to resize. Keys: B / N set start / end at the playhead, Alt+←/→ slide, Delete clear.`}
            style={{ left: xForFrame(wa.start), width: Math.max(4, xForFrame(wa.end) - xForFrame(wa.start)) }}
            onPointerDown={begin({ kind: 'wa', mode: 'move', x: 0, moved: false })}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={cancel}
            onKeyDown={onBandKey}
          >
            <span className={styles.workAreaHandle} data-edge="start" aria-hidden="true" onPointerDown={begin({ kind: 'wa', mode: 'start', x: 0, moved: false })} onPointerMove={move} onPointerUp={end} />
            <span className={styles.workAreaHandle} data-edge="end" aria-hidden="true" onPointerDown={begin({ kind: 'wa', mode: 'end', x: 0, moved: false })} onPointerMove={move} onPointerUp={end} />
          </div>
        )}
        {markers.map((m) => {
          const frame = preview && 'id' in preview && preview.id === m.id ? preview.frame : m.frame;
          if (renaming === m.id) {
            return (
              <input
                key={m.id}
                className={styles.markerRename}
                style={{ left: xForFrame(frame) }}
                defaultValue={m.name}
                maxLength={120}
                aria-label={`Name of the marker at frame ${String(m.frame)}`}
                // Opened by an explicit rename gesture (double-click or F2), so taking focus is expected.
                autoFocus
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === 'Enter') { props.onRenameMarker(m.id, event.currentTarget.value); setRenaming(null); }
                  if (event.key === 'Escape') setRenaming(null);
                }}
                onBlur={(event) => { props.onRenameMarker(m.id, event.currentTarget.value); setRenaming(null); }}
              />
            );
          }
          return (
            <button
              key={m.id}
              type="button"
              className={styles.marker}
              data-strip-item
              data-testid="timeline-marker"
              data-marker-id={m.id}
              data-frame={m.frame}
              style={{ left: xForFrame(frame) }}
              aria-label={`${markerLabel(m)} at frame ${String(m.frame)}`}
              aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight F2 Delete"
              title={`${m.name || 'Marker'} · frame ${String(m.frame)}. Click to go there, drag to move, double-click to rename. Keys: Alt+←/→ move, F2 rename, Delete remove.`}
              onPointerDown={begin({ kind: 'marker', id: m.id, frame: m.frame, x: 0, moved: false })}
              onPointerMove={move}
              onPointerUp={end}
              onPointerCancel={cancel}
              onClick={(event) => { if (event.detail === 0) props.onGoTo(m.frame); }}
              onDoubleClick={() => { setRenaming(m.id); }}
              onKeyDown={onMarkerKey(m)}
            >
              {m.name && <span className={styles.markerName}>{m.name}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
