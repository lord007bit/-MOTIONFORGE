import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SNAP_STEP, gizmoHandles, hitGizmo, rotateDelta, scaleDelta, snapValue, translateDelta,
  type SnapConfig,
} from '../../apps/motionforge/src/features/viewport/gizmo.js';
import type { NodeBounds } from '../../apps/motionforge/src/features/viewport/hitTest.js';

/** Axis-aligned 100x100 bounds at the origin. */
const bounds: NodeBounds = {
  corners: [
    { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 },
  ],
  minX: 0, minY: 0, maxX: 100, maxY: 100,
};

const noSnap: SnapConfig = { enabled: false, step: DEFAULT_SNAP_STEP };
const snap10: SnapConfig = { enabled: true, step: 10 };

describe('gizmo handles', () => {
  it('offers a move handle plus axis constraints for the select tool', () => {
    const h = gizmoHandles(bounds, 'select', 1);
    expect(h.map((x) => x.id)).toContain('move');
    expect(h.find((x) => x.id === 'move')).toMatchObject({ x: 50, y: 50 });
  });

  it('offers eight scale handles', () => {
    const h = gizmoHandles(bounds, 'scale', 1).filter((x) => x.kind === 'scale');
    expect(h).toHaveLength(8);
  });

  it('offers a rotate handle above the top edge', () => {
    const h = gizmoHandles(bounds, 'rotate', 1);
    expect(h).toHaveLength(1);
    expect(h[0]!.id).toBe('rotate');
    expect(h[0]!.y).toBeLessThan(bounds.minY);
  });

  it('keeps handle offsets screen-constant across zoom', () => {
    // The rotate tether is 28px on screen at any zoom.
    const at1 = gizmoHandles(bounds, 'rotate', 1)[0]!;
    const at2 = gizmoHandles(bounds, 'rotate', 2)[0]!;
    expect(bounds.minY - at2.y).toBeCloseTo((bounds.minY - at1.y) / 2, 6);
    // In screen terms both are 28px.
    expect((bounds.minY - at1.y) * 1).toBeCloseTo(28, 6);
    expect((bounds.minY - at2.y) * 2).toBeCloseTo(28, 6);
  });

  it('hit-tests within the radius and rejects outside it', () => {
    const h = gizmoHandles(bounds, 'scale', 1);
    const se = h.find((x) => x.id === 'se')!;
    expect(hitGizmo(h, { x: se.x + 3, y: se.y + 3 }, 1)?.id).toBe('se');
    expect(hitGizmo(h, { x: se.x + 30, y: se.y + 30 }, 1)).toBeNull();
  });

  it('scales the hit radius with zoom so the target stays the same size on screen', () => {
    const h = gizmoHandles(bounds, 'scale', 1);
    const se = h.find((x) => x.id === 'se')!;
    // 10 composition px away: outside at zoom 1 (7px radius), inside at zoom 0.5
    // (14px radius in composition units).
    expect(hitGizmo(h, { x: se.x + 10, y: se.y }, 1)).toBeNull();
    expect(hitGizmo(h, { x: se.x + 10, y: se.y }, 0.5)?.id).toBe('se');
  });
});

describe('translate', () => {
  it('moves by the pointer delta', () => {
    const d = translateDelta('move', { x: 10, y: 10 }, { x: 40, y: 25 }, noSnap);
    expect(d.x).toBe(30);
    expect(d.y).toBe(15);
  });

  it('constrains to one axis for axis handles', () => {
    expect(translateDelta('x', { x: 0, y: 0 }, { x: 50, y: 99 }, noSnap)).toMatchObject({ x: 50, y: 0 });
    expect(translateDelta('y', { x: 0, y: 0 }, { x: 50, y: 99 }, noSnap)).toMatchObject({ x: 0, y: 99 });
  });

  it('snaps the total offset to the grid', () => {
    const d = translateDelta('move', { x: 3, y: 4 }, { x: 11, y: 19 }, snap10);
    expect(d.x % 10).toBe(0);
    expect(d.y % 10).toBe(0);
  });

  it('does not drift after many incremental applications', () => {
    // Each step snaps the accumulated offset, not the step itself.
    let total = 0;
    for (let i = 1; i <= 100; i += 1) {
      total += translateDelta('x', { x: i - 1, y: 0 }, { x: i, y: 0 }, noSnap).x;
    }
    expect(total).toBe(100);
    expect(snapValue(total, snap10)).toBe(100);
  });
});

describe('scale', () => {
  it('doubles when the pointer moves to twice the distance from centre', () => {
    // 'se' corner at (100,100); centre is (50,50); distance 50. Move to 150,150.
    const d = scaleDelta('se', bounds, { x: 100, y: 100 }, { x: 150, y: 150 }, false);
    expect(d.scaleX).toBeCloseTo(2, 5);
    expect(d.scaleY).toBeCloseTo(2, 5);
  });

  it('scales only the dragged axis for an edge handle', () => {
    const d = scaleDelta('e', bounds, { x: 100, y: 50 }, { x: 150, y: 50 }, false);
    expect(d.scaleX).toBeCloseTo(2, 5);
    expect(d.scaleY).toBe(1);
  });

  it('locks the aspect ratio when uniform', () => {
    const d = scaleDelta('se', bounds, { x: 100, y: 100 }, { x: 150, y: 110 }, true);
    expect(d.scaleX).toBeCloseTo(d.scaleY, 6);
  });

  it('never collapses to zero, which would be unrecoverable by dragging back', () => {
    const d = scaleDelta('se', bounds, { x: 100, y: 100 }, { x: 50, y: 50 }, false);
    expect(d.scaleX).toBeGreaterThan(0);
    expect(d.scaleY).toBeGreaterThan(0);
  });
});

describe('rotate', () => {
  it('measures the change in angle about the centre', () => {
    // From +X axis to +Y axis is 90 degrees.
    const d = rotateDelta(bounds, { x: 150, y: 50 }, { x: 50, y: 150 }, null);
    expect(d.rotationDeg).toBeCloseTo(90, 4);
  });

  it('can rotate negatively', () => {
    const d = rotateDelta(bounds, { x: 50, y: 150 }, { x: 150, y: 50 }, null);
    expect(d.rotationDeg).toBeCloseTo(-90, 4);
  });

  it('snaps to an increment when configured', () => {
    const d = rotateDelta(bounds, { x: 150, y: 50 }, { x: 52, y: 148 }, 15);
    expect(d.rotationDeg % 15).toBe(0);
  });
});

describe('rotate handle stays reachable', () => {
  /**
   * Regression: a rotate handle tethered above a layer near the top edge used to
   * land outside the artboard, where the overlay is clipped and the artboard's
   * pointer handlers never see the drag — so rotation was silently inert.
   */
  it('clamps the handle inside the composition when a tether would escape', () => {
    const topEdge: NodeBounds = {
      corners: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
      minX: 0, minY: 0, maxX: 100, maxY: 100,
    };
    const h = gizmoHandles(topEdge, 'rotate', 1, 1000);
    expect(h[0]!.y).toBeGreaterThanOrEqual(0);
  });

  it('leaves the tether unclamped when there is room', () => {
    const mid: NodeBounds = {
      corners: [{ x: 0, y: 500 }, { x: 100, y: 500 }, { x: 100, y: 600 }, { x: 0, y: 600 }],
      minX: 0, minY: 500, maxX: 100, maxY: 600,
    };
    const h = gizmoHandles(mid, 'rotate', 1, 1000);
    expect(h[0]!.y).toBe(500 - 28);
  });
});
