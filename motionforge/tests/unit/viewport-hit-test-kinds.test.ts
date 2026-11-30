/**
 * R2.3 / BUG-02 — selection, bounds and hit-testing for **every** layer kind.
 *
 * Until R2 `hitTest.ts` skipped every node that was not a `solid-rect`, so shape, text, image,
 * particle, graph and 3D layers could not be clicked, outlined or dragged. Nodes are built by hand
 * (as in `viewport-hit-test.test.ts`) so evaluation bugs cannot mask hit-test bugs; one test at the
 * end goes through the real evaluator for a graph layer.
 */
import { describe, expect, it } from 'vitest';
import { mat3FromTRS, type EvaluatedFrame, type RenderNode } from '@mf/ir';
import { evaluateFrame } from '@mf/eval';
import {
  hitTestFrame,
  localFootprint,
  nodeBounds,
  nodeContainsPoint,
  nodeForLayer,
  nodeKindLabel,
} from '../../apps/motionforge/src/features/viewport/hitTest.js';
import { applyDeltaAboutPivot, ghostCorners } from '../../apps/motionforge/src/features/viewport/gizmo.js';
import { evaluateGraphPixels } from '../../apps/motionforge/src/renderer/graph-pixels.js';
import { projectWithGraph, solidGraph } from '../support/graph-docs.js';

const at = (x: number, y: number, s = 1, deg = 0) => mat3FromTRS(x, y, s, s, (deg * Math.PI) / 180);
const common = { opacity: 1, masks: [], effects: [], blend: 'normal' as const };
const frame = (nodes: readonly RenderNode[]): EvaluatedFrame =>
  ({ irVersion: 1, frame: 0, timeSeconds: 0, width: 1920, height: 1080, background: { r: 0, g: 0, b: 0, a: 1 }, nodes }) as unknown as EvaluatedFrame;

const shape = (id: string, geometry: unknown, transform = at(100, 100), fill = true, strokeWidth = 0) =>
  ({ kind: 'shape', id, geometry, transform, fill: fill ? { r: 1, g: 1, b: 1, a: 1 } : null, stroke: strokeWidth > 0 ? { color: { r: 1, g: 1, b: 1, a: 1 }, width: strokeWidth } : null, ...common }) as unknown as RenderNode;
const image = (id: string, transform = at(200, 100), assetId = 'a1') =>
  ({ kind: 'image', id, assetId, width: 4, height: 4, pixels: new Uint8ClampedArray(64), rect: { x: 0, y: 0, width: 80, height: 40 }, transform, colourSpace: 'srgb', ...common }) as unknown as RenderNode;
const text = (id: string) =>
  ({ kind: 'text', id, clusters: [], transform: at(300, 300), bounds: { x: 0, y: -30, width: 120, height: 40 }, ...common }) as unknown as RenderNode;
const particle = (id: string, count = 10) =>
  ({ kind: 'particle', id, transform: at(960, 540), count, bounds: { x: -50, y: -50, width: 100, height: 100 }, ...common }) as unknown as RenderNode;
const scene3d = (id: string) =>
  ({ kind: 'scene3d', id, transform: at(0, 0), width: 1920, height: 1080, ...common }) as unknown as RenderNode;
const compRef = (id: string) =>
  ({ kind: 'composition-ref', id, compositionId: 'c2', transform: at(1000, 600, 0.5), width: 400, height: 200, children: [], ...common }) as unknown as RenderNode;

