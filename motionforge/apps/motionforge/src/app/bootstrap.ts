import { createProjectWriteGuard, guardProjectStorage, type ProjectWriteGuard } from '../platform/project-write-guard.js';
/**
 * Boot sequence.
 *
 *   1. probe capabilities
 *   2. open storage (IndexedDB, falling back to memory) — and the byte store, which
 *      may be OPFS, IndexedDB or memory, chosen by probing rather than assuming
 *   3. build the asset store, the journal factory and the transport
 *   4. build the repository and session
 *   5. recover the last project id (not the project itself — the session opens it)
 *
 * Boot returns a plain, fully-formed context or an explicit degraded context.
 * It never throws: a failed boot is a state the UI can describe.
 *
 * ## What Stage 5 added, and why it is reported rather than hidden
 *
 * The storage backend now has three independent parts — records, bytes, journal —
 * and each can degrade on its own. A browser with IndexedDB and no OPFS still saves
 * projects but has a lower asset limit; a browser with neither still runs and loses
 * everything on reload. Each of those is a sentence in `degradedReasons`, because a
 * user who thinks their work is being saved when it is not is the worst outcome this
 * stage can produce.
 */
import { createIdSource } from '@mf/core';
import { createIndexedDbAdapter, isIndexedDbAvailable } from '@mf/persistence/indexeddb';
import { createByteStore, createJournal, createMemoryAdapter, type StorageAdapter, type ByteStore, type Journal } from '@mf/persistence';
import { createAssetStore, createProjectRepository, createProjectSession, buildPackage, readPackage, packageFileName, planFontEmbedding, type AssetStore, type ProjectRepository, type ProjectSession, type PortableFontRequest } from '@mf/project-store';
import { BUNDLED_FONTS } from '@mf/text';
import { adoptFontBytes, descriptorBytes, embeddingPolicyFor } from '../fonts/registry.js';
import { APP_CONFIG } from './config.js';
import { probeCapabilities, describeCapabilities, type CapabilityReport } from '../platform/capabilities.js';
import { createPreferencePort, type PreferencePort } from '../platform/session-storage.js';

export interface StorageReport {
  /** Where project documents, journals and asset metadata live. */
  readonly records: StorageAdapter['kind'];
  /** Where asset bytes live. */
  readonly bytes: ByteStore['kind'];
  /** Why the byte backend was chosen, in the words the UI shows. */
  readonly byteReason: string;
  /** Remaining budget when the platform can report it. */
  readonly quotaBytes: number | null;
  readonly usedBytes: number;
}

export interface BootContext {
  readonly writeGuard?: ProjectWriteGuard;
  readonly capabilities: CapabilityReport;
  readonly adapter: StorageAdapter;
  readonly byteStore: ByteStore;
  readonly storage: StorageReport;
  readonly repository: ProjectRepository;
  readonly assets: AssetStore;
  readonly session: ProjectSession;
  /** One journal per project id, over the same record store. */
  readonly journalFor: (projectId: string) => Journal;
  readonly preferences: PreferencePort;
  readonly lastProjectId: string | null;
  readonly degradedReasons: readonly string[];
  readonly bootedAt: string;
  /** The producer string written into exported packages. */
  readonly producer: { readonly name: string; readonly version: string };
}

