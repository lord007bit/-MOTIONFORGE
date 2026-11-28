/**
 * Audio-reactive evaluation, through the real evaluator.
 *
 * The claim under test is not "bindingValues is accepted". It is that a binding changes what
 * `evaluateFrame` produces — the emitted IR — the same way a keyframe does, that it is
 * deterministic frame to frame regardless of evaluation order, and that its absence changes
 * nothing about a document that has no audio.
 */
import { describe, expect, it } from 'vitest';
import { evaluateFrame } from '@mf/eval';
import {
  addLayer,
  createProject,
  DEFAULT_AUDIO_ANALYSIS,
  DEFAULT_BINDING_MAPPING,
  type AudioBinding,
  type ProjectDocument,
} from '@mf/doc';
import { bindingOverrides, buildFeatureGrid, type FeatureGrid } from '@mf/audio';
import { levelSteps, tone } from './audio-fixtures.js';

const FPS = 30;
const SR = 8000;
const SETTINGS = { ...DEFAULT_AUDIO_ANALYSIS, fftSize: 256, hopSize: 64, bandCount: 4 };

function projectWithSolid(): ProjectDocument {
  const base = createProject({ name: 'Audio eval' });
  return addLayer(base, {
    ids: { next: () => 'layer-1' } as never,
    name: 'Solid 1',
    kind: 'solid',
    transform: { x: 100, y: 100, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
  });
}

const gridFor = (samples: Float32Array, frames = 120): FeatureGrid =>
  buildFeatureGrid({
    assetId: 'asset-audio-1',
    hash: 'h1',
    channels: [samples],
    sampleRate: SR,
    settings: SETTINGS,
    fps: FPS,
    frameCount: frames,
  });

const opacityBinding = (mapping: Partial<typeof DEFAULT_BINDING_MAPPING> = {}): AudioBinding => ({
  id: 'b1',
  layerId: 'layer-1',
  property: 'transform.opacity',
  feature: { audioAssetId: 'asset-audio-1', kind: 'amplitude' },
  mapping: { ...DEFAULT_BINDING_MAPPING, ...mapping },
  enabled: true,
  name: 'Amplitude → opacity',
});

/** Opacity of the first node in an evaluated frame. */
const opacityOf = (doc: ProjectDocument, frame: number, bindingValues?: ReadonlyMap<string, number>): number => {
  const result = evaluateFrame(doc, frame, bindingValues === undefined ? {} : { bindingValues });
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.detail);
  return result.frame.nodes[0]!.opacity;
};

