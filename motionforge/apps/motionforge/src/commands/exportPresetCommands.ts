/**
 * Export presets saved in the project (schema v10, R7.5). Each edit is one undo entry.
 */
import { EXPORT_PRESET_LIMITS, validateExportPresets, type ExportPreset, type ProjectDocument } from '@mf/doc';

export interface PresetEdit {
  readonly label: string;
  readonly doc: ProjectDocument;
}
export interface PresetRefusal {
  readonly refused: string;
}

function withPresets(doc: ProjectDocument, presets: readonly ExportPreset[]): ProjectDocument {
  const { exportPresets: _old, ...rest } = doc;
  return presets.length === 0 ? (rest as ProjectDocument) : { ...rest, exportPresets: presets };
}

/** A fresh id: `preset-1`, `preset-2`, … skipping ids already used. */
export function nextPresetId(doc: ProjectDocument): string {
  const taken = new Set((doc.exportPresets ?? []).map((p) => p.id));
  let n = 1;
  while (taken.has(`preset-${String(n)}`)) n += 1;
  return `preset-${String(n)}`;
}

/** Save `preset` (its id is assigned here), or say why not. */
export function savePreset(doc: ProjectDocument, preset: Omit<ExportPreset, 'id'>): PresetEdit | PresetRefusal {
  const name = preset.name.trim();
  const existing = doc.exportPresets ?? [];
  if (name.length === 0) return { refused: 'Give the preset a name.' };
  if (existing.some((p) => p.name.toLowerCase() === name.toLowerCase())) return { refused: `This project already has a preset named “${name}”.` };
  if (existing.length >= EXPORT_PRESET_LIMITS.maxPresets) return { refused: `A project holds at most ${String(EXPORT_PRESET_LIMITS.maxPresets)} presets. Delete one first.` };
  const saved = { ...preset, name, id: nextPresetId(doc) } as ExportPreset;
  const presets = [...existing, saved];
  const issues = validateExportPresets(presets);
  if (issues.length > 0) return { refused: `That preset cannot be saved: ${issues[0]!.message}.` };
  return { label: `Save export preset “${name}”`, doc: withPresets(doc, presets) };
}

export function deletePreset(doc: ProjectDocument, id: string): PresetEdit | null {
  const existing = doc.exportPresets ?? [];
  const found = existing.find((p) => p.id === id);
  if (!found) return null;
  return { label: `Delete export preset “${found.name}”`, doc: withPresets(doc, existing.filter((p) => p.id !== id)) };
}
