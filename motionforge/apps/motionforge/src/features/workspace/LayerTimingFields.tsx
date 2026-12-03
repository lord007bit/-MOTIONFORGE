/**
 * Exact timing entry for the selected layer (R4.4): in point, out point and — for a precomp layer —
 * the frame its content starts at. The numeric twin of the timeline bar's trim and slip drags.
 *
 * In and Out are shown as the first and **last** frame the layer is visible (inclusive), as the bar's
 * label reads; the document's out point is exclusive, so Out = outPoint − 1. A field commits on Enter
 * or blur; Escape restores the shown value.
 */
import { NumberField } from '@mf/ui';
import styles from './LayerTimingFields.module.css';

export interface LayerTimingFieldsProps {
  readonly start: number;
  /** Exclusive end. */
  readonly end: number;
  readonly playhead: number;
  readonly isPrecomp: boolean;
  readonly startFrame: number;
  readonly disabledReason: string | null;
  readonly onTrim: (edge: 'in' | 'out', frame: number) => void;
  readonly onSetStartFrame: (frame: number) => void;
}

/**
 * A whole-frame field: the shared `@mf/ui` number field (R8.1), rounded to a frame. It was a text
 * input of its own; the shared one adds arrow-key stepping (Shift ×10), scrubbing on the label and
 * the spinbutton role, and keeps Enter / blur to commit and Escape to restore.
 */
function FrameField({ label, value, disabled, onCommit }: { label: string; value: number; disabled: boolean; onCommit: (v: number) => void }) {
  return (
    <div className={styles.field}>
      <NumberField
        label={label}
        value={value}
        precision={0}
        step={1}
        disabled={disabled}
        onCommit={(v) => { const frame = Math.round(v); if (frame !== value) onCommit(frame); }}
      />
    </div>
  );
}

export function LayerTimingFields({ start, end, playhead, isPrecomp, startFrame, disabledReason, onTrim, onSetStartFrame }: LayerTimingFieldsProps) {
  const disabled = disabledReason !== null;
  return (
    <div className={styles.timing} data-testid="layer-timing">
      {disabledReason && <p className={styles.note}>{disabledReason}</p>}
      <div className={styles.row}>
        <FrameField label="In frame" value={start} disabled={disabled} onCommit={(v) => { onTrim('in', v); }} />
        <button type="button" disabled={disabled} onClick={() => { onTrim('in', playhead); }}>In at playhead</button>
      </div>
      <div className={styles.row}>
        <FrameField label="Out frame" value={end - 1} disabled={disabled} onCommit={(v) => { onTrim('out', v + 1); }} />
        <button type="button" disabled={disabled} onClick={() => { onTrim('out', playhead + 1); }}>Out at playhead</button>
      </div>
      <p className={styles.note}>{`Visible for ${String(end - start)} frame${end - start === 1 ? '' : 's'}.`}</p>
      {isPrecomp && (
        <div className={styles.row}>
          <FrameField label="Content starts at frame" value={startFrame} disabled={disabled} onCommit={onSetStartFrame} />
        </div>
      )}
    </div>
  );
}
