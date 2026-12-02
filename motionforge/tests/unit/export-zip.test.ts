/**
 * R7.4 — the STORE ZIP writer and reader: structure, CRC-32 per entry, ZIP64 when (and only when)
 * required, and agreement with the two unzip implementations every CI runner has (Info-ZIP's
 * `unzip -t` and Python's `zipfile`).
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ZipWriter, buildZip, crc32, readZip, zipSourceFromBlob, zipSourceFromBytes } from '@mf/export';

const text = (s: string) => new TextEncoder().encode(s);
const u32 = (bytes: Uint8Array, at: number) => new DataView(bytes.buffer, bytes.byteOffset).getUint32(at, true);
const u16 = (bytes: Uint8Array, at: number) => new DataView(bytes.buffer, bytes.byteOffset).getUint16(at, true);

function frames(count: number, size = 300): { name: string; data: Uint8Array }[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `sequence-comp-1-${String(i).padStart(4, '0')}.png`,
    data: Uint8Array.from({ length: size + (i % 7) }, (_, j) => (i * 31 + j * 7) & 0xff),
  }));
}

function onDisk(bytes: Uint8Array): string {
  const path = join(mkdtempSync(join(tmpdir(), 'mf-zip-')), 'archive.zip');
  writeFileSync(path, bytes);
  return path;
}

describe('crc32', () => {
  it('matches the standard check value and continues across chunks', () => {
    expect(crc32(text('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
    expect(crc32(text('56789'), crc32(text('1234')))).toBe(0xcbf43926);
  });
});

describe('ZipWriter', () => {
  it('writes a stored entry whose local header carries the real size and CRC, then the bytes verbatim', async () => {
    const data = text('hello, zip');
    const zip = await buildZip([{ name: 'a.txt', data }], { modified: new Date(Date.UTC(2026, 10, 30, 12, 34, 56)) });
    expect(u32(zip, 0)).toBe(0x04034b50);
    expect(u16(zip, 6)).toBe(0x0800); // UTF-8 names, no data descriptor
    expect(u16(zip, 8)).toBe(0); // stored
    expect(u16(zip, 10)).toBe((12 << 11) | (34 << 5) | 28);
    expect(u16(zip, 12)).toBe(((2026 - 1980) << 9) | (11 << 5) | 30);
    expect(u32(zip, 14)).toBe(crc32(data));
    expect(u32(zip, 18)).toBe(data.length);
    expect(u32(zip, 22)).toBe(data.length);
    expect(new TextDecoder().decode(zip.subarray(30, 35))).toBe('a.txt');
    expect(Array.from(zip.subarray(35, 35 + data.length))).toEqual(Array.from(data));
    // End record: one entry, directory right after the data.
    const end = zip.length - 22;
    expect(u32(zip, end)).toBe(0x06054b50);
    expect(u16(zip, end + 10)).toBe(1);
    expect(u32(zip, end + 16)).toBe(35 + data.length);
  });

  it('round-trips through readZip with every CRC checked, from bytes and from a Blob', async () => {
    const input = frames(40);
    const zip = await buildZip(input);
    for (const source of [zipSourceFromBytes(zip), zipSourceFromBlob(new Blob([zip]))]) {
      const read = await readZip(source);
      expect(read.ok, read.error ?? '').toBe(true);
      expect(read.zip64).toBe(false);
      expect(read.entries.map((e) => e.name)).toEqual(input.map((f) => f.name));
      for (const [i, entry] of read.entries.entries()) {
        expect(entry.crc).toBe(crc32(input[i]!.data));
        expect(Array.from(zip.subarray(entry.dataOffset, entry.dataOffset + entry.size))).toEqual(Array.from(input[i]!.data));
      }
    }
  });

  it('hands every entry to the sink as it is added and keeps nothing but the directory', async () => {
    const chunks: number[] = [];
    const writer = new ZipWriter({ sink: (chunk) => { chunks.push(chunk.length); } });
    await writer.addFile('one.png', new Uint8Array(1000));
    expect(chunks).toEqual([30 + 7, 1000]);
    expect(writer.bytesWritten).toBe(1037);
    await writer.addFile('two.png', new Uint8Array(10));
    expect(writer.entryCount).toBe(2);
    expect(await writer.finish()).toBe(writer.bytesWritten);
  });

  it('awaits an asynchronous sink, so a slow disk applies back-pressure', async () => {
    const order: string[] = [];
    const writer = new ZipWriter({
      sink: async (chunk) => {
        await new Promise((resolve) => setTimeout(resolve, 2));
        order.push(`wrote ${String(chunk.length)}`);
      },
    });
    await writer.addFile('x', new Uint8Array(5));
    order.push('added');
    expect(order).toEqual(['wrote 31', 'wrote 5', 'added']);
  });

  it('refuses duplicate names, unsafe paths, and entries after finish', async () => {
    const writer = new ZipWriter({ sink: () => undefined });
    await writer.addFile('a.png', new Uint8Array(1));
    await expect(writer.addFile('a.png', new Uint8Array(1))).rejects.toThrow(/already has an entry named "a.png"/);
    await expect(writer.addFile('../evil.png', new Uint8Array(1))).rejects.toThrow(/not a safe relative path/);
    await expect(writer.addFile('/abs.png', new Uint8Array(1))).rejects.toThrow(/not a safe relative path/);
    await writer.finish();
    await expect(writer.addFile('b.png', new Uint8Array(1))).rejects.toThrow(/after finish/);
  });

  it('writes ZIP64 records only past the threshold, and reads them back', async () => {
    const input = frames(6, 40);
    const plain = await buildZip(input);
    expect(Array.from(plain).some((_, i) => i + 4 <= plain.length && u32(plain, i) === 0x06064b50)).toBe(false);
    const wide = await buildZip(input, { zip64LimitForTests: 100 });
    const end = wide.length - 22;
    expect(u16(wide, end + 10)).toBe(0xffff);
    expect(u32(wide, end + 16)).toBe(0xffffffff);
    expect(u32(wide, end - 20)).toBe(0x07064b50);
    const read = await readZip(zipSourceFromBytes(wide));
    expect(read.ok, read.error ?? '').toBe(true);
    expect(read.zip64).toBe(true);
    expect(read.entries.map((e) => e.name)).toEqual(input.map((f) => f.name));
    // Entries past the threshold carry their offset in the ZIP64 extra field.
    expect(read.entries.filter((e) => e.localHeaderOffset >= 100).length).toBeGreaterThan(0);
    for (const [i, entry] of read.entries.entries()) expect(entry.crc).toBe(crc32(input[i]!.data));
    // Raw central directory: entries past the threshold saturate the 32-bit offset and carry it in
    // a ZIP64 extended-information field (id 0x0001); entries before it do not.
    const centralStart = Number(new DataView(wide.buffer).getBigUint64(wide.length - 22 - 20 - 56 + 48, true));
    let at = centralStart;
    for (const entry of read.entries) {
      expect(u32(wide, at)).toBe(0x02014b50);
      const nameLength = u16(wide, at + 28);
      const extraLength = u16(wide, at + 30);
      if (entry.localHeaderOffset >= 100) {
        expect(u32(wide, at + 42)).toBe(0xffffffff);
        expect(extraLength).toBe(12);
        expect(u16(wide, at + 46 + nameLength)).toBe(0x0001);
      } else {
        expect(u32(wide, at + 42)).toBe(entry.localHeaderOffset);
        expect(extraLength).toBe(0);
      }
      at += 46 + nameLength + extraLength;
    }
  });
});

describe('readZip refuses damaged archives', () => {
  it('a flipped data byte fails its CRC, naming the entry', async () => {
    const zip = await buildZip(frames(3));
    const read0 = await readZip(zipSourceFromBytes(zip));
    const damaged = zip.slice();
    damaged[read0.entries[1]!.dataOffset + 5]! ^= 0xff;
    const read = await readZip(zipSourceFromBytes(damaged));
    expect(read.ok).toBe(false);
    expect(read.error).toMatch(/"sequence-comp-1-0001.png": CRC-32 is [0-9a-f]{8}, the archive says [0-9a-f]{8}/);
    // A structure-only read does not look at the data.
    expect((await readZip(zipSourceFromBytes(damaged), { checkData: false })).ok).toBe(true);
  });

  it('a local header that names a different file is caught', async () => {
    const zip = await buildZip(frames(2));
    const damaged = zip.slice();
    damaged[30] = 'X'.charCodeAt(0);
    const read = await readZip(zipSourceFromBytes(damaged));
    expect(read.ok).toBe(false);
    expect(read.error).toBe('"sequence-comp-1-0000.png": the local header names a different file');
  });

  it('a truncated archive has no end record', async () => {
    const zip = await buildZip(frames(3));
    const read = await readZip(zipSourceFromBytes(zip.subarray(0, zip.length - 10)));
    expect(read.ok).toBe(false);
    expect(read.error).toMatch(/no end-of-central-directory record/);
  });

  it('a local header that disagrees with the directory is caught', async () => {
    const zip = await buildZip(frames(2));
    const damaged = zip.slice();
    new DataView(damaged.buffer).setUint32(18 + 4, 1, true); // first entry's local uncompressed size
    const read = await readZip(zipSourceFromBytes(damaged));
    expect(read.ok).toBe(false);
    expect(read.error).toMatch(/local header disagrees with the central directory/);
  });
});

describe('external unzip tools accept the archive', () => {
  it('Info-ZIP `unzip -t` and Python `zipfile.testzip` both pass every entry, plain and ZIP64', async () => {
    for (const options of [{}, { zip64LimitForTests: 1000 }]) {
      const input = frames(25, 500);
      const path = onDisk(await buildZip(input, options));
      const unzip = execFileSync('unzip', ['-t', path], { encoding: 'utf8' });
      expect(unzip).toContain('No errors detected in compressed data');
      expect(unzip.match(/OK$/gm)?.length).toBe(25);
      const python = execFileSync('python3', ['-c', 'import sys, zipfile\nz = zipfile.ZipFile(sys.argv[1])\nprint(z.testzip(), len(z.namelist()), z.namelist()[0])', path], { encoding: 'utf8' });
      expect(python.trim()).toBe(`None 25 ${input[0]!.name}`);
    }
  });
});
