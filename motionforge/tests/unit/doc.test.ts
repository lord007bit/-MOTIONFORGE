import { describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import {
  addLayer,
  createProject,
  deserializeProject,
  primaryComposition,
  renameProject,
  serializeProject,
  validateProjectDocument,
  CURRENT_SCHEMA_VERSION,
  DOCUMENT_KIND,
  MIGRATIONS,
  migrateToCurrent,
  needsMigration,
  isNewerThanSupported,
} from '@mf/doc';

const fixedNow = () => new Date('2026-01-02T03:04:05.000Z');
const make = () => createProject({ ids: sequentialIdSource(), now: fixedNow });

describe('project creation', () => {
  it('creates a valid document at the current schema version', () => {
    const doc = make();
    expect(doc.kind).toBe(DOCUMENT_KIND);
    expect(doc.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(validateProjectDocument(doc).ok).toBe(true);
  });

  it('starts with exactly one composition and no layers', () => {
    const doc = make();
    expect(doc.compositions).toHaveLength(1);
    expect(primaryComposition(doc)?.layers).toHaveLength(0);
  });

  it('uses the documented default composition settings', () => {
    const s = primaryComposition(make())!.settings;
    expect([s.width, s.height]).toEqual([1920, 1080]);
    expect(s.fpsNumerator / s.fpsDenominator).toBe(30);
    expect(s.durationFrames).toBe(300);
  });

  it('records created and updated timestamps from the injected clock', () => {
    const doc = make();
    expect(doc.createdAt).toBe('2026-01-02T03:04:05.000Z');
    expect(doc.updatedAt).toBe(doc.createdAt);
  });

  it('falls back to the default name when given a blank name', () => {
    expect(createProject({ name: '   ', ids: sequentialIdSource(), now: fixedNow }).name).toBe('Untitled Project');
  });

  it('trims a supplied name', () => {
    expect(createProject({ name: '  Reel 2026  ', ids: sequentialIdSource(), now: fixedNow }).name).toBe('Reel 2026');
  });

  it('assigns distinct stable ids', () => {
    const doc = make();
    const comp = primaryComposition(doc)!;
    expect(comp.id).not.toBe(doc.id);
  });

  it('freezes the document so accidental mutation cannot corrupt it', () => {
    const doc = make();
    expect(Object.isFrozen(doc)).toBe(true);
    expect(() => {
      (doc as unknown as { name: string }).name = 'hacked';
    }).toThrow();
  });
});

describe('layer and name edits', () => {
  it('appends layers immutably with stable ids', () => {
    const ids = sequentialIdSource();
    const doc = createProject({ ids, now: fixedNow });
    const a = addLayer(doc, { ids, name: 'Backdrop', kind: 'solid' });
    const b = addLayer(a, { ids, name: 'Title', kind: 'text' });

    expect(doc).not.toBe(a);
    expect(primaryComposition(a)?.layers).toHaveLength(1);
    expect(primaryComposition(b)?.layers.map((l) => l.name)).toEqual(['Backdrop', 'Title']);
    expect(primaryComposition(b)?.layers[1]?.kind).toBe('text');
  });

  it('renames a project', () => {
    const doc = renameProject(make(), 'Brand Reel');
    expect(doc.name).toBe('Brand Reel');
  });

  it('returns the same document when the name is unchanged', () => {
    const doc = make();
    expect(renameProject(doc, doc.name)).toBe(doc);
  });
});

describe('validation', () => {
  it('rejects non-objects', () => {
    expect(validateProjectDocument('nope').ok).toBe(false);
    expect(validateProjectDocument(null).ok).toBe(false);
  });

  it('rejects the wrong document kind', () => {
    const r = validateProjectDocument({ kind: 'other', schemaVersion: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('wrong_kind');
  });

  it('reports an unsupported version distinctly from malformed data', () => {
    const doc = { ...make(), schemaVersion: 99 };
    const r = validateProjectDocument(doc);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe('unsupported_version');
      expect(r.foundVersion).toBe(99);
    }
  });

  it('flags an empty composition list', () => {
    const doc = { ...make(), compositions: [] };
    const r = validateProjectDocument(doc);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.path === '$.compositions')).toBe(true);
  });

  it('flags duplicate composition ids', () => {
    const base = make();
    const comp = primaryComposition(base)!;
    const r = validateProjectDocument({ ...base, compositions: [comp, comp] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.message === 'duplicate composition id')).toBe(true);
  });

  it('flags out-of-range opacity and colour channels', () => {
    const base = make();
    const comp = primaryComposition(base)!;
    const broken = {
      ...base,
      compositions: [{
        ...comp,
        settings: { ...comp.settings, background: { r: 2, g: -1, b: 0, a: 1 } },
        layers: [{
          id: 'id-00000009', name: 'L', kind: 'solid', visible: true, locked: false,
          transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 5 },
        }],
      }],
    };
    const r = validateProjectDocument(broken);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      const paths = r.issues.map((i) => i.path);
      expect(paths).toContain('$.compositions[0].settings.background.r');
      expect(paths).toContain('$.compositions[0].layers[0].transform.opacity');
    }
  });

  it('rejects a bad layer kind', () => {
    const base = make();
    const comp = primaryComposition(base)!;
    const broken = { ...base, compositions: [{ ...comp, layers: [{ id: 'x', name: 'y', kind: 'wormhole', visible: true, locked: false, transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 } }] }] };
    const r = validateProjectDocument(broken);
    expect(r.ok).toBe(false);
  });
});

