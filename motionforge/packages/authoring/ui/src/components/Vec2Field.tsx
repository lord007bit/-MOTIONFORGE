import { NumberField } from './NumberField.js';

export interface Vec2FieldProps {
  /** Group label; the two fields are named “<label> X” and “<label> Y”. */
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly onCommit: (x: number, y: number) => void;
  readonly step?: number;
  readonly precision?: number;
  readonly min?: number;
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly title?: string;
}

/**
 * A 2-D value as two scrubbable number fields in a labelled group.
 *
 * Each axis commits on its own, carrying the other axis unchanged, so one edit is one undo entry
 * and the caller always receives a complete pair.
 */
export function Vec2Field({ label, x, y, onCommit, step = 1, precision = 1, min, disabled = false, testId, title }: Vec2FieldProps) {
  const common = { step, precision, disabled, ...(min === undefined ? {} : { min }), ...(title ? { title } : {}) };
  return (
    <fieldset className="mf-vec2-field" {...(testId ? { 'data-testid': testId } : {})}>
      <legend className="mf-field-label">{label}</legend>
      <NumberField {...common} label={`${label} X`} value={x} onCommit={(v) => { onCommit(v, y); }} {...(testId ? { testId: `${testId}-x` } : {})} />
      <NumberField {...common} label={`${label} Y`} value={y} onCommit={(v) => { onCommit(x, v); }} {...(testId ? { testId: `${testId}-y` } : {})} />
    </fieldset>
  );
}
