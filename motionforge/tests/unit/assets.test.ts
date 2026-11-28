/**
 * Asset storage, deduplication and the import checks.
 *
 * The deduplication tests matter for a reason beyond tidiness: a project that
 * imports the same photo five times must cost one copy, or the storage limit that
 * the UI promises is a lie.
 */
import { describe, expect, it } from 'vitest';
import { createIdSource } from '@mf/core';
import { createProject, addLayer, validateProjectDocument, deserializeProject, serializeProject } from '@mf/doc';
import {
  createFaultyByteStore,
  createMemoryAdapter,
  createMemoryByteStore,
  sha256Hex,
} from '@mf/persistence';
import { createAssetStore } from '@mf/project-store';
import {
  checkImageImport,
  detectImage,
  DEFAULT_IMAGE_LIMITS,
  type ImageLimits,
} from '@mf/project-store/image-format';

const fixedNow = () => new Date('2026-05-06T07:08:09.000Z');

/** A minimal but structurally real PNG header (width/height are what is read). */
const pngHeader = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13, false); // IHDR length
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  bytes.set([8, 6, 0, 0, 0], 24); // bit depth, colour type, ...
  return bytes;
};

const jpegHeader = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(64);
  bytes.set([0xff, 0xd8, 0xff, 0xe0], 0);
  const view = new DataView(bytes.buffer);
  view.setUint16(4, 16, false); // APP0 length
  bytes.set([0x4a, 0x46, 0x49, 0x46, 0x00], 6); // "JFIF\0"
  // SOF0 at offset 22.
  bytes.set([0xff, 0xc0], 22);
  view.setUint16(24, 17, false); // segment length
  bytes[26] = 8; // precision
  view.setUint16(27, height, false);
  view.setUint16(29, width, false);
  bytes[31] = 3; // components
  return bytes;
};

const setup = () => {
  const records = createMemoryAdapter();
  const bytes = createMemoryByteStore();
  const assets = createAssetStore(records, bytes);
  return { records, bytes, assets };
};

const makeAsset = async (name: string, data: Uint8Array, width = 64, height = 32) => ({
  id: data.byteLength > 0 ? `asset-${name}` : 'asset-empty',
  name,
  mimeType: 'image/png',
  bytes: data.byteLength,
  width,
  height,
  hash: await sha256Hex(data),
  colourSpace: 'srgb' as const,
  kind: 'image' as const,
});

describe('asset store', () => {
  it('stores metadata and bytes separately', async () => {
    const { records, assets } = setup();
    const data = pngHeader(64, 32);
    const result = await assets.put(await makeAsset('one', data), data);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.duplicate).toBe(false);

    const meta = await assets.meta(result.value.asset.id);
    expect(meta?.name).toBe('one');
    expect([...(await assets.bytes(result.value.asset.id)) ?? []]).toEqual([...data]);

    // The bytes must not be in the record store: a document listing must not pay
    // for them.
    const rows = await records.list();
    expect(rows.some((r) => r.key === `asset-bytes:${result.value.asset.id}`)).toBe(false);
    expect(rows.some((r) => r.key === `asset-meta:${result.value.asset.id}`)).toBe(true);
  });

  it('deduplicates identical bytes and returns the existing asset', async () => {
    const { assets, bytes } = setup();
    const data = pngHeader(10, 10);
    const first = await assets.put(await makeAsset('a', data), data);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const second = await assets.put({ ...(await makeAsset('b', data)), id: 'different-id' }, data);
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    expect(second.value.duplicate).toBe(true);
    // The id that comes back is the original: callers must use it, or a document
    // would reference an id nothing is stored under.
    expect(second.value.asset.id).toBe(first.value.asset.id);
    expect((await assets.list()).length).toBe(1);
    expect((await bytes.estimate()).usedBytes).toBe(data.byteLength);
  });

  it('does not deduplicate different bytes with the same name', async () => {
    const { assets } = setup();
    const a = pngHeader(10, 10);
    const b = pngHeader(10, 11);
    await assets.put({ ...(await makeAsset('same', a)), id: 'id-a' }, a);
    await assets.put({ ...(await makeAsset('same', b)), id: 'id-b' }, b);
    expect((await assets.list()).length).toBe(2);
  });

  it('reports a corrupt metadata record as absent rather than throwing', async () => {
    const { assets, records } = setup();
    const data = pngHeader(4, 4);
    const stored = await assets.put(await makeAsset('x', data), data);
    expect(stored.ok).toBe(true);
    await records.put('asset-meta:asset-x', 'not json');
    expect(await assets.meta('asset-x')).toBeNull();
    // The bytes survive, so a re-import repairs the pair.
    expect(await assets.bytes('asset-x')).not.toBeNull();
  });

  it('leaves nothing behind when the byte write fails', async () => {
    const base = createMemoryByteStore();
    const faulty = createFaultyByteStore(base, { rules: [{ key: /^asset-bytes:/, action: 'fail-before-write', times: 1 }] });
    const records = createMemoryAdapter();
    const assets = createAssetStore(records, faulty);
    const data = pngHeader(8, 8);
    const result = await assets.put(await makeAsset('fails', data), data);
    expect(result.ok).toBe(false);
    expect((await records.list()).filter((r) => r.key.startsWith('asset-meta:')).length).toBe(0);
  });

  it('surfaces a quota failure as a sentence with a next step', async () => {
    const baseBytes = createMemoryByteStore();
    const faulty = createFaultyByteStore(baseBytes, { rules: [{ key: /^asset-bytes:/, action: 'quota', times: 1 }] });
    const assets = createAssetStore(createMemoryAdapter(), faulty);
    const data = pngHeader(8, 8);
    const result = await assets.put(await makeAsset('big', data), data);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('STORAGE_QUOTA_EXCEEDED');
    expect(result.error.message).toMatch(/not enough browser storage/i);
  });

  it('removes both halves', async () => {
    const { assets } = setup();
    const data = pngHeader(8, 8);
    const stored = await assets.put(await makeAsset('gone', data), data);
    expect(stored.ok).toBe(true);
    if (!stored.ok) return;
    await assets.remove(stored.value.asset.id);
    expect(await assets.meta(stored.value.asset.id)).toBeNull();
    expect(await assets.bytes(stored.value.asset.id)).toBeNull();
  });

  it('reports total usage', async () => {
    const { assets } = setup();
    const data = pngHeader(8, 8);
    await assets.put(await makeAsset('u', data), data);
    const usage = await assets.usage();
    expect(usage.records).toBe(1);
    expect(usage.bytes).toBe(data.byteLength);
  });
});

