/**
 * R7.7 (GAP-10) — per-composition audio: which clips a composition plays and exports, where they
 * land through precomps, and that preview and export agree.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoordinationProvider, createCoordinationStore } from '../../apps/motionforge/src/app/coordination/store.js';
import { AudioPanel } from '../../apps/motionforge/src/features/workspace/AudioPanel.js';
import { addLayer, createProject, DEFAULT_AUDIO_ANALYSIS, deserializeProject, validateExportPresets, type AudioClip, type Composition, type ProjectDocument } from '@mf/doc';
import { compositionAudio, ownClips, rebaseAudio } from '../../apps/motionforge/src/app/composition-audio.js';
import { mixdown, type MixdownSource } from '../../apps/motionforge/src/app/audio-mixdown.js';
import { clipLocalSeconds, soundingClips } from '../../apps/motionforge/src/platform/audio-playback.js';

const clip = (id: string, compositionId: string, startFrame: number, overrides: Partial<AudioClip> = {}): AudioClip => ({
  id,
  assetId: `asset-${id}`,
  name: `${id}.wav`,
  compositionId,
  startFrame,
  gain: 1,
  muted: false,
  analysis: { ...DEFAULT_AUDIO_ANALYSIS },
  ...overrides,
});

/**
 * Main (30 fps, 300 frames) places Pre (15 fps, 60 frames = 4 s) at frame 90, trimmed to
 * [100, 200). Pre places Deep (15 fps, 30 frames) at its frame 10. A hidden precomp layer of Pre
 * also sits in Main.
 */
function project(): ProjectDocument {
  const created = createProject({ name: 'Audio comps' });
  const main = { ...created.compositions[0]!, id: 'main' as Composition['id'], name: 'Main', settings: { ...created.compositions[0]!.settings, fpsNumerator: 30, fpsDenominator: 1, durationFrames: 300 } };
  const pre: Composition = { id: 'pre' as Composition['id'], name: 'Pre', settings: { ...main.settings, fpsNumerator: 15, durationFrames: 60 }, layers: [], tracks: [] };
  const deep: Composition = { id: 'deep' as Composition['id'], name: 'Deep', settings: { ...main.settings, fpsNumerator: 15, durationFrames: 30 }, layers: [], tracks: [] };
  const base = addLayer({ ...created, compositions: [main] }, { ids: { next: () => 'layer-x' } as never, name: 'x', kind: 'solid', transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 } }).compositions[0]!.layers[0]!;
  const ref = (id: string, target: string, extra: Record<string, unknown>) => {
    const { solid: _solid, ...rest } = base as typeof base & { solid?: unknown };
    return { ...rest, id, name: id, kind: 'composition-ref', compositionId: target, visible: true, ...extra } as unknown as Composition['layers'][number];
  };
  const doc: ProjectDocument = {
    ...created,
    compositions: [
      { ...main, layers: [ref('layer-1', 'pre', { startFrame: 90, inPoint: 100, outPoint: 200 }), ref('layer-2', 'pre', { visible: false })] },
      { ...pre, layers: [ref('layer-deep', 'deep', { startFrame: 10 })] },
      deep,
    ],
  };
  return {
    ...doc,
    audio: {
      clips: [clip('m', 'main', 5), clip('p', 'pre', 4, { gain: 0.5 }), clip('d', 'deep', 2), clip('p-muted', 'pre', 0, { muted: true })],
      bindings: [],
    },
  };
}

describe('compositionAudio', () => {
  it('a composition with no precomps plays only its own clips', () => {
    const doc = project();
    expect(compositionAudio(doc, 'deep').map((p) => [p.clipId, p.startFrame, p.fromFrame, p.toFrame])).toEqual([['d', 2, undefined, undefined]]);
    expect(ownClips(doc, 'main').map((c) => c.id)).toEqual(['m']);
  });

  it('a precomp\'s clips land at the placement, converted through both frame rates, cut to the placement', () => {
    const doc = project();
    const main = compositionAudio(doc, 'main');
    // Own clips first, then each precomp's (its own, then its precomps'), in layer order.
    expect(main.map((p) => p.clipId)).toEqual(['m', 'p', 'p-muted', 'd']);
    const byId = new Map(main.map((p) => [p.clipId, p]));
    // Own clip: as placed.
    expect(byId.get('m')).toMatchObject({ startFrame: 5, via: [] });
    expect(byId.get('m')!.fromFrame).toBeUndefined();
    // Pre at 90; Pre frame 4 at 15 fps = 8 Main frames → 98. Heard in [max(100, 90), min(200, 90 + 60·2 = 210)).
    expect(byId.get('p')).toMatchObject({ startFrame: 98, fromFrame: 100, toFrame: 200, gain: 0.5, via: ['layer-1'] });
    // Deep at Pre frame 10, Deep frame 2 → Pre frame 12 → Main 90 + 24 = 114. Deep's window in Pre is
    // [10, 10 + 30) → Main [110, 170), intersected with [100, 200).
    expect(byId.get('d')).toMatchObject({ startFrame: 114, fromFrame: 110, toFrame: 170, via: ['layer-1', 'layer-deep'] });
    // Muted clips travel (the mixdown states the skip), and the hidden placement contributes nothing.
    expect(byId.get('p-muted')!.muted).toBe(true);
    expect(main.filter((p) => p.via[0] === 'layer-2')).toEqual([]);
  });

  it('rebaseAudio moves clip and window together to a range start', () => {
    const placements = rebaseAudio(compositionAudio(project(), 'main'), 100);
    expect(placements.map((p) => [p.clipId, p.startFrame, p.fromFrame ?? null, p.toFrame ?? null])).toEqual([
      ['m', -95, null, null],
      ['p', -2, 0, 100],
      ['p-muted', -10, 0, 100],
      ['d', 14, 10, 70],
    ]);
  });

  it('survives a reference cycle (validation forbids one) without recursing forever', () => {
    const doc = project();
    const cyclic = { ...doc, compositions: doc.compositions.map((c) => (c.id === 'deep' ? { ...c, layers: [{ ...doc.compositions[1]!.layers[0]!, compositionId: 'main' as never }] } : c)) };
    expect(compositionAudio(cyclic, 'main').map((p) => p.clipId)).toEqual(['m', 'p', 'p-muted', 'd']);
  });
});

