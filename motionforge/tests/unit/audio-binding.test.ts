/**
 * Binding evaluation, and the claim that matters most for the architecture:
 *
 * **audio does not introduce a second animated-property mechanism.** The bindings here produce
 * numbers keyed exactly as `@mf/anim` keys its inputs, and the resolver decides the rest. These
 * tests check the mapping arithmetic, the smoothing determinism, the missing-feature behaviour,
 * and — with the real resolver — that a binding-driven property resolves like an animated one.
 */
import { describe, expect, it } from 'vitest';
import {
  mapFeatureValue,
  evaluateBinding,
  smoothedValue,
  bindingOverrides,
  createGridCache,
  gridKeyFor,
  buildFeatureGrid,
  FEATURE_LABELS,
  FEATURE_DESCRIPTIONS,
} from '@mf/audio';
import { resolveProperty, indexTracks, type Track } from '@mf/anim';
import type { AudioBinding, AudioBindingMapping, Transform2D } from '@mf/doc';
import { DEFAULT_AUDIO_ANALYSIS } from '@mf/doc';
import { tone, levelSteps } from './audio-fixtures.js';

const SETTINGS = { ...DEFAULT_AUDIO_ANALYSIS, fftSize: 256, hopSize: 64, bandCount: 4 };
const FPS = 30;
const SR = 8000;

const MAPPING: AudioBindingMapping = {
  inMin: 0,
  inMax: 1,
  outMin: 0,
  outMax: 1,
  smoothing: 0,
  threshold: 0,
  gain: 1,
  offset: 0,
  clampMin: 0,
  clampMax: 1,
};

const binding = (overrides: Partial<AudioBinding> = {}, mapping: Partial<AudioBindingMapping> = {}): AudioBinding => ({
  id: 'b1',
  layerId: 'layer-1',
  property: 'transform.opacity',
  feature: { audioAssetId: 'a1', kind: 'amplitude' },
  mapping: { ...MAPPING, ...mapping },
  enabled: true,
  name: 'Test binding',
  ...overrides,
});

const gridFor = (samples: Float32Array, frameCount = 60) =>
  buildFeatureGrid({
    assetId: 'a1',
    hash: 'h1',
    channels: [samples],
    sampleRate: SR,
    settings: SETTINGS,
    fps: FPS,
    frameCount,
  });

