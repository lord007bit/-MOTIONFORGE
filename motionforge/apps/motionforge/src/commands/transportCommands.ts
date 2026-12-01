/**
 * Work area and markers (R4.5), as document edits; and the playback range they define.
 *
 * The work area `[start, end)` lives in the composition (v6) — it is part of the work, saved with it,
 * and export can use it as its range. Absent means the whole composition, so setting it back to the
 * whole composition removes the field (one meaning, one representation).
 *
 * Markers are named frames, kept sorted by frame as the validator requires. Several markers may share
 * a frame (the validator allows it), but adding one where one already is is refused: that is almost
 * always a double press, and a second invisible marker under the first is not what anyone wants.
 *
 * Every edit is one `LabelledEdit`; a no-op is null; a refusal carries a sentence.
 */
import type { Composition, CompositionMarker, ProjectDocument } from '@mf/doc';
import { compositionById, type LabelledEdit } from './layerCommands.js';

export type TransportEdit = LabelledEdit | { readonly refused: string } | null;

/** The inclusive frame range playback honours: the work area, else the whole composition. */
export function playbackRange(comp: Composition): { readonly start: number; readonly end: number } {
  const last = Math.max(0, comp.settings.durationFrames - 1);
  const wa = comp.workArea;
  if (!wa) return { start: 0, end: last };
  return { start: Math.min(wa.start, last), end: Math.min(Math.max(wa.start, wa.end - 1), last) };
}

/** The export range for "work area": `[startFrame, startFrame + frameCount)`. */
export function workAreaExportRange(comp: Composition): { readonly startFrame: number; readonly frameCount: number } {
  const wa = comp.workArea;
  if (!wa) return { startFrame: 0, frameCount: comp.settings.durationFrames };
  return { startFrame: wa.start, frameCount: wa.end - wa.start };
}

/** The marker frame after (dir 1) or before (dir −1) `frame`, or null. */
export function adjacentMarkerFrame(comp: Composition, frame: number, dir: 1 | -1): number | null {
  const frames = (comp.markers ?? []).map((m) => m.frame);
  const candidates = dir > 0 ? frames.filter((f) => f > frame) : frames.filter((f) => f < frame);
  if (candidates.length === 0) return null;
  return dir > 0 ? Math.min(...candidates) : Math.max(...candidates);
}

function replaceComp(doc: ProjectDocument, compId: string, update: (c: Composition) => Composition): ProjectDocument {
  let changed = false;
  const compositions = doc.compositions.map((c) => {
    if (c.id !== compId) return c;
    const n = update(c);
    if (n !== c) changed = true;
    return n;
  });
  return changed ? { ...doc, compositions } : doc;
}

function withWorkArea(c: Composition, start: number, end: number): Composition {
  const duration = c.settings.durationFrames;
  if (start <= 0 && end >= duration) {
    if (!c.workArea) return c;
    const { workArea: _w, ...rest } = c;
    return rest as Composition;
  }
  if (c.workArea && c.workArea.start === start && c.workArea.end === end) return c;
  return { ...c, workArea: { start, end } };
}

const sortMarkers = (markers: readonly CompositionMarker[]): CompositionMarker[] =>
  [...markers].sort((a, b) => a.frame - b.frame);

function withMarkers(c: Composition, markers: readonly CompositionMarker[]): Composition {
  if (markers.length === 0) {
    if (!c.markers) return c;
    const { markers: _m, ...rest } = c;
    return rest as Composition;
  }
  return { ...c, markers: sortMarkers(markers) };
}

const MAX_MARKER_NAME = 120;

