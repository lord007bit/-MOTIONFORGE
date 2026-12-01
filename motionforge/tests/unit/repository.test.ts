import { describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import { createProject, primaryComposition, serializeProject, type ProjectDocument, CURRENT_SCHEMA_VERSION } from '@mf/doc';
import { createMemoryAdapter } from '@mf/persistence';
import { createProjectRepository, PROJECT_KEY_PREFIX } from '@mf/project-store';

const fixedNow = () => new Date('2026-03-04T05:06:07.000Z');
const make = (name?: string): ProjectDocument =>
  createProject({ ...(name !== undefined ? { name } : {}), ids: sequentialIdSource(), now: fixedNow });

const setup = () => {
  const adapter = createMemoryAdapter();
  return { adapter, repo: createProjectRepository(adapter) };
};

describe('project repository', () => {
  it('saves and reopens a project losslessly', async () => {
    const { repo } = setup();
    const doc = make('Saved Reel');
    const saved = await repo.save(doc);
    expect(saved.ok).toBe(true);

    const opened = await repo.open(doc.id);
    expect(opened.ok).toBe(true);
    if (opened.ok) expect(opened.value).toEqual(doc);
  });

  it('namespaces project records so other data cannot collide', async () => {
    const { adapter, repo } = setup();
    await adapter.put('preference:theme', 'dark');
    const doc = make();
    await repo.save(doc);
    const list = await repo.list();
    expect(list.ok).toBe(true);
    if (list.ok) expect(list.value).toHaveLength(1);
    expect((await adapter.list()).map((r) => r.key)).toContain(`${PROJECT_KEY_PREFIX}${doc.id}`);
  });

  it('reports a typed NOT_FOUND for an unknown id', async () => {
    const { repo } = setup();
    const r = await repo.open('does-not-exist' as ProjectDocument['id']);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NOT_FOUND');
  });

  it('summarises name, counts and size for the library', async () => {
    const { repo } = setup();
    const doc = make('Summary Test');
    await repo.save(doc);
    const list = await repo.list();
    expect(list.ok).toBe(true);
    if (list.ok) {
      const s = list.value[0]!;
      expect(s.name).toBe('Summary Test');
      expect(s.compositionCount).toBe(1);
      expect(s.layerCount).toBe(0);
      expect(s.sizeBytes).toBeGreaterThan(0);
      expect(s.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    }
  });

  it('sorts the library by most recently updated', async () => {
    const { repo } = setup();
    const a = make('A');
    const b = make('B');
    await repo.save(a);
    await new Promise((r) => setTimeout(r, 10));
    await repo.save({ ...b, updatedAt: new Date(Date.now() + 1000).toISOString() });
    const list = await repo.list();
    if (list.ok) expect(list.value[0]?.name).toBe('B');
  });

  it('keeps the library listable when one record is corrupt', async () => {
    const { adapter, repo } = setup();
    const good = make('Good');
    await repo.save(good);
    await adapter.put(`${PROJECT_KEY_PREFIX}broken`, '{ this is not json');
    const list = await repo.list();
    expect(list.ok).toBe(true);
    if (list.ok) {
      expect(list.value).toHaveLength(2);
      const broken = list.value.find((p) => p.name === 'Unreadable project');
      expect(broken).toBeDefined();
      expect(broken?.schemaVersion).toBe(-1);
    }
  });

  it('removes a project', async () => {
    const { repo } = setup();
    const doc = make();
    await repo.save(doc);
    await repo.remove(doc.id);
    expect((await repo.open(doc.id)).ok).toBe(false);
  });

  it('exposes raw text without interpreting it', async () => {
    const { repo } = setup();
    const doc = make();
    await repo.save(doc);
    const raw = await repo.readRaw(doc.id);
    expect(raw.ok).toBe(true);
    if (raw.ok) expect(raw.value).toBe(serializeProject(doc));
  });

  it('preserves layer data through a save/open cycle', async () => {
    const { repo } = setup();
    const base = make();
    const comp = primaryComposition(base)!;
    const withLayers: ProjectDocument = {
      ...base,
      compositions: [{ ...comp, layers: [
        { id: 'id-000000aa' as never, name: 'BG', kind: 'solid', visible: true, locked: false,
          transform: { x: 10, y: 20, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 0.5 },
          solid: { color: { r: 0.2, g: 0.4, b: 0.6, a: 1 }, width: 320, height: 180 } },
      ] }],
    };
    await repo.save(withLayers);
    const opened = await repo.open(base.id);
    expect(opened.ok).toBe(true);
    if (opened.ok) expect(primaryComposition(opened.value)?.layers[0]?.name).toBe('BG');
  });
});
