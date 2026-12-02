/**
 * R4.2 — `propertyCommands`: one set of keying rules for every registry property, and
 * `keyAnimatedChanges`, which makes the older panels key animated properties instead of writing
 * an invisible authored value.
 */
import { describe, expect, it } from 'vitest';
import { addLayer, createProject, validateProjectDocument, type Layer, type ProjectDocument } from '@mf/doc';
import { MAX_SOLID_SIZE } from '@mf/doc';
import {
  clampToSpec,
  keyAnimatedChanges,
  layerAtFrame,
  propertyCommands,
  propertyGroups,
  propertyValueAt,
} from '../../apps/motionforge/src/commands/propertyCommands.js';
import { defaultEffect, effectCommands } from '../../apps/motionforge/src/commands/effectCommands.js';
import { propertySpec } from '@mf/anim';

const RED = { r: 1, g: 0, b: 0, a: 1 };

function project(): { doc: ProjectDocument; compId: string; layerId: string } {
  const base = addLayer(createProject(), { kind: 'solid', name: 'L', ids: { next: () => 'L1' } } as never);
  const comp = base.compositions[0]!;
  const { solid: _s, ...plain } = comp.layers[0]!;
  const layer = {
    ...plain,
    kind: 'shape',
    shape: { kind: 'rect', x: 0, y: 0, width: 100, height: 100, cornerRadius: 0 },
    fill: RED,
    stroke: { color: RED, width: 2 },
    effects: [defaultEffect('gaussian-blur', 'fx-1')],
  } as Layer;
  return { doc: { ...base, compositions: [{ ...comp, layers: [layer] }] }, compId: comp.id as string, layerId: 'L1' };
}

const layerOf = (doc: ProjectDocument) => doc.compositions[0]!.layers[0]!;
const valueAt = (doc: ProjectDocument, path: string, frame: number) => {
  const comp = doc.compositions[0]!;
  return propertyValueAt(doc, comp, comp.layers[0]!, propertySpec(comp.layers[0]!, path)!, frame);
};

/** Animate `path` from `a` at frame 0 to `b` at frame 10. */
function animate(doc: ProjectDocument, compId: string, layerId: string, path: string, a: number | number[], b: number | number[]): ProjectDocument {
  let d = propertyCommands.setValue(doc, compId, layerId, path, 0, a)?.doc ?? doc;
  d = propertyCommands.setAnimated(d, compId, layerId, path, 0, true)!.doc;
  return propertyCommands.setValue(d, compId, layerId, path, 10, b)!.doc;
}

