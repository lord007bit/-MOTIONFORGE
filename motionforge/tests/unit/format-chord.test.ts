/**
 * BUG-08 — shortcut labels. `formatChord` used `String.replace`, which only replaces the first
 * match, so a two-modifier chord kept a literal `+` on macOS ("⌘⇧+Z").
 */
import { describe, expect, it } from 'vitest';
import { APP_COMMANDS, formatChord } from '../../apps/motionforge/src/commands/registry.js';

describe('formatChord (BUG-08)', () => {
  it('renders every separator on macOS, not just the first', () => {
    expect(formatChord('Mod+Shift+Z', true)).toBe('⌘⇧Z');
    expect(formatChord('Mod+Shift+L', true)).toBe('⌘⇧L');
    expect(formatChord('Mod+Alt+Shift+K', true)).toBe('⌘⌥⇧K');
  });

  it('keeps separators and spells Ctrl elsewhere', () => {
    expect(formatChord('Mod+Shift+Z', false)).toBe('Ctrl+Shift+Z');
    expect(formatChord('Shift+?', false)).toBe('Shift+?');
  });

  it('treats a trailing plus as the plus key', () => {
    expect(formatChord('Mod++', false)).toBe('Ctrl++');
    expect(formatChord('Mod++', true)).toBe('⌘+');
  });

  it('never leaves a stray separator in any registered chord on macOS', () => {
    for (const command of APP_COMMANDS) {
      if (!command.chord || command.chord.endsWith('++')) continue;
      expect(formatChord(command.chord, true)).not.toContain('+');
    }
  });
});
