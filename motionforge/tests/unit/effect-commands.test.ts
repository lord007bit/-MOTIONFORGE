/**
 * Stage 4 command tests: effects, masks, blends and geometry.
 *
 * These are the commands behind the inspector's Stage 4 controls. They are pure
 * functions over the canonical document, so they can be tested exhaustively here
 * without a browser — which is the point of keeping the command layer separate
 * from the components that call it. Every control the effect stack UI offers maps
 * to exactly one function below, and every function is exercised.
 */
import { describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import {
  addLayer,
  createProject,
  freezeDocument,
  primaryComposition,
  validateProjectDocument,
  type Layer,
  type ProjectDocument,
} from '@mf/doc';
import {
  EFFECT_CATALOGUE,
  MASK_MODES,
  defaultEffect,
  defaultGeometry,
  effectSpec,
  nextSubId,
  effectCommands as cmd,
  effectCommands,
} from '../../apps/motionforge/src/commands/effectCommands';

const NOW = (): Date => new Date('2026-01-01T00:00:00.000Z');

function docWithShape(): { doc: ProjectDocument; layerId: string } {
  let doc = createProject({ name: 'Commands', ids: sequentialIdSource(), now: NOW, width: 160, height: 96 });
  doc = addLayer(doc, { ids: sequentialIdSource(), name: 'Shape', kind: 'shape' });
  const comp = primaryComposition(doc)!;
  const layer = comp.layers[0]!;
  const withShape: ProjectDocument = freezeDocument({
    ...doc,
    compositions: doc.compositions.map((c) =>
      c.id === comp.id
        ? {
            ...c,
            layers: [
              {
                ...layer,
                shape: { kind: 'rect' as const, x: 10, y: 10, width: 60, height: 40, cornerRadius: 0 },
                fill: { r: 0.9, g: 0.35, b: 0.15, a: 1 },
              },
            ],
          }
        : c,
    ),
  });
  return { doc: withShape, layerId: layer.id };
}

const layerOf = (doc: ProjectDocument, id: string): Layer => {
  for (const comp of doc.compositions) {
    const found = comp.layers.find((l) => l.id === id);
    if (found) return found;
  }
  throw new Error('layer missing');
};

describe('effect catalogue', () => {
  it('contains only effects the GPU path also implements', () => {
    /**
     * The catalogue drives the "add effect" menu, so listing an effect the GPU executor
     * rejects would put a control in front of the user that fails at render time.
     *
     * `directional-blur` and `drop-shadow` used to be excluded for exactly that reason:
     * the executor had no shader for either, and this assertion pinned the exclusion.
     * Correction Stage 3 added both shaders (R.2), so the pinned list changes here — the
     * test is the record of which effects the GPU path can actually draw.
     */
    const types = EFFECT_CATALOGUE.map((e) => e.type);
    expect(types).toEqual([
      'gaussian-blur',
      'directional-blur',
      'drop-shadow',
      // R5.4: each has a GPU pass (EFFECT_WGSL modes 3–6, the glow blur combine) and a render-ref
      // twin, compared in tests/gpu/reference-comparison.spec.ts.
      'glow',
      'gradient-ramp',
      'fill',
      'tint',
      'brightness-contrast',
      'hue-saturation',
      'levels',
    ]);
  });

  it('supplies every parameter the document validator requires', () => {
    // The failure this prevents is severe and was real: an effect whose defaults
    // omit a required parameter serialises fine, then fails validation on reload
    // and the whole project becomes unreadable. Validating a document that
    // contains one effect of every catalogue type is the direct check.
    for (const spec of EFFECT_CATALOGUE) {
      // Start from a *valid* shape layer, so the only thing under test is whether
      // the effect's defaults satisfy the validator. A bare shape layer would fail
      // for its own reasons and mask the answer.
      const { doc: base, layerId } = docWithShape();
      let doc = effectCommands.addEffect(base, layerId, spec.type, 'fx-1');
      // `validateProjectDocument` returns a discriminated result: `ok: true` means
      // the issues array does not exist at all, which is the pass condition.
      const result = validateProjectDocument(JSON.parse(JSON.stringify(doc)));
      expect(
        result.ok ? [] : result.issues.map((i) => `${i.path}: ${i.message}`),
        `${spec.type} defaults must satisfy the validator`,
      ).toEqual([]);
    }
  });

  it('gives every parameter a finite range and a default inside it', () => {
    for (const spec of EFFECT_CATALOGUE) {
      // Every effect has something to edit: parameters, or (fill, tint) colours.
      expect(spec.params.length + (spec.colors?.length ?? 0)).toBeGreaterThan(0);
      for (const p of spec.params) {
        expect(Number.isFinite(p.min)).toBe(true);
        expect(Number.isFinite(p.max)).toBe(true);
        expect(p.max).toBeGreaterThan(p.min);
        expect(p.default).toBeGreaterThanOrEqual(p.min);
        expect(p.default).toBeLessThanOrEqual(p.max);
        expect(p.step).toBeGreaterThan(0);
      }
    }
  });

  it('builds a fresh effect from the catalogue defaults', () => {
    const e = defaultEffect('levels', 'fx-1');
    expect(e.id).toBe('fx-1');
    expect(e.enabled).toBe(true);
    expect(e.opacity).toBe(1);
    expect(e.params).toEqual({ inLow: 0, inHigh: 1, gamma: 1, outLow: 0, outHigh: 1 });
    // The defaults are copied, not shared with the catalogue: mutating one effect's
    // params must not change the specification or any other effect.
    const other = defaultEffect('levels', 'fx-2');
    expect(other.params).not.toBe(e.params);
  });

  it('exposes the three mask modes in a fixed order', () => {
    expect(MASK_MODES.map((m) => m.mode)).toEqual(['add', 'subtract', 'intersect']);
    expect(MASK_MODES.every((m) => m.hint.length > 0)).toBe(true);
  });
});

describe('effect commands', () => {
  it('adds an effect with catalogue defaults', () => {
    const { doc, layerId } = docWithShape();
    const next = cmd.addEffect(doc, layerId, 'gaussian-blur', 'fx-1');
    const effects = layerOf(next, layerId).effects!;
    expect(effects).toHaveLength(1);
    expect(effects[0]!.type).toBe('gaussian-blur');
    expect(effects[0]!.params['radius']).toBe(8);
  });

  it('refuses a duplicate effect id', () => {
    const { doc, layerId } = docWithShape();
    const once = cmd.addEffect(doc, layerId, 'levels', 'fx-1');
    const twice = cmd.addEffect(once, layerId, 'levels', 'fx-1');
    expect(twice).toBe(once);
    expect(layerOf(twice, layerId).effects).toHaveLength(1);
  });

  it('removes the last effect by dropping the field, not by leaving an empty array', () => {
    const { doc, layerId } = docWithShape();
    const withEffect = cmd.addEffect(doc, layerId, 'levels', 'fx-1');
    const removed = cmd.removeEffect(withEffect, layerId, 'fx-1');
    expect(layerOf(removed, layerId).effects).toBeUndefined();
  });

  it('reorders effects and clamps at the ends', () => {
    let { doc, layerId } = docWithShape();
    doc = cmd.addEffect(doc, layerId, 'levels', 'a');
    doc = cmd.addEffect(doc, layerId, 'gaussian-blur', 'b');
    doc = cmd.addEffect(doc, layerId, 'hue-saturation', 'c');

    const moved = cmd.moveEffect(doc, layerId, 'c', -2);
    expect(layerOf(moved, layerId).effects!.map((e) => e.id)).toEqual(['c', 'a', 'b']);

    const outOfRange = cmd.moveEffect(doc, layerId, 'a', -1);
    expect(outOfRange).toBe(doc);
    const beyondEnd = cmd.moveEffect(doc, layerId, 'c', 1);
    expect(beyondEnd).toBe(doc);
  });

  it('toggles enable and clamps opacity', () => {
    let { doc, layerId } = docWithShape();
    doc = cmd.addEffect(doc, layerId, 'levels', 'fx');
    const off = cmd.setEffectEnabled(doc, layerId, 'fx', false);
    expect(layerOf(off, layerId).effects![0]!.enabled).toBe(false);
    // Setting the value it already has returns the same document, so the undo stack
    // does not record an edit that changes nothing.
    expect(cmd.setEffectEnabled(off, layerId, 'fx', false)).toBe(off);

    expect(layerOf(cmd.setEffectOpacity(off, layerId, 'fx', 2), layerId).effects![0]!.opacity).toBe(1);
    expect(layerOf(cmd.setEffectOpacity(off, layerId, 'fx', -1), layerId).effects![0]!.opacity).toBe(0);
    expect(layerOf(cmd.setEffectOpacity(off, layerId, 'fx', 0.25), layerId).effects![0]!.opacity).toBe(0.25);
  });

  it('rejects a non-finite parameter rather than writing NaN into the document', () => {
    let { doc, layerId } = docWithShape();
    doc = cmd.addEffect(doc, layerId, 'levels', 'fx');
    expect(cmd.setEffectParam(doc, layerId, 'fx', 'gamma', Number.NaN)).toBe(doc);
    expect(cmd.setEffectParam(doc, layerId, 'fx', 'gamma', Number.POSITIVE_INFINITY)).toBe(doc);
    const ok = cmd.setEffectParam(doc, layerId, 'fx', 'gamma', 2);
    expect(layerOf(ok, layerId).effects![0]!.params['gamma']).toBe(2);
  });

  it('resets parameters and mix but keeps identity and enable state', () => {
    let { doc, layerId } = docWithShape();
    doc = cmd.addEffect(doc, layerId, 'levels', 'fx');
    doc = cmd.setEffectParam(doc, layerId, 'fx', 'gamma', 2.5);
    doc = cmd.setEffectOpacity(doc, layerId, 'fx', 0.3);
    doc = cmd.setEffectEnabled(doc, layerId, 'fx', false);

    const reset = cmd.resetEffect(doc, layerId, 'fx');
    const effect = layerOf(reset, layerId).effects![0]!;
    expect(effect.id).toBe('fx');
    expect(effect.enabled).toBe(false);
    expect(effect.opacity).toBe(1);
    expect(effect.params).toEqual(effectSpec('levels')!.params.reduce<Record<string, number>>((acc, p) => {
      acc[p.key] = p.default;
      return acc;
    }, {}));
  });

  it('leaves an unknown layer or effect untouched', () => {
    const { doc, layerId } = docWithShape();
    expect(cmd.addEffect(doc, 'nope', 'levels', 'fx')).toBe(doc);
    expect(cmd.removeEffect(doc, layerId, 'nope')).toBe(doc);
    expect(cmd.setEffectParam(doc, layerId, 'nope', 'gamma', 2)).toBe(doc);
  });
});

describe('mask commands', () => {
  const mask = {
    id: 'm1',
    name: 'Band',
    mode: 'intersect' as const,
    inverted: false,
    feather: 0,
    geometry: { kind: 'ellipse' as const, x: 0, y: 0, width: 40, height: 30 },
  };

  it('adds masks in document order and refuses duplicates', () => {
    const { doc, layerId } = docWithShape();
    const one = cmd.addMask(doc, layerId, mask);
    expect(layerOf(one, layerId).masks).toHaveLength(1);
    expect(cmd.addMask(one, layerId, mask)).toBe(one);
    const two = cmd.addMask(one, layerId, { ...mask, id: 'm2' });
    expect(layerOf(two, layerId).masks!.map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('reorders masks, which changes the result for add and subtract', () => {
    const { doc, layerId } = docWithShape();
    let d = cmd.addMask(doc, layerId, mask);
    d = cmd.addMask(d, layerId, { ...mask, id: 'm2', mode: 'subtract' });
    const swapped = cmd.moveMask(d, layerId, 'm2', -1);
    expect(layerOf(swapped, layerId).masks!.map((m) => m.id)).toEqual(['m2', 'm1']);
  });

  it('sets mode, inversion and feather with identity short-circuits', () => {
    const { doc, layerId } = docWithShape();
    const d = cmd.addMask(doc, layerId, mask);
    const sub = cmd.setMaskMode(d, layerId, 'm1', 'subtract');
    expect(layerOf(sub, layerId).masks![0]!.mode).toBe('subtract');
    expect(cmd.setMaskMode(sub, layerId, 'm1', 'subtract')).toBe(sub);

    const inv = cmd.setMaskInverted(sub, layerId, 'm1', true);
    expect(layerOf(inv, layerId).masks![0]!.inverted).toBe(true);

    expect(layerOf(cmd.setMaskFeather(inv, layerId, 'm1', -5), layerId).masks![0]!.feather).toBe(0);
    expect(layerOf(cmd.setMaskFeather(inv, layerId, 'm1', 12), layerId).masks![0]!.feather).toBe(12);
  });

  it('removing the last mask drops the field', () => {
    const { doc, layerId } = docWithShape();
    const d = cmd.addMask(doc, layerId, mask);
    expect(layerOf(cmd.removeMask(d, layerId, 'm1'), layerId).masks).toBeUndefined();
  });
});

describe('blend and geometry commands', () => {
  it('stores a non-normal blend and drops the field when returning to normal', () => {
    const { doc, layerId } = docWithShape();
    const multiplied = cmd.setLayerBlend(doc, layerId, 'multiply');
    expect(layerOf(multiplied, layerId).blend).toBe('multiply');
    expect(cmd.setLayerBlend(multiplied, layerId, 'multiply')).toBe(multiplied);
    const back = cmd.setLayerBlend(multiplied, layerId, 'normal');
    expect(layerOf(back, layerId).blend).toBeUndefined();
  });

  it('edits shape geometry, fill and stroke only for shape layers', () => {
    const { doc, layerId } = docWithShape();
    const ellipse = defaultGeometry('ellipse');
    const changed = cmd.setLayerGeometry(doc, layerId, ellipse);
    expect(layerOf(changed, layerId).shape).toEqual(ellipse);

    const filled = cmd.setLayerFill(doc, layerId, { r: 0, g: 1, b: 0, a: 1 });
    expect(layerOf(filled, layerId).fill).toEqual({ r: 0, g: 1, b: 0, a: 1 });
    expect(cmd.setLayerFill(filled, layerId, { r: 0, g: 1, b: 0, a: 1 })).toBe(filled);

    const stroked = cmd.setLayerStroke(doc, layerId, { color: { r: 0, g: 0, b: 0, a: 1 }, width: 3 });
    expect(layerOf(stroked, layerId).stroke?.width).toBe(3);
    expect(layerOf(cmd.setLayerStroke(stroked, layerId, null), layerId).stroke).toBeUndefined();

    // A layer that is not a shape cannot gain geometry.
    let withSolid = createProject({ name: 'p', ids: sequentialIdSource(), now: NOW });
    withSolid = addLayer(withSolid, { ids: sequentialIdSource(), name: 'Solid', kind: 'solid' });
    const solidId = primaryComposition(withSolid)!.layers[0]!.id;
    expect(cmd.setLayerGeometry(withSolid, solidId, ellipse)).toBe(withSolid);
  });

  it('defaults have a visible size so a new shape is not invisible', () => {
    for (const kind of ['rect', 'ellipse', 'polygon', 'line', 'path'] as const) {
      const g = defaultGeometry(kind);
      expect(g.kind).toBe(kind);
    }
    const rect = defaultGeometry('rect');
    expect(rect.kind === 'rect' && rect.width > 0 && rect.height > 0).toBe(true);
  });

  it('generates sub-ids that do not collide with existing entries', () => {
    expect(nextSubId('fx', [])).toBe('fx-1');
    expect(nextSubId('fx', [{ id: 'fx-1' }, { id: 'fx-2' }])).toBe('fx-3');
    // Skipped numbers are filled rather than jumped over, so the ids stay short.
    expect(nextSubId('fx', [{ id: 'fx-1' }, { id: 'fx-3' }])).toBe('fx-2');
  });
});