export async function bootstrap(): Promise<BootContext> {
  const capabilities = probeCapabilities();
  const preferences = createPreferencePort();

  let adapter: StorageAdapter;
  const degradedReasons: string[] = [];

  if (capabilities.indexedDb && (await isIndexedDbAvailable())) {
    try {
      adapter = await createIndexedDbAdapter();
    } catch {
      adapter = createMemoryAdapter();
      degradedReasons.push('Local database could not be opened; changes will not survive a reload.');
    }
  } else {
    adapter = createMemoryAdapter();
    /**
     * The wording matters: "not saved" is actionable (export a file), "storage
     * error" is not.
     */
    degradedReasons.push(
      'This browser is not allowing local storage, so projects cannot be saved here. Export a .mfproj file to keep your work.',
    );
  }

  for (const missing of describeCapabilities(capabilities)) {
    if (missing === 'IndexedDB') continue; // already reported above
    degradedReasons.push(`${missing} is unavailable in this browser.`);
  }

  const byteChoice = await createByteStore();
  if (byteChoice.store.kind !== 'opfs') {
    degradedReasons.push(byteChoice.reason);
  }

  let estimate = { usedBytes: 0, quotaBytes: null as number | null };
  try {
    estimate = await adapter.estimate();
  } catch {
    // An environment that cannot estimate is not an environment that cannot store.
  }

  const storage: StorageReport = {
    records: adapter.kind,
    bytes: byteChoice.store.kind,
    byteReason: byteChoice.reason,
    quotaBytes: estimate.quotaBytes,
    usedBytes: estimate.usedBytes,
  };

  const writeGuard = adapter.kind === 'indexeddb' ? createProjectWriteGuard(navigator.locks) : undefined;
  if (writeGuard) adapter = guardProjectStorage(adapter, writeGuard);
  const repository = createProjectRepository(adapter);
  const assets = createAssetStore(adapter, byteChoice.store);
  const journalFor = (projectId: string): Journal => createJournal({ adapter, id: projectId });

  const producer = { name: 'MotionForge', version: APP_CONFIG.version };

  const session = createProjectSession({
    repository,
    ids: createIdSource(),
    journalFor,
    autosaveDebounceMs: APP_CONFIG.autosaveDebounceMs,
    /**
     * The transport is bound here, not in the session, so the session stays
     * DOM-free. Export builds bytes and hands them to the caller, which is what
     * lets the same code path serve a download, a share sheet or a test.
     */
    transport: {
      async export(document) {
        const assetsInDocument = document.assets ?? [];
        const packed = [];
        for (const asset of assetsInDocument) {
          const stored = await assets.read(asset.id);
          if (!stored) {
            return {
              ok: false as const,
              error: {
                code: 'MISSING_ASSET' as const,
                message: `The asset "${asset.name}" is not in storage, so a complete package cannot be made. Re-import it, or export without it by removing the layer.`,
              },
            };
          }
          packed.push({
            id: asset.id,
            mimeType: asset.mimeType,
            bytes: stored.bytes,
            width: asset.width,
            height: asset.height,
            colourSpace: asset.colourSpace,
            ...(asset.kind === undefined ? {} : { kind: asset.kind }),
          });
        }
        /**
         * Collect the faces the document references, with their embedding policy.
         *
         * `BUNDLED_FONTS` is the catalogue this build ships; anything else the document
         * names is resolved through the registry, which knows about imports and installed
         * faces. A font that is neither is passed through as `unknown` with no bytes, and
         * the reader reports it by name — which is the honest outcome and not a failure.
         */
        const referenced = new Set<string>();
        for (const composition of document.compositions) {
          for (const layer of composition.layers) {
            if (layer.kind === 'text' && layer.text) {
              referenced.add(layer.text.fontId);
              for (const fallback of layer.text.fallbackFontIds ?? []) referenced.add(fallback);
            }
          }
        }
        const fontRequests: PortableFontRequest[] = [...referenced].sort().map((id) => {
          const bundled = BUNDLED_FONTS.find((f) => f.id === id);
          const origin = bundled?.origin ?? (id.startsWith('system:') ? 'system' : 'imported');
          return {
            id,
            family: bundled?.family ?? id.replace(/^(imported|system):/, '').replace(/-/g, ' '),
            style: 'Regular',
            weight: 400,
            licence: bundled ? 'OFL-1.1' : origin === 'system' ? 'host-machine' : 'user-supplied',
            embedding: embeddingPolicyFor(origin),
            bytes: descriptorBytes(id),
          };
        });
        const decisions = planFontEmbedding(fontRequests);
        /**
         * Every referenced face is listed; the embeddable ones also carry bytes.
         *
         * One list rather than two, because `buildPackage` already decides what to do with
         * an entry: `bytes` present **and** `embedding !== 'restricted'` writes the file,
         * anything else is listed by name so the reader can say which font is missing.
         * Building a second list here and pushing the leftovers into it was the bug that
         * shipped the first version of this fix: the "not embedded" fallback rewrote
         * `installable` to `unknown`, so an imported face the plan had *approved* for
         * embedding went into the archive as a name with no bytes — exactly the gap the
         * change was meant to close, reproduced one level down.
         */
        const fonts = fontRequests.map((font) => {
          const embedded = decisions.find((d) => d.id === font.id)?.embedded === true;
          return {
            id: font.id,
            family: font.family,
            style: font.style,
            weight: font.weight,
            licence: font.licence,
            embedding: font.embedding,
            ...(embedded && font.bytes !== null ? { bytes: font.bytes } : {}),
          };
        });
        const bytes = await buildPackage({ document, assets: packed, fonts, producer });
        return { ok: true as const, value: { fileName: packageFileName(document.name), bytes, bytesWritten: bytes.byteLength } };
      },
      async import(input) {
        const read = await readPackage(input);
        if (!read.ok) return read;
        /**
         * Imported asset bytes are written into the library immediately.
         *
         * A package is a transport, not a mount point: the document that is about to
         * be stored references asset ids, and those ids must resolve from this
         * machine afterwards. Leaving the bytes inside the package would produce a
         * project that opens and renders as missing images.
         */
        /**
         * Font bytes are adopted before assets, because a text layer with no font renders
         * as a named skip rather than as an error — so the order only affects what the first
         * frame after an import looks like, and "text already shaped" is the better one.
         *
         * `adoptFontBytes` refuses to shadow a bundled id: the bundled face is the
         * determinism guarantee, and a package carrying a same-named face must not replace
         * it, or two machines would render one project differently.
         */
        for (const font of read.value.fonts) {
          if (font.bytes === null) continue;
          adoptFontBytes(font.id, font.entry.family, font.bytes);
        }
        /**
         * The document's own asset list names each asset and says what it is (R6.5): a model
         * stored as an image would be offered to the image decoder and fail, and its triangle
         * counts are what the media list shows. The manifest is the fallback for older packages.
         */
        const declared = new Map((read.value.document.assets ?? []).map((a) => [a.id, a]));
        for (const asset of read.value.assets) {
          const meta = asset.entry;
          const known = declared.get(asset.id);
          const kind = known?.kind ?? meta.kind ?? 'image';
          const result = await assets.put(
            {
              id: asset.id,
              name: known?.name ?? asset.id,
              mimeType: meta.mimeType,
              bytes: meta.bytes,
              width: meta.width,
              height: meta.height,
              hash: meta.hash,
              colourSpace: meta.colourSpace,
              kind,
              ...(kind === 'model' && known?.model ? { model: known.model } : {}),
            },
            asset.bytes,
          );
          if (!result.ok) return { ok: false as const, error: result.error };
        }
        return { ok: true as const, value: { document: read.value.document, warnings: read.value.warnings } };
      },
    },
  });

  // Claim on open/create, not just on the first autosave, so an idle editor still has ownership.
  session.events.subscribe(event => {
    if (event.type === 'state' && event.snapshot.state.status === 'ready') void writeGuard?.claim(event.snapshot.state.document.id);
  });
  const lastProjectId = preferences.get(APP_CONFIG.lastProjectKey);

  return {
    ...(writeGuard ? { writeGuard } : {}),
    capabilities,
    adapter,
    byteStore: byteChoice.store,
    storage,
    repository,
    assets,
    session,
    journalFor,
    preferences,
    lastProjectId: lastProjectId !== null && lastProjectId.length > 0 ? lastProjectId : null,
    degradedReasons,
    bootedAt: new Date().toISOString(),
    producer,
  };
}
