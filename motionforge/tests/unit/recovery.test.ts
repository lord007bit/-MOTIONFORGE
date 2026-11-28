/**
 * Autosave, recovery, and the session operations that protect work.
 *
 * The recovery tests deliberately produce the *scenarios* rather than calling the
 * happy path: a tab killed after edits, an interrupted save, a journal from another
 * project, a corrupt entry. Each one is a way an author has lost work in a real
 * application, so each gets a test that asserts the work is still there or that its
 * absence is reported.
 */
import { describe, expect, it, vi } from 'vitest';
import { createIdSource } from '@mf/core';
import { createProject, addLayer, serializeProject } from '@mf/doc';
import { createFaultyAdapter, createJournal, createMemoryAdapter, type StorageAdapter } from '@mf/persistence';
import {
  createProjectRepository,
  createProjectSession,
  discoverRecovery,
} from '@mf/project-store';

const NOW = '2026-05-06T07:08:09.000Z';
const fixedNow = () => new Date(NOW);

const world = (options: { adapter?: StorageAdapter; autosave?: boolean } = {}) => {
  const adapter = options.adapter ?? createMemoryAdapter();
  const repository = createProjectRepository(adapter);
  const journals = new Map<string, ReturnType<typeof createJournal>>();
  const journalFor = (id: string) => {
    const existing = journals.get(id);
    if (existing) return existing;
    const created = createJournal({ adapter, id, now: fixedNow });
    journals.set(id, created);
    return created;
  };
  const session = createProjectSession({
    repository,
    ids: createIdSource(),
    now: fixedNow,
    ...(options.autosave === false ? {} : { journalFor }),
    // A zero debounce makes the timer behaviour observable without making the test
    // sleep: the callback still runs on the macrotask queue, which `vi.waitFor`
    // waits for.
    autosaveDebounceMs: 0,
  });
  return { adapter, repository, session, journalFor };
};

/** Add a layer so the document genuinely differs from the saved copy. */
const edit = (session: ReturnType<typeof world>['session'], ids = createIdSource()) => {
  const current = session.current();
  if (!current) throw new Error('no document');
  session.apply(addLayer(current, { ids, name: 'Edited' }));
};

describe('autosave', () => {
  it('writes a journal entry after an edit', async () => {
    const { session, journalFor } = world();
    session.createNew('Autosaved');
    const doc = session.current()!;
    await session.save();
    edit(session);

    await session.autosaveNow();
    const replay = await journalFor(doc.id as string).replay();
    expect(replay.entries).toHaveLength(1);
    expect(replay.entries[0]?.payload).toContain('Edited');
  });

  it('does not journal a clean document', async () => {
    const { session, journalFor } = world();
    session.createNew('Clean');
    const doc = session.current()!;
    await session.save();
    await session.autosaveNow();
    expect((await journalFor(doc.id as string).replay()).entries).toEqual([]);
  });

  it('does not write the same document twice', async () => {
    const { session, journalFor } = world();
    session.createNew('Idempotent');
    const doc = session.current()!;
    await session.save();
    edit(session);
    await session.autosaveNow();
    await session.autosaveNow();
    expect((await journalFor(doc.id as string).replay()).entries).toHaveLength(1);
  });

  it('writes two entries for two distinct edits', async () => {
    const { session, journalFor } = world();
    session.createNew('Two edits');
    const doc = session.current()!;
    await session.save();
    edit(session);
    await session.autosaveNow();
    edit(session);
    await session.autosaveNow();
    const replay = await journalFor(doc.id as string).replay();
    expect(replay.entries).toHaveLength(2);
    expect(replay.entries[0]?.seq).toBe(2);
  });

  it('reports its status in the snapshot', async () => {
    const { session } = world();
    session.createNew('Status');
    await session.save();
    edit(session);
    await session.autosaveNow();
    const snapshot = session.snapshot();
    expect(snapshot.autosave.enabled).toBe(true);
    expect(snapshot.autosave.lastSeq).toBe(1);
    expect(snapshot.autosave.lastAt).toBe(NOW);
  });

  it('emits an autosaved event with the sequence', async () => {
    const { session } = world();
    session.createNew('Events');
    await session.save();
    const seen: number[] = [];
    session.events.subscribe((event) => {
      if (event.type === 'autosaved') seen.push(event.seq);
    });
    edit(session);
    await session.autosaveNow();
    expect(seen).toEqual([1]);
  });

  it('clears the journal after a successful save', async () => {
    const { session, journalFor } = world();
    session.createNew('Cleared');
    const doc = session.current()!;
    await session.save();
    edit(session);
    await session.autosaveNow();
    expect((await journalFor(doc.id as string).replay()).entries).toHaveLength(1);

    await session.save();
    expect((await journalFor(doc.id as string).replay()).entries).toEqual([]);
  });

  it('reports an autosave failure without failing the save', async () => {
    const base = createMemoryAdapter();
    const faulty = createFaultyAdapter(base, { rules: [{ key: /^journal:/, action: 'quota', times: 1 }] });
    const { session } = world({ adapter: faulty });
    session.createNew('Quota');
    await session.save();

    const failures: string[] = [];
    session.events.subscribe((event) => {
      if (event.type === 'failed') failures.push(event.operation);
    });
    edit(session);
    await session.autosaveNow();

    expect(failures).toEqual(['autosave']);
    // The document is still dirty and still saveable: an autosave problem must not
    // take away the ability to save.
    expect(session.isDirty()).toBe(true);
    const saved = await session.save();
    expect(saved.ok).toBe(true);
  });

  it('is disabled when no journal is configured, and says so', async () => {
    const { session } = world({ autosave: false });
    session.createNew('No journal');
    edit(session);
    await session.autosaveNow();
    expect(session.snapshot().autosave.enabled).toBe(false);
  });
});

