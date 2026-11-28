/**
 * ProjectSession — the in-memory lifecycle around one open project.
 *
 * Responsibilities: hold the current document, track whether it has unsaved
 * changes, and expose load/save intent. It owns no React state and no storage
 * mechanism; both arrive through interfaces. The UI subscribes to it.
 */
import {
  createEventChannel,
  domainError,
  type DomainError,
  type EventChannel,
  type IdSource,
  type ProjectId,
  type Result,
} from '@mf/core';
import { createProject, renameProject, serializeProject, type ProjectDocument } from '@mf/doc';
import type { Journal } from '@mf/persistence';
import type { ProjectRepository, ProjectSummary, SaveResult } from './repository.js';
import { discoverRecovery, type RecoveryOutcome, type RecoveryPreview } from './recovery.js';

/**
 * Discriminated-union session state. `status` is the single discriminant so a
 * consumer can never observe an impossible combination such as
 * `isLoading === true && hasData === true && hasError === true`.
 */
export type SessionState =
  | { readonly status: 'empty'; readonly revision: number }
  | { readonly status: 'loading'; readonly projectId: ProjectId | null; readonly revision: number }
  | { readonly status: 'ready'; readonly document: ProjectDocument; readonly dirty: boolean; readonly revision: number }
  | { readonly status: 'error'; readonly error: DomainError; readonly revision: number };

export interface SessionSnapshot {
  readonly state: SessionState;
  readonly lastSavedAt: string | null;
  readonly saving: boolean;
  /**
   * Autosave status, as the only thing that knows it: "on", "off" and the time of
   * the last journal commit. Presented in the status bar so a user can see that
   * their unsaved work is being protected rather than assuming it.
   */
  readonly autosave: { readonly enabled: boolean; readonly lastAt: string | null; readonly lastSeq: number | null };
  /** A recovery offer awaiting the user's decision, if any. */
  readonly recovery: RecoveryPreview | null;
}

export type SessionEvent =
  | { readonly type: 'state'; readonly snapshot: SessionSnapshot }
  | { readonly type: 'saved'; readonly result: SaveResult }
  | { readonly type: 'failed'; readonly error: DomainError; readonly operation: 'save' | 'open' | 'list' | 'autosave' | 'export' | 'import' | 'delete' }
  | { readonly type: 'autosaved'; readonly at: string; readonly seq: number }
  /**
   * A recovery offer was found on disk. Emitted rather than shown directly so the
   * UI layer decides how to ask; a session that opened a dialog by itself would be
   * untestable.
   */
  | { readonly type: 'recovery-available'; readonly preview: RecoveryPreview }
  | { readonly type: 'recovered'; readonly seq: number };

export interface SessionDeps {
  readonly repository: ProjectRepository;
  readonly ids: IdSource;
  readonly now?: () => Date;
  /**
   * Autosave target. Optional so a headless session (tests, a CLI) can run with no
   * journal at all rather than being forced to provide a no-op one.
   */
  readonly journalFor?: (projectId: string) => Journal;
  /** How long to wait after a change before writing a journal commit. */
  readonly autosaveDebounceMs?: number;
  /**
   * Transport, injected rather than imported.
   *
   * Export builds bytes and import reads them; neither belongs in a session that
   * must remain DOM-free, so the session calls through this port and the app binds
   * it to `buildPackage`/`readPackage` plus a download or a file picker.
   */
  readonly transport?: PackageTransport;
}

export interface ExportedPackage {
  readonly fileName: string;
  readonly bytes: Uint8Array;
  readonly bytesWritten: number;
}

export interface PackageTransport {
  /** Build a portable package for this document. */
  export(document: ProjectDocument): Promise<Result<ExportedPackage, DomainError>>;
  /** Read a package into a document that can be adopted or imported as a copy. */
  import(bytes: Uint8Array): Promise<Result<{ readonly document: ProjectDocument; readonly warnings: readonly string[] }, DomainError>>;
}

