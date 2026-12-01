/**
 * R4.5 (GAP-04): work area, loop range and markers as document edits; the playback range and the
 * export range they define; and a work-area sequence named by composition frame.
 */
import { describe, expect, it } from 'vitest';
import { createJobRunner, type ExportJob, type ExportSettings, type FrameSource, type RenderedFrame } from '@mf/export';
import { createProject, validateProjectDocument, type Composition, type ProjectDocument } from '@mf/doc';
import { frameForElapsed } from '../../apps/motionforge/src/app/coordination/playback.js';
import {
  adjacentMarkerFrame,
  playbackRange,
  transportCommands as tc,
  workAreaExportRange,
  type TransportEdit,
} from '../../apps/motionforge/src/commands/transportCommands.js';

function project(duration = 100): { doc: ProjectDocument; id: string } {
  const base = createProject();
  const comp = base.compositions[0]!;
  const doc = { ...base, compositions: [{ ...comp, settings: { ...comp.settings, durationFrames: duration } }] };
  return { doc, id: comp.id as string };
}

const docOf = (e: TransportEdit): ProjectDocument => {
  if (!e || 'refused' in e) throw new Error(`expected an edit, got ${JSON.stringify(e)}`);
  return e.doc;
};
const comp = (d: ProjectDocument): Composition => d.compositions[0]!;
const valid = (d: ProjectDocument): void => { const r = validateProjectDocument(d); expect(r.ok, JSON.stringify(r)).toBe(true); };

describe('work area edits', () => {
  it('B then N sets [playhead, playhead] inclusive, stored as [start, end) and valid', () => {
    const { doc, id } = project();
    const a = docOf(tc.setWorkAreaStart(doc, id, 20));
    expect(comp(a).workArea).toEqual({ start: 20, end: 100 });
    const b = docOf(tc.setWorkAreaEnd(a, id, 49));
    expect(comp(b).workArea).toEqual({ start: 20, end: 50 });
    valid(b);
    expect(playbackRange(comp(b))).toEqual({ start: 20, end: 49 });
    expect(workAreaExportRange(comp(b))).toEqual({ startFrame: 20, frameCount: 30 });
  });

  it('a start after the end resets the end to the composition end; an end before the start resets the start', () => {
    const { doc, id } = project();
    const wa = docOf(tc.setWorkArea(doc, id, 20, 50));
    expect(comp(docOf(tc.setWorkAreaStart(wa, id, 70))).workArea).toEqual({ start: 70, end: 100 });
    expect(comp(docOf(tc.setWorkAreaEnd(wa, id, 10))).workArea).toEqual({ start: 0, end: 11 });
  });

  it('the whole composition is no work area (one representation), and repeating an edit is a no-op', () => {
    const { doc, id } = project();
    expect(tc.setWorkAreaStart(doc, id, 0)).toBeNull();
    const wa = docOf(tc.setWorkArea(doc, id, 10, 20));
    expect(tc.setWorkArea(wa, id, 10, 20)).toBeNull();
    const whole = docOf(tc.setWorkArea(wa, id, 0, 100));
    expect('workArea' in comp(whole)).toBe(false);
    expect('workArea' in comp(docOf(tc.clearWorkArea(wa, id)))).toBe(false);
    expect(tc.clearWorkArea(doc, id)).toBeNull();
  });

  it('clamps to the composition and refuses an empty work area', () => {
    const { doc, id } = project();
    expect(comp(docOf(tc.setWorkArea(doc, id, -5, 30))).workArea).toEqual({ start: 0, end: 30 });
    expect(comp(docOf(tc.setWorkArea(doc, id, 90, 500))).workArea).toEqual({ start: 90, end: 100 });
    expect(tc.setWorkArea(doc, id, 30, 30)).toEqual({ refused: 'The work area needs at least one frame.' });
    expect(tc.setWorkAreaEnd(doc, id, 1000), 'an end past the composition is the whole composition: no change').toBeNull();
  });

  it('slides inside the composition, keeping its length', () => {
    const { doc, id } = project();
    const wa = docOf(tc.setWorkArea(doc, id, 10, 30));
    expect(comp(docOf(tc.moveWorkArea(wa, id, 5))).workArea).toEqual({ start: 15, end: 35 });
    expect(comp(docOf(tc.moveWorkArea(wa, id, -50))).workArea).toEqual({ start: 0, end: 20 });
    expect(comp(docOf(tc.moveWorkArea(wa, id, 500))).workArea).toEqual({ start: 80, end: 100 });
    expect(tc.moveWorkArea(doc, id, 5)).toBeNull(); // no work area to slide
    const atEnd = docOf(tc.setWorkArea(doc, id, 80, 100));
    expect(tc.moveWorkArea(atEnd, id, 1)).toBeNull();
  });

  it('no work area: playback and export cover the composition', () => {
    const { doc } = project(48);
    expect(playbackRange(comp(doc))).toEqual({ start: 0, end: 47 });
    expect(workAreaExportRange(comp(doc))).toEqual({ startFrame: 0, frameCount: 48 });
  });
});

