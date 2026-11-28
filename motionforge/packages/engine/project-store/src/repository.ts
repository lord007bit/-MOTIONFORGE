/**
 * ProjectRepository — the only place that knows "a stored record with this key
 * shape is a project". Persistence stores opaque bytes (L1); this layer (L3)
 * gives them document meaning.
 */
import {
  describeError,
  domainError,
  type DomainError,
  type ProjectId,
  type Result,
} from '@mf/core';
import {
  deserializeProject,
  serializeProject,
  type ProjectDocument,
} from '@mf/doc';
import type { StorageAdapter } from '@mf/persistence';

export const PROJECT_KEY_PREFIX = 'project:';
const projectKey = (id: string): string => `${PROJECT_KEY_PREFIX}${id}`;

export interface ProjectSummary {
  readonly id: ProjectId;
  readonly name: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly compositionCount: number;
  readonly layerCount: number;
  readonly sizeBytes: number;
  readonly schemaVersion: number;
}

export interface SaveResult {
  readonly summary: ProjectSummary;
  readonly bytes: number;
  readonly savedAt: string;
}

export interface ProjectRepository {
  list(): Promise<Result<readonly ProjectSummary[], DomainError>>;
  open(id: ProjectId): Promise<Result<ProjectDocument, DomainError>>;
  save(doc: ProjectDocument): Promise<Result<SaveResult, DomainError>>;
  remove(id: ProjectId): Promise<Result<void, DomainError>>;
  /** Raw text for export / debugging; still parses nothing. */
  readRaw(id: ProjectId): Promise<Result<string, DomainError>>;
}

export const summarise = (doc: ProjectDocument, sizeBytes: number): ProjectSummary => ({
  id: doc.id,
  name: doc.name,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
  compositionCount: doc.compositions.length,
  layerCount: doc.compositions.reduce((total, c) => total + c.layers.length, 0),
  sizeBytes,
  schemaVersion: doc.schemaVersion,
});

const toStorageError = (cause: unknown): DomainError => {
  const code = (cause as { code?: string } | null)?.code;
  if (code === 'STORAGE_UNAVAILABLE') {
    return domainError('STORAGE_UNAVAILABLE', 'Local storage is unavailable in this browser session.', { cause });
  }
  if (code === 'QuotaExceededError' || (cause as Error | null)?.name === 'QuotaExceededError') {
    return domainError('STORAGE_QUOTA_EXCEEDED', 'There is not enough local storage space to save this project.', { cause });
  }
  return domainError('STORAGE_FAILURE', `The project could not be written: ${(cause as Error | null)?.message ?? 'unknown storage error'}`, { cause });
};

export function createProjectRepository(adapter: StorageAdapter): ProjectRepository {
  return {
    async list() {
      try {
        const records = await adapter.list();
        const summaries: ProjectSummary[] = [];
        for (const record of records) {
          if (!record.key.startsWith(PROJECT_KEY_PREFIX)) continue;
          const stored = await adapter.get(record.key);
          if (!stored) continue;
          const parsed = deserializeProject(stored.value);
          // A corrupt project must not make the library unlistable: it is surfaced
          // as an entry the UI can report, not an exception that blanks the screen.
          if (!parsed.ok) {
            summaries.push({
              id: record.key.slice(PROJECT_KEY_PREFIX.length) as ProjectId,
              name: 'Unreadable project',
              createdAt: stored.updatedAt,
              updatedAt: stored.updatedAt,
              compositionCount: 0,
              layerCount: 0,
              sizeBytes: stored.bytes,
              schemaVersion: -1,
            });
            continue;
          }
          summaries.push(summarise(parsed.document, stored.bytes));
        }
        summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return { ok: true, value: summaries };
      } catch (cause) {
        return { ok: false, error: toStorageError(cause) };
      }
    },

    async open(id) {
      try {
        const stored = await adapter.get(projectKey(id));
        if (!stored) {
          return { ok: false, error: domainError('NOT_FOUND', 'That project is no longer in local storage.') };
        }
        const parsed = deserializeProject(stored.value);
        return parsed.ok ? { ok: true, value: parsed.document } : { ok: false, error: parsed.error };
      } catch (cause) {
        return { ok: false, error: toStorageError(cause) };
      }
    },

    async save(doc) {
      try {
        const text = serializeProject(doc);
        const record = await adapter.put(projectKey(doc.id), text);
        return {
          ok: true,
          value: { summary: summarise(doc, record.bytes), bytes: record.bytes, savedAt: record.updatedAt },
        };
      } catch (cause) {
        return { ok: false, error: toStorageError(cause) };
      }
    },

    async remove(id) {
      try {
        await adapter.delete(projectKey(id));
        return { ok: true, value: undefined };
      } catch (cause) {
        return { ok: false, error: toStorageError(cause) };
      }
    },

    async readRaw(id) {
      try {
        const stored = await adapter.get(projectKey(id));
        if (!stored) return { ok: false, error: domainError('NOT_FOUND', 'That project is no longer in local storage.') };
        return { ok: true, value: stored.value };
      } catch (cause) {
        return { ok: false, error: toStorageError(cause) };
      }
    },
  };
}

export const describeRepositoryError = (error: DomainError): string => describeError(error);
