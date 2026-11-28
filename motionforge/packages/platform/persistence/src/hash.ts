/**
 * Content hashing, in one place.
 *
 * SHA-256 through `crypto.subtle`, which is present in Node 20, every modern
 * browser, and every worker. No fallback to a hand-written SHA-256: a hash that
 * silently degrades to something weaker would make "corruption detected" a
 * property of the environment rather than of the data, and the whole point of
 * recording a hash is that a different machine agrees about it.
 *
 * `crypto.subtle` needs a secure context in browsers. When it is missing (an
 * `http://` origin that is not localhost), `hashHex` throws rather than returning
 * a weaker digest, and callers degrade explicitly: the journal then stores an
 * empty hash and reports "unverified" instead of pretending it verified.
 */

const encoder = new TextEncoder();

export const isHashAvailable = (): boolean =>
  typeof globalThis.crypto?.subtle?.digest === 'function';

const toHex = (buffer: ArrayBuffer): string =>
  [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(bytes: Uint8Array | string): Promise<string> {
  const data = typeof bytes === 'string' ? encoder.encode(bytes) : bytes;
  if (!isHashAvailable()) throw new Error('SHA-256 is unavailable: crypto.subtle needs a secure context.');
  // `digest` wants a BufferSource; a copy keeps a typed-array view from being
  // reinterpreted by the platform.
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data.slice());
  return toHex(digest);
}

/**
 * SHA-256 of bytes, or `''` when the platform cannot hash.
 *
 * Used where "unverified" is an acceptable, reported outcome (journal entries on
 * an insecure origin) and not where a digest is a correctness requirement
 * (package checksums), which call the throwing version.
 */
export async function sha256HexOrEmpty(bytes: Uint8Array | string): Promise<string> {
  if (!isHashAvailable()) return '';
  try {
    return await sha256Hex(bytes);
  } catch {
    return '';
  }
}
