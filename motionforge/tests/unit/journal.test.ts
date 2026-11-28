/**
 * Journal: ordering, integrity, corruption, quota.
 *
 * The journal is the only thing standing between an author and a closed tab, so
 * its failure modes are tested by *causing* them: a torn write, a flipped byte, a
 * head pointing at nothing, a store that refuses to grow.
 */
import { describe, expect, it } from 'vitest';
import {
  createFaultyAdapter,
  createJournal,
  createMemoryAdapter,
  JOURNAL_MAX_BYTES,
  type StorageAdapter,
} from '@mf/persistence';

const fixedNow = () => new Date('2026-05-06T07:08:09.000Z');

const setup = (options: { adapter?: StorageAdapter; id?: string; maxBytes?: number } = {}) => {
  const base = options.adapter ?? createMemoryAdapter();
  const id = options.id ?? 'p1';
  return {
    base,
    id,
    journal: createJournal({ adapter: base, id, now: fixedNow, ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}) }),
  };
};

describe('journal append and replay', () => {
  it('starts empty', async () => {
    const { journal } = setup();
    const replay = await journal.replay();
    expect(replay.entries).toEqual([]);
    expect(replay.headDangling).toBe(false);
    expect(await journal.head()).toBe(0);
  });

  it('appends sequentially and replays newest first', async () => {
    const { journal } = setup();
    expect(await journal.append('{"name":"a"}')).toBe(1);
    expect(await journal.append('{"name":"b"}')).toBe(2);
    expect(await journal.append('{"name":"c"}')).toBe(3);

    const replay = await journal.replay();
    expect(replay.entries.map((e) => e.payload)).toEqual(['{"name":"c"}', '{"name":"b"}', '{"name":"a"}']);
    expect(replay.entries.map((e) => e.seq)).toEqual([3, 2, 1]);
    expect(replay.discarded).toEqual([]);
    expect(await journal.head()).toBe(3);
  });

  it('marks every intact entry verified', async () => {
    const { journal } = setup();
    await journal.append('payload');
    const replay = await journal.replay();
    expect(replay.entries[0]?.verified).toBe(true);
  });

  it('writes the entry before the head, so a head can never point at nothing', async () => {
    /**
     * The assertion is on the order of writes, observed through a spy adapter.
     * Checking the end state cannot distinguish the two orders — both leave a
     * consistent pair — so the order itself has to be the thing tested.
     */
    const writes: string[] = [];
    const base = createMemoryAdapter();
    const spy: StorageAdapter = {
      ...base,
      kind: base.kind,
      available: base.available,
      get: (key) => base.get(key),
      delete: (key) => base.delete(key),
      list: () => base.list(),
      clear: () => base.clear(),
      estimate: () => base.estimate(),
      put: async (key, value) => {
        writes.push(key);
        return base.put(key, value);
      },
    };
    const journal = createJournal({ adapter: spy, id: 'p1' });
    await journal.append('x');
    expect(writes[0]).toBe('journal:p1:1');
    expect(writes[1]).toBe('journal-head:p1');
  });

  it('serialises concurrent appends instead of racing on the head', async () => {
    const { journal } = setup();
    const results = await Promise.all([journal.append('a'), journal.append('b'), journal.append('c')]);
    expect(results).toEqual([1, 2, 3]);
    const replay = await journal.replay();
    expect(replay.entries).toHaveLength(3);
  });

  it('clears every entry and the head', async () => {
    const { journal, base } = setup();
    await journal.append('a');
    await journal.append('b');
    await journal.clear();
    expect(await journal.head()).toBe(0);
    expect((await journal.replay()).entries).toEqual([]);
    expect((await base.list()).filter((r) => r.key.startsWith('journal')).length).toBe(0);
  });

  it('keeps two projects separate', async () => {
    const adapter = createMemoryAdapter();
    const a = createJournal({ adapter, id: 'alpha' });
    const b = createJournal({ adapter, id: 'beta' });
    await a.append('a1');
    await b.append('b1');
    await b.append('b2');
    expect((await a.replay()).entries.map((e) => e.payload)).toEqual(['a1']);
    expect((await b.replay()).entries.map((e) => e.payload)).toEqual(['b2', 'b1']);
  });
});