describe('every layer kind has a footprint and can be hit (BUG-02)', () => {
  const cases: [string, RenderNode, { x: number; y: number }, { x: number; y: number }][] = [
    ['shape rect', shape('s', { kind: 'rect', x: 0, y: 0, width: 50, height: 50, cornerRadius: 0 }), { x: 120, y: 120 }, { x: 160, y: 160 }],
    ['shape ellipse (exact, not its box)', shape('e', { kind: 'ellipse', x: 0, y: 0, width: 100, height: 100 }), { x: 150, y: 150 }, { x: 103, y: 103 }],
    ['shape polygon (centred on origin)', shape('p', { kind: 'polygon', sides: 6, radius: 40, rotationDeg: 0 }), { x: 100, y: 100 }, { x: 150, y: 150 }],
    ['image', image('i'), { x: 240, y: 120 }, { x: 290, y: 120 }],
    ['graph output', image('g', at(0, 0), 'graph:graph-1'), { x: 40, y: 20 }, { x: 90, y: 20 }],
    ['text', text('t'), { x: 350, y: 290 }, { x: 350, y: 320 }],
    ['particle emitter', particle('pe'), { x: 960, y: 540 }, { x: 1020, y: 540 }],
    ['3D scene (flat composited bounds)', scene3d('3d'), { x: 5, y: 5 }, { x: 1925, y: 5 }],
    ['composition reference', compRef('cr'), { x: 1100, y: 650 }, { x: 1250, y: 650 }],
  ];
  for (const [label, node, inside, outside] of cases) {
    it(`${label}: hit inside, miss outside, has bounds`, () => {
      expect(nodeContainsPoint(node, inside)).toBe(true);
      expect(nodeContainsPoint(node, outside)).toBe(false);
      expect(hitTestFrame(frame([node]), inside).layerId).toBe(node.id);
      expect(nodeBounds(node)).not.toBeNull();
    });
  }

  it('an open line is hittable along its stroke, with slack for thin strokes', () => {
    const line = shape('l', { kind: 'line', x1: 0, y1: 0, x2: 200, y2: 0, width: 1 }, at(0, 500), false, 1);
    expect(nodeContainsPoint(line, { x: 100, y: 500 })).toBe(true);
    expect(nodeContainsPoint(line, { x: 100, y: 503 })).toBe(false);
    expect(nodeContainsPoint(line, { x: 100, y: 503 }, 4)).toBe(true);
  });

  it('a stroke-only shape is hit on its stroke, not in its hollow middle', () => {
    const ring = shape('r', { kind: 'rect', x: 0, y: 0, width: 100, height: 100, cornerRadius: 0 }, at(0, 0), false, 4);
    expect(nodeContainsPoint(ring, { x: 1, y: 50 })).toBe(true);
    expect(nodeContainsPoint(ring, { x: 50, y: 50 })).toBe(false);
  });

  it('an emitter with no live particles has no footprint', () => {
    expect(localFootprint(particle('pe', 0))).toBeNull();
    expect(nodeContainsPoint(particle('pe', 0), { x: 960, y: 540 })).toBe(false);
  });

  it('honours rotation for non-solid kinds', () => {
    const rotated = image('i', at(500, 500, 1, 90)); // 80×40 rotated 90° clockwise → spans x 460..500, y 500..580
    expect(nodeContainsPoint(rotated, { x: 480, y: 560 })).toBe(true);
    expect(nodeContainsPoint(rotated, { x: 560, y: 520 })).toBe(false);
    const b = nodeBounds(rotated)!;
    expect(b.minX).toBeCloseTo(460);
    expect(b.maxY).toBeCloseTo(580);
  });

  it('picks the topmost of mixed kinds and descends into groups for their children', () => {
    const below = image('below', at(0, 0));
    const child = shape('child', { kind: 'rect', x: 0, y: 0, width: 20, height: 20, cornerRadius: 0 }, at(10, 10));
    const group = { kind: 'group', id: 'grp', transform: at(0, 0), children: [child], ...common } as unknown as RenderNode;
    const f = frame([below, group]);
    expect(hitTestFrame(f, { x: 15, y: 15 }).layerId).toBe('child');
    expect(hitTestFrame(f, { x: 60, y: 30 }).layerId).toBe('below');
    expect(nodeForLayer(f, 'child')?.id).toBe('child');
  });

  it('labels each kind for the selection caption', () => {
    expect(nodeKindLabel(image('g', at(0, 0), 'graph:x'))).toBe('Graph');
    expect(nodeKindLabel(text('t'))).toBe('Text');
    expect(nodeKindLabel(scene3d('3d'))).toBe('3D scene');
  });

  it('selects a real graph layer through the evaluator, and follows its transform', () => {
    const base = projectWithGraph(solidGraph());
    const doc = {
      ...base,
      compositions: base.compositions.map((c) => ({
        ...c,
        layers: c.layers.map((l) => ({ ...l, transform: { ...l.transform, x: 100, y: 50, scaleX: 0.25, scaleY: 0.25, rotationDeg: 0 } })),
      })),
    };
    const result = evaluateFrame(doc, 0, { imagePixels: evaluateGraphPixels(doc, new Map()).pixels });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const layerId = doc.compositions[0]!.layers[0]!.id as string;
    const w = doc.compositions[0]!.settings.width * 0.25;
    expect(hitTestFrame(result.frame, { x: 100 + w / 2, y: 60 }).layerId).toBe(layerId);
    expect(hitTestFrame(result.frame, { x: 100 + w + 10, y: 60 }).layerId).toBeNull();
  });
});

