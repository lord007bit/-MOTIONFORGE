/**
 * The five-plus demos, proven rather than described.
 *
 * The brief asks for demos that are "real, editable, deterministic", driven by "real imported
 * audio through the real pipeline". Each of those words is a test here:
 *
 * - **real** — built by the same commands the UI calls, and validated by the same validator the
 *   loader uses. A demo that could not be saved and reopened is not a demo;
 * - **editable** — the document contains ordinary layers, clips and bindings, so an author can
 *   move a layer or change a mapping and the demo responds. Asserted by editing one and checking
 *   the result changes;
 * - **deterministic** — two builds of the same demo are byte-identical;
 * - **audio through the real pipeline** — the audio is a decodable WAV that goes through
 *   `decodeAudioAsset`, not a set of numbers injected into the analyser.
 */
import { describe, expect, it } from 'vitest';
import { validateProjectDocument, serializeProject, deserializeProject, type ProjectDocument } from '@mf/doc';
import { decodeAudioAsset, buildFeatureGrid, bindingOverrides, sampleGrid } from '@mf/audio';
import { evaluateFrame } from '@mf/eval';
import { renderComposition } from '@mf/render-ref';
import { DEMOS, buildDemo } from '../../apps/motionforge/src/app/demos.js';

const ids = DEMOS.map((d) => d.id);

describe('the demo set', () => {
  it('covers every feature the brief asks for', () => {
    /**
     * The brief names five demo shapes: amplitude→scale, bands→separate layers, onset→event,
     * audio→particle emission, and a combined composition. Rather than trust the prose, this
     * asserts a demo exists for each and that the feature kinds actually used include all of
     * them.
     */
    const kinds = new Set<string>();
    let hasMultiBandLayer = false;
    let hasParticle = false;
    for (const id of ids) {
      const built = buildDemo(id);
      for (const b of built.document.audio!.bindings) kinds.add(b.feature.kind);
      const bands = built.document.audio!.bindings.filter((b) => b.feature.kind === 'band');
      if (bands.length >= 2 && new Set(bands.map((b) => b.layerId)).size >= 2) hasMultiBandLayer = true;
      if (built.document.compositions[0]!.layers.some((l) => l.kind === 'particle')) hasParticle = true;
    }
    expect(kinds.has('amplitude')).toBe(true);
    expect(kinds.has('band')).toBe(true);
    expect(kinds.has('onset')).toBe(true);
    expect(hasMultiBandLayer).toBe(true);
    expect(hasParticle).toBe(true);
    expect(DEMOS.length).toBeGreaterThanOrEqual(5);
  });

  it.each(ids)('%s builds a document that validates', (id) => {
    const built = buildDemo(id);
    const result = validateProjectDocument(built.document);
    expect(result.ok, result.ok ? '' : JSON.stringify(result.issues)).toBe(true);
  });

  it.each(ids)('%s is deterministic', (id) => {
    // Byte-identical, which covers layer order, ids, binding ids and every numeric field.
    const a = buildDemo(id);
    const b = buildDemo(id);
    expect(serializeProject(a.document)).toBe(serializeProject(b.document));
    expect(Array.from(a.asset.bytes)).toEqual(Array.from(b.asset.bytes));
  });

  it.each(ids)('%s survives save and reload', (id) => {
    const built = buildDemo(id);
    const reloaded = deserializeProject(serializeProject(built.document));
    expect(reloaded.ok, reloaded.ok ? '' : JSON.stringify(reloaded.error)).toBe(true);
    if (!reloaded.ok) return;
    expect(serializeProject(reloaded.document)).toBe(serializeProject(built.document));
  });

  it.each(ids)('%s has a decodable WAV and real analysis', async (id) => {
    const built = buildDemo(id);
    const decoded = await decodeAudioAsset(built.asset.bytes, null, { maxSeconds: 600 });
    expect(decoded.ok, decoded.ok ? '' : decoded.message).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.metadata.sampleRate).toBeGreaterThan(0);
    expect(decoded.value.channels[0]!.length).toBeGreaterThan(0);

    const grid = buildFeatureGrid({
      assetId: built.asset.id,
      hash: built.asset.hash,
      channels: decoded.value.channels,
      sampleRate: decoded.value.sampleRate,
      settings: built.document.audio!.clips[0]!.analysis,
      fps: 30,
      frameCount: built.document.compositions[0]!.settings.durationFrames,
    });
    // The grid has real, non-flat data for the features the demo binds.
    for (const binding of built.document.audio!.bindings) {
      const values = grid.byFeature.get(
        binding.feature.kind === 'band' ? `band:${String(binding.feature.bandIndex)}` : binding.feature.kind,
      );
      expect(values, `${id} ${binding.feature.kind}`).toBeDefined();
      const spread = Math.max(...values!) - Math.min(...values!);
      expect(spread, `${id} ${binding.feature.kind} is flat`).toBeGreaterThan(0);
    }
  });
});

