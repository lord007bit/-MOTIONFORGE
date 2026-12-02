/**
 * The export job model.
 *
 * ## Progress is derived, never estimated
 *
 * The brief forbids fake progress bars. The usual way a progress bar becomes a lie is a timer: an
 * animation that walks from 0% to 90% while the real work happens and then jumps to 100%. Operators
 * learn to distrust it, and — worse — a genuinely stuck export looks identical to a healthy one.
 *
 * So progress here is a function of **units of work that completed**. A still export has one unit.
 * A sequence has one per frame. A video has two per frame (render and encode) plus a finalise unit
 * for the muxer. Nothing increments on a timer, nothing is interpolated, and the total is known
 * before the job starts, so the fraction is an exact ratio until work actually completes. Between
 * updates the bar simply does not move — which is honest.
 *
 * ## Why the job model is data
 *
 * The queue UI, the persistence of status, and the verification report all read the same structure.
 * A job that only existed as closures inside a scheduler could not be shown in a queue, could not
 * be resumed after a reload, and could not be attached to a report. Keeping it as plain data with
 * explicit transitions is what lets those three consumers agree.
 */

export type ExportKind = 'still' | 'sequence' | 'video';

export type ExportFormat = 'png' | 'jpeg' | 'webm' | 'mp4';

export type JobState =
  /** Accepted into the queue, not started. */
  | 'queued'
  /** Actively producing output. */
  | 'running'
  /** Completed and verified. */
  | 'succeeded'
  /** Abandoned by the operator, or by the tab closing. */
  | 'cancelled'
  /** Stopped by an error. `failure` says what. */
  | 'failed';

export interface JobFailure {
  readonly code:
    | 'unsupported-configuration'
    | 'evaluate-failed'
    | 'render-failed'
    | 'encode-failed'
    | 'mux-failed'
    | 'verification-failed'
    | 'io-failed'
    | 'internal';
  readonly message: string;
  /** Frame index the failure occurred at, when it is frame-scoped. */
  readonly frame?: number;
}

/**
 * What produced the job.
 *
 * Recorded so the verification report can say which renderer produced the pixels — a report that
 * compares GPU output against a CPU reference is only meaningful if it names both.
 */
export interface JobProvenance {
  readonly renderer: string;
  readonly encoder: string;
  readonly documentSignature: string;
}

export interface ExportSettings {
  readonly kind: ExportKind;
  readonly format: ExportFormat;
  readonly compositionId: string;
  /** Output scale relative to the composition size. 1 = native. */
  readonly scale: number;
  /** Still: which frame. Sequence/video: first frame of the range. */
  readonly startFrame: number;
  /** Sequence/video: how many frames. Ignored for stills. */
  readonly frameCount: number;
  /** Video only. Which codecs a container takes is `CONTAINER_CODECS` (R7.1). */
  readonly videoCodec?: 'vp8' | 'vp9' | 'av1' | 'h264';
  /** Video only. `null` means video-only — a deliberate choice, not a missing track. */
  readonly audioCodec?: 'opus' | 'aac' | null;
  readonly videoBitrate?: number;
  readonly audioBitrate?: number;
  /** JPEG quality, 0..1. */
  readonly quality?: number;
  /** Tiled rendering: tile edge in pixels. `null`/absent means a single frame. */
  readonly tileSize?: number | null;
  /**
   * Sequence only (R7.4): one ZIP archive, or one file per frame. Absent means `'files'`, which is
   * what every job persisted before R7 did.
   */
  readonly packaging?: 'files' | 'zip';
}

/** Units of work completed. The only thing progress is allowed to be computed from. */
export interface JobProgress {
  readonly completedUnits: number;
  readonly totalUnits: number;
  /** `completedUnits / totalUnits`. Exactly 0 when nothing has completed. */
  readonly fraction: number;
}

export interface ExportArtifact {
  readonly fileName: string;
  readonly mimeType: string;
  readonly byteLength: number;
  /** Blake-style short digest of the output, so two runs can be compared for identity. */
  readonly digest: string;
}

export interface ExportJob {
  readonly id: string;
  readonly settings: ExportSettings;
  readonly state: JobState;
  readonly progress: JobProgress;
  readonly createdAt: number;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
  readonly failure: JobFailure | null;
  readonly artifacts: readonly ExportArtifact[];
  readonly provenance: JobProvenance | null;
  /**
   * Layers the evaluator skipped, aggregated across frames.
   *
   * Part of the job rather than a log line because "this export is missing a layer" is something
   * the operator must be told at the end, not something buried in a console.
   */
  readonly skippedLayers: readonly { readonly layerId: string; readonly reason: string; readonly frames: number }[];
  /** Wall-clock duration of the run, once finished. For the report, never for progress. */
  readonly elapsedMs: number | null;
}

