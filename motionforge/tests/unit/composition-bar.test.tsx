/** @vitest-environment jsdom */
/**
 * R3.5/R3.6 UI contracts: the composition tabs (WAI-ARIA tabs, inline rename), the breadcrumb, the
 * place-as-layer control with the cycle guard, the settings dialog, and the R3 ColorField. The
 * document edits behind them are tested in `composition-commands.test.ts`.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ColorField, normaliseHex } from '@mf/ui';
import type { CompositionSettings } from '@mf/doc';
import { CompositionBar, CompositionSettingsDialog, type CompositionBarProps } from '../../apps/motionforge/src/features/workspace/CompositionBar.js';
import { checkCompositionSettings } from '../../apps/motionforge/src/commands/compositionCommands.js';
import { documentColourToHex, hexToDocumentColour } from '../../apps/motionforge/src/app/colour-hex.js';

afterEach(cleanup);

const COMPS = [
  { id: 'main', name: 'Main' },
  { id: 'logo', name: 'Logo' },
  { id: 'pre', name: 'Precomp 2' },
];

function bar(over: Partial<CompositionBarProps> = {}) {
  const props: CompositionBarProps = {
    compositions: COMPS,
    activeId: 'main',
    trail: [],
    placeOptions: [
      { id: 'logo', name: 'Logo', blocked: null },
      { id: 'pre', name: 'Precomp 2', blocked: '“Precomp 2” already contains “Main”' },
    ],
    onOpen: vi.fn(),
    onExitTo: vi.fn(),
    onCreate: vi.fn(),
    onRename: vi.fn(),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
    onSettings: vi.fn(),
    onPlace: vi.fn(),
    ...over,
  };
  render(<CompositionBar {...props} />);
  return props;
}

describe('composition tabs', () => {
  it('is a tablist with one tab stop on the active composition', () => {
    bar();
    const tabs = within(screen.getByRole('tablist', { name: 'Compositions' })).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Main', 'Logo', 'Precomp 2']);
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1]);
  });

  it('opens a composition on click, and with arrow keys (wrapping), Home and End', () => {
    const p = bar();
    fireEvent.click(screen.getByRole('tab', { name: 'Logo' }));
    expect(p.onOpen).toHaveBeenLastCalledWith('logo');
    const main = screen.getByRole('tab', { name: 'Main' });
    fireEvent.keyDown(main, { key: 'ArrowLeft' });
    expect(p.onOpen).toHaveBeenLastCalledWith('pre');
    fireEvent.keyDown(main, { key: 'ArrowRight' });
    expect(p.onOpen).toHaveBeenLastCalledWith('logo');
    fireEvent.keyDown(main, { key: 'End' });
    expect(p.onOpen).toHaveBeenLastCalledWith('pre');
    fireEvent.keyDown(main, { key: 'Home' });
    expect(p.onOpen).toHaveBeenLastCalledWith('main');
  });

  it('renames inline with F2 or double-click; Enter commits, Escape cancels', () => {
    const p = bar();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Main' }), { key: 'F2' });
    const input = screen.getByRole('textbox', { name: 'Composition name' });
    fireEvent.change(input, { target: { value: 'Hero' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(p.onRename).toHaveBeenCalledWith('main', 'Hero');

    fireEvent.doubleClick(screen.getByRole('tab', { name: 'Logo' }));
    const again = screen.getByRole('textbox', { name: 'Composition name' });
    fireEvent.change(again, { target: { value: 'Nope' } });
    fireEvent.keyDown(again, { key: 'Escape' });
    expect(p.onRename).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('textbox', { name: 'Composition name' })).toBeNull();
  });

  it('keeps the keys it handles from the document-level shortcuts (F2 is also "Rename project…")', () => {
    bar();
    const global = vi.fn();
    document.addEventListener('keydown', global);
    try {
      const main = screen.getByRole('tab', { name: 'Main' });
      for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End', 'F2']) fireEvent.keyDown(main, { key });
      expect(global).not.toHaveBeenCalled();
      expect(screen.getByRole('textbox', { name: 'Composition name' })).toBeTruthy();
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Composition name' }), { key: 'Escape' });
      global.mockClear(); // the inline editor's keys may bubble: the shortcut layer ignores editable targets
      fireEvent.keyDown(screen.getByRole('tab', { name: 'Main' }), { key: 'a' });
      expect(global).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('keydown', global);
    }
  });

  it('names the actions after the active composition', () => {
    const p = bar({ activeId: 'logo' });
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate composition Logo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete composition Logo' }));
    fireEvent.click(screen.getByRole('button', { name: /New composition/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Composition settings' }));
    expect(p.onDuplicate).toHaveBeenCalledWith('logo');
    expect(p.onDelete).toHaveBeenCalledWith('logo');
    expect(p.onCreate).toHaveBeenCalledTimes(1);
    expect(p.onSettings).toHaveBeenCalledTimes(1);
  });
});

describe('breadcrumb', () => {
  it('is absent at the top level', () => {
    bar({ trail: [{ id: 'main', name: 'Main' }] });
    expect(screen.queryByRole('navigation', { name: 'Composition path' })).toBeNull();
  });

  it('shows the path when nested; earlier crumbs go back, the last is the current page', () => {
    const p = bar({ activeId: 'pre', trail: [{ id: 'main', name: 'Main' }, { id: 'logo', name: 'Logo' }, { id: 'pre', name: 'Precomp 2' }] });
    const nav = screen.getByRole('navigation', { name: 'Composition path' });
    fireEvent.click(within(nav).getByRole('button', { name: 'Main' }));
    expect(p.onExitTo).toHaveBeenCalledWith('main');
    expect(within(nav).getByText('Precomp 2').getAttribute('aria-current')).toBe('page');
    expect(within(nav).queryByRole('button', { name: 'Precomp 2' })).toBeNull();
  });
});

describe('place as layer (cycle guard)', () => {
  it('offers a composition that would nest the active one only as a disabled, explained option', () => {
    bar();
    const select = screen.getByLabelText(/Composition to place in Main/) as HTMLSelectElement;
    const pre = [...select.options].find((o) => o.value === 'pre')!;
    expect(pre.disabled).toBe(true);
    expect(pre.textContent).toBe('Precomp 2 (contains this one)');
    expect(pre.title).toMatch(/already contains/);
  });

  it('places the chosen composition, and is disabled until one is chosen', () => {
    const p = bar();
    const button = screen.getByRole('button', { name: 'Place as a layer' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Composition to place in Main/), { target: { value: 'logo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place Logo as a layer' }));
    expect(p.onPlace).toHaveBeenCalledWith('logo');
  });
});

describe('composition settings dialog', () => {
  const SETTINGS: CompositionSettings = { width: 1920, height: 1080, fpsNumerator: 30, fpsDenominator: 1, durationFrames: 300, background: { r: 0, g: 0, b: 0, a: 1 } };
  const open = (onConfirm = vi.fn()) => {
    render(
      <CompositionSettingsDialog
        open
        name="Main"
        settings={SETTINGS}
        toHex={(c) => documentColourToHex(c, 'srgb')}
        fromHex={(h, a) => hexToDocumentColour(h, 'srgb', a)}
        check={checkCompositionSettings}
        onCancel={() => {}}
        onConfirm={onConfirm}
      />,
    );
    return onConfirm;
  };

  it('a preset sets the exact NTSC ratio, and Apply returns it unrounded', () => {
    const confirm = open();
    expect(screen.getByRole('dialog', { name: 'Composition settings — Main' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Frame rate'), { target: { value: '29.97' } });
    expect((screen.getByLabelText('Frames') as HTMLInputElement).value).toBe('30000');
    expect((screen.getByLabelText('per seconds') as HTMLInputElement).value).toBe('1001');
    fireEvent.change(screen.getByLabelText('Duration (frames)'), { target: { value: '600' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(confirm).toHaveBeenCalledWith({ ...SETTINGS, fpsNumerator: 30000, fpsDenominator: 1001, durationFrames: 600 });
  });

  it('a custom ratio shows as “Custom ratio”, and bad values are named on their fields instead of applied', () => {
    const confirm = open();
    fireEvent.change(screen.getByLabelText('Frames'), { target: { value: '7' } });
    expect((screen.getByLabelText('Frame rate') as HTMLSelectElement).value).toBe('custom');
    fireEvent.change(screen.getByLabelText('Width'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Width').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getAllByRole('alert').map((a) => a.textContent).join(' ')).toMatch(/Width must be a whole number/);
  });
});

describe('ColorField and colour conversion', () => {
  it('commits a typed hex once, on Enter, normalised; rejects a malformed one with a message', () => {
    const commit = vi.fn();
    render(<ColorField label="Colour" value="#000000" onCommit={commit} />);
    const box = screen.getByLabelText('Colour');
    fireEvent.change(box, { target: { value: 'FF8800' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(commit).toHaveBeenCalledWith('#ff8800');
    fireEvent.change(box, { target: { value: '#12' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert').textContent).toMatch(/six hex digits/);
  });

  it('the swatch commits on the native change event only, not on every movement', () => {
    const commit = vi.fn();
    render(<ColorField label="Colour" value="#000000" onCommit={commit} />);
    const swatch = screen.getByLabelText('Colour picker') as HTMLInputElement;
    fireEvent.input(swatch, { target: { value: '#111111' } });
    fireEvent.input(swatch, { target: { value: '#222222' } });
    expect(commit).not.toHaveBeenCalled();
    act(() => { swatch.dispatchEvent(new Event('change', { bubbles: false })); });
    expect(commit).toHaveBeenCalledWith('#222222');
  });

  it('round-trips hex through a linear project without darkening, and passes sRGB through', () => {
    expect(normaliseHex(' #ABCDEF ')).toBe('#abcdef');
    expect(normaliseHex('abc')).toBeNull();
    for (const hex of ['#000000', '#7f7f7f', '#3366ff', '#ffffff']) {
      expect(documentColourToHex(hexToDocumentColour(hex, 'linear'), 'linear')).toBe(hex);
      expect(documentColourToHex(hexToDocumentColour(hex, 'srgb'), 'srgb')).toBe(hex);
    }
    // Mid grey: sRGB 0.5 is linear ≈ 0.214 — storing 0.5 in a linear project would be too bright.
    expect(hexToDocumentColour('#808080', 'linear').r).toBeCloseTo(0.216, 2);
    expect(hexToDocumentColour('#808080', 'srgb').r).toBeCloseTo(0.502, 3);
  });
});
