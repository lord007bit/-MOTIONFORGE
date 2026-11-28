import { describe, expect, it } from 'vitest';
import { createCoordinationStore } from '../../apps/motionforge/src/app/coordination/store.js';
import {
  activeLayerId, dragTargets, graphSelection, isInteracting, isLayerSelected,
  playheadFrame, timelineSelection, viewportSelection,
} from '../../apps/motionforge/src/app/coordination/selectors.js';
import type { CoordinationState } from '../../apps/motionforge/src/app/coordination/state.js';

const store = () => createCoordinationStore();
const s = (st: ReturnType<typeof store>): CoordinationState => st.getState();

describe('E-a: one authoritative selection', () => {
  it('all three surface views derive from the same selection', () => {
    const st = store();
    st.dispatch({ type: 'selectLayer', layerId: 'L1' });

    // There is one selection; these are three computations over it.
    expect(viewportSelection(s(st)).selected).toEqual(['L1']);
    expect(timelineSelection(s(st)).layers).toEqual(['L1']);
    expect(graphSelection(s(st)).layers).toEqual(['L1']);
    expect(isLayerSelected(s(st), 'L1')).toBe(true);
  });

  it('selecting in one surface cannot disagree with another', () => {
    const st = store();
    st.dispatch({ type: 'selectKey', layerId: 'L1', property: 'transform.x', frame: 10 });
    // The layer becomes active as a consequence of selecting its key — not
    // because a second surface was told to update.
    expect(viewportSelection(s(st)).selected).toContain('L1');
    expect(timelineSelection(s(st)).keyIds.has('L1::transform.x::10')).toBe(true);
    expect(graphSelection(s(st)).keyIds.has('L1::transform.x::10')).toBe(true);
    expect(activeLayerId(s(st))).toBe('L1');
  });

  it('anchor tracks the most recent selection, not the first', () => {
    const st = store();
    st.dispatch({ type: 'selectLayer', layerId: 'L1', additive: true });
    st.dispatch({ type: 'selectLayer', layerId: 'L2', additive: true });
    expect(activeLayerId(s(st))).toBe('L2');
    st.dispatch({ type: 'selectLayer', layerId: 'L3', additive: true });
    expect(activeLayerId(s(st))).toBe('L3');
    expect(s(st).selection.layerIds).toEqual(['L1', 'L2', 'L3']);
  });

  it('additive selection of an existing item removes it and keeps a valid anchor', () => {
    const st = store();
    st.dispatch({ type: 'selectLayer', layerId: 'L1' });
    st.dispatch({ type: 'selectLayer', layerId: 'L2', additive: true });
    st.dispatch({ type: 'selectLayer', layerId: 'L2', additive: true });
    expect(s(st).selection.layerIds).toEqual(['L1']);
    expect(activeLayerId(s(st))).toBe('L1');
  });

  it('re-selecting the same layer preserves state identity (no re-render)', () => {
    const st = store();
    st.dispatch({ type: 'selectLayer', layerId: 'L1' });
    const before = s(st);
    st.dispatch({ type: 'selectLayer', layerId: 'L1' });
    expect(s(st)).toBe(before);
  });

  it('clearing selection empties every derived view at once', () => {
    const st = store();
    st.dispatch({ type: 'selectLayer', layerId: 'L1' });
    st.dispatch({ type: 'clearSelection' });
    expect(viewportSelection(s(st)).selected).toEqual([]);
    expect(timelineSelection(s(st)).layers).toEqual([]);
    expect(activeLayerId(s(st))).toBeNull();
  });

  it('multi-key selection is one value, not per-surface sets', () => {
    const st = store();
    st.dispatch({
      type: 'selectKeys',
      keys: [
        { layerId: 'L1', property: 'transform.x', frame: 0 },
        { layerId: 'L1', property: 'transform.x', frame: 10 },
        { layerId: 'L2', property: 'transform.y', frame: 5 },
      ],
    });
    expect(timelineSelection(s(st)).keyIds.size).toBe(3);
    // The graph sees exactly the same set — same object, same truth.
    expect([...graphSelection(s(st)).keyIds].sort()).toEqual([...timelineSelection(s(st)).keyIds].sort());
  });

  it('a key selection keeps its layer as the active subject', () => {
    const st = store();
    st.dispatch({ type: 'selectLayer', layerId: 'L9' });
    st.dispatch({ type: 'selectKey', layerId: 'L1', property: 'transform.x', frame: 3 });
    expect(activeLayerId(s(st))).toBe('L1');
  });
});

