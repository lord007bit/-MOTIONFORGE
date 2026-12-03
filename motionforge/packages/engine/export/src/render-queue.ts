/**
 * The render queue: ordering, cancellation, and the honest limits of browser lifetimes.
 *
 * ## What this deliberately does not promise
 *
 * The brief is explicit: *do not promise background export beyond real browser lifecycle
 * guarantees*. Browsers throttle background tabs, freeze them entirely under memory pressure, and
 * discard them without warning; a Web Worker is killed with its page. So there is no attempt here
 * to keep exporting after the tab closes, no service-worker resumption, and no "your export will
 * continue in the background" copy. What is guaranteed is narrower and true:
 *
 *  - an export runs while its page is alive and resumed/throttled by the browser, not by us;
 *  - a render that spans a tab-hide is **slower** (the browser throttles timers) but does not
 *    corrupt output, because nothing in the pipeline depends on timer *rate*;
 *  - if the page is discarded mid-job, the job stops. On reload the queue shows it as `cancelled`
 *    with the reason recorded, and the operator can run it again. Re-marking an abandoned job as
 *    `failed` on recovery would be wrong: nothing failed, the page went away.
 *
 * ## Why the queue is serial
 *
 * One job at a time. The GPU is a single device owned by one worker (the P5 Model B contract), and
 * two concurrent 4K exports would contend for it and for memory while producing identical output to
 * running them one after another. Serial execution also makes the peak-memory claim measurable:
 * with a queue of one, the bound is one export's bound.
 */

import { reduceJob, type ExportJob, type JobEvent } from './jobs.js';

export class FileDeliveryError extends Error {}

export type JobRunner = (job: ExportJob, context: RunContext) => Promise<JobOutcome>;

/**
 * A file being written in pieces. `close()` resolves once the bytes are durable at the
 * destination; `readBack()` (when the destination can be read) returns it for verification
 * without loading it whole — a `Blob`/`File` is read in slices.
 */
export interface ExportFileStream {
  /** Where the file is going, in words for the queue ("your Downloads folder", "browser storage"). */
  readonly destination: string;
  write(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(reason: string): Promise<void>;
  readBack?(): Promise<{ readonly size: number; slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> } }>;
}

export interface RunContext {
  readonly signal: AbortSignal;
  /** Report completed units. The only way progress moves. */
  readonly reportProgress: (completedUnits: number) => void;
  readonly noteSkipped: (layerId: string, reason: string, frameCount: number) => void;
  readonly addArtifact: (artifact: { fileName: string; mimeType: string; byteLength: number; digest: string }) => void;
  /**
   * Hand the produced bytes out, for whoever asked for a file.
   *
   * Deliberately separate from `addArtifact`, which is metadata destined for the persisted queue.
   * Output bytes are tens of megabytes and must never reach the queue's history; they go to a sink
   * the caller owns, which can write them to disk, hold them in memory, or drop them. Keeping the
   * two apart is what makes "the queue survives a reload" and "a 300-frame sequence does not put
   * 9 GB in `localStorage`" the same design rather than competing ones.
   */
  /** Hands `bytes` over: the runner must not touch the buffer afterwards (the sink may keep it uncopied, BUG-56). */
  readonly deliverFile: (file: { readonly fileName: string; readonly mimeType: string; readonly bytes: Uint8Array }) => void;
  /**
   * A streaming destination for one large file (R7.4/R7.6): the File System Access save picker's
   * stream, or an OPFS file. `null` when this job has none, and the runner builds the file in memory
   * under its limit instead. Optional so existing hosts and tests need not supply it.
   */
  readonly openStream?: (file: { readonly fileName: string; readonly mimeType: string }) => Promise<ExportFileStream | null>;
  readonly setProvenance: (provenance: { renderer: string; encoder: string; documentSignature: string }) => void;
}

export type JobOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly failure: { code: string; message: string; frame?: number } };

export interface QueueSnapshot {
  readonly jobs: readonly ExportJob[];
  /** The job currently running, if any. */
  readonly activeId: string | null;
  /** Jobs that have not started. */
  readonly pendingCount: number;
}

/** A minimal clock interface, injected so tests do not depend on wall time. */
export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

export interface RenderQueueOptions {
  readonly runner: JobRunner;
  readonly clock?: Clock;
  readonly onChange?: (snapshot: QueueSnapshot) => void;
  /** Identifies the page run, so abandoned jobs from a previous run can be recognised. */
  readonly runId?: string;
  /**
   * Where produced files go. Absent means the bytes are discarded after their metadata is recorded,
   * which is the right default for a test and for a session that only wants the report.
   */
  readonly onFile?: (jobId: string, file: { readonly fileName: string; readonly mimeType: string; readonly bytes: Uint8Array }) => void;
  /** Supplies `RunContext.openStream` for a job. */
  readonly openStream?: (jobId: string, file: { readonly fileName: string; readonly mimeType: string }) => Promise<ExportFileStream | null>;
}

