/**
 * Kinetic typography: per-cluster animation as a pure function of frame.
 *
 * ## Why this is not a new animation system
 *
 * Stage 3 already has keyframes and a sampler. This module deliberately does **not** add
 * a second one: a kinetic preset is a *closed-form* function of a cluster's own progress,
 * where progress is derived from the frame and the cluster's stagger index. There is no
 * keyframe storage, no curve editing, and nothing to invalidate.
 *
 * The reason is a product one. Per-character animation is used in two ways — "the
 * headline rises in, staggered" and "this specific letter lands later" — and the first is
 * 95 % of it. Storing a transform track per character would make a five-word title into
 * forty tracks in the timeline, each needing to be moved when a word is edited. A preset
 * plus a stagger expresses the common case in four numbers and survives editing the text.
 *
 * The second case is still expressible: `excluded` holds clusters out of the stagger, and
 * `delay` shifts the whole animation.
 *
 * ## Determinism
 *
 * `frame` in, numbers out. No clock, no random, no accumulated state — so seeking to
 * frame 40 gives exactly what playing to frame 40 gave, which is the property the whole
 * evaluation layer is built on.
 */

import type { KineticOrder, KineticPreset, KineticSettings } from '@mf/doc';

/** What one cluster looks like at one frame. */
export interface ClusterAnimation {
  /** Multiplied with the layer's own opacity. */
  readonly opacity: number;
  /** Offset in ems, applied in the cluster's local space. */
  readonly offsetX: number;
  readonly offsetY: number;
  /** Uniform scale about the cluster's own origin. */
  readonly scale: number;
  /** Extra blur radius in px. Only `blur-in` uses it; 0 means none. */
  readonly blur: number;
}

export const IDLE: ClusterAnimation = Object.freeze({ opacity: 1, offsetX: 0, offsetY: 0, scale: 1, blur: 0 });

/**
 * Ease-out cubic.
 *
 * Chosen for the same reason it is the default in every motion tool: it starts fast and
 * settles, which reads as "arrived" rather than "still moving". Ease-in-out would make a
 * stagger look mechanical because every cluster decelerates identically twice.
 */
const easeOut = (t: number): number => 1 - (1 - t) ** 3;

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * Stagger index for a cluster under an ordering.
 *
 * `center-out` and `edges-in` exist because they are the two arrangements designers ask
 * for that a per-cluster delay cannot express: their order depends on the **cluster
 * count**, which changes whenever the text is edited, so storing a delay per cluster
 * would go stale on the next keystroke.
 */
export const staggerIndex = (clusterIndex: number, count: number, order: KineticOrder): number => {
  switch (order) {
    case 'reverse':
      return count - 1 - clusterIndex;
    case 'center-out': {
      const centre = (count - 1) / 2;
      return Math.round(Math.abs(clusterIndex - centre) * 2);
    }
    case 'edges-in': {
      const centre = (count - 1) / 2;
      return Math.round((centre - Math.abs(clusterIndex - centre)) * 2);
    }
    case 'sequential':
    default:
      return clusterIndex;
  }
};

/**
 * The animation for one cluster at one frame.
 *
 * `excluded` clusters are fully visible from the first frame: "excluded" means "present
 * throughout", not "not drawn". A user marking a character excluded wants it as a fixed
 * anchor, and hiding it would be the opposite.
 */
export const animateCluster = (
  settings: KineticSettings | undefined,
  clusterIndex: number,
  count: number,
  frame: number,
  emSize: number,
): ClusterAnimation => {
  if (!settings) return IDLE;
  if (settings.excluded?.includes(clusterIndex) === true) return IDLE;

  const order = settings.order ?? 'sequential';
  const rank = staggerIndex(clusterIndex, count, order);
  const start = (settings.delay ?? 0) + rank * settings.stagger;
  /** A zero-length animation is a step, not a division by zero. */
  const duration = settings.duration;
  const raw = duration <= 0 ? (frame >= start ? 1 : 0) : clamp01((frame - start) / duration);
  const t = easeOut(raw);

  const ox = settings.offsetX ?? 0;
  const oy = settings.offsetY ?? 0;

  switch (settings.preset) {
    case 'fade-in':
      return { ...IDLE, opacity: raw };
    case 'rise':
      // Distance from below, in ems: the authored offset, or 0.6 em as a readable default.
      return { ...IDLE, opacity: raw, offsetY: (1 - t) * -(oy === 0 ? 0.6 : oy) };
    case 'drop':
      return { ...IDLE, opacity: raw, offsetY: (1 - t) * (oy === 0 ? 0.6 : oy) };
    case 'scale-in':
      return { ...IDLE, opacity: raw, scale: 0.6 + 0.4 * t };
    case 'slide-left':
      return { ...IDLE, opacity: raw, offsetX: (1 - t) * (ox === 0 ? -0.8 : ox) };
    case 'slide-right':
      return { ...IDLE, opacity: raw, offsetX: (1 - t) * (ox === 0 ? 0.8 : ox) };
    case 'blur-in':
      /**
       * Blur is expressed in px and scaled by the em size here, so a blur-in looks the
       * same at 20 px type as at 200 px — the alternative, a fixed px radius, either
       * does nothing to small text or dissolves large text entirely.
       */
      return { ...IDLE, opacity: raw, blur: (1 - t) * emSize * 0.08 };
    case 'wave':
      /**
       * A wave settles into place but keeps a small offset at rest? No: it settles to
       * zero, because text that never arrives is a bug users report as "it's crooked".
       * The distinctiveness is in the *shape* of the motion, not the end state.
       */
      return { ...IDLE, opacity: raw, offsetY: (1 - t) * Math.sin(raw * Math.PI * 2) * 0.3 - (1 - t) * 0.5 };
    default:
      return IDLE;
  }
};

/** Every preset, for the Inspector's picker and the validation test to agree on. */
export const KINETIC_PRESET_LABELS: Readonly<Record<KineticPreset, string>> = Object.freeze({
  'fade-in': 'Fade in',
  rise: 'Rise',
  drop: 'Drop',
  'scale-in': 'Scale in',
  'slide-left': 'Slide from left',
  'slide-right': 'Slide from right',
  'blur-in': 'Blur in',
  wave: 'Wave',
});

export const KINETIC_ORDER_LABELS: Readonly<Record<KineticOrder, string>> = Object.freeze({
  sequential: 'Left to right',
  reverse: 'Right to left',
  'center-out': 'From centre',
  'edges-in': 'From edges',
});

/**
 * Last frame the animation touches.
 *
 * Reported by the Inspector so an author can see when the stagger ends instead of
 * scrubbing until the text stops moving. It is derived, never stored — a stored duration
 * would contradict the settings the moment text is edited.
 */
export const kineticDurationFrames = (settings: KineticSettings, clusterCount: number): number => {
  if (clusterCount === 0) return 0;
  const maxRank = Math.max(
    ...Array.from({ length: clusterCount }, (_, i) => staggerIndex(i, clusterCount, settings.order ?? 'sequential')),
  );
  return (settings.delay ?? 0) + maxRank * settings.stagger + settings.duration;
};