/**
 * Units of work for a job.
 *
 * Exported because the scheduler and the tests must agree on the total *before* work starts — a
 * total computed at the end could be fitted to whatever happened and would hide a stall.
 */
export function totalUnitsFor(settings: ExportSettings): number {
  switch (settings.kind) {
    case 'still':
      return 2; // render, encode
    case 'sequence':
      // render + encode per frame; a ZIP adds one unit for its directory and read-back check.
      return Math.max(1, settings.frameCount) * 2 + (settings.packaging === 'zip' ? 1 : 0);
    case 'video':
      // render + encode per frame, plus one finalise unit for flushing the encoder and muxer.
      return Math.max(1, settings.frameCount) * 2 + 1;
    default:
      return 1;
  }
}

/** Build the initial `queued` job. Deterministic id so a queue can be persisted and compared. */
export function createExportJob(id: string, settings: ExportSettings, now: number): ExportJob {
  const totalUnits = totalUnitsFor(settings);
  return {
    id,
    settings,
    state: 'queued',
    progress: { completedUnits: 0, totalUnits, fraction: 0 },
    createdAt: now,
    startedAt: null,
    finishedAt: null,
    failure: null,
    artifacts: [],
    provenance: null,
    skippedLayers: [],
    elapsedMs: null,
  };
}

export type JobEvent =
  | { readonly type: 'started'; readonly at: number }
  | { readonly type: 'progress'; readonly completedUnits: number }
  | { readonly type: 'skipped'; readonly layerId: string; readonly reason: string; readonly frameCount: number }
  | { readonly type: 'artifact'; readonly artifact: ExportArtifact }
  | { readonly type: 'provenance'; readonly provenance: JobProvenance }
  | { readonly type: 'succeeded'; readonly at: number }
  | { readonly type: 'failed'; readonly failure: JobFailure; readonly at: number }
  | { readonly type: 'cancelled'; readonly at: number };

/**
 * Apply an event, returning a new job.
 *
 * A pure reducer rather than mutation: the queue UI renders from a snapshot, and mutating in place
 * would mean the UI could render a half-applied transition after an exception. It also makes every
 * transition assertable in a unit test without a scheduler, a clock, or a browser.
 *
 * Illegal transitions are refused by returning the job unchanged, deliberately rather than
 * throwing: a cancelled job that is still receiving a late progress event from an in-flight frame
 * must not crash the queue. It must simply stop changing.
 */
export function reduceJob(job: ExportJob, event: JobEvent): ExportJob {
  const isTerminal = job.state === 'succeeded' || job.state === 'cancelled' || job.state === 'failed';

  switch (event.type) {
    case 'started':
      if (job.state !== 'queued') return job;
      return { ...job, state: 'running', startedAt: event.at };

    case 'progress': {
      if (isTerminal) return job;
      const completed = Math.max(job.progress.completedUnits, Math.min(event.completedUnits, job.progress.totalUnits));
      return {
        ...job,
        progress: {
          completedUnits: completed,
          totalUnits: job.progress.totalUnits,
          fraction: job.progress.totalUnits === 0 ? 1 : completed / job.progress.totalUnits,
        },
      };
    }

    case 'skipped': {
      if (isTerminal) return job;
      const existing = job.skippedLayers.find((s) => s.layerId === event.layerId && s.reason === event.reason);
      if (!existing) {
        return { ...job, skippedLayers: [...job.skippedLayers, { layerId: event.layerId, reason: event.reason, frames: event.frameCount }] };
      }
      return {
        ...job,
        skippedLayers: job.skippedLayers.map((s) =>
          s === existing ? { ...s, frames: s.frames + event.frameCount } : s,
        ),
      };
    }

    case 'artifact':
      if (isTerminal) return job;
      return { ...job, artifacts: [...job.artifacts, event.artifact] };

    case 'provenance':
      return { ...job, provenance: event.provenance };

    case 'succeeded': {
      if (isTerminal) return job;
      return {
        ...job,
        state: 'succeeded',
        finishedAt: event.at,
        elapsedMs: job.startedAt === null ? null : event.at - job.startedAt,
        // Completion means every unit was done. Anything else would be a claim we cannot support.
        progress: { completedUnits: job.progress.totalUnits, totalUnits: job.progress.totalUnits, fraction: 1 },
      };
    }

    case 'failed': {
      if (isTerminal) return job;
      return {
        ...job,
        state: 'failed',
        failure: event.failure,
        finishedAt: event.at,
        elapsedMs: job.startedAt === null ? null : event.at - job.startedAt,
      };
    }

    case 'cancelled': {
      if (isTerminal) return job;
      return {
        ...job,
        state: 'cancelled',
        finishedAt: event.at,
        elapsedMs: job.startedAt === null ? null : event.at - job.startedAt,
      };
    }

    default:
      return job;
  }
}