interface QueueEntry {
  job: ExportJob;
  controller: AbortController | null;
  resolve: (job: ExportJob) => void;
}

export class RenderQueue {
  private readonly entries: QueueEntry[] = [];
  private readonly runner: JobRunner;
  private readonly clock: Clock;
  private readonly onChange: ((snapshot: QueueSnapshot) => void) | undefined;
  private readonly runId: string;
  private readonly onFile: RenderQueueOptions['onFile'];
  private readonly openStreamFor: RenderQueueOptions['openStream'];
  private active: QueueEntry | null = null;
  private draining = false;

  constructor(options: RenderQueueOptions) {
    this.runner = options.runner;
    this.clock = options.clock ?? systemClock;
    this.onChange = options.onChange;
    this.runId = options.runId ?? `run-${String(this.clock.now())}`;
    this.onFile = options.onFile;
    this.openStreamFor = options.openStream;
  }

  get runIdentifier(): string {
    return this.runId;
  }

  snapshot(): QueueSnapshot {
    return {
      jobs: this.entries.map((e) => e.job),
      activeId: this.active?.job.id ?? null,
      pendingCount: this.entries.filter((e) => e.job.state === 'queued').length,
    };
  }

  private emit(): void {
    this.onChange?.(this.snapshot());
  }

  /** Apply an event to a job and notify listeners. */
  private dispatch(entry: QueueEntry, event: JobEvent): void {
    const next = reduceJob(entry.job, event);
    if (next !== entry.job) {
      entry.job = next;
      this.emit();
    }
  }

  /**
   * Add a job and return a promise that settles when the job reaches a terminal state.
   *
   * The promise never rejects: a failed export is data about the job, not an exception for the
   * caller to catch. That is deliberate — the queue UI shows failures, and a rejected promise here
   * would tempt callers into a try/catch that hides the failure instead of displaying it.
   */
  enqueue(job: ExportJob): Promise<ExportJob> {
    return new Promise<ExportJob>((resolve) => {
      this.entries.push({ job, controller: null, resolve });
      this.emit();
      void this.drain();
    });
  }

  /** Cancel a queued or running job. Idempotent. */
  cancel(id: string): boolean {
    const entry = this.entries.find((e) => e.job.id === id);
    if (!entry) return false;
    if (entry.job.state === 'succeeded' || entry.job.state === 'failed' || entry.job.state === 'cancelled') return false;
    entry.controller?.abort();
    this.finish(entry, { type: 'cancelled', at: this.clock.now() });
    return true;
  }

  /**
   * Adopt jobs restored from a previous session.
   *
   * They arrive **terminal** — `reconcileAbandoned` has already turned anything left `running` into
   * `cancelled`, because the page that was doing the work no longer exists. This method therefore
   * refuses a job in a non-terminal state rather than silently queueing it: restoring a job as
   * runnable would mean re-running an export the operator never asked for again, and restoring it as
   * running would produce a progress bar that never advances.
   *
   * Returns the ids that were adopted, so a caller can report what it actually managed to restore
   * instead of assuming all of them survived.
   */
  seed(jobs: readonly ExportJob[]): readonly string[] {
    const adopted: string[] = [];
    for (const job of jobs) {
      const terminal = job.state === 'succeeded' || job.state === 'failed' || job.state === 'cancelled';
      if (!terminal) continue;
      if (this.entries.some((e) => e.job.id === job.id)) continue;
      // A promise that resolves immediately and can never be awaited usefully: these jobs are
      // history, and `enqueue` is not used because it would start draining.
      this.entries.push({ job, controller: null, resolve: () => undefined });
      adopted.push(job.id);
    }
    if (adopted.length > 0) this.emit();
    return adopted;
  }

  /**
   * Forget a job. Only a terminal one — removing a running job would leave its runner writing into
   * an entry nobody holds, and its promise would never settle.
   *
   * Returns whether the job was removed, so a caller can tell "it was already gone" from "it is
   * still running".
   */
  remove(id: string): boolean {
    const index = this.entries.findIndex((e) => e.job.id === id);
    if (index < 0) return false;
    const entry = this.entries[index]!;
    if (entry.job.state === 'queued' || entry.job.state === 'running') return false;
    this.entries.splice(index, 1);
    this.emit();
    return true;
  }

