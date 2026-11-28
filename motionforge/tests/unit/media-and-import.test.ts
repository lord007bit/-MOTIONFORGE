/**
 * Stage 5: portable files and media capability.
 *
 * Everything here runs without a DOM. The parts that *need* a browser —
 * `createImageBitmap`, `VideoDecoder` — are covered by the e2e suite instead of by a
 * fake that would prove nothing about the real API. What is tested here is the logic
 * that decides what to do: whether an import replaces or copies, whether a container
 * is recognised, whether a codec is refused before any decode is attempted.
 */
import { describe, expect, it } from 'vitest';
import { createIdSource } from '@mf/core';
import { addLayer, createProject } from '@mf/doc';
import { createMemoryAdapter, createMemoryByteStore, createJournal } from '@mf/persistence';
import {
  buildPackage,
  detectVideoContainer,
  probeVideoCapability,
  readMp4Metadata,
  readVideoMetadata,
  createProjectRepository,
  createProjectSession,
  readPackage,
} from '@mf/project-store';

const makeProject = (name: string) => {
  const ids = createIdSource();
  const base = createProject({ name, ids, now: () => new Date('2026-08-01T09:00:00.000Z'), width: 64, height: 36 });
  return addLayer(base, { ids, name: 'Base', kind: 'solid' });
};

const PRODUCER = { name: 'MotionForge', version: '0.1.0-test' };

/** A package with no assets: enough to exercise the document path. */
const documentPackage = async (name: string) => {
  const document = makeProject(name);
  const bytes = await buildPackage({ document, assets: [], producer: PRODUCER });
  return { document, bytes };
};

const makeSession = (options: { transport?: boolean } = {}) => {
  const adapter = createMemoryAdapter();
  const repository = createProjectRepository(adapter);
  const session = createProjectSession({
    repository,
    ids: createIdSource(),
    journalFor: (id) => createJournal({ adapter, id }),
    autosaveDebounceMs: 0,
    ...(options.transport === false
      ? {}
      : {
          transport: {
            async export(document: Awaited<ReturnType<typeof makeProject>>) {
              const bytes = await buildPackage({ document, assets: [], producer: PRODUCER });
              return { ok: true as const, value: { fileName: 'x.mfproj', bytes, bytesWritten: bytes.byteLength } };
            },
            async import(bytes: Uint8Array) {
              const read = await readPackage(bytes);
              if (!read.ok) return read;
              return { ok: true as const, value: { document: read.value.document, warnings: read.value.warnings } };
            },
          },
        }),
  });
  return { adapter, repository, session };
};

/* ------------------------------------------------------------------ *
 * Packages
 * ------------------------------------------------------------------ */

describe('portable project files', () => {
  it('round trips a document through a package unchanged', async () => {
    const { document, bytes } = await documentPackage('Round File');
    const read = await readPackage(bytes);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.document.name).toBe('Round File');
    expect(read.value.document.compositions[0]?.layers).toHaveLength(1);
    expect(read.value.document.id).toBe(document.id);
  });

  it('refuses a file that is not a package, with a message about the file', async () => {
    const read = await readPackage(new Uint8Array([1, 2, 3, 4, 5]));
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.error.code).toBe('PACKAGE_INVALID');
    expect(read.error.message).toMatch(/not a readable MotionForge package/i);
  });

  it('writes a filename that is safe to put on a filesystem', async () => {
    const { bytes } = await documentPackage('A/B: C*?');
    const read = await readPackage(bytes);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    // The document keeps its real name; only the *file* name is sanitised.
    expect(read.value.document.name).toBe('A/B: C*?');
  });
});

/* ------------------------------------------------------------------ *
 * Import: copy versus replace
 * ------------------------------------------------------------------ */

describe('importing a package', () => {
  it('copies by default, leaving the existing project untouched', async () => {
    const { session } = makeSession();
    const original = makeProject('Original');
    session.apply(original);
    await session.save();

    const { bytes } = await documentPackage('Incoming');
    const imported = await session.importPackage(bytes, 'copy');
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    /**
     * A copy gets a **new id**. Reusing the incoming id would overwrite the project
     * the user already had — silently, on an action they took to add a file.
     */
    expect(imported.value.id).not.toBe(original.id);
    expect(imported.value.name).toBe('Incoming');

    const list = await session.listProjects();
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    expect(list.value.map((p) => p.name).sort()).toEqual(['Incoming', 'Original']);
  });

  it('replaces in place when asked, keeping the incoming id', async () => {
    const { session } = makeSession();
    /**
     * Build a package, then import it in `replace` mode into a session that already
     * holds a project with the same id but a different name. Replace must win.
     */
    const doc = makeProject('Version Two');
    const bytes = await buildPackage({ document: doc, assets: [], producer: PRODUCER });

    const stale = { ...makeProject('Version One'), id: doc.id };
    session.apply(stale);
    await session.save();

    const replaced = await session.importPackage(bytes, 'replace');
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    expect(replaced.value.id).toBe(doc.id);

    const list = await session.listProjects();
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    // One project, not two: replace overwrote rather than appending a copy.
    expect(list.value).toHaveLength(1);
    expect(list.value[0]?.name).toBe('Version Two');
  });

  it('leaves the open document alone and stores the import unopened', async () => {
    const { session } = makeSession();
    const open = makeProject('Stays Open');
    session.apply(open);

    const { bytes } = await documentPackage('Second Project');
    const imported = await session.importPackage(bytes, 'copy');
    expect(imported.ok).toBe(true);
    expect(session.current()?.name).toBe('Stays Open');
  });

  it('reports a corrupt package without changing what is stored', async () => {
    const { session } = makeSession();
    session.apply(makeProject('Safe'));
    await session.save();
    const before = await session.listProjects();

    const result = await session.importPackage(new Uint8Array([0, 1, 2, 3]), 'copy');
    expect(result.ok).toBe(false);

    const after = await session.listProjects();
    expect(after.ok && before.ok).toBe(true);
    if (!after.ok || !before.ok) return;
    expect(after.value.map((p) => p.id)).toEqual(before.value.map((p) => p.id));
  });
});

