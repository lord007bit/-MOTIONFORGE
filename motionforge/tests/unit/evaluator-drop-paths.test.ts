/**
 * R2.5 acceptance: **no evaluator path drops a node without a skip reason** — one test per path.
 *
 * Every `return { ok: true, node: null }` in `packages/engine/eval/src/evaluate.ts` is listed here.
 * Two of them are deliberate non-drops and are asserted as such: a hidden layer (the author hid it)
 * and a particle emitter before its first particle (nothing to draw yet). Everything else must put
 * the layer id and a non-empty reason in `skipped`.
 *
 * Also covers BUG-04 (nodes beyond `IR_LIMITS.maxNodes`), BUG-05 (duplicate effect tracks) and R2.2
 * (graph output carries the layer's transform, opacity, masks, effects and blend).
 */
import { describe, expect, it } from 'vitest';
import { addLayer, createProject, DEFAULT_EMITTER, DEFAULT_SIMULATION, type Layer, type ProjectDocument } from '@mf/doc';
import { createIdSource } from '@mf/core';
import { compositionTrackList, evaluateFrame } from '@mf/eval';
import { IR_LIMITS, type ImageNode } from '@mf/ir';
import { evaluateGraphPixels, graphAssetId } from '../../apps/motionforge/src/renderer/graph-pixels.js';
import { projectWithGraph, solidGraph } from '../support/graph-docs.js';

/** A project with one layer, replaced wholesale by `patch` (bypassing validation on purpose). */
function oneLayer(kind: Layer['kind'], patch: Record<string, unknown> = {}): { doc: ProjectDocument; layerId: string } {
  const ids = createIdSource();
  const base = addLayer(createProject({ ids, name: 'Drop paths' }), { ids, name: 'L', kind: 'solid' });
  const layer = { ...base.compositions[0]!.layers[0]!, kind, ...patch } as Layer;
  const doc = { ...base, compositions: [{ ...base.compositions[0]!, layers: [layer] }] } as ProjectDocument;
  return { doc, layerId: layer.id as string };
}