describe('the playback clock inside a work area', () => {
  const fps = { num: 30, den: 1 };
  it('stops on the work area’s last frame, or wraps to its start with loop on', () => {
    // Work area 20–49: from frame 45, one second (30 frames) later.
    expect(frameForElapsed(0, 1000, 45, fps, 20, 49, false)).toEqual({ frame: 49, ended: true });
    // 45 + 30 = 75 → relative 55 → 55 mod 30 = 25 → frame 45.
    expect(frameForElapsed(0, 1000, 45, fps, 20, 49, true)).toEqual({ frame: 45, ended: false });
    expect(frameForElapsed(0, 100, 45, fps, 20, 49, true)).toEqual({ frame: 48, ended: false });
    // Six frames on: 46, 47, 48, 49, then 20, 21.
    expect(frameForElapsed(0, 200, 45, fps, 20, 49, true)).toEqual({ frame: 21, ended: false });
  });
});

describe('markers', () => {
  it('add at the playhead, kept sorted, valid; a second marker on a frame is refused', () => {
    const { doc, id } = project();
    let d = docOf(tc.addMarker(doc, id, 40));
    d = docOf(tc.addMarker(d, id, 10, '  Beat  '));
    expect(comp(d).markers!.map((m) => [m.frame, m.name])).toEqual([[10, 'Beat'], [40, '']]);
    expect(new Set(comp(d).markers!.map((m) => m.id)).size).toBe(2);
    valid(d);
    expect(tc.addMarker(d, id, 40)).toEqual({ refused: 'Frame 40 already has a marker.' });
  });

  it('move re-sorts, rename trims, delete of the last removes the field', () => {
    const { doc, id } = project();
    let d = docOf(tc.addMarker(doc, id, 10));
    d = docOf(tc.addMarker(d, id, 40));
    const first = comp(d).markers![0]!.id;
    d = docOf(tc.moveMarker(d, id, first, 60));
    expect(comp(d).markers!.map((m) => m.frame)).toEqual([40, 60]);
    valid(d);
    expect(tc.moveMarker(d, id, first, 60)).toBeNull();
    expect(comp(docOf(tc.moveMarker(d, id, first, 1000))).markers!.map((m) => m.frame)).toEqual([40, 99]);
    d = docOf(tc.renameMarker(d, id, first, '  Drop '));
    expect(comp(d).markers!.find((m) => m.id === first)!.name).toBe('Drop');
    expect(tc.renameMarker(d, id, first, 'Drop')).toBeNull();
    for (const m of comp(d).markers!) d = docOf(tc.removeMarker(d, id, m.id));
    expect('markers' in comp(d)).toBe(false);
    expect(tc.removeMarker(d, id, first)).toBeNull();
  });

  it('J / K targets: the nearest marker strictly before / after the playhead', () => {
    const { doc, id } = project();
    let d = doc;
    for (const f of [10, 40, 70]) d = docOf(tc.addMarker(d, id, f));
    const c = comp(d);
    expect(adjacentMarkerFrame(c, 40, 1)).toBe(70);
    expect(adjacentMarkerFrame(c, 40, -1)).toBe(10);
    expect(adjacentMarkerFrame(c, 5, -1)).toBeNull();
    expect(adjacentMarkerFrame(c, 70, 1)).toBeNull();
  });
});

describe('a work-area sequence export', () => {
  function sourceFrom(start: number, count: number): FrameSource {
    const image = { width: 1, height: 1, data: new Uint8ClampedArray(4).fill(9) };
    return {
      frameCount: count,
      width: 1,
      height: 1,
      fps: 30,
      renderFrame: (index: number) => Promise.resolve({ index, compositionFrame: start + index, timeSeconds: (start + index) / 30, image, skipped: [] } as RenderedFrame),
      evaluateFrame: () => Promise.reject(new Error('unused')),
      dispose: () => undefined,
    };
  }

  it('names its files by composition frame, so they line up with the timeline', async () => {
    const settings = { kind: 'sequence', compositionId: 'c1', format: 'png', scale: 1, startFrame: 120, frameCount: 3 } as ExportSettings;
    const files: string[] = [];
    const runner = createJobRunner({
      createSource: () => Promise.resolve(sourceFrom(120, 3)),
      imageEncoder: { encode: () => Promise.resolve(new Uint8Array([0x89, 0x50, 0x4e, 0x47])) },
    });
    const outcome = await runner({ id: 'j', description: 'seq', settings } as unknown as ExportJob, {
      reportProgress: () => undefined,
      noteSkipped: () => undefined,
      addArtifact: (a: { fileName: string }) => { files.push(a.fileName); },
      deliverFile: () => undefined,
      setProvenance: () => undefined,
      signal: new AbortController().signal,
    } as never);
    expect(outcome.ok).toBe(true);
    expect(files).toEqual(['sequence-c1-0120.png', 'sequence-c1-0121.png', 'sequence-c1-0122.png']);
  });
});
