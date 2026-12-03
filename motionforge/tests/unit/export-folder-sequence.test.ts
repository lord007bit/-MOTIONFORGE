/**
 * R7.6 completed: a sequence exported as **separate files** goes straight to a folder the user
 * picked, one file per frame as each is verified, instead of being held in the tab's memory until
 * saved. Before this, only the ZIP packaging could stream; separate files were retained in memory
 * (under the 128 MiB budget) until the user pressed Save.
 */
import { describe, expect, it } from 'vitest';
import {
  createJobRunner,
  type ExportFileStream,
  type ExportJob,
  type ExportSettings,
  type FrameSource,
  type RenderedFrame,
  type RunContext,
} from '@mf/export';

const fakePng = (frame: number) => Uint8Array.from({ length: 64 }, (_, i) => (frame * 7 + i) & 0xff);

function source(frames: number, startFrame: number): FrameSource {
  return {
    frameCount: frames,
    width: 4,
    height: 4,
    fps: 30,
    renderFrame: (index: number) =>
      Promise.resolve({ index, compositionFrame: startFrame + index, timeSeconds: 0, image: { width: 4, height: 4, data: new Uint8ClampedArray(64).fill(startFrame + index) }, skipped: [] } as RenderedFrame),
    evaluateFrame: () => Promise.resolve({ frame: { nodes: [] } } as unknown as Awaited<ReturnType<FrameSource['evaluateFrame']>>),
    dispose: () => undefined,
  };
}

/** A folder on a fake disk: every opened file is kept by name and can be read back. */
function fakeFolder(options: { failOn?: string; corruptOn?: string; readable?: boolean; refuseOpen?: boolean } = {}) {
  const files = new Map<string, Uint8Array>();
  const opened: string[] = [];
  const aborted: string[] = [];
  const open = (file: { fileName: string; mimeType: string }): Promise<ExportFileStream> => {
    if (options.refuseOpen) return Promise.reject(new Error('the folder is read-only'));
    opened.push(file.fileName);
    const parts: Uint8Array[] = [];
    let closed = false;
    const stream: ExportFileStream = {
      destination: '“renders”',
      write: (bytes) => {
        if (file.fileName === options.failOn) return Promise.reject(new DOMException('The disk is full.', 'QuotaExceededError'));
        parts.push(bytes.slice());
        return Promise.resolve();
      },
      close: () => {
        closed = true;
        const whole = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) { whole.set(p, at); at += p.length; }
        if (file.fileName === options.corruptOn) whole[5] = whole[5]! ^ 0xff;
        files.set(file.fileName, whole);
        return Promise.resolve();
      },
      abort: () => { aborted.push(file.fileName); return Promise.resolve(); },
      ...(options.readable === false
        ? {}
        : { readBack: () => (closed ? Promise.resolve(new Blob([files.get(file.fileName)!])) : Promise.reject(new Error('not closed'))) }),
    };
    return Promise.resolve(stream);
  };
  return { files, opened, aborted, open };
}

function harness(frames: number, startFrame: number, openStream?: RunContext['openStream']) {
  const delivered: string[] = [];
  const artifacts: string[] = [];
  const notes: string[] = [];
  const runner = createJobRunner({
    createSource: () => Promise.resolve(source(frames, startFrame)),
    imageEncoder: { encode: (image) => Promise.resolve(fakePng(image.data[0]!)) },
  });
  const settings: ExportSettings = { kind: 'sequence', format: 'png', packaging: 'files', compositionId: 'comp-1', scale: 1, startFrame, frameCount: frames };
  const context: RunContext = {
    signal: new AbortController().signal,
    reportProgress: () => undefined,
    noteSkipped: (_l, reason) => { notes.push(reason); },
    addArtifact: (a) => { artifacts.push(a.fileName); },
    deliverFile: (f) => { delivered.push(f.fileName); },
    setProvenance: () => undefined,
    ...(openStream ? { openStream } : {}),
  };
  return { run: () => runner({ id: 'job', settings } as unknown as ExportJob, context), delivered, artifacts, notes };
}

describe('separate-file sequence → a picked folder (R7.6)', () => {
  it('writes every frame into the folder as it is made, named by composition frame, and holds none in memory', async () => {
    const folder = fakeFolder();
    const h = harness(4, 120, folder.open);
    const outcome = await h.run();
    expect(outcome.ok).toBe(true);
    const names = ['sequence-comp-1-0120.png', 'sequence-comp-1-0121.png', 'sequence-comp-1-0122.png', 'sequence-comp-1-0123.png'];
    expect(folder.opened).toEqual(names);
    expect([...folder.files.keys()]).toEqual(names);
    expect(folder.files.get('sequence-comp-1-0121.png')).toEqual(fakePng(121));
    expect(h.delivered).toEqual([]); // nothing handed to the in-memory store
    expect(h.artifacts).toEqual(names); // the queue still lists what was made
  });

  it('a write failure stops the job as io-failed, naming the file and the folder, and aborts that file', async () => {
    const folder = fakeFolder({ failOn: 'sequence-comp-1-0002.png' });
    const h = harness(5, 0, folder.open);
    const outcome = await h.run();
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.code).toBe('io-failed');
    expect(outcome.failure.message).toContain('sequence-comp-1-0002.png');
    expect(outcome.failure.message).toContain('“renders”');
    expect(outcome.failure.message).toContain('The disk is full.');
    expect(folder.aborted).toEqual(['sequence-comp-1-0002.png']);
    expect(folder.opened).toHaveLength(3); // stopped there
  });

  it('a file that reads back different from what was written fails verification, naming it', async () => {
    const folder = fakeFolder({ corruptOn: 'sequence-comp-1-0001.png' });
    const outcome = await harness(3, 0, folder.open).run();
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.code).toBe('verification-failed');
    expect(outcome.failure.message).toContain('sequence-comp-1-0001.png');
    expect(outcome.failure.message).toContain('“renders”');
  });

  it('a folder that cannot be read back is said so once, not reported as re-read', async () => {
    const folder = fakeFolder({ readable: false });
    const h = harness(3, 0, folder.open);
    expect((await h.run()).ok).toBe(true);
    expect(h.notes.filter((n) => n.includes('cannot read back'))).toHaveLength(1);
  });

  it('a folder that refuses a file fails the job as io-failed instead of falling back to memory', async () => {
    const folder = fakeFolder({ refuseOpen: true });
    const h = harness(2, 0, folder.open);
    const outcome = await h.run();
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.code).toBe('io-failed');
    expect(outcome.failure.message).toContain('the folder is read-only');
    expect(h.delivered).toEqual([]);
  });

  it('with no folder (openStream absent or answering null) files go to the in-memory store as before', async () => {
    const none = harness(2, 0);
    expect((await none.run()).ok).toBe(true);
    expect(none.delivered).toEqual(['sequence-comp-1-0000.png', 'sequence-comp-1-0001.png']);
    const nulls = harness(2, 0, () => Promise.resolve(null));
    expect((await nulls.run()).ok).toBe(true);
    expect(nulls.delivered).toHaveLength(2);
  });
});
