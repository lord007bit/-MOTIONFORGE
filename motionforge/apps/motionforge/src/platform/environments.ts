/**
 * Environment map decoding for the app (R6.7): `@mf/scene3d`'s Radiance reader.
 *
 * One function, used by import (to validate and measure a file before it is stored) and by the
 * environment cache (to decode stored bytes for rendering), so a map that imported is a map that
 * renders — the same rule as for models.
 */
import { parseEnvironment, type EnvironmentParseResult } from '@mf/scene3d';

export function parseEnvironmentAsset(bytes: Uint8Array, assetId: string): Promise<EnvironmentParseResult> {
  return Promise.resolve(parseEnvironment(bytes, assetId));
}

/** The MIME type an environment map is stored under. */
export const ENVIRONMENT_MIME_TYPE = 'image/vnd.radiance';
