/**
 * PNG encoding for evidence capture.
 *
 * Deliberately a separate module: `raster.ts` must stay free of every DOM and
 * device API so the renderer can run headless in Node. A 2D canvas used purely
 * to encode bytes is not a rendering device, but keeping it out of the renderer
 * module makes that independence checkable by inspection rather than by argument.
 */
import type { RefImage } from './raster.js';

export function toPngDataUrl(image: RefImage, scale = 1): string {
  const canvas = document.createElement('canvas');
  canvas.width = image.width * scale;
  canvas.height = image.height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  const staging = document.createElement('canvas');
  staging.width = image.width;
  staging.height = image.height;
  const sctx = staging.getContext('2d');
  if (!sctx) throw new Error('2d context unavailable');
  const img = sctx.createImageData(image.width, image.height);
  img.data.set(image.data);
  sctx.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(staging, 0, 0, image.width, image.height, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}
