/**
 * R4.1 — the property registry, and the two defects it exposed (BUG-26, BUG-27).
 */
import { describe, expect, it } from 'vitest';
import {
  addLayer,
  createProject,
  deserializeProject,
  serializeProject,
  type Layer,
  type ProjectDocument,
} from '@mf/doc';
import {
  EFFECT_CATALOGUE,
  TRANSFORM_PROPERTY_SPECS,
  animateLayer,
  isAnimatableProperty,
  propertiesOf,
  propertySpec,
} from '@mf/anim';
import { evaluateFrame } from '@mf/eval';
import { animCommands } from '../../apps/motionforge/src/commands/animCommands.js';
import { defaultEffect } from '../../apps/motionforge/src/commands/effectCommands.js';

const RED = { r: 1, g: 0, b: 0, a: 1 };

function project(extra: Partial<Layer> & Pick<Layer, 'kind'>): { doc: ProjectDocument; layer: Layer } {
  const base = addLayer(createProject(), { kind: 'solid', name: 'L', ids: { next: () => 'L1' } } as never);
  const comp = base.compositions[0]!;
  const layer = { ...comp.layers[0]!, ...extra } as Layer;
  return { doc: { ...base, compositions: [{ ...comp, layers: [layer] }] }, layer };
}

const shapeLayer = (): Partial<Layer> & Pick<Layer, 'kind'> => ({
  kind: 'shape',
  solid: undefined as never,
  shape: { kind: 'rect', x: -50, y: -50, width: 100, height: 100, cornerRadius: 0 },
  fill: RED,
  stroke: { color: RED, width: 2 },
  masks: [
    { id: 'mask-1', name: '', mode: 'add', inverted: false, feather: 0, geometry: { kind: 'rect', x: -40, y: -40, width: 80, height: 80, cornerRadius: 4 } },
    { id: 'mask-2', name: 'Star', mode: 'subtract', inverted: false, feather: 1, geometry: { kind: 'polygon', sides: 5, radius: 20, rotationDeg: 0 } },
  ],
  effects: [defaultEffect('gaussian-blur', 'fx-1'), defaultEffect('levels', 'fx-2')],
});

describe('propertiesOf', () => {
  it('lists the six transform properties first, in a fixed order, for every layer', () => {
    const { layer } = project({ kind: 'solid' });
    expect(propertiesOf(layer).slice(0, 6).map((p) => p.path)).toEqual([
      'transform.x', 'transform.y', 'transform.scaleX', 'transform.scaleY', 'transform.rotationDeg', 'transform.opacity',
    ]);
    expect(TRANSFORM_PROPERTY_SPECS.map((p) => p.label)).toEqual(['Position X', 'Position Y', 'Scale X', 'Scale Y', 'Rotation', 'Opacity']);
  });

  it('adds anchor and the content properties of each kind', () => {
    const solid = project({ kind: 'solid' }).layer;
    expect(propertiesOf(solid).slice(6).map((p) => `${p.path}:${p.type}`)).toEqual(['anchor:vec2', 'solid.color:color', 'solid.size:vec2']);

    const text = project({
      kind: 'text',
      solid: undefined as never,
      text: { text: 'Hi', fontId: 'inter', fontSize: 40, lineHeight: 1.2, align: 'left', color: RED },
    }).layer;
    expect(propertiesOf(text).slice(6).map((p) => p.path)).toEqual(['anchor', 'text.color', 'text.fontSize']);
  });

  it('lists every mask and effect as its own group, with paths that name the target id', () => {
    const { layer } = project(shapeLayer());
    const rest = propertiesOf(layer).slice(7);
    expect(rest.map((p) => `${p.group} › ${p.label} (${p.path})`)).toEqual([
      'Shape › Fill (shape.fill)',
      'Shape › Stroke colour (shape.stroke.color)',
      'Shape › Stroke width (shape.stroke.width)',
      'Mask 1 › Feather (mask.mask-1.feather)',
      'Mask 1 › Position (mask.mask-1.position)',
      'Mask 1 › Size (mask.mask-1.size)',
      'Mask 1 › Corner radius (mask.mask-1.cornerRadius)',
      'Star › Feather (mask.mask-2.feather)',
      'Star › Radius (mask.mask-2.radius)',
      'Star › Rotation (mask.mask-2.rotationDeg)',
      'Gaussian Blur › Radius (effect.fx-1.radius)',
      'Levels › Input black (effect.fx-2.inLow)',
      'Levels › Input white (effect.fx-2.inHigh)',
      'Levels › Gamma (effect.fx-2.gamma)',
      'Levels › Output black (effect.fx-2.outLow)',
      'Levels › Output white (effect.fx-2.outHigh)',
    ]);
  });

  it('describes every parameter of every catalogue effect', () => {
    for (const spec of EFFECT_CATALOGUE) {
      const { layer } = project({ kind: 'solid', effects: [defaultEffect(spec.type, 'fx-9')] });
      for (const p of spec.params) {
        const found = propertySpec(layer, `effect.fx-9.${p.key}`);
        if (p.options) {
          // A switch (gradient-ramp shape) is not animatable: interpolating it would land between choices.
          expect(found, `${spec.type}.${p.key} is a switch`).toBeNull();
          continue;
        }
        expect(found, `${spec.type}.${p.key}`).not.toBeNull();
        expect(found!.read(layer)).toBe(p.default);
        expect([found!.min, found!.max]).toEqual([p.min, p.max]);
      }
    }
  });
});

