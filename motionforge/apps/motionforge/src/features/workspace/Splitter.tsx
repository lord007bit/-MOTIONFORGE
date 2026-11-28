import { useCallback, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import styles from './Splitter.module.css';

/**
 * A one-dimensional resize handle between two workspace regions.
 *
 * ## Why not a `<input type="range">`
 *
 * A range input is a value control with its own visual language (a track, a thumb) and its own
 * expected behaviour (click anywhere to jump). A splitter is a seam between two surfaces that
 * happens to be draggable. Rendering one as the other promises an interaction the product does not
 * have. `role="separator"` is the ARIA role built for exactly this, and with `aria-valuenow` plus
 * arrow-key handling it is fully operable without a pointer — which is the part a bare `<div>` on
 * `pointermove` never has.
 *
 * ## The keyboard contract
 *
 * Focus the handle, then arrows move it: 8 px per press, 32 px with Shift. `Home` and `End` go to
 * the minimum and maximum. This is the same convention as a native sash in a desktop editor, and it
 * is why the handle is in the tab order at all — a drag-only splitter makes dock sizing
 * mouse-only, which fails WCAG 2.2 SC 2.1.1 for any workspace whose layout can be changed.
 *
 * ## Pointer capture
 *
 * As with `NumberField`: capture means a drag that ends outside the window still ends. The gesture
 * is recorded in a ref because a `pointermove` handler closing over React state would compare
 * against the position at the time the handler was created.
 */

export interface SplitterProps {
  readonly orientation: 'vertical' | 'horizontal';
  /** Current size in px, for `aria-valuenow`. */
  readonly value: number;
  readonly min: number;
  readonly max: number;
  /** Called continuously during a drag and once per keyboard press. */
  readonly onChange: (value: number) => void;
  readonly label: string;
  readonly testId?: string;
  /** Which side the growing region is on, so dragging the right way grows it. */
  readonly invert?: boolean;
}

const STEP = 8;
const COARSE = 32;

export function Splitter({ orientation, value, min, max, onChange, label, testId, invert = false }: SplitterProps) {
  const drag = useRef<{ pointerId: number; start: number; startValue: number } | null>(null);
  const vertical = orientation === 'vertical';

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {
        pointerId: event.pointerId,
        start: vertical ? event.clientX : event.clientY,
        startValue: value,
      };
      event.currentTarget.focus();
    },
    [vertical, value],
  );

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const session = drag.current;
      if (!session || session.pointerId !== event.pointerId) return;
      const current = vertical ? event.clientX : event.clientY;
      const delta = (current - session.start) * (invert ? -1 : 1);
      onChange(session.startValue + delta);
    },
    [invert, onChange, vertical],
  );

  const end = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (drag.current && drag.current.pointerId !== event.pointerId) return;
    drag.current = null;
  }, []);

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const back = vertical ? 'ArrowLeft' : 'ArrowUp';
      const forward = vertical ? 'ArrowRight' : 'ArrowDown';
      let next: number | null = null;
      if (event.key === back) next = value - (event.shiftKey ? COARSE : STEP);
      else if (event.key === forward) next = value + (event.shiftKey ? COARSE : STEP);
      else if (event.key === 'Home') next = min;
      else if (event.key === 'End') next = max;
      if (next === null) return;
      event.preventDefault();
      onChange(Math.min(max, Math.max(min, (invert ? value - (next - value) : next))));
    },
    [invert, max, min, onChange, value, vertical],
  );

  return (
    <div
      className={styles[vertical ? 'vertical' : 'horizontal']}
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={onKeyDown}
      data-testid={testId}
    >
      <span className={styles['grip']} aria-hidden="true" />
    </div>
  );
}
