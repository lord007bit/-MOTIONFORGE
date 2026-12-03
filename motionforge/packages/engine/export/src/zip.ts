/**
 * ZIP writer and reader for image-sequence exports (R7.4, decision C4: in-house, STORE only).
 *
 * ## Why STORE and not DEFLATE
 *
 * The entries are PNG (already DEFLATE-compressed) or JPEG. Compressing them again saves a few
 * per cent and costs a compressor in the bundle plus CPU per frame. STORE needs nothing but CRC-32,
 * which is ~20 lines, so the archive format is the whole of this file.
 *
 * ## Streaming
 *
 * Every entry's bytes are complete before it is added (a PNG is encoded whole), so its size and
 * CRC are known up front and the local header is written with real values — no data descriptors,
 * which some unzip tools handle badly. Each `addFile` hands the header and the data to the sink at
 * once and keeps only a ~50-byte record for the central directory, so a 1 800-frame sequence holds
 * one frame in memory, not 1 800 (R7.6).
 *
 * ## ZIP64
 *
 * Written only when required (C4): when an entry's local header starts past 4 GiB − 1, when the
 * central directory does, or when there are more than 65 534 entries. A single entry of 4 GiB or
 * more is refused — no frame comes close, and supporting it would need ZIP64 local headers too.
 * `zip64LimitForTests` moves the 4 GiB threshold so the ZIP64 records can be tested with kilobytes.
 */

