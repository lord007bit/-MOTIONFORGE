/**
 * Export presets stored in the project (schema v10, R7.5).
 *
 * The three built-in presets (web 1080p, social square, PNG-sequence master) live in the app; a
 * project stores the ones its author saved, so a deliverable's settings travel with the file rather
 * than living in one browser's storage. A preset records *intent* — "MP4, best codec available,
 * 1080 lines tall, with audio" — not a codec string, because which codecs exist is a property of the
 * browser opening the project (R7.1), not of the project.
 */

export type ExportPresetKind = 'still' | 'sequence' | 'video';
export type ExportPresetRange = 'composition' | 'workArea';

export interface ExportPreset {
  readonly id: string;
  readonly name: string;
  readonly kind: ExportPresetKind;
  /** Video only. */
  readonly container?: 'webm' | 'mp4';
  /** Video only; absent = the best codec this browser offers in the container (C3). */
  readonly videoCodec?: 'vp8' | 'vp9' | 'av1' | 'h264';
  /** Video only. */
  readonly withAudio?: boolean;
  /** Sequence only. */
  readonly packaging?: 'files' | 'zip';
  /**
   * Output size: a scale of the composition, or a target height in pixels (the width follows the
   * composition's aspect ratio). Exactly one is present.
   */
  readonly scale?: number;
  readonly height?: number;
  /** Which frames. A still exports the playhead frame whatever this says. */
  readonly range: ExportPresetRange;
}

export const EXPORT_PRESET_LIMITS = Object.freeze({ maxPresets: 32, maxNameLength: 80, maxHeight: 8192 });

export interface ExportPresetIssue {
  readonly path: string;
  readonly message: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Validate `$.exportPresets`. Absent is valid (no saved presets). */
export function validateExportPresets(raw: unknown, issues: ExportPresetIssue[] = []): readonly ExportPresetIssue[] {
  if (raw === undefined) return issues;
  if (!Array.isArray(raw)) {
    issues.push({ path: '$.exportPresets', message: 'array required when present' });
    return issues;
  }
  if (raw.length === 0) issues.push({ path: '$.exportPresets', message: 'omit the field rather than storing an empty list' });
  if (raw.length > EXPORT_PRESET_LIMITS.maxPresets) issues.push({ path: '$.exportPresets', message: `at most ${String(EXPORT_PRESET_LIMITS.maxPresets)} presets` });
  const ids = new Set<string>();
  raw.forEach((preset, i) => {
    const path = `$.exportPresets[${String(i)}]`;
    if (!isRecord(preset)) {
      issues.push({ path, message: 'preset object required' });
      return;
    }
    const id = preset['id'];
    if (typeof id !== 'string' || id.length === 0) issues.push({ path: `${path}.id`, message: 'required id' });
    else if (ids.has(id)) issues.push({ path: `${path}.id`, message: `duplicate preset id “${id}”` });
    else ids.add(id);
    const name = preset['name'];
    if (typeof name !== 'string' || name.trim().length === 0 || name.length > EXPORT_PRESET_LIMITS.maxNameLength) {
      issues.push({ path: `${path}.name`, message: `a name of 1–${String(EXPORT_PRESET_LIMITS.maxNameLength)} characters is required` });
    }
    const kind = preset['kind'];
    if (kind !== 'still' && kind !== 'sequence' && kind !== 'video') {
      issues.push({ path: `${path}.kind`, message: "must be 'still', 'sequence' or 'video'" });
    }
    const videoOnly = ['container', 'videoCodec', 'withAudio'] as const;
    for (const key of videoOnly) {
      if (kind !== 'video' && preset[key] !== undefined) issues.push({ path: `${path}.${key}`, message: 'only valid on video presets' });
    }
    if (kind === 'video') {
      if (preset['container'] !== 'webm' && preset['container'] !== 'mp4') issues.push({ path: `${path}.container`, message: "must be 'webm' or 'mp4'" });
      const codec = preset['videoCodec'];
      if (codec !== undefined && codec !== 'vp8' && codec !== 'vp9' && codec !== 'av1' && codec !== 'h264') {
        issues.push({ path: `${path}.videoCodec`, message: "must be 'vp8', 'vp9', 'av1' or 'h264' when present" });
      }
      if (typeof preset['withAudio'] !== 'boolean') issues.push({ path: `${path}.withAudio`, message: 'boolean required on video presets' });
    }
    const packaging = preset['packaging'];
    if (packaging !== undefined) {
      if (kind !== 'sequence') issues.push({ path: `${path}.packaging`, message: 'only valid on sequence presets' });
      else if (packaging !== 'files' && packaging !== 'zip') issues.push({ path: `${path}.packaging`, message: "must be 'files' or 'zip'" });
    }
    const scale = preset['scale'];
    const height = preset['height'];
    if ((scale === undefined) === (height === undefined)) {
      issues.push({ path, message: 'exactly one of scale and height is required' });
    } else if (scale !== undefined) {
      if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0 || scale > 8) issues.push({ path: `${path}.scale`, message: 'must be a number in (0, 8]' });
    } else if (typeof height !== 'number' || !Number.isInteger(height) || height < 2 || height > EXPORT_PRESET_LIMITS.maxHeight) {
      issues.push({ path: `${path}.height`, message: `must be a whole number of pixels from 2 to ${String(EXPORT_PRESET_LIMITS.maxHeight)}` });
    }
    if (preset['range'] !== 'composition' && preset['range'] !== 'workArea') issues.push({ path: `${path}.range`, message: "must be 'composition' or 'workArea'" });
  });
  return issues;
}
