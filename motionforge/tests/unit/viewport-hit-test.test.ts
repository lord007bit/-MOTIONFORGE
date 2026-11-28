import { describe, expect, it } from 'vitest';
import { mat3FromTRS, type EvaluatedFrame, type SolidNode } from '@mf/ir';
import {
  hitTestFrame,
  hitTestAtPointer,
  nodeBounds,
  nodeContainsPoint,
  nodeForLayer,
  pointerToComposition,
} from '../../apps/motionforge/src/features/viewport/hitTest.js';

/**
 * Hit-testing must agree with what was rendered.
 *
 * The tests build IR nodes by hand rather than going through the document, so a
 * bug in evaluation cannot mask a bug in hit-testing: the input here is exactly
 * the structure the renderer consumes.
 */

const solid = (
  id: string,
  transform: ReturnType<typeof mat3FromTRS>,
  rect = { x: 0, y: 0, width: 100, height: 100 },
): SolidNode => ({
  kind: 'solid-rect',
  id,
  rect,
  transform,
  paint: { kind: 'solid', color: { r: 1, g: 0, b: 0, a: 1 } },
  opacity: 1,
});

const frame = (nodes: readonly SolidNode[], width = 1920, height = 1080): EvaluatedFrame => ({
  irVersion: 1,
  frame: 0,
  timeSeconds: 0,
  width,
  height,
  background: { r: 0, g: 0, b: 0, a: 1 },
  nodes,
});

describe('node geometry', () => {
  it('reports the four transformed corners clockwise', () => {
    const node = solid('a', mat3FromTRS(100, 200, 1, 1, 0));
    const b = nodeBounds(node);
    expect(b.corners).toEqual([
      { x: 100, y: 200 },
      { x: 200, y: 200 },
      { x: 200, y: 300 },
      { x: 100, y: 300 },
    ]);
    expect(b).toMatchObject({ minX: 100, minY: 200, maxX: 200, maxY: 300 });
  });

  it('bounds a rotated node by its actual extent, not the unrotated rect', () => {
    // A 100x100 square rotated 45 degrees spans 100*(|cos|+|sin|) = 141.42 on
    // each axis, which is larger than its own 100px side. The bounding box must
    // reflect that or a selection overlay and fit-to-selection would both be
    // wrong. Note the rotation is clockwise in this matrix convention, so the
    // extent grows along both axes rather than only one.
    const node = solid('r', mat3FromTRS(0, 0, 1, 1, Math.PI / 4));
    const b = nodeBounds(node);
    const span = 100 * Math.SQRT2;
    expect(b.maxX - b.minX).toBeCloseTo(span, 4);
    expect(b.maxY - b.minY).toBeCloseTo(span, 4);
  });

  it('contains points using the true rotated shape', () => {
    const node = solid('r', mat3FromTRS(0, 0, 1, 1, Math.PI / 4));
    // The rotated square's corners are (0,0), (70.7,70.7), (0,141.4), (-70.7,70.7).
    // The centre of the shape is inside...
    expect(nodeContainsPoint(node, { x: 0, y: 70 })).toBe(true);
    // ...and the corner of its axis-aligned bounding box is not, because the
    // rotated shape does not fill that box.
    expect(nodeContainsPoint(node, { x: 60, y: 10 })).toBe(false);
  });

  it('scales the hit region with scaleX/scaleY', () => {
    const node = solid('s', mat3FromTRS(0, 0, 2, 2, 0));
    expect(nodeContainsPoint(node, { x: 190, y: 190 })).toBe(true);
    expect(nodeContainsPoint(node, { x: 210, y: 10 })).toBe(false);
  });

  it('treats a zero-scale node as unhittable', () => {
    // Zero scale paints nothing, so it must not be selectable either.
    const node = solid('z', mat3FromTRS(10, 10, 0, 0, 0));
    expect(nodeContainsPoint(node, { x: 10, y: 10 })).toBe(false);
  });

  it('handles a translated node', () => {
    const node = solid('t', mat3FromTRS(500, 400, 1, 1, 0));
    expect(nodeContainsPoint(node, { x: 550, y: 450 })).toBe(true);
    expect(nodeContainsPoint(node, { x: 499, y: 450 })).toBe(false);
    expect(nodeContainsPoint(node, { x: 601, y: 450 })).toBe(false);
  });
});