describe('export mixdown and preview agree on precomp audio', () => {
  const one = (value: number): MixdownSource => ({ sampleRate: 48_000, channels: [new Float32Array(48_000 * 10).fill(value)] });

  it('the mixdown hears a precomp clip only inside its window, at the placement time', () => {
    const doc = project();
    const placements = compositionAudio(doc, 'main').filter((p) => p.clipId === 'p');
    const bed = mixdown({ clips: placements, sources: new Map([['asset-p', one(1)]]), fps: 30, frameCount: 300, sampleRate: 48_000, channels: 1 });
    const at = (frame: number) => bed.samples[Math.round((frame / 30) * 48_000)]!;
    expect(at(99.9)).toBe(0); // clip has started (98) but the layer has not (100)
    expect(at(100)).toBeCloseTo(0.5); // gain 0.5
    expect(at(199.9)).toBeCloseTo(0.5);
    expect(at(200)).toBe(0); // out point
  });

  it('a window cut does not move the clip: the sample heard at frame 100 is the clip\'s sample 2 frames in', () => {
    const ramp: MixdownSource = { sampleRate: 48_000, channels: [Float32Array.from({ length: 48_000 * 5 }, (_, i) => i / 1e6)] };
    const placements = compositionAudio(project(), 'main').filter((p) => p.clipId === 'p');
    const bed = mixdown({ clips: placements, sources: new Map([['asset-p', ramp]]), fps: 30, frameCount: 300, sampleRate: 48_000, channels: 1 });
    const firstHeard = Math.round((100 / 30) * 48_000);
    expect(bed.samples[firstHeard]!).toBeCloseTo((Math.round(((100 - 98) / 30) * 48_000) / 1e6) * 0.5, 6);
  });

  it('preview playback sounds the same clips at the same frames', () => {
    const placements = compositionAudio(project(), 'main');
    const sources = new Map(placements.map((p) => [p.assetId, { assetId: p.assetId, sampleRate: 1000, channels: [new Float32Array(100_000)] }]));
    const sounding = (frame: number) => soundingClips({ clips: placements, sources, fps: 30, frame, playing: true, durationFrames: 300 } as never).map((s) => s.clip.assetId).sort();
    expect(sounding(99)).toEqual(['asset-m']);
    expect(sounding(100)).toEqual(['asset-m', 'asset-p']);
    expect(sounding(115)).toEqual(['asset-d', 'asset-m', 'asset-p']);
    expect(sounding(170)).toEqual(['asset-m', 'asset-p']);
    expect(sounding(200)).toEqual(['asset-m']);
    const p = placements.find((x) => x.clipId === 'p')!;
    expect(clipLocalSeconds(p, sources.get('asset-p')!, 100, 30)).toBeCloseTo(2 / 30);
  });

  it('exporting the precomp on its own mixes its clips in its own frames', () => {
    const placements = compositionAudio(project(), 'pre');
    expect(placements.map((p) => [p.clipId, p.startFrame, p.fromFrame ?? null, p.toFrame ?? null])).toEqual([
      ['p', 4, null, null],
      ['p-muted', 0, null, null],
      ['d', 12, 10, 40],
    ]);
  });
});

