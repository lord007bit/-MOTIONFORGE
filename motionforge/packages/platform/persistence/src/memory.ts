/** In-memory adapter. Used by tests and as the degraded fallback when IDB is blocked. */
import type { ByteStore, RecordKey, RecordSummary, StorageAdapter, StoredRecord } from './types.js';

export interface MemoryAdapterOptions {
  readonly available?: boolean;
}

export function createMemoryAdapter(options: MemoryAdapterOptions = {}): StorageAdapter {
  const map = new Map<RecordKey, StoredRecord>();
  const available = options.available ?? true;

  const guard = (): void => {
    if (!available) throw Object.assign(new Error('Storage is unavailable.'), { code: 'STORAGE_UNAVAILABLE' });
  };

  return {
    kind: 'memory',
    available,
    async get(key) {
      guard();
      return map.get(key) ?? null;
    },
    async put(key, value) {
      guard();
      const record: StoredRecord = {
        key,
        value,
        updatedAt: new Date().toISOString(),
        bytes: new TextEncoder().encode(value).length,
      };
      map.set(key, record);
      return record;
    },
    async delete(key) {
      guard();
      map.delete(key);
    },
    async list(): Promise<readonly RecordSummary[]> {
      guard();
      return [...map.values()]
        .map(({ key, updatedAt, bytes }) => ({ key, updatedAt, bytes }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async clear() {
      guard();
      map.clear();
    },
    async estimate() {
      let usedBytes = 0;
      for (const record of map.values()) usedBytes += record.bytes;
      return { usedBytes, quotaBytes: null };
    },
  };
}


/* ------------------------------------------------------------------ *
 * Byte store (Stage 5)
 * ------------------------------------------------------------------ */

/**
 * In-memory `ByteStore`.
 *
 * Copies on the way in **and** on the way out. One copy would be cheaper, but a
 * caller that mutates the array it just stored — or the one it just read — would
 * silently change what the store holds, and "asset bytes are immutable" would be
 * a convention rather than a property. The copy is the enforcement.
 */
export function createMemoryByteStore(): ByteStore {
  const map = new Map<RecordKey, { bytes: Uint8Array; updatedAt: string }>();

  return {
    kind: 'memory',
    available: true,
    async put(key, bytes) {
      const copy = new Uint8Array(bytes);
      map.set(key, { bytes: copy, updatedAt: new Date().toISOString() });
      return { bytes: copy.byteLength };
    },
    async get(key) {
      const entry = map.get(key);
      return entry ? new Uint8Array(entry.bytes) : null;
    },
    async delete(key) {
      map.delete(key);
    },
    async list(): Promise<readonly RecordSummary[]> {
      return [...map.entries()]
        .map(([key, entry]) => ({ key, updatedAt: entry.updatedAt, bytes: entry.bytes.byteLength }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async clear() {
      map.clear();
    },
    async estimate() {
      let usedBytes = 0;
      for (const entry of map.values()) usedBytes += entry.bytes.byteLength;
      return { usedBytes, quotaBytes: null };
    },
  };
}
