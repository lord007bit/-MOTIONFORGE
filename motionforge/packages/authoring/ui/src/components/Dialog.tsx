import { useEffect, useRef, useState, type ReactNode } from 'react';
import { IconButton } from './IconButton.js';

export interface DialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
}

/**
 * Modal dialog: focus is moved in on open and restored on close, Escape
 * closes, and the backdrop is a real button-free scrim so the dialog itself
 * keeps focus. Full focus-trap libraries are not needed for a single modal.
 */
export function Dialog({ open, title, onClose, children, footer }: DialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  /**
   * The latest `onClose`, read when Escape is pressed. Callers pass inline arrows, so it changes on
   * every parent render; the focus effect below must not depend on it, or each render would pull
   * focus back to the first control (BUG-49).
   */
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    restoreRef.current = document.activeElement as HTMLElement | null;
    const node = dialogRef.current;
    // Content can name its own initial focus (`data-autofocus`, e.g. a search field); otherwise
    // the first focusable element.
    const focusable = node?.querySelector<HTMLElement>('[data-autofocus]') ?? node?.querySelector<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    (focusable ?? node)?.focus();

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { event.stopPropagation(); onCloseRef.current(); }
      if (event.key !== 'Tab' || !node) return;
      const items = [...node.querySelectorAll<HTMLElement>(
        'button:not(:disabled), [href], input:not(:disabled), select, textarea, [tabindex]:not([tabindex="-1"])',
      )];
      const first = items[0];
      const last = items.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      restoreRef.current?.focus();
    };
  }, [open]);

  /**
   * Whether the body scrolls (R8.2). A body that scrolls but holds nothing focusable — the keyboard
   * shortcuts list — cannot be scrolled from the keyboard at all, so then the body itself takes
   * focus (arrow keys and Page Up / Down scroll it). Only then: a body that fits adds no tab stop.
   */
  const bodyRef = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const body = bodyRef.current;
    if (!open || !body) return;
    const measure = (): void => { setScrolls(body.scrollHeight > body.clientHeight + 1 || body.scrollWidth > body.clientWidth + 1); };
    measure();
    if (typeof ResizeObserver === 'undefined') return; // measured once (jsdom, very old engines)
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    for (const child of body.children) observer.observe(child);
    return () => { observer.disconnect(); };
  }, [open, children]);

  if (!open) return null;

  return (
    <div className="mf-dialog-backdrop">
      <div
        className="mf-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mf-dialog-title"
        ref={dialogRef}
        tabIndex={-1}
      >
        <header className="mf-dialog-header">
          <h2 className="mf-dialog-title" id="mf-dialog-title">{title}</h2>
          <IconButton label="Close dialog" onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
              <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.5" fill="none" />
            </svg>
          </IconButton>
        </header>
        <div
          className="mf-dialog-body"
          ref={bodyRef}
          {...(scrolls ? { tabIndex: 0, role: 'region', 'aria-label': `${title} (scrolls)` } : {})}
        >
          {children}
        </div>
        {footer && <footer className="mf-dialog-footer">{footer}</footer>}
      </div>
    </div>
  );
}
