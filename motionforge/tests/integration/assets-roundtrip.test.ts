/**
 * Stage 5 integration: the round trip through real storage.
 *
 * ## Why an integration test and not a unit test
 *
 * The unit suites prove each layer in isolation against fakes. This file proves the
 * thing the user actually depends on — that a project saved through the repository
 * and an image stored through the asset store come back **after a reload**, with the
 * same bytes and the same hash — using a fresh pair of stores over one shared
 * backend, which is what a page reload amounts to.
 *
 * ## What "reload" means here
 *
 * A new adapter instance over the same in-memory backing map. That is not IndexedDB,
 * but it exercises the property that matters and that a fresh object literals fake
 * would not: nothing may be held in a closure, a cache or a module-level variable
 * that a real reload would lose. `tests/integration/indexeddb.test.ts` covers the
 * IndexedDB implementation itself.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createIdSource } from '@mf/core';
import { addLayer, createProject, serializeProject } from '@mf/doc';
import { createJournal, type ByteStore, type StorageAdapter } from '@mf/persistence';
import { sha256Hex } from '@mf/persistence/hash';
import { createAssetStore, createProjectRepository, createProjectSession } from '@mf/project-store';

/**
 * A storage backend that survives being "reloaded".
 *
 * The state is held in this closure — deliberately *outside* the adapter — so that
 * `adapter()` produces a genuinely fresh adapter over the same data. A test that
 * reused one adapter instance would never catch state cached inside it.
 */
const createReloadableBackend = (): { adapter: () => StorageAdapter; bytes: () => ByteStore } => {
  const rows = new Map<string, string>();
  const payloads = new Map<string, Uint8Array>();

  const adapter = (): StorageAdapter => ({
    kind: 'memory',
    available: true,
    async get(key) {
      const value = rows.get(key);
      return value === undefined
        ? null
        : { key, value, updatedAt: new Date().toISOString(), bytes: new TextEncoder().encode(value).length };
    },
    async put(key, value) {
      rows.set(key, value);
      return { key, value, updatedAt: new Date().toISOString(), bytes: new TextEncoder().encode(value).length };
    },
    async delete(key) {
      rows.delete(key);
    },
    async list() {
      return [...rows.entries()].map(([key, value]) => ({
        key,
        updatedAt: new Date().toISOString(),
        bytes: new TextEncoder().encode(value).length,
      }));
    },
    async clear() {
      rows.clear();
    },
    async estimate() {
      return { usedBytes: 0, quotaBytes: null };
    },
  });

  const bytes = (): ByteStore => ({
    kind: 'memory',
    available: true,
    async put(id, data) {
      payloads.set(id, data);
      return { bytes: data.byteLength };
    },
    async get(id) {
      return payloads.get(id) ?? null;
    },
    async delete(id) {
      payloads.delete(id);
    },
    async list() {
      // The store's contract: keys with their sizes, not bare names.
      return [...payloads.entries()].map(([key, data]) => ({ key, bytes: data.byteLength, updatedAt: new Date().toISOString() }));
    },
    async clear() {
      payloads.clear();
    },
    async estimate() {
      return { usedBytes: [...payloads.values()].reduce((sum, data) => sum + data.byteLength, 0), quotaBytes: null };
    },
  });

  /** Removes a byte payload while leaving its metadata: the eviction case. */
  return { adapter, bytes };
};

const makeDocument = () => {
  const ids = createIdSource();
  const base = createProject({ name: 'Round Trip', ids, now: () => new Date('2026-07-01T10:00:00.000Z'), width: 128, height: 72 });
  return addLayer(base, {
    ids,
    name: 'Backdrop',
    kind: 'solid',
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
  });
};

/** A small but real PNG: the 1×1 red pixel every encoder agrees on. */
const PNG_1PX = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

