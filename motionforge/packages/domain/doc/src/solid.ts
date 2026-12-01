/**
 * Solid layer appearance (schema v5, R3.3, BUG-11).
 *
 * Before v5 a solid had no colour or size of its own: the evaluator drew a 100×100 square whose
 * colour was a hue derived from the layer's **position** in its composition. Reordering layers
 * therefore recoloured them, and no solid could be resized or recoloured at all.
 *
 * From v5 every solid carries `{ color, width, height }`. Old documents keep their exact look
 * (decision D9 = A): the v4→v5 migration bakes the colour the layer was being drawn with and the
 * 100×100 size into each solid, and a new solid starts with the colour of the position it is added
 * at — so creating a layer looks exactly as it did before, and only from then on does the colour
 * belong to the layer rather than to its index.
 */
import { linearFromSrgb } from '@mf/ir';
import type { ColorSpaceName, Layer, Rgba, SolidContent } from './schema.js';

/** The size every solid had before v5, in layer-local pixels. */
export const LEGACY_SOLID_SIZE = 100;

/**
 * The sRGB colour the pre-v5 evaluator gave the solid at `index`: hue `index · 47°`, saturation
 * 0.45, lightness 0.5. This is the Stage 3 formula, unchanged to the last operation, because the
 * migration's promise is pixel identity.
 */
export function legacySolidSrgb(index: number): { readonly r: number; readonly g: number; readonly b: number } {
  const hue = ((index * 47) % 360) / 360;
  const f = (n: number): number => {
    const k = (n + hue * 12) % 12;
    const a = 0.45 * Math.min(0.5, 0.5);
    return 0.5 - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)));
  };
  return { r: f(0), g: f(8), b: f(4) };
}

/**
 * The legacy colour as a document colour, i.e. **in the project's input space**.
 *
 * The old evaluator always decoded the hue as sRGB, whatever the project's input space was, while
 * an authored colour is decoded according to that space (`srgb` and `rec709` through the sRGB
 * curve, `linear` as is). So for a `linear` project the value that reproduces the old pixels is
 * the already-decoded one; storing the sRGB numbers there would brighten every migrated solid.
 */
export function legacySolidColor(index: number, inputSpace: ColorSpaceName): Rgba {
  const { r, g, b } = legacySolidSrgb(index);
  if (inputSpace === 'srgb' || inputSpace === 'rec709') return { r, g, b, a: 1 };
  const linear = linearFromSrgb(r, g, b, 1);
  return { r: linear.r, g: linear.g, b: linear.b, a: linear.a };
}

/** The complete pre-v5 appearance of the solid at `index`. */
export function legacySolid(index: number, inputSpace: ColorSpaceName): SolidContent {
  return { color: legacySolidColor(index, inputSpace), width: LEGACY_SOLID_SIZE, height: LEGACY_SOLID_SIZE };
}

/** The largest solid side, matching the largest composition side. */
export const MAX_SOLID_SIZE = 16384;

/**
 * Whether a layer exists at `frame` of its composition: `inPoint` inclusive, `outPoint` exclusive,
 * either bound absent meaning open (v5). One definition, used by the evaluator (preview and
 * export) and by the timeline, so what the timeline shows as the layer's bar is what renders.
 */
export function isLayerActiveAt(layer: Pick<Layer, 'inPoint' | 'outPoint'>, frame: number): boolean {
  if (layer.inPoint !== undefined && frame < layer.inPoint) return false;
  if (layer.outPoint !== undefined && frame >= layer.outPoint) return false;
  return true;
}
