/**
 * Timeline viewport maths: which frames are visible, how far the view may scroll, and how wheel,
 * zoom, scrollbar and playhead-follow move it (renovation R2.6, BUG-06/07).
 *
 * Kept pure and free of React so every rule is unit-tested without a DOM. `TimelineEditor` owns the
 * measured lane width and dispatches the results to the coordination store, which remains the only
 * holder of `timelineZoom` / `timelineScroll`.
 *
 * Units: `scroll` is the frame at the lane's left edge (fractional is allowed — a smooth wheel
 * scroll should not snap to whole frames); `zoom` is CSS pixels per frame; widths are CSS pixels.
 */

/**
 * Pixels of empty lane allowed after the last frame at full scroll. Without it the last key's 24 px
 * hit target sits half outside the lane and the final frame cannot be clicked comfortably (J8).
 */
export const END_PADDING_PX = 48;

/** Frames that fit in a lane `laneWidth` CSS pixels wide. Never below one. */
export function visibleFrameCount(laneWidth: number, zoom: number): number {
  if (!(laneWidth > 0) || !(zoom > 0)) return 1;
  return Math.max(1, laneWidth / zoom);
}

/** Largest legal scroll: the last frame, plus padding, sits at the right edge. */
export function maxScroll(durationFrames: number, laneWidth: number, zoom: number): number {
  const visible = visibleFrameCount(laneWidth, zoom);
  const content = Math.max(1, durationFrames) + END_PADDING_PX / Math.max(zoom, 1e-6);
  return Math.max(0, content - visible);
}

export function clampScroll(scroll: number, durationFrames: number, laneWidth: number, zoom: number): number {
  if (!Number.isFinite(scroll)) return 0;
  return Math.min(Math.max(0, scroll), maxScroll(durationFrames, laneWidth, zoom));
}

export interface WheelInput {
  readonly deltaX: number;
  readonly deltaY: number;
  /** `WheelEvent.deltaMode`: 0 pixels, 1 lines, 2 pages. */
  readonly deltaMode: number;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}

/** One wheel "line" in CSS pixels, matching what browsers use for line-mode wheels. */
const LINE_PX = 16;

function toPixels(delta: number, mode: number, pageWidth: number): number {
  if (mode === 1) return delta * LINE_PX;
  if (mode === 2) return delta * pageWidth;
  return delta;
}

export type WheelAction =
  | { readonly kind: 'scroll'; readonly scroll: number }
  | { readonly kind: 'zoom'; readonly zoom: number; readonly scroll: number }
  | { readonly kind: 'none' };

/**
 * What a wheel event over the timeline does.
 *
 *  - **Ctrl/⌘ + wheel** (also what a trackpad pinch reports) zooms, keeping the frame under the
 *    pointer under the pointer.
 *  - **Horizontal wheel** (trackpad swipe, tilt wheel) or **Shift + vertical wheel** scrolls time.
 *  - A plain **vertical wheel over the ruler** scrolls time too: the ruler has nothing to scroll
 *    vertically, so swallowing the gesture would feel dead.
 *  - A plain vertical wheel over the tracks returns `none`, so the browser scrolls the layer list.
 */
export function wheelAction(
  input: WheelInput,
  view: { readonly scroll: number; readonly zoom: number; readonly durationFrames: number; readonly laneWidth: number },
  pointerLaneX: number,
  overRuler: boolean,
  zoomLimits: { readonly min: number; readonly max: number } = { min: 0.05, max: 200 },
): WheelAction {
  const { scroll, zoom, durationFrames, laneWidth } = view;
  const dx = toPixels(input.deltaX, input.deltaMode, laneWidth);
  const dy = toPixels(input.deltaY, input.deltaMode, laneWidth);

  if (input.ctrlKey || input.metaKey) {
    if (dy === 0) return { kind: 'none' };
    // Exponential so a trackpad pinch (many small deltas) and a mouse notch (one ±100) feel alike.
    const next = Math.min(zoomLimits.max, Math.max(zoomLimits.min, zoom * Math.exp(-dy * 0.002)));
    return { kind: 'zoom', zoom: next, scroll: zoomAbout(scroll, zoom, next, pointerLaneX, durationFrames, laneWidth) };
  }

  let px = 0;
  if (dx !== 0) px = dx;
  else if (input.shiftKey || overRuler) px = dy;
  if (px === 0) return { kind: 'none' };
  return { kind: 'scroll', scroll: clampScroll(scroll + px / zoom, durationFrames, laneWidth, zoom) };
}

