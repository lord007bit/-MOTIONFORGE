/**
 * BUG-52: an image-sequence export created two new `OffscreenCanvas`es per frame (encode, then
 * decode for verification). Chromium backs them with GPU-process memory reclaimed only on garbage
 * collection, so a 1080p export grew the GPU process ~17 MB per frame and lost the device near
 * frame 190. Each role must reuse one canvas, CPU-backed (`willReadFrequently`).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCanvasImageEncoder, decodeImageBytes } from '../../packages/engine/export/src/platform.js';

interface FakeCanvas { width: number; height: number; contextOptions: unknown; writes: number; drawModes: string[] }
let canvases: FakeCanvas[] = [];
const saved: Record<string, unknown> = {};

beforeEach(() => {
  canvases = [];
  for (const k of ['OffscreenCanvas', 'ImageData', 'createImageBitmap']) saved[k] = (globalThis as Record<string, unknown>)[k];
  class FakeOffscreenCanvas implements FakeCanvas {
    contextOptions: unknown = null;
    writes = 0;
    drawModes: string[] = [];
    constructor(public width: number, public height: number) { canvases.push(this); }
    getContext(_kind: string, options?: unknown) {
      this.contextOptions = options ?? null;
      const canvas = this;
      const ctx = {
        canvas,
        globalCompositeOperation: 'source-over',
        putImageData() { canvas.writes += 1; },
        drawImage() { canvas.writes += 1; canvas.drawModes.push(ctx.globalCompositeOperation); },
        getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      };
      return ctx;
    }
    convertToBlob() { return Promise.resolve(new Blob([new Uint8Array([1, 2, 3])])); }
  }
  Object.assign(globalThis, {
    OffscreenCanvas: FakeOffscreenCanvas,
    ImageData: class { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} },
    createImageBitmap: (blob: Blob) => Promise.resolve({ width: blob.size === 3 ? 4 : 8, height: 2, close() {} }),
  });
});

afterEach(() => {
  Object.assign(globalThis, saved);
});

const image = (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });

describe('export canvases are reused, CPU-backed [BUG-52]', () => {
  it('a 300-frame sequence encodes through one canvas', async () => {
    const encoder = createCanvasImageEncoder();
    for (let i = 0; i < 300; i += 1) await encoder.encode(image(4, 2), 'png', 1);
    expect(canvases).toHaveLength(1);
    expect(canvases[0]!.writes).toBe(300);
    expect(canvases[0]!.contextOptions).toEqual({ willReadFrequently: true });
  });

  it('a new frame size resizes that canvas rather than making another', async () => {
    const encoder = createCanvasImageEncoder();
    await encoder.encode(image(4, 2), 'png', 1);
    await encoder.encode(image(6, 3), 'jpeg', 0.9);
    expect(canvases).toHaveLength(1);
    expect([canvases[0]!.width, canvases[0]!.height]).toEqual([6, 3]);
  });

  it('verification decodes every frame through one shared canvas', async () => {
    const before = canvases.length;
    for (let i = 0; i < 50; i += 1) {
      const decoded = await decodeImageBytes(new Uint8Array(i % 2 === 0 ? 3 : 5));
      expect(decoded.data).toHaveLength(decoded.width * decoded.height * 4);
    }
    // The decode canvas is module-wide and nothing earlier in this file decodes: exactly one.
    expect(canvases.length - before).toBe(1);
    expect(canvases.at(-1)!.contextOptions).toEqual({ willReadFrequently: true });
    expect(canvases.at(-1)!.writes).toBe(50);
    // A reused canvas still holds the last frame: each decode must replace it, not draw over it
    // (a transparent pixel would otherwise show the previous frame through).
    expect(new Set(canvases.at(-1)!.drawModes)).toEqual(new Set(['copy']));
  });
});