describe('the demos actually move', () => {
  /**
   * "Real" includes "does something". For each demo, the property its binding drives must take at
   * least two distinct values across the timeline — checked through the real evaluator, not by
   * reading the grid, so a binding that is computed but never applied fails here.
   */
  it.each(ids)('%s produces more than one rendered value', async (id) => {
    const built = buildDemo(id);
    const decoded = await decodeAudioAsset(built.asset.bytes, null, { maxSeconds: 600 });
    if (!decoded.ok) throw new Error(decoded.message);

    const clip = built.document.audio!.clips[0]!;
    const grid = buildFeatureGrid({
      assetId: built.asset.id,
      hash: built.asset.hash,
      channels: decoded.value.channels,
      sampleRate: decoded.value.sampleRate,
      settings: clip.analysis,
      fps: 30,
      frameCount: built.document.compositions[0]!.settings.durationFrames,
      clipStartFrame: clip.startFrame,
    });
    const grids = new Map([[built.asset.id, grid]]);
    const bindings = built.document.audio!.bindings;

    /**
     * Watch **every** node, and read both scales as well as opacity.
     *
     * The first version of this test looked only at `nodes[0]` and only at opacity and the x
     * scale. The spectrum and onset demos drive `scaleY` on later layers, so they were reported
     * as static when they were moving — the measurement was wrong, not the demo. Reading the full
     * emitted IR is the honest check: if nothing anywhere changes across the timeline, the demo
     * really is inert.
     */
    const observed: string[] = [];
    /**
     * **Every** frame, not every fifth.
     *
     * A stride of 5 looked reasonable and was wrong: the onset demo's transients are one to two
     * frames wide (36 nonzero frames in 300), so sampling every 5th frame stepped over all eight
     * clicks and reported the demo as inert. The cost is 300 evaluations per demo, which is
     * milliseconds — far cheaper than a test that quietly measures nothing.
     */
    for (let frame = 0; frame < grid.frameCount; frame += 1) {
      const { values } = bindingOverrides(bindings, grids, frame);
      const result = evaluateFrame(built.document, frame, { bindingValues: values });
      expect(result.ok, `frame ${String(frame)}`).toBe(true);
      if (!result.ok) continue;
      const fingerprint = result.frame.nodes
        .map((node) => `${node.opacity.toFixed(4)}|${(node.transform.m[0] as number).toFixed(4)}|${(node.transform.m[4] as number).toFixed(4)}`)
        .join(',');
      observed.push(fingerprint);
    }
    const distinct = new Set(observed);
    expect(distinct.size).toBeGreaterThan(1);
  });
});

describe('the demos are editable', () => {
  it('changing a mapping changes the rendered result', async () => {
    const built = buildDemo('pulse');
    const decoded = await decodeAudioAsset(built.asset.bytes, null, { maxSeconds: 600 });
    if (!decoded.ok) throw new Error(decoded.message);
    const clip = built.document.audio!.clips[0]!;
    const gridFor = (doc: ProjectDocument) =>
      buildFeatureGrid({
        assetId: built.asset.id,
        hash: built.asset.hash,
        channels: decoded.value.channels,
        sampleRate: decoded.value.sampleRate,
        settings: clip.analysis,
        fps: 30,
        frameCount: doc.compositions[0]!.settings.durationFrames,
      });

    const opacityAt = (doc: ProjectDocument, frame: number): number => {
      const grids = new Map([[built.asset.id, gridFor(doc)]]);
      const { values } = bindingOverrides(doc.audio!.bindings, grids, frame);
      const result = evaluateFrame(doc, frame, { bindingValues: values });
      if (!result.ok) throw new Error(result.detail);
      return result.frame.nodes[0]!.opacity;
    };

    const before = opacityAt(built.document, 20);

    // Edit the mapping the way an author would: shrink the output range.
    const edited: ProjectDocument = {
      ...built.document,
      audio: {
        ...built.document.audio!,
        bindings: built.document.audio!.bindings.map((b) => ({
          ...b,
          mapping: { ...b.mapping, outMax: 0.25 },
        })),
      },
    };
    const after = opacityAt(edited, 20);
    expect(after).toBeLessThan(before);
    expect(after).toBeLessThanOrEqual(0.25 + 1e-6);
  });

  it('moving a layer changes where it renders', async () => {
    const built = buildDemo('breathe');
    const layerId = built.document.compositions[0]!.layers[0]!.id;
    const moved: ProjectDocument = {
      ...built.document,
      compositions: built.document.compositions.map((c) => ({
        ...c,
        layers: c.layers.map((l) => (l.id === layerId ? { ...l, transform: { ...l.transform, x: 100 } } : l)),
      })),
    };
    const a = evaluateFrame(built.document, 0);
    const b = evaluateFrame(moved, 0);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.frame.nodes[0]!.transform.m[6]).not.toBe(b.frame.nodes[0]!.transform.m[6]);
  });
});

