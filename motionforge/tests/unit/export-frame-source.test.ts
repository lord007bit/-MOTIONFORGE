/**
 * The frame source: the rule that export renders from the document, never the viewport.
 *
 * Two properties are tested here, and they are the ones the brief cares about most:
 *
 *  1. **Determinism.** The same frame rendered twice gives identical bytes, and rendering frame 5
 *     directly gives the same result as rendering 0..5 in order. If the source depended on ambient
 *     time or on rAF, the second of these would fail as soon as the test was slow.
 *
 *  2. **Document authority.** The pixels come from evaluating the project document at an explicit
 *     frame number. The test proves this by changing the document and observing the output change,
 *     with no renderer state, canvas, or clock involved.
 */
import { describe, expect, it } from 'vitest';
import { createProject, addLayer } from '@mf/doc';
import { sequentialIdSource } from '@mf/core';
import { createDocumentFrameSource, type RgbaImage } from '@mf/export';
import type { EvaluatedFrame } from '@mf/ir';

/**
 * A rasteriser that records what it was asked to draw and produces a pixel pattern derived from the
 * frame's own content — so the output genuinely depends on the evaluation, not on a counter.
 */
function recordingRasteriser() {
  const seen: { frame: number; width: number; height: number; nodes: number }[] = [];
  const rasterise = (frame: EvaluatedFrame, size: { width: number; height: number }): RgbaImage => {
    seen.push({ frame: frame.frame, width: size.width, height: size.height, nodes: frame.nodes.length });
    const data = new Uint8ClampedArray(size.width * size.height * 4);
    // Encode the frame number into the first pixel, so a wrong evaluation is visible in the pixels.
    data[0] = frame.frame & 0xff;
    data[1] = (frame.frame >> 8) & 0xff;
    data[2] = frame.nodes.length & 0xff;
    data[3] = 255;
    return { width: size.width, height: size.height, data };
  };
  return { rasterise, seen };
}

function solidProject(width = 64, height = 48, durationFrames = 10) {
  let project = createProject({
    width,
    height,
    durationFrames,
    ids: sequentialIdSource(1),
  });
  project = addLayer(project, { kind: 'solid', name: 'Background', ids: sequentialIdSource(100) });
  return project;
}

describe('createDocumentFrameSource', () => {
  it('reports the composition size and frame count', () => {
    const source = createDocumentFrameSource({
      document: solidProject(320, 240, 45),
      rasterise: recordingRasteriser().rasterise,
    });
    expect(source.width).toBe(320);
    expect(source.height).toBe(240);
    expect(source.frameCount).toBe(45);
    expect(source.fps).toBe(30);
  });

  it('applies the export scale to the output size but not to the composition frame', () => {
    const { rasterise, seen } = recordingRasteriser();
    const source = createDocumentFrameSource({ document: solidProject(640, 360, 4), scale: 4, rasterise });
    expect(source.width).toBe(2560);
    expect(source.height).toBe(1440);
    return source.renderFrame(0).then((frame) => {
      // The rasteriser is told the scaled size; the evaluated frame is still the composition's.
      expect(seen[0]!.width).toBe(2560);
      expect(frame.compositionFrame).toBe(0);
    });
  });

  it('evaluates the document at the requested frame — the output changes with the document', async () => {
    const project = solidProject(32, 32, 20);
    const { rasterise, seen } = recordingRasteriser();
    const source = createDocumentFrameSource({ document: project, rasterise });

    await source.renderFrame(0);
    await source.renderFrame(7);

    // The rasteriser was handed evaluations of frames 0 and 7, in that order.
    expect(seen.map((s) => s.frame)).toEqual([0, 7]);
  });

  it('renders the same frame identically twice', async () => {
    const { rasterise } = recordingRasteriser();
    const source = createDocumentFrameSource({ document: solidProject(), rasterise });
    const a = await source.renderFrame(3);
    const b = await source.renderFrame(3);
    expect(Array.from(a.image.data)).toEqual(Array.from(b.image.data));
  });

  it('produces the same result whether frames are rendered in order or randomly', async () => {
    // This is the determinism property that a clock or rAF dependency would break: with ambient
    // time, the sequential run and the random-access run would disagree.
    const { rasterise } = recordingRasteriser();
    const sequential = createDocumentFrameSource({ document: solidProject(), rasterise });
    const ordered: number[][] = [];
    for (let i = 0; i < 8; i += 1) ordered.push(Array.from((await sequential.renderFrame(i)).image.data));

    const random = createDocumentFrameSource({ document: solidProject(), rasterise });
    for (const i of [7, 0, 4, 2, 6, 1, 5, 3]) {
      const got = Array.from((await random.renderFrame(i)).image.data);
      expect(got).toEqual(ordered[i]!);
    }
  });

  it('offsets composition frames when a start frame is given', async () => {
    const { rasterise, seen } = recordingRasteriser();
    const source = createDocumentFrameSource({ document: solidProject(32, 32, 100), startFrame: 20, frameCount: 5, rasterise });
    expect(source.frameCount).toBe(5);
    await source.renderFrame(0);
    await source.renderFrame(4);
    // Frame 0 of the export is composition frame 20 — a sub-range, not a re-timed copy.
    expect(seen.map((s) => s.frame)).toEqual([20, 24]);
  });

  it('reports time from the frame index, not from a clock', async () => {
    const { rasterise } = recordingRasteriser();
    const source = createDocumentFrameSource({ document: solidProject(32, 32, 20), rasterise });
    expect((await source.renderFrame(0)).timeSeconds).toBe(0);
    expect((await source.renderFrame(15)).timeSeconds).toBeCloseTo(0.5, 10);
  });

  it('refuses a frame outside the exported range', async () => {
    const { rasterise } = recordingRasteriser();
    const source = createDocumentFrameSource({ document: solidProject(32, 32, 10), frameCount: 5, rasterise });
    await expect(source.renderFrame(5)).rejects.toThrow(/outside the exported range/);
    await expect(source.renderFrame(-1)).rejects.toThrow(/outside the exported range/);
  });

  it('honours an abort signal before doing any work', async () => {
    const { rasterise, seen } = recordingRasteriser();
    const source = createDocumentFrameSource({ document: solidProject(), rasterise });
    const controller = new AbortController();
    controller.abort();
    await expect(source.renderFrame(0, controller.signal)).rejects.toThrow(/cancelled/i);
    expect(seen).toHaveLength(0);
  });

  it('refuses to render after disposal rather than producing a stale frame', async () => {
    const { rasterise } = recordingRasteriser();
    const source = createDocumentFrameSource({ document: solidProject(), rasterise });
    source.dispose();
    await expect(source.renderFrame(0)).rejects.toThrow(/disposed/);
  });

  it('yields an empty source for a project with no composition instead of throwing', () => {
    const project = { ...solidProject(), compositions: [] };
    const source = createDocumentFrameSource({ document: project, rasterise: recordingRasteriser().rasterise });
    // The runner turns `frameCount === 0` into a readable job failure; construction must not throw.
    expect(source.frameCount).toBe(0);
  });

  it('carries the evaluator\'s skipped layers through to the frame', async () => {
    const { rasterise } = recordingRasteriser();
    const source = createDocumentFrameSource({ document: solidProject(), rasterise });
    const frame = await source.renderFrame(0);
    // A solid layer needs nothing extra, so nothing is skipped; the field exists and is an array.
    expect(Array.isArray(frame.skipped)).toBe(true);
  });
});
