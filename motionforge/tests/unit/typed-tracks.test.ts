/**
 * R4.3 — typed tracks (schema v6): colour and vec2 animation, plus the other v6 fields.
 */
import { describe, expect, it } from 'vitest';
import {
  addLayer,
  createProject,
  deserializeProject,
  serializeProject,
  validateProjectDocument,
  type Composition,
  type DocumentTypedTrack,
  type Layer,
  type ProjectDocument,
} from '@mf/doc';
import { cubicBezierProgress, mixTyped, sampleTypedKeys } from '@mf/anim';
import { linearToSrgb, srgbToLinear } from '@mf/ir';
import { evaluateFrame } from '@mf/eval';
import { renderComposition } from '@mf/render-ref';
import { typedTrackCommands } from '../../apps/motionforge/src/commands/typedTrackCommands.js';
import { copyLayers, deleteLayers, pasteLayers } from '../../apps/motionforge/src/commands/layerCommands.js';
import { precomposeLayers } from '../../apps/motionforge/src/commands/compositionCommands.js';
import { chainMatrix } from '../../apps/motionforge/src/commands/parentCommands.js';

const lin = (frame: number, value: number[]) => ({ frame, value, interpolation: 'linear' as const });
const RED = [1, 0, 0, 1];
const GREEN = [0, 1, 0, 1];

function ids(prefix = 'id') {
  let n = 0;
  return { next: () => `${prefix}-${String((n += 1))}` };
}

/** A 100×100 project with one 40×40 solid at the centre, anchored at its centre. */
function project(): { doc: ProjectDocument; layer: Layer; comp: Composition } {
  const base = addLayer(createProject(), { kind: 'solid', name: 'S', ids: { next: () => 'L1' } } as never);
  const comp0 = base.compositions[0]!;
  const layer: Layer = {
    ...comp0.layers[0]!,
    transform: { x: 50, y: 50, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
    anchor: { x: 20, y: 20 },
    solid: { color: { r: 0, g: 0, b: 1, a: 1 }, width: 40, height: 40 },
  };
  const comp: Composition = { ...comp0, settings: { ...comp0.settings, width: 100, height: 100 }, layers: [layer] };
  return { doc: { ...base, compositions: [comp] }, layer, comp };
}

const withTyped = (doc: ProjectDocument, typed: DocumentTypedTrack[]): ProjectDocument => ({
  ...doc,
  compositions: [{ ...doc.compositions[0]!, typedTracks: typed }],
});

function pixel(doc: ProjectDocument, frame: number, x: number, y: number): number[] {
  const e = evaluateFrame(doc, frame);
  if (!e.ok) throw new Error(e.detail);
  const img = renderComposition(e.frame);
  const i = (y * img.width + x) * 4;
  return [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!, img.data[i + 3]!];
}

describe('cubicBezierProgress', () => {
  it('is exact at both ends and the identity for a linear curve', () => {
    const linear = { x1: 0, y1: 0, x2: 1, y2: 1 };
    for (const x of [0, 0.1, 0.25, 0.5, 0.9, 1]) expect(cubicBezierProgress(linear, x)).toBeCloseTo(x, 12);
    expect(cubicBezierProgress({ x1: 0.42, y1: 0, x2: 0.58, y2: 1 }, 0)).toBe(0);
    expect(cubicBezierProgress({ x1: 0.42, y1: 0, x2: 0.58, y2: 1 }, 1)).toBe(1);
  });

  it('matches a bisection reference to 1e-9 and is monotonic for ease curves', () => {
    const curves = [
      { x1: 0.42, y1: 0, x2: 1, y2: 1 },
      { x1: 0, y1: 0, x2: 0.58, y2: 1 },
      { x1: 0.42, y1: 0, x2: 0.58, y2: 1 },
      { x1: 0, y1: 0.9, x2: 0.1, y2: 1 }, // steep start: Newton's flat-derivative fallback
      { x1: 1, y1: 0, x2: 1, y2: 0.1 }, // flat start
    ];
    const reference = (c: (typeof curves)[number], x: number) => {
      const bx = (t: number) => 3 * (1 - t) ** 2 * t * c.x1 + 3 * (1 - t) * t ** 2 * c.x2 + t ** 3;
      const by = (t: number) => 3 * (1 - t) ** 2 * t * c.y1 + 3 * (1 - t) * t ** 2 * c.y2 + t ** 3;
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 200; i += 1) {
        const m = (lo + hi) / 2;
        if (bx(m) < x) lo = m;
        else hi = m;
      }
      return by((lo + hi) / 2);
    };
    for (const c of curves) {
      let previous = -Infinity;
      for (let i = 0; i <= 100; i += 1) {
        const x = i / 100;
        const p = cubicBezierProgress(c, x);
        // Interior only: at an end where dx/dt = 0 the bisection reference itself cannot resolve t,
        // and the ends are exact by construction (asserted above).
        if (i > 0 && i < 100) expect(Math.abs(p - reference(c, x)), `${JSON.stringify(c)} at ${String(x)}`).toBeLessThan(1e-9);
        expect(p).toBeGreaterThanOrEqual(previous - 1e-12);
        previous = p;
      }
    }
  });
});