function skipsFor(doc: ProjectDocument, layerId: string, options: Parameters<typeof evaluateFrame>[2] = {}) {
  const result = evaluateFrame(doc, 0, options);
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail}`);
  expect(result.frame.nodes.some((n) => n.id === layerId), 'the layer must not be drawn').toBe(false);
  return result.skipped.filter((s) => s.layerId === layerId);
}

function expectReported(doc: ProjectDocument, layerId: string, pattern: RegExp, options: Parameters<typeof evaluateFrame>[2] = {}) {
  const skips = skipsFor(doc, layerId, options);
  expect(skips).toHaveLength(1);
  expect(skips[0]!.reason).toMatch(pattern);
}

describe('deliberate non-drops', () => {
  it('hidden layer: not drawn, not reported — the author hid it', () => {
    const { doc, layerId } = oneLayer('solid', { visible: false });
    expect(skipsFor(doc, layerId)).toEqual([]);
  });

  it('particle emitter before its start frame: not drawn, empty reason (no warning)', () => {
    const { doc, layerId } = oneLayer('particle', {
      particle: { emitter: { ...DEFAULT_EMITTER }, simulation: { ...DEFAULT_SIMULATION, startFrame: 60 } },
    });
    const skips = skipsFor(doc, layerId);
    expect(skips.every((s) => s.reason === '')).toBe(true);
  });
});

describe('every drop path reports the layer (R2.5)', () => {
  it('maxNodes exceeded through nested compositions (BUG-04)', () => {
    /**
     * The top-level check only counts direct layers, so 3 references to a 1 500-layer composition
     * pass it and reach 4 503 nodes. Before R2 the 407 over the limit vanished without a word.
     */
    const ids = createIdSource();
    let inner = createProject({ ids, name: 'Inner' });
    inner = addLayer(inner, { ids, name: 'S', kind: 'solid' });
    const solid = inner.compositions[0]!.layers[0]!;
    const innerComp = {
      ...inner.compositions[0]!,
      id: 'comp-inner',
      layers: Array.from({ length: 1500 }, (_, i) => ({ ...solid, id: `s-${String(i)}` })),
    };
    const outer = createProject({ ids, name: 'Outer' });
    const refs = [0, 1, 2].map((i) => ({ ...solid, id: `ref-${String(i)}`, kind: 'composition-ref', compositionId: 'comp-inner' }));
    const doc = {
      ...outer,
      compositions: [{ ...outer.compositions[0]!, layers: refs }, innerComp],
    } as unknown as ProjectDocument;
    const result = evaluateFrame(doc, 0, {});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const total = 3 + 3 * 1500;
    const limitSkips = result.skipped.filter((s) => s.reason.includes(String(IR_LIMITS.maxNodes)));
    expect(limitSkips).toHaveLength(total - IR_LIMITS.maxNodes);
    expect(new Set(limitSkips.map((s) => s.layerId)).size).toBeGreaterThan(1);
  });

  it('particle: no emitter', () => {
    const { doc, layerId } = oneLayer('particle', { particle: undefined });
    expectReported(doc, layerId, /no emitter/);
  });

  it('particle: zero capacity', () => {
    const { doc, layerId } = oneLayer('particle', { particle: { emitter: { ...DEFAULT_EMITTER, capacity: 0 }, simulation: DEFAULT_SIMULATION } });
    expectReported(doc, layerId, /capacity is zero/);
  });

  it('3D: no scene', () => {
    const { doc, layerId } = oneLayer('scene3d', { scene: undefined });
    expectReported(doc, layerId, /no scene/);
  });

  it('text: no content', () => {
    const { doc, layerId } = oneLayer('text', { text: undefined });
    expectReported(doc, layerId, /no content/);
  });

  it('text: empty string', () => {
    const { doc, layerId } = oneLayer('text', { text: { text: '   ', fontId: 'f', fontSize: 40, lineHeight: 1.2, align: 'left', color: { r: 1, g: 1, b: 1, a: 1 } } });
    expectReported(doc, layerId, /empty/);
  });

  it('text: font unavailable', () => {
    const { doc, layerId } = oneLayer('text', { text: { text: 'Hi', fontId: 'missing-font', fontSize: 40, lineHeight: 1.2, align: 'left', color: { r: 1, g: 1, b: 1, a: 1 } } });
    expectReported(doc, layerId, /font|could not/i, { textUnavailable: new Map([['missing-font', 'The font "missing-font" could not be loaded.']]) });
  });

  it('graph: no pixels for the graph', () => {
    const doc = projectWithGraph(null, 'graph-missing');
    const layerId = doc.compositions[0]!.layers[0]!.id as string;
    expectReported(doc, layerId, /graph/);
  });

  it('image: no asset reference', () => {
    const { doc, layerId } = oneLayer('image', { assetId: undefined });
    expectReported(doc, layerId, /no asset reference/);
  });

  it('image: asset not in the manifest', () => {
    const { doc, layerId } = oneLayer('image', { assetId: 'nowhere' });
    expectReported(doc, layerId, /not in the project's assets manifest/);
  });

  const withAsset = () => {
    const { doc, layerId } = oneLayer('image', { assetId: 'a1' });
    return {
      doc: { ...doc, assets: [{ id: 'a1', name: 'photo.png', width: 2, height: 2, colourSpace: 'srgb' }] } as unknown as ProjectDocument,
      layerId,
    };
  };

  it('image: no pixel source supplied', () => {
    const { doc, layerId } = withAsset();
    expectReported(doc, layerId, /not decoded/);
  });

  it('image: pixels missing from storage', () => {
    const { doc, layerId } = withAsset();
    expectReported(doc, layerId, /missing from storage/, { imagePixels: new Map() });
  });

  it('shape: no geometry', () => {
    const { doc, layerId } = oneLayer('shape', { shape: undefined, fill: { r: 1, g: 0, b: 0, a: 1 } });
    expectReported(doc, layerId, /no geometry/);
  });

  it('shape: neither fill nor stroke', () => {
    const { doc, layerId } = oneLayer('shape', { shape: { kind: 'rect', x: 0, y: 0, width: 10, height: 10 }, fill: undefined, stroke: undefined });
    expectReported(doc, layerId, /neither a fill nor a stroke/);
  });

  it('composition reference: no target', () => {
    const { doc, layerId } = oneLayer('composition-ref', { compositionId: undefined });
    expectReported(doc, layerId, /no target/);
  });

  it('composition reference: target does not exist', () => {
    const { doc, layerId } = oneLayer('composition-ref', { compositionId: 'comp-gone' });
    expectReported(doc, layerId, /does not exist/);
  });
});

describe('effect tracks reach the resolver once (BUG-05)', () => {
  it('keeps one entry per effect track', () => {
    const keys = [{ frame: 0, value: 1, interpolation: 'linear' }];
    const list = compositionTrackList([
      { layerId: 'l1', property: 'transform.x', keys },
      { layerId: 'l1', property: 'effect.fx1.radius', keys },
      { layerId: 'l1', property: 'effect.fx2.amount', keys },
    ]);
    const effectEntries = list.filter((t) => t.property.startsWith('effect.'));
    expect(effectEntries.map((t) => t.property)).toEqual(['effect.fx1.radius', 'effect.fx2.amount']);
    expect(list).toHaveLength(3);
  });
});

describe('graph output carries every layer property (R2.2)', () => {
  it('applies transform, opacity, masks, effects and blend to the graph image', () => {
    /**
     * Validation forbids a graph *and* an effect stack on the same layer (one meaning per document),
     * so `effects` is set here on an unvalidated document to prove the evaluator would not drop them.
     */
    const base = projectWithGraph(solidGraph());
    const mask = { id: 'm1', name: 'Mask 1', mode: 'add', inverted: false, feather: 4, geometry: { kind: 'ellipse', x: 10, y: 10, width: 200, height: 100 } };
    const effect = { id: 'fx1', type: 'gaussian-blur', enabled: true, opacity: 1, params: { radius: 6 } };
    const doc = {
      ...base,
      compositions: base.compositions.map((c) => ({
        ...c,
        layers: c.layers.map((l) => ({
          ...l,
          transform: { x: 40, y: 30, scaleX: 0.5, scaleY: 0.5, rotationDeg: 0, opacity: 0.6 },
          masks: [mask],
          effects: [effect],
          blend: 'screen',
        })),
      })),
    } as unknown as ProjectDocument;
    const pixels = evaluateGraphPixels(doc, new Map()).pixels;
    const result = evaluateFrame(doc, 0, { imagePixels: pixels });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const node = result.frame.nodes.find((n): n is ImageNode => n.kind === 'image')!;
    expect(node.assetId).toBe(graphAssetId('graph-1'));
    expect(node.transform.m).toEqual([0.5, 0, 0, 0, 0.5, 0, 40, 30, 1]);
    expect(node.opacity).toBeCloseTo(0.6);
    expect(node.masks).toHaveLength(1);
    expect(node.masks[0]!.feather).toBe(4);
    expect(node.effects.map((e) => e.type)).toEqual(['gaussian-blur']);
    expect(node.blend).toBe('screen');
  });
});
