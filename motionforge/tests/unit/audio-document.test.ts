/**
 * Document-level audio: validation and persistence.
 *
 * Stage 8 shipped a defect where a *saved* particle project could not be reopened, because the
 * loader's kind whitelist had never learned the new kind. Every test in that suite wrote
 * documents and none read them back. So the first test here is a save → load → save round trip
 * for audio, before anything about the analysis is checked again.
 */
import { describe, expect, it } from 'vitest';
import {
  addLayer,
  createProject,
  DEFAULT_AUDIO_ANALYSIS,
  DEFAULT_BINDING_MAPPING,
  validateProjectDocument,
  serializeProject,
  deserializeProject,
  type AudioBinding,
  type ProjectDocument,
} from '@mf/doc';
import { writeWavPcm16, tone } from './audio-fixtures.js';

const AUDIO_ASSET = {
  id: 'asset-audio-1',
  name: 'tone.wav',
  mimeType: 'audio/wav',
  bytes: 44 + 8000 * 2,
  width: 0,
  height: 0,
  hash: 'a'.repeat(64),
  colourSpace: 'srgb' as const,
  kind: 'audio' as const,
  durationSeconds: 1,
  audio: {
    sampleRate: 8000,
    channels: 1,
    channelLayout: 'mono' as const,
    container: 'wav',
    codecConfirmed: true,
    decodedVia: 'built-in PCM 16-bit reader',
  },
};

const binding = (overrides: Partial<AudioBinding> = {}): AudioBinding => ({
  id: 'b1',
  layerId: 'layer-1',
  property: 'transform.opacity',
  feature: { audioAssetId: 'asset-audio-1', kind: 'amplitude' },
  mapping: { ...DEFAULT_BINDING_MAPPING },
  enabled: true,
  name: 'Amplitude → opacity',
  ...overrides,
});

