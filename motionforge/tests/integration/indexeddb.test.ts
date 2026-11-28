/**
 * Real IndexedDB persistence. This is the test that proves "save, reload,
 * reopen, data restored" against an actual storage implementation rather than
 * an in-memory stub.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import { createProject, primaryComposition, addLayer, type ProjectDocument } from '@mf/doc';
import { createIndexedDbAdapter, isIndexedDbAvailable } from '@mf/persistence/indexeddb';
import { createProjectRepository, createProjectSession } from '@mf/project-store';

const fixedNow = () => new Date('2026-07-08T09:10:11.000Z');

const freshDb = async (): Promise<IDBFactory> => {
  const { IDBFactory } = await import('fake-indexeddb');
  const factory = new IDBFactory();
  Object.defineProperty(globalThis, 'indexedDB', { value: factory, configurable: true, writable: true });
  return factory;
};

describe('IndexedDB adapter', () => {
  beforeEach(async () => { await freshDb(); });

  it('detects availability', async () => {
    expect(await isIndexedDbAvailable()).toBe(true);
  });

  it('stores, reads back and reports byte size', async () => {
    const adapter = await createIndexedDbAdapter();
    await adapter.put('k1', 'hello world');
    const got = await adapter.get('k1');
    expect(got?.value).toBe('hello world');
    expect(got?.bytes).toBe(11);
  });

  it('returns null for a missing key', async () => {
    const adapter = await createIndexedDbAdapter();
    expect(await adapter.get('absent')).toBeNull();
  });

  it('overwrites and deletes', async () => {
    const adapter = await createIndexedDbAdapter();
    await adapter.put('k', 'one');
    await adapter.put('k', 'two!');
    expect((await adapter.get('k'))?.value).toBe('two!');
    await adapter.delete('k');
    expect(await adapter.get('k')).toBeNull();
  });

  it('lists records', async () => {
    const adapter = await createIndexedDbAdapter();
    await adapter.put('a', '1');
    await adapter.put('b', '2');
    const list = await adapter.list();
    expect(list.map((r) => r.key).sort()).toEqual(['a', 'b']);
  });

  it('clears the store', async () => {
    const adapter = await createIndexedDbAdapter();
    await adapter.put('a', '1');
    await adapter.clear();
    expect(await adapter.list()).toHaveLength(0);
  });
});

describe('persistence across a simulated reload', () => {
  it('survives a new adapter instance over the same database', async () => {
    const adapter1 = await createIndexedDbAdapter();
    const repo1 = createProjectRepository(adapter1);
    const ids = sequentialIdSource();
    const doc = createProject({ name: 'Persisted', ids, now: fixedNow });
    await repo1.save(doc);

    // Simulate a page reload: brand-new adapter, same underlying DB.
    const adapter2 = await createIndexedDbAdapter();
    const repo2 = createProjectRepository(adapter2);
    const reopened = await repo2.open(doc.id);

    expect(reopened.ok).toBe(true);
    if (reopened.ok) {
      expect(reopened.value.name).toBe('Persisted');
      expect(reopened.value).toEqual(doc);
    }
  });

  it('round-trips layers added after creation', async () => {
    const adapter = await createIndexedDbAdapter();
    const repo = createProjectRepository(adapter);
    const ids = sequentialIdSource();
    const base = createProject({ name: 'With Layers', ids, now: fixedNow });
    const withLayer: ProjectDocument = addLayer(base, { ids, name: 'Backdrop', kind: 'solid' });
    await repo.save(withLayer);

    const adapter2 = await createIndexedDbAdapter();
    const repo2 = createProjectRepository(adapter2);
    const r = await repo2.open(base.id);
    expect(r.ok).toBe(true);
    if (r.ok) expect(primaryComposition(r.value)?.layers.map((l) => l.name)).toEqual(['Backdrop']);
  });

  it('runs the full lifecycle through a session: create, save, reload, open', async () => {
    const adapter1 = await createIndexedDbAdapter();
    const session1 = createProjectSession({
      repository: createProjectRepository(adapter1),
      ids: sequentialIdSource(),
      now: fixedNow,
    });

    const created = session1.createNew('Lifecycle');
    expect(session1.isDirty()).toBe(true);
    const saved = await session1.save();
    expect(saved.ok).toBe(true);
    expect(session1.isDirty()).toBe(false);

    const adapter2 = await createIndexedDbAdapter();
    const session2 = createProjectSession({
      repository: createProjectRepository(adapter2),
      ids: sequentialIdSource(),
      now: fixedNow,
    });

    const listed = await session2.listProjects();
    expect(listed.ok).toBe(true);
    if (listed.ok) expect(listed.value.some((p) => p.id === created.id)).toBe(true);

    const opened = await session2.open(created.id);
    expect(opened.ok).toBe(true);
    expect(session2.current()?.name).toBe('Lifecycle');
    expect(session2.isDirty()).toBe(false);
  });

  it('surfaces a corrupt stored record as a typed error, not a crash', async () => {
    const adapter = await createIndexedDbAdapter();
    await adapter.put('project:corrupt', '{not valid json');
    const repo = createProjectRepository(adapter);
    const r = await repo.open('corrupt' as never);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('INVALID_PROJECT');
  });
});