describe('serialization round trip', () => {
  it('round-trips a project without loss', () => {
    const doc = make();
    const text = serializeProject(doc);
    const back = deserializeProject(text);
    expect(back.ok).toBe(true);
    if (back.ok) expect(back.document).toEqual(doc);
  });

  it('emits stable key order so repeated saves are byte-identical', () => {
    const doc = make();
    expect(serializeProject(doc)).toBe(serializeProject(doc));
    const text = serializeProject(doc);
    expect(text.indexOf('"kind"')).toBeLessThan(text.indexOf('"name"'));
  });

  it('rejects malformed JSON without throwing', () => {
    const r = deserializeProject('{ not json');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('INVALID_PROJECT');
  });

  it('rejects a JSON array', () => {
    expect(deserializeProject('[1,2,3]').ok).toBe(false);
  });

  it('refuses a document from a newer schema with a clear code', () => {
    const r = deserializeProject(JSON.stringify({ ...make(), schemaVersion: CURRENT_SCHEMA_VERSION + 1 }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('UNSUPPORTED_SCHEMA_VERSION');
  });

  it('surfaces issue paths for damaged data', () => {
    const doc = make();
    const damaged = { ...doc, name: '' };
    const r = deserializeProject(JSON.stringify(damaged));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.issues?.some((i) => i.path === '$.name')).toBe(true);
  });
});

describe('migration infrastructure', () => {
  it('registers exactly the migrations needed to reach the current version', () => {
    // A contiguous chain from version 1 to CURRENT_SCHEMA_VERSION, with no gaps:
    // a gap is what would let a v1 document fail to load after a schema bump.
    expect(MIGRATIONS.length).toBe(CURRENT_SCHEMA_VERSION - 1);
    let expectedFrom = 1;
    for (const m of MIGRATIONS) {
      expect(m.from).toBe(expectedFrom);
      expect(m.to).toBe(m.from + 1);
      expectedFrom = m.to;
    }
    expect(expectedFrom).toBe(CURRENT_SCHEMA_VERSION);
  });

  it('migrates a v1 document to v2 by adding empty animation tracks', () => {
    const v1 = {
      schemaVersion: 1,
      kind: 'motionforge.project',
      name: 'Old project',
      compositions: [{ id: 'c1', name: 'Comp', settings: {}, layers: [{ id: 'l1' }] }],
    };
    const r = migrateToCurrent(v1);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.document['schemaVersion']).toBe(CURRENT_SCHEMA_VERSION);
      const comps = r.document['compositions'] as { tracks?: unknown[]; layers: unknown[] }[];
      expect(comps[0]!.tracks).toEqual([]);
      // The migration must not disturb existing content.
      expect(comps[0]!.layers).toHaveLength(1);
      expect(r.document['name']).toBe('Old project');
    }
  });

  it('does not overwrite tracks that already exist', () => {
    const withTracks = {
      schemaVersion: 1,
      compositions: [{ id: 'c1', name: 'Comp', settings: {}, layers: [], tracks: [{ layerId: 'l1', property: 'transform.x', keys: [] }] }],
    };
    const r = migrateToCurrent(withTracks);
    expect(r.ok).toBe(true);
    if (r.ok) {
      const comps = r.document['compositions'] as { tracks: unknown[] }[];
      expect(comps[0]!.tracks).toHaveLength(1);
    }
  });

  it('treats older versions as needing migration and newer as unsupported', () => {
    expect(needsMigration(0)).toBe(true);
    expect(needsMigration(CURRENT_SCHEMA_VERSION)).toBe(false);
    expect(isNewerThanSupported(CURRENT_SCHEMA_VERSION + 1)).toBe(true);
  });

  it('reports a missing migration step rather than silently passing', () => {
    const r = migrateToCurrent({ schemaVersion: 0, kind: 'motionforge.project' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('MIGRATION_FAILED');
  });

  it('walks a migration chain in order', () => {
    // A chain must reach the current version; a partial chain is a gap and must
    // be refused rather than leaving the document half-migrated.
    const chain = Array.from({ length: CURRENT_SCHEMA_VERSION }, (_, i) => ({
      from: i,
      to: i + 1,
      describe: `v${String(i)}->v${String(i + 1)} step`,
      migrate: (d: Record<string, unknown>) => ({ ...d, name: `Migrated to ${String(i + 1)}` }),
    }));
    const r = migrateToCurrent({ schemaVersion: 0 }, chain);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.document['schemaVersion']).toBe(CURRENT_SCHEMA_VERSION);
      expect(r.document['name']).toBe(`Migrated to ${String(CURRENT_SCHEMA_VERSION)}`);
      expect(r.applied).toHaveLength(CURRENT_SCHEMA_VERSION);
    }
  });

  it('treats a throwing migration as a typed failure', () => {
    const chain = [{ from: 0, to: 1, describe: 'boom', migrate: () => { throw new Error('nope'); } }];
    const r = migrateToCurrent({ schemaVersion: 0 }, chain);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('MIGRATION_FAILED');
  });

  it('refuses to run a document from the future', () => {
    const r = migrateToCurrent({ schemaVersion: 99 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('UNSUPPORTED_SCHEMA_VERSION');
  });
});
