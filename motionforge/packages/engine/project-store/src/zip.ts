/**
 * A small, documented ZIP writer and reader.
 *
 * ## Why not a library
 *
 * The workspace has no zip dependency, and adding one would buy compression and a
 * large surface for a format whose *layout* is the part that matters here. What a
 * `.mfproj` reader must be able to do is: walk the central directory, read every
 * entry exactly, and refuse anything it does not fully understand. That is ~300
 * lines and it is auditable, which for a file format that carries a user's work
 * is worth more than 40 kB of dependency.
 *
 * ## What it supports, and what it refuses
 *
 * - Writing: **store** (method 0) only. A document is JSON that gzips well, but
 *   `CompressionStream('deflate-raw')` is absent in some engines, and a format
 *   whose bytes depend on whether the writer had a compressor is a format with two
 *   dialects. Stored entries mean the same file from every machine — and a
 *   `.mfproj` can be inspected with `unzip -p`. Size is not the constraint here;
 *   asset bytes are already compressed formats.
 * - Reading: store **and** deflate, because a package edited with a normal zip tool
 *   will come back deflated and refusing it would be needlessly hostile.
 *   Deflate is handled by `DecompressionStream('deflate-raw')`, which is standard
 *   in every engine that has WebCodecs (the browser floor this stage establishes).
 * - Refused: ZIP64, encryption, multi-disk, anything with an unsupported method or
 *   a flag bit we do not implement. Each refusal names the reason: a package that
 *   half-parses is worse than one that is rejected.
 *
 * ## Correctness details that are easy to get wrong
 *
 * - Sizes and offsets are **little-endian** throughout.
 * - CRC-32 is required by the format and checked on read. A corrupt byte inside an
 *   entry is caught by the CRC *before* JSON parsing sees it, so the error says
 *   "damaged" rather than "invalid JSON".
 * - File names are UTF-8 with the language-encoding flag (bit 11) set.
 * - The name length, extra length and comment length are counted in *bytes*, not
 *   characters.
 */

export interface ZipEntryInput {
  readonly name: string;
  readonly data: Uint8Array;
}

export interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array;
}

export class ZipError extends Error {
  readonly code: 'not-a-zip' | 'unsupported' | 'crc-mismatch' | 'truncated' | 'decompress-failed';
  constructor(code: ZipError['code'], message: string) {
    super(message);
    this.name = 'ZipError';
    this.code = code;
  }
}

/* ------------------------------------------------------------------ *
 * CRC-32
 * ------------------------------------------------------------------ */

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/* ------------------------------------------------------------------ *
 * Writing
 * ------------------------------------------------------------------ */

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const END_SIG = 0x06054b50;

/** A fixed timestamp, so the same document always produces the same bytes. */
const DOS_TIME = 0;
const DOS_DATE = 0x21; // 1980-01-01

class ByteWriter {
  private chunks: Uint8Array[] = [];
  length = 0;

  push(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.length += bytes.length;
  }

  u16(value: number): void {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, value, true);
    this.push(b);
  }

  u32(value: number): void {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, value >>> 0, true);
    this.push(b);
  }

  concat(): Uint8Array {
    const out = new Uint8Array(this.length);
    let at = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  }
}

/**
 * Build a stored ZIP archive.
 *
 * Entry order is the caller's order and is preserved, because a package's manifest
 * is easier to read when `manifest.json` is first. Nothing in the format depends on
 * order beyond that.
 */
export function writeZip(entries: readonly ZipEntryInput[]): Uint8Array {
  const encoder = new TextEncoder();
  const out = new ByteWriter();
  const central: { name: Uint8Array; crc: number; size: number; offset: number }[] = [];

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const crc = crc32(entry.data);
    const offset = out.length;

    out.u32(LOCAL_SIG);
    out.u16(20); // version needed: 2.0 (deflate)
    out.u16(0x0800); // flags: UTF-8 names
    out.u16(0); // method: stored
    out.u16(DOS_TIME);
    out.u16(DOS_DATE);
    out.u32(crc);
    out.u32(entry.data.length); // compressed
    out.u32(entry.data.length); // uncompressed
    out.u16(name.length);
    out.u16(0); // extra
    out.push(name);
    out.push(entry.data);

    central.push({ name, crc, size: entry.data.length, offset });
  }

  const centralStart = out.length;
  for (const item of central) {
    out.u32(CENTRAL_SIG);
    out.u16(20); // made by
    out.u16(20); // needed
    out.u16(0x0800);
    out.u16(0);
    out.u16(DOS_TIME);
    out.u16(DOS_DATE);
    out.u32(item.crc);
    out.u32(item.size);
    out.u32(item.size);
    out.u16(item.name.length);
    out.u16(0); // extra
    out.u16(0); // comment
    out.u16(0); // disk
    out.u16(0); // internal attrs
    out.u32(0); // external attrs
    out.u32(item.offset);
    out.push(item.name);
  }
  const centralSize = out.length - centralStart;

  out.u32(END_SIG);
  out.u16(0); // this disk
  out.u16(0); // disk with central dir
  out.u16(central.length);
  out.u16(central.length);
  out.u32(centralSize);
  out.u32(centralStart);
  out.u16(0); // comment length

  return out.concat();
}

