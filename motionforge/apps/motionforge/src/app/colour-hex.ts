/**
 * Document colour ↔ `#rrggbb` for colour fields.
 *
 * A document colour is in the project's **input space** (ADR-0003): sRGB-encoded for `srgb` and
 * `rec709` projects, linear for `linear` ones. A colour field shows sRGB hex, so a linear project's
 * values are encoded for display and decoded on the way back; storing the hex numbers directly in a
 * linear project would darken every colour picked.
 */
import { linearToSrgb, srgbToLinear } from '@mf/ir';
import type { ColorSpaceName, Rgba } from '@mf/doc';

const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function documentColourToHex(c: Rgba, space: ColorSpaceName): string {
  const enc = space === 'linear' ? linearToSrgb : (v: number) => v;
  return `#${[c.r, c.g, c.b].map((v) => Math.round(clamp(enc(clamp(v))) * 255).toString(16).padStart(2, '0')).join('')}`;
}

/** The hex colour in the project's input space, keeping `alpha`. Assumes a normalised `#rrggbb`. */
export function hexToDocumentColour(hex: string, space: ColorSpaceName, alpha = 1): Rgba {
  const n = Number.parseInt(hex.slice(1), 16);
  const dec = space === 'linear' ? srgbToLinear : (v: number) => v;
  const ch = (shift: number) => dec(((n >> shift) & 0xff) / 255);
  return { r: ch(16), g: ch(8), b: ch(0), a: alpha };
}
