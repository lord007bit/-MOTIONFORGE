import { describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import { createProject, serializeProject } from '@mf/doc';
import { createMemoryAdapter } from '@mf/persistence';
import { createProjectRepository, createProjectSession } from '@mf/project-store';

const fixedNow = () => new Date('2026-05-06T07:08:09.000Z');

const setup = () => {
  const repo = createProjectRepository(createMemoryAdapter());
  const session = createProjectSession({ repository: repo, ids: sequentialIdSource(), now: fixedNow });
  return { repo, session };
};

describe('project session lifecycle', () => {
  it('starts empty', () => {
    const { session } = setup();
    expect(session.snapshot().state.status).toBe('empty');
    expect(session.current()).toBeNull();
  });

  it('creates a new project in the ready state, dirty', () => {
    const { session } = setup();
    const doc = session.createNew('Session Test');
    expect(doc.name).toBe('Session Test');
    const state = session.snapshot().state;
    expect(state.status).toBe('ready');
    if (state.status === 'ready') expect(state.dirty).toBe(true);
  });

  it('saves and clears the dirty flag', async () => {
    const { session } = setup();
    session.createNew('Save Me');
    expect(session.isDirty()).toBe(true);
    const result = await session.save();
    expect(result.ok).toBe(true);
    expect(session.isDirty()).toBe(false);
    expect(session.snapshot().lastSavedAt).not.toBeNull();
  });

  it('opens a saved project as clean', async () => {
    const { session } = setup();
    const doc = session.createNew('Reopen Me');
    await session.save();
    session.close();
    expect(session.snapshot().state.status).toBe('empty');

    const opened = await session.open(doc.id);
    expect(opened.ok).toBe(true);
    expect(session.isDirty()).toBe(false);
    expect(session.current()?.name).toBe('Reopen Me');
  });

  it('marks the document dirty when edited after a save', async () => {
    const { session } = setup();
    session.createNew('Edit Me');
    await session.save();
    session.rename('Edited');
    expect(session.isDirty()).toBe(true);
    expect(session.current()?.name).toBe('Edited');
  });

  it('reports a failed open as an error state, not a silent no-op', async () => {
    const { session } = setup();
    const r = await session.open('missing-project-id' as never);
    expect(r.ok).toBe(false);
    expect(session.snapshot().state.status).toBe('error');
  });

  it('emits events for state changes so the UI can subscribe', async () => {
    const { session } = setup();
    const seen: string[] = [];
    const unsub = session.events.subscribe((e) => seen.push(e.type));
    session.createNew('Events');
    await session.save();
    unsub();
    expect(seen).toContain('state');
    expect(seen).toContain('saved');
  });

  it('keeps the document dirty when a save fails', async () => {
    const repo = createProjectRepository(createMemoryAdapter({ available: false }));
    const session = createProjectSession({ repository: repo, ids: sequentialIdSource(), now: fixedNow });
    session.createNew('Will Fail');
    const r = await session.save();
    expect(r.ok).toBe(false);
    expect(session.isDirty()).toBe(true);
    if (!r.ok) expect(r.error.code).toBe('STORAGE_UNAVAILABLE');
  });

  it('refuses to save when no project is open', async () => {
    const { session } = setup();
    const r = await session.save();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('CONFLICT');
  });

  it('lists saved projects through the session', async () => {
    const { session } = setup();
    session.createNew('Listed');
    await session.save();
    const list = await session.listProjects();
    expect(list.ok).toBe(true);
    if (list.ok) expect(list.value.some((p) => p.name === 'Listed')).toBe(true);
  });

  it('stamps updatedAt on save without touching createdAt', async () => {
    const { session } = setup();
    const doc = session.createNew('Stamp');
    await session.save();
    const after = session.current()!;
    expect(after.createdAt).toBe(doc.createdAt);
    expect(after.updatedAt).toBe('2026-05-06T07:08:09.000Z');
  });

  it('restores a saved document with identical content and canonical form', async () => {
    const { session } = setup();
    const created = session.createNew('Round Trip');
    await session.save();
    const before = session.current()!;
    const canonical = serializeProject(before);
    session.close();
    await session.open(created.id);
    const after = session.current()!;

    // Content must be identical...
    expect(after).toEqual(before);
    // ...and re-serialising must reproduce the exact stored bytes. Key order can
    // differ in memory (insertion order) because the canonical key order is
    // imposed at the serialization boundary, which is the only place it matters.
    expect(serializeProject(after)).toBe(canonical);
  });

  it('creates independent projects with distinct ids', () => {
    const { session } = setup();
    const a = session.createNew('A');
    const b = session.createNew('B');
    expect(a.id).not.toBe(b.id);
  });

  it('keeps a project created by the factory valid when reopened', async () => {
    const { repo } = setup();
    const doc = createProject({ name: 'Factory', ids: sequentialIdSource(), now: fixedNow });
    const saved = await repo.save(doc);
    expect(saved.ok).toBe(true);
    const reopened = await repo.open(doc.id);
    expect(reopened.ok).toBe(true);
  });
});
