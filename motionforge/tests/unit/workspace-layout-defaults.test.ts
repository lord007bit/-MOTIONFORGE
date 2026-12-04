import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { LOGICAL_MIN, DEFAULT_LAYOUT, defaultBottomHeight, defaultLayout } from '../../apps/motionforge/src/features/workspace/useWorkspaceLayout.js';

/**
 * The bottom dock's rows must be able to hold the heights the defaults ask for.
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
 *
 * R8 (UX-06): the timeline must show **three whole layer rows** by default. Measured in Chromium:
 * transport 32 px, ruler 24 + marker strip 18, horizontal scrollbar 12 with a 2 px gap above it
 * (axe's SC 2.5.8 spacing check failed on a 5 px gap), and 25 px per layer row (24 px plus a
 * hairline) — 74 + 14 + 3 × 25 = 163 px. The node graph editor, which replaces the
 * curve editor when the selected layer has a graph, needs a 200 px canvas below its 30 px toolbar.
 */
const ROW = 25;
const SCROLLBAR = 12 + 2; // the bar, and the gap that keeps the last layer bar 6 px from it
const CHROME = 32 + 24 + 18 + SCROLLBAR;
const THREE_ROWS = CHROME + 3 * ROW; // 163
const TWO_ROWS = CHROME + 2 * ROW; // 138
const SEAM = 1;
const NODE_TOOLBAR = 32; // 30 px measured, 32 allowed
const NODE_CANVAS_FLOOR = 200;
const GRAPH_MIN = 140;
/** Playwright's default viewport and a common laptop window: the centre must not lose height here. */
const SHORT_WINDOW = 720;

/** What CSS gives the graph row: its own maximum, unless the timeline's minimum needs the space. */
const graphRow = (dock: number, timelineMin: number, graphHeight: number): number =>
  Math.max(GRAPH_MIN, Math.min(graphHeight, dock - SEAM - timelineMin));
const timelineRow = (dock: number, timelineMin: number, graphHeight: number): number =>
  dock - SEAM - graphRow(dock, timelineMin, graphHeight);

describe('the default workspace layout is arithmetically possible', () => {
  it('says so in LOGICAL_MIN', () => {
    expect(LOGICAL_MIN.timeline).toBe(THREE_ROWS);
    expect(LOGICAL_MIN.timelineBesideNodeGraph).toBe(TWO_ROWS);
    expect(LOGICAL_MIN.seam).toBe(SEAM);
  });

  it('beside the curve editor the timeline shows three whole layer rows at every default dock (UX-06)', () => {
    for (const h of [600, 720, 768, 900, 1000, 1440]) {
      const dock = defaultBottomHeight(h);
      expect(timelineRow(dock, LOGICAL_MIN.timeline, DEFAULT_LAYOUT.graphHeight), `window ${String(h)} px`).toBeGreaterThanOrEqual(THREE_ROWS);
      expect(graphRow(dock, LOGICAL_MIN.timeline, DEFAULT_LAYOUT.graphHeight), `window ${String(h)} px: the curve editor keeps its minimum`).toBeGreaterThanOrEqual(GRAPH_MIN);
    }
  });

  it('beside the node graph editor the canvas keeps its floor at every default dock', () => {
    for (const h of [600, 720, 768, 1000]) {
      const dock = defaultBottomHeight(h);
      const row = graphRow(dock, LOGICAL_MIN.timelineBesideNodeGraph, DEFAULT_LAYOUT.graphHeight);
      expect(row - NODE_TOOLBAR, `window ${String(h)} px`).toBeGreaterThanOrEqual(NODE_CANVAS_FLOOR);
    }
  });

  it('beside the node graph editor the timeline still shows three rows once the window has room (≥ 749 px)', () => {
    for (const h of [749, 768, 800, 1000, 1440]) {
      const dock = defaultBottomHeight(h);
      expect(timelineRow(dock, LOGICAL_MIN.timelineBesideNodeGraph, DEFAULT_LAYOUT.graphHeight), `window ${String(h)} px`).toBeGreaterThanOrEqual(THREE_ROWS);
    }
    // And never fewer than two whole rows.
    expect(timelineRow(defaultBottomHeight(SHORT_WINDOW), LOGICAL_MIN.timelineBesideNodeGraph, DEFAULT_LAYOUT.graphHeight)).toBeGreaterThanOrEqual(TWO_ROWS);
  });

  it('the default graph is tall enough for a node card', () => {
    /**
     * A node card is two rows of controls plus its header; 200 px is the smallest canvas the
     * node-graph specs will edit in, and they say so. The floor applies to the *canvas*, the graph
     * row less the editor's toolbar: checking the row let a 195–203 px row through whose canvas was
     * 165–173 px, and `e2e/node-graph` failed on it.
     */
    expect(DEFAULT_LAYOUT.graphHeight - NODE_TOOLBAR).toBeGreaterThanOrEqual(NODE_CANVAS_FLOOR);
  });

  it('the default dock leaves the centre its pre-R8 height at a 720 px window, and grows only with the window', () => {
    /**
     * R8 tried a fixed 422 px dock. At Playwright's (and many laptops') 1280 × 720 the centre lost
     * 50 px, the 3D canvas fell to 80 px, and nine CI specs failed. The dock may take height only from
     * a window taller than that, never more than the window gained, and at most 29 px.
     */
    expect(defaultBottomHeight(SHORT_WINDOW)).toBe(372);
    expect(defaultBottomHeight(600)).toBe(372);
    for (const h of [721, 740, 768, 1000, 2000]) {
      expect(defaultBottomHeight(h) - 372, `window ${String(h)} px`).toBeLessThanOrEqual(h - SHORT_WINDOW);
      expect(defaultBottomHeight(h)).toBeLessThanOrEqual(THREE_ROWS + SEAM + DEFAULT_LAYOUT.graphHeight);
    }
    expect(defaultLayout(1000)).toEqual({ ...DEFAULT_LAYOUT, bottomHeight: defaultBottomHeight(1000) });
  });

  it('reads the real CSS rather than trusting these constants', () => {
    /**
     * The tests above would pass against a stylesheet that changed its row template to something
     * else entirely. This pins the actual declarations the arithmetic describes, so the two cannot
     * drift apart without one of them failing.
     */
    const css = readFileSync(
      new URL('../../apps/motionforge/src/features/workspace/Workspace.module.css', import.meta.url),
      'utf8',
    );
    expect(css).toContain(`grid-template-rows: minmax(${String(THREE_ROWS)}px, 1fr) 1px minmax(${String(GRAPH_MIN)}px, var(--graph-h));`);
    const timeline = readFileSync(new URL('../../apps/motionforge/src/features/timeline/Timeline.module.css', import.meta.url), 'utf8');
    expect(timeline).toContain(`.tracks { overflow: hidden auto; position: absolute; inset: 42px 0 ${String(SCROLLBAR)}px 0; }`);
    expect(css).toMatch(new RegExp(`\\.bottomStack\\[data-graph-kind='node'\\][^\\n]*minmax\\(${String(TWO_ROWS)}px, 1fr\\) 1px minmax\\(${String(GRAPH_MIN)}px, var\\(--graph-h\\)\\)`));
  });
});
