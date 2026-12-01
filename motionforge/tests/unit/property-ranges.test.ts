/**
 * R4.2: registry ranges agree with the document validator.
 *
 * The property editor clamps every edit to its registry spec (`clampToSpec`) and relies on the
 * spec's range being the validator's, so a clamped value always validates. If the two drifted,
 * the editor could write a document that no longer loads (registry wider than the validator), or
 * refuse values the format allows (registry narrower).
 *
 *  1. Clamped is valid: for every property with a range on every layer kind, push a value far past
 *     each bound through `propertyCommands.setValue`; the document must gain no validation issues.
 *  2. Bounds are tight where the validator enforces one: just outside the registry bound the
 *     validator rejects; exactly at the bound it accepts. (Solid size, font size, opacity.)
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_SOLID_SIZE,
  TEXT_LIMITS,
  addLayer,
  createProject,
  validateProjectDocument,
  type Layer,
  type ProjectDocument,
} from '@mf/doc';
import { EFFECT_CATALOGUE, propertiesOf, propertySpec, type PropertySpec } from '@mf/anim';
import { propertyCommands } from '../../apps/motionforge/src/commands/propertyCommands.js';
import { defaultEffect, defaultGeometry, stage4Commands } from '../../apps/motionforge/src/commands/stage4Commands.js';

const RED = { r: 1, g: 0, b: 0, a: 1 };

function withLayer(extra: Partial<Layer> & Pick<Layer, 'kind'>): ProjectDocument {
  const base = addLayer(createProject(), { kind: 'solid', name: 'L', ids: { next: () => 'L1' } } as never);
  const comp = base.compositions[0]!;
  const { solid: _s, ...plain } = comp.layers[0]!;
  const layer = { ...(extra.kind === 'solid' ? comp.layers[0]! : plain), ...extra } as Layer;
  return { ...base, compositions: [{ ...comp, layers: [layer] }] };
}

const CASES: Record<string, () => ProjectDocument> = {
  solid: () => withLayer({ kind: 'solid' }),
  shape: () => withLayer({
    kind: 'shape',
    shape: defaultGeometry('rect'),
    fill: RED,
    stroke: { color: RED, width: 2 },
    // No 'line': a mask needs an interior, so the validator rejects line masks whatever their values.
    masks: (['rect', 'ellipse', 'polygon', 'path'] as const).map((g, i) => ({ id: `mask-${String(i + 1)}`, name: '', mode: 'intersect' as const, inverted: false, feather: 0, geometry: defaultGeometry(g) })),
    effects: EFFECT_CATALOGUE.map((e, i) => defaultEffect(e.type, `fx-${String(i + 1)}`)),
  }),
  text: () => withLayer({ kind: 'text', text: { text: 'Hi', fontId: 'inter', fontSize: 40, lineHeight: 1.2, align: 'left', color: RED } } as never),
  group: () => withLayer({ kind: 'group' }),
};

const issuesOf = (doc: ProjectDocument): string[] => {
  const r = validateProjectDocument(JSON.parse(JSON.stringify(doc)));
  return r.ok ? [] : r.issues.map((i) => `${i.path}: ${i.message}`);
};

const FAR = 1e7;

describe('registry ranges agree with the validator', () => {
  for (const [kind, make] of Object.entries(CASES)) {
    it(`${kind}: a value pushed past either bound is clamped to one the validator accepts`, () => {
      const doc = make();
      const comp = doc.compositions[0]!;
      const baseline = issuesOf(doc);
      expect(baseline).toEqual([]);
      let checked = 0;
      for (const spec of propertiesOf(comp.layers[0]!) as readonly PropertySpec[]) {
        if (spec.type === 'color') continue;
        for (const far of [FAR, -FAR]) {
          const raw = spec.type === 'vec2' ? [far, far] : far;
          const edit = propertyCommands.setValue(doc, comp.id as string, 'L1', spec.path, 0, raw as never);
          if (!edit) continue; // already at the bound
          expect(issuesOf(edit.doc), `${spec.path} = ${String(far)}`).toEqual([]);
          checked += 1;
        }
      }
      expect(checked).toBeGreaterThan(0);
    });
  }

  const tight: Array<{ name: string; kind: keyof typeof CASES; path: string; bound: number; side: 'min' | 'max'; outside: number; vec2?: true }> = [
    { name: 'solid size max = MAX_SOLID_SIZE', kind: 'solid', path: 'solid.size', bound: MAX_SOLID_SIZE, side: 'max', outside: MAX_SOLID_SIZE + 1, vec2: true },
    { name: 'font size max', kind: 'text', path: 'text.fontSize', bound: TEXT_LIMITS.maxFontSize, side: 'max', outside: TEXT_LIMITS.maxFontSize + 0.5 },
    { name: 'font size min', kind: 'text', path: 'text.fontSize', bound: TEXT_LIMITS.minFontSize, side: 'min', outside: TEXT_LIMITS.minFontSize - 0.25 },
    { name: 'opacity max 1', kind: 'solid', path: 'transform.opacity', bound: 1, side: 'max', outside: 1.01 },
    { name: 'opacity min 0', kind: 'solid', path: 'transform.opacity', bound: 0, side: 'min', outside: -0.01 },
  ];
  for (const t of tight) {
    it(`${t.name}: the registry bound is the validator's`, () => {
      const doc = CASES[t.kind]!();
      const comp = doc.compositions[0]!;
      const layer = comp.layers[0]!;
      const spec = propertySpec(layer, t.path)!;
      expect(spec[t.side]).toBe(t.bound);
      // Written straight through the spec, bypassing the clamp, so the validator sees the raw value.
      const put = (v: number): ProjectDocument => {
        const next = spec.write(layer, (t.vec2 ? [v, v] : v) as never);
        return { ...doc, compositions: [{ ...comp, layers: [next] }] };
      };
      expect(issuesOf(put(t.bound))).toEqual([]);
      expect(issuesOf(put(t.outside)).length).toBeGreaterThan(0);
    });
  }
});

describe('BUG-28: edits within the registry range saved projects the validator rejected', () => {
  const shape = () => CASES['shape']!();
  const levelsId = () => shape().compositions[0]!.layers[0]!.effects!.find((e) => e.type === 'levels')!.id;

  it('legacy effects panel: Input black cannot reach Input white, nor white reach black', () => {
    const doc = shape();
    const id = levelsId();
    const black = stage4Commands.setEffectParam(doc, 'L1', id, 'inLow', 1);
    const fx = (d: ProjectDocument) => d.compositions[0]!.layers[0]!.effects!.find((e) => e.id === id)!.params;
    expect(fx(black)['inLow']).toBeCloseTo(0.99, 10);
    expect(issuesOf(black)).toEqual([]);
    const white = stage4Commands.setEffectParam(doc, 'L1', id, 'inHigh', 0);
    expect(fx(white)['inHigh']).toBeCloseTo(0.01, 10);
    expect(issuesOf(white)).toEqual([]);
    // Unrelated parameters keep their plain range.
    expect(fx(stage4Commands.setEffectParam(doc, 'L1', id, 'outLow', 1))['outLow']).toBe(1);
  });

  it('property tree: mask size and polygon radius cannot be set to 0', () => {
    const doc = shape();
    const comp = doc.compositions[0]!;
    const size = propertyCommands.setValue(doc, comp.id as string, 'L1', 'mask.mask-1.size', 0, [0, 0])!;
    expect(issuesOf(size.doc)).toEqual([]);
    const poly = comp.layers[0]!.masks!.find((m) => m.geometry.kind === 'polygon')!.id;
    const radius = propertyCommands.setValue(doc, comp.id as string, 'L1', `mask.${poly}.radius`, 0, 0)!;
    expect(issuesOf(radius.doc)).toEqual([]);
  });
});