describe('colour is interpolated in linear light', () => {
  it('red → green passes through encode(½·linear), not the sRGB midpoint', () => {
    const mid = mixTyped(RED, GREEN, 0.5, 'color', 'srgb');
    const expected = linearToSrgb(0.5);
    expect(mid[0]).toBeCloseTo(expected, 12);
    expect(mid[1]).toBeCloseTo(expected, 12);
    expect(mid[0]).toBeGreaterThan(0.73); // the sRGB midpoint would be 0.5: visibly darker
    expect(mid[3]).toBe(1);
  });

  it('mid-tones decode before mixing: a key mixed with itself is unchanged, greys mix in light', () => {
    const c = [0.5, 0.2, 0.8, 0.6];
    const same = mixTyped(c, c, 0.3, 'color', 'srgb');
    for (let i = 0; i < 4; i += 1) expect(same[i]).toBeCloseTo(c[i]!, 12);
    const grey = mixTyped([0.2, 0.2, 0.2, 1], [0.8, 0.8, 0.8, 1], 0.5, 'color', 'srgb');
    expect(grey[0]).toBeCloseTo(linearToSrgb((srgbToLinear(0.2) + srgbToLinear(0.8)) / 2), 12);
    expect(grey[0]).not.toBeCloseTo(0.5, 2);
  });

  it('alpha is linear in every space, and a linear project mixes the stored values directly', () => {
    expect(mixTyped([0, 0, 0, 0], [0, 0, 0, 1], 0.25, 'color', 'srgb')[3]).toBe(0.25);
    expect(mixTyped([0.2, 0, 0, 1], [0.6, 0, 0, 1], 0.5, 'color', 'linear')[0]).toBeCloseTo(0.4, 12);
  });

  it('vec2 interpolates each component', () => {
    expect(mixTyped([0, 10], [100, 30], 0.25, 'vec2', 'srgb')).toEqual([25, 15]);
  });
});

describe('sampleTypedKeys', () => {
  const keys = [lin(10, [0, 0]), { frame: 20, value: [100, 0], interpolation: 'hold' as const }, { frame: 30, value: [200, 50], interpolation: 'bezier' as const, ease: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 } }, lin(40, [0, 0])];

  it('holds outside the keys and returns a key’s own value on its frame', () => {
    expect(sampleTypedKeys(keys, 0, 'vec2')).toEqual([0, 0]);
    expect(sampleTypedKeys(keys, 99, 'vec2')).toEqual([0, 0]);
    expect(sampleTypedKeys(keys, 20, 'vec2')).toBe(keys[1]!.value);
    expect(sampleTypedKeys([], 0, 'vec2')).toBeNull();
  });

  it('applies linear, hold and eased segments', () => {
    expect(sampleTypedKeys(keys, 15, 'vec2')).toEqual([50, 0]);
    expect(sampleTypedKeys(keys, 25, 'vec2')).toEqual([100, 0]);
    expect(sampleTypedKeys(keys, 35, 'vec2')![0]).toBeCloseTo(100, 9); // symmetric ease: half way at half time
    expect(sampleTypedKeys(keys, 32, 'vec2')![0]).toBeGreaterThan(160); // eased: slower than linear (160) near the start
  });
});

