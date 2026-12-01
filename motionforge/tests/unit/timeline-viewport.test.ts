/**
 * R2.6 — timeline horizontal scroll, zoom and playhead follow (BUG-06, BUG-07).
 *
 * Before R2 nothing dispatched `setTimelineScroll`, so a zoomed-in timeline could never show frames
 * past the first screen, and the ruler's ticks always started at frame 0.
 */
import { describe, expect, it } from 'vitest';
import {
  END_PADDING_PX,
  clampScroll,
  followPlayhead,
  maxScroll,
  scrollForThumb,
  scrollbarThumb,
  tickFrames,
  visibleFrameCount,
  wheelAction,
  zoomAbout,
  zoomToFit,
} from '../../apps/motionforge/src/features/timeline/timeline-viewport.js';

const wheel = (p: Partial<{ deltaX: number; deltaY: number; deltaMode: number; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }>) => ({
  deltaX: 0, deltaY: 0, deltaMode: 0, shiftKey: false, ctrlKey: false, metaKey: false, ...p,
});

/** J8's composition: ten minutes at 60 fps, shown at the store's maximum zoom. */
const TEN_MIN = 10 * 60 * 60;
const MAX_ZOOM = 200;
const LANE = 1000;

describe('scroll range', () => {
  it('reaches the last frame of a 10-minute composition at max zoom (J8)', () => {
    const max = maxScroll(TEN_MIN, LANE, MAX_ZOOM);
    const lastFrameX = (TEN_MIN - 1 - max) * MAX_ZOOM;
    expect(lastFrameX).toBeGreaterThanOrEqual(0);
    expect(lastFrameX).toBeLessThanOrEqual(LANE - END_PADDING_PX);
  });

  it('clamps to [0, max] and rejects non-finite input', () => {
    expect(clampScroll(-5, 100, LANE, 4)).toBe(0);
    expect(clampScroll(1e9, 100, LANE, 4)).toBe(maxScroll(100, LANE, 4));
    expect(clampScroll(Number.NaN, 100, LANE, 4)).toBe(0);
  });

  it('leaves end padding after the last frame so its key can be grabbed, at any zoom', () => {
    for (const zoom of [2, 12, MAX_ZOOM]) {
      const max = maxScroll(TEN_MIN, LANE, zoom);
      const endOfLastFrameX = (TEN_MIN - max) * zoom;
      expect(LANE - endOfLastFrameX).toBeGreaterThanOrEqual(END_PADDING_PX - 1e-6);
    }
  });

  it('does not scroll when the whole composition fits', () => {
    expect(maxScroll(100, LANE, 4)).toBe(0);
  });

  it('visible frame count follows the measured lane width (BUG-07)', () => {
    expect(visibleFrameCount(600, 4)).toBe(150);
    expect(visibleFrameCount(1200, 4)).toBe(300);
    expect(visibleFrameCount(0, 4)).toBe(1);
  });
});

describe('wheel', () => {
  const view = { scroll: 100, zoom: 10, durationFrames: 5000, laneWidth: LANE };

  it('a horizontal wheel or trackpad swipe scrolls time', () => {
    expect(wheelAction(wheel({ deltaX: 50 }), view, 0, false)).toEqual({ kind: 'scroll', scroll: 105 });
  });

  it('shift + vertical wheel scrolls time', () => {
    expect(wheelAction(wheel({ deltaY: -100, shiftKey: true }), view, 0, false)).toEqual({ kind: 'scroll', scroll: 90 });
  });

  it('a plain vertical wheel scrolls time over the ruler, but is left to the layer list over tracks', () => {
    expect(wheelAction(wheel({ deltaY: 100 }), view, 0, true)).toEqual({ kind: 'scroll', scroll: 110 });
    expect(wheelAction(wheel({ deltaY: 100 }), view, 0, false)).toEqual({ kind: 'none' });
  });

  it('line-mode wheels are converted to pixels', () => {
    expect(wheelAction(wheel({ deltaY: 3, deltaMode: 1, shiftKey: true }), view, 0, false)).toEqual({ kind: 'scroll', scroll: 100 + (3 * 16) / 10 });
  });

  it('ctrl + wheel zooms and keeps the frame under the pointer in place', () => {
    const action = wheelAction(wheel({ deltaY: -100, ctrlKey: true }), view, 300, false);
    expect(action.kind).toBe('zoom');
    if (action.kind !== 'zoom') return;
    expect(action.zoom).toBeGreaterThan(10);
    const before = view.scroll + 300 / view.zoom;
    const after = action.scroll + 300 / action.zoom;
    expect(after).toBeCloseTo(before, 6);
  });

  it('zoom respects the store limits', () => {
    const action = wheelAction(wheel({ deltaY: -100000, metaKey: true }), view, 0, false);
    expect(action.kind === 'zoom' && action.zoom).toBe(200);
  });
});

