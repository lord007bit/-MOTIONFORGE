/**
 * Easing presets (R4.7).
 *
 * A preset is a timing curve for one segment, in the CSS `cubic-bezier(x1, y1, x2, y2)` convention:
 * progress (0..1) as a function of time (0..1) along the segment. The same preset serves both key
 * models:
 *
 *  - **Typed keys** (colour, vec2) store it as is, as the segment's `ease`.
 *  - **Scalar keys** store absolute handles (see `interpolate.ts`), so a preset becomes the leaving
 *    key's out handle at `(a + x1·span, va + y1·Δ)` and the arriving key's in handle at
 *    `(a + x2·span, va + y2·Δ)`. With handles in the segment (x1, x2 ∈ [0, 1]) the absolute Bézier
 *    is the CSS curve scaled to the segment, so both models sample the same progress.
 *
 * "Ease in" is slow at the start of the segment, "ease out" slow at its end — the CSS meaning,
 * stated because some editors name these by the key rather than the segment.
 */
import type { Handle, Interpolation } from './interpolate.js';

export interface EasingCurve {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface EasingPreset {
  readonly id: string;
  readonly label: string;
  /** `linear` and `hold` are interpolation modes; every other preset is a Bézier curve. */
  readonly interpolation: Extract<Interpolation, 'linear' | 'hold' | 'bezier'>;
  readonly curve?: EasingCurve;
  /** True when the curve leaves 0..1 (overshoot): the value passes its target and comes back. */
  readonly overshoots?: boolean;
}

export const EASING_PRESETS: readonly EasingPreset[] = [
  { id: 'linear', label: 'Linear', interpolation: 'linear' },
  { id: 'ease-in', label: 'Ease in', interpolation: 'bezier', curve: { x1: 0.42, y1: 0, x2: 1, y2: 1 } },
  { id: 'ease-out', label: 'Ease out', interpolation: 'bezier', curve: { x1: 0, y1: 0, x2: 0.58, y2: 1 } },
  { id: 'ease-in-out', label: 'Ease in and out', interpolation: 'bezier', curve: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 } },
  { id: 'ease-in-cubic', label: 'Ease in (strong)', interpolation: 'bezier', curve: { x1: 0.32, y1: 0, x2: 0.67, y2: 0 } },
  { id: 'ease-out-cubic', label: 'Ease out (strong)', interpolation: 'bezier', curve: { x1: 0.33, y1: 1, x2: 0.68, y2: 1 } },
  { id: 'ease-in-out-cubic', label: 'Ease in and out (strong)', interpolation: 'bezier', curve: { x1: 0.65, y1: 0, x2: 0.35, y2: 1 } },
  { id: 'back-in', label: 'Anticipate', interpolation: 'bezier', curve: { x1: 0.36, y1: 0, x2: 0.66, y2: -0.56 }, overshoots: true },
  { id: 'back-out', label: 'Overshoot', interpolation: 'bezier', curve: { x1: 0.34, y1: 1.56, x2: 0.64, y2: 1 }, overshoots: true },
  { id: 'hold', label: 'Hold', interpolation: 'hold' },
];

export const easingPreset = (id: string): EasingPreset | undefined => EASING_PRESETS.find((p) => p.id === id);

/** The absolute handles a preset gives the scalar segment `a → b`. */
export function presetHandles(
  a: { readonly frame: number; readonly value: number },
  b: { readonly frame: number; readonly value: number },
  curve: EasingCurve,
): { readonly outHandle: Handle; readonly inHandle: Handle } {
  const span = b.frame - a.frame;
  const delta = b.value - a.value;
  return {
    outHandle: { frame: a.frame + curve.x1 * span, value: a.value + curve.y1 * delta },
    inHandle: { frame: a.frame + curve.x2 * span, value: a.value + curve.y2 * delta },
  };
}

/**
 * Which preset (if any) the scalar segment `a → b` currently has: the inverse of `presetHandles`,
 * within a small tolerance, so the UI can show the segment's easing by name.
 */
export function presetOfSegment(
  a: { readonly frame: number; readonly value: number; readonly interpolation: Interpolation; readonly outHandle?: Handle },
  b: { readonly frame: number; readonly value: number; readonly inHandle?: Handle },
): string | null {
  if (a.interpolation === 'linear') return 'linear';
  if (a.interpolation === 'hold') return 'hold';
  if (a.interpolation !== 'bezier' || !a.outHandle || !b.inHandle) return null;
  const span = b.frame - a.frame;
  const delta = b.value - a.value;
  if (span <= 0 || Math.abs(delta) < 1e-12) return null;
  const curve = {
    x1: (a.outHandle.frame - a.frame) / span,
    y1: (a.outHandle.value - a.value) / delta,
    x2: (b.inHandle.frame - a.frame) / span,
    y2: (b.inHandle.value - a.value) / delta,
  };
  return presetOfCurve(curve);
}

/** The preset whose curve matches `ease`, within 0.005 per coordinate. */
export function presetOfCurve(ease: EasingCurve): string | null {
  const near = (p: number, q: number) => Math.abs(p - q) < 0.005;
  const hit = EASING_PRESETS.find((p) => p.curve && near(p.curve.x1, ease.x1) && near(p.curve.y1, ease.y1) && near(p.curve.x2, ease.x2) && near(p.curve.y2, ease.y2));
  return hit?.id ?? null;
}