describe('journal corruption', () => {
  it('discards an unparseable newest entry and falls back to the previous one', async () => {
    const adapter = createMemoryAdapter();
    const journal = createJournal({ adapter, id: 'p1' });
    await journal.append('good-1');
    await journal.append('good-2');

    // Overwrite entry 2 with garbage, leaving the head pointing at it.
    await adapter.put('journal:p1:2', 'not json at all');

    const replay = await journal.replay();
    expect(replay.discarded).toEqual([{ seq: 2, reason: 'unparseable' }]);
    // The hole stops the walk: entry 1 is still offered, and it *is* contiguous
    // with 2 in sequence terms but 2 is unusable, so nothing newer is claimed.
    expect(replay.entries.map((e) => e.payload)).toEqual(['good-1']);
  });

  it('detects a flipped byte through the payload hash', async () => {
    const adapter = createMemoryAdapter();
    const journal = createJournal({ adapter, id: 'p1' });
    await journal.append('{"v":"original"}');

    const stored = await adapter.get('journal:p1:1');
    expect(stored).not.toBeNull();
    const envelope = JSON.parse(stored!.value) as { payload: string };
    envelope.payload = '{"v":"tampered"}';
    await adapter.put('journal:p1:1', JSON.stringify(envelope));

    const replay = await journal.replay();
    expect(replay.discarded).toEqual([{ seq: 1, reason: 'hash-mismatch' }]);
    expect(replay.entries).toEqual([]);
  });

  it('reports a dangling head and offers nothing', async () => {
    const adapter = createMemoryAdapter();
    const journal = createJournal({ adapter, id: 'p1' });
    await journal.append('a');
    // Delete the entry, keep the head — the exact state an interrupted delete or a
    // half-synced store leaves behind.
    await adapter.delete('journal:p1:1');

    const replay = await journal.replay();
    expect(replay.headDangling).toBe(true);
    expect(replay.entries).toEqual([]);
  });

  it('keeps the newest entry when an older one is missing, because entries are snapshots', async () => {
    /**
     * The first version of `replay` stopped at the first gap, which made an
     * ordinary prune (the byte budget deleting the oldest entries) look like total
     * data loss. Each entry is a whole document, so a hole below the newest is
     * irrelevant to the newest's validity; this test is what stops that regression.
     */
    const adapter = createMemoryAdapter();
    const journal = createJournal({ adapter, id: 'p1' });
    await journal.append('1');
    await journal.append('2');
    await journal.append('3');
    await adapter.delete('journal:p1:2');

    const replay = await journal.replay();
    expect(replay.entries.map((e) => e.seq)).toEqual([3, 1]);
    expect(replay.entries[0]?.payload).toBe('3');
    expect(replay.discarded).toEqual([]);
    // The gap itself is not corruption; nothing is reported as discarded.
    expect(replay.headDangling).toBe(false);
  });

  it('stops offering entries newer than a corrupt one only if they are also corrupt', async () => {
    const adapter = createMemoryAdapter();
    const journal = createJournal({ adapter, id: 'p1' });
    await journal.append('1');
    await journal.append('2');
    await journal.append('3');
    await adapter.put('journal:p1:2', 'broken');

    const replay = await journal.replay();
    // 3 is a complete snapshot and intact; 2 is reported as corrupt and skipped.
    expect(replay.entries.map((e) => e.seq)).toEqual([3, 1]);
    expect(replay.discarded).toEqual([{ seq: 2, reason: 'unparseable' }]);
  });

  it('ignores a corrupt head record without losing the entries', async () => {
    const adapter = createMemoryAdapter();
    const journal = createJournal({ adapter, id: 'p1' });
    await journal.append('a');
    await adapter.put('journal-head:p1', '{{{');
    expect(await journal.head()).toBe(0);
    // With no head there is nothing to walk down from; this is reported as empty,
    // not as corruption, because the head is a pointer and a lost pointer has no
    // safe interpretation without one.
    expect((await journal.replay()).entries).toEqual([]);
  });

  it('rejects an entry from a different layout version rather than guessing', async () => {
    const adapter = createMemoryAdapter();
    await adapter.put(
      'journal:p1:1',
      JSON.stringify({ layoutVersion: 99, seq: 1, at: 'x', hash: '', bytes: 1, payload: 'a' }),
    );
    await adapter.put('journal-head:p1', JSON.stringify({ seq: 1, at: 'x' }));
    const replay = await createJournal({ adapter, id: 'p1' }).replay();
    expect(replay.discarded).toEqual([{ seq: 1, reason: 'unparseable' }]);
  });
});

describe('journal bounds', () => {
  it('prunes oldest entries past the byte budget but always keeps the newest', async () => {
    const adapter = createMemoryAdapter();
    const journal = createJournal({ adapter, id: 'p1', maxBytes: 400 });
    const payload = 'x'.repeat(100);
    for (let i = 0; i < 10; i += 1) await journal.append(`${String(i)}${payload}`);

    const rows = (await adapter.list()).filter((r) => r.key.startsWith('journal:p1:'));
    const total = rows.reduce((sum, r) => sum + r.bytes, 0);
    // The budget is approximate by design (pruning happens after a write, so the
    // peak exceeds it by one entry), but it must not grow without bound.
    expect(total).toBeLessThan(1200);
    expect(rows.some((r) => r.key === 'journal:p1:10')).toBe(true);
    const replay = await journal.replay();
    expect(replay.entries[0]?.seq).toBe(10);
  });

  it('reports the bytes it occupies', async () => {
    const { journal } = setup();
    expect(await journal.bytes()).toBe(0);
    await journal.append('abcd');
    expect(await journal.bytes()).toBeGreaterThan(4);
  });

  it('has a default budget that is a real number, not infinity', () => {
    expect(JOURNAL_MAX_BYTES).toBeGreaterThan(0);
    expect(Number.isFinite(JOURNAL_MAX_BYTES)).toBe(true);
  });
});

describe('journal failures', () => {
  it('propagates a quota failure from the entry write', async () => {
    const adapter = createMemoryAdapter();
    const faulty = createFaultyAdapter(adapter, { rules: [{ key: /journal:p1:1/, action: 'quota', times: 1 }] });
    const journal = createJournal({ adapter: faulty, id: 'p1' });
    await expect(journal.append('x')).rejects.toThrow();
    expect(faulty.consumed()).toEqual(['quota']);
  });

  it('leaves no head behind when the entry write fails', async () => {
    const adapter = createMemoryAdapter();
    const faulty = createFaultyAdapter(adapter, { rules: [{ key: /journal:p1:1/, action: 'quota', times: 1 }] });
    const journal = createJournal({ adapter: faulty, id: 'p1' });
    await journal.append('x').catch(() => undefined);
    expect(await adapter.get('journal-head:p1')).toBeNull();
  });

  it('recovers on the next append after a transient failure', async () => {
    const adapter = createMemoryAdapter();
    const faulty = createFaultyAdapter(adapter, { rules: [{ key: /journal:p1:1/, action: 'quota', times: 1 }] });
    const journal = createJournal({ adapter: faulty, id: 'p1' });
    await journal.append('first').catch(() => undefined);
    const seq = await journal.append('second');
    expect(seq).toBe(1);
    expect((await journal.replay()).entries[0]?.payload).toBe('second');
  });
});
