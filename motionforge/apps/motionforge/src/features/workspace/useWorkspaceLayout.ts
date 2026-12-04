import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Workspace dock sizes, persisted per machine.
 *
 * ## Why this is not in the project document
 *
 * Dock sizes are a property of *this desk*, not of the artwork. Two people opening the same project
 * on different monitors should each get their own comfortable layout, and resizing the inspector
 * must not mark a document dirty or appear in undo history. It is stored in `localStorage` under a
 * versioned key, so a future change to the defaults can be introduced by bumping the key instead of
 * migrating whatever a user had eight releases ago.
 *
 * ## Why clamping lives here
 *
 * A dock dragged to 0 px is a dock the user cannot get back: the splitter is inside the dock's edge,
 * so once the panel is gone so is the handle. Every size therefore has a floor that keeps the
 * handle reachable, and a ceiling expressed as a fraction of the window so a 1440-wide window and a
 * 2560-wide one both leave the viewport dominant.
 */

export interface WorkspaceLayout {
  readonly leftWidth: number;
  readonly rightWidth: number;
  readonly bottomHeight: number;
  /** Height of the graph panel inside the bottom dock. The timeline takes the rest. */
  readonly graphHeight: number;
  readonly leftOpen: boolean;
  readonly rightOpen: boolean;
  readonly bottomOpen: boolean;
}

const STORAGE_KEY = 'mf.workspace.layout.v1';

/**
 * Floors are not cosmetic.
 *
 * - `LEFT_MIN` 200 px keeps the project and layer lists readable; below it names truncate to three
 *   characters.
 * - `RIGHT_MIN` 240 px is the width at which a `NumberField`'s label and input still fit on one
 *   row without the label ellipsising.
 * - `BOTTOM_MIN` 120 px keeps two timeline tracks and the transport visible.
 * - `GRAPH_MIN` 140 px is two node rows: below that the node graph is a canvas you cannot pan in.
 */
/**
 * The bottom dock's row geometry, as CSS sees it.
 *
 * `Workspace.module.css` declares `minmax(163px, 1fr) 1px minmax(140px, var(--graph-h))` beside the
 * curve editor and `minmax(138px, 1fr) …` beside the node graph editor. **R8 (UX-06):** 163 px is the
 * timeline with three whole layer rows, measured: transport 32, ruler 24, marker strip 18, scrollbar
 * 12 plus a 2 px gap above it (axe's SC 2.5.8 spacing, `Timeline.module.css` `.tracks`), and 25 px
 * per row. 138 px is two rows; beside the node graph the canvas's 200 px floor comes
 * first and the dock grows with the window (`defaultBottomHeight`) to fit the third. These are
 * exported so a unit test can check the defaults against them, a check that used to be an e2e
 * failure about a 173 px canvas.
 */
export const LOGICAL_MIN = Object.freeze({ timeline: 163, timelineBesideNodeGraph: 138, seam: 1 });

export const LEFT_MIN = 200;
export const RIGHT_MIN = 240;
export const BOTTOM_MIN = 120;
export const GRAPH_MIN = 140;
export const GRAPH_MAX = 520;

/**
 * Below this width the docks cannot both be inline.
 *
 * 960 px is not arbitrary: it is where a 244 px left dock, a 300 px inspector and a 44 px rail stop
 * leaving a viewport wide enough to judge a composition. Above it the layout is inline; below it the
 * docks overlay the centre as drawers. The number is exported because the *behaviour* changes here,
 * not just the styling, and the two must agree.
 */
export const COMPACT_BREAKPOINT = 960;

/** Fraction of the window a dock may take before it stops growing. */
const LEFT_MAX_FRACTION = 0.32;
const RIGHT_MAX_FRACTION = 0.34;
const BOTTOM_MAX_FRACTION = 0.6;