describe('gizmo commits pivot about the selection centre (R2.3)', () => {
  /** World position of a layer-local point under a plain transform, via the IR's own matrix. */
  const world = (t: { x: number; y: number; scaleX: number; scaleY: number; rotationDeg: number }, p: { x: number; y: number }) => {
    const m = mat3FromTRS(t.x, t.y, t.scaleX, t.scaleY, (t.rotationDeg * Math.PI) / 180).m;
    return { x: m[0]! * p.x + m[3]! * p.y + m[6]!, y: m[1]! * p.x + m[4]! * p.y + m[7]! };
  };
  const start = { x: 100, y: 100, scaleX: 1, scaleY: 1, rotationDeg: 0 };
  const centreLocal = { x: 50, y: 50 }; // a 100×100 solid

  it('scaling keeps the centre where it was', () => {
    const pivot = world(start, centreLocal);
    const next = applyDeltaAboutPivot(start, { x: 0, y: 0, scaleX: 2, scaleY: 2, rotationDeg: 0 }, pivot);
    expect(next.scaleX).toBe(2);
    const after = world(next, centreLocal);
    expect(after.x).toBeCloseTo(pivot.x);
    expect(after.y).toBeCloseTo(pivot.y);
  });

  it('rotating keeps the centre where it was, from an already rotated and scaled start', () => {
    const t = { x: 300, y: 200, scaleX: 1.5, scaleY: 0.5, rotationDeg: 30 };
    const pivot = world(t, centreLocal);
    const next = applyDeltaAboutPivot(t, { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 45 }, pivot);
    expect(next.rotationDeg).toBe(75);
    const after = world(next, centreLocal);
    expect(after.x).toBeCloseTo(pivot.x);
    expect(after.y).toBeCloseTo(pivot.y);
  });

  it('a pure move is unchanged by the pivot', () => {
    const next = applyDeltaAboutPivot(start, { x: 25, y: -10, scaleX: 1, scaleY: 1, rotationDeg: 0 }, { x: 999, y: 999 });
    expect(next).toEqual({ x: 125, y: 90, scaleX: 1, scaleY: 1, rotationDeg: 0 });
  });

  it('the ghost shows the same outline the commit produces', () => {
    const solid = { kind: 'solid-rect', id: 's', rect: { x: 0, y: 0, width: 100, height: 100 }, transform: at(100, 100), paint: { kind: 'solid', color: { r: 1, g: 0, b: 0, a: 1 } }, opacity: 1 } as unknown as RenderNode;
    const bounds = nodeBounds(solid)!;
    const delta = { x: 10, y: 0, scaleX: 1.5, scaleY: 1.5, rotationDeg: 0 };
    const next = applyDeltaAboutPivot(start, delta, { x: 150, y: 150 });
    const committed = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }].map((p) => world(next, p));
    const ghost = ghostCorners(bounds, delta);
    ghost.forEach((g, i) => {
      expect(g.x).toBeCloseTo(committed[i]!.x);
      expect(g.y).toBeCloseTo(committed[i]!.y);
    });
  });
});

describe('pointer slack never steals a direct hit', () => {
  it('a direct hit on a lower layer beats a near miss on the layer above it', () => {
    const lower = { kind: 'solid-rect', id: 'lower', rect: { x: 0, y: 0, width: 100, height: 100 }, transform: at(80, 80), paint: { kind: 'solid', color: { r: 1, g: 0, b: 0, a: 1 } }, opacity: 1 } as unknown as RenderNode;
    const upper = { ...lower, id: 'upper', transform: at(144, 144) } as unknown as RenderNode;
    const f = frame([lower, upper]);
    expect(hitTestFrame(f, { x: 130, y: 130 }, 20).layerId).toBe('lower');
    // A large filled area gets no slack: a click just outside it is a click on empty canvas.
    expect(hitTestFrame(f, { x: 250, y: 250 }, 10).layerId).toBeNull();
  });

  it('a click inside a filled layer selects it even when a thin line above passes close by', () => {
    // The line gets slack (it is 1 px wide); the solid underneath is hit exactly. Exact wins.
    const lower = { kind: 'solid-rect', id: 'lower', rect: { x: 0, y: 0, width: 400, height: 400 }, transform: at(300, 300), paint: { kind: 'solid', color: { r: 1, g: 0, b: 0, a: 1 } }, opacity: 1 } as unknown as RenderNode;
    const line = shape('line', { kind: 'line', x1: 0, y1: 0, x2: 200, y2: 0, width: 1 }, at(400, 500), false, 1);
    const f = frame([lower, line]);
    expect(hitTestFrame(f, { x: 500, y: 503 }, 6).layerId).toBe('lower');
    // On the line itself, the line (painted above) wins.
    expect(hitTestFrame(f, { x: 500, y: 500 }, 6).layerId).toBe('line');
    // Off the solid, the slack still lets the line be picked.
    const alone = frame([line]);
    expect(hitTestFrame(alone, { x: 500, y: 503 }, 6).layerId).toBe('line');
  });

  it('small targets do get slack', () => {
    const tiny = { kind: 'solid-rect', id: 'tiny', rect: { x: 0, y: 0, width: 6, height: 6 }, transform: at(500, 500), paint: { kind: 'solid', color: { r: 1, g: 0, b: 0, a: 1 } }, opacity: 1 } as unknown as RenderNode;
    expect(hitTestFrame(frame([tiny]), { x: 510, y: 503 }, 5).layerId).toBe('tiny');
    expect(hitTestFrame(frame([tiny]), { x: 520, y: 503 }, 5).layerId).toBeNull();
  });
});
