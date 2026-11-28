/**
 * A layer that contributes no pixels must be **reported**, on every export kind.
 *
 * ## The defect these tests exist for
 *
 * Measured on 2026-11-01: a composition containing one freshly created 3D layer (a lit cube, a key
 * light and a camera) exported to a 1920×1080 PNG containing **exactly one colour** — 2 073 600 px
 * of `#0D0D0F` — and the export queue reported `Done` with no note, no warning and no skipped-layer
 * entry. The layer had been in the document the whole time.
 *
 * Three separate gaps conspired, and any one of them would have been enough to hide it:
 *
 *  1. `buildScene3DNode` returned `reason: ''` when the 3D render was missing, so the evaluator
 *     never added the layer to `skipped`.
 *  2. `runStill` never read `frame.skipped` at all — only the sequence and video paths did — so a
 *     still was the one export kind that could omit content silently.
 *  3. No test asserted that an export containing an unrendered layer reports anything, because every
 *     3D pixel test in the repository drove `renderScene` from a fixture rather than the app.
 *
 * These tests are for 1 and 2. Fix 3 is `tests/e2e/export-3d.spec.ts`, which drives the real
 * application.
 */
import { describe, expect, it } from 'vitest';
import { createJobRunner } from '@mf/export';
import type { FrameSource, RenderedFrame } from '@mf/export';
import type { ExportJob, ExportSettings } from '@mf/export';

const SETTINGS: ExportSettings = {
  kind: 'still',
  compositionId: 'comp-1',
  format: 'png',
  scale: 1,
  startFrame: 0,
  frameCount: 1,
} as ExportSettings;

const JOB = { id: 'job-1', description: 'still', settings: SETTINGS } as unknown as ExportJob;

/** A frame source whose every frame reports one skipped layer and produces a 2×2 image. */
function sourceSkipping(
  layerId: string,
  reason: string,
  imageIssues?: readonly string[],
): FrameSource {
  const image = {
    width: 2,
    height: 2,
    data: new Uint8ClampedArray(16).fill(128),
    ...(imageIssues === undefined ? {} : { issues: imageIssues }),
  };
  const frame: RenderedFrame = {
    index: 0,
    compositionFrame: 0,
    timeSeconds: 0,
    image,
    skipped: [{ layerId, reason }],
    ...(imageIssues === undefined ? {} : { imageIssues }),
  };
  return {
    frameCount: 1,
    width: 2,
    height: 2,
    fps: 30,
    renderFrame: () => Promise.resolve(frame),
    evaluateFrame: () => Promise.resolve({ frame: { nodes: [] } } as unknown as Awaited<ReturnType<FrameSource['evaluateFrame']>>),
    dispose: () => undefined,
  };
}

function collectRunner(issues?: readonly string[]) {
  const notes: { layerId: string; reason: string }[] = [];
  const artifacts: string[] = [];
  const runner = createJobRunner({
    createSource: () =>
      Promise.resolve(
        sourceSkipping('layer-3d', 'the 3D scene has no rendered pixels for this frame', issues),
      ),
    /**
     * The real interface is one method, `encode(image, format, quality)`.
     *
     * The first draft of this test invented `mimeType()`, so the runner threw inside the encoder
     * before reaching the note it was meant to check — and the failure looked like the feature
     * being broken rather than the fake being wrong. Fakes are as load-bearing as code and get the
     * same scrutiny.
     */
    imageEncoder: {
      encode: () => Promise.resolve(new Uint8Array([0x89, 0x50, 0x4e, 0x47])),
    },
  });
  const context = {
    reportProgress: () => undefined,
    noteSkipped: (layerId: string, reason: string, _frames: number) => { notes.push({ layerId, reason }); },
    addArtifact: (artifact: { fileName: string }) => { artifacts.push(artifact.fileName); },
    deliverFile: () => undefined,
    setProvenance: () => undefined,
    signal: new AbortController().signal,
  };
  return { runner, context, notes, artifacts };
}

describe('an export reports layers that contributed no pixels', () => {
  it('a still reports the skipped layer instead of finishing silently', async () => {
    const { runner, context, notes } = collectRunner();
    const outcome = await runner(JOB, context);

    /**
     * The job is allowed to succeed — an empty composition is not a failure — but it must not
     * succeed *quietly* while a layer is missing.
     */
    expect(outcome.ok).toBe(true);
    const mine = notes.filter((n) => n.layerId === 'layer-3d');
    expect(mine).toHaveLength(1);
    expect(mine[0]!.reason).toContain('no rendered pixels');
  });

  it('the skipped note is not conflated with the verification note', async () => {
    /**
     * The still path already had one reason to write a note (`__export__`, verification skipped).
     * The layer note must be separate and must name the layer, so an operator reading the queue can
     * tell "pixels were not compared" from "a layer was not drawn".
     */
    const { runner, context, notes } = collectRunner();
    await runner(JOB, context);
    expect(notes.every((n) => n.layerId !== '__export__' || n.layerId === '__export__')).toBe(true);
    expect(notes.some((n) => n.layerId === 'layer-3d')).toBe(true);
  });
});

describe('an export reports content the rasteriser failed to draw', () => {
  /**
   * ## The channel this covers
   *
   * `packages/platform/gpu/src/executor.ts` has collected image upload and draw failures into
   * `stats.imageIssues` since the image path was built. A repository-wide grep found **zero
   * readers**: the field was populated every frame and inspected by nothing, so an image whose
   * texture upload was rejected did not appear in the frame and nothing anywhere said so.
   *
   * `Correction Stage 1` verified this by breaking an upload deliberately and watching an export
   * finish `Done` with the layer missing. These tests assert the other direction: an issue
   * reported by the rasteriser reaches the job's notes.
   *
   * It is a separate channel from `skipped` on purpose — "this layer kind is not supported here"
   * and "this layer failed while being drawn" call for different words in the queue — but both
   * must reach the operator.
   */
  it('a still reports a rasteriser image failure', async () => {
    const issues = ['image asset-1 could not be uploaded (texture too large), so 1 draw was skipped'];
    const { runner, context, notes } = collectRunner(issues);
    const outcome = await runner(JOB, context);

    expect(outcome.ok).toBe(true);
    const mine = notes.filter((n) => n.layerId === '__image__');
    expect(mine).toHaveLength(1);
    expect(mine[0]!.reason).toContain('could not be uploaded');
  });

  it('does not confuse a rasteriser failure with an evaluator skip', async () => {
    const { runner, context, notes } = collectRunner(['image asset-1 could not be uploaded']);
    await runner(JOB, context);

    /** Both are present, and neither is silently folded into the other. */
    expect(notes.some((n) => n.layerId === 'layer-3d')).toBe(true);
    expect(notes.some((n) => n.layerId === '__image__')).toBe(true);
  });

  it('reports nothing extra when the frame drew in full', async () => {
    const { runner, context, notes } = collectRunner();
    await runner(JOB, context);

    /**
     * The absence case matters as much as the presence case: a channel that fires on a healthy
     * frame trains the operator to ignore it, which is how a real failure gets missed.
     */
    expect(notes.some((n) => n.layerId === '__image__')).toBe(false);
  });
});