describe('export presets in the document (v10)', () => {
  const ok = { id: 'p1', name: 'Web 720p', kind: 'video', container: 'mp4', withAudio: true, height: 720, range: 'workArea' };

  it('accepts a well-formed list and absence', () => {
    expect(validateExportPresets(undefined)).toEqual([]);
    expect(validateExportPresets([ok, { id: 'p2', name: 'Master', kind: 'sequence', packaging: 'zip', scale: 1, range: 'composition' }])).toEqual([]);
  });

  it('names every problem', () => {
    const issues = validateExportPresets([
      { ...ok, id: 'p1' },
      { ...ok, id: 'p1', name: '', container: 'avi', withAudio: 'yes', height: 1.5 },
      { id: 'p3', name: 'Still', kind: 'still', container: 'mp4', scale: 1, height: 100, range: 'everything' },
      { id: 'p4', name: 'Seq', kind: 'sequence', packaging: 'tar', scale: 99, range: 'composition' },
    ]).map((i) => `${i.path}: ${i.message}`);
    expect(issues).toEqual([
      '$.exportPresets[1].id: duplicate preset id “p1”',
      '$.exportPresets[1].name: a name of 1–80 characters is required',
      "$.exportPresets[1].container: must be 'webm' or 'mp4'",
      '$.exportPresets[1].withAudio: boolean required on video presets',
      '$.exportPresets[1].height: must be a whole number of pixels from 2 to 8192',
      '$.exportPresets[2].container: only valid on video presets',
      '$.exportPresets[2]: exactly one of scale and height is required',
      "$.exportPresets[2].range: must be 'composition' or 'workArea'",
      "$.exportPresets[3].packaging: must be 'files' or 'zip'",
      '$.exportPresets[3].scale: must be a number in (0, 8]',
    ]);
    expect(validateExportPresets([]).map((i) => i.message)).toEqual(['omit the field rather than storing an empty list']);
  });
});

describe('a pre-R7.7 project exports the same audio as before (J6 extended)', () => {
  it('the v9 fixture, migrated, mixes exactly what the v9 export mixed', () => {
    const raw = readFileSync(resolve(__dirname, '../fixtures/schema/v9-project.json'), 'utf8');
    const opened = deserializeProject(raw);
    if (!opened.ok) throw new Error(JSON.stringify(opened.error));
    const doc = opened.document;
    const v9Clips = (JSON.parse(raw) as { audio: { clips: { assetId: string; startFrame: number; gain: number; muted: boolean }[] } }).audio.clips;
    // v9 (and everything before it) mixed every clip, in the first composition's frames.
    const before = v9Clips.map((c) => ({ assetId: c.assetId, startFrame: c.startFrame, gain: c.gain, muted: c.muted }));
    const first = doc.compositions[0]!.id as string;
    const placements = compositionAudio(doc, first);
    expect(placements.map((p) => ({ assetId: p.assetId, startFrame: p.startFrame, gain: p.gain, muted: p.muted }))).toEqual(before);
    expect(placements.every((p) => p.fromFrame === undefined && p.toFrame === undefined && p.via.length === 0)).toBe(true);
    const settings = doc.compositions[0]!.settings;
    const fps = settings.fpsNumerator / settings.fpsDenominator;
    const tone: MixdownSource = { sampleRate: 48_000, channels: [Float32Array.from({ length: 48_000 * 3 }, (_, i) => Math.sin(i / 7) * 0.4)] };
    const sources = new Map([[before[0]!.assetId, tone]]);
    const mix = (clips: readonly { assetId: string; startFrame: number; gain: number; muted: boolean }[]) =>
      mixdown({ clips, sources, fps, frameCount: settings.durationFrames, sampleRate: 48_000, channels: 2 });
    const old = mix(before);
    const now = mix(placements);
    expect(now.frames).toBe(old.frames);
    expect(now.skipped).toEqual(old.skipped);
    expect(Buffer.from(now.samples.buffer).equals(Buffer.from(old.samples.buffer)), 'byte-identical bed').toBe(true);
    // Any other composition of that project has no audio of its own.
    for (const c of doc.compositions.slice(1)) expect(ownClips(doc, c.id as string)).toEqual([]);
  });
});

describe('the Audio panel edits the active composition\'s clips only (R7.7)', () => {
  afterEach(cleanup);
  const panel = (doc: ProjectDocument, compositionId: string) => render(
    <CoordinationProvider store={createCoordinationStore()}>
      <AudioPanel
        document={doc}
        compositionId={compositionId}
        layer={null}
        frame={0}
        grids={new Map()}
        assets={[]}
        busy={false}
        onImportAudio={vi.fn()}
        onCreateTestSignal={vi.fn()}
        onCommand={vi.fn()}
        onRequestGridRefresh={vi.fn()}
        onLoadDemo={vi.fn()}
      />
    </CoordinationProvider>,
  );

  it('lists only that composition\'s clips, and says how many live elsewhere', () => {
    panel(project(), 'pre');
    const options = [...screen.getByTestId('audio-clip-select').querySelectorAll('option')].map((o) => o.textContent);
    expect(options).toEqual(['p.wav', 'p-muted.wav']);
    expect(screen.getByTestId('audio-other-compositions').textContent).toContain('2 clips in other compositions');
    expect(screen.queryByTestId('audio-empty')).toBeNull();
  });

  it('a composition with no clips of its own shows the empty state naming it', () => {
    const doc = project();
    panel({ ...doc, audio: { ...doc.audio!, clips: doc.audio!.clips.filter((c) => c.compositionId !== 'deep') } }, 'deep');
    expect(screen.getByTestId('audio-empty').textContent).toContain('No audio in “Deep”');
    expect(screen.getByTestId('audio-other-compositions').textContent).toContain('3 clips in other compositions');
    expect(screen.queryByTestId('audio-clip-select')).toBeNull();
  });
});
