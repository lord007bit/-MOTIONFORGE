import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MenuItem } from './Menu.js';

export interface ContextMenuProps {
  /** Accessible name of the menu, e.g. “Layer actions”. */
  readonly label: string;
  readonly items: readonly MenuItem[];
  /** Viewport coordinates of the pointer, or of the focused element for a keyboard open. */
  readonly at: { readonly x: number; readonly y: number };
  /** Called on Escape, Tab, an outside pointer-down, or after an item runs. */
  readonly onClose: () => void;
  /** Where focus goes back to when the menu closes (the row it was opened on). */
  readonly returnFocusTo?: HTMLElement | null;
}

/**
 * A menu opened at a point: right-click, the ContextMenu key or Shift+F10 (R3.2).
 *
 * The keyboard model is the menu button's, so the two cannot drift: focus moves to the first
 * enabled item, Up/Down/Home/End move, Enter or Space activates, Escape closes. Focus returns to
 * `returnFocusTo`, which keeps keyboard users on the row they were working on. The menu is kept
 * inside the viewport, flipping above or to the left of the point when it would not fit.
 */
export function ContextMenu({ label, items, at, onClose, returnFocusTo }: ContextMenuProps) {
  const menuId = useId();
  const menuRef = useRef<HTMLUListElement>(null);
  const firstEnabled = Math.max(0, items.findIndex((i) => !i.disabled));
  const [activeIndex, setActiveIndex] = useState(firstEnabled);
  const [position, setPosition] = useState({ left: at.x, top: at.y });

  useLayoutEffect(() => {
    const rect = menuRef.current?.getBoundingClientRect();
    const width = rect?.width ?? 220;
    const height = rect?.height ?? 200;
    const left = at.x + width + 8 > window.innerWidth ? Math.max(8, at.x - width) : at.x;
    const top = at.y + height + 8 > window.innerHeight ? Math.max(8, at.y - height) : at.y;
    setPosition({ left, top });
  }, [at.x, at.y]);

  useEffect(() => {
    document.getElementById(`${menuId}-item-${String(activeIndex)}`)?.focus();
  }, [activeIndex, menuId]);

  const close = (restoreFocus = true): void => {
    onClose();
    if (restoreFocus) returnFocusTo?.focus();
  };

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      if (!menuRef.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => { document.removeEventListener('pointerdown', onPointerDown); };
  }, [onClose]);

  const activate = (item: MenuItem): void => {
    if (item.disabled) return;
    close();
    item.onSelect();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLUListElement>): void => {
    // The menu owns the keyboard while open: nothing reaches the row or the global shortcuts.
    event.stopPropagation();
    const enabled = items.map((i, idx) => (i.disabled ? -1 : idx)).filter((i) => i >= 0);
    const pos = enabled.indexOf(activeIndex);
    if (event.key === 'ArrowDown' && enabled.length > 0) {
      event.preventDefault();
      setActiveIndex(enabled[(pos + 1) % enabled.length]!);
    } else if (event.key === 'ArrowUp' && enabled.length > 0) {
      event.preventDefault();
      setActiveIndex(enabled[(pos - 1 + enabled.length) % enabled.length]!);
    } else if (event.key === 'Home' && enabled.length > 0) {
      event.preventDefault();
      setActiveIndex(enabled[0]!);
    } else if (event.key === 'End' && enabled.length > 0) {
      event.preventDefault();
      setActiveIndex(enabled.at(-1)!);
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      close();
    }
  };

  return createPortal(
    <ul
      ref={menuRef}
      className="mf-menu"
      id={menuId}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => { e.preventDefault(); }}
      style={{ position: 'fixed', width: 'max-content', left: position.left, top: position.top, maxWidth: 'calc(100vw - 16px)', maxHeight: 'calc(100vh - 16px)', overflowY: 'auto' }}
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
    </ul>,
    document.body,
  );
}
