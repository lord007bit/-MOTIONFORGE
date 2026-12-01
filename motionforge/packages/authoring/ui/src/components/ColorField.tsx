import { useEffect, useId, useRef, useState } from 'react';

export interface ColorFieldProps {
  readonly label: string;
  /** `#rrggbb`, sRGB. The caller converts from and to its own colour space. */
  readonly value: string;
  /** Called once per finished choice — not on every movement inside the picker. */
  readonly onCommit: (hex: string) => void;
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly title?: string;
}

const HEX = /^#?([0-9a-f]{6})$/i;

/** `#rrggbb` lower-case, or `null` when `text` is not a six-digit hex colour. */
export function normaliseHex(text: string): string | null {
  const m = HEX.exec(text.trim());
  return m ? `#${m[1]!.toLowerCase()}` : null;
}

/**
 * A colour as a swatch (the platform picker) plus its hex value as text.
 *
 * Two inputs because each alone fails someone: the swatch is the fast path for a pointer but the
 * platform picker is awkward from a keyboard and screen reader, and a hex box alone hides the
 * colour. Both commit the same value.
 *
 * The picker's React `onChange` fires on every movement while it is open; committing there would
 * leave dozens of undo entries for one choice. So the swatch previews locally and commits on the
 * native `change` event, which fires once when the choice is made.
 */
export function ColorField({ label, value, onCommit, disabled = false, testId, title }: ColorFieldProps) {
  const id = useId();
  const swatch = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(value);
  const [text, setText] = useState(value);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => { setDraft(value); setText(value); setInvalid(false); }, [value]);

  useEffect(() => {
    const el = swatch.current;
    if (!el) return undefined;
    const commit = (): void => {
      const hex = normaliseHex(el.value);
      if (hex && hex !== value) onCommit(hex);
    };
    el.addEventListener('change', commit);
    return () => { el.removeEventListener('change', commit); };
  }, [onCommit, value]);

  const commitText = (): void => {
    const hex = normaliseHex(text);
    if (!hex) { setInvalid(true); return; }
    setInvalid(false);
    if (hex !== value) onCommit(hex);
  };

  return (
    <div className="mf-field mf-color-field" {...(testId ? { 'data-testid': testId } : {})}>
      <label className="mf-field-label" htmlFor={`${id}-hex`}>{label}</label>
      <div className="mf-color-field-row">
        <input
          ref={swatch}
          type="color"
          className="mf-color-swatch"
          aria-label={`${label} picker`}
          value={draft}
          disabled={disabled}
          {...(title ? { title } : {})}
          onChange={(e) => { setDraft(e.currentTarget.value); setText(e.currentTarget.value); }}
        />
        <input
          id={`${id}-hex`}
          className="mf-input mf-mono"
          value={text}
          disabled={disabled}
          spellCheck={false}
          maxLength={7}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${id}-error` : undefined}
          onChange={(e) => { setText(e.currentTarget.value); setInvalid(false); }}
          onBlur={commitText}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); commitText(); }
            if (e.key === 'Escape') { setText(value); setInvalid(false); }
          }}
        />
      </div>
      {invalid ? <span className="mf-field-error" id={`${id}-error`} role="alert">Use six hex digits, like #3366ff.</span> : null}
    </div>
  );
}