/**
 * The layout a first-run user gets: the audit's measured target, with one correction.
 *
 * The bottom dock is a **stack** — a timeline, a 1 px seam, and a graph — and the two shares are
 * `minmax(96px, 1fr)` and `minmax(140px, var(--graph-h))`. The first version of this constant asked
 * for `bottomHeight: 300` with `graphHeight: 260`, which cannot both be true: 300 px has to hold
 * 96 + 1 + 260 = **357 px**. CSS resolves that by shrinking the last row, so the graph silently
 * rendered 203 px tall in a 300 px dock and the node-graph specs failed on a 200 px floor. The
 * arithmetic is now checked in `useWorkspaceLayout`'s test rather than discovered by a canvas
 * measuring 173.
 *
 * The dock is therefore 372 px at a 720 px window. Until R8 it held a 275 px graph and a 96 px
 * timeline, which shows the transport and ruler but not one whole layer row (UX-06). R8 measured
 * three dead ends before the fix:
 * - a 380 px dock with a 176 px timeline: CSS shrank the graph to a 173 px canvas (`e2e/node-graph`);
 * - a fixed 422 px dock: at 1280 × 720 the centre lost 50 px, the 3D canvas fell to 80 px and nine
 *   CI specs failed;
 * - a 134 px timeline: two rows, the second clipped by 2 px.
 *
 * **The fix:** beside the curve editor the timeline's minimum is three rows (163 px) and the curve
 * graph takes the rest (208 px at 372). Beside the node graph editor the canvas keeps its 200 px
 * first. The default dock grows with the window above 720 px, by no more than the window grew and
 * by at most 29 px, so the node graph mode also shows three rows from 749 px
 * (`defaultBottomHeight`).
 *
 * The audit's complaint was a *340 px dock holding 476 px of content* — the
, not that the dock was tall. Splitting the dock between a
 * timeline and a graph that both fit is the fix that was always intended.
 */
export const DEFAULT_LAYOUT: WorkspaceLayout = {
  leftWidth: 244,
  rightWidth: 300,
  bottomHeight: 372,
  graphHeight: 237,
  leftOpen: true,
  rightOpen: true,
  bottomOpen: true,
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** The window height at which the default dock is 372 px: Playwright's default and a common laptop. */
const DOCK_BASE_WINDOW = 720;

/**
 * The default bottom dock for a window `windowHeight` px tall (R8, UX-06).
 *
 * 372 px up to a 720 px window, so the centre there is exactly what it was before R8. Above that the
 * dock takes the window's extra height, one for one, until it holds three timeline rows beside a full
 * node graph (163 + 1 + 237 = 401 px); everything above goes to the viewport.
 */
export function defaultBottomHeight(windowHeight: number): number {
  const full = LOGICAL_MIN.timeline + LOGICAL_MIN.seam + DEFAULT_LAYOUT.graphHeight;
  return clamp(DEFAULT_LAYOUT.bottomHeight + Math.round(windowHeight - DOCK_BASE_WINDOW), DEFAULT_LAYOUT.bottomHeight, full);
}

/** The layout a first-run user gets in a window `windowHeight` px tall. */
export function defaultLayout(windowHeight: number): WorkspaceLayout {
  return { ...DEFAULT_LAYOUT, bottomHeight: defaultBottomHeight(windowHeight) };
}

function read(windowWidth: number, windowHeight: number): WorkspaceLayout {
  if (typeof window === 'undefined') return DEFAULT_LAYOUT;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultLayout(windowHeight);
    const parsed = JSON.parse(raw) as Partial<WorkspaceLayout>;
    return {
      leftWidth: clampNum(parsed.leftWidth, DEFAULT_LAYOUT.leftWidth, LEFT_MIN, windowWidth * LEFT_MAX_FRACTION),
      rightWidth: clampNum(parsed.rightWidth, DEFAULT_LAYOUT.rightWidth, RIGHT_MIN, windowWidth * RIGHT_MAX_FRACTION),
      bottomHeight: clampNum(parsed.bottomHeight, defaultBottomHeight(windowHeight), BOTTOM_MIN, windowHeight * BOTTOM_MAX_FRACTION),
      graphHeight: clampNum(parsed.graphHeight, DEFAULT_LAYOUT.graphHeight, GRAPH_MIN, GRAPH_MAX),
      leftOpen: parsed.leftOpen !== false,
      rightOpen: parsed.rightOpen !== false,
      bottomOpen: parsed.bottomOpen !== false,
    };
  } catch {
    // A corrupt record is not worth a crash: fall back to the defaults, which is what a fresh
    // install gets anyway.
    return defaultLayout(windowHeight);
  }
}

