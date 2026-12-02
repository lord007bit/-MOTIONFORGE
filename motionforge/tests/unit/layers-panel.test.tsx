/** @vitest-environment jsdom */
/**
 * R3.2 — the Layers panel's interaction contract, against a fake host. The document commands are
 * tested in `layer-commands.test.ts`; this checks that the panel picks the right targets, keys and
 * selection ranges, and that its keys do not leak to the app's global shortcuts (F2 is
 * "Rename project" globally).
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LayersPanel, type LayerRowData, type LayersPanelProps } from '../../apps/motionforge/src/features/workspace/LayersPanel.js';

afterEach(cleanup);

const LAYERS: LayerRowData[] = [
  { id: 'a', name: 'Solid 1', kind: 'solid', visible: true, locked: false },
  { id: 'b', name: 'Solid 2', kind: 'solid', visible: true, locked: false },
  { id: 'c', name: 'Title', kind: 'text', visible: false, locked: true },
  { id: 'd', name: 'Glow', kind: 'shape', visible: true, locked: false },
];

type Spies = { [K in keyof LayersPanelProps]: LayersPanelProps[K] extends (...a: infer A) => infer R ? ReturnType<typeof vi.fn<(...a: A) => R>> : never };

function Host({ spies, initial = [] as string[], canPaste = false, layers = LAYERS }: { spies: Partial<Spies>; initial?: string[]; canPaste?: boolean; layers?: LayerRowData[] }) {
  const [sel, setSel] = useState<{ ids: readonly string[]; anchor: string | null }>({ ids: initial, anchor: initial.at(-1) ?? null });
  return (
    <LayersPanel
      layers={layers}
      selectedIds={sel.ids}
      anchorId={sel.anchor}
      onSelectionChange={(ids, anchor) => { spies.onSelectionChange?.(ids, anchor); setSel({ ids, anchor: ids.length ? anchor : null }); }}
      onAddLayer={() => {}}
      durationFrames={120}
      onToggleVisibility={spies.onToggleVisibility ?? (() => {})}
      onToggleLock={spies.onToggleLock ?? (() => {})}
      onSetVisible={spies.onSetVisible ?? (() => {})}
      onRename={spies.onRename ?? (() => {})}
      onDelete={spies.onDelete ?? (() => {})}
      onDuplicate={spies.onDuplicate ?? (() => {})}
      onCopy={spies.onCopy ?? (() => {})}
      onPaste={spies.onPaste ?? (() => {})}
      canPaste={canPaste}
      onStep={spies.onStep ?? (() => {})}
      onMove={spies.onMove ?? (() => {})}
      onGroup={spies.onGroup ?? (() => {})}
      onUngroup={spies.onUngroup ?? (() => {})}
      {...(spies.onPrecompose ? { onPrecompose: spies.onPrecompose } : {})}
      {...(spies.onOpenComposition ? { onOpenComposition: spies.onOpenComposition } : {})}
      {...(spies.onSetMatte ? { onSetMatte: spies.onSetMatte } : {})}
    />
  );
}

const row = (name: RegExp) => screen.getByRole('row', { name });
const selectedNames = () => screen.getAllByRole('row').filter((r) => r.getAttribute('aria-selected') === 'true').map((r) => within(r).getAllByRole('gridcell')[1]!.textContent);

describe('LayersPanel — selection', () => {
  it('keeps the grid/row contract: rows in document order, names in the accessible name', () => {
    render(<Host spies={{}} />);
    const grid = screen.getByRole('grid', { name: 'Composition layers' });
    expect(within(grid).getAllByRole('row').map((r) => r.textContent)).toEqual([
      expect.stringContaining('Solid 1'), expect.stringContaining('Solid 2'), expect.stringContaining('Title'), expect.stringContaining('Glow'),
    ]);
  });

  it('click selects one, Ctrl-click toggles, Shift-click selects the range from the anchor', () => {
    render(<Host spies={{}} />);
    fireEvent.click(row(/Solid 2/));
    expect(selectedNames()).toEqual(['Solid 2']);
    fireEvent.click(row(/Glow/), { ctrlKey: true });
    expect(selectedNames()).toEqual(['Solid 2', 'Glow']);
    fireEvent.click(row(/Glow/), { metaKey: true });
    expect(selectedNames()).toEqual(['Solid 2']);
    fireEvent.click(row(/Glow/), { shiftKey: true });
    expect(selectedNames()).toEqual(['Solid 2', 'Title', 'Glow']);
    // The anchor stays put: a second Shift-click re-ranges from Solid 2, it does not extend.
    fireEvent.click(row(/Solid 1/), { shiftKey: true });
    expect(selectedNames()).toEqual(['Solid 1', 'Solid 2']);
  });

  it('arrow keys move focus and selection; Shift extends; Ctrl+A selects all', () => {
    render(<Host spies={{}} initial={['a']} />);
    row(/Solid 1/).focus();
    fireEvent.keyDown(row(/Solid 1/), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(row(/Solid 2/));
    expect(selectedNames()).toEqual(['Solid 2']);
    fireEvent.keyDown(row(/Solid 2/), { key: 'ArrowDown', shiftKey: true });
    expect(selectedNames()).toEqual(['Solid 2', 'Title']);
    fireEvent.keyDown(row(/Title/), { key: 'a', ctrlKey: true });
    expect(selectedNames()).toHaveLength(4);
  });

  it('only the anchor row is in the tab order (roving tabindex)', () => {
    render(<Host spies={{}} initial={['b']} />);
    expect(screen.getAllByRole('row').map((r) => r.tabIndex)).toEqual([-1, 0, -1, -1]);
  });
});

describe('LayersPanel — operations target the selection, or the row alone', () => {
  it('Delete acts on the whole selection when the focused row is selected', () => {
    const onDelete = vi.fn();
    render(<Host spies={{ onDelete }} initial={['a', 'd']} />);
    fireEvent.keyDown(row(/Glow/), { key: 'Delete' });
    expect(onDelete).toHaveBeenCalledWith(['a', 'd']);
  });

  it('a right-click on an unselected row selects it and the menu acts on it alone', () => {
    const onDuplicate = vi.fn();
    render(<Host spies={{ onDuplicate }} initial={['a', 'd']} />);
    fireEvent.contextMenu(row(/Solid 2/), { clientX: 10, clientY: 10 });
    expect(selectedNames()).toEqual(['Solid 2']);
    fireEvent.click(screen.getByRole('menuitem', { name: /^Duplicate/ }));
    expect(onDuplicate).toHaveBeenCalledWith(['b']);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('keyboard chords map to the commands and stop propagation', () => {
    const spies = { onDuplicate: vi.fn(), onCopy: vi.fn(), onPaste: vi.fn(), onStep: vi.fn(), onToggleLock: vi.fn() };
    const global = vi.fn();
    document.addEventListener('keydown', global);
    render(<Host spies={spies} initial={['b']} canPaste />);
    const r = row(/Solid 2/);
    fireEvent.keyDown(r, { key: 'd', ctrlKey: true });
    fireEvent.keyDown(r, { key: 'c', metaKey: true });
    fireEvent.keyDown(r, { key: 'v', ctrlKey: true });
    fireEvent.keyDown(r, { key: ']', ctrlKey: true });
    fireEvent.keyDown(r, { key: '[', ctrlKey: true });
    fireEvent.keyDown(r, { key: 'ArrowDown', altKey: true });
    fireEvent.keyDown(r, { key: 'l', ctrlKey: true });
    fireEvent.keyDown(r, { key: 'F2' });
    document.removeEventListener('keydown', global);
    expect(spies.onDuplicate).toHaveBeenCalledWith(['b']);
    expect(spies.onCopy).toHaveBeenCalledWith(['b']);
    expect(spies.onPaste).toHaveBeenCalledTimes(1);
    // The list is bottom-first: ] and Alt+↓ both move the row down the list, i.e. forward.
    expect(spies.onStep.mock.calls).toEqual([[['b'], 'up'], [['b'], 'down'], [['b'], 'up']]);
    expect(spies.onToggleLock).toHaveBeenCalledWith(['b']);
    expect(global).not.toHaveBeenCalled();
  });

  it('paste is disabled in the menu and inert on the key when the clipboard is empty', () => {
    const onPaste = vi.fn();
    render(<Host spies={{ onPaste }} initial={['a']} />);
    fireEvent.keyDown(row(/Solid 1/), { key: 'v', ctrlKey: true });
    expect(onPaste).not.toHaveBeenCalled();
    fireEvent.keyDown(row(/Solid 1/), { key: 'F10', shiftKey: true });
    expect((screen.getByRole('menuitem', { name: /Paste/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('the lock button toggles one layer and says what it will do', () => {
    const onToggleLock = vi.fn();
    render(<Host spies={{ onToggleLock }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Unlock Title' }));
    expect(onToggleLock).toHaveBeenCalledWith(['c']);
    expect(screen.getByRole('button', { name: 'Lock Solid 1' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('menu Hide on a mixed selection is one call for the whole selection; Show when all are hidden', () => {
    const onSetVisible = vi.fn();
    const onToggleVisibility = vi.fn();
    render(<Host spies={{ onSetVisible, onToggleVisibility }} initial={['b', 'c']} />);
    fireEvent.contextMenu(row(/Title/), { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide' }));
    expect(onSetVisible.mock.calls).toEqual([[['b', 'c'], false]]);
    fireEvent.contextMenu(row(/Solid 1/), { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide' }));
    fireEvent.click(row(/Title/));
    fireEvent.contextMenu(row(/Title/), { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Show' }));
    expect(onSetVisible.mock.calls.at(-1)).toEqual([['c'], true]);
    expect(onToggleVisibility).not.toHaveBeenCalled();
  });
});

describe('LayersPanel — inline rename', () => {
  it('F2 opens an editor; Enter commits the trimmed name; the global listener never sees the keys', () => {
    const onRename = vi.fn();
    const global = vi.fn();
    document.addEventListener('keydown', global);
    render(<Host spies={{ onRename }} initial={['b']} />);
    fireEvent.keyDown(row(/Solid 2/), { key: 'F2' });
    const input = screen.getByRole('textbox', { name: 'Layer name' });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: '  Background  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    document.removeEventListener('keydown', global);
    expect(onRename).toHaveBeenCalledWith('b', 'Background');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(global).not.toHaveBeenCalled();
  });

  it('Escape cancels; a blank or unchanged name commits nothing', () => {
    const onRename = vi.fn();
    render(<Host spies={{ onRename }} />);
    // Double-click anywhere on the row, not only on the name's text.
    fireEvent.doubleClick(row(/Glow/));
    let input = screen.getByRole('textbox', { name: 'Layer name' });
    fireEvent.change(input, { target: { value: 'Nope' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.doubleClick(screen.getByText('Glow'));
    input = screen.getByRole('textbox', { name: 'Layer name' });
    fireEvent.change(input, { target: { value: '   ' } });
    act(() => { input.blur(); });
    fireEvent.doubleClick(screen.getByText('Glow'));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Layer name' }), { key: 'Enter' });
    expect(onRename).not.toHaveBeenCalled();
  });

  it('double-clicking a toggle button does not open the editor', () => {
    render(<Host spies={{}} />);
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Lock Glow' }));
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('row keys are inert while renaming, so Delete edits the text instead of the document', () => {
    const onDelete = vi.fn();
    render(<Host spies={{ onDelete }} initial={['a']} />);
    fireEvent.keyDown(row(/Solid 1/), { key: 'F2' });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Delete' });
    expect(onDelete).not.toHaveBeenCalled();
  });
});

describe('LayersPanel — drag reorder', () => {
  const dataTransfer = () => ({ data: {} as Record<string, string>, setData(k: string, v: string) { this.data[k] = v; }, getData(k: string) { return this.data[k] ?? ''; }, effectAllowed: '', dropEffect: '' });
  // jsdom has no DragEvent, so fireEvent drops `clientY`; build a MouseEvent carrying both.
  const drag = (el: Element, type: 'dragover' | 'drop', dt: object, clientY: number) => {
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
    Object.defineProperty(ev, 'dataTransfer', { value: dt });
    act(() => { el.dispatchEvent(ev); });
  };
  const rect = (el: Element) => { el.getBoundingClientRect = () => ({ top: 100, bottom: 120, height: 20, left: 0, right: 200, width: 200, x: 0, y: 100, toJSON: () => ({}) }); };

  it('dropping on the lower half of a row lands above it in paint order, upper half below', () => {
    const onMove = vi.fn();
    render(<Host spies={{ onMove }} initial={['a']} />);
    const dt = dataTransfer();
    rect(row(/Glow/));
    fireEvent.dragStart(row(/Solid 1/), { dataTransfer: dt });
    drag(row(/Glow/), 'dragover', dt, 115);
    expect(row(/Glow/).getAttribute('data-drop')).toBe('after');
    drag(row(/Glow/), 'drop', dt, 115);
    expect(onMove).toHaveBeenCalledWith(['a'], 'd', 'above');
    expect(row(/Glow/).getAttribute('data-drop')).toBeNull();

    fireEvent.dragStart(row(/Solid 1/), { dataTransfer: dt });
    drag(row(/Glow/), 'dragover', dt, 102);
    drag(row(/Glow/), 'drop', dt, 102);
    expect(onMove).toHaveBeenLastCalledWith(['a'], 'd', 'below');
  });

  it('dropping a selection onto one of its own rows does nothing', () => {
    const onMove = vi.fn();
    render(<Host spies={{ onMove }} initial={['a', 'b']} />);
    const dt = dataTransfer();
    rect(row(/Solid 2/));
    fireEvent.dragStart(row(/Solid 1/), { dataTransfer: dt });
    drag(row(/Solid 2/), 'dragover', dt, 115);
    drag(row(/Solid 2/), 'drop', dt, 115);
    expect(onMove).not.toHaveBeenCalled();
  });
});

describe('LayersPanel — groups (R3.4)', () => {
  const NESTED: LayerRowData[] = [
    { id: 'g', name: 'Group 1', kind: 'group', visible: true, locked: false, depth: 0 },
    { id: 'x', name: 'Inner', kind: 'solid', visible: true, locked: false, parentId: 'g', parentName: 'Group 1', depth: 1 },
    { id: 'y', name: 'Outer', kind: 'solid', visible: true, locked: false, depth: 0 },
  ];

  it('indents by depth and tells screen readers which group a row is in', () => {
    render(<Host spies={{}} layers={NESTED} />);
    expect(row(/Inner/).getAttribute('data-depth')).toBe('1');
    expect(row(/Inner/).style.getPropertyValue('--layer-depth')).toBe('1');
    expect(row(/Inner/).textContent).toContain(', in Group 1');
    expect(row(/Outer/).textContent).not.toContain(', in');
  });

  it('Ctrl+G groups the selection; Ctrl+Shift+G ungroups only the groups in it', () => {
    const onGroup = vi.fn();
    const onUngroup = vi.fn();
    render(<Host spies={{ onGroup, onUngroup }} layers={NESTED} initial={['g', 'y']} />);
    fireEvent.keyDown(row(/Outer/), { key: 'g', ctrlKey: true });
    expect(onGroup).toHaveBeenCalledWith(['g', 'y']);
    fireEvent.keyDown(row(/Outer/), { key: 'G', ctrlKey: true, shiftKey: true });
    expect(onUngroup).toHaveBeenCalledWith(['g']);
  });

  it('Ungroup is disabled in the menu when no group is targeted, and inert on the key', () => {
    const onUngroup = vi.fn();
    render(<Host spies={{ onUngroup }} layers={NESTED} initial={['y']} />);
    fireEvent.keyDown(row(/Outer/), { key: 'G', ctrlKey: true, shiftKey: true });
    expect(onUngroup).not.toHaveBeenCalled();
    fireEvent.contextMenu(row(/Outer/), { clientX: 1, clientY: 1 });
    expect((screen.getByRole('menuitem', { name: /Ungroup/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('menuitem', { name: /Group layer/ }));
  });
});

describe('precomps in the Layers panel (R3.6)', () => {
  const WITH_REF: LayerRowData[] = [...LAYERS, { id: 'p', name: 'Precomp 2', kind: 'composition-ref', visible: true, locked: false }];

  it('the menu precomposes the selection', () => {
    const onPrecompose = vi.fn();
    render(<Host spies={{ onPrecompose }} initial={['a', 'b']} layers={WITH_REF} />);
    fireEvent.contextMenu(row(/Solid 2/), { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole('menuitem', { name: /^Precompose 2 layers/ }));
    expect(onPrecompose).toHaveBeenCalledWith(['a', 'b']);
  });

  it('a precomp row offers Open composition in its menu and on Mod+Enter; other rows do not', () => {
    const onOpenComposition = vi.fn();
    render(<Host spies={{ onOpenComposition }} layers={WITH_REF} />);
    fireEvent.contextMenu(row(/Precomp 2/), { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole('menuitem', { name: /^Open composition/ }));
    expect(onOpenComposition).toHaveBeenCalledWith('p');
    fireEvent.keyDown(row(/Precomp 2/), { key: 'Enter', ctrlKey: true });
    expect(onOpenComposition).toHaveBeenCalledTimes(2);
    fireEvent.contextMenu(row(/Solid 1/), { clientX: 5, clientY: 5 });
    expect(screen.queryByRole('menuitem', { name: /^Open composition/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    fireEvent.keyDown(row(/Solid 1/), { key: 'Enter', ctrlKey: true });
    expect(onOpenComposition).toHaveBeenCalledTimes(2);
  });
});

describe('track mattes in the Layers panel (R5.3)', () => {
  it('the row menu offers every mode from the layer above, and No track matte only when one is set', () => {
    const onSetMatte = vi.fn();
    render(<Host spies={{ onSetMatte }} />);
    fireEvent.contextMenu(row(/Solid 1/), { clientX: 5, clientY: 5 });
    expect((screen.getByRole('menuitem', { name: /No track matte/ }) as HTMLButtonElement).disabled).toBe(true);
    for (const label of ['Alpha matte', 'Alpha inverted', 'Luma matte', 'Luma inverted']) {
      expect(screen.getByRole('menuitem', { name: `${label} from “Solid 2”` })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('menuitem', { name: 'Luma matte from “Solid 2”' }));
    expect(onSetMatte).toHaveBeenCalledWith('a', { layerId: 'b', mode: 'luma' });    // A middle row prefers the layer directly above it in paint order (the next row), not the one below.
    fireEvent.contextMenu(row(/Solid 2/), { clientX: 5, clientY: 5 });
    expect(screen.getByRole('menuitem', { name: 'Alpha matte from “Title”' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /from “Solid 1”/ })).toBeNull();
  });

  it('the top layer falls back to the layer below; a multi-selection gets no matte items', () => {
    const onSetMatte = vi.fn();
    render(<Host spies={{ onSetMatte }} initial={['a', 'b']} />);
    fireEvent.contextMenu(row(/Solid 1/), { clientX: 5, clientY: 5 });
    expect(screen.queryByRole('menuitem', { name: /matte from/ })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    cleanup();
    render(<Host spies={{ onSetMatte }} />);
    fireEvent.contextMenu(row(/Glow/), { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Alpha matte from “Title”' }));
    expect(onSetMatte).toHaveBeenCalledWith('d', { layerId: 'c', mode: 'alpha' });
  });

  it('a matted row shows a badge naming the mode and source; the source row is tagged; the badge menu changes or clears it', () => {
    const onSetMatte = vi.fn();
    const layers: LayerRowData[] = LAYERS.map((l) => (l.id === 'a' ? { ...l, matte: { layerId: 'd', mode: 'alpha-inverted' } } : l));
    render(<Host spies={{ onSetMatte }} layers={layers} />);
    const badge = screen.getByTestId('layer-matte-a');
    expect(badge.getAttribute('aria-label')).toBe('Track matte: Alpha inverted from Glow. Change');
    expect(screen.getByTestId('layer-matte-source-d')).toBeTruthy();
    expect(screen.queryByTestId('layer-matte-source-b')).toBeNull();
    fireEvent.click(badge);
    const menu = screen.getByRole('menu', { name: 'Track matte' });
    // Only matte items: the badge menu is not the row menu.
    expect(within(menu).queryByRole('menuitem', { name: /^Duplicate/ })).toBeNull();
    // The current matte's source is kept when the mode changes, and the current mode is ticked.
    expect(within(menu).getByRole('menuitem', { name: '✓ Alpha inverted from “Glow”' })).toBeTruthy();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Luma matte from “Glow”' }));
    expect(onSetMatte).toHaveBeenLastCalledWith('a', { layerId: 'd', mode: 'luma' });
    fireEvent.click(screen.getByTestId('layer-matte-a'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'No track matte' }));
    expect(onSetMatte).toHaveBeenLastCalledWith('a', null);
    // Clicking the badge does not change the selection.
    expect(selectedNames()).toEqual([]);
  });

  it('without a matte handler there are no matte items and no badge', () => {
    const layers: LayerRowData[] = LAYERS.map((l) => (l.id === 'a' ? { ...l, matte: { layerId: 'd', mode: 'alpha' } } : l));
    render(<Host spies={{}} layers={layers} />);
    expect(screen.queryByTestId('layer-matte-a')).toBeNull();
    fireEvent.contextMenu(row(/Solid 1/), { clientX: 5, clientY: 5 });
    expect(screen.queryByRole('menuitem', { name: /matte/i })).toBeNull();
  });
});