describe('bindings reach the renderer', () => {
  const doc = projectWithSolid();

  it('leaves a document with no bindings exactly as it was', () => {
    // The identity: passing an empty map must not perturb anything.
    expect(opacityOf(doc, 10, new Map())).toBe(opacityOf(doc, 10));
    expect(opacityOf(doc, 10)).toBeCloseTo(1, 9);
  });

  it('applies a binding value to the layer it names', () => {
    const values = new Map([['layer-1::transform.opacity', 0.25]]);
    expect(opacityOf(doc, 10, values)).toBeCloseTo(0.25, 6);
  });

  it('ignores a malformed key instead of corrupting the layer', () => {
    const values = new Map([
      ['no-separator', 0.5],
      ['::transform.opacity', 0.5],
      ['layer-1::transform.opacity', Number.NaN],
    ]);
    expect(opacityOf(doc, 10, values)).toBeCloseTo(1, 6);
  });

  it('lets a binding override a keyframe on the same property, as documented', () => {
    /**
     * `BINDING_OVER_KEYFRAME`, asserted. The alternative precedence would leave an author
     * hunting for keys they do not remember authoring.
     */
    const existing = doc.compositions[0]!;
    const withKey: ProjectDocument = {
      ...doc,
      compositions: [
        {
          ...existing,
          tracks: [
            {
              // Reuse the real layer id, which is a branded type rather than a plain string.
              layerId: existing.layers[0]!.id,
              property: 'transform.opacity',
              keys: [
                { frame: 0, value: 1, interpolation: 'linear' },
                { frame: 100, value: 1, interpolation: 'linear' },
              ],
            },
          ],
        },
      ],
    };
    expect(opacityOf(withKey, 50)).toBeCloseTo(1, 6);
    expect(opacityOf(withKey, 50, new Map([['layer-1::transform.opacity', 0.3]]))).toBeCloseTo(0.3, 6);
  });

  it('drives opacity from a real grid, through bindingOverrides', () => {
    /**
     * The whole chain, from samples to emitted IR:
     * samples → analyse → grid → bindingOverrides → evaluateFrame → node.opacity.
     */
    const grid = gridFor(levelSteps([1.0], [0.05, 1.0], 4, SR), 120);
    const grids = new Map([['asset-audio-1', grid]]);
    const bindings = [opacityBinding()];

    const at = (frame: number): number => {
      const { values } = bindingOverrides(bindings, grids, frame);
      return opacityOf(doc, frame, values);
    };

    const quiet = at(5);
    const loud = at(100);
    // The fixture steps from a quiet tone to a loud one at 1.0 s = frame 30.
    expect(quiet).toBeLessThan(0.9);
    expect(loud).toBeGreaterThan(quiet);
  });

  it('gives the same value for a frame regardless of evaluation order', () => {
    /**
     * The frame-independence requirement, applied to the audio path. `bindingOverrides` is
     * called per frame exactly as the app calls it, and the results must not depend on which
     * frames were evaluated first — including with smoothing enabled, which is the case that
     * could plausibly go wrong.
     */
    const grid = gridFor(levelSteps([0.5, 1.5], [0.1, 1.0, 0.2], 4, SR), 120);
    const grids = new Map([['asset-audio-1', grid]]);
    const bindings = [opacityBinding({ smoothing: 0.7 })];

    const valueAt = (frame: number): number => {
      const { values } = bindingOverrides(bindings, grids, frame);
      return opacityOf(doc, frame, values);
    };

    const ascending = [10, 30, 60, 90].map(valueAt);
    const descending = [90, 60, 30, 10].map(valueAt).reverse();
    expect(descending).toEqual(ascending);

    // And evaluating the same frame twice in a row does not drift.
    expect(valueAt(60)).toBe(ascending[2]);
  });

  it('falls back to the static value when the audio is missing', () => {
    const bindings = [opacityBinding()];
    const { values } = bindingOverrides(bindings, new Map(), 20);
    expect(values.size).toBe(0);
    expect(opacityOf(doc, 20, values)).toBeCloseTo(1, 6);
  });

  /**
   * `bandCount: 4` between 40 Hz and 16 kHz gives bands of roughly 40–4 020, 4 020–8 000,
   * 8 000–11 980 and 11 980–16 000 Hz. A 1 kHz tone belongs in **band 0** — putting it in band 2
   * in the first version of this test measured an empty band and correctly read the minimum.
   */
  const bandBinding = (bandIndex: number): AudioBinding => ({
    id: 'b2',
    layerId: 'layer-1',
    property: 'transform.scaleX',
    feature: { audioAssetId: 'asset-audio-1', kind: 'band', bandIndex },
    mapping: { ...DEFAULT_BINDING_MAPPING, outMin: 1, outMax: 3, clampMin: 1, clampMax: 3 },
    enabled: true,
    name: 'Band → scale',
  });

  it('scales a layer from the band that actually contains the tone', () => {
    const grid = gridFor(tone(1000, 4, SR, 0.9), 120);
    const grids = new Map([['asset-audio-1', grid]]);
    const bindings: AudioBinding[] = [bandBinding(0)];
    const { values } = bindingOverrides(bindings, grids, 40);
    const result = evaluateFrame(doc, 40, { bindingValues: values });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    /**
     * The node's transform is a column-major 3x3. For an unrotated layer the x scale is
     * `m[0]` (the `c * sx` term with `c = cos 0 = 1`), so reading it back is reading the
     * scale the binding produced.
     */
    const matrix = result.frame.nodes[0]!.transform.m;
    const sx = matrix[0] as number;
    expect(sx).toBeGreaterThanOrEqual(1);
    expect(sx).toBeLessThanOrEqual(3);
    // A band containing the tone must have scaled above the minimum.
    expect(sx).toBeGreaterThan(1);
  });

  it('drives an empty band to the bottom of the mapping, not to NaN', () => {
    /**
     * A band with no energy at all has a normaliser of 0 and a flat zero grid. That must map to
     * `outMin` — a layer at rest — and not to a NaN that would make it vanish with no
     * explanation. This is the case the previous test accidentally measured.
     */
    const grid = gridFor(tone(1000, 4, SR, 0.9), 120);
    const grids = new Map([['asset-audio-1', grid]]);
    const { values } = bindingOverrides([bandBinding(3)], grids, 40);
    const plain = projectWithSolid();
    const opacityFree = evaluateFrame(plain, 40, { bindingValues: values });
    expect(opacityFree.ok).toBe(true);
    if (!opacityFree.ok) return;
    const sx = opacityFree.frame.nodes[0]!.transform.m[0] as number;
    expect(Number.isFinite(sx)).toBe(true);
    expect(sx).toBeCloseTo(1, 6);
  });
});