function clampNum(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, Math.max(min, max)) : fallback;
}

export interface UseWorkspaceLayoutResult {
  readonly layout: WorkspaceLayout;
  /**
   * The legal range for each dock at the current window size.
   *
   * Exported so a splitter can report the same min/max it enforces through `aria-valuemin` and
   * `aria-valuemax` — a handle whose announced range differs from the one it clamps to is a lie to
   * a screen-reader user.
   */
  readonly bounds: { readonly leftMax: number; readonly rightMax: number; readonly bottomMax: number };
  readonly setLeftWidth: (px: number) => void;
  readonly setRightWidth: (px: number) => void;
  readonly setBottomHeight: (px: number) => void;
  readonly setGraphHeight: (px: number) => void;
  readonly toggleLeft: () => void;
  readonly toggleRight: () => void;
  readonly toggleBottom: () => void;
  /**
   * True when the window is too narrow for both docks inline. The docks are drawers in that case
   * and the shell renders a scrim; above the breakpoint this is `true` and means nothing.
   */
  readonly compact: boolean;
  /** Open one drawer at a time in compact mode. Opening one closes the other. */
  readonly openDrawer: (side: 'left' | 'right') => void;
  /** Close the open drawer, if any. Bound to the scrim and to Escape. */
  readonly closeDrawers: () => void;
  /** Restore the defaults. Bound to a menu item; the escape hatch for a layout dragged into nonsense. */
  readonly reset: () => void;
}

