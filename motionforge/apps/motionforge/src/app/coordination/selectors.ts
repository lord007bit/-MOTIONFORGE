/**
 * Derived selectors.
 *
 * **This file is the E-a architecture.** There is one selection in state; every
 * surface's view of it is computed here. Nothing stores a second copy, so two
 * surfaces cannot disagree — not because they are kept in sync, but because
 * there is only one value to disagree about.
 *
 * Each selector returns a stable reference while its inputs are unchanged, so a
 * React component subscribing to it does not re-render on unrelated state
 * changes (the high-frequency isolation requirement).
 */
import type { CoordinationState, Selection } from './state.js';

export type KeyRef = { readonly layerId: string; readonly property: string; readonly frame: number };

export const keyId = (k: KeyRef): string => `${k.layerId}::${k.property}::${String(k.frame)}`;

/** Is this layer selected? The viewport and Layers panel ask this. */
export const isLayerSelected = (state: CoordinationState, layerId: string): boolean =>
  state.selection.layerIds.includes(layerId);

/** The layer a single-subject panel (Inspector) should describe. */
/** The selected layers, in selection order. A stable array: safe to subscribe to. */
export const selectedLayerIds = (state: CoordinationState): readonly string[] => state.selection.layerIds;

export const activeLayerId = (state: CoordinationState): string | null =>
  state.selection.anchor?.layerId ?? state.selection.layerIds[0] ?? null;

/**
 * Selected keys as a set of stable ids, for O(1) lookup while rendering many keys.
 *
 * Memoised per state reference: `useSyncExternalStore` compares snapshots with
 * `Object.is`, so a selector that allocates a new Set on every call reports a
 * change on every render and drives an infinite update loop. Returning the
 * cached Set is therefore a correctness requirement, not an optimisation.
 */
let keyIdsCache: { state: CoordinationState; value: ReadonlySet<string> } | null = null;

export const selectedKeyIds = (state: CoordinationState): ReadonlySet<string> => {
  if (keyIdsCache && keyIdsCache.state === state) return keyIdsCache.value;
  const value = new Set(state.selection.keys.map(keyId));
  keyIdsCache = { state, value };
  return value;
};

/**
 * Viewport view: which layers are selected and which is hovered.
 *
 * Deliberately does **not** include the playhead. A viewport outline does not
 * change when the playhead moves, and including it would re-render the canvas
 * overlay on every scrub.
 */
export interface ViewportSelection {
  readonly selected: readonly string[];
  readonly hovered: string | null;
}

/**
 * Memoised per state object.
 *
 * `useSyncExternalStore` compares selector results with `Object.is`, so a
 * selector that builds a fresh object on every call reports "changed" every time
 * and wakes its subscriber on unrelated updates. Caching against the state
 * reference makes the derived view genuinely stable — which is what makes the
 * high-frequency isolation real rather than nominal.
 */
let viewportCache: { state: CoordinationState; value: ViewportSelection } | null = null;

export const viewportSelection = (state: CoordinationState): ViewportSelection => {
  if (viewportCache && viewportCache.state === state) return viewportCache.value;
  const value: ViewportSelection = { selected: state.selection.layerIds, hovered: state.hoverLayerId };
  viewportCache = { state, value };
  return value;
};

/**
 * Timeline view: selected layers (for row highlight) and selected keys
 * (for key highlight).
 */
export interface TimelineSelection {
  readonly layers: readonly string[];
  readonly keyIds: ReadonlySet<string>;
}

let timelineCache: { state: CoordinationState; value: TimelineSelection } | null = null;

export const timelineSelection = (state: CoordinationState): TimelineSelection => {
  if (timelineCache && timelineCache.state === state) return timelineCache.value;
  const value: TimelineSelection = {
    layers: state.selection.layerIds,
    keyIds: selectedKeyIds(state),
  };
  timelineCache = { state, value };
  return value;
};

/**
 * Graph view: the curves to draw are the selected layers' keyed properties.
 *
 * Derived from the shared selection rather than a separate graph selection, so
 * selecting a key in the timeline immediately brings its curve into the graph.
 */
export const graphSelection = (state: CoordinationState): TimelineSelection => timelineSelection(state);

/**
 * The playhead is shared by the timeline and the graph editor. There is no
 * second playhead: this is the only accessor either surface uses.
 */
export const playheadFrame = (state: CoordinationState): number => state.playhead;

/** Keys that a drag would move: the selection captured when the drag began. */
export const dragTargets = (state: CoordinationState): readonly KeyRef[] =>
  state.drag ? state.drag.selectionAtStart.keys : [];

/**
 * Whether an interaction is in flight. Surfaces use this to suppress UI that
 * would fight the drag (for example, hover outlines).
 */
export const isInteracting = (state: CoordinationState): boolean => state.drag !== null;

export const selectedKeyCount = (state: CoordinationState): number => state.selection.keys.length;

export { EMPTY_SELECTION } from './state.js';
export type { CoordinationState, Selection };