  /** Cancel everything. Used on page unload. */
  cancelAll(): void {
    for (const entry of this.entries) {
      if (entry.job.state === 'queued' || entry.job.state === 'running') {
        entry.controller?.abort();
        this.finish(entry, { type: 'cancelled', at: this.clock.now() });
      }
    }
  }

  private finish(entry: QueueEntry, event: JobEvent): void {
    this.dispatch(entry, event);
    entry.resolve(entry.job);
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      let first = true;
      for (;;) {
        /**
         * Yield to the event loop between jobs.
         *
         * Without this the whole loop runs in microtasks, and a queue of jobs whose runners
         * complete quickly (or a runner that fails immediately) drains before the page can paint or
         * dispatch a click. The visible symptom is that cancelling a *queued* job does nothing: by
         * the time the operator's click is delivered, the job has already succeeded. Yielding also
         * lets the queue UI render the transition between jobs rather than jumping from "1 running"
         * to "all done".
         */
        if (!first) await new Promise((resolve) => setTimeout(resolve, 0));
        first = false;

        const next = this.entries.find((e) => e.job.state === 'queued');
        if (!next) break;

        const controller = new AbortController();
        next.controller = controller;
        this.active = next;
        this.dispatch(next, { type: 'started', at: this.clock.now() });

        const context: RunContext = {
          signal: controller.signal,
          reportProgress: (completedUnits) => {
            this.dispatch(next, { type: 'progress', completedUnits });
          },
          noteSkipped: (layerId, reason, frameCount) => {
            this.dispatch(next, { type: 'skipped', layerId, reason, frameCount });
          },
          addArtifact: (artifact) => {
            this.dispatch(next, { type: 'artifact', artifact });
          },
          deliverFile: (file) => {
            // A verified file that never reaches its sink is not a successful export.
            try { this.onFile?.(next.job.id, file); }
            catch (cause) { throw new FileDeliveryError(cause instanceof Error ? cause.message : String(cause)); }
          },
          ...(this.openStreamFor
            ? {
                openStream: async (file: { readonly fileName: string; readonly mimeType: string }) => {
                  try { return (await this.openStreamFor?.(next.job.id, file)) ?? null; }
                  catch (cause) { throw new FileDeliveryError(cause instanceof Error ? cause.message : String(cause)); }
                },
              }
            : {}),
          setProvenance: (provenance) => {
            this.dispatch(next, { type: 'provenance', provenance });
          },
        };

        try {
          const outcome = await this.runner(next.job, context);
          // A cancel during the run has already moved the job to a terminal state.
          if (next.job.state === 'running') {
            if (outcome.ok) {
              this.finish(next, { type: 'succeeded', at: this.clock.now() });
            } else {
              this.finish(next, {
                type: 'failed',
                failure: {
                  code: outcome.failure.code as
                    | 'unsupported-configuration'
                    | 'evaluate-failed'
                    | 'render-failed'
                    | 'encode-failed'
                    | 'mux-failed'
                    | 'verification-failed'
                    | 'io-failed'
                    | 'internal',
                  message: outcome.failure.message,
                  ...(outcome.failure.frame === undefined ? {} : { frame: outcome.failure.frame }),
                },
                at: this.clock.now(),
              });
            }
          }
        } catch (error) {
          /**
           * A runner that throws rather than returning a `JobOutcome` is a programming error, but
           * it must still settle the job. Leaving it in `running` would wedge the queue forever
           * and the UI would show a progress bar that never moves.
           */
          if (next.job.state === 'running') {
            const aborted = error instanceof DOMException && error.name === 'AbortError';
            this.finish(
              next,
              aborted
                ? { type: 'cancelled', at: this.clock.now() }
                : {
                    type: 'failed',
                    failure: { code: error instanceof FileDeliveryError ? 'io-failed' : 'internal', message: error instanceof Error ? error.message : String(error) },
                    at: this.clock.now(),
                  },
            );
          }
        } finally {
          this.active = null;
          next.controller = null;
          this.emit();
        }
      }
    } finally {
      this.draining = false;
    }
  }

  /**
   * Mark jobs left `running` by a previous page as cancelled.
   *
   * Called on startup with the persisted queue. The wording matters: these exports did not fail,
   * they were interrupted by the browser closing the page, and saying so prevents an operator from
   * hunting a bug that does not exist.
   */
  static reconcileAbandoned(jobs: readonly ExportJob[], now: number): ExportJob[] {
    return jobs.map((job) =>
      job.state === 'running'
        ? reduceJob(job, {
            type: 'cancelled',
            at: now,
          })
        : job,
    );
  }
}