export function useWorkspaceLayout(): UseWorkspaceLayoutResult {
  /**
   * In compact mode the docks start **closed**.
   *
   * A drawer open on load would sit on top of the artboard — and on top of the first-run screen — with
   * a scrim between the user and everything else. Closed-by-default is what makes the drawer a drawer
   * rather than a modal the user never asked for: the rail opens it when the user reaches for it.
   */
  const [layout, setLayout] = useState<WorkspaceLayout>(() => {
    if (typeof window === 'undefined') return DEFAULT_LAYOUT;
    const stored = read(window.innerWidth, window.innerHeight);
    if (window.innerWidth > COMPACT_BREAKPOINT) return stored;
    return { ...stored, leftOpen: false, rightOpen: false };
  });

  const [viewport, setViewport] = useState<{ w: number; h: number }>(() =>
    typeof window === 'undefined' ? { w: 1600, h: 1000 } : { w: window.innerWidth, h: window.innerHeight },
  );
  const bounds = {
    leftMax: Math.round(viewport.w * LEFT_MAX_FRACTION),
    rightMax: Math.round(viewport.w * RIGHT_MAX_FRACTION),
    bottomMax: Math.round(viewport.h * BOTTOM_MAX_FRACTION),
  };

  /**
   * Persist on a trailing edge rather than on every pointer move.
   *
   * A drag fires ~60 state updates a second, and each one is a synchronous `localStorage` write,
   * which is a main-thread disk hit. Writing once the gesture has been quiet for 200 ms keeps the
   * drag at frame rate and still survives a refresh a moment later.
   */
  const writeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (writeTimer.current) clearTimeout(writeTimer.current);
    writeTimer.current = setTimeout(() => {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
      } catch {
        // Storage full or blocked: the layout simply does not persist. Not worth failing an edit.
      }
    }, 200);
    return () => {
      if (writeTimer.current) clearTimeout(writeTimer.current);
    };
  }, [layout]);

  /**
   * Keep the docks legal when the window changes size.
   *
   * Without this, shrinking the window from 1600 to 1100 leaves a 512 px inspector and a 180 px
   * viewport: the layout was valid when it was made and is not valid now. Re-clamping on resize is
   * what makes "no clipping at 1024×768" true rather than aspirational.
   */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = (): void => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
      setLayout((prev) => ({
        ...prev,
        leftWidth: clamp(prev.leftWidth, LEFT_MIN, window.innerWidth * LEFT_MAX_FRACTION),
        rightWidth: clamp(prev.rightWidth, RIGHT_MIN, window.innerWidth * RIGHT_MAX_FRACTION),
        bottomHeight: clamp(prev.bottomHeight, BOTTOM_MIN, window.innerHeight * BOTTOM_MAX_FRACTION),
        /*
         * Crossing the breakpoint closes both docks on the way down and reopens them on the way up.
         *
         * Down: shrinking a window should not spontaneously drop two overlay panels and a scrim over
         * the composition; the user narrowed the window to see more canvas, not less.
         *
         * Up: the compact state closes the docks by definition, so without this a user who resized
         * their window once would come back to a desktop layout with no inspector and no obvious
         * reason — the splitters live inside the docks, so the handles would be gone too.
         */
        ...(window.innerWidth <= COMPACT_BREAKPOINT
          ? { leftOpen: false, rightOpen: false }
          : prev.leftOpen || prev.rightOpen ? {} : { leftOpen: true, rightOpen: true }),
      }));
    };
    window.addEventListener('resize', onResize);
    return () => { window.removeEventListener('resize', onResize); };
  }, []);

  const setLeftWidth = useCallback((px: number) => {
    setLayout((p) => ({ ...p, leftWidth: clamp(px, LEFT_MIN, window.innerWidth * LEFT_MAX_FRACTION) }));
  }, []);
  const setRightWidth = useCallback((px: number) => {
    setLayout((p) => ({ ...p, rightWidth: clamp(px, RIGHT_MIN, window.innerWidth * RIGHT_MAX_FRACTION) }));
  }, []);
  const setBottomHeight = useCallback((px: number) => {
    setLayout((p) => ({ ...p, bottomHeight: clamp(px, BOTTOM_MIN, window.innerHeight * BOTTOM_MAX_FRACTION) }));
  }, []);
  const setGraphHeight = useCallback((px: number) => {
    setLayout((p) => ({ ...p, graphHeight: clamp(px, GRAPH_MIN, GRAPH_MAX) }));
  }, []);

  const compact = viewport.w <= COMPACT_BREAKPOINT;

  /**
   * Opening a drawer closes the other.
   *
   * Two drawers open at 900 px would leave a 300 px strip of viewport between them and both would
   * be unusable. The rule is the same one tab bars use: one panel at a time when space forces a
   * choice. Above the breakpoint the toggle is a plain show/hide, because there is room for both.
   */
  const openDrawer = useCallback(
    (side: 'left' | 'right') => {
      setLayout((p) =>
        side === 'left'
          ? { ...p, leftOpen: true, ...(p.rightOpen && window.innerWidth <= COMPACT_BREAKPOINT ? { rightOpen: false } : {}) }
          : { ...p, rightOpen: true, ...(p.leftOpen && window.innerWidth <= COMPACT_BREAKPOINT ? { leftOpen: false } : {}) },
      );
    },
    [],
  );

  const closeDrawers = useCallback(() => {
    setLayout((p) => ({ ...p, leftOpen: false, rightOpen: false }));
  }, []);

  const toggleLeft = useCallback(() => { setLayout((p) => ({ ...p, leftOpen: !p.leftOpen })); }, []);
  const toggleRight = useCallback(() => { setLayout((p) => ({ ...p, rightOpen: !p.rightOpen })); }, []);
  const toggleBottom = useCallback(() => { setLayout((p) => ({ ...p, bottomOpen: !p.bottomOpen })); }, []);
  const reset = useCallback(() => { setLayout(defaultLayout(window.innerHeight)); }, []);

  return {
    layout, bounds, compact, openDrawer, closeDrawers,
    setLeftWidth, setRightWidth, setBottomHeight, setGraphHeight,
    toggleLeft, toggleRight, toggleBottom, reset,
  };
}