/** New scroll after a zoom change that keeps the frame at `anchorLaneX` fixed on screen. */
export function zoomAbout(
  scroll: number,
  zoom: number,
  nextZoom: number,
  anchorLaneX: number,
  durationFrames: number,
  laneWidth: number,
): number {
  const anchorFrame = scroll + anchorLaneX / zoom;
  return clampScroll(anchorFrame - anchorLaneX / nextZoom, durationFrames, laneWidth, nextZoom);
}

/**
 * Scroll needed to keep the playhead in view.
 *
 * Page-style, like a DAW during playback: nothing moves while the playhead is inside the view; when
 * it leaves on the right the view jumps so the playhead sits a margin in from the left, and when it
 * leaves on the left (a seek back, a loop) the view brings it to the same margin. Continuous
 * centring would make every key under the pointer slide away during playback.
 */
export function followPlayhead(
  scroll: number,
  playhead: number,
  durationFrames: number,
  laneWidth: number,
  zoom: number,
): number {
  const visible = visibleFrameCount(laneWidth, zoom);
  const margin = Math.min(visible * 0.1, 40 / zoom);
  if (playhead >= scroll && playhead <= scroll + visible - 1 / zoom) return scroll;
  return clampScroll(playhead - margin, durationFrames, laneWidth, zoom);
}

/** Zoom and scroll that show the whole composition in the lane. */
export function zoomToFit(
  durationFrames: number,
  laneWidth: number,
  zoomLimits: { readonly min: number; readonly max: number } = { min: 0.05, max: 200 },
): { zoom: number; scroll: number } {
  const usable = Math.max(1, laneWidth - END_PADDING_PX);
  const zoom = Math.min(zoomLimits.max, Math.max(zoomLimits.min, usable / Math.max(1, durationFrames)));
  return { zoom, scroll: 0 };
}

/**
 * Ruler tick frames for the visible window.
 *
 * Chosen from a fixed ladder so positions are stable while zooming. Ticks start at the first ladder
 * multiple at or before `scroll` — before R2 they always started at frame 0, so a scrolled ruler
 * showed no ticks at all.
 */
export function tickFrames(scroll: number, visible: number, zoom: number, durationFrames: number): number[] {
  const ladder = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 3000, 6000, 12000];
  const minPx = 60;
  const step = ladder.find((s) => s * zoom >= minPx) ?? ladder[ladder.length - 1]!;
  const first = Math.max(0, Math.floor(scroll / step) * step);
  const last = Math.min(Math.max(0, durationFrames - 1), scroll + visible);
  const frames: number[] = [];
  for (let f = first; f <= last; f += step) frames.push(f);
  return frames;
}

/** Scrollbar thumb geometry, in track pixels. The thumb never shrinks below a grabbable size. */
export function scrollbarThumb(
  scroll: number,
  durationFrames: number,
  laneWidth: number,
  zoom: number,
  trackWidth: number,
  minThumbPx = 24,
): { left: number; width: number; scrollable: boolean } {
  const max = maxScroll(durationFrames, laneWidth, zoom);
  if (max <= 0 || trackWidth <= 0) return { left: 0, width: Math.max(0, trackWidth), scrollable: false };
  const visible = visibleFrameCount(laneWidth, zoom);
  const content = visible + max;
  const width = Math.min(trackWidth, Math.max(minThumbPx, (visible / content) * trackWidth));
  const left = (clampScroll(scroll, durationFrames, laneWidth, zoom) / max) * (trackWidth - width);
  return { left, width, scrollable: true };
}

/** Scroll for a thumb dragged so its left edge is at `thumbLeft` track pixels. */
export function scrollForThumb(
  thumbLeft: number,
  thumbWidth: number,
  trackWidth: number,
  durationFrames: number,
  laneWidth: number,
  zoom: number,
): number {
  const max = maxScroll(durationFrames, laneWidth, zoom);
  const travel = trackWidth - thumbWidth;
  if (max <= 0 || travel <= 0) return 0;
  return clampScroll((thumbLeft / travel) * max, durationFrames, laneWidth, zoom);
}