export interface ProjectSession {
  readonly events: EventChannel<SessionEvent>;
  snapshot(): SessionSnapshot;
  /** Journal the current document now, regardless of the debounce. */
  autosaveNow(): Promise<void>;
  /** Offer recovery for a project, if the journal holds newer work. */
  checkRecovery(id: ProjectId): Promise<Result<RecoveryOutcome, DomainError>>;
  /** Adopt the offered document as dirty. Never saves. */
  acceptRecovery(document: ProjectDocument, seq: number): void;
  /** Discard the offer and delete the journal for that project. */
  declineRecovery(id: ProjectId): Promise<void>;
  /** Save the open document under a new id and name. */
  saveAs(name: string): Promise<Result<SaveResult, DomainError>>;
  /** Copy a project's stored record under a new id and name. */
  duplicate(id: ProjectId, name: string): Promise<Result<ProjectSummary, DomainError>>;
  /** Delete a project and its journal. Refuses to guess; the caller confirms. */
  deleteProject(id: ProjectId): Promise<Result<void, DomainError>>;
  /** Export the open document to package bytes through the transport. */
  exportPackage(): Promise<Result<ExportedPackage, DomainError>>;
  /**
   * Import package bytes.
   *
   * `mode: 'copy'` always creates a new project id, because importing a package
   * whose id collides with an existing project must not overwrite it: the user
   * asked to *open* a file, not to replace something.
   */
  importPackage(bytes: Uint8Array, mode?: 'copy' | 'replace'): Promise<Result<ProjectDocument, DomainError>>;
  /** Unsaved-change tracking: the baseline is the last persisted revision. */
  markDirty(): void;
  current(): ProjectDocument | null;
  isDirty(): boolean;
  apply(next: ProjectDocument): void;
  createNew(name?: string): ProjectDocument;
  /**
   * Adopt an already-built document as the current one.
   *
   * `createNew` is the right call for a blank project because the session owns id generation and the
   * clock. A document built elsewhere — the first-run sample — already has both, deliberately and
   * deterministically, so routing it through `createNew` would either discard it or force the sample
   * to be a mutated blank. This is the entry point for that case, and it is the *session's* job
   * rather than the caller's because the session owns `status`, recovery and autosave.
   */
  createFrom(document: ProjectDocument): ProjectDocument;
  rename(name: string): void;
  open(id: ProjectId): Promise<Result<ProjectDocument, DomainError>>;
  save(): Promise<Result<SaveResult, DomainError>>;
  listProjects(): Promise<Result<readonly ProjectSummary[], DomainError>>;
  close(): void;
}

/** Reissue composition IDs as a graph, not independently: nesting edges must follow their targets. */
function copyCompositions(source: ProjectDocument, ids: IdSource): ProjectDocument['compositions'] {
  const remap = new Map(source.compositions.map(comp => [comp.id, ids.next() as typeof comp.id]));
  return source.compositions.map(comp => ({ ...comp, id: remap.get(comp.id)!, layers: comp.layers.map(layer =>
    layer.kind === 'composition-ref' && layer.compositionId && remap.has(layer.compositionId)
      ? { ...layer, compositionId: remap.get(layer.compositionId)! } : layer) }));
}