describe('the evaluator renders typed tracks', () => {
  it('animated solid colour: red at 0, green at 10, the linear-light mix at 5 (golden values at three frames)', () => {
    const { doc, layer } = project();
    const animated = withTyped(doc, [{ layerId: layer.id, property: 'solid.color', valueType: 'color', keys: [lin(0, RED), lin(10, GREEN)] }]);
    const mid = Math.round(linearToSrgb(0.5) * 255);
    expect(pixel(animated, 0, 50, 50)).toEqual([255, 0, 0, 255]);
    expect(pixel(animated, 5, 50, 50)).toEqual([mid, mid, 0, 255]);
    expect(pixel(animated, 10, 50, 50)).toEqual([0, 255, 0, 255]);
    // Unanimated, the same layer is its static blue.
    expect(pixel(doc, 5, 50, 50)).toEqual([0, 0, 255, 255]);
  });

  it('animated anchor and size move and resize the solid', () => {
    const { doc, layer } = project();
    const animated = withTyped(doc, [
      { layerId: layer.id, property: 'anchor', valueType: 'vec2', keys: [lin(0, [20, 20]), lin(10, [0, 0])] },
      { layerId: layer.id, property: 'solid.size', valueType: 'vec2', keys: [lin(0, [40, 40]), lin(10, [10, 10])] },
    ]);
    // Frame 0: 40×40 centred on (50, 50). Frame 10: 10×10 with its corner at (50, 50).
    const background = pixel(doc, 0, 2, 2);
    expect(pixel(animated, 0, 32, 32)).toEqual([0, 0, 255, 255]);
    expect(pixel(animated, 10, 32, 32)).toEqual(background);
    expect(pixel(animated, 10, 55, 55)).toEqual([0, 0, 255, 255]);
    expect(pixel(animated, 10, 62, 62)).toEqual(background);
  });

  it('a typed track whose declared type disagrees with the property is ignored, not coerced', () => {
    const { doc, layer } = project();
    const wrong = withTyped(doc, [{ layerId: layer.id, property: 'solid.color', valueType: 'vec2', keys: [lin(0, [1, 0])] }]);
    expect(pixel(wrong, 0, 50, 50)).toEqual([0, 0, 255, 255]);
    // A colour-typed track on a size: read as a size it would shrink the solid to half a pixel.
    const wrongSize = withTyped(doc, [{ layerId: layer.id, property: 'solid.size', valueType: 'color', keys: [lin(0, [0.5, 0.5, 0.5, 1])] }]);
    expect(pixel(wrongSize, 0, 40, 40)).toEqual([0, 0, 255, 255]);
  });

  it('a linear-input project interpolates its stored values directly', () => {
    const { doc, layer } = project();
    const linear = { ...doc, settings: { ...doc.settings, colorConfig: { ...doc.settings.colorConfig, inputSpace: 'linear' as const } } };
    const animated = withTyped(linear, [{ layerId: layer.id, property: 'solid.color', valueType: 'color', keys: [lin(0, RED), lin(10, GREEN)] }]);
    const mid = Math.round(linearToSrgb(0.5) * 255);
    expect(pixel(animated, 5, 50, 50)).toEqual([mid, mid, 0, 255]);
    expect(srgbToLinear(linearToSrgb(0.5))).toBeCloseTo(0.5, 12);
  });
});

