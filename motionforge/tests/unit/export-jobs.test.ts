/**
 * Job model, queue scheduling, and persistence.
 *
 * These are pure-data tests: no browser, no clock, no GPU. They exist because the queue's promises
 * to the operator — "progress only moves when work completes", "cancel actually stops it", "an
 * abandoned job is not a failed job" — are properties of this layer alone, and are easy to break
 * with a well-meaning refactor.
 */
import { describe, expect, it } from 'vitest';
import {
  createExportJob,
  reduceJob,
  totalUnitsFor,
  type ExportJob,
  type ExportSettings,
} from '@mf/export';
import { RenderQueue, type JobRunner } from '@mf/export';
import { loadQueue, saveQueue, QUEUE_STORAGE_KEY, type QueueStorage } from '@mf/export';

const settings = (overrides: Partial<ExportSettings> = {}): ExportSettings => ({
  kind: 'video',
  format: 'webm',
  compositionId: 'comp-1',
  scale: 1,
  startFrame: 0,
  frameCount: 60,
  videoCodec: 'vp9',
  audioCodec: null,
  ...overrides,
});

function memoryStorage(): QueueStorage & { readonly data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

describe('totalUnitsFor', () => {
  it('counts render and encode per frame for a sequence', () => {
    expect(totalUnitsFor(settings({ kind: 'sequence', frameCount: 30 }))).toBe(60);
  });

  it('counts a finalise unit for video, because the muxer still has to flush', () => {
    // render + encode per frame, plus 1 to finish the encoder and close the container.
    expect(totalUnitsFor(settings({ kind: 'video', frameCount: 30 }))).toBe(61);
  });

  it('counts a still as render + encode', () => {
    expect(totalUnitsFor(settings({ kind: 'still', format: 'png', frameCount: 1 }))).toBe(2);
  });

  it('never returns a total of zero, so a fraction is always defined', () => {
    expect(totalUnitsFor(settings({ kind: 'sequence', frameCount: 0 }))).toBeGreaterThan(0);
  });
});

describe('reduceJob', () => {
  it('starts at exactly zero and stays at zero until work completes', () => {
    const job = createExportJob('j1', settings(), 1000);
    expect(job.progress.fraction).toBe(0);
    expect(job.progress.completedUnits).toBe(0);
    const started = reduceJob(job, { type: 'started', at: 2000 });
    expect(started.progress.fraction).toBe(0);
    expect(started.state).toBe('running');
  });

  it('derives the fraction only from completed units', () => {
    const job = reduceJob(createExportJob('j1', settings({ frameCount: 10 }), 0), { type: 'started', at: 1 });
    // 10 frames → 21 units. 7 done is exactly a third.
    const at7 = reduceJob(job, { type: 'progress', completedUnits: 7 });
    expect(at7.progress.fraction).toBeCloseTo(7 / 21, 10);
  });

  it('refuses to move progress backwards', () => {
    let job = reduceJob(createExportJob('j1', settings(), 0), { type: 'started', at: 1 });
    job = reduceJob(job, { type: 'progress', completedUnits: 20 });
    job = reduceJob(job, { type: 'progress', completedUnits: 3 });
    expect(job.progress.completedUnits).toBe(20);
  });

  it('clamps progress to the total rather than reporting more than 100%', () => {
    let job = reduceJob(createExportJob('j1', settings(), 0), { type: 'started', at: 1 });
    job = reduceJob(job, { type: 'progress', completedUnits: 9999 });
    expect(job.progress.fraction).toBe(1);
    expect(job.progress.completedUnits).toBe(job.progress.totalUnits);
  });

  it('marks success with a complete progress value, not a rounded one', () => {
    let job = reduceJob(createExportJob('j1', settings(), 0), { type: 'started', at: 10 });
    job = reduceJob(job, { type: 'succeeded', at: 60 });
    expect(job.state).toBe('succeeded');
    expect(job.progress.completedUnits).toBe(job.progress.totalUnits);
    expect(job.elapsedMs).toBe(50);
  });

  it('aggregates repeated skipped-layer reports instead of duplicating them', () => {
    let job = reduceJob(createExportJob('j1', settings(), 0), { type: 'started', at: 1 });
    job = reduceJob(job, { type: 'skipped', layerId: 'L1', reason: 'font unavailable', frameCount: 1 });
    job = reduceJob(job, { type: 'skipped', layerId: 'L1', reason: 'font unavailable', frameCount: 1 });
    job = reduceJob(job, { type: 'skipped', layerId: 'L1', reason: 'font unavailable', frameCount: 1 });
    expect(job.skippedLayers).toHaveLength(1);
    expect(job.skippedLayers[0]!.frames).toBe(3);
  });

  it('keeps distinct skip reasons apart', () => {
    let job = reduceJob(createExportJob('j1', settings(), 0), { type: 'started', at: 1 });
    job = reduceJob(job, { type: 'skipped', layerId: 'L1', reason: 'font unavailable', frameCount: 1 });
    job = reduceJob(job, { type: 'skipped', layerId: 'L1', reason: 'image missing', frameCount: 1 });
    expect(job.skippedLayers).toHaveLength(2);
  });

  it('ignores events after a terminal state, so a late frame cannot un-cancel a job', () => {
    let job = reduceJob(createExportJob('j1', settings(), 0), { type: 'started', at: 1 });
    job = reduceJob(job, { type: 'cancelled', at: 5 });
    const after = reduceJob(job, { type: 'progress', completedUnits: 10 });
    expect(after).toBe(job);
    expect(after.state).toBe('cancelled');
  });

  it('does not start a job that is not queued', () => {
    const job: ExportJob = { ...createExportJob('j1', settings(), 0), state: 'cancelled' };
    expect(reduceJob(job, { type: 'started', at: 1 }).state).toBe('cancelled');
  });
});

describe('RenderQueue', () => {
  it('runs jobs one at a time and reports progress from the runner only', async () => {
    const order: string[] = [];
    const snapshots: number[] = [];

    const runner: JobRunner = async (job, context) => {
      order.push(`start:${job.id}`);
      context.reportProgress(1);
      await new Promise((r) => setTimeout(r, 5));
      context.reportProgress(2);
      order.push(`end:${job.id}`);
      return { ok: true };
    };

    const queue = new RenderQueue({
      runner,
      onChange: (snap) => snapshots.push(snap.jobs.filter((j) => j.state === 'running').length),
    });

    const a = queue.enqueue(createExportJob('a', settings({ frameCount: 1 }), 0));
    const b = queue.enqueue(createExportJob('b', settings({ frameCount: 1 }), 0));
    const [ra, rb] = await Promise.all([a, b]);

    expect(ra.state).toBe('succeeded');
    expect(rb.state).toBe('succeeded');
    // Strict serialisation: b never starts before a ends.
    expect(order).toEqual(['start:a', 'end:a', 'start:b', 'end:b']);
    // The queue never reported two running jobs at once.
    expect(Math.max(...snapshots)).toBe(1);
  });

  it('cancels a running job and does not mark it succeeded', async () => {
    const runner: JobRunner = async (_job, context) => {
      // A runner that loops until it notices the signal.
      for (let i = 0; i < 100; i += 1) {
        if (context.signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
        context.reportProgress(i);
        await new Promise((r) => setTimeout(r, 1));
      }
      return { ok: true };
    };

    const queue = new RenderQueue({ runner });
    const promise = queue.enqueue(createExportJob('c', settings({ frameCount: 100 }), 0));
    await new Promise((r) => setTimeout(r, 10));
    expect(queue.cancel('c')).toBe(true);
    const job = await promise;
    expect(job.state).toBe('cancelled');
    expect(job.state).not.toBe('succeeded');
  });

  it('cancels a queued job before it ever runs', async () => {
    const started: string[] = [];
    const runner: JobRunner = async (job) => {
      started.push(job.id);
      return { ok: true };
    };
    const queue = new RenderQueue({ runner });
    const first = queue.enqueue(createExportJob('1', settings(), 0));
    const second = queue.enqueue(createExportJob('2', settings(), 0));
    await new Promise((r) => setTimeout(r, 0));
    queue.cancel('2');
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1.state).toBe('succeeded');
    expect(r2.state).toBe('cancelled');
    expect(started).toEqual(['1']);
  });

  it('settles a job whose runner throws, so the queue cannot wedge', async () => {
    const runner: JobRunner = () => Promise.reject(new Error('kaboom'));
    const queue = new RenderQueue({ runner });
    const job = await queue.enqueue(createExportJob('x', settings(), 0));
    expect(job.state).toBe('failed');
    expect(job.failure?.code).toBe('internal');
    expect(job.failure?.message).toContain('kaboom');
  });

  it('records a returned failure with its code and frame', async () => {
    const runner: JobRunner = async () => ({ ok: false, failure: { code: 'encode-failed', message: 'encoder died', frame: 7 } });
    const queue = new RenderQueue({ runner });
    const job = await queue.enqueue(createExportJob('x', settings(), 0));
    expect(job.state).toBe('failed');
    expect(job.failure).toMatchObject({ code: 'encode-failed', frame: 7 });
  });

  it('keeps draining after a failed job', async () => {
    let calls = 0;
    const runner: JobRunner = async () => {
      calls += 1;
      return calls === 1 ? { ok: false, failure: { code: 'render-failed', message: 'nope' } } : { ok: true };
    };
    const queue = new RenderQueue({ runner });
    const first = queue.enqueue(createExportJob('1', settings(), 0));
    const second = queue.enqueue(createExportJob('2', settings(), 0));
    const [a, b] = await Promise.all([first, second]);
    expect(a.state).toBe('failed');
    expect(b.state).toBe('succeeded');
  });

  it('reconciles a job left running by a dead page as cancelled, not failed', () => {
    // The distinction matters: nothing failed, the tab was closed. Reporting "failed" sends the
    // operator looking for a bug that does not exist.
    const abandoned: ExportJob = { ...createExportJob('a', settings(), 0), state: 'running', startedAt: 100 };
    const [reconciled] = RenderQueue.reconcileAbandoned([abandoned], 5000);
    expect(reconciled!.state).toBe('cancelled');
    expect(reconciled!.failure).toBeNull();
  });

  it('leaves completed jobs alone when reconciling', () => {
    const done: ExportJob = { ...createExportJob('d', settings(), 0), state: 'succeeded' };
    const [reconciled] = RenderQueue.reconcileAbandoned([done], 5000);
    expect(reconciled!.state).toBe('succeeded');
  });
});

describe('queue persistence', () => {
  it('round-trips jobs', () => {
    const storage = memoryStorage();
    const jobs = [
      createExportJob('a', settings(), 10),
      { ...createExportJob('b', settings(), 20), state: 'succeeded' as const },
    ];
    saveQueue(storage, 'run-1', jobs, 30);
    const loaded = loadQueue(storage);
    expect(loaded.ok).toBe(true);
    expect(loaded.jobs.map((j) => j.id)).toEqual(['a', 'b']);
    expect(loaded.jobs[1]!.state).toBe('succeeded');
    if (loaded.ok) expect(loaded.runId).toBe('run-1');
  });

  it('returns an empty queue for an unknown version rather than a half-restored one', () => {
    const storage = memoryStorage();
    storage.setItem(QUEUE_STORAGE_KEY, JSON.stringify({ version: 99, jobs: [{}], runId: 'r' }));
    const loaded = loadQueue(storage);
    expect(loaded.ok).toBe(false);
    expect(loaded.jobs).toHaveLength(0);
    if (!loaded.ok) expect(loaded.reason).toContain('version 99');
  });

  it('drops malformed job records without discarding the valid ones', () => {
    const storage = memoryStorage();
    const good = createExportJob('good', settings(), 0);
    storage.setItem(QUEUE_STORAGE_KEY, JSON.stringify({ version: 1, runId: 'r', jobs: [good, { id: 'bad' }] }));
    const loaded = loadQueue(storage);
    expect(loaded.ok).toBe(true);
    expect(loaded.jobs.map((j) => j.id)).toEqual(['good']);
  });

  it('survives corrupt JSON', () => {
    const storage = memoryStorage();
    storage.setItem(QUEUE_STORAGE_KEY, '{not json');
    const loaded = loadQueue(storage);
    expect(loaded.ok).toBe(false);
    expect(loaded.jobs).toHaveLength(0);
  });

  it('does not throw when the store rejects a write', () => {
    const storage: QueueStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => undefined,
    };
    // History is a convenience; a full store must not take an export down with it.
    expect(() => saveQueue(storage, 'r', [createExportJob('a', settings(), 0)], 1)).not.toThrow();
  });

  it('caps history so a long session cannot fill the store', () => {
    const storage = memoryStorage();
    const jobs = Array.from({ length: 50 }, (_, i) => createExportJob(`j${String(i)}`, settings(), i));
    saveQueue(storage, 'r', jobs, 100);
    const loaded = loadQueue(storage);
    expect(loaded.jobs.length).toBeLessThanOrEqual(20);
    // The most recent survive; the oldest are dropped.
    expect(loaded.jobs[loaded.jobs.length - 1]!.id).toBe('j49');
  });

  /**
   * Restoring a previous session's queue.
   *
   * These three cases exist because the alternative behaviours all look reasonable and are all
   * wrong: re-running a restored job exports something the operator did not ask for, marking it
   * running shows a bar that can never move, and dropping it silently loses the record of what
   * happened before the page closed.
   */
  it('adopts terminal jobs from a previous session and refuses to resurrect a runnable one', async () => {
    let ran = 0;
    const runner: JobRunner = async () => { ran += 1; return { ok: true }; };
    const queue = new RenderQueue({ runner });

    const finished = { ...createExportJob('done', settings(), 0), state: 'succeeded' as const };
    const abandoned = RenderQueue.reconcileAbandoned([{ ...createExportJob('lost', settings(), 0), state: 'running' as const }], 50);
    const stillQueued = createExportJob('queued', settings(), 0);

    const adopted = queue.seed([finished, ...abandoned, stillQueued]);
    expect(adopted).toEqual(['done', 'lost']);
    expect(queue.snapshot().jobs.map((j) => j.id).sort()).toEqual(['done', 'lost']);

    // Nothing ran: adopting history must not start work.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(ran).toBe(0);
    expect(queue.snapshot().jobs.find((j) => j.id === 'lost')!.state).toBe('cancelled');
  });

  it('does not adopt the same job twice', () => {
    const queue = new RenderQueue({ runner: async () => ({ ok: true }) });
    const job = { ...createExportJob('a', settings(), 0), state: 'succeeded' as const };
    expect(queue.seed([job])).toEqual(['a']);
    expect(queue.seed([job])).toEqual([]);
    expect(queue.snapshot().jobs).toHaveLength(1);
  });

  it('removes a terminal job but refuses to remove a running one', async () => {
    const queue = new RenderQueue({
      runner: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { ok: true };
      },
    });
    const finished = { ...createExportJob('old', settings(), 0), state: 'cancelled' as const };
    queue.seed([finished]);
    expect(queue.remove('old')).toBe(true);
    expect(queue.snapshot().jobs).toHaveLength(0);
    // Removing something that is not there is not an error, it is a no-op.
    expect(queue.remove('old')).toBe(false);

    const running = queue.enqueue(createExportJob('live', settings({ frameCount: 1 }), 0));
    await new Promise((resolve) => setTimeout(resolve, 5));
    // Refused: splicing a running entry out would leave its runner writing into nobody.
    expect(queue.remove('live')).toBe(false);
    expect(queue.snapshot().jobs.some((j) => j.id === 'live')).toBe(true);
    await running;
  });
});

it('a delivery sink failure fails the export rather than reporting a lost file as success', async () => {
  const queue = new RenderQueue({
    runner: async (_job, context) => {
      context.deliverFile({fileName:'frame.png',mimeType:'image/png',bytes:new Uint8Array(1)});
      return {ok:true};
    },
    onFile: () => { throw new Error('Export retention budget exceeded. Save and clear finished jobs.'); },
  });
  const result = await queue.enqueue(createExportJob('sink-failure', settings({kind:'still',format:'png',frameCount:1}),0));
  expect(result.state).toBe('failed');
  expect(result.failure?.code).toBe('io-failed');
  expect(result.failure?.message).toContain('retention budget');
});
