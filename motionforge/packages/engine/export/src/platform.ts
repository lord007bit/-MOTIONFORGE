/**
 * Platform adapters: the only file in this package that touches canvas and video decoding APIs.
 *
 * Everything above this layer deals in `RgbaImage` and `Uint8Array`. Keeping the DOM-facing code
 * in one file means the pipeline can be exercised in Node with stand-ins, and it means the list of
 * browser APIs an export depends on is one screen long instead of scattered through the engine.
 *
 * `OffscreenCanvas` is used rather than a DOM `<canvas>` so this works inside a worker, which is
 * where a long export belongs — a 4K export on the main thread freezes the editor.
 */
import type { RgbaImage } from './frame-source.js';

/**
 * Encode via `OffscreenCanvas.convertToBlob`.
 *
 * `convertToBlob` is the platform's own PNG/JPEG encoder — no dependency, and its output is
 * identical to what a user gets from "save image" in any Chromium-based tool.
 */
export function createCanvasImageEncoder(): {
  encode(image: RgbaImage, format: 'png' | 'jpeg', quality: number): Promise<Uint8Array>;
} {
  return {
    async encode(image, format, quality) {
      const canvas = new OffscreenCanvas(image.width, image.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('export: OffscreenCanvas 2D context unavailable');
      /**
       * `putImageData` writes the bytes literally — no colour management, no premultiplication
       * round trip. `drawImage` would apply both, and the verifier's comparison against the
       * renderer's own bytes would then fail for a reason that is not a defect.
       */
      ctx.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
      const blob = await canvas.convertToBlob({ type: format === 'png' ? 'image/png' : 'image/jpeg', quality });
      return new Uint8Array(await blob.arrayBuffer());
    },
  };
}

/** Decode PNG/JPEG bytes back to pixels, for the still-export verification step. */
export async function decodeImageBytes(bytes: Uint8Array): Promise<RgbaImage> {
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'image/png' });
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('export: OffscreenCanvas 2D context unavailable');
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: bitmap.width, height: bitmap.height, data: data.data };
  } finally {
    bitmap.close();
  }
}

/**
 * A `VideoDecoder` wrapper for the verification step.
 *
 * ## The two mistakes this is shaped to avoid
 *
 * Both were found by running it against a real browser, not by reading the spec:
 *
 * 1. **`flush()` after every frame destroys the delta chain.** Flush finalises the decoder's state,
 *    so the next delta frame is rejected with "a key frame is required after configure() or
 *    flush()". The first version did exactly that and reported 1-of-3 frames decoded on a
 *    perfectly good file — the verifier blaming the artefact for its own error. Flush belongs at
 *    the *end* of a decode run, not between frames.
 *
 * 2. **Output is asynchronous and can be reordered.** VP9 and AV1 hold frames for reordering, so
 *    the Nth `decode()` call does not necessarily produce the Nth `output` callback synchronously.
 *    Resolvers are therefore keyed by the timestamp the frame was submitted with, which is stable
 *    under reordering, rather than by arrival order.
 */
export function createVideoDecodeSession(config: { readonly codec: string; readonly width: number; readonly height: number; readonly description?: Uint8Array | null }): {
  /** Submit one chunk and resolve with the pixels for *that* chunk. Frames must be decoded in order. */
  decodeFrame: (chunk: { readonly data: Uint8Array; readonly isKey: boolean }, index: number) => Promise<RgbaImage | null>;
  /** Flush any frames the decoder is holding. Call once, after the last frame. */
  flush: () => Promise<void>;
  close: () => void;
} {
  const Decoder = (globalThis as { VideoDecoder?: typeof VideoDecoder }).VideoDecoder;
  if (!Decoder) {
    return {
      decodeFrame: () => Promise.reject(new Error('export: VideoDecoder is not available in this browser')),
      flush: () => Promise.resolve(),
      close: () => undefined,
    };
  }

  /** Pending resolvers, keyed by the timestamp the frame was submitted with. */
  const pending = new Map<number, (image: RgbaImage | null) => void>();
  let fatalError: Error | null = null;

  const decoder = new Decoder({
    output: (frame) => {
      const timestamp = frame.timestamp;
      const resolve = pending.get(timestamp);
      pending.delete(timestamp);

      const width = frame.displayWidth;
      const height = frame.displayHeight;
      const buffer = new Uint8ClampedArray(width * height * 4);
      try {
        /**
         * `copyTo` with an explicit `RGBA` format produces a tightly packed buffer. Without the
         * format argument the copy follows the frame's native layout, whose stride may be padded —
         * comparing that against a rendered frame would compare rows at different offsets and
         * report a large error on a correct encode.
         */
        frame.copyTo(buffer, { format: 'RGBA' });
        resolve?.({ width, height, data: buffer });
      } catch {
        resolve?.(null);
      } finally {
        frame.close();
      }
    },
    error: (error) => {
      fatalError = error instanceof Error ? error : new Error(String(error));
      for (const resolve of pending.values()) resolve(null);
      pending.clear();
    },
  });

  /**
   * `description` is the container's configuration record (R7.3): H.264 in MP4 is stored as
   * length-prefixed NAL units, and a decoder cannot read those without the `avcC` that says how
   * long the prefixes are. It is read back from the produced file, as a player would.
   */
  decoder.configure({
    codec: config.codec,
    codedWidth: config.width,
    codedHeight: config.height,
    ...(config.description ? { description: config.description as unknown as AllowSharedBufferSource } : {}),
  });

  return {
    decodeFrame(chunk, index) {
      if (fatalError) return Promise.reject(fatalError);

      /**
       * Timestamps are the frame index in microseconds. They only need to be unique and stable for
       * the duration of one decode run; the container's own timestamps were already checked
       * separately, so re-deriving them here avoids coupling this to the muxer.
       */
      const timestamp = index * 1000;
      const promise = new Promise<RgbaImage | null>((resolve) => {
        pending.set(timestamp, resolve);
      });

      try {
        decoder.decode(
          new EncodedVideoChunk({
            type: chunk.isKey ? 'key' : 'delta',
            timestamp,
            data: chunk.data as unknown as BufferSource,
          }),
        );
      } catch (error) {
        pending.delete(timestamp);
        throw error;
      }
      return promise;
    },

    async flush() {
      await decoder.flush();
      // Anything still pending produced no output; fail it rather than hanging.
      for (const resolve of pending.values()) resolve(null);
      pending.clear();
    },

    close() {
      for (const resolve of pending.values()) resolve(null);
      pending.clear();
      try {
        decoder.close();
      } catch {
        /* already closed */
      }
    },
  };
}

/**
 * Rasterise an RGBA image into an `ImageBitmap`-free `VideoFrame` for encoding.
 *
 * Lives here rather than in `encoders.ts` because constructing a `VideoFrame` from a raw buffer is a
 * platform call. Exported so the browser pipeline can share one conversion path with the tests.
 */
export function rgbaToImageData(image: RgbaImage): ImageData {
  return new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
}