describe('layer time offset (startFrame) on a precomp', () => {
  it('the precomp’s frame 0 sits at startFrame; before it the layer draws nothing', () => {
    const { doc } = project();
    // Precomp: a white solid whose X moves from 0 to 90 over frames 0..9.
    const pre: Composition = {
      id: 'comp-pre' as Composition['id'], name: 'Pre',
      settings: { ...doc.compositions[0]!.settings },
      layers: [{ id: 'P1' as Layer['id'], name: 'Dot', kind: 'solid', visible: true, locked: false, transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 }, solid: { color: { r: 1, g: 1, b: 1, a: 1 }, width: 10, height: 10 } }],
      tracks: [{ layerId: 'P1' as Layer['id'], property: 'transform.x', keys: [{ frame: 0, value: 0, interpolation: 'linear' }, { frame: 9, value: 90, interpolation: 'linear' }] }],
    };
    const host = doc.compositions[0]!;
    const ref: Layer = { id: 'R1' as Layer['id'], name: 'Ref', kind: 'composition-ref', visible: true, locked: false, compositionId: pre.id, refWidth: 100, refHeight: 100, startFrame: 10, transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 } };
    const d: ProjectDocument = { ...doc, compositions: [{ ...host, layers: [ref] }, pre] };
    expect(validateProjectDocument(JSON.parse(JSON.stringify(d))).ok).toBe(true);
    expect(pixel(d, 5, 5, 5)).not.toEqual([255, 255, 255, 255]); // precomp not started
    expect(pixel(d, 10, 5, 5)).toEqual([255, 255, 255, 255]); // its frame 0: dot at x 0
    expect(pixel(d, 13, 35, 5)).toEqual([255, 255, 255, 255]); // its frame 3: dot at x 30
    expect(pixel(d, 13, 5, 5)).not.toEqual([255, 255, 255, 255]);
  });
});

describe('validation of the v6 fields', () => {
  const issuesOf = (mut: (c: Record<string, unknown>, l: Record<string, unknown>) => void) => {
    const { doc, layer } = project();
    const raw = JSON.parse(serializeProject(withTyped(doc, [{ layerId: layer.id, property: 'solid.color', valueType: 'color', keys: [lin(0, RED), lin(10, GREEN)] }]))) as { compositions: Record<string, unknown>[] };
    const comp = raw.compositions[0]!;
    mut(comp, (comp['layers'] as Record<string, unknown>[])[0]!);
    const r = validateProjectDocument(raw);
    return r.ok ? [] : r.issues.map((i) => i.message);
  };

  it('accepts typed tracks, markers, a work area and a time offset', () => {
    expect(issuesOf((c, l) => {
      c['markers'] = [{ id: 'm1', frame: 0, name: 'Start' }, { id: 'm2', frame: 12, name: '' }];
      c['workArea'] = { start: 5, end: 30 };
      l['startFrame'] = -4;
    })).toEqual([]);
  });

  it.each([
    ['a colour with three channels', (c: Record<string, unknown>) => { (c['typedTracks'] as { keys: { value: number[] }[] }[])[0]!.keys[0]!.value = [1, 0, 0]; }, 'value must be 4 finite numbers'],
    ['a channel above 1', (c: Record<string, unknown>) => { (c['typedTracks'] as { keys: { value: number[] }[] }[])[0]!.keys[0]!.value = [2, 0, 0, 1]; }, 'colour channels must be within 0..1'],
    ['keys out of order', (c: Record<string, unknown>) => { (c['typedTracks'] as { keys: { frame: number }[] }[])[0]!.keys[1]!.frame = 0; }, 'frame 0 must be after 0'],
    ['bezier without an ease', (c: Record<string, unknown>) => { (c['typedTracks'] as { keys: { interpolation: string }[] }[])[0]!.keys[0]!.interpolation = 'bezier'; }, 'ease needs finite x1, y1, x2, y2 (required for bezier)'],
    ['an ease that folds back in time', (c: Record<string, unknown>) => { Object.assign((c['typedTracks'] as { keys: object[] }[])[0]!.keys[0]!, { interpolation: 'bezier', ease: { x1: 1.5, y1: 0, x2: 0.5, y2: 1 } }); }, 'ease x1 and x2 must be within 0..1'],
    ['two tracks for one property', (c: Record<string, unknown>) => { c['typedTracks'] = [...(c['typedTracks'] as object[]), ...(c['typedTracks'] as object[])]; }, 'a property has at most one typed track'],
    ['an unknown value type', (c: Record<string, unknown>) => { (c['typedTracks'] as { valueType: string }[])[0]!.valueType = 'vec3'; }, 'valueType must be color | vec2'],
    ['an empty track', (c: Record<string, unknown>) => { (c['typedTracks'] as { keys: unknown[] }[])[0]!.keys = []; }, 'a non-empty keys array is required'],
    ['unsorted markers', (c: Record<string, unknown>) => { c['markers'] = [{ id: 'a', frame: 9, name: '' }, { id: 'b', frame: 3, name: '' }]; }, 'markers must be sorted by frame'],
    ['duplicate marker ids', (c: Record<string, unknown>) => { c['markers'] = [{ id: 'a', frame: 1, name: '' }, { id: 'a', frame: 3, name: '' }]; }, 'marker ids must be unique'],
    ['a work area past the end', (c: Record<string, unknown>) => { c['workArea'] = { start: 0, end: 301 }; }, 'workArea must satisfy 0 ≤ start < end ≤ duration'],
    ['an empty work area', (c: Record<string, unknown>) => { c['workArea'] = { start: 7, end: 7 }; }, 'workArea must satisfy 0 ≤ start < end ≤ duration'],
  ])('rejects %s', (_name, mut, message) => {
    expect(issuesOf(mut)).toContain(message);
  });

  it('rejects a fractional time offset', () => {
    expect(issuesOf((_c, l) => { l['startFrame'] = 1.5; })).toContain('must be a whole frame within ±8640000 when present');
  });

  it('a project with typed tracks survives save and reload unchanged', () => {
    const { doc, layer } = project();
    const animated = withTyped(doc, [{ layerId: layer.id, property: 'anchor', valueType: 'vec2', keys: [lin(0, [1, 2]), { frame: 5, value: [3, 4], interpolation: 'bezier', ease: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 } }] }]);
    const loaded = deserializeProject(serializeProject(animated));
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(serializeProject(loaded.document)).toBe(serializeProject(animated));
  });
});

