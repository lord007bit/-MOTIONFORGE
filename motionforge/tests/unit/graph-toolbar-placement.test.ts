/**
 * R8 (BUG-71): where the node graph's "Add node" button puts a new node.
 *
 * The button lays nodes out as two rows of four around the centre of the view. That was written for
 * a tall canvas; when the canvas is shorter than two card rows (≈ 248 px, which the default layout's
 * ~207 px canvas is) the first row started above the canvas's top edge, under the editor's toolbar,
 * and the toolbar covered the first node's output port. The grid must start inside the view; a row
 * that does not fit goes below, where panning or *Fit graph to view* reaches it.
 */
import { describe, expect, it } from 'vitest';
import { IDENTITY_VIEW, NODE_HEIGHT, NODE_WIDTH, toolbarNodePosition, type ViewTransform } from '../../apps/motionforge/src/features/graph/editor-state.js';

const toScreen = (view: ViewTransform, p: { x: number; y: number }) => ({ x: p.x * view.zoom + view.panX, y: p.y * view.zoom + view.panY });

describe('toolbar node placement (BUG-71)', () => {
  const views: readonly ViewTransform[] = [IDENTITY_VIEW, { zoom: 0.5, panX: -120, panY: 40 }, { zoom: 1.5, panX: 60, panY: -300 }];
  for (const viewport of [{ width: 800, height: 215 }, { width: 600, height: 170 }, { width: 1400, height: 245 }]) {
    for (const view of views) {
      it(`the first node lies whole inside a ${String(viewport.width)} × ${String(viewport.height)} canvas at zoom ${String(view.zoom)}`, () => {
        const s = toScreen(view, toolbarNodePosition(view, viewport, 0));
        expect(s.x).toBeGreaterThanOrEqual(0);
        expect(s.y).toBeGreaterThanOrEqual(0);
        expect(s.x + NODE_WIDTH * view.zoom).toBeLessThanOrEqual(viewport.width);
        expect(s.y + NODE_HEIGHT * view.zoom).toBeLessThanOrEqual(viewport.height);
      });
    }
  }

  it('on a tall canvas the eight slots are still two rows of four centred on the view, none overlapping', () => {
    const viewport = { width: 1200, height: 600 };
    const slots = Array.from({ length: 8 }, (_, i) => toolbarNodePosition(IDENTITY_VIEW, viewport, i));
    const xs = slots.map((p) => p.x), ys = slots.map((p) => p.y);
    const midX = (Math.min(...xs) + Math.max(...xs) + NODE_WIDTH) / 2;
    const midY = (Math.min(...ys) + Math.max(...ys) + NODE_HEIGHT) / 2;
    expect(Math.abs(midX - 600)).toBeLessThanOrEqual(1);
    expect(Math.abs(midY - 300)).toBeLessThanOrEqual(1);
    expect(new Set(ys).size).toBe(2);
    for (let a = 0; a < 8; a++) for (let b = a + 1; b < 8; b++) {
      const apart = Math.abs(slots[a]!.x - slots[b]!.x) >= NODE_WIDTH || Math.abs(slots[a]!.y - slots[b]!.y) >= NODE_HEIGHT;
      expect(apart, `slots ${String(a)} and ${String(b)} overlap`).toBe(true);
    }
  });

  it('wraps after eight nodes', () => {
    const viewport = { width: 1200, height: 600 };
    expect(toolbarNodePosition(IDENTITY_VIEW, viewport, 8)).toEqual(toolbarNodePosition(IDENTITY_VIEW, viewport, 0));
  });
});
