/**
 * Environment map decoding for the app (R6.7): `@mf/scene3d`'s Radiance and OpenEXR readers.
 *
 * One function, used by import (to validate and measure a file before it is stored) and by the
 * environment cache (to decode stored bytes for rendering), so a map that imported is a map that
 * renders — the same rule as for models.
 */
import { isExr, parseEnvironment, type EnvironmentParseResult } from '@mf/scene3d';

export function parseEnvironmentAsset(bytes: Uint8Array, assetId: string): Promise<EnvironmentParseResult> {
  return Promise.resolve(parseEnvironment(bytes, assetId));
}

/** The MIME type a Radiance environment map is stored under. */
export const ENVIRONMENT_MIME_TYPE = 'image/vnd.radiance';
/** The MIME type an OpenEXR environment map is stored under (R6 follow-up F2). */
export const EXR_MIME_TYPE = 'image/x-exr';

/** Descriptive only: the decoder reads the format from the bytes. */
export function environmentMimeType(bytes: Uint8Array): string {
  return isExr(bytes) ? EXR_MIME_TYPE : ENVIRONMENT_MIME_TYPE;
}