describe('typedTrackCommands', () => {
  it('keys the current value, edits keys, and removes the track with the last key', () => {
    const { doc, layer } = project();
    const keyed = typedTrackCommands.keyCurrentValue(doc, layer.id, 'solid.color', 0);
    expect(keyed.compositions[0]!.typedTracks).toEqual([{ layerId: layer.id, property: 'solid.color', valueType: 'color', keys: [lin(0, [0, 0, 1, 1])] }]);
    // An edit at another frame of an animated property writes a key, never the static.
    const edited = typedTrackCommands.editValue(keyed, layer.id, 'solid.color', 10, RED);
    expect(edited.compositions[0]!.typedTracks![0]!.keys.map((k) => [k.frame, k.value])).toEqual([[0, [0, 0, 1, 1]], [10, RED]]);
    expect(edited.compositions[0]!.layers[0]!.solid!.color).toEqual({ r: 0, g: 0, b: 1, a: 1 });
    const gone = typedTrackCommands.removeKey(typedTrackCommands.removeKey(edited, layer.id, 'solid.color', 0), layer.id, 'solid.color', 10);
    expect(gone.compositions[0]!.typedTracks).toBeUndefined();
    expect(gone.compositions[0]!.layers[0]!.solid!.color).toEqual({ r: 0, g: 0, b: 1, a: 1 });
  });

  it('an edit of an unanimated property changes its authored value', () => {
    const { doc, layer } = project();
    const edited = typedTrackCommands.editValue(doc, layer.id, 'solid.size', 7, [64, 32]);
    expect(edited.compositions[0]!.layers[0]!.solid).toMatchObject({ width: 64, height: 32 });
    expect(edited.compositions[0]!.typedTracks).toBeUndefined();
  });

  it('returns the same document for no-ops, wrong types and unknown properties', () => {
    const { doc, layer } = project();
    const keyed = typedTrackCommands.setKey(doc, layer.id, 'anchor', lin(3, [1, 1]));
    expect(typedTrackCommands.setKey(keyed, layer.id, 'anchor', lin(3, [1, 1]))).toBe(keyed);
    expect(typedTrackCommands.setKey(doc, layer.id, 'anchor', lin(3, [1, 1, 1]))).toBe(doc);
    expect(typedTrackCommands.setKey(doc, layer.id, 'solid.color', lin(3, [2, 0, 0, 1]))).toBe(doc);
    expect(typedTrackCommands.setKey(doc, layer.id, 'transform.x', lin(3, [1, 1]))).toBe(doc);
    expect(typedTrackCommands.setKey(doc, layer.id, 'shape.fill', lin(3, RED))).toBe(doc);
    expect(typedTrackCommands.removeKey(keyed, layer.id, 'anchor', 4)).toBe(keyed);
  });

  it('moves keys together and refuses a move onto a key that stays', () => {
    const { doc, layer } = project();
    let d = typedTrackCommands.setKey(doc, layer.id, 'anchor', lin(0, [0, 0]));
    d = typedTrackCommands.setKey(d, layer.id, 'anchor', lin(5, [1, 1]));
    d = typedTrackCommands.setKey(d, layer.id, 'anchor', lin(9, [2, 2]));
    const moved = typedTrackCommands.moveKeys(d, layer.id, 'anchor', [0, 5], 2);
    expect(moved.compositions[0]!.typedTracks![0]!.keys.map((k) => k.frame)).toEqual([2, 7, 9]);
    expect(typedTrackCommands.moveKeys(d, layer.id, 'anchor', [5], 4)).toBe(d);
  });
});

