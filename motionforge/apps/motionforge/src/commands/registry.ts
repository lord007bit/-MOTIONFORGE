/**
 * The application's command surface: every user-invokable action with one id,
 * one label, one shortcut and one implementation. Menu items, toolbar buttons
 * and the keyboard layer all read from this list, so a command cannot exist in
 * one place and be missing in another.
 */
export type AppCommandId =
  | 'project.new'
  | 'project.open'
  | 'project.save'
  | 'project.rename'
  | 'project.close'
  | 'project.library'
  | 'theme.toggle'
  | 'view.toggleLeft'
  | 'view.toggleRight'
  | 'view.toggleBottom'
  | 'view.toggleGraph'
  | 'view.resetLayout'
  | 'help.shortcuts'
  /** R4 UX track: search and run commands; also shows the full keyboard map. */
  | 'help.commandPalette'
  | 'help.about'
  | 'edit.undo'
  | 'edit.redo'
  | 'layer.toggleVisibility'
  /**
   * Place a stored asset as a layer. Carried in the command union so the media panel
   * does not edit the document itself; `hidden` because it needs an argument (which
   * asset) and therefore has no keyboard shortcut.
   */
  | 'media.placeAsset'
  /**
   * Stage 6. Creating a graph *for the selected layer* is a document edit, so it
   * belongs in the same closed union as every other edit — not in a click handler.
   * Both are hidden: they act on the selection and have no meaningful chord.
   */
  | 'graph.createForLayer'
  | 'graph.detachFromLayer'
  /**
   * R3.5/R3.6. Composition management acts on the active composition. Precompose has no chord on
   * purpose: the conventional one (Mod+Shift+C) is reserved by Chromium for its inspector and never
   * reaches the page, and the nearby alternatives are taken by Firefox. It is in the Edit menu and
   * the layer context menu, both keyboard reachable.
   */
  | 'composition.new'
  | 'composition.settings'
  | 'composition.precompose';

export interface AppCommand {
  readonly id: AppCommandId;
  readonly label: string;
  /** Display chord. `Mod` means Cmd on macOS and Ctrl elsewhere. */
  readonly chord?: string;
  readonly group: 'Project' | 'Edit' | 'View' | 'Help';
  readonly description?: string;
  readonly enabled?: (ctx: { readonly hasProject: boolean; readonly dirty: boolean }) => boolean;
  /** Hidden commands work from the keyboard but appear in no menu. */
  readonly hidden?: boolean;
}

export const APP_COMMANDS: readonly AppCommand[] = Object.freeze([
  { id: 'project.new', label: 'New project', chord: 'Mod+N', group: 'Project' },
  { id: 'project.open', label: 'Open project…', chord: 'Mod+O', group: 'Project' },
  { id: 'project.save', label: 'Save project', chord: 'Mod+S', group: 'Project', enabled: (c) => c.hasProject },
  { id: 'project.rename', label: 'Rename project…', chord: 'F2', group: 'Project', enabled: (c) => c.hasProject },
  { id: 'project.library', label: 'Project library', chord: 'Mod+Shift+O', group: 'Project' },
  { id: 'project.close', label: 'Close project', chord: 'Mod+W', group: 'Project', enabled: (c) => c.hasProject },
  { id: 'view.toggleLeft', label: 'Toggle left panels', chord: 'Mod+1', group: 'View' },
  { id: 'view.toggleRight', label: 'Toggle right panels', chord: 'Mod+2', group: 'View' },
  { id: 'view.toggleBottom', label: 'Toggle bottom panel', chord: 'Mod+3', group: 'View' },
  { id: 'view.toggleGraph', label: 'Toggle graph editor', chord: 'Mod+4', group: 'View' },
  { id: 'view.resetLayout', label: 'Reset panel layout', group: 'View' },
  { id: 'edit.undo', label: 'Undo', chord: 'Mod+Z', group: 'Edit', enabled: (c) => c.hasProject },
  { id: 'edit.redo', label: 'Redo', chord: 'Mod+Shift+Z', group: 'Edit', enabled: (c) => c.hasProject },
  { id: 'composition.new', label: 'New composition', group: 'Edit', enabled: (c) => c.hasProject },
  { id: 'composition.settings', label: 'Composition settings…', chord: 'Mod+K', group: 'Edit', enabled: (c) => c.hasProject },
  { id: 'composition.precompose', label: 'Precompose selected layers', group: 'Edit', enabled: (c) => c.hasProject },
  { id: 'media.placeAsset', label: 'Place image', group: 'Project', hidden: true },
  { id: 'layer.toggleVisibility', label: 'Toggle layer visibility', group: 'Edit', enabled: (c) => c.hasProject, hidden: true },
  { id: 'graph.createForLayer', label: 'Add node graph to layer', group: 'Edit', enabled: (c) => c.hasProject, hidden: true },
  { id: 'graph.detachFromLayer', label: 'Remove node graph from layer', group: 'Edit', enabled: (c) => c.hasProject, hidden: true },
  { id: 'theme.toggle', label: 'Toggle theme', chord: 'Mod+Shift+L', group: 'View' },
  { id: 'help.commandPalette', label: 'Command palette', chord: 'F1', group: 'Help', description: 'Search commands and the keyboard map' },
  { id: 'help.shortcuts', label: 'Keyboard shortcuts', chord: 'Shift+?', group: 'Help' },
  { id: 'help.about', label: 'About MOTIONFORGE', group: 'Help' },
]);