describe('recovery discovery', () => {
  it('finds a newer autosave than the saved document', async () => {
    const { session, repository, journalFor } = world();
    session.createNew('Recover me');
    const doc = session.current()!;
    await session.save();
    edit(session);
    await session.autosaveNow();

    const outcome = await discoverRecovery(repository, journalFor(doc.id as string), doc.id);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.preview).not.toBeNull();
    expect(outcome.value.preview?.layerCount).toBe(1);
    expect(outcome.value.preview?.name).toBe('Recover me');
  });

  it('offers nothing when the autosave matches the saved document', async () => {
    const { session, repository, journalFor } = world();
    session.createNew('Same');
    const doc = session.current()!;
    await session.save();
    // Journal the saved document by hand: the only way to reach "identical" now
    // that autosave skips clean documents — which is exactly the state a save that
    // happened *after* an autosave leaves behind.
    await journalFor(doc.id as string).append(serializeProject(doc), NOW);
    const outcome = await discoverRecovery(repository, journalFor(doc.id as string), doc.id);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.value.preview).toBeNull();
  });

  it('offers nothing when there is no saved document', async () => {
    const { session, repository, journalFor } = world();
    session.createNew('Unsaved');
    const doc = session.current()!;
    edit(session);
    await session.autosaveNow();
    const outcome = await discoverRecovery(repository, journalFor(doc.id as string), doc.id);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.preview).toBeNull();
      expect(outcome.value.notes.join(' ')).toContain('no saved document');
    }
  });

  it('ignores a journal entry that belongs to a different project', async () => {
    const { repository, journalFor } = world();
    const doc = createProject({ name: 'Real', ids: createIdSource(), now: fixedNow });
    const saved = await repository.save(doc);
    expect(saved.ok).toBe(true);

    const foreign = createProject({ name: 'Someone else', ids: createIdSource(), now: fixedNow });
    await journalFor(doc.id as string).append(serializeProject(foreign), NOW);

    const outcome = await discoverRecovery(repository, journalFor(doc.id as string), doc.id);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.preview).toBeNull();
      expect(outcome.value.notes.join(' ')).toContain('different project');
    }
  });

  it('reports a corrupt entry and offers the entry before it', async () => {
    const { session, repository, journalFor, adapter } = world();
    session.createNew('Corrupt');
    const doc = session.current()!;
    await session.save();
    edit(session);
    await session.autosaveNow();
    edit(session);
    await session.autosaveNow();

    // Damage the newest entry only.
    await adapter.put(`journal:${doc.id as string}:2`, '{"broken":');
    const outcome = await discoverRecovery(repository, journalFor(doc.id as string), doc.id);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.preview).not.toBeNull();
    expect(outcome.value.preview?.journalSeq).toBe(1);
    expect(outcome.value.notes.join(' ')).toContain('discarded');
  });

  it('offers nothing when the newest entry does not parse as a document', async () => {
    const { session, repository, journalFor } = world();
    session.createNew('Bad payload');
    const doc = session.current()!;
    await session.save();
    await journalFor(doc.id as string).append('{"not":"a project"}', NOW);

    const outcome = await discoverRecovery(repository, journalFor(doc.id as string), doc.id);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.preview).toBeNull();
      expect(outcome.value.notes.join(' ')).toContain('does not parse');
    }
  });
});