describe('typed tracks travel with their layers', () => {
  const animated = () => {
    const { doc, layer } = project();
    return { doc: typedTrackCommands.setKey(doc, layer.id, 'solid.color', lin(0, RED)), layer };
  };

  it('deleting a layer deletes its typed tracks', () => {
    const { doc, layer } = animated();
    const out = deleteLayers(doc, doc.compositions[0]!.id, [layer.id]);
    expect(out!.doc.compositions[0]!.typedTracks).toEqual([]);
  });

  it('copy and paste give the copy its own typed tracks', () => {
    const { doc, layer } = animated();
    const clip = copyLayers(doc, doc.compositions[0]!.id, [layer.id])!;
    expect(clip.typedTracks).toHaveLength(1);
    const pasted = pasteLayers(doc, doc.compositions[0]!.id, clip, ids('p'));
    if (!pasted || 'refused' in pasted) throw new Error('paste failed');
    const typed = pasted.doc.compositions[0]!.typedTracks!;
    expect(typed.map((t) => t.layerId as string).sort()).toEqual([layer.id as string, pasted.layerIds[0]!].sort());
  });

  it('precompose moves typed tracks into the precomp', () => {
    const { doc, layer } = animated();
    const out = precomposeLayers(doc, doc.compositions[0]!.id, [layer.id], ids('c'), 0);
    if (!out || 'refused' in out) throw new Error('precompose failed');
    expect(out.doc.compositions[0]!.typedTracks ?? []).toEqual([]);
    expect(out.doc.compositions[1]!.typedTracks).toHaveLength(1);
    expect(out.doc.compositions[1]!.typedTracks![0]!.layerId).toBe(layer.id);
  });

  it('parenting reads an animated anchor at the frame it evaluates', () => {
    const { doc, layer } = project();
    const d = typedTrackCommands.setKey(typedTrackCommands.setKey(doc, layer.id, 'anchor', lin(0, [0, 0])), layer.id, 'anchor', lin(10, [20, 0]));
    const comp = d.compositions[0]!;
    expect(chainMatrix(comp, layer.id, 0).m[6]).toBe(50);
    expect(chainMatrix(comp, layer.id, 10).m[6]).toBe(30);
  });
});
