import { describe, expect, it } from 'vitest';
import { createCommandBus, createDragSession, createPlayheadStore, createSelectionStore } from '@mf/editor-core';

type Counter = { value: number };

const bus = () => {
  const b = createCommandBus<Counter>();
  b.register({ id: 'inc', label: 'Increment', run: (s) => ({ value: s.value + 1 }) });
  b.register({ id: 'dec', label: 'Decrement', run: (s) => ({ value: s.value - 1 }) });
  b.register({
    id: 'reset', label: 'Reset',
    enabled: (s) => s.value !== 0,
    run: () => ({ value: 0 }),
  });
  return b;
};

describe('command bus', () => {
  it('executes a registered command', () => {
    const b = bus();
    const r = b.execute('inc', { value: 0 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.value).toBe(1);
  });

  it('reports an unknown command as NOT_FOUND', () => {
    const r = bus().execute('nope', { value: 0 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NOT_FOUND');
  });

  it('honours the enabled predicate', () => {
    const b = bus();
    expect(b.isEnabled('reset', { value: 0 })).toBe(false);
    expect(b.isEnabled('reset', { value: 3 })).toBe(true);
    const r = b.execute('reset', { value: 0 });
    expect(r.ok).toBe(false);
  });

  it('records history and undoes to the previous state', () => {
    const b = bus();
    const s1 = b.execute('inc', { value: 0 });
    const after1 = s1.ok ? s1.value : { value: 0 };
    expect(b.history().canUndo).toBe(true);
    expect(b.undo(after1).value).toBe(0);
  });

  it('redoes back to the newer state', () => {
    const b = bus();
    const s1 = b.execute('inc', { value: 0 });
    const after1 = s1.ok ? s1.value : { value: 0 };
    const undone = b.undo(after1);
    const redone = b.redo(undone);
    expect(redone.value).toBe(1);
  });

  it('clears the redo stack once a new command runs', () => {
    const b = bus();
    const s1 = b.execute('inc', { value: 0 });
    const after1 = s1.ok ? s1.value : { value: 0 };
    b.undo(after1);
    expect(b.history().canRedo).toBe(true);
    b.execute('dec', { value: 0 });
    expect(b.history().canRedo).toBe(false);
  });

  it('does not record a no-op change', () => {
    const b = createCommandBus<Counter>();
    b.register({ id: 'same', label: 'Same', run: (s) => s });
    b.execute('same', { value: 1 });
    expect(b.history().canUndo).toBe(false);
  });

  it('groups commands inside a transaction into one undo entry', () => {
    const b = bus();
    const start: Counter = { value: 0 };
    const tx = b.beginTransaction('Drag', start);
    const a = b.execute('inc', start);
    const bState = a.ok ? a.value : start;
    const c = b.execute('inc', bState);
    const end = c.ok ? c.value : bState;
    b.endTransaction(tx, end);

    expect(end.value).toBe(2);
    expect(b.history().undoDepth).toBe(1);
    const undone = b.undo(end);
    expect(undone.value).toBe(0);
  });

  it('captures the pre-transaction state even if no command ran', () => {
    const b = bus();
    const start: Counter = { value: 5 };
    const tx = b.beginTransaction('Noop drag', start);
    b.endTransaction(tx, start);
    expect(b.history().canUndo).toBe(false);
  });

  it('does not record transient executions', () => {
    const b = bus();
    b.executeTransient('inc', { value: 0 });
    expect(b.history().canUndo).toBe(false);
  });

  it('isolates a throwing command as a typed failure', () => {
    const b = createCommandBus<Counter>();
    b.register({ id: 'boom', label: 'Boom', run: () => { throw new Error('kaboom'); } });
    const r = b.execute('boom', { value: 0 });
    expect(r.ok).toBe(false);
  });

  it('caps retained history at the configured limit', () => {
    const b = createCommandBus<Counter>({ historyLimit: 3 });
    b.register({ id: 'inc', label: 'Inc', run: (s) => ({ value: s.value + 1 }) });
    let state: Counter = { value: 0 };
    for (let i = 0; i < 10; i += 1) {
      const r = b.execute('inc', state);
      if (r.ok) state = r.value;
    }
    expect(b.history().undoDepth).toBe(3);
  });
});

describe('selection store', () => {
  it('replaces selection by default', () => {
    const s = createSelectionStore();
    s.select({ kind: 'layer', id: 'a' });
    s.select({ kind: 'layer', id: 'b' });
    expect(s.get().items).toEqual([{ kind: 'layer', id: 'b' }]);
  });

  it('toggles in additive mode', () => {
    const s = createSelectionStore();
    s.select({ kind: 'layer', id: 'a' });
    s.select({ kind: 'layer', id: 'b' }, true);
    expect(s.get().items).toHaveLength(2);
    s.select({ kind: 'layer', id: 'a' }, true);
    expect(s.get().items).toHaveLength(1);
  });

  it('distinguishes selection kinds with the same id', () => {
    const s = createSelectionStore();
    s.select({ kind: 'composition', id: 'x' });
    expect(s.has({ kind: 'composition', id: 'x' })).toBe(true);
    expect(s.has({ kind: 'layer', id: 'x' })).toBe(false);
  });

  it('notifies subscribers and stops after unsubscribe', () => {
    const s = createSelectionStore();
    let calls = 0;
    const unsub = s.events.subscribe(() => { calls += 1; });
    s.select({ kind: 'layer', id: 'a' });
    unsub();
    s.clear();
    expect(calls).toBe(1);
  });
});

describe('playhead store', () => {
  it('clamps seeks to the composition bounds', () => {
    const p = createPlayheadStore({ durationFrames: 100 });
    p.seek(500);
    expect(p.get().frame).toBe(99);
    p.seek(-20);
    expect(p.get().frame).toBe(0);
  });

  it('wraps when advancing past the end', () => {
    const p = createPlayheadStore({ durationFrames: 10 });
    p.seek(9);
    p.advance(1);
    expect(p.get().frame).toBe(0);
  });

  it('toggles playback', () => {
    const p = createPlayheadStore({ durationFrames: 10 });
    p.toggle();
    expect(p.get().playing).toBe(true);
    p.toggle();
    expect(p.get().playing).toBe(false);
  });

  it('does not emit when nothing changed', () => {
    const p = createPlayheadStore({ durationFrames: 10 });
    let calls = 0;
    p.events.subscribe(() => { calls += 1; });
    p.seek(0);
    expect(calls).toBe(0);
  });

  it('floors fractional frames', () => {
    const p = createPlayheadStore({ durationFrames: 10 });
    p.seek(3.9);
    expect(p.get().frame).toBe(3);
  });
});

describe('drag session', () => {
  it('tracks deltas from the origin', () => {
    const d = createDragSession();
    d.begin({ x: 10, y: 10 }, 'Move layer');
    const u = d.update({ x: 25, y: 5 });
    expect([u.dx, u.dy]).toEqual([15, -5]);
    expect(d.active).toBe(true);
  });

  it('ignores updates before a begin', () => {
    const d = createDragSession();
    const u = d.update({ x: 5, y: 5 });
    expect([u.dx, u.dy]).toEqual([0, 0]);
  });

  it('cancel restores the origin', () => {
    const d = createDragSession();
    d.begin({ x: 0, y: 0 }, 'Move');
    d.update({ x: 50, y: 50 });
    const u = d.cancel();
    expect([u.dx, u.dy]).toEqual([0, 0]);
  });

  it('commit ends the drag', () => {
    const d = createDragSession();
    d.begin({ x: 0, y: 0 }, 'Move');
    d.update({ x: 4, y: 4 });
    d.commit();
    expect(d.active).toBe(false);
  });
});