describe('image format detection', () => {
  it('reads PNG dimensions from IHDR', () => {
    const detected = detectImage(pngHeader(1920, 1080));
    expect(detected.format).toBe('png');
    expect(detected.width).toBe(1920);
    expect(detected.height).toBe(1080);
    expect(detected.hasIccProfile).toBe(false);
  });

  it('reads JPEG dimensions from SOF0', () => {
    const detected = detectImage(jpegHeader(800, 600));
    expect(detected.format).toBe('jpeg');
    expect(detected.width).toBe(800);
    expect(detected.height).toBe(600);
  });

  it('reads GIF dimensions', () => {
    const bytes = new Uint8Array(20);
    bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
    bytes[6] = 0x40;
    bytes[7] = 0x01; // 320
    bytes[8] = 0xf4;
    bytes[9] = 0x01; // 500
    const detected = detectImage(bytes);
    expect(detected.format).toBe('gif');
    expect(detected.width).toBe(320);
    expect(detected.height).toBe(500);
  });

  it('reads WebP (lossy) dimensions', () => {
    const bytes = new Uint8Array(40);
    bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
    bytes.set([0x56, 0x50, 0x38, 0x20], 12); // "VP8 "
    // width = 640, height = 480 at bytes 26..29, masked with 0x3fff.
    bytes[26] = 640 & 0xff;
    bytes[27] = (640 >> 8) & 0x3f;
    bytes[28] = 480 & 0xff;
    bytes[29] = (480 >> 8) & 0x3f;
    const detected = detectImage(bytes);
    expect(detected.format).toBe('webp');
    expect(detected.width).toBe(640);
    expect(detected.height).toBe(480);
  });

  it('reports an unknown format rather than guessing', () => {
    const detected = detectImage(new TextEncoder().encode('<html>not an image</html>'));
    expect(detected.format).toBe('unknown');
  });

  it('detects an embedded PNG colour profile', () => {
    const withProfile = new Uint8Array(33 + 20);
    withProfile.set(pngHeader(10, 10), 0);
    const view = new DataView(withProfile.buffer);
    view.setUint32(33, 4, false);
    withProfile.set([0x69, 0x43, 0x43, 0x50], 37); // iCCP
    expect(detectImage(withProfile).hasIccProfile).toBe(true);
  });
});

