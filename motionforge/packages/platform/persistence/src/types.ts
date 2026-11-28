/**
 * Storage primitives. This package deliberately knows nothing about projects,
 * documents or compositions (proposal §3.1, §4.18). It stores opaque records
 * under opaque keys. `@mf/project-store` is what gives them meaning.
 */
export type RecordKey = string;

export interface StoredRecord {
  readonly key: RecordKey;
  /** Opaque payload: the persistence layer must never parse it. */
  readonly value: string;
  readonly updatedAt: string;
  readonly bytes: number;
}

export interface RecordSummary {
  readonly key: RecordKey;
  readonly updatedAt: string;
  readonly bytes: number;
}

export interface StorageAdapter {
  readonly kind: 'memory' | 'indexeddb';
  readonly available: boolean;
  get(key: RecordKey): Promise<StoredRecord | null>;
  put(key: RecordKey, value: string): Promise<StoredRecord>;
  delete(key: RecordKey): Promise<void>;
  list(): Promise<readonly RecordSummary[]>;
  clear(): Promise<void>;
  /** Resolves the remaining budget in bytes, when the backend can report it. */
  estimate(): Promise<{ readonly usedBytes: number; readonly quotaBytes: number | null }>;
}

/* ------------------------------------------------------------------ *
 * Byte storage (Stage 5)
 * ------------------------------------------------------------------ */

/**
 * A separate port for **binary** payloads.
 *
 * Asset bytes do not belong in `StorageAdapter`. That interface stores strings,
 * so a PNG would have to be base64 — 33 % larger, and an extra full copy through
 * a JS string on the way in and out. A 4 MB photo becomes 5.3 MB of string plus a
 * 4 MB buffer, and the quota cost of the base64 inflation is paid forever in the
 * database.
 *
 * The split also makes the backend choice explicit: documents and journals need
 * transactions and ordering (IndexedDB), blobs are large, immutable and written
 * once (OPFS where it exists). A single port cannot serve both well.
 */
export interface ByteStore {
  readonly kind: 'memory' | 'indexeddb' | 'opfs';
  readonly available: boolean;
  put(key: RecordKey, bytes: Uint8Array): Promise<{ readonly bytes: number }>;
  get(key: RecordKey): Promise<Uint8Array | null>;
  delete(key: RecordKey): Promise<void>;
  list(): Promise<readonly RecordSummary[]>;
  clear(): Promise<void>;
  estimate(): Promise<{ readonly usedBytes: number; readonly quotaBytes: number | null }>;
}

/* ------------------------------------------------------------------ *
 * Failure taxonomy
 * ------------------------------------------------------------------ */

/**
 * Storage failures, as a closed set the UI can branch on.
 *
 * These are *storage* conditions, not document conditions: nothing here knows
 * what is being stored. `@mf/project-store` maps them onto `DomainError`s with
 * user-facing wording.
 */
export type StorageFailure =
  /** The whole backend is missing or blocked (private mode, disabled storage). */
  | { readonly code: 'unavailable'; readonly message: string }
  /** The write did not fit. `needed`/`available` are best-effort and may be null. */
  | { readonly code: 'quota-exceeded'; readonly needed: number | null; readonly available: number | null }
  /** Anything else the adapter could not classify. */
  | { readonly code: 'failure'; readonly message: string; readonly cause?: unknown };

export class StorageError extends Error {
  readonly failure: StorageFailure;
  constructor(failure: StorageFailure) {
    super(failure.code === 'failure' ? failure.message : failure.code);
    this.name = 'StorageError';
    this.failure = failure;
  }
}

/** Normalise whatever a backend threw into a `StorageFailure`. */
export function classifyStorageFailure(cause: unknown): StorageFailure {
  if (cause instanceof StorageError) return cause.failure;
  const name = (cause as { name?: string } | null)?.name ?? '';
  const message = cause instanceof Error ? cause.message : String(cause);
  const code = (cause as { code?: string } | null)?.code ?? '';
  if (name === 'QuotaExceededError' || code === 'QUOTA_EXCEEDED' || /quota/i.test(message)) {
    return { code: 'quota-exceeded', needed: null, available: null };
  }
  if (code === 'STORAGE_UNAVAILABLE' || name === 'InvalidStateError' || /not available|blocked|denied/i.test(message)) {
    return { code: 'unavailable', message };
  }
  return { code: 'failure', message, cause };
}
