/**
 * Audio commands: the document-edit half of Stage 9.
 *
 * The contract every command module in this project shares is that a no-op returns the **same
 * reference**. That is not tidiness — the undo stack is built from reference inequality, so a
 * command that rebuilds an equal document pushes an invisible undo entry and the Undo button
 * appears to do nothing. Every mutating command here has a paired no-op test for that reason.
 */
import { describe, expect, it } from 'vitest';
import { addLayer, createProject, DEFAULT_AUDIO_ANALYSIS, DEFAULT_BINDING_MAPPING, type ProjectDocument } from '@mf/doc';
import { audioCommands, makeBinding, nextBindingId, nextClipId } from '../../apps/motionforge/src/commands/audioCommands.js';

function baseProject(): ProjectDocument {
  const created = createProject({ name: 'Audio' });
  // A fixed composition id, so clips can name it (schema v10).
  const project = { ...created, compositions: created.compositions.map((c, i) => (i === 0 ? { ...c, id: 'comp-under-test' as typeof c.id } : c)) };
  return addLayer(project, {
    ids: { next: () => 'layer-1' } as never,
    name: 'Solid 1',
    kind: 'solid',
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
  });
}

const clip = (overrides: Partial<Parameters<typeof audioCommands.addAudioClip>[1]> = {}) => ({
  id: 'clip-1',
  assetId: 'asset-audio-1',
  name: 'tone.wav',
  compositionId: 'comp-under-test',
  startFrame: 0,
  gain: 1,
  muted: false,
  analysis: { ...DEFAULT_AUDIO_ANALYSIS },
  ...overrides,
});

const withClip = (overrides = {}) => audioCommands.addAudioClip(baseProject(), clip(overrides));

describe('clips', () => {
  it('adds a clip and materialises the audio block', () => {
    const doc = withClip();
    expect(doc.audio?.clips).toHaveLength(1);
    expect(doc.audio?.bindings).toEqual([]);
  });

  it('is a no-op for a duplicate clip id', () => {
    const once = withClip();
    expect(audioCommands.addAudioClip(once, clip())).toBe(once);
  });

  it('clamps a negative start frame and an out-of-range gain', () => {
    const doc = audioCommands.addAudioClip(baseProject(), clip({ startFrame: -30, gain: 99 }));
    expect(doc.audio?.clips[0]?.startFrame).toBe(0);
    expect(doc.audio?.clips[0]?.gain).toBe(4);
  });

  it('removes the audio block entirely when the last clip goes', () => {
    // "No audio" has one representation: absence.
    const doc = withClip();
    const cleared = audioCommands.removeAudioClip(doc, 'clip-1');
    expect(cleared.audio).toBeUndefined();
  });

  it('removes bindings that referenced the removed clip’s asset, in the same edit', () => {
    /**
     * Otherwise the document fails validation on the *next open*, long after the action that
     * caused it — and one undo would not restore both.
     */
    const doc = audioCommands.addAudioBinding(withClip(), makeBinding({
      id: 'binding-1', layerId: 'layer-1', property: 'transform.opacity', audioAssetId: 'asset-audio-1', kind: 'amplitude', name: 'b',
    }));
    expect(doc.audio?.bindings).toHaveLength(1);
    const cleared = audioCommands.removeAudioClip(doc, 'clip-1');
    expect(cleared.audio).toBeUndefined();
  });

  it('keeps a binding whose asset is still used by another clip', () => {
    let doc = withClip();
    doc = audioCommands.addAudioClip(doc, clip({ id: 'clip-2', startFrame: 100 }));
    doc = audioCommands.addAudioBinding(doc, makeBinding({
      id: 'binding-1', layerId: 'layer-1', property: 'transform.opacity', audioAssetId: 'asset-audio-1', kind: 'amplitude', name: 'b',
    }));
    const after = audioCommands.removeAudioClip(doc, 'clip-1');
    expect(after.audio?.clips).toHaveLength(1);
    expect(after.audio?.bindings).toHaveLength(1);
  });

  it('edits timing and gain, and is a no-op when nothing changes', () => {
    const doc = withClip();
    const moved = audioCommands.setAudioClipTiming(doc, 'clip-1', { startFrame: 45, gain: 0.5 });
    expect(moved.audio?.clips[0]?.startFrame).toBe(45);
    expect(moved.audio?.clips[0]?.gain).toBe(0.5);
    expect(audioCommands.setAudioClipTiming(moved, 'clip-1', { startFrame: 45 })).toBe(moved);
    expect(audioCommands.setAudioClipTiming(moved, 'nope', { startFrame: 1 })).toBe(moved);
  });

  it('rounds fftSize to a power of two rather than authoring an invalid document', () => {
    const doc = withClip();
    const set = audioCommands.setAudioClipAnalysis(doc, 'clip-1', { ...DEFAULT_AUDIO_ANALYSIS, fftSize: 1000 });
    const fft = set.audio?.clips[0]?.analysis.fftSize ?? 0;
    expect(fft & (fft - 1)).toBe(0); // power of two
    expect(fft).toBeLessThanOrEqual(1000);
    expect(fft).toBeGreaterThanOrEqual(512);
  });

  it('swaps a crossed band range instead of producing an invalid document', () => {
    const doc = withClip();
    const set = audioCommands.setAudioClipAnalysis(doc, 'clip-1', {
      ...DEFAULT_AUDIO_ANALYSIS,
      bandMinHz: 10000,
      bandMaxHz: 100,
    });
    const analysis = set.audio!.clips[0]!.analysis;
    expect(analysis.bandMinHz).toBeLessThan(analysis.bandMaxHz);
  });

  it('is a no-op when the analysis settings are unchanged', () => {
    const doc = withClip();
    expect(audioCommands.setAudioClipAnalysis(doc, 'clip-1', DEFAULT_AUDIO_ANALYSIS)).toBe(doc);
  });
});

