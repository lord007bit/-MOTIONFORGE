/**
 * One presentation for "this layer was not drawn" across every surface (R2 UX track).
 *
 * Before R2 each surface did its own thing with the evaluator's `skipped` list:
 *  - the **viewport banner** showed reasons without saying which layer, and printed an empty reason
 *    as "1 layer is not drawn: " (a particle emitter before its start frame reports `''`, which
 *    means "nothing to draw yet", not a problem);
 *  - the **export queue** prefixed raw layer ids ("lyr_8f2…: …") that the user never sees anywhere
 *    else;
 *  - the **inspector** said nothing, so a selected layer that was not drawn looked healthy.
 *
 * All three now go through these helpers: empty reasons are never reported, layers are named the
 * way the Layers panel names them, and export-level notes (layer id `__export__`) stay unprefixed.
 */

export interface SkipEntry {
  readonly layerId: string;
  readonly reason: string;
}

/** Layer id the export pipeline uses for notes about the whole job rather than one layer. */
export const EXPORT_NOTE_ID = '__export__';

/** Drop entries with no reason: an empty reason is a deliberate non-draw, not something to report. */
export function reportableSkips<T extends SkipEntry>(skips: readonly T[]): readonly T[] {
  return skips.every((s) => s.reason.trim().length > 0) ? skips : skips.filter((s) => s.reason.trim().length > 0);
}

/** `"Title": reason`, or just the reason for export-level notes and unknown layers. */
export function skipLine(skip: SkipEntry, nameOf: (layerId: string) => string | undefined): string {
  if (skip.layerId === EXPORT_NOTE_ID) return skip.reason;
  const name = nameOf(skip.layerId);
  return name ? `“${name}”: ${skip.reason}` : skip.reason;
}

/**
 * The single-line summary shown under the viewport, or `null` when there is nothing to report.
 * At most `limit` layers are spelled out; the rest are counted, so the line cannot grow unbounded.
 */
export function skipSummary(
  skips: readonly SkipEntry[],
  nameOf: (layerId: string) => string | undefined,
  limit = 3,
): string | null {
  const shown = reportableSkips(skips);
  if (shown.length === 0) return null;
  const head = shown.length === 1 ? '1 layer is not drawn' : `${String(shown.length)} layers are not drawn`;
  const lines = shown.slice(0, limit).map((s) => skipLine(s, nameOf));
  const more = shown.length > limit ? `; and ${String(shown.length - limit)} more` : '';
  return `${head} — ${lines.join('; ')}${more}`;
}

/** The reason the given layer was not drawn in the current preview frame, if it was not. */
export function skipReasonFor(skips: readonly SkipEntry[], layerId: string | null | undefined): string | null {
  if (!layerId) return null;
  return reportableSkips(skips).find((s) => s.layerId === layerId)?.reason ?? null;
}
