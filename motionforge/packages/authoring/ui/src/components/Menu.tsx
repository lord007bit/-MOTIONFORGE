import { useCallback, useEffect, useLayoutEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, type ButtonVariant } from './Button.js';

export interface MenuItem {
  readonly id: string;
  readonly label: string;
  readonly shortcut?: string;
  readonly disabled?: boolean;
  readonly separatorBefore?: boolean;
  readonly onSelect: () => void;
}

export interface MenuProps {
  readonly label: string;
  readonly items: readonly MenuItem[];
  readonly variant?: ButtonVariant;
  readonly size?: 'sm' | 'md';
}

/**
 * Menu button with real keyboard behaviour: Enter/Space opens and focuses the
 * first item, Up/Down move, Home/End jump, Enter activates, Escape closes and
 * returns focus to the trigger. Rendered as a plain list of buttons so it works
 * without a popover-polyfill.
 */
export function Menu({ label, items, variant = 'ghost', size = 'sm' }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const menuRef = useRef<HTMLUListElement>(null);
  const [position, setPosition] = useState({ left: 8, top: 32, maxHeight: 200 });
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = triggerRef.current?.getBoundingClientRect();
      if (!anchor) return;
      const top = Math.max(8, Math.min(anchor.bottom + 4, window.innerHeight - 32));
      const width = menuRef.current?.getBoundingClientRect().width ?? 220;
      setPosition({ left: Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)), top,
        maxHeight: Math.max(24, window.innerHeight - top - 8) });
    };
    place();window.addEventListener('resize', place);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    if (menuRef.current) observer?.observe(menuRef.current);
    return () => { window.removeEventListener('resize', place); observer?.disconnect(); };
  }, [open]);
  useEffect(() => {
    if (open) document.getElementById(`${menuId}-item-${activeIndex}`)?.focus();
  }, [open, activeIndex, menuId]);

  const close = useCallback((restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node) && !menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => { document.removeEventListener('pointerdown', onPointerDown); };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const firstEnabled = items.findIndex((i) => !i.disabled);
    setActiveIndex(firstEnabled < 0 ? 0 : firstEnabled);
  }, [open, items]);

  const activate = (item: MenuItem): void => {
    if (item.disabled) return;
    close();
    item.onSelect();
  };

  const onMenuKeyDown = (event: React.KeyboardEvent<HTMLUListElement>): void => {
    const enabledIdx = items.map((i, idx) => (i.disabled ? -1 : idx)).filter((i) => i >= 0);
    if (enabledIdx.length === 0) return;
    const pos = enabledIdx.indexOf(activeIndex);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex(enabledIdx[(pos + 1) % enabledIdx.length]!);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex(enabledIdx[(pos - 1 + enabledIdx.length) % enabledIdx.length]!);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(enabledIdx[0]!);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(enabledIdx.at(-1)!);
    } else if (event.key === 'Tab') {
      close(); // Native Tab then advances from the restored trigger.
    } else if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      close();
    }
  };

  const activeItemId = open ? `${menuId}-item-${String(activeIndex)}` : undefined;

  return (
    <div className="mf-menu-root" ref={rootRef}>
      <Button
        ref={triggerRef}
        variant={variant}
        size={size}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => { setOpen((v) => !v); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
            if (!open) { e.preventDefault(); setOpen(true); }
          }
        }}
      >
        {label}
        <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true" focusable="false" style={{ opacity: 0.6 }}>
          <path d="M1 2.5L4 5.5L7 2.5" stroke="currentColor" strokeWidth="1.2" fill="none" />
        </svg>
      </Button>
      {open && createPortal(
        <ul
          ref={menuRef}
          style={{ position: 'fixed', width: 'max-content', left: position.left, top: position.top, maxHeight: position.maxHeight, maxWidth: 'calc(100vw - 16px)', overflowY: 'auto' }}
          className="mf-menu"
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          aria-activedescendant={activeItemId}
        >
          {items.map((item, index) => (
            <li key={item.id} role="none">
              {item.separatorBefore && <div className="mf-menu-separator" role="separator" />}
              <button
                type="button"
                id={`${menuId}-item-${String(index)}`}
                role="menuitem"
                className="mf-menu-item"
                data-active={index === activeIndex}
                disabled={item.disabled}
                tabIndex={-1}
                onMouseEnter={() => { if (!item.disabled) setActiveIndex(index); }}
                onClick={() => { activate(item); }}
              >
                <span>{item.label}</span>
                {item.shortcut && <span className="mf-menu-shortcut">{item.shortcut}</span>}
              </button>
            </li>
          ))}
        </ul>, document.body
      )}
    </div>
  );
}