// ---- CRC-32 (IEEE 802.3, reflected, polynomial 0xEDB88320) ------------------------------------

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 of `bytes`, continuing from `previous` (the CRC of the bytes before them). */
export function crc32(bytes: Uint8Array, previous = 0): number {
  let crc = (previous ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// ---- writer ------------------------------------------------------------------------------------

/** Where archive bytes go. May be asynchronous (a file stream); the writer awaits each write. */
export type ZipSink = (chunk: Uint8Array) => void | Promise<void>;

export interface ZipWriterOptions {
  readonly sink: ZipSink;
  /** Modification time stamped on every entry. Fixed per archive so equal input gives equal bytes. */
  readonly modified?: Date;
  /** Test hook: the offset/count threshold above which ZIP64 records are written. */
  readonly zip64LimitForTests?: number;
}

interface CentralRecord {
  readonly name: Uint8Array;
  readonly crc: number;
  readonly size: number;
  readonly offset: number;
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const SIG_END64 = 0x06064b50;
const SIG_LOCATOR64 = 0x07064b50;
const FLAG_UTF8 = 0x0800;
const VERSION_STORE = 10;
const VERSION_ZIP64 = 45;
const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()));
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

/** A UTF-8 file name, refused if it could escape the extraction directory. */
function entryName(name: string): Uint8Array {
  if (name.length === 0) throw new Error('ZIP: an entry needs a name');
  if (name.startsWith('/') || name.includes('\\') || name.split('/').includes('..')) {
    throw new Error(`ZIP: the entry name "${name}" is not a safe relative path`);
  }
  const bytes = new TextEncoder().encode(name);
  if (bytes.length > MAX16) throw new Error('ZIP: an entry name is longer than 65 535 bytes');
  return bytes;
}

export class ZipWriter {
  private readonly sink: ZipSink;
  private readonly stamp: { time: number; date: number };
  private readonly limit: number;
  private readonly records: CentralRecord[] = [];
  private readonly names = new Set<string>();
  private offset = 0;
  private finished = false;

  constructor(options: ZipWriterOptions) {
    this.sink = options.sink;
    this.stamp = dosDateTime(options.modified ?? new Date(Date.UTC(1980, 0, 1)));
    this.limit = options.zip64LimitForTests ?? MAX32;
  }

  /** Bytes handed to the sink so far. */
  get bytesWritten(): number {
    return this.offset;
  }

  get entryCount(): number {
    return this.records.length;
  }

  /** Write one stored entry: local header, then the bytes, both straight to the sink. */
  async addFile(name: string, data: Uint8Array): Promise<{ crc: number; offset: number }> {
    if (this.finished) throw new Error('ZIP: an entry was added after finish()');
    if (this.names.has(name)) throw new Error(`ZIP: the archive already has an entry named "${name}"`);
    if (data.length >= MAX32) throw new Error(`ZIP: "${name}" is 4 GiB or larger, which this writer does not store`);
    const encoded = entryName(name);
    const crc = crc32(data);
    const offset = this.offset;
    const header = new Uint8Array(30 + encoded.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, SIG_LOCAL, true);
    view.setUint16(4, VERSION_STORE, true);
    view.setUint16(6, FLAG_UTF8, true);
    view.setUint16(8, 0, true); // method: stored
    view.setUint16(10, this.stamp.time, true);
    view.setUint16(12, this.stamp.date, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, encoded.length, true);
    view.setUint16(28, 0, true);
    header.set(encoded, 30);
    this.names.add(name);
    this.records.push({ name: encoded, crc, size: data.length, offset });
    await this.write(header);
    await this.write(data);
    return { crc, offset };
  }

  /** Write the central directory and end records. Returns the archive's total length. */
  async finish(): Promise<number> {
    if (this.finished) throw new Error('ZIP: finish() called twice');
    this.finished = true;
    const centralStart = this.offset;
    for (const record of this.records) {
      const needs64 = record.offset >= this.limit;
      const extra = needs64 ? 12 : 0;
      const entry = new Uint8Array(46 + record.name.length + extra);
      const view = new DataView(entry.buffer);
      view.setUint32(0, SIG_CENTRAL, true);
      view.setUint16(4, (3 << 8) | (needs64 ? VERSION_ZIP64 : VERSION_STORE), true); // made by: Unix
      view.setUint16(6, needs64 ? VERSION_ZIP64 : VERSION_STORE, true);
      view.setUint16(8, FLAG_UTF8, true);
      view.setUint16(10, 0, true);
      view.setUint16(12, this.stamp.time, true);
      view.setUint16(14, this.stamp.date, true);
      view.setUint32(16, record.crc, true);
      view.setUint32(20, record.size, true);
      view.setUint32(24, record.size, true);
      view.setUint16(28, record.name.length, true);
      view.setUint16(30, extra, true);
      view.setUint16(32, 0, true); // comment
      view.setUint16(34, 0, true); // disk
      view.setUint16(36, 0, true); // internal attributes
      view.setUint32(38, (0o100644 << 16) >>> 0, true); // external: regular file, rw-r--r--
      view.setUint32(42, needs64 ? MAX32 : record.offset, true);
      entry.set(record.name, 46);
      if (needs64) {
        const at = 46 + record.name.length;
        view.setUint16(at, 0x0001, true);
        view.setUint16(at + 2, 8, true);
        view.setBigUint64(at + 4, BigInt(record.offset), true);
      }
      await this.write(entry);
    }
    const centralSize = this.offset - centralStart;
    const count = this.records.length;
    const needs64 = centralStart >= this.limit || this.offset >= this.limit || count >= Math.min(MAX16, this.limit);

    if (needs64) {
      const end64Offset = this.offset;
      const end64 = new Uint8Array(56);
      const v = new DataView(end64.buffer);
      v.setUint32(0, SIG_END64, true);
      v.setBigUint64(4, 44n, true);
      v.setUint16(12, (3 << 8) | VERSION_ZIP64, true);
      v.setUint16(14, VERSION_ZIP64, true);
      v.setUint32(16, 0, true);
      v.setUint32(20, 0, true);
      v.setBigUint64(24, BigInt(count), true);
      v.setBigUint64(32, BigInt(count), true);
      v.setBigUint64(40, BigInt(centralSize), true);
      v.setBigUint64(48, BigInt(centralStart), true);
      await this.write(end64);
      const locator = new Uint8Array(20);
      const l = new DataView(locator.buffer);
      l.setUint32(0, SIG_LOCATOR64, true);
      l.setUint32(4, 0, true);
      l.setBigUint64(8, BigInt(end64Offset), true);
      l.setUint32(16, 1, true);
      await this.write(locator);
    }

    const end = new Uint8Array(22);
    const e = new DataView(end.buffer);
    e.setUint32(0, SIG_END, true);
    e.setUint16(8, needs64 ? MAX16 : count, true);
    e.setUint16(10, needs64 ? MAX16 : count, true);
    e.setUint32(12, needs64 ? MAX32 : centralSize, true);
    e.setUint32(16, needs64 ? MAX32 : centralStart, true);
    await this.write(end);
    return this.offset;
  }

  private async write(bytes: Uint8Array): Promise<void> {
    this.offset += bytes.length;
    await this.sink(bytes);
  }
}

/** A ZIP built in memory — for tests and small archives. */
export async function buildZip(entries: readonly { name: string; data: Uint8Array }[], options: Omit<ZipWriterOptions, 'sink'> = {}): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const writer = new ZipWriter({ ...options, sink: (chunk) => { chunks.push(chunk); } });
  for (const entry of entries) await writer.addFile(entry.name, entry.data);
  const total = await writer.finish();
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

// ---- reader ------------------------------------------------------------------------------------

/**
 * Random access to an archive: a `Uint8Array`, or a `Blob`/`File` read in slices so a
 * multi-gigabyte archive on disk is checked one entry at a time.
 */
export interface ZipSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export function zipSourceFromBytes(bytes: Uint8Array): ZipSource {
  return {
    size: bytes.length,
    read: (offset, length) => {
      if (offset < 0 || offset + length > bytes.length) return Promise.reject(new Error('ZIP: read past the end of the archive'));
      return Promise.resolve(bytes.subarray(offset, offset + length));
    },
  };
}

export function zipSourceFromBlob(blob: { readonly size: number; slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> } }): ZipSource {
  return {
    size: blob.size,
    read: async (offset, length) => {
      if (offset < 0 || offset + length > blob.size) throw new Error('ZIP: read past the end of the archive');
      return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
    },
  };
}

