/**
 * Layers panel.
 *
 * Split out of `ProjectPanel.tsx` in Stage 5, when the project panel grew row
 * actions and portable files and stopped being about layers at all. The markup is
 * accessible grid semantics — the e2e specs address rows by `role="row"` inside
 * `aria-labelledby="layers-panel-title"`, and that contract is deliberately stable:
 * rows in document order, `aria-selected` on each, the layer's name in its row.
 *
 * ## R3.2: layer operations
 *
 * Every operation here is a callback into a pure command in `commands/layerCommands.ts`, run
 * through history as one undo entry. The panel owns only presentation state — which row is being
 * renamed, where a drag would drop, whether the context menu is open — and the selection *range*
 * arithmetic, because only the panel knows the order rows are shown in.
 *
 * - **Selection**: click selects; Ctrl/⌘-click toggles; Shift-click selects the range from the
 *   anchor. Arrow keys move and select, Shift+Arrow extends, Ctrl/⌘+A selects all.
 * - **Actions** act on the selection when the row they start from is selected, otherwise on that
 *   row alone — the rule every file manager uses, so a right-click never surprises.
 * - **Keyboard** (focus in the list): Delete/Backspace, F2 rename, Ctrl/⌘+D duplicate,
 *   Ctrl/⌘+C / V copy and paste, Ctrl/⌘+] / [ bring forward / send backward (also Alt+↓ / ↑,
 *   which move the row down / up the list as shown), Ctrl/⌘+L lock, Shift+F10 or the menu key
 *   for the context menu. Handled keys stop here, so F2 renames the layer rather than the project.
 * - **Rows are listed bottom-first** (document order), so moving a row *down* the list brings the
 *   layer *forward* in paint order. The insertion line shows exactly where a drop lands.
 *
 * ## R5.3: track mattes
 *
 * The context menu (and Shift+F10) offers the four matte modes; the matte is the layer directly
 * above in paint order — the After Effects convention — or the layer's current matte if it has
 * one. A matted row shows a badge naming the mode and the matte layer; pressing the badge opens the
 * same choices. A layer used as a matte is tagged "matte" (it is hidden: a matte is a stencil).
 * Picking any other layer as the matte is done in the Inspector's Effects section.
 */
import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { ContextMenu, EmptyState, Menu, Panel, type MenuItem } from '@mf/ui';
import { formatChord } from '../../commands/registry.js';
import { TRACK_MATTE_MODES } from '../../commands/matteCommands.js';
import type { TrackMatteMode } from '@mf/doc';
import { Icon, type IconName } from '../../lib/icons.js';
import styles from './Panels.module.css';

/**
 * Layer kind → glyph.
 *
 * A colour dot alone cannot be read by someone who has trouble telling the hues
 * apart, and the kind is the single most useful fact about a row. The dot carries
 * the kind colour; the icon carries the kind. Both are decorative — the row's
 * accessible name already says the kind in words.
 */
const KIND_ICON: Record<string, IconName> = {
  shape: 'Shape',
  text: 'Text',
  image: 'Image',
  particle: 'Particle',
  scene3d: 'Cube',
  solid: 'Solid',
  group: 'Group',
  'composition-ref': 'Project',
};
const kindIcon = (kind: string): IconName => KIND_ICON[kind] ?? 'Shape';

export interface LayerRowData {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly visible: boolean;
  readonly locked?: boolean;
  /** Set when the layer is in a group. */
  readonly parentId?: string | null;
  /** Nesting depth (0 at the composition root); indents the row. */
  readonly depth?: number;
  /** The parent group's name, read out to screen readers ("in Group 1"). */
  readonly parentName?: string;
  readonly inPoint?: number;
  readonly outPoint?: number;
  /** The layer's track matte (R5.3). */
  readonly matte?: { readonly layerId: string; readonly mode: TrackMatteMode } | undefined;
}

/** Where a drop lands, in paint order: `below` the target draws under it, `above` over it. */
export type DropPosition = 'above' | 'below';