describe('read and write', () => {
  it('round-trips every property, and writing the current value returns the same layer', () => {
    const { layer } = project(shapeLayer());
    for (const spec of propertiesOf(layer)) {
      const current = spec.read(layer);
      expect(current, spec.path).not.toBeNull();
      expect(spec.write(layer, current!), `${spec.path} no-op`).toBe(layer);
      const next = typeof current === 'number'
        ? current + 1
        : current!.map((v, i) => (spec.type === 'color' ? (i === 3 ? v : 1 - v) : v + 3));
      const written = spec.write(layer, next);
      expect(written).not.toBe(layer);
      expect(spec.read(written), spec.path).toEqual(next);
      // Nothing else on the layer changed.
      for (const other of propertiesOf(layer)) {
        if (other.path === spec.path) continue;
        expect(other.read(written), `${spec.path} touched ${other.path}`).toEqual(other.read(layer));
      }
    }
  });

  it('refuses a value of the wrong type rather than writing garbage', () => {
    const { layer } = project({ kind: 'solid' });
    expect(propertySpec(layer, 'solid.color')!.write(layer, 3)).toBe(layer);
    expect(propertySpec(layer, 'transform.x')!.write(layer, [1, 2])).toBe(layer);
    expect(propertySpec(layer, 'solid.size')!.write(layer, [1, Number.NaN])).toBe(layer);
  });
});

describe('BUG-26: static values of non-transform properties', () => {
  const setup = () => {
    const { doc, layer } = project({ kind: 'solid', effects: [{ ...defaultEffect('gaussian-blur', 'fx-1'), params: { radius: 7 } }] });
    return { doc: animCommands.setKey(doc, layer.id, 'effect.fx-1.radius', { frame: 5, value: 20, interpolation: 'linear' }), id: layer.id };
  };

  it('a keyed edit records the parameter’s real value as its fallback (was 0)', () => {
    const { doc, id } = setup();
    const edited = animCommands.editKeyValue(doc, id, 'effect.fx-1.radius', 5, 30);
    expect(edited.compositions[0]!.tracks[0]!.keys[0]!.restore).toBe(7);
  });

  it('removing the last key leaves the transform alone and restores the parameter', () => {
    const { doc, id } = setup();
    const withRestore = animCommands.replaceTrackKeys(doc, id, 'effect.fx-1.radius', [{ frame: 5, value: 20, interpolation: 'linear', restore: 11 }]);
    const after = animCommands.removeKey(withRestore, id, 'effect.fx-1.radius', 5);
    const layer = after.compositions[0]!.layers[0]!;
    expect(Object.keys(layer.transform).sort()).toEqual(['opacity', 'rotationDeg', 'scaleX', 'scaleY', 'x', 'y']);
    expect(layer.effects![0]!.params['radius']).toBe(11);
    expect(after.compositions[0]!.tracks).toEqual([]);
  });

  it('transform properties behave exactly as before', () => {
    const { doc, layer } = project({ kind: 'solid' });
    const keyed = animCommands.setKey(doc, layer.id, 'transform.x', { frame: 0, value: 50, interpolation: 'linear', restore: 12 });
    const after = animCommands.removeKey(keyed, layer.id, 'transform.x', 0);
    expect(after.compositions[0]!.layers[0]!.transform.x).toBe(12);
  });
});

