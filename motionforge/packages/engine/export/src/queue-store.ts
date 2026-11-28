/**
 * Job persistence.
 *
 * ## What is persisted, and what is not
 *
 * The queue survives a reload as **history**: job settings, state, progress, artifacts and
 * failures. What does not survive is a *running* job — see `RenderQueue.reconcileAbandoned`. On
 * reload, a job that was mid-flight is shown as cancelled because the page that was doing the work
 * is gone, and pretending otherwise would produce a progress bar that never advances.
 *
 * What is deliberately **not** persisted is the output bytes. An exported 4K video is tens or
 * hundreds of megabytes; writing it into the same store as the project would make the project
 * backup enormous and would compete with the autosave for quota. The artifact record names the file
 * and its digest so the operator can tell whether a re-export produced the same thing, and the
 * download itself goes through the browser's own download path.
 *
 * ## Why the format is versioned
 *
 * A persisted queue is read back by a version of the app that may be newer than the one that wrote
 * it. An unversioned record would be parsed optimistically and produce a queue of jobs with
 * missing fields. `version` is checked, and an unknown version yields an empty queue with a stated
 * reason rather than a half-restored one.
 */
import type { ExportJob, JobState } from './jobs.js';

export const QUEUE_STORE_VERSION = 1;

export interface StoredQueue {
  readonly version: number;
  readonly writtenAt: number;
  /** Identifies the page run that wrote it, so abandoned jobs can be recognised. */
  readonly runId: string;
  readonly jobs: readonly ExportJob[];
}

/** The minimal storage surface. Satisfied by `localStorage` and by a test double. */
export interface QueueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const QUEUE_STORAGE_KEY = 'mf.export.queue.v1';

export function saveQueue(storage: QueueStorage, runId: string, jobs: readonly ExportJob[], now: number): void {
  /**
   * Only the most recent jobs are kept.
   *
   * An unbounded history would grow a localStorage entry until it hit quota, and a quota error
   * during an export would surface as a mysterious failure in the middle of a job. Twenty is enough
   * for the operator to see what just happened.
   */
  const trimmed = jobs.slice(-20).map((job) => ({
    ...job,
    /**
     * Artifacts can be numerous for a sequence export — one entry per frame. The *count* and the
     * aggregate are what the queue needs to show; keeping 500 filenames per job in localStorage is
     * how a store fills up.
     */
    artifacts: job.artifacts.slice(0, 5),
  }));
  const record: StoredQueue = { version: QUEUE_STORE_VERSION, writtenAt: now, runId, jobs: trimmed };
  try {
    storage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(record));
  } catch {
    /**
     * Persistence is a convenience, not a correctness requirement. Failing to write history must
     * never fail an export, so the error is swallowed here — but only here, and never for the
     * export's own output.
     */
  }
}

export type LoadQueueResult =
  | { readonly ok: true; readonly jobs: readonly ExportJob[]; readonly runId: string | null }
  | { readonly ok: false; readonly jobs: readonly ExportJob[]; readonly reason: string };

export function loadQueue(storage: QueueStorage): LoadQueueResult {
  const raw = storage.getItem(QUEUE_STORAGE_KEY);
  if (!raw) return { ok: true, jobs: [], runId: null };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, jobs: [], reason: 'the saved queue could not be read; starting with an empty queue' };
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return { ok: false, jobs: [], reason: 'the saved queue was not an object; starting with an empty queue' };
  }

  const record = parsed as { version?: unknown; jobs?: unknown; runId?: unknown };
  if (record.version !== QUEUE_STORE_VERSION) {
    return {
      ok: false,
      jobs: [],
      reason: `the saved queue is version ${String(record.version)}, this build reads version ${String(QUEUE_STORE_VERSION)}; starting with an empty queue`,
    };
  }
  if (!Array.isArray(record.jobs)) {
    return { ok: false, jobs: [], reason: 'the saved queue has no jobs array; starting with an empty queue' };
  }

  /**
   * Each job is shape-checked rather than trusted. A partially-written record from a previous build
   * would otherwise reach the UI and throw on a missing field, taking the whole panel down instead
   * of dropping one history entry.
   */
  const validStates: ReadonlySet<JobState> = new Set<JobState>(['queued', 'running', 'succeeded', 'cancelled', 'failed']);
  const jobs = record.jobs.filter((candidate): candidate is ExportJob => {
    if (typeof candidate !== 'object' || candidate === null) return false;
    const job = candidate as Partial<ExportJob>;
    return (
      typeof job.id === 'string' &&
      typeof job.state === 'string' &&
      validStates.has(job.state as JobState) &&
      typeof job.settings === 'object' &&
      job.settings !== null &&
      typeof job.progress === 'object' &&
      job.progress !== null &&
      Array.isArray(job.artifacts)
    );
  });

  return { ok: true, jobs, runId: typeof record.runId === 'string' ? record.runId : null };
}
