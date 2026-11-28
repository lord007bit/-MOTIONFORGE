/**
 * Autosave and crash recovery.
 *
 * ## Division of labour
 *
 * `@mf/persistence` writes and verifies journal entries without knowing what is
 * in them. This module knows what is in them — a serialised document — and therefore
 * owns every decision that requires document meaning:
 *
 * - whether an entry belongs to the project being opened;
 * - whether it differs from the saved document;
 * - what to show in a recovery preview;
 * - that a recovered document is adopted **dirty**, never silently saved.
 *
 * ## Discovery → preview → completion
 *
 * Recovery is never applied silently. On opening a project the app asks
 * `discover`; if there is something to recover it shows the preview and the user
 * chooses. That is a deliberate cost: one extra click in exchange for never having
 * a document replaced by an older autosave of itself.
 *
 * `complete` adopts the document into the session as dirty. It does **not** save.
 * Saving is a separate decision the author makes after looking at the result, and
 * conflating the two is how "recover" turns into "overwrite the good copy".
 */
import {
  describeError,
  domainError,
  type DomainError,
  type ProjectId,
  type Result,
} from '@mf/core';
import { deserializeProject, serializeProject, type ProjectDocument } from '@mf/doc';
import type { Journal } from '@mf/persistence';
import type { ProjectRepository } from './repository.js';

export interface RecoveryPreview {
  readonly projectId: ProjectId;
  readonly name: string;
  readonly savedAt: string;
  /** When the autosave being offered was written. */
  readonly journalAt: string;
  readonly journalSeq: number;
  readonly layerCount: number;
  readonly compositionCount: number;
  /** How many journal entries are recoverable, newest first. */
  readonly entriesAvailable: number;
  readonly bytes: number;
  /** Things the user should know before choosing: discards, unverified hashes. */
  readonly warnings: readonly string[];
  /** The document itself, so the caller can adopt it without re-reading storage. */
  readonly document: ProjectDocument;
}

export interface RecoveryOutcome {
  /** Non-null when there is something to offer. */
  readonly preview: RecoveryPreview | null;
  /** What was skipped and why, for the diagnostics panel. */
  readonly notes: readonly string[];
}

export interface AutosaveController {
  /**
   * Write one journal commit for this document.
   *
   * Refused when the document is not dirty or is the same revision already
   * journaled: autosave exists to protect *changes*, and rewriting an unchanged
   * document every interval is how a journal becomes a quota problem.
   */
  autosave(document: ProjectDocument): Promise<Result<{ readonly seq: number; readonly bytes: number } | null, DomainError>>;
  /** Clear the journal for a project. Called after a successful save. */
  clear(): Promise<void>;
  /** Bytes the journal currently occupies. */
  bytes(): Promise<number>;
}

export interface ProjectJournals {
  readonly journalFor: (projectId: string) => Journal;
}

/**
 * Compare a journal's newest recoverable entry with the saved document.
 *
 * Returns `null` when there is nothing worth offering: no entry, every entry
 * corrupt, an entry for a different document, or an entry identical to what is
 * already saved. The last case matters — an autosave that captured the state at
 * the moment of saving is not "unsaved work", and offering it would teach the user
 * that the recovery prompt lies.
 */
