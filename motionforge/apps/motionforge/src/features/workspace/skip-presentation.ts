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
  /** A note about a layer that is drawn (BUG-58), not an omission. */
  readonly drawn?: true;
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
  const part = (entries: readonly SkipEntry[], head: string): string | null => {
    if (entries.length === 0) return null;
    const lines = entries.slice(0, limit).map((s) => skipLine(s, nameOf));
    const more = entries.length > limit ? `; and ${String(entries.length - limit)} more` : '';
    return `${head} — ${lines.join('; ')}${more}`;
  };
  // Omissions first: a layer that drew nothing matters more than a note about one that drew.
  const omitted = shown.filter((s) => s.drawn !== true);
  const notes = shown.filter((s) => s.drawn === true);
  return [
    part(omitted, omitted.length === 1 ? '1 layer is not drawn' : `${String(omitted.length)} layers are not drawn`),
    part(notes, notes.length === 1 ? '1 note' : `${String(notes.length)} notes`),
  ].filter((p) => p !== null).join('. ');
}

/** The reason the given layer was not drawn in the current preview frame, if it was not. */
export function skipReasonFor(skips: readonly SkipEntry[], layerId: string | null | undefined): string | null {
  if (!layerId) return null;
  return reportableSkips(skips).find((s) => s.layerId === layerId)?.reason ?? null;
}

/**
 * The inspector's sentence for the selected layer: "Not drawn on this frame: …" for an omission,
 * "On this frame: …" for a note about a layer that is drawn (BUG-58). An omission wins when the
 * layer has both.
 */
export function skipNoticeFor(skips: readonly SkipEntry[], layerId: string | null | undefined): string | null {
  if (!layerId) return null;
  const mine = reportableSkips(skips).filter((s) => s.layerId === layerId);
  const omitted = mine.find((s) => s.drawn !== true);
  if (omitted) return `Not drawn on this frame: ${omitted.reason}`;
  return mine.length > 0 ? `On this frame: ${mine.map((s) => s.reason).join(' ')}` : null;
}