describe('shared playhead', () => {
  it('has exactly one playhead, bounded by the composition', () => {
    const st = store();
    st.dispatch({ type: 'setPlayhead', frame: 42, max: 100 });
    expect(playheadFrame(s(st))).toBe(42);
    st.dispatch({ type: 'setPlayhead', frame: 500, max: 100 });
    expect(playheadFrame(s(st))).toBe(100);
    st.dispatch({ type: 'setPlayhead', frame: -5, max: 100 });
    expect(playheadFrame(s(st))).toBe(0);
  });

  it('snaps scrubbing to integer frames', () => {
    const st = store();
    st.dispatch({ type: 'setPlayhead', frame: 12.7, max: 100 });
    // A pointer position becomes an integer frame; the playhead is never fractional.
    expect(Number.isInteger(playheadFrame(s(st)))).toBe(true);
    expect(playheadFrame(s(st))).toBe(13);
  });

  it('setting the same frame preserves identity', () => {
    const st = store();
    st.dispatch({ type: 'setPlayhead', frame: 10, max: 100 });
    const before = s(st);
    st.dispatch({ type: 'setPlayhead', frame: 10, max: 100 });
    expect(s(st)).toBe(before);
  });

  it('the playhead is interaction state, not document content', () => {
    const st = store();
    st.dispatch({ type: 'setPlayhead', frame: 55, max: 100 });
    // Nothing in this store holds a document; scrubbing cannot dirty the project.
    const keys = Object.keys(s(st));
    expect(keys).not.toContain('document');
    expect(keys).not.toContain('project');
  });
});

describe('drag lifecycle and undo grouping', () => {
  const begin = (st: ReturnType<typeof store>) => {
    st.dispatch({ type: 'selectKeys', keys: [{ layerId: 'L1', property: 'transform.x', frame: 10 }] });
    st.dispatch({
      type: 'beginDrag',
      drag: { kind: 'keyframes', origin: { x: 100, y: 50 }, startFrame: 10, delta: { frames: 0, x: 0, y: 0 }, moved: false },
    });
  };

  it('captures the selection at drag start', () => {
    const st = store();
    begin(st);
    expect(s(st).drag!.selectionAtStart.keys).toHaveLength(1);
    // Changing selection mid-drag is refused, so the commit acts on what was grabbed.
    st.dispatch({ type: 'selectLayer', layerId: 'L2' });
    expect(s(st).selection.layerIds).toEqual(['L1']);
  });

  it('accumulates transient deltas without touching any document', () => {
    const st = store();
    begin(st);
    st.dispatch({ type: 'dragTo', x: 110, y: 50, frames: 2 });
    st.dispatch({ type: 'dragTo', x: 130, y: 50, frames: 6 });
    // Only the latest delta is kept; it is a single pending interaction.
    expect(s(st).drag!.delta.frames).toBe(6);
    expect(s(st).drag!.delta.x).toBe(30);
    expect(isInteracting(s(st))).toBe(true);
  });

  it('marks sub-slop movement as not moved, so a click is not a drag', () => {
    const st = store();
    begin(st);
    st.dispatch({ type: 'dragTo', x: 101, y: 51 });
    expect(s(st).drag!.moved).toBe(false);
    st.dispatch({ type: 'dragTo', x: 120, y: 51 });
    expect(s(st).drag!.moved).toBe(true);
  });

  it('ends the drag and clears the session', () => {
    const st = store();
    begin(st);
    st.dispatch({ type: 'dragTo', x: 140, y: 50, frames: 4 });
    st.dispatch({ type: 'endDrag' });
    expect(s(st).drag).toBeNull();
    // Selection survives the commit; the drag owned a snapshot, not the truth.
    expect(s(st).selection.keys).toHaveLength(1);
  });

  it('cancel restores the pre-drag selection and playhead', () => {
    const st = store();
    st.dispatch({ type: 'setPlayhead', frame: 10, max: 100 });
    begin(st);
    st.dispatch({ type: 'dragTo', x: 300, y: 50, frames: 40 });
    st.dispatch({ type: 'cancelDrag' });
    expect(s(st).drag).toBeNull();
    expect(playheadFrame(s(st))).toBe(10);
    expect(s(st).selection.keys).toHaveLength(1);
  });

  it('refuses a second concurrent drag', () => {
    const st = store();
    begin(st);
    const first = s(st).drag;
    st.dispatch({
      type: 'beginDrag',
      drag: { kind: 'playhead', origin: { x: 0, y: 0 }, startFrame: 0, delta: { frames: 0, x: 0, y: 0 }, moved: false },
    });
    // The first session is not orphaned.
    expect(s(st).drag).toBe(first);
  });

  it('drag targets come from the start-of-drag snapshot', () => {
    const st = store();
    begin(st);
    expect(dragTargets(s(st))).toHaveLength(1);
    expect(dragTargets(s(st))[0]!.frame).toBe(10);
  });
});

