/**
 * R7.4 / R7.6 — an image sequence exported as one ZIP through the job runner and the render queue:
 * in memory under the limit, streamed to a destination, verified by reading the archive back, and
 * refused with a sentence when memory would run out.
 */
import { describe, expect, it } from 'vitest';
import {
  RenderQueue,
  createExportJob,
  createJobRunner,
  crc32,
  readZip,
  totalUnitsFor,
  zipArchiveName,
  zipSourceFromBytes,
  type ExportFileStream,
  type ExportJob,
  type ExportSettings,
  type FrameSource,
  type RenderedFrame,
  type RunContext,
} from '@mf/export';

/** "PNG" bytes that differ per frame and are `size` long. */
const fakePng = (frame: number, size: number) => Uint8Array.from({ length: size }, (_, i) => (frame * 13 + i) & 0xff);

function source(frames: number, startFrame = 0): FrameSource & { rendered: number } {
  const state = {
    rendered: 0,
    frameCount: frames,
    width: 4,
    height: 4,
    fps: 30,
    renderFrame: (index: number) => {
      state.rendered += 1;
      return Promise.resolve({ index, compositionFrame: startFrame + index, timeSeconds: 0, image: { width: 4, height: 4, data: new Uint8ClampedArray(64).fill(startFrame + index) }, skipped: [] } as RenderedFrame);
    },
    evaluateFrame: () => Promise.resolve({ frame: { nodes: [] } } as unknown as Awaited<ReturnType<FrameSource['evaluateFrame']>>),
    dispose: () => undefined,
  };
  return state;
}

function settings(frames: number, startFrame = 0): ExportSettings {
  return { kind: 'sequence', format: 'png', packaging: 'zip', compositionId: 'comp-1', scale: 1, startFrame, frameCount: frames };
}

function harness(options: { frames: number; startFrame?: number; pngSize?: number; memoryLimitBytes?: number; stream?: ExportFileStream | null }) {
  const files: { fileName: string; mimeType: string; bytes: Uint8Array }[] = [];
  const artifacts: { fileName: string; byteLength: number; digest: string }[] = [];
  const notes: string[] = [];
  const progress: number[] = [];
  const src = source(options.frames, options.startFrame ?? 0);
  const runner = createJobRunner({
    createSource: () => Promise.resolve(src),
    imageEncoder: { encode: (image) => Promise.resolve(fakePng(image.data[0]!, options.pngSize ?? 200)) },
    ...(options.memoryLimitBytes === undefined ? {} : { memoryLimitBytes: options.memoryLimitBytes }),
  });
  const context: RunContext = {
    signal: new AbortController().signal,
    reportProgress: (n) => { progress.push(n); },
    noteSkipped: (_layer, reason) => { notes.push(reason); },
    addArtifact: (artifact) => { artifacts.push(artifact); },
    deliverFile: (file) => { files.push(file); },
    setProvenance: () => undefined,
    ...(options.stream === undefined ? {} : { openStream: () => Promise.resolve(options.stream ?? null) }),
  };
  const job = { id: 'job', settings: settings(options.frames, options.startFrame ?? 0) } as unknown as ExportJob;
  return { run: () => runner(job, context), files, artifacts, notes, progress, src };
}

/** A destination that keeps what it is given, like a file on disk, and can be read back. */
function memoryStream(options: { failAfterBytes?: number; corrupt?: boolean; readable?: boolean } = {}) {
  const parts: Uint8Array[] = [];
  const state = { closed: false, aborted: null as string | null, written: 0, peakChunk: 0 };
  const whole = () => {
    const out = new Uint8Array(state.written);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    if (options.corrupt) out[60] = out[60]! ^ 0xff; // inside the first entry's data
    return out;
  };
  const stream: ExportFileStream = {
    destination: 'test-disk/out.zip',
    write: (bytes) => {
      if (options.failAfterBytes !== undefined && state.written + bytes.length > options.failAfterBytes) return Promise.reject(new DOMException('The disk is full.', 'QuotaExceededError'));
      parts.push(bytes.slice());
      state.written += bytes.length;
      state.peakChunk = Math.max(state.peakChunk, bytes.length);
      return Promise.resolve();
    },
    close: () => { state.closed = true; return Promise.resolve(); },
    abort: (reason) => { state.aborted = reason; return Promise.resolve(); },
    ...(options.readable === false ? {} : { readBack: () => Promise.resolve(new Blob([whole()])) }),
  };
  return { stream, state, whole };
}

describe('sequence → ZIP (in memory)', () => {
  it('delivers one verified archive named for the range, with one entry per frame named by composition frame', async () => {
    const h = harness({ frames: 12, startFrame: 120 });
    expect(await h.run()).toEqual({ ok: true });
    expect(h.files).toHaveLength(1);
    expect(h.files[0]!.fileName).toBe('sequence-comp-1-0120-0131.zip');
    expect(h.files[0]!.mimeType).toBe('application/zip');
    const read = await readZip(zipSourceFromBytes(h.files[0]!.bytes));
    expect(read.ok, read.error ?? '').toBe(true);
    expect(read.entries.map((e) => e.name)).toEqual(Array.from({ length: 12 }, (_, i) => `sequence-comp-1-${String(120 + i).padStart(4, '0')}.png`));
    expect(read.entries.map((e) => e.crc)).toEqual(Array.from({ length: 12 }, (_, i) => crc32(fakePng(120 + i, 200))));
    expect(h.artifacts).toEqual([{ fileName: 'sequence-comp-1-0120-0131.zip', mimeType: 'application/zip', byteLength: h.files[0]!.bytes.length, digest: expect.stringMatching(/^[0-9a-f]{8}$/) as unknown as string }]);
    // render + encode per frame, plus the read-back unit.
    expect(h.progress.at(-1)).toBe(totalUnitsFor(settings(12)));
    expect(totalUnitsFor(settings(12))).toBe(25);
  });

  it('the digest is the digest of the archive bytes', async () => {
    const { digest } = await import('@mf/export');
    const h = harness({ frames: 3 });
    await h.run();
    expect(h.artifacts[0]!.digest).toBe(digest(h.files[0]!.bytes));
  });

  it('stops when the archive would pass the in-memory limit, says how far it got and what to do, and delivers nothing', async () => {
    const h = harness({ frames: 50, pngSize: 1000, memoryLimitBytes: 10_000 });
    const outcome = await h.run();
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? null : outcome.failure.code).toBe('io-failed');
    expect(outcome.ok ? '' : outcome.failure.message).toBe(
      'the ZIP passed the 0 MiB this tab can hold in memory after 9 of 50 frames. Choose “Save to disk” where this browser offers it, or export a shorter range or a smaller size.',
    );
    expect(h.files).toHaveLength(0);
    // It stopped rendering when the limit was hit rather than finishing the range first.
    expect(h.src.rendered).toBe(10);
  });
});