export interface LayersPanelProps {
  readonly layers: readonly LayerRowData[];
  readonly selectedIds: readonly string[];
  /** Replace the selection; `anchorId` is the layer the Inspector edits and ranges start from. */
  readonly onSelectionChange: (layerIds: readonly string[], anchorId: string) => void;
  readonly anchorId: string | null;
  readonly onAddLayer: () => void;
  /**
   * Every layer kind the document can create, in one place.
   *
   * Before this the panel had a single `Add` button that always made a solid, so
   * the only way to get a shape, text or particle layer was to already have one
   * selected — the inspector that offers "New particle layer" only renders for a
   * particle selection. A menu that lists the real constructors fixes that and is
   * the discoverable entry point the brief asks for.
   */
  readonly addLayerItems?: readonly { readonly id: string; readonly label: string; readonly onSelect: () => void }[] | undefined;
  /** The composition's duration, shown for layers without in/out points. */
  readonly durationFrames: number;
  /** Toggle document visibility. Must dispatch a real, undoable document command. */
  readonly onToggleVisibility: (id: string) => void;
  readonly onToggleLock: (ids: readonly string[]) => void;
  /** Show or hide several layers as one undo entry (the context menu on a selection). */
  readonly onSetVisible: (ids: readonly string[], visible: boolean) => void;
  readonly onRename: (id: string, name: string) => void;
  readonly onDelete: (ids: readonly string[]) => void;
  readonly onDuplicate: (ids: readonly string[]) => void;
  readonly onCopy: (ids: readonly string[]) => void;
  readonly onPaste: () => void;
  readonly canPaste: boolean;
  readonly onStep: (ids: readonly string[], direction: 'up' | 'down') => void;
  readonly onMove: (ids: readonly string[], targetId: string, position: DropPosition) => void;
  /** Put the layers in a new group (R3.4). */
  readonly onGroup: (ids: readonly string[]) => void;
  /** Dissolve the given groups, keeping their contents in place (R3.4). */
  readonly onUngroup: (groupIds: readonly string[]) => void;
  /** Move the layers into a new composition, leaving a precomp layer in their place (R3.6). */
  readonly onPrecompose?: (ids: readonly string[]) => void;
  /** Enter the composition a precomp layer shows (R3.6). */
  readonly onOpenComposition?: (layerId: string) => void;
  /** Set or clear a layer's track matte (R5.3). Without it the panel offers no matte actions. */
  readonly onSetMatte?: (layerId: string, matte: { readonly layerId: string; readonly mode: TrackMatteMode } | null) => void;
}

const isMod = (e: { ctrlKey: boolean; metaKey: boolean }) => e.ctrlKey || e.metaKey;