describe('import checks', () => {
  const limits: ImageLimits = DEFAULT_IMAGE_LIMITS;

  it('accepts a normal image', () => {
    const check = checkImageImport(pngHeader(1920, 1080), limits);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.warnings).toEqual([]);
  });

  it('rejects a file that is not an image, and says why', () => {
    const check = checkImageImport(new TextEncoder().encode('MZ\x90\x00 pretending to be a program'), limits);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.code).toBe('UNSUPPORTED_ASSET');
    expect(check.message).toContain('whatever its name says');
  });

  it('rejects an image over the per-side dimension limit with the actual figures', () => {
    const check = checkImageImport(pngHeader(12000, 400), limits);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.message).toContain('12000');
    expect(check.message).toContain('8192');
  });

  it('rejects an image over the pixel budget before any decoding happens', () => {
    // 8000×6000 = 48 MP, over the 40 MP budget but under the 8192 side limit.
    const check = checkImageImport(pngHeader(8000, 6000), limits);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.message).toMatch(/megapixels/);
    expect(check.message).toMatch(/memory/);
  });

  it('warns — but does not refuse — when a colour profile is present', () => {
    const withProfile = new Uint8Array(33 + 20);
    withProfile.set(pngHeader(10, 10), 0);
    const view = new DataView(withProfile.buffer);
    view.setUint32(33, 4, false);
    withProfile.set([0x69, 0x43, 0x43, 0x50], 37);
    const check = checkImageImport(withProfile, limits);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.warnings.join(' ')).toContain('colour profile');
  });

  it('refuses a file over the byte limit', () => {
    const check = checkImageImport(pngHeader(10, 10), { ...limits, maxBytes: 16 });
    expect(check.ok).toBe(false);
  });
});

describe('image layers in the document', () => {
  const withImageLayer = async () => {
    const ids = createIdSource();
    const base = createProject({ name: 'Images', ids, now: fixedNow });
    const data = pngHeader(640, 480);
    const hash = await sha256Hex(data);
    const document = {
      ...base,
      assets: [
        {
          id: 'asset-1',
          name: 'photo.png',
          mimeType: 'image/png',
          bytes: data.byteLength,
          width: 640,
          height: 480,
          hash,
          colourSpace: 'srgb' as const,
          kind: 'image' as const,
        },
      ],
      compositions: base.compositions.map((composition) => ({
        ...composition,
        layers: [
          {
            id: ids.next(),
            name: 'Photo',
            kind: 'image' as const,
            visible: true,
            locked: false,
            transform: { x: 100, y: 50, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
            assetId: 'asset-1',
            imageWidth: 640,
            imageHeight: 480,
          },
        ],
      })),
    };
    return { document, base, ids };
  };

  it('validates an image layer that references a declared asset', async () => {
    const { document } = await withImageLayer();
    const result = validateProjectDocument(document);
    expect(result.ok).toBe(true);
  });

  it('rejects an image layer with no asset reference', async () => {
    const { document } = await withImageLayer();
    const broken = {
      ...document,
      compositions: document.compositions.map((c) => ({
        ...c,
        layers: c.layers.map(({ assetId: _assetId, ...rest }) => rest),
      })),
    };
    const result = validateProjectDocument(broken);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.some((i) => i.message.includes('assetId'))).toBe(true);
  });

  it('rejects an asset reference that the manifest does not declare', async () => {
    const { document } = await withImageLayer();
    const broken = { ...document, assets: [] };
    const result = validateProjectDocument(broken);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.some((i) => i.message.includes('not in the project'))).toBe(true);
  });

  it('rejects an assetId on a non-image layer', async () => {
    const ids = createIdSource();
    const base = createProject({ name: 'Wrong kind', ids, now: fixedNow });
    const withSolid = addLayer(base, { ids, name: 'Solid' });
    const broken = {
      ...withSolid,
      compositions: withSolid.compositions.map((c) => ({
        ...c,
        layers: c.layers.map((l) => ({ ...l, assetId: 'nope' })),
      })),
    };
    const result = validateProjectDocument(broken);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.some((i) => i.message.includes('only valid on image layers'))).toBe(true);
  });

  it('round-trips an image layer through serialisation', async () => {
    const { document } = await withImageLayer();
    const back = deserializeProject(serializeProject(document as never));
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    const layer = back.document.compositions[0]!.layers[0]!;
    expect(layer.kind).toBe('image');
    expect(layer.assetId).toBe('asset-1');
    expect(back.document.assets?.[0]?.name).toBe('photo.png');
  });

  it('keeps documents without assets byte-identical to before the field existed', async () => {
    const ids = createIdSource();
    const base = createProject({ name: 'No assets', ids, now: fixedNow });
    const text = serializeProject(base);
    // The optional field must not appear when it is absent, or every stored project
    // gains a key on its next save and every baseline hash changes.
    expect(text).not.toContain('"assets"');
  });
});