describe('pointer mapping', () => {
  it('maps through pan and zoom', () => {
    const view = { zoom: 2, panX: 10, panY: 20, compWidth: 100, compHeight: 100 };
    // CSS (30, 60) → ((30-10)/2, (60-20)/2) = (10, 20)
    expect(pointerToComposition(30, 60, view)).toEqual({ x: 10, y: 20 });
  });

  it('is identity at zoom 1 with no pan', () => {
    const view = { zoom: 1, panX: 0, panY: 0, compWidth: 100, compHeight: 100 };
    expect(pointerToComposition(37, 91, view)).toEqual({ x: 37, y: 91 });
  });

  it('handles fractional zoom without drift', () => {
    const view = { zoom: 0.33, panX: -5, panY: -7, compWidth: 1920, compHeight: 1080 };
    const p = pointerToComposition(100, 100, view);
    expect(p.x).toBeCloseTo((100 + 5) / 0.33, 10);
    expect(p.y).toBeCloseTo((100 + 7) / 0.33, 10);
  });

  it('does not divide by zero on a degenerate zoom', () => {
    const view = { zoom: 0, panX: 0, panY: 0, compWidth: 100, compHeight: 100 };
    const p = pointerToComposition(10, 10, view);
    expect(Number.isFinite(p.x)).toBe(true);
    expect(p.x).toBe(10);
  });
});

describe('hit-testing order', () => {
  it('returns the topmost node when shapes overlap', () => {
    // Painter's order: later draws on top. Both cover (150,150).
    const under = solid('under', mat3FromTRS(100, 100, 1, 1, 0));
    const over = solid('over', mat3FromTRS(120, 120, 1, 1, 0));
    const hit = hitTestFrame(frame([under, over]), { x: 150, y: 150 });
    expect(hit.layerId).toBe('over');
  });

  it('returns the lower node where only the lower one covers the point', () => {
    const under = solid('under', mat3FromTRS(100, 100, 1, 1, 0));
    const over = solid('over', mat3FromTRS(120, 120, 1, 1, 0));
    expect(hitTestFrame(frame([under, over]), { x: 105, y: 105 }).layerId).toBe('under');
  });

  it('returns null on empty space', () => {
    const node = solid('a', mat3FromTRS(100, 100, 1, 1, 0));
    expect(hitTestFrame(frame([node]), { x: 10, y: 10 }).layerId).toBeNull();
  });

  it('returns null for an empty frame', () => {
    expect(hitTestFrame(frame([]), { x: 0, y: 0 }).layerId).toBeNull();
  });

  it('ignores hidden layers because they are absent from the IR', () => {
    // Evaluation drops hidden layers entirely, so a hidden layer cannot be
    // hit — the rule falls out of using the IR rather than being re-implemented.
    const visible = solid('v', mat3FromTRS(0, 0, 1, 1, 0));
    const hit = hitTestFrame(frame([visible]), { x: 50, y: 50 });
    expect(hit.layerId).toBe('v');
    expect(nodeForLayer(frame([visible]), 'hidden')).toBeNull();
  });
});

describe('pointer hit-testing end to end', () => {
  it('resolves a click through zoom and pan to the right layer', () => {
    const node = solid('target', mat3FromTRS(200, 200, 1, 1, 0));
    const f = frame([node]);
    // Composition (250,250) is inside. At zoom 0.5 with pan (100,100) that is
    // CSS (250*0.5 + 100, 250*0.5 + 100) = (225, 225).
    const view = { zoom: 0.5, panX: 100, panY: 100, compWidth: 1920, compHeight: 1080 };
    expect(hitTestAtPointer(f, 225, 225, view).layerId).toBe('target');
    // The node covers composition [200,300]; 295 is still inside it. A genuinely
    // outside point is comp 320 → CSS (320*0.5 + 100) = 260.
    expect(hitTestAtPointer(f, 260, 260, view).layerId).toBeNull();
  });

  it('reports the composition-space point it tested, for diagnostics', () => {
    const view = { zoom: 2, panX: 0, panY: 0, compWidth: 1920, compHeight: 1080 };
    const hit = hitTestAtPointer(frame([]), 100, 50, view);
    expect(hit.point).toEqual({ x: 50, y: 25 });
  });
});
