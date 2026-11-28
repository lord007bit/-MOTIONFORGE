/**
 * Colour transforms: the registry behind `ColorConfig`'s space names.
 *
 * ## Why a registry rather than a switch
 *
 * `ColorConfig` stores *names*, not an enum the compiler resolves. That is
 * deliberate (ADR-0003, spec §9): an OCIO-style configuration must be able to add
 * a space by registration, without any consumer of the config learning a new
 * branch. A `switch` would put the list of supported spaces in every call site,
 * so adding one would mean finding all of them — and missing one would produce a
 * project that renders correctly in the reference and silently wrong on the GPU.
 *
 * ## What may and may not be here
 *
 * Only pure, total functions of one channel value. No device, no DOM, no clock,
 * no allocation. This module is imported by both the GPU shader's TypeScript
 * mirror and the CPU reference, which is what makes "GPU and reference agree
 * about brightness" a property of shared code rather than a coincidence.
 *
 * ## The once-only rule
 *
 * The output transform is applied exactly once, at the end of the pipeline
 * (`docs/specs/color-management.md` §6). Nothing in this module decides *when* it
 * is called; the callers are the reference's output stage and the GPU's fragment
 * shader, and both are tested for single application.
 */
import { clamp01, linearToSrgb, srgbToLinear } from './color.js';

/** Names a colour space may take. Matches `ColorSpaceName` in `@mf/doc`. */
export type ColorSpaceId = 'linear' | 'srgb' | 'rec709';

/**
 * A registered colour space.
 *
 * `toLinear` and `fromLinear` must be exact inverses to within floating-point
 * error; the round-trip is tested for every registered space.
 */
export interface ColorSpace {
  readonly id: ColorSpaceId;
  readonly description: string;
  /** Decode one channel to linear working space. */
  readonly toLinear: (c: number) => number;
  /** Encode one channel from linear working space. */
  readonly fromLinear: (c: number) => number;
}

const identity = (c: number): number => c;

/**
 * Rec.709 uses the same transfer function as sRGB (IEC 61966-2-1) with different
 * primaries. v1 has no gamut mapping, so a Rec.709 project is numerically
 * identical to an sRGB one and says so here rather than pretending it does
 * conversion it does not do.
 */
const TRANSFER_709 = {
  toLinear: srgbToLinear,
  fromLinear: linearToSrgb,
};

const REGISTRY: ReadonlyMap<ColorSpaceId, ColorSpace> = new Map([
  [
    'linear' satisfies ColorSpaceId,
    {
      id: 'linear' as const,
      description: 'Linear-light, Rec.709 primaries, D65. The working space.',
      toLinear: identity,
      fromLinear: identity,
    },
  ],
  [
    'srgb' satisfies ColorSpaceId,
    {
      id: 'srgb' as const,
      description: 'sRGB (IEC 61966-2-1) transfer function, sRGB primaries, D65.',
      toLinear: srgbToLinear,
      fromLinear: linearToSrgb,
    },
  ],
  [
    'rec709' satisfies ColorSpaceId,
    {
      id: 'rec709' as const,
      description:
        'Rec.709 primaries with the sRGB transfer curve. No gamut mapping in v1, so numerically identical to srgb; declared separately so a future gamut-mapping transform can be registered without a schema change.',
      toLinear: TRANSFER_709.toLinear,
      fromLinear: TRANSFER_709.fromLinear,
    },
  ],
]);

/** Spaces this build can resolve. Anything else is a validation error. */
export const REGISTERED_COLOR_SPACES: readonly ColorSpaceId[] = Object.freeze([...REGISTRY.keys()]);

export const isRegisteredColorSpace = (id: string): id is ColorSpaceId => REGISTRY.has(id as ColorSpaceId);

/**
 * Resolve a space by name, or `null`.
 *
 * Returns null rather than falling back to sRGB. A silent fallback makes a
 * project render "almost" correctly forever, and the owner never finds out that
 * the space they asked for does not exist.
 */
export const resolveColorSpace = (id: string): ColorSpace | null => REGISTRY.get(id as ColorSpaceId) ?? null;

/**
 * Register an additional space.
 *
 * The seam an OCIO-style configuration plugs into. Refuses to replace an existing
 * registration, because a silent override of `srgb` would make every stored
 * baseline wrong with no visible cause.
 */
export function registerColorSpace(space: ColorSpace): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (REGISTRY.has(space.id)) return { ok: false, reason: `colour space "${space.id}" is already registered` };
  (REGISTRY as Map<ColorSpaceId, ColorSpace>).set(space.id, space);
  return { ok: true };
}

/** Apply one channel's decode, throwing on an unregistered space. */
function requireSpace(id: string): ColorSpace {
  const space = resolveColorSpace(id);
  if (!space) throw new Error(`colour space "${id}" is not registered; valid names are ${REGISTERED_COLOR_SPACES.join(', ')}`);
  return space;
}

/**
 * Convert an sRGB-encoded triple from `from` into `to`.
 *
 * Both directions go through linear, which is the working space, so a project
 * whose input and working space differ is converted once on the way in and once
 * on the way out — never twice in the middle.
 */
export function convertColor(
  rgb: readonly [number, number, number],
  from: string,
  to: string,
): readonly [number, number, number] {
  const src = requireSpace(from);
  const dst = requireSpace(to);
  if (src.id === dst.id) return rgb;
  return [dst.fromLinear(src.toLinear(rgb[0])), dst.fromLinear(src.toLinear(rgb[1])), dst.fromLinear(src.toLinear(rgb[2]))];
}

/**
 * Encode a linear channel for display, then clamp.
 *
 * The clamp belongs here and only here: intermediate values are allowed to leave
 * 0..1 (an additive highlight, a brightening curve) and are resolved at output.
 * Clamping earlier would silently destroy highlight information that a later
 * multiply should have preserved.
 */
export const encodeForOutput = (linear: number, outputSpace: string): number =>
  clamp01(requireSpace(outputSpace).fromLinear(linear));

/** Decode a channel from the input space into linear working space. */
export const decodeFromInput = (value: number, inputSpace: string): number =>
  requireSpace(inputSpace).toLinear(value);
