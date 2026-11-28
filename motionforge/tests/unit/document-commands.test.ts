import { describe, expect, it } from 'vitest';
import { addLayer, createProject, primaryComposition, type ProjectDocument } from '@mf/doc';
import { sequentialIdSource } from '@mf/core';
import { createCommandBus, type CommandDefinition } from '@mf/editor-core';
import { documentCommands, layerById } from '../../apps/motionforge/src/commands/documentCommands.js';

/**
 * Document commands and the undo history built on them.
 *
 * These are pure functions, so the tests need no browser and no React. That is
 * the point: an interactive control is only real if there is a command path
 * behind it that can be verified without a pointer.
 */

const ids = sequentialIdSource();
const now = (): Date => new Date('2026-01-01T00:00:00.000Z');

function project(layerCount = 2): ProjectDocument {
  let doc = createProject({ name: 'Commands', ids, now, width: 640, height: 360 });
  for (let i = 0; i < layerCount; i += 1) {
    doc = addLayer(doc, { ids, name: `Layer ${String(i + 1)}`, kind: 'solid' });
  }
  return doc;
}

const layerIds = (doc: ProjectDocument): string[] =>
  (primaryComposition(doc)?.layers ?? []).map((l) => l.id);

describe('setLayerVisibility', () => {
  it('hides a layer in the document', () => {
    const doc = project();
    const id = layerIds(doc)[0]!;
    const next = documentCommands.setLayerVisibility(doc, id, false);
    expect(layerById(next, id)?.visible).toBe(false);
  });

  it('leaves other layers untouched', () => {
    const doc = project();
    const [a, b] = layerIds(doc) as [string, string];
    const next = documentCommands.setLayerVisibility(doc, a, false);
    expect(layerById(next, b)?.visible).toBe(true);
  });

  it('does not mutate the input document', () => {
    const doc = project();
    const id = layerIds(doc)[0]!;
    const before = JSON.stringify(doc);
    documentCommands.setLayerVisibility(doc, id, false);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('returns the same reference when nothing changes', () => {
    // Identity matters: the undo bus drops entries where before === after, so a
    // no-op that allocated a new document would fill the history with entries
    // that undo to an identical state.
    const doc = project();
    const id = layerIds(doc)[0]!;
    expect(documentCommands.setLayerVisibility(doc, id, true)).toBe(doc);
  });

  it('ignores an unknown layer id', () => {
    const doc = project();
    expect(documentCommands.setLayerVisibility(doc, 'nope', false)).toBe(doc);
  });
});

describe('toggleLayerVisibility', () => {
  it('round-trips', () => {
    const doc = project();
    const id = layerIds(doc)[0]!;
    const hidden = documentCommands.toggleLayerVisibility(doc, id);
    const shown = documentCommands.toggleLayerVisibility(hidden, id);
    expect(layerById(hidden, id)?.visible).toBe(false);
    expect(layerById(shown, id)?.visible).toBe(true);
  });
});

describe('setLayerLocked', () => {
  it('locks and unlocks', () => {
    const doc = project();
    const id = layerIds(doc)[0]!;
    const locked = documentCommands.setLayerLocked(doc, id, true);
    expect(layerById(locked, id)?.locked).toBe(true);
    expect(layerById(documentCommands.setLayerLocked(locked, id, false), id)?.locked).toBe(false);
  });
});

describe('patchLayer', () => {
  it('renames a layer', () => {
    const doc = project();
    const id = layerIds(doc)[0]!;
    const next = documentCommands.patchLayer(doc, id, { name: 'Renamed' });
    expect(layerById(next, id)?.name).toBe('Renamed');
  });

  it('updates a transform', () => {
    const doc = project();
    const id = layerIds(doc)[0]!;
    const next = documentCommands.patchLayer(doc, id, {
      transform: { x: 12, y: 34, scaleX: 2, scaleY: 2, rotationDeg: 15, opacity: 0.5 },
    });
    const layer = layerById(next, id)!;
    expect(layer.transform).toEqual({ x: 12, y: 34, scaleX: 2, scaleY: 2, rotationDeg: 15, opacity: 0.5 });
  });

  it('returns the same reference for an identical patch', () => {
    const doc = project();
    const id = layerIds(doc)[0]!;
    const existing = layerById(doc, id)!.transform;
    expect(documentCommands.patchLayer(doc, id, { transform: existing })).toBe(doc);
  });
});

describe('undo history over document commands', () => {
  /** Bind the command bus exactly as the app hook does. */
  function history() {
    const bus = createCommandBus<ProjectDocument>({ historyLimit: 50 });
    bus.register({ id: 'doc.apply', label: 'Edit', run: (s) => s });
    const apply = (label: string, before: ProjectDocument, after: ProjectDocument): ProjectDocument => {
      const def: CommandDefinition<ProjectDocument> = { id: 'doc.apply', label, run: () => after };
      (bus as unknown as { register: (c: CommandDefinition<ProjectDocument>) => void }).register(def);
      const result = bus.execute('doc.apply', before);
      if (!result.ok) throw new Error('command failed');
      return result.value;
    };
    return { bus, apply };
  }

  it('undoes a visibility change', () => {
    const { bus, apply } = history();
    const doc = project();
    const id = layerIds(doc)[0]!;
    const after = apply('Hide layer', doc, documentCommands.setLayerVisibility(doc, id, false));
    expect(layerById(after, id)?.visible).toBe(false);

    const undone = bus.undo(after);
    expect(layerById(undone, id)?.visible).toBe(true);
  });

  it('redoes it again', () => {
    const { bus, apply } = history();
    const doc = project();
    const id = layerIds(doc)[0]!;
    const after = apply('Hide layer', doc, documentCommands.setLayerVisibility(doc, id, false));
    const undone = bus.undo(after);
    const redone = bus.redo(undone);
    expect(layerById(redone, id)?.visible).toBe(false);
  });

  it('exposes labels for the UI', () => {
    const { bus, apply } = history();
    const doc = project();
    const id = layerIds(doc)[0]!;
    apply('Hide layer', doc, documentCommands.setLayerVisibility(doc, id, false));
    expect(bus.history().undoLabel).toBe('Hide layer');
    expect(bus.history().canUndo).toBe(true);
  });

  it('does not record a no-op edit', () => {
    const { bus, apply } = history();
    const doc = project();
    const id = layerIds(doc)[0]!;
    // Setting visibility to its current value returns the same document, which
    // must not produce an undo entry.
    const same = documentCommands.setLayerVisibility(doc, id, true);
    apply('Show layer', doc, same);
    expect(bus.history().canUndo).toBe(false);
  });

  it('keeps independent edits as separate undo entries', () => {
    const { bus, apply } = history();
    const doc = project();
    const [a, b] = layerIds(doc) as [string, string];
    const step1 = apply('Hide A', doc, documentCommands.setLayerVisibility(doc, a, false));
    const step2 = apply('Hide B', step1, documentCommands.setLayerVisibility(step1, b, false));

    expect(bus.history().undoDepth).toBe(2);
    const undone = bus.undo(step2);
    expect(layerById(undone, b)?.visible).toBe(true);
    expect(layerById(undone, a)?.visible).toBe(false);
  });

  it('coalesces a gesture into one undo entry', () => {
    const { bus, apply } = history();
    const doc = project();
    const id = layerIds(doc)[0]!;
    const base = layerById(doc, id)!.transform;

    const tx = bus.beginTransaction('Move layer', doc);
    let working = doc;
    for (const x of [10, 20, 30, 40]) {
      working = apply('Move', working, documentCommands.patchLayer(working, id, {
        transform: { ...base, x },
      }));
    }
    bus.endTransaction(tx, working);

    // Four intermediate documents, one user action, one undo entry.
    expect(bus.history().undoDepth).toBe(1);
    const undone = bus.undo(working);
    expect(layerById(undone, id)?.transform.x).toBe(base.x);
  });
});
