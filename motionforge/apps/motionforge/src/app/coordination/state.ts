/**
 * Coordination state.
 *
 * Ephemeral interaction state for the whole editor, per ADR-0001. This layer
 * owns **how the user is currently working**; it never owns project content.
 * The canonical document stays authoritative for persistent data, and every
 * persistent change still goes through a command.
 *
 * ## Why one reducer
 *
 * Selection, playhead, tool, hover and drag sessions interact. A multi-key drag
 * needs the playhead, the selection and the tool at once. Splitting them into
 * independent stores would make each transition correct in isolation and the
 * combination unverifiable; one reducer makes every state transition a single
 * testable function of `(state, intent)`.
 *
 * ## E-a: one authoritative selection
 *
 * `selection` is the single truth. Timeline, graph and viewport selections are
 * **derived** by pure selectors in `selectors.ts` — never stored. That is what
 * makes cross-surface consistency structural instead of a syncing obligation.
 */
/**
 * What is selected, as one value.
 *
 * Keyframe identity is `(layerId, property, frame)` — a stable triple, not an
 * array index. An index would silently re-point after any insertion or sort,
 * which is precisely the bug the E-a decision exists to prevent.
 */
export interface Selection {
  /** Selected layers, in click order. Layer ids are stable document identity. */
  readonly layerIds: readonly string[];
  /** Selected keys as stable triples. */
  readonly keys: readonly { readonly layerId: string; readonly property: string; readonly frame: number }[];
  /**
   * The anchor: the most recently clicked item, and the reference point for
   * range selection and for what an Inspector shows when several things are
   * selected. `null` when nothing is selected.
   */
  readonly anchor: { readonly kind: 'layer' | 'key'; readonly layerId: string; readonly property?: string; readonly frame?: number } | null;
}

export const EMPTY_SELECTION: Selection = Object.freeze({ layerIds: [], keys: [], anchor: null });

export type ToolId = 'select' | 'move' | 'scale' | 'rotate';

/** A drag in progress. Exactly one at a time: concurrent drags have no meaning. */
export interface DragSession {
  /** What is being dragged — decides which commit path runs on release. */
  readonly kind: 'keyframes' | 'playhead' | 'transform' | 'handle';
  /** Where the pointer started, in the space the drag works in. */
  readonly origin: { readonly x: number; readonly y: number };
  /** Playhead frame when the drag began, so cancel can restore it exactly. */
  readonly startFrame: number;
  /** Selection captured at drag start; the drag acts on this, not on live selection. */
  readonly selectionAtStart: Selection;
  /** Accumulated transient delta. Never written to the document until commit. */
  readonly delta: { readonly frames: number; readonly x: number; readonly y: number };
  /** True once the drag has moved enough to count as an interaction rather than a click. */
  readonly moved: boolean;
}

/** Which surface has keyboard focus, so shortcuts route to the right editor. */
export type FocusSurface = 'timeline' | 'graph' | 'viewport' | 'inspector' | 'layers';

export interface PlaybackState {
  readonly playing: boolean;
  readonly loop: boolean;
  /** Inclusive range honoured during playback. */
  readonly rangeStart: number;
  readonly rangeEnd: number;
}

export interface CoordinationState {
  readonly selection: Selection;
  readonly tool: ToolId;
  /** Frame shown in the timeline and graph. Interaction state, never document content. */
  readonly playhead: number;
  /** Layer under the pointer in the viewport. Transient and high-frequency. */
  readonly hoverLayerId: string | null;
  readonly drag: DragSession | null;
  readonly playback: PlaybackState;
  /** Timeline horizontal zoom in pixels per frame. */
  readonly timelineZoom: number;
  readonly timelineScroll: number;
  readonly graphPan: { readonly x: number; readonly y: number };
  readonly graphZoom: { readonly x: number; readonly y: number };
  readonly viewportZoom: number;
  readonly viewportPan: { readonly x: number; readonly y: number };
  readonly focus: FocusSurface;
  /** Layer expanded in the timeline track list. */
  readonly expandedLayers: readonly string[];
  /**
   * The composition the editor is showing (R3). `null` means the project's first composition,
   * which is also the fallback when the id no longer exists (the composition was deleted, or a
   * different project was opened). Interaction state, never saved: which composition is open is
   * a fact about this session, like the playhead.
   */
  readonly activeCompositionId: string | null;
  /**
   * The compositions entered to reach the active one, outermost first, for the breadcrumb
   * (R3.6). Opening a composition from the list starts a new trail; entering a precomp extends it.
   */
  readonly compositionTrail: readonly string[];
}

export const INITIAL_STATE: CoordinationState = Object.freeze({
  selection: EMPTY_SELECTION,
  tool: 'select',
  playhead: 0,
  hoverLayerId: null,
  drag: null,
  playback: { playing: false, loop: false, rangeStart: 0, rangeEnd: 0 },
  timelineZoom: 4,
  timelineScroll: 0,
  graphPan: { x: 0, y: 0 },
  graphZoom: { x: 1, y: 1 },
  viewportZoom: 0.33,
  viewportPan: { x: 0, y: 0 },
  focus: 'viewport',
  expandedLayers: [],
  activeCompositionId: null,
  compositionTrail: [],
});
