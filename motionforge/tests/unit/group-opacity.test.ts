/**
 * BUG-21 regression, end to end: document → evaluator → reference renderer.
 *
 * A group at 50% containing an opaque layer must look exactly like that layer at 50% with no group.
 * Before the fix the evaluator multiplied the group's opacity into the child *and* the container
 * applied it again, so the group drew at 25%. The renderer's own IR tests build children by hand at
 * opacity 1 and could not see this; only going through the evaluator does.
 */
import { describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import { addLayer, createProject, type Layer, type ProjectDocument } from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import { renderComposition } from '@mf/render-ref';

const T = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 };
const white = { color: { r: 1, g: 1, b: 1, a: 1 }, width: 100, height: 100 };

const pixel = (doc: ProjectDocument): number[] => {
  const e = evaluateFrame(doc, 0);
  if (!e.ok) throw new Error(e.detail);
  const img = renderComposition(e.frame);
  const i = (10 * img.width + 10) * 4;
  return [...img.data.slice(i, i + 4)].map(Number);
};

/** Nest `layers` (outermost first) so each is the parent of the next; the last is a white solid. */
function nested(opacities: readonly number[], leafOpacity = 1): ProjectDocument {
  let doc = createProject({ ids: sequentialIdSource(), width: 32, height: 32 });
  const ids = sequentialIdSource(100);
  for (const [i, o] of opacities.entries()) doc = addLayer(doc, { ids, name: `G${String(i)}`, kind: 'group', transform: { ...T, opacity: o } });
  doc = addLayer(doc, { ids, name: 'S', kind: 'solid', solid: white, transform: { ...T, opacity: leafOpacity } });
  const comp = doc.compositions[0]!;
  const layers = comp.layers.map((l, i) => (i === 0 ? l : ({ ...l, parentId: comp.layers[i - 1]!.id } as Layer)));
  return { ...doc, compositions: [{ ...comp, layers }] };
}

describe('group opacity is applied once (BUG-21)', () => {
  it('a 50% group around an opaque layer looks like the layer at 50%', () => {
    expect(pixel(nested([0.5]))).toEqual(pixel(nested([], 0.5)));
  });

  it('nested groups multiply once per level: 50% · 50% · 80% leaf = 20%', () => {
    expect(pixel(nested([0.5, 0.5], 0.8))).toEqual(pixel(nested([], 0.2)));
  });

  it('an opaque group changes nothing', () => {
    expect(pixel(nested([1, 1], 0.6))).toEqual(pixel(nested([], 0.6)));
  });
});
