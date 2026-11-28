/**
 * Byte storage on IndexedDB and OPFS, with an explicit backend choice.
 *
 * ## Why two backends for bytes
 *
 * OPFS stores files cheaply and streams them; IndexedDB stores blobs too but every
 * access goes through structured clone and the whole value is copied in and out.
 * For a 4 MB photo that is the difference between a file handle and a 4 MB
 * allocation per read. So OPFS is preferred **when it exists and works**.
 *
 * It is not assumed. `createByteStore` probes by writing a 1-byte file and
 * deleting it, because the API being present and the write succeeding are
 * different facts — Safari shipped OPFS in a mode where a worker could open it and
 * a tab could not, and private-mode browsers expose the object and throw
 * `QuotaExceededError` on the first write.
 *
 * The fallback is not silent: the returned store reports `kind: 'indexeddb'` and
 * the app surfaces that, because the storage limit differs materially.
 */
import { StorageError, type ByteStore, type RecordKey, type RecordSummary } from './types.js';
import { createMemoryByteStore } from './memory.js';

const OPFS_DIR = 'mf-assets';
const IDB_DB_NAME = 'motionforge-blobs';
const IDB_DB_VERSION = 1;
const IDB_STORE = 'blobs';

/* ------------------------------------------------------------------ *
 * OPFS
 * ------------------------------------------------------------------ */

/**
 * The slice of the File System Access API this module uses.
 *
 * Declared structurally rather than importing `FileSystemDirectoryHandle`: the
 * lib this project compiles against types that interface without `entries()`, and
 * a structural copy makes the cast to reach it explicit and local instead of
 * spreading `any`. Only the members actually called are declared, so a change in
 * the API this code relies on is a compile error rather than a runtime surprise.
 */
interface OpfsFile {
  readonly kind: 'file';
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> }>;
}

interface OpfsDirectory {
  readonly kind: 'directory';
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFile>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectory>;
  removeEntry(name: string): Promise<void>;
  entries(): AsyncIterableIterator<[string, OpfsFile | OpfsDirectory]>;
}

const asDirectory = (handle: unknown): OpfsDirectory => handle as OpfsDirectory;

const encodeKey = (key: RecordKey): string => encodeURIComponent(key);

/** True only when OPFS can actually be written to, probed rather than assumed. */
export async function isOpfsAvailable(): Promise<boolean> {
  const storage = globalThis.navigator as Navigator & { storage?: { getDirectory?: () => Promise<unknown> } };
  if (typeof storage?.storage?.getDirectory !== 'function') return false;
  try {
    const root = await (storage.storage as unknown as { getDirectory: () => Promise<unknown> }).getDirectory();
    const dir = await asDirectory(root).getDirectoryHandle(OPFS_DIR, { create: true });
    const probe = await dir.getFileHandle('.probe', { create: true });
    const writable = await probe.createWritable();
    await writable.write(new Uint8Array([1]));
    await writable.close();
    await dir.removeEntry('.probe');
    return true;
  } catch {
    return false;
  }
}

export async function createOpfsByteStore(): Promise<ByteStore> {
  const storage = globalThis.navigator as Navigator & {
    storage?: { getDirectory?: () => Promise<unknown>; estimate?: () => Promise<{ usage?: number; quota?: number }> };
  };
  if (typeof storage?.storage?.getDirectory !== 'function') {
    throw new StorageError({ code: 'unavailable', message: 'OPFS is not available in this browser.' });
  }
  const root = await (storage.storage.getDirectory as () => Promise<unknown>)();
  const dir = await asDirectory(root).getDirectoryHandle(OPFS_DIR, { create: true });

  /** Map a thrown DOMException onto the shared failure taxonomy. */
  const wrap = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (cause) {
      const name = (cause as { name?: string } | null)?.name ?? '';
      if (name === 'QuotaExceededError') {
        throw new StorageError({ code: 'quota-exceeded', needed: null, available: null });
      }
      if (name === 'NotFoundError') return null as T;
      throw new StorageError({ code: 'failure', message: (cause as Error | null)?.message ?? 'OPFS write failed', cause });
    }
  };

  return {
    kind: 'opfs',
    available: true,
    async put(key, bytes) {
      await wrap(async () => {
        const handle = await dir.getFileHandle(encodeKey(key), { create: true });
        const writable = await handle.createWritable();
        try {
          await writable.write(bytes);
          await writable.close();
        } catch (cause) {
          // An aborted writable leaves a truncated file behind. Closing it would
          // publish half a PNG, so it is aborted and the error propagates.
          await writable.abort().catch(() => undefined);
          throw cause;
        }
      });
      return { bytes: bytes.byteLength };
    },
    async get(key) {
      const file = await wrap(async () => {
        const handle = await dir.getFileHandle(encodeKey(key));
        return handle.getFile();
      }).catch((cause: unknown) => {
        if (cause instanceof StorageError && cause.failure.code === 'unavailable') return null;
        if (cause === null) return null;
        throw cause;
      });
      if (!file) return null;
      const buffer = await (file as File).arrayBuffer();
      return new Uint8Array(buffer);
    },
    async delete(key) {
      await wrap(async () => {
        await dir.removeEntry(encodeKey(key));
      }).catch((cause: unknown) => {
        // Deleting something that is not there is a success, not an error.
        if (cause instanceof StorageError && /not found|failed/i.test(cause.message)) return;
        if (cause === null) return;
        throw cause;
      });
    },
    async list(): Promise<readonly RecordSummary[]> {
      const out: RecordSummary[] = [];
      for await (const [name, entry] of dir.entries()) {
        if (entry.kind !== 'file') continue;
        const file: File = await entry.getFile();
        out.push({ key: decodeURIComponent(name), updatedAt: new Date(file.lastModified).toISOString(), bytes: file.size });
      }
      return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async clear() {
      const names: string[] = [];
      for await (const [name, entry] of dir.entries()) {
        if (entry.kind === 'file') names.push(name);
      }
      for (const name of names) await dir.removeEntry(name);
    },
    async estimate() {
      const raw = await storage.storage?.estimate?.();
      return { usedBytes: raw?.usage ?? 0, quotaBytes: raw?.quota ?? null };
    },
  };
}