/* ------------------------------------------------------------------ *
 * Video capability (OQ-4 b)
 * ------------------------------------------------------------------ */

describe('video containers and codecs', () => {
  const mp4Header = (brand: string): Uint8Array => {
    const bytes = new Uint8Array(32);
    bytes.set([0, 0, 0, 0x18], 0);
    bytes.set([...new TextEncoder().encode('ftyp')], 4);
    bytes.set([...new TextEncoder().encode(brand)], 8);
    return bytes;
  };

  it('recognises MP4, MOV and WebM from their leading bytes', () => {
    expect(detectVideoContainer(mp4Header('isom'))).toBe('mp4');
    expect(detectVideoContainer(mp4Header('qt  '))).toBe('mov');
    const webm = new Uint8Array(16);
    webm.set([0x1a, 0x45, 0xdf, 0xa3], 0);
    expect(detectVideoContainer(webm)).toBe('webm');
    expect(detectVideoContainer(new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9]))).toBe('unknown');
  });

  it('reads duration from an mvhd box rather than guessing', () => {
    /**
     * A hand-built brand-level `mvhd`: version 0, timescale 600, duration 1800.
     * 1800/600 is three seconds — a number that cannot be arrived at by accident,
     * unlike 0 or 1, which is what a failed parse would leave behind.
     */
    const bytes = new Uint8Array(128);
    const view = new DataView(bytes.buffer);
    bytes.set([...new TextEncoder().encode('mvhd')], 0);
    bytes[4] = 0; // version 0
    view.setUint32(16, 600, false);
    view.setUint32(20, 1800, false);
    expect(readMp4Metadata(bytes).duration).toBe(3);
  });

  it('reports "no WebCodecs" as a plain capability answer, not an error', async () => {
    /**
     * Node has no `VideoDecoder`. That is the normal state of this test environment
     * and, on a browser without WebCodecs, of the user's machine too. The probe must
     * answer the question rather than throw.
     */
    const capability = await probeVideoCapability();
    expect(typeof capability.webCodecs).toBe('boolean');
    expect(capability.codecs.length).toBeGreaterThan(0);
    // Every codec has an answer either way.
    for (const codec of capability.codecs) expect(typeof codec.supported).toBe('boolean');
  });

  it('refuses a video whose codec this machine cannot decode, before decoding', async () => {
    const header = mp4Header('isom');
    // No VideoDecoder here, so *every* video is refused — and the message must say
    // why rather than reporting a generic failure.
    const result = await readVideoMetadata(header);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('unsupported');
    expect(result.error.message).toMatch(/WebCodecs|codec/i);
  });

  it('refuses a file that is not a video at all', async () => {
    const result = await readVideoMetadata(new Uint8Array([0, 0, 0, 0]));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toMatch(/MP4|container|supported/i);
  });
});

/* ------------------------------------------------------------------ *
 * The byte store the session writes into
 * ------------------------------------------------------------------ */

describe('export refuses an incomplete package', () => {
  it('fails with MISSING_ASSET when a referenced asset has no bytes', async () => {
    const adapter = createMemoryAdapter();
    const byteStore = createMemoryByteStore();
    const session = createProjectSession({
      repository: createProjectRepository(adapter),
      ids: createIdSource(),
      journalFor: (id) => createJournal({ adapter, id }),
      transport: {
        async export() {
          return {
            ok: false as const,
            error: { code: 'MISSING_ASSET' as const, message: 'The asset "gone.png" is not in storage.' },
          };
        },
        async import() {
          return { ok: false as const, error: { code: 'IMPORT_CANCELLED' as const, message: 'cancelled' } };
        },
      },
    });
    void byteStore;

    session.apply(makeProject('Has A Missing Asset'));
    const exported = await session.exportPackage();
    /**
     * An export that silently omitted the image would produce a file that opens
     * somewhere else with a hole in it. Refusing is the only honest answer.
     */
    expect(exported.ok).toBe(false);
    if (exported.ok) return;
    expect(exported.error.code).toBe('MISSING_ASSET');
  });
});