describe('high-frequency state isolation', () => {
  it('hover changes do not disturb selection, playhead or navigation', () => {
    const st = store();
    st.dispatch({ type: 'selectLayer', layerId: 'L1' });
    st.dispatch({ type: 'setPlayhead', frame: 25, max: 100 });
    const before = s(st);
    st.dispatch({ type: 'setHoverLayer', layerId: 'L2' });
    expect(s(st).selection).toBe(before.selection);
    expect(s(st).playhead).toBe(before.playhead);
    expect(s(st).timelineZoom).toBe(before.timelineZoom);
  });

  it('repeated hover over the same layer preserves state identity', () => {
    const st = store();
    st.dispatch({ type: 'setHoverLayer', layerId: 'L2' });
    const before = s(st);
    st.dispatch({ type: 'setHoverLayer', layerId: 'L2' });
    // No new object, so no subscriber is woken on the 60th pointer move.
    expect(s(st)).toBe(before);
  });

  it('selector subscribers are only woken when their slice changes', () => {
    const st = store();
    let hoverWakes = 0;
    let selectionWakes = 0;
    st.subscribeSelector((state) => state.hoverLayerId, () => { hoverWakes += 1; });
    st.subscribeSelector((state) => state.selection, () => { selectionWakes += 1; });

    st.dispatch({ type: 'setHoverLayer', layerId: 'L1' });
    expect(hoverWakes).toBe(1);
    expect(selectionWakes).toBe(0);

    st.dispatch({ type: 'selectLayer', layerId: 'L1' });
    expect(selectionWakes).toBe(1);
    // Hover did not change, so its subscriber stays asleep.
    expect(hoverWakes).toBe(1);
  });

  it('a playhead-only change does not wake a viewport-outline subscriber', () => {
    const st = store();
    let viewportWakes = 0;
    st.subscribeSelector(viewportSelection, () => { viewportWakes += 1; });
    st.dispatch({ type: 'setPlayhead', frame: 30, max: 100 });
    st.dispatch({ type: 'setPlayhead', frame: 31, max: 100 });
    // Scrubbing the timeline must not re-render the canvas selection overlay.
    expect(viewportWakes).toBe(0);
  });
});

describe('keyboard routing and panel focus', () => {
  it('routes by focus surface', () => {
    const st = store();
    expect(s(st).focus).toBe('viewport');
    st.dispatch({ type: 'setFocus', surface: 'timeline' });
    expect(s(st).focus).toBe('timeline');
    st.dispatch({ type: 'setFocus', surface: 'graph' });
    expect(s(st).focus).toBe('graph');
  });

  it('setting the same focus preserves identity', () => {
    const st = store();
    st.dispatch({ type: 'setFocus', surface: 'timeline' });
    const before = s(st);
    st.dispatch({ type: 'setFocus', surface: 'timeline' });
    expect(s(st)).toBe(before);
  });
});

describe('navigation state', () => {
  it('clamps zoom to a usable range', () => {
    const st = store();
    st.dispatch({ type: 'setTimelineZoom', zoom: 0.0001 });
    expect(s(st).timelineZoom).toBeGreaterThan(0);
    st.dispatch({ type: 'setTimelineZoom', zoom: 1e9 });
    expect(s(st).timelineZoom).toBeLessThanOrEqual(200);
  });

  it('clamps horizontal scroll at zero', () => {
    const st = store();
    st.dispatch({ type: 'setTimelineScroll', scroll: -50 });
    expect(s(st).timelineScroll).toBe(0);
  });

  it('keeps graph and viewport navigation independent', () => {
    const st = store();
    st.dispatch({ type: 'setGraphPan', x: 10, y: 20 });
    st.dispatch({ type: 'setViewportView', zoom: 2, panX: 5, panY: 5 });
    expect(s(st).graphPan).toEqual({ x: 10, y: 20 });
    expect(s(st).viewportZoom).toBe(2);
  });
});

describe('reset', () => {
  it('restores the initial state when a project closes', () => {
    const st = store();
    st.dispatch({ type: 'selectLayer', layerId: 'L1' });
    st.dispatch({ type: 'setPlayhead', frame: 99, max: 100 });
    st.dispatch({ type: 'reset' });
    expect(activeLayerId(s(st))).toBeNull();
    expect(playheadFrame(s(st))).toBe(0);
  });
});
