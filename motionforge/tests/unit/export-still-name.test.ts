/**
 * BUG-53: a still was named `still-<composition>-<frame>-0000.png`.
 *
 * `runStill` built a stem that already ended in the composition frame, then passed it through
 * `sequenceFileName(stem, 0, 1)`, which appends a sequence index. Before R7.5 every still was frame 0,
 * so the name read `…-0000-0000.png` and looked merely redundant. Once a still could be any frame,
 * a still of frame 12 was named `…-0012-0000.png`, which reads as two frames. Found by the R7
 * keyboard walkthrough (`e2e/ux-r7`), which asserts the saved name ends in `0012.png`.
 */
import { describe, expect, it } from 'vitest';
import { createJobRunner } from '@mf/export';
import type { ExportJob, ExportSettings, FrameSource, RenderedFrame } from '@mf/export';

function runStillAt(compositionFrame: number, format: 'png' | 'jpeg' = 'png') {
  const settings = {
    kind: 'still', compositionId: 'comp-1', format, scale: 1, startFrame: compositionFrame, frameCount: 1,
  } as ExportSettings;
  const job = { id: 'job-1', description: 'still', settings } as unknown as ExportJob;
  const frame: RenderedFrame = {
    index: 0, compositionFrame, timeSeconds: compositionFrame / 30,
    image: { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(200) }, skipped: [],
  };
  const source: FrameSource = {
    frameCount: 1, width: 2, height: 2, fps: 30,
    renderFrame: () => Promise.resolve(frame),
    evaluateFrame: () => Promise.resolve({ frame: { nodes: [] } } as unknown as Awaited<ReturnType<FrameSource['evaluateFrame']>>),
    dispose: () => undefined,
  };
  const names: string[] = [];
  const runner = createJobRunner({
    createSource: () => Promise.resolve(source),
    imageEncoder: { encode: () => Promise.resolve(new Uint8Array([0x89, 0x50, 0x4e, 0x47])) },
  });
  const context = {
    reportProgress: () => undefined,
    noteSkipped: () => undefined,
    addArtifact: (artifact: { fileName: string }) => { names.push(artifact.fileName); },
    deliverFile: () => undefined,
    setProvenance: () => undefined,
    signal: new AbortController().signal,
  };
  return runner(job, context).then((outcome) => ({ outcome, names }));
}

describe('a still is named for its composition and the one frame it shows (BUG-53)', () => {
  it('frame 12 is still-comp-1-0012.png, with no sequence index after it', async () => {
    const { outcome, names } = await runStillAt(12);
    expect(outcome.ok).toBe(true);
    expect(names).toEqual(['still-comp-1-0012.png']);
  });

  it('frame 0 is still-comp-1-0000.png, and a JPEG keeps the same stem', async () => {
    expect((await runStillAt(0)).names).toEqual(['still-comp-1-0000.png']);
    expect((await runStillAt(7, 'jpeg')).names).toEqual(['still-comp-1-0007.jpg']);
  });

  it('a frame past 9999 is not truncated', async () => {
    expect((await runStillAt(12345)).names).toEqual(['still-comp-1-12345.png']);
  });
});
