/**
 * `.mfproj` packages: the archive codec and the format on top of it.
 *
 * The import tests are written as a ladder — one test per rung of the documented
 * validation order — because the point of that order is that a failure says which
 * thing is wrong. A single "bad package is rejected" test would pass for a reader
 * that rejects everything.
 */
import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { createProject, addLayer } from '@mf/doc';
import { createIdSource, sequentialIdSource } from '@mf/core';
import {
  buildPackage,
  packageFileName,
  readPackage,
  PACKAGE_FORMAT_VERSION,
  MANIFEST_PATH,
  DOCUMENT_PATH,
  type PackageManifest,
} from '@mf/project-store/package';
import { fontsReferencedBy, pathForFont, planFontEmbedding, type PortableFontRequest } from '@mf/project-store/fonts';
import { crc32, readZip, writeZip, ZipError } from '@mf/project-store/zip';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const makeDocument = () => {
  const ids = createIdSource();
  const doc = createProject({ name: 'Package Test', ids, now: () => new Date('2026-05-06T07:08:09.000Z') });
  return addLayer(doc, { ids, name: 'Solid' });
};

/** A tiny valid PNG-shaped byte string: enough for the manifest, not decodable. */
const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);

const buildWithAssets = async () =>
  buildPackage({
    document: makeDocument(),
    assets: [
      {
        id: 'asset-1',
        mimeType: 'image/png',
        bytes: FAKE_PNG,
        width: 64,
        height: 32,
        colourSpace: 'srgb',
      },
    ],
    now: () => new Date('2026-05-06T07:08:09.000Z'),
  });

/** Rebuild an archive from its entries, so a test can tamper with one file. */
const rebuild = (entries: readonly { name: string; data: Uint8Array }[]): Uint8Array => writeZip(entries);

describe('zip codec', () => {
  it('round-trips stored entries byte for byte', async () => {
    const entries = [
      { name: 'a.txt', data: encoder.encode('hello') },
      { name: 'dir/b.bin', data: new Uint8Array([0, 1, 2, 255]) },
    ];
    const back = await readZip(writeZip(entries));
    expect(back.map((e) => e.name)).toEqual(['a.txt', 'dir/b.bin']);
    expect(decoder.decode(back[0]!.data)).toBe('hello');
    expect([...back[1]!.data]).toEqual([0, 1, 2, 255]);
  });

  it('produces the same bytes for the same input', () => {
    const entries = [{ name: 'a', data: encoder.encode('x') }];
    expect([...writeZip(entries)]).toEqual([...writeZip(entries)]);
  });

  it('computes the standard CRC-32', () => {
    // The canonical check value for "123456789".
    expect(crc32(encoder.encode('123456789'))).toBe(0xcbf43926);
  });

  it('rejects a non-ZIP file', async () => {
    await expect(readZip(encoder.encode('this is not a zip archive at all'))).rejects.toThrow(ZipError);
  });

  it('rejects a truncated archive', async () => {
    const full = writeZip([{ name: 'a', data: encoder.encode('hello world') }]);
    await expect(readZip(full.subarray(0, full.length - 10))).rejects.toThrow(ZipError);
  });

  it('detects a flipped byte inside an entry through the CRC', async () => {
    const archive = writeZip([{ name: 'a', data: encoder.encode('hello') }]);
    // The stored data starts right after the 30-byte local header plus the name.
    archive[30 + 1 + 2] = 0x7f;
    await expect(readZip(archive)).rejects.toMatchObject({ code: 'crc-mismatch' });
  });

  it('reads a deflated entry written by another tool', async () => {
    /**
     * A hand-built archive whose single entry uses method 8. Built here rather than
     * with a ZIP library so the test states the bytes it depends on: a package
     * re-saved by `zip` must still open, and this is that case in miniature.
     */
    const name = encoder.encode('hello.txt');
    const raw = encoder.encode('compressed payload');
    const compressed = new Uint8Array(deflateRawSync(raw));
    const crc = crc32(raw);

    const local = new Uint8Array(30 + name.length + compressed.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 8, true); // deflate
    lv.setUint32(14, crc, true);
    lv.setUint32(18, compressed.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(compressed, 30 + name.length);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 8, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, compressed.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, 0, true);
    central.set(name, 46);

    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, 1, true);
    ev.setUint16(10, 1, true);
    ev.setUint32(12, central.length, true);
    ev.setUint32(16, local.length, true);

    const archive = new Uint8Array(local.length + central.length + end.length);
    archive.set(local, 0);
    archive.set(central, local.length);
    archive.set(end, local.length + central.length);

    const entries = await readZip(archive);
    expect(entries).toHaveLength(1);
    expect(decoder.decode(entries[0]!.data)).toBe('compressed payload');
  });

  it('refuses an entry with an unsupported compression method', async () => {
    const name = encoder.encode('a');
    const local = new Uint8Array(30 + name.length + 4);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, 12, true); // bzip2 — not supported
    lv.setUint16(26, name.length, true);
    local.set(name, 30);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, 12, true);
    cv.setUint32(20, 4, true);
    cv.setUint32(24, 4, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, 0, true);
    central.set(name, 46);

    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, 1, true);
    ev.setUint16(10, 1, true);
    ev.setUint32(12, central.length, true);
    ev.setUint32(16, local.length, true);

    const archive = new Uint8Array(local.length + central.length + end.length);
    archive.set(local, 0);
    archive.set(central, local.length);
    archive.set(end, local.length + central.length);

    await expect(readZip(archive)).rejects.toMatchObject({ code: 'unsupported' });
  });
});

