/** @vitest-environment jsdom */
/**
 * Graph parameters are registry properties of their host layer (R5.5, BUG-40).
 *
 * R5.1 keyed graph parameters as tracks on the host layer (`graph.<node>.<param>`, ADR-0018). The
 * property registry did not list them, and every key command that asks the registry what a path is
 * treated them as unknown:
 *
 * - a graph **colour** key could not be moved, deleted or eased in the timeline (the typed-track
 *   commands refuse a path that is not a typed registry property);
 * - moving a graph layer in time moved its number keys but left its colour keys behind;
 * - pasting graph keys silently skipped them;
 * - the timeline labelled the rows with the raw path.
 *
 * Each case below fails without the fix.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectDocument } from '@mf/doc';
import { graphParamPath } from '@mf/graph';
import { keyCommands } from '../../apps/motionforge/src/commands/keyCommands.js';
import { layerTimeCommands } from '../../apps/motionforge/src/commands/layerTimeCommands.js';
import { setGraphParamKey } from '../../apps/motionforge/src/commands/graphParamCommands.js';
import { animCommands } from '../../apps/motionforge/src/commands/animCommands.js';
import { layerPropertiesIn, layerPropertySpecIn, timelineTrackLabel } from '../../apps/motionforge/src/commands/layerProperties.js';
import { propertyValueAt } from '../../apps/motionforge/src/commands/propertyCommands.js';
import { typedTrackCommands } from '../../apps/motionforge/src/commands/typedTrackCommands.js';
import { CoordinationProvider, createCoordinationStore } from '../../apps/motionforge/src/app/coordination/store.js';
import { TimelineEditor } from '../../apps/motionforge/src/features/timeline/TimelineEditor.js';
import { projectWithGraph, solidGraph } from '../support/graph-docs.js';

afterEach(cleanup);
beforeAll(() => {
  if (!('PointerEvent' in window)) {
    class PointerEventPolyfill extends MouseEvent {
      readonly pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
      }
    }
    Object.assign(window, { PointerEvent: PointerEventPolyfill });
  }
  Object.assign(HTMLElement.prototype, { setPointerCapture: () => {}, releasePointerCapture: () => {}, hasPointerCapture: () => false });
});

const COLOR = graphParamPath('src', 'color');
const OPACITY = graphParamPath('src', 'opacity');

function animated(): { doc: ProjectDocument; compId: string; layerId: string } {
  const graph = solidGraph([0.2, 0.4, 0.6, 1]);
  let doc = projectWithGraph(graph);
  const comp = doc.compositions[0]!;
  const layerId = comp.layers[0]!.id as string;
  doc = setGraphParamKey(doc, graph, layerId, 'src', 'color', 0, [0, 0, 0, 1]);
  doc = setGraphParamKey(doc, graph, layerId, 'src', 'color', 10, [1, 0.5, 0.25, 1]);
  doc = setGraphParamKey(doc, graph, layerId, 'src', 'opacity', 0, 0.25);
  doc = setGraphParamKey(doc, graph, layerId, 'src', 'opacity', 10, 1);
  return { doc, compId: comp.id as string, layerId };
}

const colourFrames = (doc: ProjectDocument) => doc.compositions[0]!.typedTracks!.find((t) => t.property === COLOR)!.keys.map((k) => k.frame);
const opacityFrames = (doc: ProjectDocument) => doc.compositions[0]!.tracks.find((t) => t.property === OPACITY)!.keys.map((k) => k.frame);

describe('graph parameters in the property registry (R5.5)', () => {
  it('the host layer lists its graph parameters with labels, types, ranges and the authored value', () => {
    const { doc } = animated();
    const layer = doc.compositions[0]!.layers[0]!;
    const specs = layerPropertiesIn(doc, layer);
    const colour = specs.find((s) => s.path === COLOR)!;
    const opacity = specs.find((s) => s.path === OPACITY)!;
    expect(colour.type).toBe('color');
    expect(colour.colorSpace).toBe('linear');
    expect(colour.group).toBe('Solid Colour');
    expect(colour.groupId).toBe('graph.src');
    expect(colour.read(layer)).toEqual([0.2, 0.4, 0.6, 1]);
    expect(opacity.type).toBe('scalar');
    expect([opacity.min, opacity.max]).toEqual([0, 1]);
    // The layer's own properties come first, unchanged.
    expect(specs[0]!.path).toBe('transform.x');
    expect(layerPropertySpecIn(doc, layer, COLOR)).toBe(colour);
    expect(layerPropertySpecIn(doc, layer, graphParamPath('src', 'nope'))).toBeNull();
    expect(layerPropertySpecIn(doc, layer, graphParamPath('gone', 'color'))).toBeNull();
  });

  it('the timeline labels a graph track by node and parameter, not by its path', () => {
    const { doc } = animated();
    const layer = doc.compositions[0]!.layers[0]!;
    expect(timelineTrackLabel(doc, layer, COLOR)).toBe('Solid Colour › Colour');
    expect(timelineTrackLabel(doc, layer, OPACITY)).toBe('Solid Colour › Opacity');
    expect(timelineTrackLabel(doc, layer, 'transform.x')).toBe('Position X');
  });
});

describe('key commands treat graph keys like every other key (BUG-40)', () => {
  it('moving a graph layer in time moves its colour keys with its number keys', () => {
    const { doc, compId, layerId } = animated();
    const edit = layerTimeCommands.moveLayers(doc, compId, [layerId], 5);
    expect(edit && 'doc' in edit).toBe(true);
    const next = (edit as { doc: ProjectDocument }).doc;
    expect(opacityFrames(next)).toEqual([5, 15]);
    expect(colourFrames(next)).toEqual([5, 15]);
  });

  it('a graph colour key can be moved, eased and deleted from the timeline', () => {
    const { doc, compId, layerId } = animated();
    const moved = keyCommands.moveKeys(doc, compId, [{ layerId, property: COLOR, frame: 10 }], 2);
    expect(moved && 'doc' in moved).toBe(true);
    expect(colourFrames((moved as { doc: ProjectDocument }).doc)).toEqual([0, 12]);

    const eased = keyCommands.applyEasing(doc, compId, [{ layerId, property: COLOR, frame: 0 }, { layerId, property: COLOR, frame: 10 }], 'ease-in-out');
    expect(eased && 'doc' in eased).toBe(true);
    const first = (eased as { doc: ProjectDocument }).doc.compositions[0]!.typedTracks!.find((t) => t.property === COLOR)!.keys[0]!;
    expect(first.interpolation).toBe('bezier');

    const deleted = keyCommands.deleteKeys(doc, compId, [{ layerId, property: COLOR, frame: 0 }]);
    expect(deleted && 'doc' in deleted).toBe(true);
    expect(colourFrames((deleted as { doc: ProjectDocument }).doc)).toEqual([10]);
  });

  it('copied graph keys paste at the playhead', () => {
    const { doc, compId, layerId } = animated();
    const clip = keyCommands.copyKeys(doc, compId, [{ layerId, property: COLOR, frame: 10 }, { layerId, property: OPACITY, frame: 10 }])!;
    const pasted = keyCommands.pasteKeys(doc, compId, clip, 20, null);
    expect(pasted && 'doc' in pasted).toBe(true);
    const next = (pasted as { doc: ProjectDocument }).doc;
    expect(colourFrames(next)).toEqual([0, 10, 20]);
    expect(opacityFrames(next)).toEqual([0, 10, 20]);
    expect(next.compositions[0]!.typedTracks!.find((t) => t.property === COLOR)!.keys[2]!.value).toEqual([1, 0.5, 0.25, 1]);
  });

  it('removing the last number key leaves the graph’s authored value alone', () => {
    const { doc, layerId } = animated();
    let d = animCommands.removeKey(doc, layerId, OPACITY, 0);
    d = animCommands.removeKey(d, layerId, OPACITY, 10);
    expect(d.compositions[0]!.tracks.some((t) => t.property === OPACITY)).toBe(false);
    // The authored value lives on the graph node and is untouched; the layer gained no junk field.
    expect(d.graphs).toBe(doc.graphs);
    expect(d.compositions[0]!.layers[0]).toEqual(doc.compositions[0]!.layers[0]);
  });
});

describe('graph colours are linear wherever they are sampled (ADR-0018)', () => {
  it('the value at a frame and a key of the current value interpolate linear RGBA in an sRGB project', () => {
    const { doc, layerId } = animated();
    expect(doc.settings.colorConfig.inputSpace).toBe('srgb');
    const comp = doc.compositions[0]!;
    const layer = comp.layers[0]!;
    const spec = layerPropertySpecIn(doc, layer, COLOR)!;
    const mid = propertyValueAt(doc, comp, layer, spec, 5) as readonly number[];
    expect(mid.map((v) => Number(v.toFixed(6)))).toEqual([0.5, 0.25, 0.125, 1]);
    const keyed = typedTrackCommands.keyCurrentValue(doc, layerId, COLOR, 5, 'srgb');
    const key = keyed.compositions[0]!.typedTracks!.find((t) => t.property === COLOR)!.keys.find((k) => k.frame === 5)!;
    expect(key.value.map((v) => Number(v.toFixed(6)))).toEqual([0.5, 0.25, 0.125, 1]);
  });
});

describe('the timeline shows graph keys as named, draggable rows (R5.5, BUG-40)', () => {
  it('a graph colour key is labelled by node and parameter and moves with a drag', () => {
    const store = createCoordinationStore();
    const fixture = animated();
    let doc = fixture.doc;
    const commands: string[] = [];
    const ui = () => (
      <CoordinationProvider store={store}>
        <TimelineEditor document={doc} composition={doc.compositions[0]!} snapPx={0} onCommand={(label, fn) => { commands.push(label); doc = fn(doc); view.rerender(ui()); }} />
      </CoordinationProvider>
    );
    const view = render(ui());
    act(() => { store.dispatch({ type: 'toggleExpanded', layerId: fixture.layerId }); });
    view.rerender(ui());
    expect(screen.getAllByText('Solid Colour › Colour').length).toBeGreaterThan(0);
    expect(screen.queryByText(COLOR)).toBeNull();
    const key = screen.getByRole('button', { name: /^Keyframe Solid Colour › Colour frame 10/ });
    const zoom = store.getState().timelineZoom;
    fireEvent.pointerDown(key, { clientX: 100 });
    fireEvent.pointerMove(key, { clientX: 100 + 3 * zoom });
    fireEvent.pointerUp(key, { clientX: 100 + 3 * zoom });
    expect(commands).toEqual(['Move 1 key']);
    expect(colourFrames(doc)).toEqual([0, 13]);
  });
});
