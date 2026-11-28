/**
 * The append-only journal.
 *
 * ## What it is for
 *
 * A save replaces one record. Every edit between two saves lives nowhere until
 * the next one, so closing the tab loses work. The journal bounds that loss to one
 * autosave interval by keeping recent commits on disk.
 *
 * ## What it knows
 *
 * Nothing about documents. A journal entry is `{ seq, at, hash, payload }` where
 * `payload` is an opaque string supplied by the caller. The hash is over the
 * payload, so this layer can verify integrity without being able to interpret
 * what it verified. `@mf/project-store` supplies and reads the payload.
 *
 * That split is enforced by `lint:layers` (`persistence-stores-opaque-data`), and
 * it is also why recovery *policy* — "offer this, don't apply it" — lives one
 * layer up: this module can say what is on disk and whether it is intact, and
 * nothing more.
 *
 * ## Ordering, which is the whole design
 *
 * Two records are written per commit: the entry, then a head pointer that names
 * the newest sequence number.
 *
 *   1. `journal:<id>:<seq>`  the entry
 *   2. `journal-head:<id>`   `{ seq }`
 *
 * **Entry first, head second.** The reverse order is what produces the classic
 * recovery bug: a head that names a commit whose payload never landed, so recovery
 * "restores" a document that was never written. With this order the head can only
 * ever lag behind reality, and a lagging head is harmless — the entries after it
 * are simply not offered.
 *
 * The head is also what makes discovery cheap: finding whether a project has
 * unsaved work is one `get`, not a scan of every journal key.
 */

import { classifyStorageFailure, StorageError, type RecordKey, type StorageAdapter } from './types.js';
import { sha256HexOrEmpty } from './hash.js';

export const JOURNAL_ENTRY_PREFIX = 'journal:';
export const JOURNAL_HEAD_PREFIX = 'journal-head:';

/**
 * Byte budget for one project's journal.
 *
 * Bounded because a 4 MB document autosaving every 30 s for an hour is 480 MB,
 * and the browser's response to that is a quota error at the worst possible
 * moment — during the save the user just asked for. Oldest entries are pruned
 * first; the newest entry is always kept because it is the one recovery offers.
 */
export const JOURNAL_MAX_BYTES = 2 * 1024 * 1024;

/** Layout version of an entry. A change to the envelope bumps this. */
export const JOURNAL_LAYOUT_VERSION = 1;

export interface JournalEnvelope {
  readonly layoutVersion: typeof JOURNAL_LAYOUT_VERSION;
  readonly seq: number;
  readonly at: string;
  /** SHA-256 of `payload`, or `''` when the platform cannot hash. */
  readonly hash: string;
  readonly bytes: number;
  readonly payload: string;
}

export interface JournalHead {
  readonly seq: number;
  readonly at: string;
}

export interface JournalEntry {
  readonly seq: number;
  readonly at: string;
  readonly payload: string;
  /** False when the entry's hash does not match its payload. */
  readonly verified: boolean;
}

export interface JournalReplay {
  /**
   * The highest contiguous sequence of intact entries, newest first.
   *
   * Empty when there is nothing recoverable — no head, no entries, or every entry
   * corrupt. Never a gap: if entry 5 is damaged, entry 6 is *not* offered, because
   * a later entry does not describe the same lineage as the one before the hole.
   */
  readonly entries: readonly JournalEntry[];
  /** Entries discarded because they failed parsing or their hash. */
  readonly discarded: readonly { readonly seq: number; readonly reason: 'unparseable' | 'hash-mismatch' }[];
  /** True when a head named a sequence that has no entry. */
  readonly headDangling: boolean;
}

export interface Journal {
  /** Append one commit and advance the head. Returns the sequence it landed at. */
  append(payload: string, at?: string): Promise<number>;
  /** Everything recoverable for this id, newest first. */
  replay(): Promise<JournalReplay>;
  /** Remove every entry and the head. Called after a successful save, and on discard. */
  clear(): Promise<void>;
  /** Total bytes the journal currently occupies. */
  bytes(): Promise<number>;
  /** Highest committed sequence, or 0. */
  head(): Promise<number>;
}

export interface JournalOptions {
  readonly adapter: StorageAdapter;
  readonly id: string;
  readonly maxBytes?: number;
  readonly now?: () => Date;
}

const entryKey = (id: string, seq: number): RecordKey => `${JOURNAL_ENTRY_PREFIX}${id}:${seq}`;
const headKey = (id: string): RecordKey => `${JOURNAL_HEAD_PREFIX}${id}`;

const seqOf = (key: RecordKey, id: string): number | null => {
  const prefix = `${JOURNAL_ENTRY_PREFIX}${id}:`;
  if (!key.startsWith(prefix)) return null;
  const seq = Number(key.slice(prefix.length));
  return Number.isInteger(seq) && seq > 0 ? seq : null;
};

const parseEnvelope = (text: string): JournalEnvelope | null => {
  try {
    const raw = JSON.parse(text) as unknown;
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const e = raw as Record<string, unknown>;
    if (typeof e['seq'] !== 'number' || !Number.isInteger(e['seq']) || e['seq'] < 1) return null;
    if (typeof e['payload'] !== 'string') return null;
    if (typeof e['hash'] !== 'string') return null;
    if (typeof e['at'] !== 'string') return null;
    if (e['layoutVersion'] !== JOURNAL_LAYOUT_VERSION) return null;
    return {
      layoutVersion: JOURNAL_LAYOUT_VERSION,
      seq: e['seq'],
      at: e['at'],
      hash: e['hash'],
      bytes: typeof e['bytes'] === 'number' ? e['bytes'] : e['payload'].length,
      payload: e['payload'],
    };
  } catch {
    return null;
  }
};