export function createProjectSession(deps: SessionDeps): ProjectSession {
  const events = createEventChannel<SessionEvent>();
  const now = deps.now ?? (() => new Date());

  let state: SessionState = { status: 'empty', revision: 0 };
  let lastSavedAt: string | null = null;
  let saving = false;
  let autosave = { enabled: deps.journalFor !== undefined, lastAt: null as string | null, lastSeq: null as number | null };
  let recovery: RecoveryPreview | null = null;

  /**
   * The autosave timer.
   *
   * A debounce rather than an interval: writing a journal entry every N seconds
   * regardless of activity burns quota on an idle editor, and writes during a burst
   * of edits that would each supersede the next. Debouncing to 1200 ms after the
   * last change means an active author gets a commit roughly once per pause, and an
   * idle one gets none.
   *
   * The timer is deliberately not persisted anywhere: it is a scheduling detail,
   * and a reload restarts it.
   */
  let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  const cancelAutosave = (): void => {
    if (autosaveTimer !== null) {
      clearTimeout(autosaveTimer);
      autosaveTimer = null;
    }
  };

  /** Serialised text last journaled, so an unchanged document is not rewritten. */
  const journaledText = new Map<string, string>();

  const snapshot = (): SessionSnapshot => ({ state, lastSavedAt, saving, autosave, recovery });

  const bump = (next: SessionState): void => {
    state = next;
    events.emit({ type: 'state', snapshot: snapshot() });
  };

  const refresh = (): void => {
    events.emit({ type: 'state', snapshot: snapshot() });
  };

  const journalFor = (projectId: string): Journal | null => deps.journalFor?.(projectId) ?? null;

  /**
   * Write one journal commit.
   *
   * Skipped when the document is clean: a clean document is by definition what is
   * on disk already, and journaling it would make every open project look like it
   * had unsaved work after the next reload.
   */
  const commitJournal = async (): Promise<void> => {
    const journal = state.status === 'ready' ? journalFor(state.document.id as string) : null;
    if (state.status !== 'ready' || !journal || !state.dirty || saving) return;
    const document = state.document;
    const text = serializeProject(document);
    if (journaledText.get(document.id as string) === text) return;
    try {
      const seq = await journal.append(text, now().toISOString());
      journaledText.set(document.id as string, text);
      if (state.status !== 'ready' || state.document.id !== document.id) return;
      autosave = { enabled: true, lastAt: now().toISOString(), lastSeq: seq };
      events.emit({ type: 'autosaved', at: autosave.lastAt ?? '', seq });
      refresh();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      autosave = { enabled: true, lastAt: autosave.lastAt, lastSeq: autosave.lastSeq };
      events.emit({
        type: 'failed',
        error: domainError(
          'STORAGE_FAILURE',
          `Autosave failed (${message}). Your last explicit save is still intact, but unsaved changes are not being protected. Press Save.`,
          { cause },
        ),
        operation: 'autosave',
      });
    }
  };

  // Serialize journal head allocation, and let explicit save drain any in-flight append
  // before it clears the journal. A paused timer is not an in-flight I/O cancellation.
  let journalWrites = Promise.resolve();
  const writeJournal = (): Promise<void> => {
    journalWrites = journalWrites.then(commitJournal);
    return journalWrites;
  };

  /**
   * Schedule a journal commit after the debounce.
   *
   * Called from every document mutation that marks the session dirty. Not called on
   * `open`, because opening does not create unsaved work.
   */
  const scheduleAutosave = (): void => {
    if (!autosave.enabled) return;
    cancelAutosave();
    autosaveTimer = setTimeout(() => {
      autosaveTimer = null;
      void writeJournal();
    }, deps.autosaveDebounceMs ?? 1200);
  };

  const revision = (): number => state.revision;

  /**
   * Look for an autosave newer than the stored project.
   *
   * A plain function rather than a method so `open()` can call it: the public
   * surface is an object literal, and a method cannot be reached from another
   * method's scope without `this`, which this codebase avoids.
   */
  const discover = async (id: ProjectId): Promise<Result<{ preview: RecoveryPreview | null; notes: readonly string[] }, DomainError>> => {
    const journal = journalFor(id as string);
    if (!journal) {
      return { ok: true, value: { preview: null, notes: ['Autosave is not available in this session.'] } };
    }
    const outcome = await discoverRecovery(deps.repository, journal, id);
    if (outcome.ok && outcome.value.preview) {
      recovery = outcome.value.preview;
      events.emit({ type: 'recovery-available', preview: outcome.value.preview });
      refresh();
    }
    return outcome;
  };

  const ready = (document: ProjectDocument, dirty: boolean): void => {
    bump({ status: 'ready', document, dirty, revision: revision() + 1 });
  };

  return {
    events,
    snapshot,
    current() {
      return state.status === 'ready' ? state.document : null;
    },
    isDirty() {
      return state.status === 'ready' ? state.dirty : false;
    },
    markDirty() {
      if (state.status !== 'ready' || state.dirty) return;
      ready(state.document, true);
      scheduleAutosave();
    },
    apply(next) {
      ready(next, true);
      scheduleAutosave();
    },
    createNew(name) {
      const doc = createProject({
        ...(name !== undefined ? { name } : {}),
        ids: deps.ids,
        now,
      });
      lastSavedAt = null;
      recovery = null;
      ready(doc, true);
      scheduleAutosave();
      return doc;
    },
    createFrom(document) {
      lastSavedAt = null;
      recovery = null;
      ready(document, true);
      scheduleAutosave();
      return document;
    },
    rename(name) {
      if (state.status !== 'ready') return;
      ready(renameProject(state.document, name), true);
      scheduleAutosave();
    },
    async open(id) {
      cancelAutosave();
      recovery = null;
      bump({ status: 'loading', projectId: id, revision: revision() + 1 });
      const result = await deps.repository.open(id);
      if (!result.ok) {
        bump({ status: 'error', error: result.error, revision: revision() + 1 });
        events.emit({ type: 'failed', error: result.error, operation: 'open' });
        return result;
      }
      lastSavedAt = result.value.updatedAt;
      ready(result.value, false);
      /**
       * Opening is the moment a recovery offer is meaningful: the project is on
       * screen and the author can judge whether the recovered version is worth
       * having. Checking here rather than at boot means a stale journal left by a
       * project the author has stopped working on is never offered at all.
       *
       * A failure to *look* must not turn a successful open into a failure, so the
       * notes are reported and the document stays open.
       */
      await discover(id);
      return result;
    },
    async listProjects() {
      const result = await deps.repository.list();
      if (!result.ok) events.emit({ type: 'failed', error: result.error, operation: 'list' });
      return result;
    },
    async save() {
      if (state.status !== 'ready') return { ok: false, error: domainError('CONFLICT', 'There is no open project to save.') };
      if (saving) return { ok: false, error: domainError('CONFLICT', 'A save is already in progress.') };
      const doc = state.document;
      const savedRevision = state.revision;
      const stillCurrent = () => state.status === 'ready' && state.document.id === doc.id;
      const unchanged = () => stillCurrent() && state.revision === savedRevision;
      saving = true;
      refresh();
      const stamped: ProjectDocument = { ...doc, updatedAt: now().toISOString() };
      await journalWrites;
      const result = await deps.repository.save(stamped);
      if (!result.ok) {
        saving = false;
        events.emit({ type: 'failed', error: result.error, operation: 'save' });
        refresh();
        if (state.status === 'ready' && state.dirty) scheduleAutosave();
        return result;
      }
      // Keep autosave paused through clearing. Never clear a newer edit's journal.
      if (unchanged()) {
        cancelAutosave();
        const journal = journalFor(stamped.id as string);
        if (journal) {
          try {
            await journal.clear();
            journaledText.delete(stamped.id as string);
            if (stillCurrent()) autosave = { enabled: true, lastAt: null, lastSeq: null };
          } catch { /* successful explicit save remains valid; stale recovery is filtered */ }
        }
      }
      saving = false;
      if (stillCurrent()) lastSavedAt = result.value.savedAt;
      if (unchanged()) ready(stamped, false);
      else { refresh(); if (state.status === 'ready' && state.dirty) scheduleAutosave(); }
      events.emit({ type: 'saved', result: result.value });
      return result;
    },
    close() {
      cancelAutosave();
      lastSavedAt = null;
      recovery = null;
      /**
       * Undo history is session-only (OQ-8 a).
       *
       * It lives in the editor, keyed by the document the editor was built for, and
       * closing drops the document — so there is nothing here to clear and nothing
       * persisted. Stated explicitly because "we forgot to clear it" and "it was
       * never stored" look identical from the outside, and only one of them is a
       * design.
       */
      bump({ status: 'empty', revision: revision() + 1 });
    },

    async autosaveNow() {
      cancelAutosave();
      await writeJournal();
    },

    async checkRecovery(id) {
      return discover(id);
    },

    acceptRecovery(document, seq) {
      /**
       * Adopted as **dirty**. The saved document is untouched on disk until the
       * author presses Save, so a mistaken recovery is recoverable by reopening.
       */
      cancelAutosave();
      recovery = null;
      lastSavedAt = null;
      ready(document, true);
      events.emit({ type: 'recovered', seq });
      scheduleAutosave();
    },

    async declineRecovery(id) {
      const journal = journalFor(id as string);
      recovery = null;
      refresh();
      if (!journal) return;
      try {
        await journal.clear();
        journaledText.delete(id as string);
      } catch {
        // Nothing actionable: declining already means "prefer the saved copy".
      }
    },

    async saveAs(name) {
      if (state.status !== 'ready') {
        return { ok: false, error: domainError('CONFLICT', 'There is no open project to save.') };
      }
      if (saving) return { ok: false, error: domainError('CONFLICT', 'A save is already in progress.') };
      const source = state.document;
      const sourceRevision = state.revision;
      const stamp = now().toISOString();
      /**
       * A new id, a new composition id per composition, and the same layer ids.
       *
       * Layer and keyframe ids are unique *within* a document, and nothing in this
       * system resolves them across documents. Regenerating them would break every
       * animation track's `layerId` link, which is the one thing a save-as must
       * preserve. Composition ids are about to be referenced by nesting, and two
       * projects sharing a composition id is harmless today and confusing tomorrow,
       * so they are reissued.
       */
      const copy: ProjectDocument = {
        ...source,
        id: deps.ids.next() as ProjectDocument['id'],
        name: name.trim().length > 0 ? name.trim() : source.name,
        createdAt: stamp,
        updatedAt: stamp,
        compositions: copyCompositions(source, deps.ids),
      };
      saving = true;
      refresh();
      const result = await deps.repository.save(copy);
      saving = false;
      if (!result.ok) {
        events.emit({ type: 'failed', error: result.error, operation: 'save' });
        refresh();
        if (state.status === 'ready' && state.dirty) scheduleAutosave();
        return result;
      }
      if (state.status === 'ready' && state.document.id === source.id && state.revision === sourceRevision) {
        cancelAutosave();
        lastSavedAt = result.value.savedAt;
        ready(copy, false);
      } else { refresh(); if (state.status === 'ready' && state.dirty) scheduleAutosave(); }
      events.emit({ type: 'saved', result: result.value });
      return result;
    },

    async duplicate(id, name) {
      const opened = await deps.repository.open(id);
      if (!opened.ok) return opened;
      const source = opened.value;
      const stamp = now().toISOString();
      const copy: ProjectDocument = {
        ...source,
        id: deps.ids.next() as ProjectDocument['id'],
        name,
        createdAt: stamp,
        updatedAt: stamp,
        compositions: copyCompositions(source, deps.ids),
      };
      const saved = await deps.repository.save(copy);
      return saved.ok ? { ok: true, value: saved.value.summary } : saved;
    },

    async deleteProject(id) {
      const result = await deps.repository.remove(id);
      if (!result.ok) {
        events.emit({ type: 'failed', error: result.error, operation: 'delete' });
        return result;
      }
      const journal = journalFor(id as string);
      if (journal) {
        try {
          await journal.clear();
          journaledText.delete(id as string);
        } catch {
          // The project record is gone; a leftover journal for a deleted project is
          // filtered by the identity check in `discoverRecovery` and swept on the
          // next open of anything.
        }
      }
      if (state.status === 'ready' && state.document.id === id) this.close();
      return { ok: true, value: undefined };
    },

    async exportPackage() {
      if (state.status !== 'ready') {
        return { ok: false, error: domainError('CONFLICT', 'There is no open project to export.') };
      }
      if (!deps.transport) {
        return { ok: false, error: domainError('STORAGE_FAILURE', 'Export is not available in this session.') };
      }
      const result = await deps.transport.export(state.document);
      if (!result.ok) events.emit({ type: 'failed', error: result.error, operation: 'export' });
      return result;
    },

    async importPackage(bytes, mode = 'copy') {
      if (!deps.transport) {
        return { ok: false, error: domainError('STORAGE_FAILURE', 'Import is not available in this session.') };
      }
      const read = await deps.transport.import(bytes);
      if (!read.ok) {
        events.emit({ type: 'failed', error: read.error, operation: 'import' });
        return read;
      }
      const stamp = now().toISOString();
      /**
       * A copy by default: the user opened a *file*, and silently replacing an
       * existing project with the same id would destroy work they did not ask to
       * touch. `replace` is available for the explicit case and still reuses the
       * incoming id.
       */
      const document: ProjectDocument =
        mode === 'replace'
          ? read.value.document
          : {
              ...read.value.document,
              id: deps.ids.next() as ProjectDocument['id'],
              createdAt: stamp,
              updatedAt: stamp,
            };
      const saved = await deps.repository.save(document);
      if (!saved.ok) {
        events.emit({ type: 'failed', error: saved.error, operation: 'import' });
        return saved;
      }
      /**
       * Importing does **not** touch the open document.
       *
       * The user asked to add a file to their library, not to replace what they were
       * editing. Opening it here would discard unsaved work as a side effect of an
       * action that never mentioned the word "open" — and the undo history is
       * session-only, so there would be nothing to undo it with. The caller decides
       * whether to open the import; this method only stores it.
       */
      return { ok: true, value: document };
    },
  };
}