/** A project with one solid layer, one audio asset, one clip and one binding. */
function audioProject(bindings: readonly AudioBinding[] = [binding()]): ProjectDocument {
  const base = createProject({ name: 'Audio project' });
  const withLayer = addLayer(base, {
    ids: { next: () => 'layer-1' } as never,
    name: 'Solid 1',
    kind: 'solid',
    transform: { x: 960, y: 540, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
  });
  return {
    ...withLayer,
    assets: [AUDIO_ASSET],
    audio: {
      clips: [
        {
          id: 'clip-1',
          assetId: 'asset-audio-1',
          name: 'tone.wav',
          compositionId: withLayer.compositions[0]!.id as string,
          startFrame: 0,
          gain: 1,
          muted: false,
          analysis: { ...DEFAULT_AUDIO_ANALYSIS },
        },
      ],
      bindings,
    },
  };
}

const issuesOf = (doc: unknown): string[] => {
  const result = validateProjectDocument(doc);
  return result.ok ? [] : result.issues.map((i) => `${i.path}: ${i.message}`);
};

describe('audio documents validate', () => {
  it('accepts a project with one audio asset, one clip and one binding', () => {
    expect(issuesOf(audioProject())).toEqual([]);
  });

  it('round-trips through serialize and deserialize with the analysis settings intact', () => {
    /**
     * The load-path test first. A project that saves and cannot be read back is the worst
     * defect this project has produced, and it is invisible to write-only tests.
     */
    const original = audioProject();
    const reloaded = deserializeProject(serializeProject(original));
    expect(reloaded.ok, reloaded.ok ? '' : JSON.stringify(reloaded.error)).toBe(true);
    if (!reloaded.ok) return;
    expect(reloaded.document.audio?.clips).toHaveLength(1);
    expect(reloaded.document.audio?.bindings).toHaveLength(1);
    expect(reloaded.document.audio?.clips[0]?.analysis.fftSize).toBe(DEFAULT_AUDIO_ANALYSIS.fftSize);
    expect(reloaded.document.audio?.bindings[0]?.feature.kind).toBe('amplitude');
    expect(reloaded.document.assets?.[0]?.kind).toBe('audio');
    // Saving the reloaded document produces the same bytes as saving the original.
    expect(serializeProject(reloaded.document)).toBe(serializeProject(original));
  });

  it('accepts an audio asset with zero dimensions but rejects a visual asset with them', () => {
    // The distinction that would have made every audio asset unloadable under the old rule.
    expect(issuesOf(audioProject())).toEqual([]);
    const bad = { ...audioProject(), assets: [{ ...AUDIO_ASSET, kind: 'image' as const }] };
    expect(issuesOf(bad).join(' ')).toMatch(/positive number for visual media/);
  });

  it('rejects a binding whose layer does not exist', () => {
    const issues = issuesOf(audioProject([binding({ layerId: 'nope' })]));
    expect(issues.join(' ')).toMatch(/no layer with id “nope”/);
  });

  it('rejects a binding whose asset does not exist', () => {
    const issues = issuesOf(audioProject([binding({ feature: { audioAssetId: 'missing', kind: 'amplitude' } })]));
    expect(issues.join(' ')).toMatch(/no audio asset with id “missing”/);
  });

  it('rejects two bindings driving the same property', () => {
    const issues = issuesOf(audioProject([binding(), binding({ id: 'b2', name: 'Second' })]));
    expect(issues.join(' ')).toMatch(/already driven by another binding/);
  });

  it('rejects a band binding without a band index, and a band index on a non-band', () => {
    const missing = issuesOf(audioProject([binding({ feature: { audioAssetId: 'asset-audio-1', kind: 'band' } })]));
    expect(missing.join(' ')).toMatch(/band features require a non-negative integer bandIndex/);

    const spurious = issuesOf(
      audioProject([binding({ feature: { audioAssetId: 'asset-audio-1', kind: 'amplitude', bandIndex: 3 } })]),
    );
    expect(spurious.join(' ')).toMatch(/bandIndex is only valid on band features/);
  });

  it('rejects a property the animation system does not animate', () => {
    const issues = issuesOf(audioProject([binding({ property: 'transform.colourRed' })]));
    expect(issues.join(' ')).toMatch(/must be one of transform\.x/);
  });

  it('rejects an fftSize that is not a power of two', () => {
    const doc = audioProject();
    const bad = {
      ...doc,
      audio: {
        ...doc.audio!,
        clips: [{ ...doc.audio!.clips[0]!, analysis: { ...DEFAULT_AUDIO_ANALYSIS, fftSize: 1000 } }],
      },
    };
    expect(issuesOf(bad).join(' ')).toMatch(/power of two/);
  });

  it('rejects a smoothing value outside 0..1', () => {
    const issues = issuesOf(audioProject([binding({ mapping: { ...DEFAULT_BINDING_MAPPING, smoothing: 2 } })]));
    expect(issues.join(' ')).toMatch(/must be within 0\.\.1/);
  });

  it('rejects a clip referencing an asset that is not in the project', () => {
    const doc = audioProject();
    const bad = { ...doc, audio: { ...doc.audio!, clips: [{ ...doc.audio!.clips[0]!, assetId: 'gone' }] } };
    expect(issuesOf(bad).join(' ')).toMatch(/no asset with id “gone”/);
  });

  it('keeps a project with no audio valid, with no empty arrays required', () => {
    // "No audio" is absence, not an empty clips array plus an empty bindings array.
    const plain = createProject({ name: 'No audio' });
    expect(issuesOf(plain)).toEqual([]);
    expect(plain.audio).toBeUndefined();
  });
});

describe('the fixture writer produces importable audio', () => {
  it('writes a WAV whose declared length matches its bytes', () => {
    // 0.5 s at 8 kHz is 4 000 frames, so 8 000 data bytes in mono 16-bit.
    const frames = 4000;
    const channels = [tone(440, 0.5, 8000, 0.8)];
    expect(channels[0]!.length).toBe(frames);

    const bytes = writeWavPcm16(channels, 8000);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // RIFF size is the total minus the 8-byte RIFF/WAVE header.
    expect(view.getUint32(4, true)).toBe(bytes.length - 8);
    expect(view.getUint32(40, true)).toBe(frames * 2);
    expect(bytes.length).toBe(44 + frames * 2);
  });
});