export const transportCommands = {
  /**
   * Work area starts at `frame` (the playhead). The end stays if it is still after the start;
   * otherwise the work area runs to the end of the composition.
   */
  setWorkAreaStart(doc: ProjectDocument, compositionId: string, frame: number): TransportEdit {
    const comp = compositionById(doc, compositionId);
    if (!comp || !Number.isFinite(frame)) return null;
    const duration = comp.settings.durationFrames;
    const start = Math.max(0, Math.min(duration - 1, Math.round(frame)));
    const currentEnd = comp.workArea?.end ?? duration;
    const end = currentEnd > start ? currentEnd : duration;
    const next = replaceComp(doc, compositionId, (c) => withWorkArea(c, start, end));
    return next === doc ? null : { label: 'Set work area start', doc: next };
  },

  /**
   * Work area ends **after** `frame` (the playhead is the last frame played). The start stays if
   * it is still before; otherwise the work area starts at the composition's start.
   */
  setWorkAreaEnd(doc: ProjectDocument, compositionId: string, frame: number): TransportEdit {
    const comp = compositionById(doc, compositionId);
    if (!comp || !Number.isFinite(frame)) return null;
    const duration = comp.settings.durationFrames;
    const end = Math.max(1, Math.min(duration, Math.round(frame) + 1));
    const currentStart = comp.workArea?.start ?? 0;
    const start = currentStart < end ? currentStart : 0;
    const next = replaceComp(doc, compositionId, (c) => withWorkArea(c, start, end));
    return next === doc ? null : { label: 'Set work area end', doc: next };
  },

  /** Work area `[start, end)` exactly (a resize drag). Refused when empty; clamped to the composition. */
  setWorkArea(doc: ProjectDocument, compositionId: string, start: number, end: number): TransportEdit {
    const comp = compositionById(doc, compositionId);
    if (!comp || !Number.isFinite(start) || !Number.isFinite(end)) return null;
    const duration = comp.settings.durationFrames;
    const s = Math.max(0, Math.min(duration - 1, Math.round(start)));
    const e = Math.max(0, Math.min(duration, Math.round(end)));
    if (e <= s) return { refused: 'The work area needs at least one frame.' };
    const next = replaceComp(doc, compositionId, (c) => withWorkArea(c, s, e));
    return next === doc ? null : { label: 'Resize work area', doc: next };
  },

  /** Slide the work area by `delta`, kept inside the composition. */
  moveWorkArea(doc: ProjectDocument, compositionId: string, delta: number): TransportEdit {
    const comp = compositionById(doc, compositionId);
    if (!comp?.workArea || !Number.isInteger(delta) || delta === 0) return null;
    const { start, end } = comp.workArea;
    const d = Math.max(-start, Math.min(comp.settings.durationFrames - end, delta));
    if (d === 0) return null;
    const next = replaceComp(doc, compositionId, (c) => withWorkArea(c, start + d, end + d));
    return next === doc ? null : { label: 'Move work area', doc: next };
  },

  clearWorkArea(doc: ProjectDocument, compositionId: string): TransportEdit {
    const comp = compositionById(doc, compositionId);
    if (!comp?.workArea) return null;
    return { label: 'Clear work area', doc: replaceComp(doc, compositionId, (c) => withWorkArea(c, 0, c.settings.durationFrames)) };
  },

  addMarker(doc: ProjectDocument, compositionId: string, frame: number, name = ''): TransportEdit {
    const comp = compositionById(doc, compositionId);
    if (!comp || !Number.isFinite(frame)) return null;
    const f = Math.max(0, Math.round(frame));
    const markers = comp.markers ?? [];
    if (markers.some((m) => m.frame === f)) return { refused: `Frame ${String(f)} already has a marker.` };
    const taken = new Set(markers.map((m) => m.id));
    let n = markers.length + 1;
    while (taken.has(`marker-${String(n)}`)) n += 1;
    const marker: CompositionMarker = { id: `marker-${String(n)}`, frame: f, name: name.trim().slice(0, MAX_MARKER_NAME) };
    return { label: 'Add marker', doc: replaceComp(doc, compositionId, (c) => withMarkers(c, [...markers, marker])) };
  },

  renameMarker(doc: ProjectDocument, compositionId: string, markerId: string, name: string): TransportEdit {
    const comp = compositionById(doc, compositionId);
    const marker = comp?.markers?.find((m) => m.id === markerId);
    if (!comp || !marker) return null;
    const clean = name.trim().slice(0, MAX_MARKER_NAME);
    if (clean === marker.name) return null;
    const next = replaceComp(doc, compositionId, (c) => withMarkers(c, (c.markers ?? []).map((m) => (m.id === markerId ? { ...m, name: clean } : m))));
    return { label: 'Rename marker', doc: next };
  },

  moveMarker(doc: ProjectDocument, compositionId: string, markerId: string, frame: number): TransportEdit {
    const comp = compositionById(doc, compositionId);
    const marker = comp?.markers?.find((m) => m.id === markerId);
    if (!comp || !marker || !Number.isFinite(frame)) return null;
    const f = Math.max(0, Math.min(comp.settings.durationFrames - 1, Math.round(frame)));
    if (f === marker.frame) return null;
    const next = replaceComp(doc, compositionId, (c) => withMarkers(c, (c.markers ?? []).map((m) => (m.id === markerId ? { ...m, frame: f } : m))));
    return { label: 'Move marker', doc: next };
  },

  removeMarker(doc: ProjectDocument, compositionId: string, markerId: string): TransportEdit {
    const comp = compositionById(doc, compositionId);
    if (!comp?.markers?.some((m) => m.id === markerId)) return null;
    return { label: 'Delete marker', doc: replaceComp(doc, compositionId, (c) => withMarkers(c, (c.markers ?? []).filter((m) => m.id !== markerId))) };
  },
};
