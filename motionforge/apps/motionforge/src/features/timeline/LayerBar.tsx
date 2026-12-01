/**
 * A layer's time bar (R4.4): the span `[inPoint, outPoint)` drawn on its timeline row.
 *
 * Pointer: drag the body to move the layer in time; drag an edge handle to trim that edge; Ctrl/⌘
 * drag the body of a precomp layer to slip its content. Snapping as for keys (Alt disables).
 *
 * Keyboard (the bar is focusable — the keyboard equivalent of every drag above):
 *   Alt+← / Alt+→            move 1 frame (Shift: 10)
 *   Alt+[ / Alt+]            trim the in / out point to the playhead
 *   Ctrl+Alt+← / Ctrl+Alt+→  slip a precomp's content 1 frame (Shift: 10)
 *   Enter / Space            select the layer
 *
 * The bar previews a drag locally and commits once on release, so a drag is one undo entry.
 */
import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { Layer } from '@mf/doc';
import styles from './Timeline.module.css';

export interface LayerBarProps {
  readonly layer: Layer;
  readonly start: number;
  readonly end: number;
  readonly zoom: number;
  readonly playhead: number;
  readonly selected: boolean;
  /** Lane-relative x of a frame. */
  readonly xForFrame: (frame: number) => number;
  /** Snap a frame to nearby targets (the bar's own layer excluded). */
  readonly snap: (frame: number) => number;
  readonly onSelect: (additive: boolean) => void;
  readonly onMove: (delta: number) => void;
  readonly onTrim: (edge: 'in' | 'out', frame: number) => void;
  readonly onSlip: (delta: number) => void;
}

type Mode = 'move' | 'in' | 'out' | 'slip';

export function LayerBar({ layer, start, end, zoom, playhead, selected, xForFrame, snap, onSelect, onMove, onTrim, onSlip }: LayerBarProps) {
  const drag = useRef<{ mode: Mode; x: number; moved: boolean; additive: boolean } | null>(null);
  const [preview, setPreview] = useState<{ mode: Mode; delta: number } | null>(null);
  const isPrecomp = layer.kind === 'composition-ref';

  const deltaFor = (d: { readonly x: number }, mode: Mode, clientX: number, altKey: boolean): number => {
    const raw = Math.round((clientX - d.x) / zoom);
    if (altKey || mode === 'slip') return raw;
    if (mode === 'in') return snap(start + raw) - start;
    if (mode === 'out') return snap(end + raw) - end;
    // Moving: snap whichever edge lands nearer a target.
    const byStart = snap(start + raw) - start;
    const byEnd = snap(end + raw) - end;
    return byStart !== raw ? byStart : byEnd;
  };

  const down = (mode: Mode) => (event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    (event.currentTarget.closest('[data-layer-bar]') as HTMLElement | null)?.focus({ preventScroll: true });
    const m: Mode = mode === 'move' && isPrecomp && (event.ctrlKey || event.metaKey) ? 'slip' : mode;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { mode: m, x: event.clientX, moved: false, additive: event.shiftKey };
  };
  const move = (event: ReactPointerEvent<HTMLElement>): void => {
    const d = drag.current;
    if (!d) return;
    const delta = deltaFor(d, d.mode, event.clientX, event.altKey);
    if (Math.abs(event.clientX - d.x) >= 3) d.moved = true;
    if (d.moved) setPreview({ mode: d.mode, delta });
  };
  const up = (event: ReactPointerEvent<HTMLElement>): void => {
    const d = drag.current;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setPreview(null);
    if (!d) return;
    if (!d.moved) { onSelect(d.additive); return; }
    const delta = deltaFor(d, d.mode, event.clientX, event.altKey);
    if (delta === 0) return;
    if (d.mode === 'move') onMove(delta);
    else if (d.mode === 'slip') onSlip(delta);
    else onTrim(d.mode, (d.mode === 'in' ? start : end) + delta);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const mod = event.ctrlKey || event.metaKey;
    const arrow = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    const handled = (): void => { event.preventDefault(); event.stopPropagation(); };
    if (event.altKey && arrow !== 0) {
      handled();
      const step = arrow * (event.shiftKey ? 10 : 1);
      if (mod) onSlip(step);
      else onMove(step);
      return;
    }
    if (event.altKey && !mod && (event.code === 'BracketLeft' || event.code === 'BracketRight')) {
      handled();
      onTrim(event.code === 'BracketLeft' ? 'in' : 'out', event.code === 'BracketLeft' ? playhead : playhead + 1);
      return;
    }
    if (!event.altKey && !mod && (event.key === 'Enter' || event.key === ' ')) {
      handled();
      onSelect(event.shiftKey);
    }
  };

  // Preview: what the bar will look like if the drag is released here.
  let s = start;
  let e = end;
  if (preview?.mode === 'move') { s += preview.delta; e += preview.delta; }
  if (preview?.mode === 'in') s = Math.min(e - 1, Math.max(0, s + preview.delta));
  if (preview?.mode === 'out') e = Math.max(s + 1, e + preview.delta);
  const left = xForFrame(s);
  const width = Math.max(4, xForFrame(e) - left);
  const slip = preview?.mode === 'slip' ? preview.delta : 0;

  return (
    <div
      className={styles.layerBar}
      data-layer-bar={layer.id}
      data-testid="layer-bar"
      data-selected={selected}
      data-start={start}
      data-end={end}
      data-dragging={preview ? preview.mode : undefined}
      style={{ left, width }}
      role="button"
      tabIndex={0}
      aria-roledescription="layer time bar"
      aria-label={`${layer.name} time bar, frames ${String(start)} to ${String(end - 1)}${isPrecomp ? `, content starts at frame ${String(layer.startFrame ?? 0)}` : ''}`}
      aria-keyshortcuts={`Alt+ArrowLeft Alt+ArrowRight Alt+[ Alt+]${isPrecomp ? ' Control+Alt+ArrowLeft Control+Alt+ArrowRight' : ''}`}
      title={`${layer.name}: ${String(start)}–${String(end - 1)}. Drag to move, drag an edge to trim${isPrecomp ? ', Ctrl+drag to slip' : ''}. Keys: Alt+←/→ move, Alt+[ / Alt+] trim to playhead${isPrecomp ? ', Ctrl+Alt+←/→ slip' : ''}.`}
      onPointerDown={down('move')}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => { drag.current = null; setPreview(null); }}
      onKeyDown={onKeyDown}
    >
      <span className={styles.barHandle} data-edge="in" aria-hidden="true" onPointerDown={down('in')} onPointerMove={move} onPointerUp={up} />
      {slip !== 0 && <span className={styles.barSlip}>{`slip ${slip > 0 ? '+' : ''}${String(slip)}`}</span>}
      <span className={styles.barHandle} data-edge="out" aria-hidden="true" onPointerDown={down('out')} onPointerMove={move} onPointerUp={up} />
    </div>
  );
}