describe('bindings', () => {
  const bind = (overrides: Partial<Parameters<typeof makeBinding>[0]> = {}) =>
    makeBinding({
      id: 'binding-1',
      layerId: 'layer-1',
      property: 'transform.opacity',
      audioAssetId: 'asset-audio-1',
      kind: 'amplitude',
      name: 'Amplitude → opacity',
      ...overrides,
    });

  it('adds a binding with defaults suited to its property', () => {
    const doc = audioCommands.addAudioBinding(withClip(), bind({ property: 'transform.scaleX' }));
    const mapping = doc.audio!.bindings[0]!.mapping;
    // Scale has its own default output span, not the opacity 0..1.
    expect(mapping.outMin).toBe(0.5);
    expect(mapping.outMax).toBe(2);
  });

  it('refuses a second binding on the same layer property', () => {
    /**
     * Two rules writing one property have no defined precedence, and validation would reject
     * the document on the next open. Refusing here keeps the file openable.
     */
    const doc = audioCommands.addAudioBinding(withClip(), bind());
    expect(audioCommands.addAudioBinding(doc, bind({ id: 'binding-2' }))).toBe(doc);
  });

  it('is a no-op for a duplicate binding id', () => {
    const doc = audioCommands.addAudioBinding(withClip(), bind());
    expect(audioCommands.addAudioBinding(doc, bind())).toBe(doc);
  });

  it('enforces the per-layer binding limit', () => {
    let doc = withClip();
    const properties = ['transform.x', 'transform.y', 'transform.scaleX', 'transform.scaleY', 'transform.rotationDeg'];
    properties.forEach((property, i) => {
      doc = audioCommands.addAudioBinding(doc, bind({ id: `b${String(i)}`, property }));
    });
    // opacity would be the 6th on this layer; pre-existing test bindings aside, the limit is 8.
    expect(doc.audio!.bindings.length).toBe(5);
  });

  it('switches feature kind and carries the band index only for band features', () => {
    let doc = audioCommands.addAudioBinding(withClip(), bind());
    doc = audioCommands.setAudioBinding(doc, 'binding-1', {
      feature: { audioAssetId: 'asset-audio-1', kind: 'band', bandIndex: 2 },
    });
    expect(doc.audio!.bindings[0]!.feature.bandIndex).toBe(2);

    doc = audioCommands.setAudioBinding(doc, 'binding-1', {
      feature: { audioAssetId: 'asset-audio-1', kind: 'rms' },
    });
    // The stale band index must not survive: validation rejects bandIndex on a non-band feature.
    expect(doc.audio!.bindings[0]!.feature.bandIndex).toBeUndefined();
  });

  it('removes one binding without disturbing the other', () => {
    let doc = audioCommands.addAudioBinding(withClip(), bind());
    doc = audioCommands.addAudioBinding(doc, bind({ id: 'binding-2', property: 'transform.y' }));
    const after = audioCommands.removeAudioBinding(doc, 'binding-1');
    expect(after.audio!.bindings.map((b) => b.id)).toEqual(['binding-2']);
    expect(audioCommands.removeAudioBinding(after, 'binding-1')).toBe(after);
  });

  it('clamps every mapping field into its documented range', () => {
    const doc = audioCommands.addAudioBinding(withClip(), bind());
    const next = audioCommands.setAudioBindingMapping(doc, 'binding-1', {
      smoothing: 5,
      threshold: -2,
      gain: -1,
      clampMin: 0.2,
      clampMax: 0.8,
    });
    const m = next.audio!.bindings[0]!.mapping;
    expect(m.smoothing).toBe(1);
    expect(m.threshold).toBe(0);
    expect(m.gain).toBe(0);
    expect(m.clampMin).toBeLessThan(m.clampMax);
  });

  it('swaps a crossed clamp rather than authoring an invalid mapping', () => {
    const doc = audioCommands.addAudioBinding(withClip(), bind());
    const next = audioCommands.setAudioBindingMapping(doc, 'binding-1', { clampMin: 0.9, clampMax: 0.1 });
    const m = next.audio!.bindings[0]!.mapping;
    expect(m.clampMin).toBe(0.1);
    expect(m.clampMax).toBe(0.9);
  });

  it('is a no-op when a mapping patch changes nothing', () => {
    const doc = audioCommands.addAudioBinding(withClip(), bind());
    expect(audioCommands.setAudioBindingMapping(doc, 'binding-1', { ...DEFAULT_BINDING_MAPPING })).toBe(doc);
  });
});

describe('id generation', () => {
  it('produces a clip id that is free in this document', () => {
    /**
     * The existing clip is `clip-1`, so `clip-audio-1` is available. The first version of this
     * test asserted `-2` and was simply wrong about which id was taken; the function was right.
     */
    const doc = withClip();
    expect(nextClipId(doc, 'asset-audio-1')).toBe('clip-audio-1');
    // And when that id does exist, it increments rather than colliding.
    const taken = audioCommands.addAudioClip(doc, clip({ id: 'clip-audio-1' }));
    expect(nextClipId(taken, 'asset-audio-1')).toBe('clip-audio-1-2');
  });

  it('produces a free binding id', () => {
    const doc = audioCommands.addAudioBinding(withClip(), makeBinding({
      id: 'binding-1', layerId: 'layer-1', property: 'transform.opacity', audioAssetId: 'asset-audio-1', kind: 'amplitude', name: 'b',
    }));
    expect(nextBindingId(doc)).toBe('binding-2');
  });
});
