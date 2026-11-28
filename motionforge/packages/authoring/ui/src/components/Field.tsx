import { useId, type InputHTMLAttributes } from 'react';

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  readonly label: string;
  readonly hint?: string;
  readonly error?: string;
}

/** Labelled text input with hint/error wiring and correct aria relationships. */
export function TextField({ label, hint, error, className, ...rest }: TextFieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={['mf-field', className].filter(Boolean).join(' ')}>
      <label className="mf-field-label" htmlFor={id}>{label}</label>
      <input
        {...rest}
        id={id}
        className="mf-input"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
      />
      {hint && !error && <span className="mf-field-hint" id={hintId}>{hint}</span>}
      {error && <span className="mf-field-error" id={errorId} role="alert">{error}</span>}
    </div>
  );
}
