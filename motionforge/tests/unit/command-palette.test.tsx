/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CommandPalette } from '../../apps/motionforge/src/features/workspace/Dialogs.js';
import { APP_COMMANDS, PANEL_SHORTCUTS, TIMELINE_SHORTCUTS } from '../../apps/motionforge/src/commands/registry.js';

/**
 * R4 UX track: "a keyboard map shown in the command palette". The palette lists every runnable,
 * visible command with its chord, runs one with Enter or a click, and searches the keyboard map of
 * every panel — the same lists the shortcuts dialog shows, so the two cannot drift.
 */
afterEach(cleanup);

function setup(hasProject = true) {
  const onRun = vi.fn();
  const onClose = vi.fn();
  render(<CommandPalette open onClose={onClose} onRun={onRun} context={{ hasProject, dirty: false }} />);
  const input = screen.getByRole('combobox', { name: 'Search commands and shortcuts' });
  return { onRun, onClose, input, options: () => screen.queryAllByRole('option').map((o) => o.textContent ?? '') };
}

describe('command palette', () => {
  it('lists every visible command it can run, with its chord, and none that are hidden', () => {
    const { options } = setup();
    const expected = APP_COMMANDS.filter((c) => !c.hidden && c.id !== 'help.commandPalette');
    expect(options()).toHaveLength(expected.length);
    expect(options().some((o) => o.includes('Undo') && o.includes('Ctrl+Z'))).toBe(true);
    expect(options().some((o) => o.includes('Toggle layer visibility'))).toBe(false);
  });

  it('leaves out commands disabled without a project', () => {
    const { options } = setup(false);
    expect(options().some((o) => o.includes('Save project'))).toBe(false);
    expect(options().some((o) => o.includes('New project'))).toBe(true);
  });

  it('filters by every word, and ↓ / Enter runs the highlighted command after closing', () => {
    const { input, options, onRun, onClose } = setup();
    fireEvent.change(input, { target: { value: 'toggle panel' } });
    expect(options().map((o) => o.replace(/^View/, '').replace(/Ctrl\+\d$/, ''))).toEqual([
      'Toggle left panels', 'Toggle right panels', 'Toggle bottom panel',
    ]);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[1]!.getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[1]!.id);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledWith('view.toggleRight');
    // ↑ from the first wraps to the last.
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(screen.getAllByRole('option')[2]!.getAttribute('aria-selected')).toBe('true');
  });

  it('focus starts in the search field', () => {
    const { input } = setup();
    expect(document.activeElement).toBe(input);
  });

  it('a click runs a command', () => {
    const { onRun } = setup();
    fireEvent.click(screen.getByRole('option', { name: /Toggle theme/ }));
    expect(onRun).toHaveBeenCalledWith('theme.toggle');
  });

  it('shows every panel’s keyboard map, filtered by the same search', () => {
    const { input } = setup();
    const map = screen.getByRole('region', { name: 'Keyboard map' });
    const rows = PANEL_SHORTCUTS.reduce((n, g) => n + g.shortcuts.length, 0);
    expect(map.querySelectorAll('dt')).toHaveLength(rows);

    fireEvent.change(input, { target: { value: 'marker' } });
    const markerRows = TIMELINE_SHORTCUTS.filter((s) => s.label.toLowerCase().includes('marker'));
    expect(markerRows.length).toBeGreaterThan(0);
    expect(screen.getByRole('region', { name: 'Keyboard map' }).querySelectorAll('dt')).toHaveLength(markerRows.length);
    // A search with no command match says so but still shows the map.
    expect(screen.getByText('No command matches.')).toBeTruthy();

    fireEvent.change(input, { target: { value: 'zzz-nothing' } });
    expect(screen.queryByRole('region', { name: 'Keyboard map' })).toBeNull();
  });
});
