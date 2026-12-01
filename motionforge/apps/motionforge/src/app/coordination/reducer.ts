/**
 * Coordination intents.
 *
 * Every interaction is an explicit, named intent. Components dispatch intents;
 * they never set adjacent state by hand. This is what makes "one interaction →
 * one undo entry" expressible: a drag is `beginDrag` → many `dragTo` → `endDrag`,
 * and only `endDrag` produces a command.
 *
 * The reducer is pure. It cannot reach the document, a clock or the DOM, so
 * every transition is testable without a browser.
 */
import {
  EMPTY_SELECTION,
  INITIAL_STATE,
  type CoordinationState,
  type DragSession,
  type FocusSurface,
  type Selection,
  type ToolId,
} from './state.js';

export type Intent =
  // --- selection ---
  | { readonly type: 'selectLayer'; readonly layerId: string; readonly additive?: boolean }
  | { readonly type: 'selectKey'; readonly layerId: string; readonly property: string; readonly frame: number; readonly additive?: boolean }
  | { readonly type: 'selectKeys'; readonly keys: readonly { layerId: string; property: string; frame: number }[] }
  /**
   * Replace the layer selection with exactly these layers (R3.2): a Shift-click range or Select
   * All in the Layers panel. `anchorId` is the layer the Inspector edits; it must be one of them
   * and defaults to the last. The reducer does not know layer order, so the panel computes the
   * range and passes it in.
   */
  | { readonly type: 'selectLayers'; readonly layerIds: readonly string[]; readonly anchorId?: string }
  | { readonly type: 'clearSelection' }
  /**
   * Drop the key selection but keep the layer selection.
   *
   * Deleting keys must not also deselect the layer that owned them: the Inspector
   * would lose its subject the moment the last key of a track disappeared, which
   * reads as "the edit deleted my layer". A key anchor degrades to its owning
   * layer; a layer anchor is left alone.
   */
  | { readonly type: 'clearKeySelection' }
  // --- playhead ---
  | { readonly type: 'setPlayhead'; readonly frame: number; readonly max: number }
  | { readonly type: 'setPlayback'; readonly patch: Partial<CoordinationState['playback']> }
  // --- tool / hover ---
  | { readonly type: 'setTool'; readonly tool: ToolId }
  | { readonly type: 'setHoverLayer'; readonly layerId: string | null }
  // --- drag lifecycle ---
  | { readonly type: 'beginDrag'; readonly drag: Omit<DragSession, 'selectionAtStart'> }
  | { readonly type: 'dragTo'; readonly x: number; readonly y: number; readonly frames?: number }
  | { readonly type: 'endDrag' }
  | { readonly type: 'cancelDrag' }
  // --- navigation ---
  | { readonly type: 'setTimelineZoom'; readonly zoom: number }
  | { readonly type: 'setTimelineScroll'; readonly scroll: number }
  | { readonly type: 'setGraphPan'; readonly x: number; readonly y: number }
  | { readonly type: 'setGraphZoom'; readonly x: number; readonly y: number }
  | { readonly type: 'setViewportView'; readonly zoom: number; readonly panX: number; readonly panY: number }
  // --- focus ---
  | { readonly type: 'setFocus'; readonly surface: FocusSurface }
  | { readonly type: 'toggleExpanded'; readonly layerId: string }
  // --- compositions (R3) ---
  /** Show a composition, starting a new breadcrumb trail. Clears the selection and the playhead. */
  | { readonly type: 'openComposition'; readonly compositionId: string }
  /** Step into a nested composition from the one being shown, extending the trail. */
  | {
      readonly type: 'enterComposition';
      readonly compositionId: string;
      /**
       * The composition being entered from, as the caller resolved it. Needed when the trail does
       * not end at it — the first composition is opened implicitly, with an empty trail — so the
       * breadcrumb still has a way back.
       */
      readonly fromCompositionId?: string;
    }
  /** Go back up the trail to a composition already on it. */
  | { readonly type: 'exitToComposition'; readonly compositionId: string }
  /** Restore everything to its initial state (project closed). */
  | { readonly type: 'reset' };

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 200;
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Keep the playhead inside the composition. Explicit bounds, not a silent wrap. */
const clampFrame = (frame: number, max: number): number => {
  if (!Number.isFinite(frame)) return 0;
  const f = Math.round(frame);
  return f < 0 ? 0 : f > max ? max : f;
};