export const commandById = (id: AppCommandId): AppCommand | undefined =>
  APP_COMMANDS.find((c) => c.id === id);

/**
 * Platform-aware chord rendering for display only.
 *
 * Works on the parsed parts rather than on the string: an earlier version used
 * `String.replace`, which only touches the **first** match, so `Mod+Shift+Z` rendered
 * as "⌘⇧+Z" on a Mac (BUG-08). A trailing `+` is the plus key itself (`Mod++`), not
 * a separator. `mac` is injectable so both platforms are testable from Node.
 */
const MAC_SYMBOLS: Readonly<Record<string, string>> = { Mod: '⌘', Shift: '⇧', Alt: '⌥' };
export function formatChord(
  chord: string,
  mac: boolean = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform),
): string {
  const parts = chord.endsWith('++') ? [...chord.slice(0, -2).split('+'), '+'] : chord.split('+');
  if (mac) return parts.map((p) => MAC_SYMBOLS[p] ?? p).join('');
  return parts.map((p) => (p === 'Mod' ? 'Ctrl' : p)).join('+');
}

/** Normalise a keyboard event to the chord grammar used above. */
export function eventToChord(event: KeyboardEvent): string | null {
  const key = event.key;
  if (key === 'Control' || key === 'Shift' || key === 'Alt' || key === 'Meta') return null;
  const parts: string[] = [];
  if (event.metaKey || event.ctrlKey) parts.push('Mod');
  if (event.shiftKey) parts.push('Shift');
  if (event.altKey) parts.push('Alt');
  const named = key.length === 1 ? key.toUpperCase() : key;
  parts.push(named);
  return parts.join('+');
}

/**
 * Keys handled by the Layers panel itself while a layer row has focus (R3.2). They are not global
 * commands: Delete in the timeline deletes keys, and F2 outside the panel renames the project. The
 * panel stops each one it handles; this list exists so the shortcuts dialog can show them.
 */
export const LAYER_PANEL_SHORTCUTS: readonly { readonly label: string; readonly chords: readonly string[] }[] = [
  { label: 'Rename layer', chords: ['F2'] },
  { label: 'Delete layers', chords: ['Delete'] },
  { label: 'Duplicate layers', chords: ['Mod+D'] },
  { label: 'Copy / paste layers', chords: ['Mod+C', 'Mod+V'] },
  { label: 'Bring forward / send backward', chords: ['Mod+]', 'Mod+['] },
  { label: 'Lock or unlock', chords: ['Mod+L'] },
  { label: 'Group / ungroup', chords: ['Mod+G', 'Mod+Shift+G'] },
  { label: 'Open a precomp layer’s composition', chords: ['Mod+Enter'] },
  { label: 'Select all layers', chords: ['Mod+A'] },
  { label: 'Extend the selection', chords: ['Shift+↓', 'Shift+↑'] },
  { label: 'Layer actions menu', chords: ['Shift+F10'] },
];

/**
 * Timeline keys (R4.4–R4.6), shown in the shortcuts dialog. Each is the keyboard equivalent of a
 * timeline drag, or a transport action; they act while the timeline (or the named item) has focus.
 */
export const TIMELINE_SHORTCUTS: readonly { readonly label: string; readonly chords: readonly string[] }[] = [
  { label: 'Nudge selected keys / focused layer bar, marker or work area', chords: ['Alt+←', 'Alt+→'] },
  { label: 'Select all keys', chords: ['Mod+A'] },
  { label: 'Ease selected keys in and out (more presets in the graph editor)', chords: ['F9'] },
  { label: 'Copy / paste keys at the playhead', chords: ['Mod+C', 'Mod+V'] },
  { label: 'Trim focused layer bar in / out to the playhead', chords: ['Alt+[', 'Alt+]'] },
  { label: 'Slip a focused precomp bar’s content', chords: ['Mod+Alt+←', 'Mod+Alt+→'] },
  { label: 'Work area start / end at the playhead', chords: ['B', 'N'] },
  { label: 'Add a marker at the playhead', chords: ['M'] },
  { label: 'Previous / next marker', chords: ['J', 'K'] },
  { label: 'Loop playback', chords: ['L'] },
  { label: 'Rename the focused marker', chords: ['F2'] },
];

/** Keys handled by the graph editor while it has focus (R4.7). */
export const GRAPH_SHORTCUTS: readonly { readonly label: string; readonly chords: readonly string[] }[] = [
  { label: 'Frame the selected keys (every key when none is selected)', chords: ['F'] },
  { label: 'Ease selected keys in and out', chords: ['F9'] },
  { label: 'Delete selected keys', chords: ['Delete'] },
  { label: 'Zoom the time axis', chords: ['Mod+Wheel'] },
];

/** Every panel's keyboard map, in display order: shown by the shortcuts dialog and the command palette. */
export const PANEL_SHORTCUTS: readonly { readonly panel: string; readonly shortcuts: typeof LAYER_PANEL_SHORTCUTS }[] = [
  { panel: 'Layers panel', shortcuts: LAYER_PANEL_SHORTCUTS },
  { panel: 'Timeline', shortcuts: TIMELINE_SHORTCUTS },
  { panel: 'Graph editor', shortcuts: GRAPH_SHORTCUTS },
];