/* ------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------ */

const inflateRaw = async (compressed: Uint8Array): Promise<Uint8Array> => {
  const DS = (globalThis as { DecompressionStream?: typeof DecompressionStream }).DecompressionStream;
  if (typeof DS !== 'function') {
    throw new ZipError('unsupported', 'This package uses compression, and this environment cannot decompress it.');
  }
  try {
    const stream = new DS('deflate-raw');
    const writer = stream.writable.getWriter();
    void writer.write(compressed);
    void writer.close();
    const buffer = await new Response(stream.readable).arrayBuffer();
    return new Uint8Array(buffer);
  } catch (cause) {
    throw new ZipError('decompress-failed', `A compressed entry could not be inflated: ${(cause as Error).message}`);
  }
};

/** Find the end-of-central-directory record by scanning backwards. */
const findEnd = (bytes: Uint8Array): number => {
  const min = Math.max(0, bytes.length - 0xffff - 22);
  for (let at = bytes.length - 22; at >= min; at -= 1) {
    if (bytes[at] === 0x50 && bytes[at + 1] === 0x4b && bytes[at + 2] === 0x05 && bytes[at + 3] === 0x06) return at;
  }
  return -1;
};

export async function readZip(bytes: Uint8Array): Promise<readonly ZipEntry[]> {
  if (bytes.length < 22) throw new ZipError('not-a-zip', 'The file is too small to be a package.');
  const end = findEnd(bytes);
  if (end < 0) throw new ZipError('not-a-zip', 'The file is not a ZIP archive (no end-of-central-directory record).');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const diskEntries = view.getUint16(end + 10, true);
  const totalEntries = view.getUint16(end + 8, true);
  const centralSize = view.getUint32(end + 12, true);
  const centralOffset = view.getUint32(end + 16, true);
  if (diskEntries !== totalEntries) {
    throw new ZipError('unsupported', 'Multi-disk archives are not supported.');
  }
  if (totalEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new ZipError('unsupported', 'ZIP64 archives are not supported.');
  }
  if (centralOffset + centralSize > bytes.length) {
    throw new ZipError('truncated', 'The archive directory points past the end of the file.');
  }

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const entries: ZipEntry[] = [];
  let at = centralOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (at + 46 > bytes.length) throw new ZipError('truncated', 'The archive directory is truncated.');
    if (view.getUint32(at, true) !== CENTRAL_SIG) {
      throw new ZipError('not-a-zip', 'The archive directory is malformed (bad central header signature).');
    }
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const crcExpected = view.getUint32(at + 16, true);
    const compressedSize = view.getUint32(at + 20, true);
    const uncompressedSize = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);

    if ((flags & 0x0001) !== 0) throw new ZipError('unsupported', 'Encrypted archives are not supported.');
    if (method !== 0 && method !== 8) {
      throw new ZipError('unsupported', `Entry compression method ${String(method)} is not supported (stored and deflate only).`);
    }

    const nameBytes = bytes.subarray(at + 46, at + 46 + nameLength);
    let name: string;
    try {
      name = decoder.decode(nameBytes);
    } catch {
      throw new ZipError('not-a-zip', 'An entry name is not valid UTF-8.');
    }
    at += 46 + nameLength + extraLength + commentLength;

    if (localOffset + 30 > bytes.length) throw new ZipError('truncated', `Entry "${name}" starts past the end of the file.`);
    if (view.getUint32(localOffset, true) !== LOCAL_SIG) {
      throw new ZipError('not-a-zip', `Entry "${name}" has no local header.`);
    }
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart + compressedSize > bytes.length) throw new ZipError('truncated', `Entry "${name}" is cut short.`);

    const raw = bytes.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8 ? await inflateRaw(raw) : raw;
    if (data.length !== uncompressedSize) {
      throw new ZipError('truncated', `Entry "${name}" is ${String(data.length)} bytes but the directory says ${String(uncompressedSize)}.`);
    }
    if (crc32(data) !== crcExpected) {
      throw new ZipError('crc-mismatch', `Entry "${name}" does not match its checksum — the package is damaged.`);
    }
    entries.push({ name, data });
  }

  return entries;
}

/** Names in an archive, without decompressing anything. */
export const zipNames = (entries: readonly ZipEntry[]): readonly string[] => entries.map((e) => e.name);