/* ------------------------------------------------------------------ *
 * IndexedDB blobs
 * ------------------------------------------------------------------ */

interface BlobRow {
  key: RecordKey;
  value: ArrayBuffer;
  updatedAt: string;
}

const openBlobDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const factory = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    if (!factory) {
      reject(new StorageError({ code: 'unavailable', message: 'IndexedDB is not available.' }));
      return;
    }
    const open = factory.open(IDB_DB_NAME, IDB_DB_VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE, { keyPath: 'key' });
    };
    open.onsuccess = () => { resolve(open.result); };
    open.onerror = () => { reject(new StorageError({ code: 'failure', message: 'Could not open the blob database.', cause: open.error })); };
    open.onblocked = () => { reject(new StorageError({ code: 'unavailable', message: 'The blob database is blocked by another tab.' })); };
  });

const idbRequest = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => { resolve(req.result); };
    req.onerror = () => {
      const error = req.error;
      if (error?.name === 'QuotaExceededError') {
        reject(new StorageError({ code: 'quota-exceeded', needed: null, available: null }));
        return;
      }
      reject(new StorageError({ code: 'failure', message: error?.message ?? 'Blob request failed', cause: error }));
    };
  });

export async function createIndexedDbByteStore(): Promise<ByteStore> {
  const db = await openBlobDb();
  const tx = <T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(IDB_STORE, mode);
      } catch (cause) {
        reject(new StorageError({ code: 'failure', message: 'Blob transaction could not start.', cause }));
        return;
      }
      transaction.onabort = () => { reject(new StorageError({ code: 'failure', message: 'Blob transaction aborted.', cause: transaction.error })); };
      void run(transaction.objectStore(IDB_STORE)).then(resolve, reject);
    });

  return {
    kind: 'indexeddb',
    available: true,
    async put(key, bytes) {
      /**
       * Copy into a fresh `ArrayBuffer`.
       *
       * Structured clone cannot store a `Uint8Array` view onto a larger buffer
       * without copying it anyway, and doing it here means the stored bytes are
       * guaranteed not to alias the caller's buffer.
       */
      const copy = bytes.slice().buffer;
      const row: BlobRow = { key, value: copy, updatedAt: new Date().toISOString() };
      await tx('readwrite', (store) => idbRequest<IDBValidKey>(store.put(row)).then(() => undefined));
      return { bytes: copy.byteLength };
    },
    async get(key) {
      const row = await tx<BlobRow | undefined>('readonly', (store) => idbRequest<BlobRow | undefined>(store.get(key) as IDBRequest<BlobRow | undefined>));
      return row ? new Uint8Array(row.value) : null;
    },
    async delete(key) {
      await tx('readwrite', (store) => idbRequest<undefined>(store.delete(key) as IDBRequest<undefined>).then(() => undefined));
    },
    async list(): Promise<readonly RecordSummary[]> {
      const rows = await tx<BlobRow[]>('readonly', (store) => idbRequest<BlobRow[]>(store.getAll() as IDBRequest<BlobRow[]>));
      return rows
        .map((row) => ({ key: row.key, updatedAt: row.updatedAt, bytes: row.value.byteLength }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async clear() {
      await tx('readwrite', (store) => idbRequest<undefined>(store.clear()).then(() => undefined));
    },
    async estimate() {
      const nav = globalThis.navigator as (Navigator & { storage?: { estimate?: () => Promise<{ usage?: number; quota?: number }> } }) | undefined;
      const raw = await nav?.storage?.estimate?.();
      return { usedBytes: raw?.usage ?? 0, quotaBytes: raw?.quota ?? null };
    },
  };
}

/* ------------------------------------------------------------------ *
 * Backend selection
 * ------------------------------------------------------------------ */

export interface ByteStoreChoice {
  readonly store: ByteStore;
  /** Why the chosen backend was chosen, for the UI's storage row. */
  readonly reason: string;
}

/**
 * Pick the best available byte backend.
 *
 * Order: OPFS → IndexedDB → memory. Each step down is reported, never silent:
 * the reason string is what the library panel shows next to "Stored in".
 */
export async function createByteStore(): Promise<ByteStoreChoice> {
  if (await isOpfsAvailable()) {
    try {
      const store = await createOpfsByteStore();
      return { store, reason: 'Origin Private File System — large asset files are stored outside the database.' };
    } catch {
      // Fall through: the probe passed but the real directory failed.
    }
  }
  try {
    const store = await createIndexedDbByteStore();
    return {
      store,
      reason: 'IndexedDB — this browser has no writable OPFS, so asset bytes live in the database and the storage limit is lower.',
    };
  } catch {
    return {
      store: createMemoryByteStore(),
      reason: 'Memory only — assets will be lost when the tab closes.',
    };
  }
}