describe('BUG-27: tracks on effect and mask paths survive save and reload', () => {
  it('a project with `effect.fx-1.radius` and `mask.mask-1.feather` tracks loads again', () => {
    const { doc, layer } = project(shapeLayer());
    let animated = animCommands.setKey(doc, layer.id, 'effect.fx-1.radius', { frame: 0, value: 2, interpolation: 'linear' });
    animated = animCommands.setKey(animated, layer.id, 'mask.mask-1.feather', { frame: 0, value: 3, interpolation: 'linear' });
    const loaded = deserializeProject(serializeProject(animated));
    expect(loaded.ok, loaded.ok ? '' : JSON.stringify(loaded.error)).toBe(true);
    if (loaded.ok) expect(loaded.document.compositions[0]!.tracks.map((t) => t.property)).toEqual(['effect.fx-1.radius', 'mask.mask-1.feather']);
  });

  it('the first segment still has to name a family', () => {
    const { doc, layer } = project({ kind: 'solid' });
    const bad = { ...doc, compositions: [{ ...doc.compositions[0]!, tracks: [{ layerId: layer.id, property: '1x.y', keys: [{ frame: 0, value: 1, interpolation: 'linear' as const }] }] }] };
    expect(deserializeProject(serializeProject(bad)).ok).toBe(false);
  });
});

describe('the evaluator samples registry properties', () => {
  it('accepts scalar content paths at the narrowing boundary', () => {
    for (const p of ['shape.stroke.width', 'text.fontSize', 'mask.mask-1.feather', 'mask.mask-1.cornerRadius', 'mask.m.radius', 'mask.m.rotationDeg']) {
      expect(isAnimatableProperty(p), p).toBe(true);
    }
    expect(isAnimatableProperty('mask.m.colour')).toBe(false);
  });

  it('renders animated stroke width, mask feather and mask corner radius', () => {
    const { doc, layer } = project(shapeLayer());
    const key = (d: ProjectDocument, path: string, a: number, b: number) =>
      animCommands.setKey(animCommands.setKey(d, layer.id, path, { frame: 0, value: a, interpolation: 'linear' }), layer.id, path, { frame: 10, value: b, interpolation: 'linear' });
    let animated = key(doc, 'shape.stroke.width', 2, 12);
    animated = key(animated, 'mask.mask-1.feather', 0, 10);
    animated = key(animated, 'mask.mask-1.cornerRadius', 4, 24);
    const at = (frame: number) => {
      const out = evaluateFrame(animated, frame);
      if (!out.ok) throw new Error(out.detail);
      const node = out.frame.nodes[0] as unknown as { stroke: { width: number }; masks: { feather: number; geometry: { cornerRadius: number } }[] };
      return { stroke: node.stroke.width, feather: node.masks[0]!.feather, corner: node.masks[0]!.geometry.cornerRadius };
    };
    expect(at(0)).toEqual({ stroke: 2, feather: 0, corner: 4 });
    expect(at(5)).toEqual({ stroke: 7, feather: 5, corner: 14 });
    expect(at(10)).toEqual({ stroke: 12, feather: 10, corner: 24 });
  });

  it('animateLayer leaves a layer with nothing animated untouched', () => {
    const { layer } = project(shapeLayer());
    expect(animateLayer(layer, () => null)).toBe(layer);
  });
});