describe('package round trip', () => {
  it('round-trips a document byte for byte', async () => {
    const document = makeDocument();
    const bytes = await buildPackage({ document });
    const read = await readPackage(bytes);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    // The document in the package is the canonical serialisation, so it must be
    // identical — not merely equivalent.
    expect(read.value.document).toEqual(document);
  });

  it('records a manifest this build can read back', async () => {
    const bytes = await buildWithAssets();
    const entries = await readZip(bytes);
    const manifestEntry = entries.find((e) => e.name === MANIFEST_PATH);
    expect(manifestEntry).toBeDefined();
    const manifest = JSON.parse(decoder.decode(manifestEntry!.data)) as PackageManifest;
    expect(manifest.kind).toBe('motionforge.package');
    expect(manifest.formatVersion).toBe(PACKAGE_FORMAT_VERSION);
    expect(manifest.checksums.algorithm).toBe('sha256');
    expect(manifest.assets[0]?.id).toBe('asset-1');
    // Every file in the archive is listed, and every listed file is present.
    const listed = Object.keys(manifest.checksums.files).sort();
    expect(listed).toEqual(entries.map((e) => e.name).filter((n) => n !== MANIFEST_PATH).sort());
  });

  it('carries asset bytes unchanged', async () => {
    const bytes = await buildWithAssets();
    const read = await readPackage(bytes);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.assets).toHaveLength(1);
    expect([...read.value.assets[0]!.bytes]).toEqual([...FAKE_PNG]);
    expect(read.value.assets[0]!.entry.mimeType).toBe('image/png');
  });

  it('names files safely', () => {
    expect(packageFileName('My Reel / v2')).toBe('My-Reel-v2.mfproj');
    expect(packageFileName('   ')).toBe('project.mfproj');
    expect(packageFileName('../../etc/passwd')).toBe('etc-passwd.mfproj');
  });

  it('does not embed a font whose licence is restricted, and says so on import', async () => {
    const bytes = await buildPackage({
      document: makeDocument(),
      fonts: [
        {
          id: 'font-1',
          family: 'Commercial Sans',
          style: 'normal',
          weight: 400,
          licence: 'proprietary',
          embedding: 'restricted',
        },
      ],
    });
    const read = await readPackage(bytes);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.fonts[0]?.bytes).toBeNull();
    expect(read.value.fonts[0]?.entry.embedding).toBe('restricted');
    // No warning: a restricted font being absent is the documented behaviour, and
    // warning about a correct outcome would make the warnings worth ignoring.
    expect(read.value.warnings).toEqual([]);
  });

  it('embeds an installable font and carries its bytes', async () => {
    const bytes = await buildPackage({
      document: makeDocument(),
      fonts: [
        {
          id: 'font-2',
          family: 'Open Sans',
          style: 'normal',
          weight: 400,
          licence: 'OFL-1.1',
          embedding: 'installable',
          bytes: new Uint8Array([1, 2, 3, 4]),
        },
      ],
    });
    const read = await readPackage(bytes);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect([...(read.value.fonts[0]!.bytes ?? [])]).toEqual([1, 2, 3, 4]);
    expect(read.value.warnings).toEqual([]);
  });
});