describe('zoom anchoring and fit', () => {
  it('zoomAbout keeps the anchor frame fixed', () => {
    const next = zoomAbout(200, 4, 8, 400, 10000, LANE);
    expect(next + 400 / 8).toBeCloseTo(200 + 400 / 4);
  });

  it('zoom to fit shows every frame with scroll at 0', () => {
    const fit = zoomToFit(3000, LANE);
    expect(fit.scroll).toBe(0);
    expect(3000 * fit.zoom).toBeLessThanOrEqual(LANE);
    expect(maxScroll(3000, LANE, fit.zoom)).toBeLessThanOrEqual(1);
  });
});

describe('playhead follow', () => {
  it('leaves the view alone while the playhead is inside it', () => {
    expect(followPlayhead(100, 150, 5000, LANE, 10)).toBe(100);
  });

  it('pages forward when the playhead leaves on the right, and back when it leaves on the left', () => {
    const forward = followPlayhead(100, 250, 5000, LANE, 10);
    expect(forward).toBeLessThan(250);
    expect(forward).toBeGreaterThan(200);
    const back = followPlayhead(1000, 10, 5000, LANE, 10);
    expect(back).toBeLessThanOrEqual(10);
  });

  it('Go to end on a 10-minute composition at max zoom brings the last frame into view (J8)', () => {
    const scroll = followPlayhead(0, TEN_MIN - 1, TEN_MIN, LANE, MAX_ZOOM);
    const x = (TEN_MIN - 1 - scroll) * MAX_ZOOM;
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThan(LANE);
  });
});

describe('ruler ticks', () => {
  it('start at the scrolled position, not at frame 0', () => {
    const ticks = tickFrames(1234, 100, 10, 5000);
    expect(ticks[0]).toBeLessThanOrEqual(1234);
    expect(ticks[0]).toBeGreaterThan(1234 - 10);
    expect(ticks.at(-1)!).toBeLessThanOrEqual(1334);
  });

  it('never run past the last frame', () => {
    expect(Math.max(...tickFrames(0, 1000, 1, 300))).toBeLessThanOrEqual(299);
  });
});

describe('scrollbar', () => {
  it('thumb spans the track at both ends and round-trips through scrollForThumb', () => {
    const start = scrollbarThumb(0, 5000, LANE, 10, 800);
    expect(start.scrollable).toBe(true);
    expect(start.left).toBe(0);
    const max = maxScroll(5000, LANE, 10);
    const end = scrollbarThumb(max, 5000, LANE, 10, 800);
    expect(end.left + end.width).toBeCloseTo(800);
    const mid = scrollbarThumb(max / 2, 5000, LANE, 10, 800);
    expect(scrollForThumb(mid.left, mid.width, 800, 5000, LANE, 10)).toBeCloseTo(max / 2);
  });

  it('keeps a grabbable thumb on a 10-minute composition at max zoom', () => {
    expect(scrollbarThumb(0, TEN_MIN, LANE, MAX_ZOOM, 800).width).toBe(24);
  });

  it('is not scrollable when everything fits', () => {
    expect(scrollbarThumb(0, 100, LANE, 4, 800).scrollable).toBe(false);
  });
});