export async function discoverRecovery(
  repository: ProjectRepository,
  journal: Journal,
  projectId: ProjectId,
): Promise<Result<RecoveryOutcome, DomainError>> {
  const notes: string[] = [];

  let saved: ProjectDocument;
  try {
    const opened = await repository.open(projectId);
    if (!opened.ok) {
      // No saved document at all is not an error here: an unsaved new project
      // cannot have a journal, because the journal is keyed by a saved project id.
      return { ok: true, value: { preview: null, notes: ['There is no saved document to compare an autosave against.'] } };
    }
    saved = opened.value;
  } catch (cause) {
    return { ok: false, error: domainError('STORAGE_FAILURE', 'The saved project could not be read while looking for an autosave.', { cause }) };
  }

  const replay = await journal.replay();
  for (const discarded of replay.discarded) {
    notes.push(
      discarded.reason === 'hash-mismatch'
        ? `Autosave #${String(discarded.seq)} failed its integrity check and was discarded.`
        : `Autosave #${String(discarded.seq)} was unreadable and was discarded.`,
    );
  }
  if (replay.headDangling) notes.push('The autosave index pointed at an entry that was not there; it was ignored.');
  if (replay.entries.length === 0) return { ok: true, value: { preview: null, notes } };

  const newest = replay.entries[0]!;
  if (!newest.verified) notes.push('This browser cannot verify checksums, so the autosave was accepted unverified.');

  const parsed = deserializeProject(newest.payload);
  if (!parsed.ok) {
    notes.push(`The newest autosave does not parse: ${describeError(parsed.error)}`);
    return { ok: true, value: { preview: null, notes } };
  }

  /**
   * A journal entry for another document is foreign.
   *
   * Reachable after delete-and-reimport, or if two projects were ever given the
   * same id by a bug. Resurrecting the other project's content into this one is
   * data corruption with a friendly face, so it is discarded and reported.
   */
  if (parsed.document.id !== projectId) {
    notes.push('The autosave on disk belongs to a different project and was ignored.');
    return { ok: true, value: { preview: null, notes } };
  }

  // Nothing changed since the save: the autosave is not unsaved work.
  if (serializeProject(parsed.document) === serializeProject(saved)) {
    return { ok: true, value: { preview: null, notes } };
  }

  const layerCount = parsed.document.compositions.reduce((total, comp) => total + comp.layers.length, 0);
  const preview: RecoveryPreview = {
    projectId,
    name: parsed.document.name,
    savedAt: saved.updatedAt,
    journalAt: newest.at,
    journalSeq: newest.seq,
    layerCount,
    compositionCount: parsed.document.compositions.length,
    entriesAvailable: replay.entries.length,
    bytes: newest.payload.length,
    warnings: notes,
    document: parsed.document,
  };
  return { ok: true, value: { preview, notes } };
}

export interface AutosaveOptions {
  readonly journalFor: (projectId: string) => Journal;
  /** Skip a write when the serialised document is byte-identical to the last one. */
  readonly lastWritten?: Map<string, string>;
  readonly now?: () => Date;
}

export function createAutosave(options: AutosaveOptions): AutosaveController {
  const now = options.now ?? (() => new Date());
  const written = options.lastWritten ?? new Map<string, string>();

  return {
    async autosave(document) {
      const journal = options.journalFor(document.id as string);
      try {
        const text = serializeProject(document);
        const previous = written.get(document.id as string);
        if (previous === text) {
          // Identical to what is already journaled. Returning `null` rather than a
          // sequence number keeps "this call wrote something" honest.
          return { ok: true, value: null };
        }
        const seq = await journal.append(text, now().toISOString());
        written.set(document.id as string, text);
        return { ok: true, value: { seq, bytes: text.length } };
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        /**
         * An autosave failure is reported but never escalates into a save failure.
         *
         * Autosave is a safety net; if the net has a hole the user must still be
         * able to save explicitly. The message names the consequence so it is not
         * mistaken for a cosmetic warning.
         */
        return {
          ok: false,
          error: domainError(
            'STORAGE_FAILURE',
            `Autosave failed (${message}). Your last explicit save is still intact; press Save to keep your changes.`,
            { cause },
          ),
        };
      }
    },

    async clear() {
      // Intentionally a no-op: the journal is cleared by `ProjectSession.save`,
      // which knows which project was saved. This method exists so callers that
      // only hold the controller do not need access to the journal map.
    },

    async bytes() {
      let total = 0;
      for (const projectId of written.keys()) total += await options.journalFor(projectId).bytes();
      return total;
    },
  };
}

/** Forget the "last written" marker for a project, after its journal is cleared. */
export const forgetJournalSnapshot = (lastWritten: Map<string, string>, projectId: string): void => {
  lastWritten.delete(projectId);
};