describe('propertyCommands', () => {
  it('stopwatch on keys the shown value; off removes the keys and keeps the value shown at the playhead', () => {
    const { doc, compId, layerId } = project();
    const d = animate(doc, compId, layerId, 'effect.fx-1.radius', 0, 20);
    expect(valueAt(d, 'effect.fx-1.radius', 5)).toBe(10);
    const off = propertyCommands.setAnimated(d, compId, layerId, 'effect.fx-1.radius', 5, false)!;
    expect(off.label).toBe('Stop animating Radius');
    expect(off.doc.compositions[0]!.tracks).toEqual([]);
    expect(layerOf(off.doc).effects![0]!.params['radius']).toBe(10);
    // Turning it off when it is already off is not an edit.
    expect(propertyCommands.setAnimated(off.doc, compId, layerId, 'effect.fx-1.radius', 5, false)).toBeNull();
  });

  it('the same for a colour: stopping keeps the linear-light mix shown at the playhead', () => {
    const { doc, compId, layerId } = project();
    const d = animate(doc, compId, layerId, 'shape.fill', [1, 0, 0, 1], [0, 1, 0, 1]);
    const shown = valueAt(d, 'shape.fill', 5) as number[];
    expect(shown[0]).toBeGreaterThan(0.7);
    const off = propertyCommands.setAnimated(d, compId, layerId, 'shape.fill', 5, false)!.doc;
    expect(off.compositions[0]!.typedTracks).toBeUndefined();
    const fill = layerOf(off).fill!;
    expect([fill.r, fill.g, fill.b, fill.a]).toEqual(shown);
  });

  it('an edit keys an animated property (editing the key on its frame) and sets an unanimated one', () => {
    const { doc, compId, layerId } = project();
    const set = propertyCommands.setValue(doc, compId, layerId, 'shape.stroke.width', 3, 7)!;
    expect(set.label).toBe('Set Stroke width');
    expect(layerOf(set.doc).stroke!.width).toBe(7);
    const d = animate(doc, compId, layerId, 'shape.stroke.width', 1, 9);
    const between = propertyCommands.setValue(d, compId, layerId, 'shape.stroke.width', 4, 2)!;
    expect(between.label).toBe('Key Stroke width at 4');
    expect(between.doc.compositions[0]!.tracks[0]!.keys.map((k) => [k.frame, k.value])).toEqual([[0, 1], [4, 2], [10, 9]]);
    const onKey = propertyCommands.setValue(d, compId, layerId, 'shape.stroke.width', 10, 3)!;
    expect(onKey.doc.compositions[0]!.tracks[0]!.keys.map((k) => k.value)).toEqual([1, 3]);
    // The authored value is untouched by keyed edits.
    expect(layerOf(between.doc).stroke!.width).toBe(layerOf(d).stroke!.width);
  });

  it('values are clamped to the property’s range, so an edit cannot make the document invalid', () => {
    const { doc, compId, layerId } = project();
    const huge = propertyCommands.setValue(doc, compId, layerId, 'effect.fx-1.radius', 0, 1e9)!;
    expect(layerOf(huge.doc).effects![0]!.params['radius']).toBe(100);
    expect(propertyCommands.setValue(doc, compId, layerId, 'transform.opacity', 0, Number.NaN)).toBeNull();
    const solidSpec = propertySpec(addLayer(createProject(), { kind: 'solid', ids: { next: () => 'S' } } as never).compositions[0]!.layers[0]!, 'solid.size')!;
    expect(clampToSpec(solidSpec, [0, 1e9])).toEqual([1, MAX_SOLID_SIZE]);
    expect(clampToSpec(propertySpec(layerOf(doc), 'shape.fill')!, [2, -1, 0.5, 1])).toEqual([1, 0, 0.5, 1]);
    expect(validateProjectDocument(JSON.parse(JSON.stringify(huge.doc))).ok).toBe(true);
  });

  it('refuses edits on a locked layer and unknown properties', () => {
    const { doc, compId, layerId } = project();
    const locked = { ...doc, compositions: [{ ...doc.compositions[0]!, layers: [{ ...layerOf(doc), locked: true }] }] };
    expect(propertyCommands.toggleKey(locked, compId, layerId, 'shape.fill', 0)).toBeNull();
    expect(propertyCommands.setValue(locked, compId, layerId, 'shape.fill', 0, [0, 0, 0, 1])).toBeNull();
    expect(propertyCommands.toggleKey(doc, compId, layerId, 'solid.color', 0)).toBeNull();
  });

  it('the tree model reports key navigation and groups', () => {
    const { doc, compId, layerId } = project();
    const d = animate(doc, compId, layerId, 'effect.fx-1.radius', 0, 20);
    const comp = d.compositions[0]!;
    const groups = propertyGroups(d, comp, comp.layers[0]!, 5);
    expect(groups.map((g) => g.label)).toEqual(['Transform', 'Shape', 'Gaussian Blur']);
    const row = groups[2]!.rows.find((r) => r.spec.path === 'effect.fx-1.radius')!;
    expect(row).toMatchObject({ animated: true, keyedHere: false, previousKey: 0, nextKey: 10, value: 10 });
    expect(groups[2]!.animated).toBe(true);
    expect(groups[1]!.animated).toBe(false);
  });
});

describe('keyAnimatedChanges: older panels key animated properties', () => {
  it('an effect parameter edited through effectCommands while animated becomes a key, not an invisible static', () => {
    const { doc, compId, layerId } = project();
    const d = animate(doc, compId, layerId, 'effect.fx-1.radius', 0, 20);
    const staticEdit = effectCommands.setEffectParam(d, layerId, 'fx-1', 'radius', 50);
    const keyed = keyAnimatedChanges(d, staticEdit, 5);
    expect(layerOf(keyed).effects![0]!.params['radius']).toBe(layerOf(d).effects![0]!.params['radius']);
    expect(keyed.compositions[0]!.tracks[0]!.keys.map((k) => [k.frame, k.value])).toEqual([[0, 0], [5, 50], [10, 20]]);
    expect(valueAt(keyed, 'effect.fx-1.radius', 5)).toBe(50);
  });

  it('rebuilding an object from the values shown at the playhead adds no keys for the untouched fields', () => {
    const { doc, compId, layerId } = project();
    const d = animate(doc, compId, layerId, 'shape.stroke.color', [1, 0, 0, 1], [0, 0, 1, 1]);
    const comp = d.compositions[0]!;
    // The Shape panel shows `layerAtFrame` and rebuilds the whole stroke when only the width changes.
    const shownLayer = layerAtFrame(d, comp, comp.layers[0]!, 5);
    const staticEdit = effectCommands.setLayerStroke(d, layerId, { ...shownLayer.stroke!, width: 6 });
    const out = keyAnimatedChanges(d, staticEdit, 5);
    expect(layerOf(out).stroke!.width).toBe(6); // unanimated: the static edit stands
    expect(out.compositions[0]!.typedTracks![0]!.keys.map((k) => k.frame)).toEqual([0, 10]); // no spurious colour key
    expect(layerOf(out).stroke!.color).toEqual(layerOf(d).stroke!.color); // authored colour restored
  });

  it('leaves edits of unanimated layers, and no-ops, exactly as they were', () => {
    const { doc, layerId } = project();
    const edit = effectCommands.setEffectParam(doc, layerId, 'fx-1', 'radius', 30);
    expect(keyAnimatedChanges(doc, edit, 5)).toBe(edit);
    expect(keyAnimatedChanges(doc, doc, 5)).toBe(doc);
  });
});