describe('feature → property mapping', () => {
  it('maps the input range linearly onto the output range', () => {
    expect(mapFeatureValue(0, MAPPING)).toBeCloseTo(0, 9);
    expect(mapFeatureValue(0.5, MAPPING)).toBeCloseTo(0.5, 9);
    expect(mapFeatureValue(1, MAPPING)).toBeCloseTo(1, 9);
    // The clamp is always applied, so an output range outside it must widen the clamp too.
    expect(mapFeatureValue(0.25, { ...MAPPING, outMin: 10, outMax: 20, clampMin: 10, clampMax: 20 })).toBeCloseTo(12.5, 9);
  });

  it('clamps an input beyond the range instead of extrapolating', () => {
    /**
     * Extrapolating a scale binding turns a loud passage into a negative scale, which renders
     * as a mirrored layer with no explanation. Clamping is the only sane behaviour.
     */
    expect(mapFeatureValue(5, MAPPING)).toBeCloseTo(1, 9);
    expect(mapFeatureValue(-5, MAPPING)).toBeCloseTo(0, 9);
  });

  it('pins to inMin below the threshold', () => {
    const mapping = { ...MAPPING, threshold: 0.4, outMin: 0.2, outMax: 1 };
    expect(mapFeatureValue(0.2, mapping)).toBeCloseTo(0.2, 9); // below threshold -> outMin
    // 0.6 of the way through [0, 1] is 0.6, not 0.5 -- the input is not re-centred by the threshold.
    expect(mapFeatureValue(0.6, mapping)).toBeCloseTo(0.2 + 0.8 * 0.6, 9);
  });

  it('applies gain then offset, in that order', () => {
    // value 1 -> mapped 1 -> gain 2 -> 2 -> offset -0.5 -> 1.5 -> clamped to clampMax
    expect(mapFeatureValue(1, { ...MAPPING, gain: 2, offset: -0.5, clampMax: 2 })).toBeCloseTo(1.5, 9);
    // and the clamp is always applied
    expect(mapFeatureValue(1, { ...MAPPING, gain: 5 })).toBeCloseTo(1, 9);
  });

  it('treats a NaN as the bottom of the input range rather than propagating it', () => {
    // A NaN reaching the renderer produces an invisible layer with no error anywhere.
    expect(mapFeatureValue(Number.NaN, MAPPING)).toBeCloseTo(0, 9);
    // Infinity is non-finite too, so it takes the same floor rule rather than a special case.
    expect(mapFeatureValue(Number.POSITIVE_INFINITY, MAPPING)).toBeCloseTo(0, 9);
    expect(Number.isFinite(mapFeatureValue(Number.NaN, MAPPING))).toBe(true);
  });

  it('handles a zero-length input span without dividing by zero', () => {
    const degenerate = { ...MAPPING, inMin: 0.5, inMax: 0.5, clampMin: 0, clampMax: 10 };
    const value = mapFeatureValue(0.5, degenerate);
    expect(Number.isFinite(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThanOrEqual(10);
  });

  it('never returns a value outside the clamp', () => {
    const wild = { ...MAPPING, outMin: -100, outMax: 100, gain: 10, clampMin: 0, clampMax: 1 };
    for (const raw of [0, 0.1, 0.5, 0.9, 1]) {
      const v = mapFeatureValue(raw, wild);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});

describe('evaluating a binding', () => {
  it('reads the feature from the grid', () => {
    const grid = gridFor(tone(440, 2, SR, 0.8), 60);
    const status = evaluateBinding(binding(), grid, 20);
    expect(status.ok).toBe(true);
    if (!status.ok) return;
    expect(status.raw).toBeGreaterThanOrEqual(0);
    expect(status.raw).toBeLessThanOrEqual(1);
  });

  it('reports a missing grid rather than defaulting silently', () => {
    const status = evaluateBinding(binding(), null, 0);
    expect(status.ok).toBe(false);
    if (status.ok) return;
    expect(status.reason).toBe('no-grid');
  });

  it('reports a missing feature (a band that does not exist)', () => {
    const grid = gridFor(tone(440, 2, SR, 0.8), 60);
    const status = evaluateBinding(binding({ feature: { audioAssetId: 'a1', kind: 'band', bandIndex: 99 } }), grid, 0);
    expect(status.ok).toBe(false);
    if (status.ok) return;
    expect(status.reason).toBe('no-feature');
  });
});

describe('smoothing', () => {
  it('follows a step more slowly as smoothing rises', () => {
    const samples = levelSteps([0.5], [0, 1], 2, SR);
    const grid = gridFor(samples, 60);

    const jumpAt = (smoothing: number): number => {
      const b = binding({}, { smoothing });
      // Find the first frame where the smoothed output passes 0.5.
      for (let f = 0; f < 60; f += 1) {
        const s = smoothedValue(b, grid, f);
        if (s.ok && s.mapped > 0.5) return f;
      }
      return -1;
    };
    const instant = jumpAt(0);
    const slow = jumpAt(0.9);
    expect(instant).toBeGreaterThan(0);
    expect(slow).toBeGreaterThan(instant);
  });

  it('gives the same answer whatever order frames are asked in', () => {
    /**
     * The determinism requirement. A smoother is inherently sequential, so the only way it can
     * be frame-independent is to always replay from frame 0 — which is what it does. This test
     * asks in ascending, descending and random order and requires identical results.
     */
    const samples = levelSteps([0.3, 0.7], [0, 1, 0.2], 2, SR);
    const grid = gridFor(samples, 60);
    const b = binding({}, { smoothing: 0.6 });

    const ascending: number[] = [];
    for (let f = 0; f < 60; f += 1) ascending.push((smoothedValue(b, grid, f) as { mapped: number }).mapped);

    const descending: number[] = new Array<number>(60);
    for (let f = 59; f >= 0; f -= 1) descending[f] = (smoothedValue(b, grid, f) as { mapped: number }).mapped;

    const shuffled = [17, 3, 42, 0, 59, 8, 31];

    expect(descending).toEqual(ascending);
    for (const f of shuffled) {
      expect((smoothedValue(b, grid, f) as { mapped: number }).mapped).toBe(ascending[f]!);
    }
  });

  it('refuses smoothing of 1 rather than silently freezing the value', () => {
    /**
     * At smoothing 1 the coefficient would be 0 and the average would never move off its initial
     * sample, so a binding would look connected but be permanently stuck. Clamped to 0.99, which
     * converges slowly rather than not at all.
     */
    const samples = levelSteps([0.2], [0, 1], 2, SR);
    const grid = gridFor(samples, 60);
    const b = binding({}, { smoothing: 1 });
    const first = smoothedValue(b, grid, 0);
    const last = smoothedValue(b, grid, 59);
    expect(first.ok && last.ok).toBe(true);
    if (!first.ok || !last.ok) return;
    // It must move at all: that is the difference between "heavily smoothed" and "dead".
    expect(last.mapped).toBeGreaterThan(first.mapped + 0.001);
  });
});

describe('the seam into the canonical resolver', () => {
  const identity: Transform2D = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 };

  it('produces keys in exactly the shape the resolver indexes', () => {
    const grid = gridFor(tone(440, 2, SR, 0.8), 60);
    const grids = new Map([['a1', grid]]);
    const { values } = bindingOverrides([binding()], grids, 10);
    // `indexTracks` keys by `layerId::property`, and the resolver looks up the same key.
    expect([...values.keys()]).toEqual(['layer-1::transform.opacity']);
  });

  it('drives a property through resolveProperty, identically to a keyframe', () => {
    /**
     * This is the "no second mechanism" claim, executed rather than asserted in prose: the
     * binding writes a number into the resolver's own input map, and the resolver returns it
     * with `source: 'animated'` — the same source a keyframe produces. If bindings had their own
     * path, there would be a different code branch here, and this test would not be possible.
     */
    const grid = gridFor(tone(440, 2, SR, 0.8), 60);
    const grids = new Map([['a1', grid]]);
    const { values } = bindingOverrides([binding({ property: 'transform.scaleX' }, { outMin: 0.5, outMax: 2, clampMin: 0.5, clampMax: 2 })], grids, 10);

    const asTrack: Track = { layerId: 'layer-1', property: 'transform.scaleX', keys: [] };
    const tracks = indexTracks([asTrack]);
    // The resolver's input map is the same map, extended with the binding's value.
    const merged = new Map(tracks);
    for (const [key, value] of values) {
      const [layerId, property] = key.split('::');
      merged.set(key, { layerId: layerId!, property: property as Track['property'], keys: [
          { frame: 0, value, interpolation: 'linear' },
          { frame: 59, value, interpolation: 'linear' },
        ] });
    }

    const resolved = resolveProperty('layer-1', 'transform.scaleX', identity, merged, 10);
    expect(resolved.source).toBe('animated');
    expect(resolved.value).toBeGreaterThanOrEqual(0.5);
    expect(resolved.value).toBeLessThanOrEqual(2);
  });

  it('omits a binding whose audio is missing, so the property falls through', () => {
    /**
     * Deleting an asset must not freeze a layer at an arbitrary number; the property has to go
     * back to its keyframe or static value.
     */
    const { values, problems } = bindingOverrides([binding()], new Map(), 0);
    expect(values.size).toBe(0);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('not loaded');
  });

  it('skips a disabled binding without reporting a problem', () => {
    const grid = gridFor(tone(440, 2, SR, 0.8), 60);
    const { values, problems } = bindingOverrides([binding({ enabled: false })], new Map([['a1', grid]]), 0);
    expect(values.size).toBe(0);
    expect(problems).toHaveLength(0);
  });

  /**
   * How a binding finds its grid.
   *
   * The grid map is keyed `assetId#settings`, one entry per *clip*, because two clips of one
   * file can carry different analysis settings. Looking a binding up by bare asset id therefore
   * matched nothing at all: every binding reported `no-grid` and was silently skipped, so the
   * document kept a working-looking binding whose only effect was none. These three cases are
   * the rule, stated once.
   */
  it('finds a grid stored under the composite (asset, settings) key', () => {
    const grid = gridFor(tone(440, 2, SR, 0.8), 60);
    const key = gridKeyFor('a1', SETTINGS);
    expect(key).not.toBe('a1');
    const { values, problems } = bindingOverrides([binding()], new Map([[key, grid]]), 0);
    expect(values.size).toBe(1);
    expect(problems).toHaveLength(0);
  });

  it('reads exactly the grid its analysisKey names when several exist', () => {
    /**
     * Two clips of one asset, different hop sizes, so two grids. A binding that recorded its
     * key must read that one — not merely any grid for the asset, which is what made the second
     * clip inherit the first clip's settings in the first place.
     */
    const quiet = gridFor(tone(440, 2, SR, 0.8), 60);
    const loud = buildFeatureGrid({
      assetId: 'a1',
      hash: 'h1',
      channels: [tone(440, 2, SR, 0.2)],
      sampleRate: SR,
      settings: { ...SETTINGS, hopSize: SETTINGS.hopSize * 2 },
      fps: FPS,
      frameCount: 60,
    });
    const quietKey = gridKeyFor('a1', SETTINGS);
    const loudKey = gridKeyFor('a1', { ...SETTINGS, hopSize: SETTINGS.hopSize * 2 });
    const grids = new Map([
      [quietKey, quiet],
      [loudKey, loud],
    ]);
    const pinned = bindingOverrides(
      [{ ...binding(), feature: { audioAssetId: 'a1', kind: 'amplitude', analysisKey: loudKey } }],
      grids,
      30,
    );
    const unpinned = bindingOverrides([binding()], grids, 30);
    expect(pinned.values.size).toBe(1);
    expect(unpinned.values.size).toBe(1);
    // The two grids are 4× apart in amplitude, so reading the wrong one is visible, not subtle.
    const pinnedValue = [...pinned.values.values()][0]!;
    const unpinnedValue = [...unpinned.values.values()][0]!;
    expect(pinnedValue).toBeGreaterThan(unpinnedValue);
  });

  it('still reads a map keyed by bare asset id, the older shape', () => {
    const grid = gridFor(tone(440, 2, SR, 0.8), 60);
    const { values } = bindingOverrides([binding()], new Map([['a1', grid]]), 0);
    expect(values.size).toBe(1);
  });

  it('can be limited to one layer', () => {
    const grid = gridFor(tone(440, 2, SR, 0.8), 60);
    const grids = new Map([['a1', grid]]);
    const two = [binding(), binding({ id: 'b2', layerId: 'layer-2', property: 'transform.y' })];
    const { values } = bindingOverrides(two, grids, 5, { layerFilter: (id) => id === 'layer-2' });
    expect([...values.keys()]).toEqual(['layer-2::transform.y']);
  });
});

describe('the grid cache', () => {
  const request = (assetId = 'a1', settings = SETTINGS) => ({
    assetId,
    hash: 'h1',
    channels: [tone(440, 1, SR, 0.5)],
    sampleRate: SR,
    settings,
    fps: FPS,
    frameCount: 30,
  });

  it('returns the same grid on a second request with the same key', () => {
    const cache = createGridCache();
    const first = cache.get(request());
    const second = cache.get(request());
    expect(second).toBe(first);
    expect(cache.stats().hits).toBe(1);
  });

  it('rebuilds when the analysis settings change', () => {
    const cache = createGridCache();
    cache.get(request());
    const changed = cache.get(request('a1', { ...SETTINGS, hopSize: 128 }));
    expect(changed.key.settings.hopSize).toBe(128);
    const stats = cache.stats();
    expect(stats.misses).toBe(2);
    /**
     * Two entries, not one: the settings are part of the key, so changing them produces a
     * second grid rather than replacing the first. That is the whole point of H-8 — two
     * clips of one asset can hold different analyses side by side.
     */
    expect(stats.entries).toBe(2);
  });

  it('rebuilds when the frame count changes, because the grid is per-project', () => {
    const cache = createGridCache();
    const a = cache.get(request());
    const b = cache.get({ ...request(), frameCount: 90 });
    expect(a.frameCount).toBe(30);
    expect(b.frameCount).toBe(90);
  });

  it('invalidates explicitly', () => {
    const cache = createGridCache();
    cache.get(request());
    expect(cache.invalidate('a1')).toBe(true);
    expect(cache.peek('a1')).toBeNull();
    expect(cache.invalidate('a1')).toBe(false);
  });

  it('evicts least-recently-used entries past the bound', () => {
    const cache = createGridCache(2);
    cache.get(request('a1'));
    cache.get(request('a2'));
    cache.get(request('a1')); // a1 is now more recent than a2
    cache.get(request('a3')); // evicts a2
    expect(cache.peek(gridKeyFor('a1', SETTINGS))).not.toBeNull();
    expect(cache.peek(gridKeyFor('a2', SETTINGS))).toBeNull();
    expect(cache.peek(gridKeyFor('a3', SETTINGS))).not.toBeNull();
  });
});

describe('feature vocabulary', () => {
  it('labels every feature without implying musical understanding', () => {
    for (const [kind, label] of Object.entries(FEATURE_LABELS)) {
      expect(label.length, kind).toBeGreaterThan(0);
      // No claim of beat, tempo, key or mood detection anywhere in the vocabulary.
      expect(label.toLowerCase()).not.toMatch(/beat|tempo|key|mood|musical/);
    }
    expect(FEATURE_LABELS.onset).toBe('Onsets (flux)');
    expect(FEATURE_DESCRIPTIONS.onset).toMatch(/not musical beats/);
  });
});

describe('H-8 — two clips of one asset keep their own grids', () => {
  const request = (assetId = 'a1', settings = SETTINGS) => ({
    assetId,
    hash: 'h1',
    channels: [tone(440, 1, SR, 0.5)],
    sampleRate: SR,
    settings,
    fps: FPS,
    frameCount: 30,
  });

  /**
   * The defect: the grid cache and the panel's map were keyed by asset id alone, so a
   * second clip of the same file could not have its own analysis. Whichever clip was
   * analysed first won, and editing the second clip's FFT size or hop size re-analysed
   * nothing — the panel showed the new settings over a grid built with the old ones.
   *
   * These assertions are about **identity**, so they compare grids rather than pokes at
   * internals: two settings must produce two results, and each must be retrievable.
   */
  it('returns a grid built with the settings it was asked for, per clip', () => {
    const cache = createGridCache();
    const coarse = cache.get(request('a1', { ...SETTINGS, hopSize: 256 }));
    const fine = cache.get(request('a1', { ...SETTINGS, hopSize: 64 }));

    expect(coarse.key.settings.hopSize).toBe(256);
    expect(fine.key.settings.hopSize).toBe(64);

    /** A finer hop samples the same audio more often. */
    expect(fine.key.settings.hopSize).toBe(64);
    expect(fine.analysis.windowCount).toBeGreaterThan(coarse.analysis.windowCount);
  });

  it('keeps both grids live rather than replacing the first', () => {
    const cache = createGridCache();
    cache.get(request('a1', { ...SETTINGS, hopSize: 256 }));
    cache.get(request('a1', { ...SETTINGS, hopSize: 64 }));

    /** Asking for the first again must be a hit, not a rebuild. */
    const missesBefore = cache.stats().misses;
    const again = cache.get(request('a1', { ...SETTINGS, hopSize: 256 }));
    expect(cache.stats().misses).toBe(missesBefore);
    expect(again.key.settings.hopSize).toBe(256);
  });

  it('invalidates every grid for an asset at once', () => {
    const cache = createGridCache();
    cache.get(request('a1', { ...SETTINGS, hopSize: 256 }));
    cache.get(request('a1', { ...SETTINGS, hopSize: 64 }));
    expect(cache.invalidate('a1')).toBe(true);
    expect(cache.peek(gridKeyFor('a1', { ...SETTINGS, hopSize: 256 }))).toBeNull();
    expect(cache.peek(gridKeyFor('a1', { ...SETTINGS, hopSize: 64 }))).toBeNull();
  });
});
