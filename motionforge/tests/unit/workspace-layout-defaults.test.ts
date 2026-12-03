import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { LOGICAL_MIN, DEFAULT_LAYOUT } from '../../apps/motionforge/src/features/workspace/useWorkspaceLayout.js';

/**
 * The bottom dock's two rows must be able to hold the heights the defaults ask for.
 *
 * This is a *unit* test about arithmetic that used to be a failing end-to-end test about a canvas
 * measuring 173 px. The dock is a CSS grid:
 *
 *     grid-template-rows: minmax(TIMELINE_MIN, 1fr) 1px minmax(GRAPH_MIN, var(--graph-h))
 *
 * so a dock shorter than `TIMELINE_MIN + 1 + graphHeight` does not clip — CSS shrinks the last row
 * and the graph canvas silently gets whatever is left. Nothing fails, nothing warns, and the graph
 * editor simply becomes too small to hold a node card. The defaults shipped that way
 * (`bottomHeight: 300` against `graphHeight: 260`), and the only thing that noticed was a spec that
 * happened to measure the canvas.
 */
/** R8 (UX-06): was 96, which showed the timeline's controls but not one whole layer row; 134 holds two. */
const TIMELINE_MIN = 134;
const SEAM = 1;

describe('the default workspace layout is arithmetically possible', () => {
  it('says so in LOGICAL_MIN', () => {
    expect(LOGICAL_MIN.timeline).toBe(TIMELINE_MIN);
    expect(LOGICAL_MIN.seam).toBe(SEAM);
  });

  it('the default bottom dock holds the default graph plus the timeline minimum', () => {
    const needed = TIMELINE_MIN + SEAM + DEFAULT_LAYOUT.graphHeight;
    expect(
      DEFAULT_LAYOUT.bottomHeight,
      `a ${DEFAULT_LAYOUT.bottomHeight} px dock cannot hold ${TIMELINE_MIN} px of timeline and a ` +
        `${DEFAULT_LAYOUT.graphHeight} px graph; it needs ${needed} px, and CSS will silently ` +
        `shrink the graph row instead of failing`,
    ).toBeGreaterThanOrEqual(needed);
  });

  it('the default graph is tall enough for a node card', () => {
    /**
     * A node card is two rows of controls plus its header; 200 px is the smallest canvas the
     * node-graph specs will edit in, and they say so. The default must not be the first thing that
     * fails that check.
     *
     * R8: the floor applies to the *canvas*, which is the graph row less the editor's header
     * (30 px measured, 32 allowed). Checking the row let a 195–203 px row through whose canvas was 165–173 px,
     * and `e2e/node-graph` failed on it.
     */
    const GRAPH_HEADER = 32;
    expect(DEFAULT_LAYOUT.graphHeight - GRAPH_HEADER).toBeGreaterThanOrEqual(200);
  });

  it('the default dock leaves the centre its pre-R8 height at a 1280 × 720 window', () => {
    /**
     * R8 tried a 422 px dock for a taller timeline. At Playwright's (and many laptops') 1280 × 720 the
     * centre lost 50 px, the 3D canvas fell to 80 px, and nine CI specs failed. The timeline's gain
     * has to come out of the graph's share, not the viewport's.
     */
    expect(DEFAULT_LAYOUT.bottomHeight).toBeLessThanOrEqual(372);
  });

  it('reads the real CSS rather than trusting these constants', () => {
    /**
     * The test above would pass against a stylesheet that changed its row template to something
     * else entirely. This pins the actual declaration the arithmetic describes, so the two cannot
     * drift apart without one of them failing.
     */
    const css = readFileSync(
      new URL('../../apps/motionforge/src/features/workspace/Workspace.module.css', import.meta.url),
      'utf8',
    );
    expect(css).toContain('minmax(134px, 1fr) 1px minmax(140px, var(--graph-h))');
  });
});
