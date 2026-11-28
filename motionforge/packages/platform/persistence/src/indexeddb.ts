/**
 * IndexedDB adapter — the only module in the repository that names `indexedDB`.
 * Wrapped in promisified helpers so callers never see IDB request objects, and
 * so a blocked/quota-exceeded environment surfaces as a typed Error.
 */
import type { RecordKey, RecordSummary, StorageAdapter } from './types.js';

const DB_NAME = 'motionforge';
const DB_VERSION = 1;
const STORE = 'records';

interface StoredRow {
  key: RecordKey;
  value: string;
  updatedAt: string;
  bytes: number;
}

const request = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => { resolve(req.result); };
    req.onerror = () => { reject(req.error ?? new Error('IndexedDB request failed')); };
  });

const openDatabase = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const factory = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    if (!factory) {
      reject(Object.assign(new Error('IndexedDB is not available in this environment.'), { code: 'STORAGE_UNAVAILABLE' }));
      return;
    }
    const open = factory.open(DB_NAME, DB_VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    open.onsuccess = () => { resolve(open.result); };
    open.onerror = () => { reject(open.error ?? new Error('Could not open the MotionForge database')); };
    open.onblocked = () => { reject(new Error('The MotionForge database is blocked by another tab.')); };
  });

/** Probe without throwing: used at boot to decide normal vs degraded mode. */
export async function isIndexedDbAvailable(): Promise<boolean> {
  const factory = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (!factory) return false;
  try {
    const db = await openDatabase();
    db.close();
    return true;
  } catch {
    return false;
  }
}

export async function createIndexedDbAdapter(): Promise<StorageAdapter> {
  const db = await openDatabase();

  const tx = <T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T> | T): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(STORE, mode);
      } catch (cause) {
        reject(cause);
        return;
      }
      transaction.onerror = () => { reject(transaction.error ?? new Error('Storage transaction failed')); };
      transaction.onabort = () => { reject(transaction.error ?? new Error('Storage transaction aborted')); };
      void Promise.resolve(run(transaction.objectStore(STORE))).then(resolve, reject);
    });

  return {
    kind: 'indexeddb',
    available: true,
    async get(key) {
      const row = await tx<StoredRow | undefined>('readonly', (store) =>
        request<StoredRow | undefined>(store.get(key) as IDBRequest<StoredRow | undefined>));
      return row ? { key: row.key, value: row.value, updatedAt: row.updatedAt, bytes: row.bytes } : null;
    },
    async put(key, value) {
      const row: StoredRow = {
        key,
        value,
        updatedAt: new Date().toISOString(),
        bytes: new TextEncoder().encode(value).length,
      };
      await tx<void>('readwrite', (store) => request<IDBValidKey>(store.put(row)).then(() => undefined));
      return row;
    },
    async delete(key) {
      await tx<void>('readwrite', (store) => request<undefined>(store.delete(key) as IDBRequest<undefined>).then(() => undefined));
    },
    async list(): Promise<readonly RecordSummary[]> {
      const rows = await tx<StoredRow[]>('readonly', (store) =>
        request<StoredRow[]>(store.getAll() as IDBRequest<StoredRow[]>));
      return rows
        .map(({ key, updatedAt, bytes }) => ({ key, updatedAt, bytes }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async clear() {
      await tx<void>('readwrite', (store) => request<undefined>(store.clear()).then(() => undefined));
    },
    async estimate() {
      const nav = globalThis.navigator as (Navigator & { storage?: { estimate?: () => Promise<{ usage?: number; quota?: number }> } }) | undefined;
      const raw = await nav?.storage?.estimate?.();
      return { usedBytes: raw?.usage ?? 0, quotaBytes: raw?.quota ?? null };
    },
  };
}
