/**
 * Content keys for pixel buffers (R2.4, BUG-03).
 *
 * Two consumers need to know whether an image's pixels changed: the frame signature (the preview
 * skips a frame whose signature matches the last one) and the GPU texture cache (which re-uploads
 * only when `assetId:contentHash` changes). Before R2 the first ignored pixels entirely and the
 * second sampled one byte in 32 — the red byte of every 8th pixel — so a graph edit that changed
 * any other byte showed a stale picture.
 *
 * The rule now:
 *
 * 1. **A producer revision wins.** Whoever made the buffer (graph evaluation, an image decode) can
 *    say what it is — `graph:<id>@<plan signature>` — and nothing reads the pixels at all.
 * 2. **Otherwise every byte is hashed, once per buffer.** Published pixel buffers are immutable (a
 *    producer makes a new buffer for new content; nothing writes into one after publishing), so the
 *    key is memoised against the buffer object. A 1920×1080 frame is hashed once, not once per
 *    scrubbed frame.
 *
 * The hash is two independent 32-bit lanes over 32-bit words (FNV-1a and a Murmur3-style mix),
 * 64 bits in all. It is a cache key, not an integrity check: the authoritative checksum of an
 * imported file lives in the asset manifest.
 */

const memo = new WeakMap<Uint8ClampedArray | Uint8Array, string>();

/** Revision-or-hash key for a pixel buffer. */
export function pixelContentKey(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  revision?: string,
): string {
  if (revision !== undefined) return `r:${revision}`;
  const cached = memo.get(data);
  if (cached !== undefined) return cached;
  const key = `h:${hashBytes(data)}:${String(width)}x${String(height)}`;
  memo.set(data, key);
  return key;
}

/**
 * 64-bit key of a string (R5, BUG-13): the same two lanes as `hashBytes`, over UTF-16 code units.
 *
 * The frame signature used one 32-bit FNV lane. Two different frames sharing a signature is a
 * stale preview — the preview and the worker both skip a frame whose signature matches the last —
 * and a pair is cheap to find: a birthday search over one solid's position found (128, 489) and
 * (307, 4) colliding at frame 0 after ~300 000 candidates (see `frame-signature.test.ts`).
 */
export function hashString64(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9747b28c;
  for (let i = 0; i < s.length; i += 1) {
    const w = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ w, 0x01000193);
    let k = Math.imul(w, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, 0x1b873593);
    h2 ^= k;
    h2 = (h2 << 13) | (h2 >>> 19);
    h2 = (Math.imul(h2, 5) + 0xe6546b64) | 0;
  }
  h2 ^= s.length;
  h2 ^= h2 >>> 16;
  h2 = Math.imul(h2, 0x85ebca6b);
  h2 ^= h2 >>> 13;
  h2 = Math.imul(h2, 0xc2b2ae35);
  h2 ^= h2 >>> 16;
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

/**
 * 64-bit key of the first `count` values of a float array (R5, BUG-32): particle instance arrays
 * and text contours. Not memoised — these arrays are rebuilt every frame — but a single pass over
 * the bytes, so a 20 000-particle emitter costs a few hundred microseconds.
 */
export function hashFloats(values: Float32Array | Float64Array | Int32Array, count = values.length): string {
  const n = Math.max(0, Math.min(count, values.length));
  return hashBytes(new Uint8Array(values.buffer, values.byteOffset, n * values.BYTES_PER_ELEMENT));
}

function hashBytes(data: Uint8ClampedArray | Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9747b28c;
  const words = data.byteOffset % 4 === 0 ? Math.floor(data.byteLength / 4) : 0;
  const view = words > 0 ? new Uint32Array(data.buffer, data.byteOffset, words) : null;
  const mix = (w: number): void => {
    h1 = Math.imul(h1 ^ w, 0x01000193);
    let k = Math.imul(w, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, 0x1b873593);
    h2 ^= k;
    h2 = (h2 << 13) | (h2 >>> 19);
    h2 = (Math.imul(h2, 5) + 0xe6546b64) | 0;
  };
  if (view) for (let i = 0; i < words; i += 1) mix(view[i]!);
  for (let i = words * 4; i < data.length; i += 1) mix(data[i]!);
  mix(data.length);
  // Murmur3 finaliser on lane 2 so nearby inputs spread across all bits.
  h2 ^= h2 >>> 16;
  h2 = Math.imul(h2, 0x85ebca6b);
  h2 ^= h2 >>> 13;
  h2 = Math.imul(h2, 0xc2b2ae35);
  h2 ^= h2 >>> 16;
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}