describe('package validation ladder', () => {
  const expectError = async (bytes: Uint8Array, code: string, contains?: string) => {
    const read = await readPackage(bytes);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.error.code).toBe(code);
    if (contains) expect(read.error.message).toContain(contains);
  };

  it('1. rejects a file that is not a ZIP', async () => {
    await expectError(encoder.encode('definitely not a package, just text'), 'PACKAGE_INVALID');
  });

  it('2. rejects an archive with no manifest', async () => {
    const bytes = rebuild([{ name: 'document.json', data: encoder.encode('{}') }]);
    await expectError(bytes, 'PACKAGE_INVALID', 'manifest');
  });

  it('2b. rejects a manifest that is not JSON', async () => {
    const good = await buildWithAssets();
    const entries = await readZip(good);
    const bytes = rebuild(entries.map((e) => (e.name === MANIFEST_PATH ? { name: e.name, data: encoder.encode('{not json') } : e)));
    await expectError(bytes, 'PACKAGE_INVALID', 'not valid JSON');
  });

  it('3. rejects a newer format version with a version-specific message', async () => {
    const good = await buildWithAssets();
    const entries = await readZip(good);
    const manifest = JSON.parse(decoder.decode(entries.find((e) => e.name === MANIFEST_PATH)!.data)) as PackageManifest;
    const bumped = { ...manifest, formatVersion: PACKAGE_FORMAT_VERSION + 1 };
    const bytes = rebuild(
      entries.map((e) => (e.name === MANIFEST_PATH ? { name: e.name, data: encoder.encode(JSON.stringify(bumped)) } : e)),
    );
    await expectError(bytes, 'UNSUPPORTED_PACKAGE_VERSION', 'newer MotionForge');
  });

  it('3b. rejects an unknown checksum algorithm instead of skipping verification', async () => {
    const good = await buildWithAssets();
    const entries = await readZip(good);
    const manifest = JSON.parse(decoder.decode(entries.find((e) => e.name === MANIFEST_PATH)!.data)) as PackageManifest;
    const weak = { ...manifest, checksums: { algorithm: 'md5', files: manifest.checksums.files } };
    const bytes = rebuild(
      entries.map((e) => (e.name === MANIFEST_PATH ? { name: e.name, data: encoder.encode(JSON.stringify(weak)) } : e)),
    );
    await expectError(bytes, 'PACKAGE_INVALID', 'cannot verify');
  });

  it('4. reports a file the manifest lists but the archive lacks', async () => {
    const good = await buildWithAssets();
    const entries = await readZip(good);
    const bytes = rebuild(entries.filter((e) => e.name !== 'assets/asset-1'));
    await expectError(bytes, 'PACKAGE_INVALID', 'missing a file');
  });

  it('5. reports a checksum mismatch when a file is modified', async () => {
    const good = await buildWithAssets();
    const entries = await readZip(good);
    const bytes = rebuild(
      entries.map((e) => (e.name === 'assets/asset-1' ? { name: e.name, data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9]) } : e)),
    );
    const read = await readPackage(bytes);
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.error.code).toBe('CHECKSUM_MISMATCH');
      expect(read.error.message).toContain('modified or damaged');
    }
  });

  it('6. reports an extra file the manifest does not list', async () => {
    const good = await buildWithAssets();
    const entries = await readZip(good);
    const bytes = rebuild([...entries, { name: 'assets/surprise.exe', data: new Uint8Array([1, 2, 3]) }]);
    await expectError(bytes, 'PACKAGE_INVALID', 'does not list');
  });

  it('7. refuses a document from a newer schema', async () => {
    const document = makeDocument();
    const bumped = { ...document, schemaVersion: 99 };
    // Built by hand so the *manifest* claims the new version too: the reader checks
    // the manifest before parsing the document.
    const good = await buildPackage({ document });
    const entries = await readZip(good);
    const manifest = JSON.parse(decoder.decode(entries.find((e) => e.name === MANIFEST_PATH)!.data)) as PackageManifest;
    const invalid = { ...manifest, schemaVersion: 99 };
    void bumped;
    const bytes = rebuild(
      entries.map((e) => (e.name === MANIFEST_PATH ? { name: e.name, data: encoder.encode(JSON.stringify(invalid)) } : e)),
    );
    await expectError(bytes, 'UNSUPPORTED_SCHEMA_VERSION', 'schema v99');
  });

  it('8. rejects a document that fails validation', async () => {
    const document = makeDocument();
    const broken = { ...document, name: '' };
    // Build a package whose document.json is invalid, and fix the manifest checksum
    // so the failure is caught at the document step rather than the checksum step.
    const good = await buildPackage({ document });
    const entries = await readZip(good);
    const manifest = JSON.parse(decoder.decode(entries.find((e) => e.name === MANIFEST_PATH)!.data)) as PackageManifest;
    const badDocument = encoder.encode(JSON.stringify(broken));
    const { sha256Hex } = await import('@mf/persistence');
    const newHash = await sha256Hex(badDocument);
    const updated = {
      ...manifest,
      checksums: { ...manifest.checksums, files: { ...manifest.checksums.files, [DOCUMENT_PATH]: newHash } },
    };
    const bytes = rebuild(
      entries.map((e) =>
        e.name === DOCUMENT_PATH
          ? { name: e.name, data: badDocument }
          : e.name === MANIFEST_PATH
            ? { name: e.name, data: encoder.encode(JSON.stringify(updated)) }
            : e,
      ),
    );
    await expectError(bytes, 'INVALID_PROJECT');
  });

  it('9. reports an asset referenced by the document but absent from the package', async () => {
    const ids = createIdSource();
    const base = createProject({ name: 'Needs Asset', ids, now: () => new Date('2026-05-06T07:08:09.000Z') });
    /**
     * A document with an image layer and no matching asset entry. Built by hand:
     * `buildPackage` cannot produce this state, which is exactly why the reader has
     * to defend against it.
     */
    const withImage = {
      ...base,
      assets: [
        {
          id: 'ghost',
          name: 'Ghost',
          mimeType: 'image/png',
          bytes: 4,
          width: 2,
          height: 2,
          hash: 'x',
          colourSpace: 'srgb' as const,
          kind: 'image' as const,
        },
      ],
      compositions: base.compositions.map((composition) => ({
        ...composition,
        layers: [
          {
            id: 'layer-image' as never,
            name: 'Image',
            kind: 'image' as const,
            visible: true,
            locked: false,
            transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
            assetId: 'ghost',
          },
        ],
      })),
    };
    const bytes = await buildPackage({ document: withImage });
    // Strip the asset from the manifest and the archive while leaving the
    // reference in the document.
    const entries = await readZip(bytes);
    const manifest = JSON.parse(decoder.decode(entries.find((e) => e.name === MANIFEST_PATH)!.data)) as PackageManifest;
    const stripped = {
      ...manifest,
      assets: [],
      checksums: { ...manifest.checksums, files: { ...manifest.checksums.files } },
    };
    delete (stripped.checksums.files as Record<string, string>)['assets/ghost'];
    const rebuilt = rebuild(
      entries
        .filter((e) => e.name !== 'assets/ghost')
        .map((e) => (e.name === MANIFEST_PATH ? { name: e.name, data: encoder.encode(JSON.stringify(stripped)) } : e)),
    );
    await expectError(rebuilt, 'MISSING_ASSET', 'ghost');
  });
});