describe('sequence → ZIP (streamed)', () => {
  it('writes every entry to the destination as it goes, closes it, reads it back, and keeps nothing in memory', async () => {
    const disk = memoryStream();
    const h = harness({ frames: 30, pngSize: 5000, memoryLimitBytes: 10_000, stream: disk.stream });
    expect(await h.run()).toEqual({ ok: true });
    expect(disk.state.closed).toBe(true);
    expect(disk.state.aborted).toBeNull();
    // Nothing handed to the in-memory store: the file is at its destination.
    expect(h.files).toHaveLength(0);
    // The largest single write is one frame, not the archive — and the archive is far over the memory limit.
    expect(disk.state.peakChunk).toBe(5000);
    expect(disk.state.written).toBeGreaterThan(150_000);
    const read = await readZip(zipSourceFromBytes(disk.whole()));
    expect(read.ok, read.error ?? '').toBe(true);
    expect(read.entries).toHaveLength(30);
    expect(h.artifacts[0]!.byteLength).toBe(disk.state.written);
  });

  it('fails verification when what reached the destination does not read back', async () => {
    const disk = memoryStream({ corrupt: true });
    const h = harness({ frames: 4, stream: disk.stream });
    const outcome = await h.run();
    expect(outcome.ok ? null : outcome.failure.code).toBe('verification-failed');
    expect(outcome.ok ? '' : outcome.failure.message).toMatch(/^the ZIP did not read back: "sequence-comp-1-0000.png": CRC-32 is/);
  });

  it('fails verification when the destination reads back with entries missing', async () => {
    const { buildZip } = await import('@mf/export');
    const disk = memoryStream();
    const short = await buildZip([{ name: 'sequence-comp-1-0000.png', data: fakePng(0, 200) }]);
    const h = harness({ frames: 4, stream: { ...disk.stream, readBack: () => Promise.resolve(new Blob([short])) } });
    const outcome = await h.run();
    expect(outcome.ok ? null : outcome.failure.code).toBe('verification-failed');
    expect(outcome.ok ? '' : outcome.failure.message).toBe('the ZIP holds 1 entries for a 4-frame sequence');
  });

  it('a destination that cannot be read back is said so, not reported as re-read', async () => {
    const disk = memoryStream({ readable: false });
    const h = harness({ frames: 3, stream: disk.stream });
    expect(await h.run()).toEqual({ ok: true });
    expect(h.notes).toEqual(['the archive was written to test-disk/out.zip, which this browser cannot read back, so its entries were CRC-checked as they were written but not re-read']);
  });

  it('a write failure (disk full) aborts the destination and fails the job as io-failed with the reason', async () => {
    const disk = memoryStream({ failAfterBytes: 1000 });
    const h = harness({ frames: 20, stream: disk.stream });
    const outcome = await h.run();
    expect(outcome.ok ? null : outcome.failure.code).toBe('io-failed');
    expect(outcome.ok ? '' : outcome.failure.message).toBe('writing the ZIP to test-disk/out.zip failed: The disk is full.');
    expect(disk.state.aborted).toBe('writing the ZIP to test-disk/out.zip failed: The disk is full.');
    expect(disk.state.closed).toBe(false);
  });

  it('cancelling through the queue aborts the destination and leaves no file', async () => {
    const disk = memoryStream();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const runner = createJobRunner({
      createSource: () => Promise.resolve({
        ...source(100),
        renderFrame: async (index: number) => {
          if (index === 3) await gate;
          return { index, compositionFrame: index, timeSeconds: 0, image: { width: 4, height: 4, data: new Uint8ClampedArray(64) }, skipped: [] } as RenderedFrame;
        },
      }),
      imageEncoder: { encode: () => Promise.resolve(new Uint8Array(10)) },
    });
    const queue = new RenderQueue({ runner, openStream: () => Promise.resolve(disk.stream) });
    const job = createExportJob('j1', settings(100), 0);
    const finished = queue.enqueue(job);
    await new Promise((resolve) => setTimeout(resolve, 10));
    queue.cancel('j1');
    release();
    expect((await finished).state).toBe('cancelled');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(disk.state.closed).toBe(false);
    expect(disk.state.aborted).toMatch(/cancel/i);
  });
});

describe('zipArchiveName', () => {
  it('pads both ends to the same width (four digits, or wider for long ranges) so names sort', () => {
    expect(zipArchiveName('c', 0, 300)).toBe('sequence-c-0000-0299.zip');
    expect(zipArchiveName('c', 9990, 20)).toBe('sequence-c-09990-10009.zip');
  });
});