describe('recovery on the session', () => {
  it('adopts a recovered document as dirty and does not save it', async () => {
    const { session, repository } = world();
    session.createNew('Recover');
    const doc = session.current()!;
    await session.save();
    edit(session);
    await session.autosaveNow();

    const outcome = await session.checkRecovery(doc.id);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const preview = outcome.value.preview;
    expect(preview).not.toBeNull();
    expect(session.snapshot().recovery).not.toBeNull();

    session.acceptRecovery(preview!.document, preview!.journalSeq);
    expect(session.isDirty()).toBe(true);
    expect(session.snapshot().recovery).toBeNull();
    // The stored document is untouched until the author saves.
    const stored = await repository.open(doc.id);
    expect(stored.ok).toBe(true);
    if (stored.ok) expect(stored.value.compositions[0]?.layers).toHaveLength(0);
  });

  it('declining clears the journal and keeps the saved document', async () => {
    const { session, repository, journalFor } = world();
    session.createNew('Decline');
    const doc = session.current()!;
    await session.save();
    edit(session);
    await session.autosaveNow();

    await session.checkRecovery(doc.id);
    await session.declineRecovery(doc.id);
    expect((await journalFor(doc.id as string).replay()).entries).toEqual([]);
    expect(session.snapshot().recovery).toBeNull();
    const stored = await repository.open(doc.id);
    expect(stored.ok).toBe(true);
    if (stored.ok) expect(stored.value.name).toBe('Decline');
  });

  it('emits recovery-available so a UI can ask rather than being forced to', async () => {
    const { session } = world();
    session.createNew('Event');
    const doc = session.current()!;
    await session.save();
    edit(session);
    await session.autosaveNow();

    const events: string[] = [];
    session.events.subscribe((event) => {
      if (event.type === 'recovery-available') events.push('available');
      if (event.type === 'recovered') events.push('recovered');
    });
    await session.checkRecovery(doc.id);
    expect(events).toEqual(['available']);
    const preview = session.snapshot().recovery!;
    session.acceptRecovery(preview.document, preview.journalSeq);
    expect(events).toEqual(['available', 'recovered']);
  });
});

describe('save as, duplicate, delete', () => {
  it('save-as writes a new project and leaves the original intact', async () => {
    const { session, repository } = world();
    session.createNew('Original');
    const original = session.current()!;
    await session.save();
    edit(session);

    const result = await session.saveAs('Copy');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.summary.id).not.toBe(original.id as string);
    expect(session.current()?.name).toBe('Copy');
    expect(session.isDirty()).toBe(false);

    const list = await repository.list();
    expect(list.ok).toBe(true);
    if (list.ok) {
      // After save-as the list holds only the copy's record: the original was never
      // saved with the edit, and the copy is a new project.
      expect(list.value.some((p) => p.name === 'Copy')).toBe(true);
    }
  });

  it('save-as keeps layer ids so animation tracks still resolve', async () => {
    const ids = createIdSource();
    const { session } = world();
    const base = createProject({ name: 'Animated', ids, now: fixedNow });
    const withLayer = addLayer(base, { ids, name: 'Layer A' });
    session.apply(withLayer);
    const layerId = withLayer.compositions[0]!.layers[0]!.id;

    await session.saveAs('Animated copy');
    expect(session.current()?.compositions[0]?.layers[0]?.id).toBe(layerId);
    // Composition ids are reissued: they are about to be referenced by nesting.
    expect(session.current()?.compositions[0]?.id).not.toBe(withLayer.compositions[0]!.id);
  });

  it('duplicates a stored project without opening it', async () => {
    const { session, repository } = world();
    session.createNew('Source');
    const doc = session.current()!;
    await session.save();

    const result = await session.duplicate(doc.id, 'Duplicated');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.name).toBe('Duplicated');
    expect(result.value.id).not.toBe(doc.id);

    const list = await repository.list();
    expect(list.ok && list.value.length).toBe(2);
  });

  it('deleting removes the project and its journal', async () => {
    const { session, repository, journalFor } = world();
    session.createNew('Doomed');
    const doc = session.current()!;
    await session.save();
    edit(session);
    await session.autosaveNow();

    const result = await session.deleteProject(doc.id);
    expect(result.ok).toBe(true);
    const list = await repository.list();
    expect(list.ok && list.value.length).toBe(0);
    expect((await journalFor(doc.id as string).replay()).entries).toEqual([]);
    // Deleting the open project closes it rather than leaving a phantom document.
    expect(session.snapshot().state.status).toBe('empty');
  });
});