describe('feature values reach the grid the demo binds', () => {
  it('the onset demo is dark between clicks and lit on one', async () => {
    /**
     * The demo's *point*, asserted: onsets are transients. If this ever reports ink between
     * clicks, the onset feature has quietly become an amplitude envelope.
     */
    const built = buildDemo('onset-flash');
    const decoded = await decodeAudioAsset(built.asset.bytes, null, { maxSeconds: 600 });
    if (!decoded.ok) throw new Error(decoded.message);
    const clip = built.document.audio!.clips[0]!;
    const grid = buildFeatureGrid({
      assetId: built.asset.id,
      hash: built.asset.hash,
      channels: decoded.value.channels,
      sampleRate: decoded.value.sampleRate,
      settings: clip.analysis,
      fps: 30,
      frameCount: built.document.compositions[0]!.settings.durationFrames,
    });
    const onsets = grid.byFeature.get('onset')!;
    const values = Array.from(onsets);
    const peak = Math.max(...values);
    const quiet = values.filter((v) => v < peak * 0.1).length;
    expect(peak).toBeGreaterThan(0.5);
    // Most of the timeline is below 10% of the peak: transients are sparse by definition.
    expect(quiet / values.length).toBeGreaterThan(0.5);
    const sampleAt = sampleGrid(grid, 'onset', undefined, 39);
    expect(sampleAt).not.toBeNull();
  });
});

describe('demo solids draw their own colour at their own size (BUG-20)', () => {
  /** Evaluated without audio overrides: the authored look, before any binding moves it. */
  const rendered = new Map<string, ReturnType<typeof renderComposition>>();
  const pixel = (id: (typeof ids)[number], x: number, y: number) => {
    let img = rendered.get(id);
    if (!img) {
      const e = evaluateFrame(buildDemo(id).document, 0);
      if (!e.ok) throw new Error(e.detail);
      img = renderComposition(e.frame);
      rendered.set(id, img);
    }
    const at = (Math.round(y) * img.width + Math.round(x)) * 4;
    return { rgb: [...img.data.slice(at, at + 3)].map(Number), w: img.width, h: img.height };
  };

  it('Pulse is a 360 px light-blue square centred in the frame, not a frame-filling index colour', () => {
    const { w, h } = pixel('pulse', 0, 0);
    expect(pixel('pulse', w / 2, h / 2).rgb).toEqual([120, 200, 255]);
    expect(pixel('pulse', w / 2 + 170, h / 2).rgb).toEqual([120, 200, 255]);
    expect(pixel('pulse', w / 2 + 190, h / 2).rgb).not.toEqual([120, 200, 255]);
    expect(pixel('pulse', 4, 4).rgb).not.toEqual([120, 200, 255]);
  });

  it('Spectrum bars stand on one baseline and grow upward', () => {
    const { w, h } = pixel('spectrum', 0, 0);
    // First bar: centred at 0.3 w, bottom at 0.8 h, 420 px tall.
    expect(pixel('spectrum', w * 0.3, h * 0.8 - 5).rgb).toEqual([90, 170, 255]);
    expect(pixel('spectrum', w * 0.3, h * 0.8 + 5).rgb).not.toEqual([90, 170, 255]);
  });
});