export function LayersPanel(props: LayersPanelProps) {
  const {
    layers, selectedIds, onSelectionChange, anchorId, onAddLayer, addLayerItems, durationFrames,
    onToggleVisibility, onToggleLock, onSetVisible, onRename, onDelete, onDuplicate, onCopy, onPaste, canPaste, onStep, onMove, onGroup, onUngroup,
    onPrecompose, onOpenComposition, onSetMatte,
  } = props;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; rowId: string; matteOnly?: boolean } | null>(null);
  const [drop, setDrop] = useState<{ targetId: string; edge: 'before' | 'after' } | null>(null);
  const dragIds = useRef<readonly string[] | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const selected = new Set(selectedIds);

  /** The selection when `rowId` is part of it, otherwise that row alone. */
  const targetsFrom = (rowId: string): readonly string[] => (selected.has(rowId) ? layers.filter((l) => selected.has(l.id)).map((l) => l.id) : [rowId]);

  const focusRow = (id: string) => { rowRefs.current.get(id)?.focus(); };

  const select = (id: string, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
    if (e.shiftKey && anchorId && layers.some((l) => l.id === anchorId)) {
      const a = layers.findIndex((l) => l.id === anchorId);
      const b = layers.findIndex((l) => l.id === id);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      // The anchor stays where the range started, so a second Shift-click re-ranges from it.
      onSelectionChange(layers.slice(lo, hi + 1).map((l) => l.id), anchorId);
    } else if (isMod(e)) {
      const next = selected.has(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id];
      if (next.length === 0) onSelectionChange([], id);
      else onSelectionChange(next, selected.has(id) ? next[next.length - 1]! : id);
    } else {
      onSelectionChange([id], id);
    }
  };

  const openMenuAt = (rowId: string, x: number, y: number) => {
    if (!selected.has(rowId)) onSelectionChange([rowId], rowId);
    setMenu({ x, y, rowId });
  };

  /**
   * The matte a mode choice would use for `rowId`: its current matte, else the layer directly
   * above it in paint order, else the one directly below. `undefined` for a lone layer.
   */
  const matteSourceFor = (rowId: string): LayerRowData | undefined => {
    const index = layers.findIndex((l) => l.id === rowId);
    const row = layers[index];
    if (!row) return undefined;
    const current = row.matte ? layers.find((l) => l.id === row.matte!.layerId) : undefined;
    return current ?? layers[index + 1] ?? layers[index - 1];
  };

  const matteItems = (rowId: string, separate: boolean): MenuItem[] => {
    const row = layers.find((l) => l.id === rowId);
    const source = matteSourceFor(rowId);
    if (!onSetMatte || !row || !source) return [];
    const mark = (on: boolean) => (on ? '✓ ' : '');
    return [
      {
        id: 'matte-none',
        label: `${mark(!row.matte)}No track matte`,
        separatorBefore: separate,
        disabled: !row.matte,
        onSelect: () => { onSetMatte(rowId, null); },
      },
      ...TRACK_MATTE_MODES.map((m) => ({
        id: `matte-${m.mode}`,
        label: `${mark(row.matte?.mode === m.mode)}${m.label} from “${source.name}”`,
        onSelect: () => { onSetMatte(rowId, { layerId: source.id, mode: m.mode }); },
      })),
    ];
  };

  const menuItems = (rowId: string): MenuItem[] => {
    const ids = targetsFrom(rowId);
    const rows = layers.filter((l) => ids.includes(l.id));
    const allLocked = rows.length > 0 && rows.every((l) => l.locked);
    const allHidden = rows.length > 0 && rows.every((l) => !l.visible);
    const many = ids.length > 1;
    const groups = rows.filter((l) => l.kind === 'group').map((l) => l.id);
    return [
      { id: 'rename', label: 'Rename', shortcut: 'F2', disabled: many, onSelect: () => { setRenaming(rowId); } },
      { id: 'duplicate', label: many ? `Duplicate ${String(ids.length)} layers` : 'Duplicate', shortcut: formatChord('Mod+D'), onSelect: () => { onDuplicate(ids); } },
      { id: 'copy', label: 'Copy', shortcut: formatChord('Mod+C'), onSelect: () => { onCopy(ids); } },
      { id: 'paste', label: 'Paste', shortcut: formatChord('Mod+V'), disabled: !canPaste, onSelect: onPaste },
      { id: 'group', label: many ? `Group ${String(ids.length)} layers` : 'Group layer', shortcut: formatChord('Mod+G'), separatorBefore: true, onSelect: () => { onGroup(ids); } },
      { id: 'ungroup', label: 'Ungroup', shortcut: formatChord('Mod+Shift+G'), disabled: groups.length === 0, onSelect: () => { onUngroup(groups); } },
      ...(onPrecompose ? [{ id: 'precompose', label: many ? `Precompose ${String(ids.length)} layers` : 'Precompose layer', onSelect: () => { onPrecompose(ids); } }] : []),
      ...(onOpenComposition && !many && rows[0]?.kind === 'composition-ref'
        ? [{ id: 'open-composition', label: 'Open composition', shortcut: formatChord('Mod+Enter'), onSelect: () => { onOpenComposition(rowId); } }]
        : []),
      { id: 'forward', label: 'Bring forward', shortcut: formatChord('Mod+]'), separatorBefore: true, onSelect: () => { onStep(ids, 'up'); } },
      { id: 'backward', label: 'Send backward', shortcut: formatChord('Mod+['), onSelect: () => { onStep(ids, 'down'); } },
      { id: 'lock', label: allLocked ? 'Unlock' : 'Lock', shortcut: formatChord('Mod+L'), separatorBefore: true, onSelect: () => { onToggleLock(ids); } },
      { id: 'visibility', label: allHidden ? 'Show' : 'Hide', onSelect: () => { onSetVisible(ids, allHidden); } },
      ...(many ? [] : matteItems(rowId, true)),
      { id: 'delete', label: many ? `Delete ${String(ids.length)} layers` : 'Delete layer', shortcut: 'Del', separatorBefore: true, onSelect: () => { onDelete(ids); } },
    ];
  };

  const onRowKeyDown = (e: KeyboardEvent<HTMLDivElement>, rowId: string, index: number) => {
    if (renaming) return;
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    const key = e.key;
    if (key === 'Enter' && isMod(e) && onOpenComposition && layers[index]?.kind === 'composition-ref') {
      // Mod+Enter enters a precomp — the keyboard twin of double-clicking it in the viewport.
      handled();
      onOpenComposition(rowId);
    } else if (key === 'Enter' || key === ' ') {
      handled();
      select(rowId, { shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey });
    } else if ((key === 'ArrowDown' || key === 'ArrowUp') && e.altKey) {
      // Alt+↓ moves the row down the list (which is up the paint order, the list being bottom-first).
      handled();
      onStep(targetsFrom(rowId), key === 'ArrowDown' ? 'up' : 'down');
    } else if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
      handled();
      const next = key === 'Home' ? 0 : key === 'End' ? layers.length - 1 : Math.max(0, Math.min(layers.length - 1, index + (key === 'ArrowDown' ? 1 : -1)));
      const id = layers[next]!.id;
      focusRow(id);
      if (!isMod(e)) select(id, { shiftKey: e.shiftKey, ctrlKey: false, metaKey: false });
    } else if (key === 'Delete' || key === 'Backspace') {
      handled();
      onDelete(targetsFrom(rowId));
    } else if (key === 'F2') {
      handled();
      setRenaming(rowId);
    } else if (key === 'ContextMenu' || (key === 'F10' && e.shiftKey)) {
      handled();
      const rect = e.currentTarget.getBoundingClientRect();
      openMenuAt(rowId, rect.left + 24, rect.bottom);
    } else if (isMod(e) && !e.altKey) {
      const k = key.toLowerCase();
      if (k === 'd') { handled(); onDuplicate(targetsFrom(rowId)); }
      else if (k === 'c') { handled(); onCopy(targetsFrom(rowId)); }
      else if (k === 'v') { handled(); if (canPaste) onPaste(); }
      else if (k === 'a') { handled(); if (layers.length > 0) onSelectionChange(layers.map((l) => l.id), anchorId ?? rowId); }
      else if (k === 'l') { handled(); onToggleLock(targetsFrom(rowId)); }
      else if (k === 'g' && e.shiftKey) {
        handled();
        const groups = layers.filter((l) => targetsFrom(rowId).includes(l.id) && l.kind === 'group').map((l) => l.id);
        if (groups.length > 0) onUngroup(groups);
      }
      else if (k === 'g') { handled(); onGroup(targetsFrom(rowId)); }
      else if (key === ']') { handled(); onStep(targetsFrom(rowId), 'up'); }
      else if (key === '[') { handled(); onStep(targetsFrom(rowId), 'down'); }
    }
  };

  /* Drag reorder. `before`/`after` are positions in the list as shown; the list is bottom-first. */
  const onDragStart = (e: DragEvent<HTMLDivElement>, rowId: string) => {
    if (renaming) { e.preventDefault(); return; }
    const ids = targetsFrom(rowId);
    if (!selected.has(rowId)) onSelectionChange([rowId], rowId);
    dragIds.current = ids;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-motionforge-layers', ids.join(','));
  };
  const onDragOver = (e: DragEvent<HTMLDivElement>, rowId: string) => {
    if (!dragIds.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const edge = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    if (drop?.targetId !== rowId || drop.edge !== edge) setDrop({ targetId: rowId, edge });
  };
  const endDrag = () => { dragIds.current = null; setDrop(null); };
  const onDrop = (e: DragEvent<HTMLDivElement>, rowId: string) => {
    e.preventDefault();
    const ids = dragIds.current;
    const edge = drop?.targetId === rowId ? drop.edge : 'after';
    endDrag();
    if (ids && !ids.includes(rowId)) onMove(ids, rowId, edge === 'before' ? 'below' : 'above');
  };

  // A layer that disappears (deleted, undone) must not leave a dangling editor or menu.
  useEffect(() => {
    if (renaming && !layers.some((l) => l.id === renaming)) setRenaming(null);
    if (menu && !layers.some((l) => l.id === menu.rowId)) setMenu(null);
  }, [layers, renaming, menu]);

  const durationLabel = (l: LayerRowData) => {
    if (l.inPoint === undefined && l.outPoint === undefined) return `${String(durationFrames)}f`;
    return `${String(Math.max(0, (l.outPoint ?? durationFrames) - (l.inPoint ?? 0)))}f`;
  };

  return (
    <Panel
      title="Layers"
      labelledBy="layers-panel-title"
      flush
      actions={
        addLayerItems && addLayerItems.length > 0 ? (
          <Menu
            label="Add layer"
            size="sm"
            items={[
              ...addLayerItems.map((item) => ({ id: item.id, label: item.label, onSelect: item.onSelect })),
              { id: 'solid', label: 'Solid', onSelect: onAddLayer },
            ]}
          />
        ) : undefined
      }
    >
      {layers.length === 0 ? (
        <EmptyState title="No layers yet">
          The composition is empty. Add a solid layer to populate the document and exercise save/load.
        </EmptyState>
      ) : (
        <ul role="grid" aria-label="Composition layers" aria-multiselectable="true" className={styles['layerGrid']} onDragEnd={endDrag}>
          {layers.map((layer, index) => (
            <li key={layer.id} role="presentation">
              <div
                ref={(el) => { if (el) rowRefs.current.set(layer.id, el); else rowRefs.current.delete(layer.id); }}
                className={styles['layerRow']}
                role="row"
                aria-selected={selected.has(layer.id)}
                data-drop={drop?.targetId === layer.id ? drop.edge : undefined}
                data-locked={layer.locked ? 'true' : undefined}
                data-depth={layer.depth ?? (layer.parentId ? 1 : 0)}
                style={{ '--layer-depth': layer.depth ?? (layer.parentId ? 1 : 0) } as CSSProperties}
                tabIndex={layer.id === (anchorId ?? layers[0]?.id) ? 0 : -1}
                draggable={renaming !== layer.id}
                onClick={(e: MouseEvent<HTMLDivElement>) => { select(layer.id, e); }}
                onDoubleClick={(e) => {
                  // Anywhere on the row renames, as in every layer list — except the toggle buttons,
                  // where a quick double press means "toggle twice", and the open editor itself.
                  if ((e.target as Element).closest('button, input')) return;
                  setRenaming(layer.id);
                }}
                onContextMenu={(e) => { e.preventDefault(); openMenuAt(layer.id, e.clientX, e.clientY); }}
                onKeyDown={(e) => { onRowKeyDown(e, layer.id, index); }}
                onDragStart={(e) => { onDragStart(e, layer.id); }}
                onDragOver={(e) => { onDragOver(e, layer.id); }}
                onDrop={(e) => { onDrop(e, layer.id); }}
              >
                <span role="gridcell" className={styles['layerToggles']}>
                  <button
                    type="button"
                    className={styles['layerToggle']}
                    data-visible={layer.visible}
                    aria-pressed={layer.visible}
                    aria-label={`${layer.visible ? 'Hide' : 'Show'} ${layer.name}`}
                    title={`${layer.visible ? 'Hide' : 'Show'} ${layer.name}`}
                    onClick={(e) => { e.stopPropagation(); onToggleVisibility(layer.id); }}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
                  >
                    <span aria-hidden="true">{layer.visible ? '◉' : '○'}</span>
                  </button>
                  <button
                    type="button"
                    className={styles['layerToggle']}
                    data-locked={layer.locked ? 'true' : 'false'}
                    aria-pressed={layer.locked === true}
                    aria-label={`${layer.locked ? 'Unlock' : 'Lock'} ${layer.name}`}
                    title={`${layer.locked ? 'Unlock' : 'Lock'} ${layer.name}`}
                    onClick={(e) => { e.stopPropagation(); onToggleLock([layer.id]); }}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
                  >
                    {(() => { const G = Icon[layer.locked ? 'Lock' : 'Unlock']; return <G />; })()}
                  </button>
                </span>
                <span className={styles['layerKindIcon']} data-kind={layer.kind} aria-hidden="true">
                  {(() => {
                    const G = Icon[kindIcon(layer.kind)];
                    return <G />;
                  })()}
                </span>
                <span role="gridcell" className={styles['layerName']} data-hidden={!layer.visible}>
                  {renaming === layer.id ? (
                    <RenameField
                      initial={layer.name}
                      onCommit={(name) => { setRenaming(null); if (name !== layer.name) onRename(layer.id, name); focusRow(layer.id); }}
                      onCancel={() => { setRenaming(null); focusRow(layer.id); }}
                    />
                  ) : (
                    <>
                      {layer.name}
                      {layer.parentName ? <span className="mf-visually-hidden">, in {layer.parentName}</span> : null}
                      {layers.some((other) => other.matte?.layerId === layer.id) ? (
                        <span className={styles['rowTag']} data-testid={`layer-matte-source-${layer.id}`} title="Used as a track matte">matte</span>
                      ) : null}
                      {layer.matte && onSetMatte ? (
                        <button
                          type="button"
                          className={styles['matteBadge']}
                          data-testid={`layer-matte-${layer.id}`}
                          aria-label={`Track matte: ${TRACK_MATTE_MODES.find((m) => m.mode === layer.matte!.mode)?.label ?? layer.matte.mode} from ${layers.find((l) => l.id === layer.matte!.layerId)?.name ?? 'a missing layer'}. Change`}
                          title="Change the track matte"
                          onClick={(e) => {
                            e.stopPropagation();
                            const rect = e.currentTarget.getBoundingClientRect();
                            setMenu({ x: rect.left, y: rect.bottom, rowId: layer.id, matteOnly: true });
                          }}
                          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
                        >
                          <span aria-hidden="true">◐ {layer.matte.mode.startsWith('luma') ? 'L' : 'A'}{layer.matte.mode.endsWith('inverted') ? 'i' : ''}</span>
                        </button>
                      ) : null}
                    </>
                  )}
                </span>
                <span role="gridcell" className={styles['layerKind']}>{layer.kind}</span>
                <span role="gridcell" className={styles['layerDuration']}>{durationLabel(layer)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      {menu && (
        <ContextMenu
          label={menu.matteOnly ? 'Track matte' : 'Layer actions'}
          items={menu.matteOnly ? matteItems(menu.rowId, false) : menuItems(menu.rowId)}
          at={{ x: menu.x, y: menu.y }}
          onClose={() => { setMenu(null); }}
          returnFocusTo={rowRefs.current.get(menu.rowId) ?? null}
        />
      )}
    </Panel>
  );
}

/**
 * The inline name editor. Enter or leaving the field commits; Escape restores the old name. The
 * keys are stopped here so typing never reaches the row's or the app's shortcuts.
 */
function RenameField({ initial, onCommit, onCancel }: { initial: string; onCommit: (name: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const commit = () => {
    if (done.current) return;
    done.current = true;
    const trimmed = value.trim();
    if (trimmed.length === 0) onCancel();
    else onCommit(trimmed);
  };
  return (
    <input
      ref={ref}
      className={styles['layerRename']}
      aria-label="Layer name"
      value={value}
      maxLength={120}
      onChange={(e) => { setValue(e.target.value); }}
      onClick={(e) => { e.stopPropagation(); }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); commit(); }
        else if (e.key === 'Escape') { e.preventDefault(); done.current = true; onCancel(); }
      }}
      onBlur={commit}
    />
  );
}
