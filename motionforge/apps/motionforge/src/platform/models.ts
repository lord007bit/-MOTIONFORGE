/**
 * Model parsing for the app (R6.5): `@mf/scene3d`'s glTF reader with the app's image decoder.
 *
 * One function, used by import (to validate and measure a file before it is stored) and by the
 * model cache (to parse stored bytes for rendering), so a model that imported is a model that
 * renders: there is no second parser that could disagree.
 *
 * Textures embedded in a model decode through `decodeImage` — the decoder image import uses — so
 * an embedded PNG and an imported PNG become the same pixels. Draco-compressed meshes decode
 * through three's bundled decoder, loaded on first use (F4); meshopt needs nothing loaded.
 */
import { decodeImage } from '@mf/project-store';
import { parseModel, type ModelImageDecoder, type ModelParseResult } from '@mf/scene3d';
import { loadDracoDecoder } from './draco.js';

const decodeEmbeddedImage: ModelImageDecoder = async (bytes, mimeType) => {
  const decoded = await decodeImage(bytes, mimeType || 'image/png');
  return decoded.ok ? { width: decoded.value.width, height: decoded.value.height, data: decoded.value.data } : null;
};

export function parseModelAsset(bytes: Uint8Array, assetId: string): Promise<ModelParseResult> {
  return parseModel(bytes, assetId, { decodeImage: decodeEmbeddedImage, draco: loadDracoDecoder });
}

/** The MIME type a model is stored under, by container. */
export const modelMimeType = (container: 'glb' | 'gltf'): string => (container === 'glb' ? 'model/gltf-binary' : 'model/gltf+json');
