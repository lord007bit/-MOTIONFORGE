/**
 * Assets: metadata in the record store, bytes in the byte store.
 *
 * ## Why the two are separate
 *
 * A project document references an asset by id and needs to know its name,
 * dimensions and hash to report a missing file by name and to know what to put in
 * a package. It does not need the pixels, and it must not carry them: a document
 * is parsed on every library listing.
 *
 * The bytes are a large immutable blob written once. They live in the byte store
 * (OPFS where available), keyed by asset id, and are read only when an image layer
 * is composited or a package is exported.
 *
 * ## Identity and deduplication
 *
 * An asset's identity is the SHA-256 of its bytes. Two imports of the same file
 * resolve to **one** asset id, so a project that places the same photo ten times
 * stores it once. The second import is reported as a duplicate rather than
 * silently ignored, because "I imported it and nothing happened" is a bug report
 * waiting to be filed.
 */
import { domainError, type DomainError, type Result } from '@mf/core';
import type { DocumentAsset } from '@mf/doc';
import { classifyStorageFailure, StorageError, type ByteStore, type StorageAdapter } from '@mf/persistence';

export const ASSET_META_PREFIX = 'asset-meta:';
export const ASSET_BYTES_PREFIX = 'asset-bytes:';

export interface StoredAsset extends DocumentAsset {
  /** When it was first imported. */
  readonly importedAt: string;
}

export interface AssetWriteResult {
  readonly asset: StoredAsset;
  /** True when an asset with identical bytes already existed. */
  readonly duplicate: boolean;
}

export interface AssetStore {
  /** Store metadata and bytes. Deduplicates by content hash. */
  put(asset: Omit<StoredAsset, 'importedAt'>, bytes: Uint8Array): Promise<Result<AssetWriteResult, DomainError>>;
  /** Metadata only: cheap, and enough to render a placeholder or list media. */
  meta(id: string): Promise<StoredAsset | null>;
  /** Metadata for every asset, sorted by import time. */
  list(): Promise<readonly StoredAsset[]>;
  /** Bytes, or null when they are gone (eviction, a cleared cache, private mode). */
  bytes(id: string): Promise<Uint8Array | null>;
  /** Metadata plus bytes, for decoding. */
  read(id: string): Promise<{ readonly meta: StoredAsset; readonly bytes: Uint8Array } | null>;
  remove(id: string): Promise<Result<void, DomainError>>;
  /** Total bytes held by assets. */
  usage(): Promise<{ readonly records: number; readonly bytes: number }>;
}

const toDomainError = (error: unknown, what: string): DomainError => {
  const failure = classifyStorageFailure(error);
  if (failure.code === 'quota-exceeded') {
    return domainError(
      'STORAGE_QUOTA_EXCEEDED',
      `There is not enough browser storage for ${what}. Delete a project or an asset, or export the project and remove it from this browser.`,
      { cause: error },
    );
  }
  if (failure.code === 'unavailable') {
    return domainError('STORAGE_UNAVAILABLE', 'This browser is blocking local storage, so assets cannot be stored here.', { cause: error });
  }
  return domainError('STORAGE_FAILURE', `${what} could not be stored: ${failure.code === 'failure' ? failure.message : 'unknown storage error'}`, { cause: error });
};

export function createAssetStore(records: StorageAdapter, bytes: ByteStore): AssetStore {
  const metaKey = (id: string): string => `${ASSET_META_PREFIX}${id}`;

  const readMeta = async (id: string): Promise<StoredAsset | null> => {
    const stored = await records.get(metaKey(id));
    if (!stored) return null;
    try {
      const parsed = JSON.parse(stored.value) as StoredAsset;
      if (typeof parsed.id !== 'string' || typeof parsed.hash !== 'string') return null;
      return parsed;
    } catch {
      // A corrupt metadata record is reported as absent rather than thrown: the
      // bytes may still be readable and a re-import repairs it.
      return null;
    }
  };

  const api: AssetStore = {
    async put(asset, data) {
      try {
        /**
         * Deduplicate before writing anything.
         *
         * The comparison is on the content hash, which the caller computed from the
         * same bytes it is passing, so a false positive would require a SHA-256
         * collision. The existing asset's id wins: callers must use the id that
         * comes back, never the one they proposed.
         */
        const existing = await api.list();
        const match = existing.find((candidate) => candidate.hash === asset.hash);
        if (match) return { ok: true, value: { asset: match, duplicate: true } };

        const stored: StoredAsset = { ...asset, importedAt: new Date().toISOString() };
        await bytes.put(`${ASSET_BYTES_PREFIX}${asset.id}`, data);
        await records.put(metaKey(asset.id), JSON.stringify(stored));
        return { ok: true, value: { asset: stored, duplicate: false } };
      } catch (error) {
        // A half-written asset (bytes stored, metadata not) is cleaned up so a
        // later import is not told "duplicate" by an asset nothing can read.
        try {
          await bytes.delete(`${ASSET_BYTES_PREFIX}${asset.id}`);
          await records.delete(metaKey(asset.id));
        } catch {
          // Best effort: the original failure is the one worth reporting.
        }
        return { ok: false, error: toDomainError(error, `the asset "${asset.name}"`) };
      }
    },

    meta: readMeta,

    async list() {
      const all = await records.list();
      const out: StoredAsset[] = [];
      for (const record of all) {
        if (!record.key.startsWith(ASSET_META_PREFIX)) continue;
        const meta = await readMeta(record.key.slice(ASSET_META_PREFIX.length));
        if (meta) out.push(meta);
      }
      return out.sort((a, b) => a.importedAt.localeCompare(b.importedAt));
    },

    async bytes(id) {
      try {
        return await bytes.get(`${ASSET_BYTES_PREFIX}${id}`);
      } catch (error) {
        if (error instanceof StorageError) return null;
        throw error;
      }
    },

    async read(id) {
      const meta = await readMeta(id);
      if (!meta) return null;
      const data = await api.bytes(id);
      return data ? { meta, bytes: data } : null;
    },

    async remove(id) {
      try {
        await bytes.delete(`${ASSET_BYTES_PREFIX}${id}`);
        await records.delete(metaKey(id));
        return { ok: true, value: undefined };
      } catch (error) {
        return { ok: false, error: toDomainError(error, 'the asset') };
      }
    },

    async usage() {
      const list = await api.list();
      return { records: list.length, bytes: list.reduce((total, asset) => total + asset.bytes, 0) };
    },
  };
  return api;
}