export interface ZipEntry {
  readonly name: string;
  readonly crc: number;
  readonly size: number;
  readonly method: number;
  readonly localHeaderOffset: number;
  readonly dataOffset: number;
}

export interface ZipReadResult {
  readonly ok: boolean;
  readonly error: string | null;
  readonly entries: readonly ZipEntry[];
  readonly zip64: boolean;
}

/**
 * Read the central directory and check every entry against its local header and its CRC.
 *
 * `checkData: false` reads the directory and headers only — for a quick structural look at an
 * archive whose data has already been CRC-checked as it was written.
 */
export async function readZip(source: ZipSource, options: { readonly checkData?: boolean } = {}): Promise<ZipReadResult> {
  const checkData = options.checkData ?? true;
  const entries: ZipEntry[] = [];
  let zip64 = false;
  try {
    if (source.size < 22) throw new Error('the file is too short to be a ZIP archive');
    const tailLength = Math.min(source.size, 22 + MAX16);
    const tail = await source.read(source.size - tailLength, tailLength);
    const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
    let endAt = -1;
    for (let i = tail.length - 22; i >= 0; i -= 1) {
      if (tailView.getUint32(i, true) === SIG_END && i + 22 + tailView.getUint16(i + 20, true) === tail.length) { endAt = i; break; }
    }
    if (endAt < 0) throw new Error('no end-of-central-directory record, so this is not a ZIP archive (or it is truncated)');
    let count = tailView.getUint16(endAt + 10, true);
    let centralSize = tailView.getUint32(endAt + 12, true);
    let centralStart = tailView.getUint32(endAt + 16, true);
    if (count === MAX16 || centralSize === MAX32 || centralStart === MAX32) {
      zip64 = true;
      const locatorAt = source.size - tailLength + endAt - 20;
      if (locatorAt < 0) throw new Error('the archive declares ZIP64 but has no ZIP64 locator');
      const locator = await source.read(locatorAt, 20);
      const lv = new DataView(locator.buffer, locator.byteOffset, 20);
      if (lv.getUint32(0, true) !== SIG_LOCATOR64) throw new Error('the archive declares ZIP64 but has no ZIP64 locator');
      const end64At = Number(lv.getBigUint64(8, true));
      const end64 = await source.read(end64At, 56);
      const ev = new DataView(end64.buffer, end64.byteOffset, 56);
      if (ev.getUint32(0, true) !== SIG_END64) throw new Error('the ZIP64 locator does not point at a ZIP64 end record');
      count = Number(ev.getBigUint64(32, true));
      centralSize = Number(ev.getBigUint64(40, true));
      centralStart = Number(ev.getBigUint64(48, true));
    }
    if (centralStart + centralSize > source.size) throw new Error('the central directory runs past the end of the file (truncated?)');
    const central = await source.read(centralStart, centralSize);
    const cv = new DataView(central.buffer, central.byteOffset, central.byteLength);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let at = 0;
    for (let i = 0; i < count; i += 1) {
      if (at + 46 > central.length || cv.getUint32(at, true) !== SIG_CENTRAL) throw new Error(`central directory entry ${String(i + 1)} is missing or damaged`);
      const at0 = at;
      const method = cv.getUint16(at + 10, true);
      const crc = cv.getUint32(at + 16, true);
      let size = cv.getUint32(at + 24, true);
      const compressed = cv.getUint32(at + 20, true);
      const nameLength = cv.getUint16(at + 28, true);
      const extraLength = cv.getUint16(at + 30, true);
      const commentLength = cv.getUint16(at + 32, true);
      let localHeaderOffset = cv.getUint32(at + 42, true);
      const name = decoder.decode(central.subarray(at + 46, at + 46 + nameLength));
      // ZIP64 extended information: present fields appear in a fixed order, only when saturated.
      let x = at + 46 + nameLength;
      const extraEnd = x + extraLength;
      while (x + 4 <= extraEnd) {
        const id = cv.getUint16(x, true);
        const length = cv.getUint16(x + 2, true);
        if (id === 0x0001) {
          let f = x + 4;
          if (size === MAX32) { size = Number(cv.getBigUint64(f, true)); f += 8; }
          if (compressed === MAX32) f += 8;
          if (localHeaderOffset === MAX32) { localHeaderOffset = Number(cv.getBigUint64(f, true)); zip64 = true; }
        }
        x += 4 + length;
      }
      at = extraEnd + commentLength;
      if (method !== 0) throw new Error(`"${name}" uses compression method ${String(method)}; this reader checks stored entries only`);
      const local = await source.read(localHeaderOffset, 30);
      const lv = new DataView(local.buffer, local.byteOffset, 30);
      if (lv.getUint32(0, true) !== SIG_LOCAL) throw new Error(`"${name}": no local header at byte ${String(localHeaderOffset)}`);
      if (lv.getUint32(14, true) !== crc || lv.getUint32(22, true) !== size) throw new Error(`"${name}": the local header disagrees with the central directory`);
      const localNameLength = lv.getUint16(26, true);
      const localName = await source.read(localHeaderOffset + 30, localNameLength);
      if (localNameLength !== nameLength || localName.some((byte, k) => byte !== central[at0 + 46 + k])) {
        throw new Error(`"${name}": the local header names a different file`);
      }
      const dataOffset = localHeaderOffset + 30 + localNameLength + lv.getUint16(28, true);
      if (dataOffset + size > source.size) throw new Error(`"${name}" runs past the end of the file (truncated?)`);
      if (checkData) {
        const actual = crc32(await source.read(dataOffset, size));
        if (actual !== crc) throw new Error(`"${name}": CRC-32 is ${actual.toString(16).padStart(8, '0')}, the archive says ${crc.toString(16).padStart(8, '0')}`);
      }
      entries.push({ name, crc, size, method, localHeaderOffset, dataOffset });
    }
    return { ok: true, error: null, entries, zip64 };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), entries, zip64 };
  }
}
