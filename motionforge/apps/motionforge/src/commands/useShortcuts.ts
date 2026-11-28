/**
 * Global keyboard layer. A single listener at the document level maps chords to
 * command ids, so shortcuts cannot drift per component. Editable targets are
 * excluded so typing in a field never triggers a command.
 */
import { useEffect } from 'react';
import { APP_COMMANDS, eventToChord, type AppCommandId } from './registry.js';

const isEditable = (target: EventTarget | null): boolean => {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
};

export function useShortcuts(run: (id: AppCommandId) => void, enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isEditable(event.target)) return;
      if (document.querySelector('[role="dialog"]')) return; // dialogs own the keyboard

      const chord = eventToChord(event);
      if (!chord) return;

      // "Shift+?" arrives as Shift+/ on most layouts.
      const normalised = chord === 'Shift+/' ? 'Shift+?' : chord;
      const command = APP_COMMANDS.find((c) => c.chord === normalised);
      if (!command) return;
      event.preventDefault();
      run(command.id);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('keydown', onKeyDown); };
  }, [run, enabled]);
}
