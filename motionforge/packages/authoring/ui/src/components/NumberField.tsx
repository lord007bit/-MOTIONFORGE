import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

/**
 * A numeric field built for continuous editing: drag the label to scrub, use the arrow keys to
 * step, type to set an exact value.
 *
 * ## Why this exists at all
 *
 * Before this component every panel had its own `<input type="number">`, and each one committed
 * on every keystroke. Typing `0.25` into a property therefore wrote three undo entries — `0`,
 * `0.2`, `0.25` — and the user's second undo left the value at `0.2`, which is a value they never
 * chose. The audit recorded that as "no numeric scrub, no drag-to-change on any number field"
 * (UI §3.9); the deeper problem was that these fields had no concept of an *interaction* as
 * distinct from a keystroke.
 *
 * ## The commit model
 *
 * `onCommit` is called **once per completed interaction**:
 *
 * - **Drag** — on release, with the final value. A cancelled drag (Escape, or the pointer being
 *   cancelled) never calls it at all.
 * - **Typing** — on blur or Enter, if the value changed. Not on every character.
 * - **Arrow keys** — once per keypress, because each one is a deliberate discrete step.
 *
 * That model is what lets the caller route a single `history.run(...)` per gesture without the
 * component knowing anything about undo. The component owns *when an edit is finished*; the caller
 * owns *what finishing means*.
 *
 * ## Why pointer capture rather than document listeners
 *
 * A scrub that ends outside the window must still end. `setPointerCapture` delivers the `pointerup`
 * to this element no matter where the pointer is, and fires `pointercancel` if the browser takes
 * the pointer away — so there is no path where the drag stays live and the next pointer move
 * rewrites the property. A document-level `mousemove`/`mouseup` pair loses that guarantee on
 * touch and on a context menu.
 */

export interface NumberFieldProps {
  readonly label: string;
  /**
   * Accessible name of the input, when the visible label leans on its context (a property tree
   * shows "Position X" under a "Transform" heading; the input is named "Transform Position X").
   * Default: `label`.
   */
  readonly ariaLabel?: string;
  readonly value: number;
  readonly onCommit: (value: number) => void;
  /** Lower bound. Values are clamped on commit, not while typing. */
  readonly min?: number;
  readonly max?: number;
  /** Arrow-key increment. Shift multiplies it by `coarseMultiplier`. */
  readonly step?: number;
  /** How much one pixel of horizontal drag changes the value. */
  readonly perPixel?: number;
  readonly coarseMultiplier?: number;
  /** Decimal places shown when not being edited. */
  readonly precision?: number;
  /** Appended inside the field, e.g. `px`, `°`, `%`. */
  readonly unit?: string;
  readonly disabled?: boolean;
  readonly testId?: string;
  /** The input's id, when a caller needs a stable one (the node graph's `param-<name>`). */
  readonly id?: string;
  /** Accessible description of what the field controls, shown on hover. */
  readonly title?: string;
  /**
   * Called on every intermediate drag value.
   *
   * Optional, and deliberately *not* the commit path: a caller that wants a live preview during a
   * scrub passes this, and it must not write to history. Without it a scrub shows nothing until
   * release, which for a position field means dragging a layer you cannot see move.
   */
  readonly onScrub?: (value: number) => void;
  /**
   * Called once when a scrub begins, before the first `onScrub`.
   *
   * A caller that previews live and records one undo entry needs to know where the gesture started.
   * Passing it as a separate callback keeps the whole thing inside this component's pointer
   * bookkeeping: the caller learns the gesture boundaries but never has to track pointer state of
   * its own, which is how duplicate history entries get created.
   */
  readonly onScrubStart?: (() => void) | undefined;
  /**
   * Called once when a scrub ends, whether or not the value changed.
   *
   * This must be a callback of its own rather than something the caller infers from `onCommit`,
   * because the two conditions are genuinely different: when the caller previews live, the final
   * value has *already* been delivered through `onScrub`, so `onCommit` correctly does nothing — and
   * a gesture left open by that would be closed by nothing at all. The component closes its own
   * gesture boundaries; the caller never has to reason about pointer state.
   */
  readonly onScrubEnd?: (() => void) | undefined;
}

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

/** Trim float noise from arithmetic (`0.1 + 0.2` and a drag landing on 1e-17). */
const tidy = (v: number, precision: number): number => Number.parseFloat(v.toFixed(precision + 2));

