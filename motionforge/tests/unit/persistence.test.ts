import { describe, expect, it } from 'vitest';
import { createMemoryAdapter } from '@mf/persistence';

describe('memory storage adapter', () => {
  it('stores and retrieves an opaque record', async () => {
    const a = createMemoryAdapter();
    const rec = await a.put('project:abc', '{"x":1}');
    expect(rec.bytes).toBeGreaterThan(0);
    const got = await a.get('project:abc');
    expect(got?.value).toBe('{"x":1}');
  });

  it('returns null for a missing key', async () => {
    expect(await createMemoryAdapter().get('nope')).toBeNull();
  });

  it('overwrites an existing key', async () => {
    const a = createMemoryAdapter();
    await a.put('k', 'one');
    await a.put('k', 'two');
    expect((await a.get('k'))?.value).toBe('two');
  });

  it('deletes records', async () => {
    const a = createMemoryAdapter();
    await a.put('k', 'v');
    await a.delete('k');
    expect(await a.get('k')).toBeNull();
  });

  it('lists summaries newest first', async () => {
    const a = createMemoryAdapter();
    await a.put('a', '1');
    await new Promise((r) => setTimeout(r, 5));
    await a.put('b', '22');
    const list = await a.list();
    expect(list.map((s) => s.key)).toEqual(['b', 'a']);
    expect(list[0]?.bytes).toBe(2);
  });

  it('clears everything', async () => {
    const a = createMemoryAdapter();
    await a.put('a', '1');
    await a.clear();
    expect(await a.list()).toHaveLength(0);
  });

  it('estimates usage from stored bytes', async () => {
    const a = createMemoryAdapter();
    await a.put('a', '12345');
    const est = await a.estimate();
    expect(est.usedBytes).toBe(5);
    expect(est.quotaBytes).toBeNull();
  });

  it('reports unavailable storage as a typed error instead of silently failing', async () => {
    const a = createMemoryAdapter({ available: false });
    expect(a.available).toBe(false);
    await expect(a.put('k', 'v')).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
  });

  it('never parses the payload it stores (stays document-agnostic)', async () => {
    const a = createMemoryAdapter();
    await a.put('k', 'this is not json at all');
    expect((await a.get('k'))?.value).toBe('this is not json at all');
  });
});
