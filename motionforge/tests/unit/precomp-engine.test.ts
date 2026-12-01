/**
 * R3.6 engine fixes, each measured where it matters — exact frames or rendered pixels.
 *
 *  - BUG-12: `mapFrame` uses exact rational arithmetic and picks the child frame whose interval
 *    contains the parent frame's start time.
 *  - BUG-23: a composition-ref's placement reaches the nested layers (it was ignored, so every
 *    precomp drew at the origin, unscaled), and the precomp is clipped to its own frame.
 *  - BUG-24: the reference renderer applies a container's masks in the container's space, like
 *    the GPU compiler.
 */
import { describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import { addLayer, createProject, type Composition, type Layer, type ProjectDocument } from '@mf/doc';
import { evaluateFrame, floorDiv, mapFrame } from '@mf/eval';
import { linearFromSrgb, mat3FromTRS, type EvaluatedFrame, type GroupNode, type SceneNode, type SolidNode } from '@mf/ir';
import { renderComposition } from '@mf/render-ref';

const comp = (fpsNumerator: number, fpsDenominator: number): Composition =>
  ({ settings: { fpsNumerator, fpsDenominator } }) as unknown as Composition;

describe('mapFrame (BUG-12)', () => {
  it('is the identity for equal rates, including equal rates written differently', () => {
    expect(mapFrame(comp(30000, 1001), comp(30000, 1001), 1234)).toBe(1234);
    expect(mapFrame(comp(60, 2), comp(30, 1), 77)).toBe(77);
  });

  it('maps 60 → 30 to the containing frame, not the nearest', () => {
    // Parent frame 1 starts at 1/60 s, inside child frame 0 (0 … 1/30 s). Rounding said 1.
    const got = [0, 1, 2, 3, 4, 5].map((f) => mapFrame(comp(60, 1), comp(30, 1), f));
    expect(got).toEqual([0, 0, 1, 1, 2, 2]);
  });

  it('maps 30 → 60 to even frames', () => {
    expect([0, 1, 2, 3].map((f) => mapFrame(comp(30, 1), comp(60, 1), f))).toEqual([0, 2, 4, 6]);
  });

  it('nests 30 fps in 29.97 exactly: one dropped child frame per 1000 parent frames', () => {
    const parent = comp(30000, 1001);
    const child = comp(30, 1);
    // child = ⌊f · 1001 · 30 / 30000⌋ = ⌊f · 1.001⌋
    expect(mapFrame(parent, child, 999)).toBe(999);
    expect(mapFrame(parent, child, 1000)).toBe(1001);
    // One hour of 29.97 is 107 892 frames; its last starts at 3599.996 s, inside 30 fps frame 107 999.
    expect(mapFrame(parent, child, 107892)).toBe(107999);
    for (let f = 0; f < 3000; f += 1) {
      expect(mapFrame(parent, child, f)).toBe(Number((BigInt(f) * 1001n * 30n) / 30000n));
    }
  });

  it('nests 29.97 in 30, 60 and 24 against BigInt ground truth', () => {
    const child = comp(30000, 1001);
    for (const [pn, pd] of [
      [30, 1],
      [60, 1],
      [24, 1],
      [24000, 1001],
    ] as const) {
      for (let f = 0; f < 5000; f += 7) {
        const exact = Number((BigInt(f) * BigInt(pd) * 30000n) / (BigInt(pn) * 1001n));
        expect(mapFrame(comp(pn, pd), child, f)).toBe(exact);
      }
    }
  });

  it('floorDiv is exact where the float quotient is not', () => {
    // 2^53-scale numerators: the float quotient rounds up across the integer boundary.
    const b = 3;
    const a = 3 * 1_000_000_000_000_000 - 1; // below 2^53 · 0.4
    expect(floorDiv(a, b)).toBe(Number(BigInt(a) / BigInt(b)));
    expect(floorDiv(10, 5)).toBe(2);
    expect(floorDiv(9, 5)).toBe(1);
  });
});

/* ------------------------------------------------------------------ *
 * BUG-23 — placement of a nested composition
 * ------------------------------------------------------------------ */

const T = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 };
const BLACK = { r: 0, g: 0, b: 0, a: 1 };