export function NumberField({
  label,
  ariaLabel,
  value,
  onCommit,
  min = Number.NEGATIVE_INFINITY,
  max = Number.POSITIVE_INFINITY,
  step = 1,
  perPixel,
  coarseMultiplier = 10,
  precision = 2,
  unit,
  disabled = false,
  testId,
  id: givenId,
  title,
  onScrub,
  onScrubStart,
  onScrubEnd,
}: NumberFieldProps) {
  const autoId = useId();
  const id = givenId ?? autoId;
  const [draft, setDraft] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  // React state updates are batched: Enter's native blur can re-enter before draft clears.
  const draftConsumed = useRef(false);

  /**
   * Drag state in a ref, not in state.
   *
   * A pointermove handler that read `startX` from React state would use the value captured when
   * the handler was created, so every move would compute the delta against the *first* render's
   * origin. The ref is the mutable gesture record; the state above exists only to style the
   * dragging affordance.
   */
  const drag = useRef<{
    pointerId: number;
    startX: number;
    startValue: number;
    last: number;
    moved: boolean;
  } | null>(null);

  const display = draft ?? (Number.isFinite(value) ? formatValue(value, precision) : '');
  const scrubPerPixel = perPixel ?? step;

  const commit = useCallback(
    (raw: number) => {
      if (!Number.isFinite(raw)) return;
      const next = clamp(tidy(raw, precision), min, max);
      if (next !== value) onCommit(next);
    },
    [onCommit, precision, value, min, max],
  );

  const endDrag = useCallback(
    (cancelled: boolean) => {
      const session = drag.current;
      drag.current = null;
      setDragging(false);
      if (!session) return;
      if (cancelled) {
        /* Escape or a lost pointer: put the value back and close the gesture as a cancellation. */
        onScrub?.(session.startValue);
        onScrubEnd?.();
        return;
      }
      if (session.moved) {
        /*
         * `commit` is guarded on `next !== value`, and with a live `onScrub` the value prop has
         * already caught up — so this is usually a no-op. It still matters for a caller that
         * previews without a gesture. The end callback fires unconditionally, because the gesture
         * must close on every completed drag even when there is nothing left to write.
         */
        commit(session.last);
        onScrubEnd?.();
      }
    },
    [commit, onScrub, onScrubEnd],
  );

  /**
   * A drag that is live when the component unmounts (selection changes mid-scrub) must not leave
   * a pending commit behind. Ending it without committing is the only safe choice: the document
   * the caller would write into is no longer the one on screen.
   */
  useEffect(() => () => { drag.current = null; }, []);

  const onPointerDown = (event: PointerEvent<HTMLElement>): void => {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startValue: Number.isFinite(value) ? value : 0,
      last: Number.isFinite(value) ? value : 0,
      moved: false,
    };
    setDragging(true);
  };

  const onPointerMove = (event: PointerEvent<HTMLElement>): void => {
    const session = drag.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const dx = event.clientX - session.startX;
    /**
     * A 3 px dead zone before the gesture counts as a drag.
     *
     * Without it a click on the label — which users do to reach the field — nudged the value by a
     * pixel of hand tremor and committed it. Three pixels is enough to separate intent from
     * jitter without making the control feel sticky.
     */
    if (!session.moved && Math.abs(dx) < 3) return;
    if (!session.moved) onScrubStart?.();
    session.moved = true;
    const scale = event.shiftKey ? coarseMultiplier : 1;
    const next = clamp(tidy(session.startValue + dx * scrubPerPixel * scale, precision), min, max);
    session.last = next;
    onScrub?.(next);
    setDraft(formatValue(next, precision));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (disabled) return;
    if (event.key === 'Escape' && drag.current) {
      event.preventDefault();
      const session = drag.current;
      drag.current = null;
      setDragging(false);
      setDraft(null);
      onScrub?.(session.startValue);
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const delta = (event.key === 'ArrowUp' ? 1 : -1) * step * (event.shiftKey ? coarseMultiplier : 1);
      const base = Number.isFinite(value) ? value : 0;
      commit(base + delta);
    }
  };

  const onBlurCommit = (): void => {
    if (draft === null || draftConsumed.current) return;
    draftConsumed.current = true;
    const parsed = Number.parseFloat(draft);
    setDraft(null);
    if (!Number.isFinite(parsed)) return;
    commit(parsed);
  };

  return (
    <div className="mf-number" data-dragging={dragging} data-disabled={disabled}>
      <label
        className="mf-number-label"
        htmlFor={id}
        title={title}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => { endDrag(false); }}
        onPointerCancel={() => { endDrag(true); }}
        onKeyDown={onKeyDown}
        tabIndex={disabled ? -1 : 0}
        data-testid={testId ? `${testId}-scrub` : undefined}
      >
        {label}
      </label>
      <div className="mf-number-inputWrap">
        <input
          id={id}
          className="mf-number-input"
          type="text"
          inputMode="decimal"
          role="spinbutton"
          aria-valuenow={Number.isFinite(value) ? value : undefined}
          aria-valuemin={Number.isFinite(min) ? min : undefined}
          aria-valuemax={Number.isFinite(max) ? max : undefined}
          aria-label={ariaLabel ?? label}
          disabled={disabled}
          value={display}
          data-testid={testId}
          onChange={(event) => { draftConsumed.current = false; setDraft(event.target.value); }}
          onBlur={onBlurCommit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              onBlurCommit();
              event.currentTarget.blur();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              draftConsumed.current = true;
              setDraft(null);
              event.currentTarget.blur();
            } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault();
              const delta = (event.key === 'ArrowUp' ? 1 : -1) * step * (event.shiftKey ? coarseMultiplier : 1);
              const base = Number.isFinite(value) ? value : 0;
              commit(base + delta);
            }
          }}
        />
        {unit ? <span className="mf-number-unit" aria-hidden="true">{unit}</span> : null}
      </div>
    </div>
  );
}

/**
 * Format without trailing zeros beyond the requested precision.
 *
 * `toFixed` alone renders `50.00` in a field the user set to `50`, which reads as spurious
 * precision and makes the value look measured to a tolerance it does not have. Trailing zeros are
 * removed, but the decimal point goes with them so `2.5` stays `2.5`.
 */
function formatValue(value: number, precision: number): string {
  const fixed = value.toFixed(precision);
  return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
}