describe('asset storage survives a reload', () => {
  let backend: ReturnType<typeof createReloadableBackend>;

  beforeEach(() => {
    backend = createReloadableBackend();
  });

  it('returns identical bytes and a matching hash after reopening the store', async () => {
    const first = createAssetStore(backend.adapter(), backend.bytes());
    const hash = await sha256Hex(PNG_1PX);
    const written = await first.put(
      {
        id: 'asset-png',
        name: 'dot.png',
        mimeType: 'image/png',
        bytes: PNG_1PX.byteLength,
        width: 1,
        height: 1,
        hash,
        colourSpace: 'srgb',
        kind: 'image',
      },
      PNG_1PX,
    );
    expect(written.ok).toBe(true);

    // "Reload": a new asset store over the same backend, with nothing carried over.
    const second = createAssetStore(backend.adapter(), backend.bytes());
    const read = await second.read('asset-png');
    expect(read).not.toBeNull();
    expect(read!.meta.hash).toBe(hash);
    expect([...(read!.bytes ?? [])]).toEqual([...PNG_1PX]);

    /**
     * The hash is recomputed from the bytes that came back, not compared against a
     * stored field. A store that returned corrupt bytes *and* trusted its own
     * metadata would pass a `hash === meta.hash` assertion and fail this one.
     */
    expect(await sha256Hex(read!.bytes)).toBe(hash);
  });

  it('reports usage from the bytes actually held', async () => {
    const store = createAssetStore(backend.adapter(), backend.bytes());
    const hash = await sha256Hex(PNG_1PX);
    await store.put(
      { id: 'a1', name: 'one.png', mimeType: 'image/png', bytes: PNG_1PX.byteLength, width: 1, height: 1, hash, colourSpace: 'srgb', kind: 'image' },
      PNG_1PX,
    );
    const usage = await store.usage();
    expect(usage.records).toBe(1);
    expect(usage.bytes).toBe(PNG_1PX.byteLength);
  });

  it('keeps metadata after the bytes are evicted, so a layer can say what is missing', async () => {
    const store = createAssetStore(backend.adapter(), backend.bytes());
    const hash = await sha256Hex(PNG_1PX);
    await store.put(
      { id: 'a1', name: 'one.png', mimeType: 'image/png', bytes: PNG_1PX.byteLength, width: 1, height: 1, hash, colourSpace: 'srgb', kind: 'image' },
      PNG_1PX,
    );

    /**
     * Browser eviction removes the byte payload and leaves the record, or the other
     * way round — there is no cross-store transaction. Both orders must leave the
     * library in a describable state rather than an error on load.
     */
    /**
     * Browser eviction removes payloads, not records. Simulate exactly that, then
     * reopen: the library must still describe the asset, and `read` must return
     * null rather than throwing — a missing payload is a fact to display, and a
     * layer whose image is gone is drawn as missing, not crashed into.
     */
    // The store's own key format, so this deletes what the store reads: the
    // prefix is part of the key, not a detail the store papers over.
    await backend.bytes().delete('asset-bytes:a1');

    const reloaded = createAssetStore(backend.adapter(), backend.bytes());
    const listed = await reloaded.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]!.name).toBe('one.png');
    expect(await reloaded.read('a1')).toBeNull();
    expect(await reloaded.meta('a1')).not.toBeNull();
  });
});

describe('project documents survive a reload', () => {
  it('reopens byte-identical to what was serialised', async () => {
    const backend = createReloadableBackend();
    const document = makeDocument();

    const repository = createProjectRepository(backend.adapter());
    const saved = await repository.save(document);
    expect(saved.ok).toBe(true);

    const reopened = createProjectRepository(backend.adapter()).open(document.id);
    const result = await reopened;
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // The strongest available statement: the canonical serialisation is identical,
    // so nothing was lost, reordered or defaulted away in storage.
    expect(serializeProject(result.value)).toBe(serializeProject(document));
    expect(result.value.compositions[0]?.layers).toHaveLength(1);
  });

  it('drops the autosave journal once the project is saved', async () => {
    const backend = createReloadableBackend();
    const document = makeDocument();
    const adapter = backend.adapter();

    const session = createProjectSession({
      repository: createProjectRepository(adapter),
      ids: createIdSource(),
      journalFor: (id) => createJournal({ adapter, id }),
      autosaveDebounceMs: 0,
      now: () => new Date('2026-07-01T10:00:00.000Z'),
    });

    session.apply(document);
    await session.autosaveNow();
    const journal = createJournal({ adapter, id: document.id });
    expect((await journal.replay()).entries.length).toBeGreaterThan(0);

    const saved = await session.save();
    expect(saved.ok).toBe(true);

    /**
     * Saving clears the journal: the offer would otherwise reappear on every later
     * open, and a recovery prompt for work that is already saved teaches the user to
     * dismiss recovery prompts — which is how real recoveries get missed.
     */
    expect((await journal.replay()).entries).toHaveLength(0);
  });
});