/** Outer 128×128 black comp with a 64×64 inner comp holding one white 40×40 solid. */
function precompDoc(ref: { x: number; y: number; scale: number; refW?: number; refH?: number; solidX?: number }) {
  const ids = sequentialIdSource();
  let doc: ProjectDocument = createProject({ ids, width: 128, height: 128 });
  const outer = doc.compositions[0]!;
  const inner: Composition = {
    ...outer,
    id: 'comp-inner' as Composition['id'],
    name: 'Inner',
    layers: [],
    settings: { ...outer.settings, width: 64, height: 64, background: BLACK },
  };
  doc = { ...doc, compositions: [{ ...outer, settings: { ...outer.settings, background: BLACK } }, inner] };
  doc = addLayer(doc, {
    ids,
    compositionId: inner.id,
    kind: 'solid',
    name: 'White',
    transform: { ...T, x: ref.solidX ?? 0 },
    solid: { width: 40, height: 40, color: { r: 1, g: 1, b: 1, a: 1 } },
  });
  doc = addLayer(doc, { ids, compositionId: outer.id, kind: 'solid', name: 'Ref', transform: { ...T, x: ref.x, y: ref.y, scaleX: ref.scale, scaleY: ref.scale }, solid: { width: 1, height: 1, color: BLACK } });
  const o = doc.compositions[0]!;
  const layers = o.layers.map((l) => {
    if (l.name !== 'Ref') return l;
    const { solid: _solid, ...rest } = l as Layer & { solid?: unknown };
    return { ...rest, kind: 'composition-ref', compositionId: inner.id, refWidth: ref.refW ?? 64, refHeight: ref.refH ?? 64 } as unknown as Layer;
  });
  return { ...doc, compositions: [{ ...o, layers }, doc.compositions[1]!] };
}

function luma(doc: ProjectDocument, x: number, y: number, frame = 0): number {
  const e = evaluateFrame(doc, frame);
  if (!e.ok) throw new Error(e.detail);
  const img = renderComposition(e.frame);
  return img.data[(y * img.width + x) * 4]!;
}

describe('composition-ref placement (BUG-23)', () => {
  it('draws the nested layer where the ref is placed, not at the origin', () => {
    const doc = precompDoc({ x: 50, y: 50, scale: 1 });
    expect(luma(doc, 60, 60)).toBe(255); // inside 50…90
    expect(luma(doc, 10, 10)).toBe(0); // where the bug drew it
  });

  it('applies the ref scale to the nested layer', () => {
    const doc = precompDoc({ x: 0, y: 0, scale: 2 });
    expect(luma(doc, 70, 70)).toBe(255); // 40 × 2 = 80 px
    expect(luma(doc, 90, 90)).toBe(0);
  });

  it('applies refWidth/refHeight as a size, not as a crop', () => {
    const doc = precompDoc({ x: 0, y: 0, scale: 1, refW: 128, refH: 128 });
    expect(luma(doc, 70, 70)).toBe(255);
  });

  it('clips nested content to the nested composition frame', () => {
    // Solid at x = 40 in a 64-wide comp spans 40…80; only 40…64 is inside the comp.
    const doc = precompDoc({ x: 0, y: 0, scale: 1, solidX: 40 });
    expect(luma(doc, 50, 10)).toBe(255);
    expect(luma(doc, 70, 10)).toBe(0);
  });
});

/* ------------------------------------------------------------------ *
 * BUG-24 — container masks follow the container
 * ------------------------------------------------------------------ */

describe('reference renderer container masks (BUG-24)', () => {
  it('a moved group keeps its mask over its content', () => {
    const W = 64;
    const child: SolidNode = {
      kind: 'solid-rect',
      id: 's',
      rect: { x: 0, y: 0, width: 32, height: 32 },
      transform: mat3FromTRS(32, 0, 1, 1, 0), // already composed with the group, as the evaluator emits
      paint: { kind: 'solid', color: linearFromSrgb(1, 1, 1, 1) },
      opacity: 1,
      blend: 'normal',
    };
    const group: GroupNode = {
      kind: 'group',
      id: 'g',
      transform: mat3FromTRS(32, 0, 1, 1, 0),
      opacity: 1,
      blend: 'normal',
      masks: [
        {
          id: 'm',
          mode: 'intersect',
          inverted: false,
          feather: 0,
          geometry: { kind: 'rect', x: 0, y: 0, width: 16, height: 32, cornerRadius: 0 },
        },
      ] as never,
      effects: [],
      children: [child],
    };
    const tree: SceneNode[] = [group];
    const img = renderComposition({
      irVersion: 2,
      frame: 0,
      timeSeconds: 0,
      width: W,
      height: W,
      background: linearFromSrgb(0, 0, 0, 1),
      nodes: tree,
      tree,
    } as EvaluatedFrame);
    const at = (x: number, y: number) => img.data[(y * W + x) * 4]!;
    expect(at(40, 10)).toBe(255); // mask spans group-local 0…16 → composition 32…48
    expect(at(56, 10)).toBe(0);
  });
});