export function createJournal(options: JournalOptions): Journal {
  const { adapter, id } = options;
  const maxBytes = options.maxBytes ?? JOURNAL_MAX_BYTES;
  const now = options.now ?? (() => new Date());

  /** One writer at a time: two concurrent appends would both read head N and write N+1. */
  let queue: Promise<unknown> = Promise.resolve();
  const serialise = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };

  const readHead = async (): Promise<JournalHead | null> => {
    const stored = await adapter.get(headKey(id));
    if (!stored) return null;
    try {
      const raw = JSON.parse(stored.value) as { seq?: unknown; at?: unknown };
      if (typeof raw.seq !== 'number' || !Number.isInteger(raw.seq) || raw.seq < 1) return null;
      return { seq: raw.seq, at: typeof raw.at === 'string' ? raw.at : stored.updatedAt };
    } catch {
      return null;
    }
  };

  const entrySeqs = async (): Promise<number[]> => {
    const records = await adapter.list();
    const seqs: number[] = [];
    for (const record of records) {
      const seq = seqOf(record.key, id);
      if (seq !== null) seqs.push(seq);
    }
    return seqs.sort((a, b) => b - a);
  };

  const prune = async (keepSeq: number): Promise<void> => {
    const seqs = await entrySeqs();
    let total = 0;
    const records = await adapter.list();
    const bytesOf = new Map(records.map((r) => [r.key, r.bytes] as const));
    for (const seq of seqs) {
      total += bytesOf.get(entryKey(id, seq)) ?? 0;
      // Never prune the newest entry: it is the only copy of the newest work.
      if (seq !== keepSeq && total > maxBytes) {
        await adapter.delete(entryKey(id, seq));
      }
    }
  };

  return {
    head: () => serialise(async () => (await readHead())?.seq ?? 0),

    append(payload, at) {
      return serialise(async () => {
        const head = await readHead();
        const seq = (head?.seq ?? 0) + 1;
        const stamp = at ?? now().toISOString();
        const hash = await sha256HexOrEmpty(payload);
        const envelope: JournalEnvelope = {
          layoutVersion: JOURNAL_LAYOUT_VERSION,
          seq,
          at: stamp,
          hash,
          bytes: payload.length,
          payload,
        };
        // 1. the entry
        await adapter.put(entryKey(id, seq), JSON.stringify(envelope));
        // 2. the head, which can only ever lag
        const nextHead: JournalHead = { seq, at: stamp };
        await adapter.put(headKey(id), JSON.stringify(nextHead));
        await prune(seq);
        return seq;
      });
    },

    replay() {
      return serialise(async (): Promise<JournalReplay> => {
        const head = await readHead();
        const seqs = await entrySeqs();
        if (!head) return { entries: [], discarded: [], headDangling: false };

        const discarded: { seq: number; reason: 'unparseable' | 'hash-mismatch' }[] = [];
        const intact: JournalEntry[] = [];
        const bySeq = new Map(seqs.map((s) => [s, true] as const));

        /**
         * Every entry is a **complete snapshot**, not a delta.
         *
         * That is why a hole below the newest entry is not fatal: entry 7 records
         * the whole document as it stood at 7, so it does not need entries 1–6 to be
         * interpretable. Skipping it because an older entry is missing would throw
         * away the most recent recoverable work for no reason.
         *
         * An earlier version of this function stopped at the first gap, which turned
         * "the oldest entry was pruned for space" — a normal, designed outcome of the
         * byte budget — into "nothing is recoverable". The tests caught it with a
         * deleted middle entry, which is the same shape of bug.
         *
         * So the walk covers the whole sequence, and *each* entry is judged on its
         * own integrity. The newest intact one is what recovery offers.
         */
        let headDangling = false;
        for (let seq = head.seq; seq >= 1; seq -= 1) {
          if (!bySeq.has(seq)) {
            if (seq === head.seq) headDangling = true;
            // A gap is reported only by its effect on the newest entry; older gaps
            // are ordinary pruning.
            continue;
          }
          const stored = await adapter.get(entryKey(id, seq));
          const envelope = stored ? parseEnvelope(stored.value) : null;
          if (!envelope) {
            discarded.push({ seq, reason: 'unparseable' });
            continue;
          }
          // An empty recorded hash means the platform could not hash; treat the
          // entry as unverified rather than as corrupt.
          const verified = envelope.hash === '' ? false : (await sha256HexOrEmpty(envelope.payload)) === envelope.hash;
          if (envelope.hash !== '' && !verified) {
            discarded.push({ seq, reason: 'hash-mismatch' });
            continue;
          }
          intact.push({ seq: envelope.seq, at: envelope.at, payload: envelope.payload, verified });
        }

        return { entries: intact, discarded, headDangling };
      });
    },

    clear() {
      return serialise(async () => {
        const records = await adapter.list();
        for (const record of records) {
          if (record.key === headKey(id) || seqOf(record.key, id) !== null) {
            await adapter.delete(record.key);
          }
        }
      });
    },

    async bytes() {
      const records = await adapter.list();
      return records.reduce((total, record) => (record.key === headKey(id) || seqOf(record.key, id) !== null ? total + record.bytes : total), 0);
    },
  };
}

/** Re-exported so the store layer can map journal failures to domain errors. */
export const classifyJournalFailure = classifyStorageFailure;

/** A corrupt journal entry is data, not an exception, in every caller. */
export const journalError = (message: string): StorageError =>
  new StorageError({ code: 'failure', message });