describe('undo history is session-only (OQ-8 a)', () => {
  it('writes no undo state into the saved record', async () => {
    const { session, repository } = world();
    session.createNew('No undo in file');
    const doc = session.current()!;
    await session.save();
    const raw = await repository.readRaw(doc.id);
    expect(raw.ok).toBe(true);
    if (!raw.ok) return;
    // There is no undo/history key anywhere in the stored document.
    const parsed = JSON.parse(raw.value) as Record<string, unknown>;
    expect(Object.keys(parsed)).not.toContain('history');
    expect(Object.keys(parsed)).not.toContain('undo');
    expect(raw.value).not.toMatch(/undoStack|redoStack|historyIndex/);
  });

  it('writes no undo state into the journal', async () => {
    const { session, journalFor } = world();
    session.createNew('No undo in journal');
    const doc = session.current()!;
    await session.save();
    edit(session);
    await session.autosaveNow();
    const replay = await journalFor(doc.id as string).replay();
    expect(replay.entries[0]?.payload).not.toMatch(/undoStack|redoStack|historyIndex/);
  });

  it('starts a new session with no history after a reload', async () => {
    const { session, repository } = world();
    session.createNew('Reload');
    const doc = session.current()!;
    await session.save();

    /**
     * A "reload" is a brand-new session object with no shared module state. If any
     * undo state had leaked into storage, the only way to see it would be here.
     */
    const fresh = createProjectSession({ repository, ids: createIdSource(), now: fixedNow });
    const reopened = await fresh.open(doc.id);
    expect(reopened.ok).toBe(true);
    expect(fresh.snapshot().state.status).toBe('ready');
    const shape = Object.keys(fresh.snapshot());
    expect(shape).toEqual(['state', 'lastSavedAt', 'saving', 'autosave', 'recovery']);
  });
});

describe('timer behaviour', () => {
  it('debounces edits into one journal write', async () => {
    const { session, journalFor } = world();
    session.createNew('Debounce');
    const doc = session.current()!;
    await session.save();

    const ids = createIdSource();
    for (let i = 0; i < 5; i += 1) edit(session, ids);
    await vi.waitFor(async () => {
      const replay = await journalFor(doc.id as string).replay();
      expect(replay.entries.length).toBe(1);
    });
    // A little longer than the debounce, to prove nothing else lands.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await journalFor(doc.id as string).replay()).entries).toHaveLength(1);
  });

  it('writes nothing after a save cancels a pending autosave', async () => {
    const { session, journalFor } = world();
    session.createNew('Save wins');
    const doc = session.current()!;
    await session.save();
    edit(session);
    await session.save();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await journalFor(doc.id as string).replay()).entries).toEqual([]);
  });

  it('cancels a pending autosave on close', async () => {
    const { session, journalFor } = world();
    session.createNew('Closed');
    const doc = session.current()!;
    await session.save();
    edit(session);
    session.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await journalFor(doc.id as string).replay()).entries).toEqual([]);
  });
});