export function reduce(state: CoordinationState, intent: Intent): CoordinationState {
  switch (intent.type) {
    case 'selectLayer': {
      // A drag owns its selection snapshot; changing selection mid-drag would
      // make the commit act on something the user did not grab.
      if (state.drag) return state;
      const already = state.selection.layerIds.includes(intent.layerId);
      if (intent.additive) {
        const layerIds = already
          ? state.selection.layerIds.filter((id) => id !== intent.layerId)
          : [...state.selection.layerIds, intent.layerId];
        // Deselecting the anchor must move the anchor, or `activeLayerId` would
        // report a layer that is no longer selected and the Inspector would edit
        // something the user has visually de-selected.
        const anchorStillSelected =
          state.selection.anchor !== null && layerIds.includes(state.selection.anchor.layerId);
        const anchor = already
          ? anchorStillSelected
            ? state.selection.anchor
            : layerIds.length > 0
              ? { kind: 'layer' as const, layerId: layerIds[layerIds.length - 1]! }
              : null
          : { kind: 'layer' as const, layerId: intent.layerId };
        return {
          ...state,
          selection: {
            layerIds,
            keys: state.selection.keys,
            anchor,
          },
        };
      }
      if (already && state.selection.layerIds.length === 1 && state.selection.anchor?.kind === 'layer') {
        return state; // Identity preserved: re-selecting the same layer is not a change.
      }
      return {
        ...state,
        selection: { layerIds: [intent.layerId], keys: [], anchor: { kind: 'layer', layerId: intent.layerId } },
      };
    }

    case 'selectKey': {
      if (state.drag) return state;
      const id = `${intent.layerId}::${intent.property}::${String(intent.frame)}`;
      const exists = state.selection.keys.some(
        (k) => `${k.layerId}::${k.property}::${String(k.frame)}` === id,
      );
      if (intent.additive) {
        const keys = exists
          ? state.selection.keys.filter((k) => `${k.layerId}::${k.property}::${String(k.frame)}` !== id)
          : [...state.selection.keys, { layerId: intent.layerId, property: intent.property, frame: intent.frame }];
        return {
          ...state,
          selection: {
            // Selecting a key keeps its layer active, so the Inspector still has
            // a subject and the graph knows which property to draw.
            layerIds: state.selection.layerIds.includes(intent.layerId)
              ? state.selection.layerIds
              : [intent.layerId],
            keys,
            anchor: exists
              ? state.selection.anchor
              : { kind: 'key', layerId: intent.layerId, property: intent.property, frame: intent.frame },
          },
        };
      }
      return {
        ...state,
        selection: {
          layerIds: [intent.layerId],
          keys: [{ layerId: intent.layerId, property: intent.property, frame: intent.frame }],
          anchor: { kind: 'key', layerId: intent.layerId, property: intent.property, frame: intent.frame },
        },
      };
    }

    case 'selectKeys': {
      if (state.drag) return state;
      const first = intent.keys[0];
      return {
        ...state,
        selection: {
          layerIds: first ? [first.layerId] : [],
          keys: [...intent.keys],
          anchor: first ? { kind: 'key', layerId: first.layerId, property: first.property, frame: first.frame } : null,
        },
      };
    }

    case 'selectLayers': {
      if (state.drag) return state;
      const layerIds = [...new Set(intent.layerIds)];
      if (layerIds.length === 0) return state.selection === EMPTY_SELECTION ? state : { ...state, selection: EMPTY_SELECTION };
      const anchorId = intent.anchorId !== undefined && layerIds.includes(intent.anchorId) ? intent.anchorId : layerIds[layerIds.length - 1]!;
      const current = state.selection;
      if (
        current.keys.length === 0 &&
        current.anchor?.kind === 'layer' &&
        current.anchor.layerId === anchorId &&
        current.layerIds.length === layerIds.length &&
        current.layerIds.every((id, i) => id === layerIds[i])
      ) {
        return state;
      }
      return { ...state, selection: { layerIds, keys: [], anchor: { kind: 'layer', layerId: anchorId } } };
    }

    case 'clearSelection': {
      if (state.drag) return state;
      if (state.selection === EMPTY_SELECTION) return state;
      return { ...state, selection: EMPTY_SELECTION };
    }

    case 'clearKeySelection': {
      if (state.drag) return state;
      if (state.selection.keys.length === 0) return state;
      const anchor = state.selection.anchor;
      return {
        ...state,
        selection: {
          ...state.selection,
          keys: [],
          anchor: anchor && anchor.kind === 'key' ? { kind: 'layer', layerId: anchor.layerId } : anchor,
        },
      };
    }

    case 'setPlayhead': {
      const frame = clampFrame(intent.frame, intent.max);
      if (frame === state.playhead) return state;
      return { ...state, playhead: frame };
    }

    case 'setPlayback': {
      const playback = { ...state.playback, ...intent.patch };
      const unchanged =
        playback.playing === state.playback.playing &&
        playback.loop === state.playback.loop &&
        playback.rangeStart === state.playback.rangeStart &&
        playback.rangeEnd === state.playback.rangeEnd;
      return unchanged ? state : { ...state, playback };
    }

    case 'setTool':
      return state.tool === intent.tool ? state : { ...state, tool: intent.tool };

    case 'setHoverLayer': {
      // Hover is high-frequency; identity preservation stops a React re-render
      // on every pointer move over the same layer.
      if (state.hoverLayerId === intent.layerId) return state;
      return { ...state, hoverLayerId: intent.layerId };
    }

    case 'beginDrag': {
      // One drag at a time. A second `beginDrag` would orphan the first session's
      // commit, so it is refused rather than replacing it.
      if (state.drag) return state;
      return {
        ...state,
        drag: { ...intent.drag, selectionAtStart: state.selection },
      };
    }

    case 'dragTo': {
      if (!state.drag) return state;
      const delta = {
        frames: intent.frames ?? state.drag.delta.frames,
        x: intent.x - state.drag.origin.x,
        y: intent.y - state.drag.origin.y,
      };
      // Sub-pixel jitter is not movement: it would otherwise turn a click into a
      // zero-length drag and emit an empty command.
      const moved = state.drag.moved || Math.abs(delta.x) > 2 || Math.abs(delta.y) > 2 ||
        (intent.frames !== undefined && Math.abs(intent.frames) > 0);
      return { ...state, drag: { ...state.drag, delta, moved } };
    }

    case 'endDrag':
      return state.drag ? { ...state, drag: null } : state;

    case 'cancelDrag': {
      if (!state.drag) return state;
      // Restore the selection captured at drag start and the playhead it began
      // from, so an interrupted drag leaves nothing behind.
      return { ...state, drag: null, selection: state.drag.selectionAtStart, playhead: state.drag.startFrame };
    }

    case 'setTimelineZoom': {
      const zoom = clamp(intent.zoom, MIN_ZOOM, MAX_ZOOM);
      return zoom === state.timelineZoom ? state : { ...state, timelineZoom: zoom };
    }

    case 'setTimelineScroll': {
      const scroll = Math.max(0, intent.scroll);
      return scroll === state.timelineScroll ? state : { ...state, timelineScroll: scroll };
    }

    case 'setGraphPan': {
      if (intent.x === state.graphPan.x && intent.y === state.graphPan.y) return state;
      return { ...state, graphPan: { x: intent.x, y: intent.y } };
    }

    case 'setGraphZoom': {
      const x = clamp(intent.x, MIN_ZOOM, MAX_ZOOM);
      const y = clamp(intent.y, MIN_ZOOM, MAX_ZOOM);
      if (x === state.graphZoom.x && y === state.graphZoom.y) return state;
      return { ...state, graphZoom: { x, y } };
    }

    case 'setViewportView': {
      const zoom = clamp(intent.zoom, MIN_ZOOM, MAX_ZOOM);
      if (zoom === state.viewportZoom && intent.panX === state.viewportPan.x && intent.panY === state.viewportPan.y) {
        return state;
      }
      return { ...state, viewportZoom: zoom, viewportPan: { x: intent.panX, y: intent.panY } };
    }

    case 'setFocus':
      return state.focus === intent.surface ? state : { ...state, focus: intent.surface };

    case 'toggleExpanded': {
      const has = state.expandedLayers.includes(intent.layerId);
      return {
        ...state,
        expandedLayers: has
          ? state.expandedLayers.filter((id) => id !== intent.layerId)
          : [...state.expandedLayers, intent.layerId],
      };
    }

    case 'openComposition': {
      if (state.drag) return state;
      if (state.activeCompositionId === intent.compositionId && state.compositionTrail.length <= 1) return state;
      return switchComposition(state, intent.compositionId, [intent.compositionId]);
    }

    case 'enterComposition': {
      if (state.drag) return state;
      // A trail that is empty means "the first composition, opened implicitly"; entering from it
      // still has to leave a way back, so the caller's current composition is recorded first.
      const from = intent.fromCompositionId;
      const base = from !== undefined && state.compositionTrail.at(-1) !== from ? [from] : state.compositionTrail;
      const trail = base.includes(intent.compositionId)
        ? base.slice(0, base.indexOf(intent.compositionId) + 1)
        : [...base, intent.compositionId];
      return switchComposition(state, intent.compositionId, trail);
    }

    case 'exitToComposition': {
      if (state.drag) return state;
      const at = state.compositionTrail.indexOf(intent.compositionId);
      if (at < 0) return switchComposition(state, intent.compositionId, [intent.compositionId]);
      return switchComposition(state, intent.compositionId, state.compositionTrail.slice(0, at + 1));
    }

    case 'reset':
      return INITIAL_STATE;
  }
}

/**
 * Change the shown composition.
 *
 * The selection, hover, key selection and expanded rows all name layers of the composition being
 * left, so they are cleared rather than carried into a composition where those ids mean nothing.
 * The playhead returns to 0, because a frame number in one composition is not the same moment in
 * another (they can differ in frame rate and duration).
 */
function switchComposition(state: CoordinationState, compositionId: string, trail: readonly string[]): CoordinationState {
  return {
    ...state,
    activeCompositionId: compositionId,
    compositionTrail: trail,
    selection: EMPTY_SELECTION,
    hoverLayerId: null,
    expandedLayers: [],
    playhead: 0,
    playback: { ...state.playback, playing: false },
  };
}

/** Convenience for tests and for the store's initial value. */
export const initialState = (overrides: Partial<CoordinationState> = {}): CoordinationState =>
  ({ ...INITIAL_STATE, ...overrides });

export type { Selection };
