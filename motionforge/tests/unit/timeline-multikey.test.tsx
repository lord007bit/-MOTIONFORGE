/** @vitest-environment jsdom */
/**
 * R4.6 / BUG-10 (multi-track): a drag of keys selected across tracks moves all of them, keeps
 * their relative timing, and is one undo entry. The keyboard does the same: Alt+←/→ nudges,
 * Ctrl+C / Ctrl+V copy and paste with relative timing.
 *
 * Before R4 the drag collected only the selected keys **on the track under the pointer**, and
 * pressing a selected key replaced the selection with that key. So X and Y keys selected together
 * came apart, and the selection shown no longer matched what had moved.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { addLayer, createProject, type ProjectDocument } from '@mf/doc';
import { CoordinationProvider, createCoordinationStore } from '../../apps/motionforge/src/app/coordination/store.js';
import { TimelineEditor } from '../../apps/motionforge/src/features/timeline/TimelineEditor.js';
import { keyCommands } from '../../apps/motionforge/src/commands/keyCommands.js';

afterEach(cleanup);
beforeAll(() => {
  // jsdom has neither PointerEvent (testing-library would fall back to a bare Event, dropping
  // clientX and the modifier keys) nor pointer capture.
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
  Object.assign(HTMLElement.prototype, {
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
    hasPointerCapture: () => false,
  });
});

const lin = (frame: number, value: number) => ({ frame, value, interpolation: 'linear' as const });

function animatedDoc(): ProjectDocument {
  const base = addLayer(createProject(), { kind: 'solid', name: 'Dot', ids: { next: () => 'L1' } } as never);
  const comp = base.compositions[0]!;
  return {
    ...base,
    compositions: [{
      ...comp,
      tracks: [
        { layerId: 'L1' as never, property: 'transform.x', keys: [lin(0, 0), lin(10, 100)] },
        { layerId: 'L1' as never, property: 'transform.y', keys: [lin(5, 0), lin(15, 50)] },
      ],
      typedTracks: [{ layerId: 'L1' as never, property: 'solid.color', valueType: 'color', keys: [{ frame: 10, value: [1, 0, 0, 1], interpolation: 'linear' }] }],
    }],
  };
}

const framesOf = (doc: ProjectDocument) => {
  const c = doc.compositions[0]!;
  return {
    x: c.tracks.find((t) => t.property === 'transform.x')!.keys.map((k) => k.frame),
    y: c.tracks.find((t) => t.property === 'transform.y')!.keys.map((k) => k.frame),
    colour: c.typedTracks!.find((t) => t.property === 'solid.color')!.keys.map((k) => k.frame),
  };
};

function setup() {
  const store = createCoordinationStore();
  let doc = animatedDoc();
  const commands: string[] = [];
  const notices: string[] = [];
  const ui = () => (
    <CoordinationProvider store={store}>
      <TimelineEditor
        document={doc}
        composition={doc.compositions[0]!}
        snapPx={0}
        onCommand={(label, fn) => { commands.push(label); doc = fn(doc); view.rerender(ui()); }}
        onNotice={(m) => { notices.push(m); }}
      />
    </CoordinationProvider>
  );
  const view = render(ui());
  act(() => { store.dispatch({ type: 'toggleExpanded', layerId: 'L1' }); });
  view.rerender(ui());
  const key = (label: string) => screen.getByRole('button', { name: new RegExp(`^Keyframe ${label}`) });
  return { store, commands, notices, key, doc: () => doc, rerender: () => view.rerender(ui()) };
}

describe('BUG-10 (multi-track): moving keys selected across tracks', () => {
  it('a drag moves the X, Y and colour keys together, keeps their spacing, as one undo entry', () => {
    const t = setup();
    // Select X@10, Y@15 and Colour@10 (Shift+press adds to the selection).
    fireEvent.pointerDown(t.key('Position X frame 10'), { shiftKey: true, clientX: 0 });
    fireEvent.pointerDown(t.key('Position Y frame 15'), { shiftKey: true, clientX: 0 });
    fireEvent.pointerDown(t.key('Solid › Colour frame 10'), { shiftKey: true, clientX: 0 });
    expect(t.store.getState().selection.keys).toHaveLength(3);

    // Drag X@10 three frames right.
    const zoom = t.store.getState().timelineZoom;
    const x10 = t.key('Position X frame 10');
    fireEvent.pointerDown(x10, { clientX: 100 });
    // Pressing a selected key keeps the whole selection.
    expect(t.store.getState().selection.keys).toHaveLength(3);
    fireEvent.pointerMove(x10, { clientX: 100 + 3 * zoom });
    fireEvent.pointerUp(x10, { clientX: 100 + 3 * zoom });

    expect(t.commands).toEqual(['Move 3 keys']);
    expect(framesOf(t.doc())).toEqual({ x: [0, 13], y: [5, 18], colour: [13] });
    // The moved keys stay selected.
    expect(t.store.getState().selection.keys.map((k) => `${k.property}@${String(k.frame)}`).sort())
      .toEqual(['solid.color@13', 'transform.x@13', 'transform.y@18']);
  });

  it('scalar tracks only: X and Y keys dragged together keep their 5-frame offset', () => {
    const t = setup();
    fireEvent.pointerDown(t.key('Position X frame 10'), { shiftKey: true, clientX: 0 });
    fireEvent.pointerDown(t.key('Position Y frame 15'), { shiftKey: true, clientX: 0 });
    const zoom = t.store.getState().timelineZoom;
    const y15 = t.key('Position Y frame 15');
    fireEvent.pointerDown(y15, { clientX: 100 });
    fireEvent.pointerMove(y15, { clientX: 100 + 2 * zoom });
    fireEvent.pointerUp(y15, { clientX: 100 + 2 * zoom });
    expect(t.commands).toEqual(['Move 2 keys']);
    expect(framesOf(t.doc())).toMatchObject({ x: [0, 12], y: [5, 17] });
  });

  it('a move that would land on a key that stays moves nothing and says why', () => {
    const t = setup();
    fireEvent.pointerDown(t.key('Position X frame 10'), { shiftKey: true, clientX: 0 });
    fireEvent.pointerDown(t.key('Position Y frame 15'), { shiftKey: true, clientX: 0 });
    const zoom = t.store.getState().timelineZoom;
    const y15 = t.key('Position Y frame 15');
    fireEvent.pointerDown(y15, { clientX: 100 });
    fireEvent.pointerMove(y15, { clientX: 100 - 10 * zoom }); // Y 15→5 lands on Y@5
    fireEvent.pointerUp(y15, { clientX: 100 - 10 * zoom });
    expect(t.commands).toEqual([]);
    expect(t.notices).toEqual(['Keys not moved: 2 keys would land on keys of their own properties (frames 0, 5).']);
    expect(framesOf(t.doc())).toEqual({ x: [0, 10], y: [5, 15], colour: [10] });
  });
});

describe('timeline keyboard equivalents (R4.6)', () => {
  it('Alt+→ nudges the selection one frame, Shift+Alt+← ten frames back; each is one entry', () => {
    const t = setup();
    fireEvent.pointerDown(t.key('Position X frame 10'), { shiftKey: true, clientX: 0 });
    fireEvent.pointerDown(t.key('Solid › Colour frame 10'), { shiftKey: true, clientX: 0 });
    fireEvent.keyDown(t.key('Position X frame 10'), { key: 'ArrowRight', altKey: true });
    expect(framesOf(t.doc())).toMatchObject({ x: [0, 11], colour: [11] });
    fireEvent.keyDown(t.key('Position X frame 11'), { key: 'ArrowLeft', altKey: true, shiftKey: true });
    expect(framesOf(t.doc())).toMatchObject({ x: [0, 1], colour: [1] });
    expect(t.commands).toEqual(['Move 2 keys', 'Move 2 keys']);
  });

  it('Ctrl+C / Ctrl+V paste the selection at the playhead with its relative timing', () => {
    const t = setup();
    fireEvent.pointerDown(t.key('Position X frame 10'), { shiftKey: true, clientX: 0 });
    fireEvent.pointerDown(t.key('Position Y frame 15'), { shiftKey: true, clientX: 0 });
    fireEvent.keyDown(t.key('Position X frame 10'), { key: 'c', ctrlKey: true });
    act(() => { t.store.dispatch({ type: 'setPlayhead', frame: 40, max: 299 }); });
    t.rerender();
    fireEvent.keyDown(t.key('Position X frame 10'), { key: 'v', ctrlKey: true });
    expect(framesOf(t.doc())).toMatchObject({ x: [0, 10, 40], y: [5, 15, 45] });
    expect(t.commands).toEqual(['Paste 2 keys']);
  });

  it('Ctrl+A in the timeline selects every key, scalar and typed, and keeps the event from the global Select all', () => {
    const t = setup();
    const outer = { reached: false };
    const listener = (): void => { outer.reached = true; };
    globalThis.document.addEventListener('keydown', listener);
    fireEvent.keyDown(t.key('Position X frame 0'), { key: 'a', ctrlKey: true });
    globalThis.document.removeEventListener('keydown', listener);
    expect(t.store.getState().selection.keys.map((k) => `${k.property}@${String(k.frame)}`).sort())
      .toEqual(['solid.color@10', 'transform.x@0', 'transform.x@10', 'transform.y@15', 'transform.y@5']);
    expect(outer.reached).toBe(false);
  });

  it('Delete removes keys on scalar and typed tracks in one entry', () => {
    const t = setup();
    fireEvent.pointerDown(t.key('Position Y frame 5'), { shiftKey: true, clientX: 0 });
    fireEvent.pointerDown(t.key('Solid › Colour frame 10'), { shiftKey: true, clientX: 0 });
    fireEvent.keyDown(t.key('Position Y frame 5'), { key: 'Delete' });
    expect(t.commands).toEqual(['Delete 2 keys']);
    const c = t.doc().compositions[0]!;
    expect(c.tracks.find((tr) => tr.property === 'transform.y')!.keys.map((k) => k.frame)).toEqual([15]);
    expect(c.typedTracks).toBeUndefined();
  });
});

describe('keyCommands', () => {
  it('pasting keys copied from one layer onto another retargets them; unknown properties are skipped', () => {
    const doc = animatedDoc();
    const comp = doc.compositions[0]!;
    const two = { ...doc, compositions: [{ ...comp, layers: [...comp.layers, { ...comp.layers[0]!, id: 'L2' as never, name: 'Other' }] }] };
    const clip = keyCommands.copyKeys(two, comp.id, [{ layerId: 'L1', property: 'transform.x', frame: 10 }, { layerId: 'L1', property: 'solid.color', frame: 10 }])!;
    const pasted = keyCommands.pasteKeys(two, comp.id, clip, 3, 'L2');
    if (!pasted || 'refused' in pasted) throw new Error('paste failed');
    expect(pasted.keys).toEqual([{ layerId: 'L2', property: 'transform.x', frame: 3 }, { layerId: 'L2', property: 'solid.color', frame: 3 }]);
  });

  it('refuses moving keys before frame 0 and on locked layers', () => {
    const doc = animatedDoc();
    const id = doc.compositions[0]!.id;
    expect(keyCommands.moveKeys(doc, id, [{ layerId: 'L1', property: 'transform.y', frame: 5 }], -6)).toEqual({ refused: 'Keys not moved: a key would move before frame 0.' });
    const locked = { ...doc, compositions: [{ ...doc.compositions[0]!, layers: [{ ...doc.compositions[0]!.layers[0]!, locked: true }] }] };
    expect(keyCommands.moveKeys(locked, id, [{ layerId: 'L1', property: 'transform.y', frame: 5 }], 1)).toEqual({ refused: 'Keys not moved: a layer in the selection is locked.' });
  });

  it('pasted Bézier handles move with their keys', () => {
    const doc = animatedDoc();
    const comp = doc.compositions[0]!;
    const withHandles = { ...doc, compositions: [{ ...comp, tracks: [{ ...comp.tracks[0]!, keys: [{ frame: 0, value: 0, interpolation: 'bezier' as const, outHandle: { frame: 3, value: 10 } }, lin(10, 100)] }] }] };
    const clip = keyCommands.copyKeys(withHandles, comp.id, [{ layerId: 'L1', property: 'transform.x', frame: 0 }])!;
    const pasted = keyCommands.pasteKeys(withHandles, comp.id, clip, 20, null);
    if (!pasted || 'refused' in pasted) throw new Error('paste failed');
    expect(pasted.doc.compositions[0]!.tracks[0]!.keys.find((k) => k.frame === 20)!.outHandle).toEqual({ frame: 23, value: 10 });
  });
});