/**
 * Fonts in a portable package.
 *
 * Stage 7 shipped imported fonts that lived in one browser's byte store, and an export that
 * named them without carrying their bytes — the gap is recorded in `STAGE7_REPORT.md` §6. The
 * fix splits the decision (what *may* be embedded) from the transport (`buildPackage`), and
 * these tests pin both halves.
 */
describe('font embedding policy', () => {
  const face = (over: Partial<PortableFontRequest>): PortableFontRequest => ({
    id: 'imported:my-face',
    family: 'My Face',
    style: 'Regular',
    weight: 400,
    licence: 'user-supplied',
    embedding: 'installable',
    bytes: new Uint8Array([0, 1, 0, 0]),
    ...over,
  });

  it('embeds an installable face and a face of unknown licence', () => {
    const decisions = planFontEmbedding([face({}), face({ id: 'x', embedding: 'unknown' })]);
    expect(decisions.every((d) => d.embedded)).toBe(true);
  });

  it('refuses to embed a restricted face and says why', () => {
    /**
     * A font installed on this machine is licensed to this machine's owner. Copying a
     * commercial face into a file that gets emailed is redistribution, so the entry is
     * listed by name and never carries bytes — the project then says which font it needs
     * instead of substituting one and looking almost right.
     */
    const [decision] = planFontEmbedding([face({ id: 'system:inter', embedding: 'restricted' })]);
    expect(decision!.embedded).toBe(false);
    expect(decision!.reason).toContain('not licensed for embedding');
  });

  it('reports an embeddable face whose bytes are missing', () => {
    const [decision] = planFontEmbedding([face({ bytes: null })]);
    expect(decision!.embedded).toBe(false);
    expect(decision!.reason).toContain('could not be read from storage');
  });

  it('sanitises the archive path without changing the id', () => {
    // The manifest is the record of truth for the id; only the ZIP entry name is cleaned.
    expect(pathForFont('imported:noto-sans-hebrew')).toBe('fonts/imported-noto-sans-hebrew');
    expect(pathForFont('noto-sans')).toBe('fonts/noto-sans');
  });

  it('lists referenced fonts once each, in a stable order', () => {
    // Export must be byte-identical across runs, so the order cannot depend on layer order.
    expect(fontsReferencedBy(['noto-sans', 'imported:b', 'noto-sans', 'imported:a'])).toEqual([
      'imported:a',
      'imported:b',
      'noto-sans',
    ]);
  });

  it('writes bytes for an embeddable face and only a name for a restricted one', async () => {
    const doc = createProject({ ids: sequentialIdSource(), name: 'Fonts' });
    const bytes = await buildPackage({
      document: doc,
      fonts: [
        { id: 'imported:mine', family: 'Mine', style: 'Regular', weight: 400, licence: 'user-supplied', embedding: 'installable', bytes: new Uint8Array([0, 1, 0, 0, 9, 9]) },
        { id: 'system:theirs', family: 'Theirs', style: 'Regular', weight: 400, licence: 'host-machine', embedding: 'restricted' },
      ],
      now: () => new Date('2026-01-01T00:00:00.000Z'),
    });
    const read = await readPackage(bytes);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const mine = read.value.fonts.find((f) => f.id === 'imported:mine')!;
    const theirs = read.value.fonts.find((f) => f.id === 'system:theirs')!;
    expect(mine.bytes).not.toBeNull();
    expect(mine.bytes!.byteLength).toBe(6);
    expect(theirs.bytes).toBeNull();
    // A restricted font's absence is documented behaviour, not a warning.
    expect(read.value.warnings.filter((w) => w.includes('Theirs'))).toEqual([]);
  });
});
