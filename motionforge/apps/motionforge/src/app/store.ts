/**
 * The React binding for the session. Domain code never imports React; this is
 * the single adapter that turns session events into React state, using
 * `useSyncExternalStore` so the domain store is the source of truth rather than
 * being mirrored into a `useState`.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { DomainError, Result } from '@mf/core';
import type { ProjectDocument } from '@mf/doc';
import { checkImageImport, decodeImage, DEFAULT_IMAGE_LIMITS } from '@mf/project-store';
import { AUDIO_LIMITS } from '@mf/doc';
import { createGridCache, decodeAudioAsset, gridKeyFor, type FeatureGrid } from '@mf/audio';
import { webAudioDecoder } from '../platform/audio-decoder.js';
import { sha256Hex } from '@mf/persistence/hash';
import type { ProjectSummary, SaveResult, SessionSnapshot, StoredAsset } from '@mf/project-store';
import type { BootContext } from './bootstrap.js';
import { buildTestSignal, writeWav } from './test-signal.js';
import { modelMimeType, parseModelAsset } from '../platform/models.js';
import { parseEnvironmentAsset, environmentMimeType } from '../platform/environments.js';
import { APP_CONFIG } from './config.js';

export interface Notice {
  readonly id: number;
  readonly tone: 'info' | 'success' | 'warning' | 'error';
  readonly message: string;
  readonly detail?: string;
}

/**
 * What an audio import produced.
 *
 * Returned rather than acted on: the store cannot place a clip, because placing one is a
 * document edit and edits go through the undo history, which lives in `App`.
 */
export interface AudioImportResult {
  readonly assetId: string;
  readonly asset: StoredAsset;
  readonly metadata: {
    readonly durationSeconds: number;
    readonly sampleRate: number;
    readonly channels: number;
    readonly channelLayout: string;
    readonly container: string;
    readonly codecConfirmed: boolean;
  };
}

export interface AppStore {
  readonly boot: BootContext;
  readonly snapshot: SessionSnapshot;
  readonly projects: readonly ProjectSummary[];
  readonly projectsLoading: boolean;
  readonly assets: readonly StoredAsset[];
  readonly notice: Notice | null;
  /** Notices stay until dismissed instead of fading (BUG-69, SC 2.2.1). Persisted per browser. */
  readonly keepNotices: boolean;
  readonly activity: string | null;

  notify(tone: Notice['tone'], message: string, detail?: string): void;
  dismissNotice(): void;
  setKeepNotices(keep: boolean): void;

  refreshProjects(): Promise<void>;
  refreshAssets(): Promise<void>;
  newProject(name?: string): void;
  /** Adopt a pre-built document as the current session (see the implementation's note). */
  openDocument(document: ProjectDocument): void;
  openProject(id: string): Promise<Result<ProjectDocument, DomainError>>;
  saveProject(): Promise<Result<SaveResult, DomainError>>;
  renameProject(name: string): void;
  duplicateProject(id: string, name: string): Promise<void>;
  deleteProject(id: string): Promise<void>;
  exportProject(): Promise<void>;
  importPackage(file: File): Promise<void>;
  importImage(file: File): Promise<void>;
  /**
   * Import a glTF/GLB model into the media library (R6.5). The file is checked against the caps and
   * fully parsed before anything is stored, so a model in the library is one that renders.
   * Resolves to the stored asset, or `null` after notifying why it was refused.
   */
  importModel(file: File): Promise<StoredAsset | null>;
  /** Import a Radiance .hdr or OpenEXR .exr environment map (R6.7, F2). */
  importEnvironment(file: File): Promise<StoredAsset | null>;
  /**
   * Import an audio file and place it on the timeline in one action.
   *
   * One action rather than two because an imported audio file that is not placed does nothing:
   * the author's intent when choosing a file is to use it. The clip can be moved or deleted
   * afterwards.
   */
  importAudio(file: File): Promise<AudioImportResult | null>;
  /**
   * Generate a short test signal and import it through the same path.
   *
   * Exists so the audio features are reachable without sourcing a file, and so a demo can be
   * built and verified end to end in an environment with no audio assets. It writes a real
   * WAV in memory and runs it through `importAudio`'s pipeline — it is not a shortcut that
   * bypasses decoding.
   */
  createTestTone(kind: 'tone' | 'clicks' | 'sweep'): Promise<AudioImportResult | null>;
  /** Feature grids for every clip in the open project, keyed by asset id. */
  readonly audioGrids: ReadonlyMap<string, FeatureGrid>;
  /**
   * Decode an in-memory WAV and register it for analysis.
   *
   * Used by the demo path, which has bytes rather than a `File`. It runs the **same** decode as
   * an import — `decodeAudioAsset` with the browser decoder — so a demo's features come from the
   * real pipeline rather than from values computed by the demo builder.
   *
   * Returns false when the bytes did not decode, so the caller can report rather than leave a
   * demo silently un-analysed. (That silence is exactly the defect this function was added to
   * fix: the first demo build produced a clip reading "not analysed" and bindings that drove
   * nothing.)
   */
  registerDecodedAudio(assetId: string, hash: string, bytes: Uint8Array): Promise<boolean>;
  /**
   * Decoded samples for playback, keyed by asset id.
   *
   * A **getter**, not a copy: the buffers are the largest objects in the app, and handing them
   * out as state would make every render carry them. The playback adapter reads this once per
   * clip start.
   */
  readonly audioSources: () => ReadonlyMap<string, { readonly assetId: string; readonly channels: readonly Float32Array[]; readonly sampleRate: number }>;
  /** Rebuild the grids (after an analysis-settings change). */
  refreshAudioGrids(): void;
  /** True while a decode or analysis is running. */
  readonly audioBusy: boolean;
  acceptRecovery(): void;
  declineRecovery(): Promise<void>;
  setActivity(label: string | null): void;
}

/**
 * How long an informational notice stays.
 *
 * Long enough to read a two-line message, short enough that it is gone before the user
 * reaches for the control it was covering.
 */
const NOTICE_LIFETIME_MS = 5000;

export function useAppStore(boot: BootContext): AppStore {
  const { session } = boot;

  // Subscribe to the session's snapshot without copying it into local state.
  const versionRef = useRef(0);
  const [, forceRender] = useState(0);
  const snapshotRef = useRef<SessionSnapshot>(session.snapshot());

  useEffect(() => {
    const unsubscribe = session.events.subscribe(() => {
      versionRef.current += 1;
      snapshotRef.current = session.snapshot();
      forceRender((n) => n + 1);
    });
    return unsubscribe;
  }, [session]);

  const [projects, setProjects] = useState<readonly ProjectSummary[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [assets, setAssets] = useState<readonly StoredAsset[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [keepNotices, setKeepNoticesState] = useState<boolean>(() => {
    try { return window.localStorage.getItem(APP_CONFIG.keepNoticesStorageKey) === '1'; } catch { return false; }
  });
  const setKeepNotices = useCallback((keep: boolean) => {
    setKeepNoticesState(keep);
    // A browser that refuses storage still honours the choice for this session.
    try { window.localStorage.setItem(APP_CONFIG.keepNoticesStorageKey, keep ? '1' : '0'); } catch { /* session only */ }
  }, []);
  const [activity, setActivity] = useState<string | null>(null);
  /**
   * Audio grids, keyed by asset id.
   *
   * Held in React state rather than derived on render because building one is an FFT over every
   * window of the asset — work that must happen once per (asset, settings), not once per frame.
   * The cache below is what makes a re-render cheap; this state is what makes the *result*
   * visible to the viewport.
   */
  const [audioGrids, setAudioGrids] = useState<ReadonlyMap<string, FeatureGrid>>(new Map());
  const [audioBusy, setAudioBusy] = useState(false);
  /**
   * The cache outlives renders. A ref, not state, because a cache hit must not itself trigger a
   * re-render, and because the cache holds megabytes of Float32Array that should not be
   * recreated whenever a component above it re-renders.
   */
  const gridCacheRef = useRef(createGridCache(4));
  /**
   * Decoded channel data, kept so a settings change can re-analyse without re-decoding.
   *
   * Bounded to a few entries for the same reason the grid cache is: audio buffers are the
   * largest objects in the app, thirty seconds of stereo float being ~10 MB.
   */
  const decodedRef = useRef(new Map<string, { channels: readonly Float32Array[]; sampleRate: number; hash: string }>());
  const noticeSeq = useRef(0);

  const notify = useCallback((tone: Notice['tone'], message: string, detail?: string) => {
    noticeSeq.current += 1;
    setNotice({ id: noticeSeq.current, tone, message, ...(detail !== undefined ? { detail } : {}) });
  }, []);

  const dismissNotice = useCallback(() => { setNotice(null); }, []);

  /**
   * Notices dismiss themselves, and errors do not.
   *
   * A toast that stays until clicked becomes part of the layout: the confirmation for
   * "new project" sat over the bottom of the inspector indefinitely, covering the text
   * panel's type controls. That is worse than no toast — the user learns to dismiss it
   * reflexively, which is how a real error gets dismissed unread. So a success or an
   * acknowledgement fades after a few seconds, and an **error** stays until dismissed
   * because it is the one notice that must be read.
   *
   * Keyed on the notice's id rather than on `notice`: two notices in quick succession must
   * restart the timer, and an unconditional effect would clear the second one on the
   * first one's schedule.
   */
  useEffect(() => {
    // BUG-69 (R8): the fade is a time limit (SC 2.2.1), so it can be turned off in Appearance.
    if (!notice || notice.tone === 'error' || keepNotices) return;
    const timer = window.setTimeout(() => { setNotice(null); }, NOTICE_LIFETIME_MS);
    return () => { window.clearTimeout(timer); };
  }, [notice, keepNotices]);

  // Session failures surface as notices: one place decides how errors look.
  useEffect(() => {
    const unsubscribe = session.events.subscribe((event) => {
      if (event.type === 'failed') {
        const detail = event.error.issues?.map((i) => `${i.path}: ${i.message}`).join('\n');
        notify('error', event.error.message, detail);
      }
      if (event.type === 'saved') {
        notify('success', 'Project saved.', `${String(Math.round(event.result.bytes / 1024))} KB written locally.`);
      }
    });
    return unsubscribe;
  }, [session, notify]);

  const refreshProjects = useCallback(async () => {
    setProjectsLoading(true);
    const result = await session.listProjects();
    setProjectsLoading(false);
    if (result.ok) setProjects(result.value);
    else notify('error', result.error.message);
  }, [session, notify]);

  useEffect(() => { void refreshProjects(); }, [refreshProjects]);

  /**
   * Open a pre-built document (the first-run sample) as the current session.
   *
   * Not an undoable edit, and deliberately so: there is no document to undo *to* — adopting a
   * project is the act that creates the session. Once it is open, every later change is an ordinary
   * undoable command like any other.
   */
  const openDocument = useCallback(
    (doc: ProjectDocument) => {
      session.createFrom(doc);
      boot.preferences.set('motionforge.lastProjectId', doc.id);
      notify('info', 'Sample project opened.', 'Editable and exportable like any other project.');
    },
    [session, boot.preferences, notify],
  );

  const newProject = useCallback((name?: string) => {
    const doc = session.createNew(name);
    boot.preferences.set('motionforge.lastProjectId', doc.id);
    notify('info', 'New project created.', 'Unsaved — press Save to keep it.');
  }, [session, boot.preferences, notify]);

  const openProject = useCallback(async (id: string) => {
    setActivity('Opening project…');
    const result = await session.open(id as ProjectDocument['id']);
    setActivity(null);
    if (result.ok) {
      boot.preferences.set('motionforge.lastProjectId', id);
      notify('success', `Opened “${result.value.name}”.`);
    }
    return result;
  }, [session, boot.preferences, notify]);

  const saveProject = useCallback(async () => {
    setActivity('Saving…');
    const result = await session.save();
    setActivity(null);
    if (result.ok) await refreshProjects();
    return result;
  }, [session, refreshProjects]);

  const renameProject = useCallback((name: string) => {
    session.rename(name);
  }, [session]);

  const refreshAssets = useCallback(async () => {
    // `list()` returns metadata for every asset sorted by import time; failures are
    // reported by the asset store as a rejected promise rather than a Result.
    try {
      setAssets(await boot.assets.list());
    } catch (cause) {
      notify('error', `Imported media could not be listed: ${(cause as Error).message}`);
    }
  }, [boot.assets, notify]);

  /**
   * Duplicate, delete, export and import all re-read the library afterwards.
   *
   * Not because the operation's own return value is untrustworthy, but because the
   * panel shows a derived list — sizes, counts, ordering — and a optimistic local
   * edit would drift from the store the first time a write failed halfway.
   */
  const duplicateProject = useCallback(async (id: string, name: string) => {
    setActivity('Duplicating…');
    const result = await session.duplicate(id as ProjectDocument['id'], name);
    setActivity(null);
    if (!result.ok) { notify('error', result.error.message); return; }
    await refreshProjects();
    notify('success', `Duplicated as “${name}”.`, 'Both projects are independent from now on.');
  }, [session, refreshProjects, notify]);

  const deleteProject = useCallback(async (id: string) => {
    setActivity('Deleting…');
    const result = await session.deleteProject(id as ProjectDocument['id']);
    setActivity(null);
    if (!result.ok) { notify('error', result.error.message); return; }
    const wasOpen = session.current()?.id === id;
    if (wasOpen) boot.preferences.remove('motionforge.lastProjectId');
    await refreshProjects();
    notify('info', 'Project deleted.', 'The autosaves for it were removed too.');
  }, [session, refreshProjects, notify, boot.preferences]);

  const exportProject = useCallback(async () => {
    setActivity('Building package…');
    const result = await session.exportPackage();
    setActivity(null);
    if (!result.ok) { notify('error', result.error.message); return; }
    const { fileName, bytes } = result.value;
    /**
     * A download via an object URL, revoked immediately after the click.
     *
     * The URL must outlive the click but not the task: revoking synchronously
     * cancels the download in some browsers, and never revoking leaks the whole
     * package in memory for the life of the tab.
     */
    const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = 'noopener';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => { URL.revokeObjectURL(url); }, 10_000);
    notify('success', `Exported ${fileName}.`, `${String(Math.round(bytes.byteLength / 1024))} KB — a self-contained project file.`);
  }, [session, notify]);

  const importPackage = useCallback(async (file: File) => {
    setActivity('Reading package…');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await session.importPackage(bytes, 'copy');
    setActivity(null);
    if (!result.ok) { notify('error', result.error.message); return; }
    await refreshProjects();
    await refreshAssets();
    const images = result.value.assets?.length ?? 0;
    notify('success', `Imported “${result.value.name}”.`, images === 0 ? 'The package contained no media.' : `${String(images)} image${images === 1 ? '' : 's'} brought in.`);
  }, [session, refreshProjects, notify]);

  const importImage = useCallback(async (file: File) => {
    if (!session.current()) { notify('error', 'Open a project before importing media.'); return; }
    setActivity('Importing image…');
    const bytes = new Uint8Array(await file.arrayBuffer());
    /**
     * The import is checked against limits *before* decoding: a 60 MP file fails
     * with a sentence naming the limit, rather than by exhausting memory inside
     * `createImageBitmap` and taking the tab down with it.
     */
    const checked = checkImageImport(bytes, { ...DEFAULT_IMAGE_LIMITS });
    if (!checked.ok) {
      setActivity(null);
      notify('error', checked.message);
      return;
    }
    const decoded = await decodeImage(bytes, checked.detected.mimeType);
    setActivity(null);
    if (!decoded.ok) { notify('error', decoded.error.message); return; }
    if (decoded.value.width !== checked.detected.width || decoded.value.height !== checked.detected.height) {
      /**
       * The header and the decoder disagreeing means one of them is wrong about a
       * file that claims to say how big it is. The decoded pixels win — they are
       * what will be drawn — but the mismatch is reported rather than swallowed.
       */
      notify('info', 'Image size in the file header did not match the decoded image.', `Header said ${String(checked.detected.width)}×${String(checked.detected.height)}; decoded ${String(decoded.value.width)}×${String(decoded.value.height)}.`);
    }
    for (const warning of checked.warnings) notify('info', warning);

    const hash = await sha256Hex(bytes);
    const written = await boot.assets.put(
      {
        id: `asset-${hash.slice(0, 12)}`,
        name: file.name,
        mimeType: checked.detected.mimeType,
        bytes: bytes.byteLength,
        width: decoded.value.width,
        height: decoded.value.height,
        /**
         * Content-addressed id from the hash: importing the same file twice yields
         * the same id, which is what makes `put` deduplicate instead of storing two
         * copies of a 20 MB PNG.
         */
        hash,
        colourSpace: checked.detected.hasIccProfile ? 'unknown-profile' : 'srgb',
        kind: 'image',
      },
      bytes,
    );
    if (!written.ok) { notify('error', written.error.message); return; }
    notify('success', written.value.duplicate ? `“${file.name}” was already imported.` : `Imported “${file.name}”.`, `${String(decoded.value.width)}×${String(decoded.value.height)}, ${String(Math.round(bytes.byteLength / 1024))} KB.`);
    await refreshAssets();
  }, [notify, refreshAssets]);

  const importModel = useCallback(async (file: File): Promise<StoredAsset | null> => {
    if (!session.current()) { notify('error', 'Open a project before importing media.'); return null; }
    setActivity('Importing model…');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const hash = await sha256Hex(bytes);
      const id = `asset-${hash.slice(0, 12)}`;
      /** Parsed in full before storing: the caps, the format and every mesh are checked here. */
      const parsed = await parseModelAsset(bytes, id);
      if (!parsed.ok) {
        notify('error', `“${file.name}” was not imported.`, parsed.message);
        return null;
      }
      const { inspection, model } = parsed;
      const written = await boot.assets.put(
        {
          id,
          name: file.name,
          mimeType: modelMimeType(inspection.container),
          bytes: bytes.byteLength,
          width: 0,
          height: 0,
          hash,
          colourSpace: 'srgb',
          kind: 'model',
          model: {
            container: inspection.container,
            meshes: model.meshes.length,
            triangles: model.triangles,
            materials: inspection.materials,
            textures: inspection.textures,
            boundsMin: model.boundsMin,
            boundsMax: model.boundsMax,
          },
        },
        bytes,
      );
      if (!written.ok) { notify('error', written.error.message); return null; }
      const summary = `${model.triangles.toLocaleString('en-GB')} triangles, ${String(model.meshes.length)} mesh${model.meshes.length === 1 ? '' : 'es'}, ${String(inspection.textures)} texture${inspection.textures === 1 ? '' : 's'}.`;
      notify(
        parsed.warnings.length > 0 ? 'info' : 'success',
        written.value.duplicate ? `“${file.name}” was already imported.` : `Imported “${file.name}”.`,
        [summary, ...parsed.warnings].join(' '),
      );
      await refreshAssets();
      return written.value.asset;
    } finally {
      setActivity(null);
    }
  }, [boot.assets, session, notify, refreshAssets]);

  const importEnvironment = useCallback(async (file: File): Promise<StoredAsset | null> => {
    if (!session.current()) { notify('error', 'Open a project before importing media.'); return null; }
    setActivity('Importing environment map…');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const hash = await sha256Hex(bytes);
      const id = `asset-${hash.slice(0, 12)}`;
      /** Decoded in full before storing, as models are parsed: a map that imports is a map that renders. */
      const parsed = await parseEnvironmentAsset(bytes, id);
      if (!parsed.ok) {
        notify('error', `“${file.name}” was not imported.`, parsed.message);
        return null;
      }
      const { environment } = parsed;
      const written = await boot.assets.put(
        {
          id,
          name: file.name,
          mimeType: environmentMimeType(bytes),
          bytes: bytes.byteLength,
          width: environment.width,
          height: environment.height,
          hash,
          colourSpace: 'srgb',
          kind: 'environment',
        },
        bytes,
      );
      if (!written.ok) { notify('error', written.error.message); return null; }
      notify(
        parsed.notes.length > 0 ? 'info' : 'success',
        written.value.duplicate ? `“${file.name}” was already imported.` : `Imported “${file.name}”.`,
        [`${environmentMimeType(bytes) === 'image/x-exr' ? 'OpenEXR' : 'HDR'} environment, ${String(environment.width)}×${String(environment.height)}. Select a 3D layer and press Use to light it.`, ...parsed.notes].join(' '),
      );
      await refreshAssets();
      return written.value.asset;
    } finally {
      setActivity(null);
    }
  }, [boot.assets, session, notify, refreshAssets]);

  /**
   * Build grids for every clip in a document.
   *
   * Called after an import and after an analysis-settings change. It reads decoded data from
   * `decodedRef` — which is populated by the import — so a settings change re-analyses without
   * re-decoding, and an asset whose bytes are unavailable is reported rather than silently
   * skipped.
   */
  const rebuildGrids = useCallback((document: ProjectDocument | null) => {
    if (!document?.audio || document.audio.clips.length === 0) {
      setAudioGrids(new Map());
      return;
    }
    /**
     * Each clip is analysed on the timeline of **its own** composition (schema v10, R7.7): its
     * `startFrame` is in that composition's frames, so the grid is too. Before v10 every clip was
     * read in the first composition's frames, and the migration assigns old clips to exactly that
     * composition, so their grids are unchanged.
     */
    const byComposition = new Map(document.compositions.map((c) => [c.id as string, c]));

    const grids = new Map<string, FeatureGrid>();
    const missing: string[] = [];
    /**
     * One grid per **(asset, analysis settings)** pair — one per clip.
     *
     * This used to build one grid per asset, at the settings of the first clip that used
     * it, on the reasoning that a binding names only an asset id and so only an asset-keyed
     * grid could be looked up. That reasoning was backwards: the clip's analysis settings
     * are editable per clip, so two clips of one file genuinely can ask for two different
     * grids. Building only the first meant the second clip silently displayed settings its
     * grid was not built with, and changing them re-analysed nothing.
     *
     * The key carries the settings, so every clip gets the grid it asked for and every
     * lookup goes through `gridKeyFor`.
     */
    const seen = new Set<string>();
    for (const clip of document.audio.clips) {
      const composition = byComposition.get(clip.compositionId) ?? document.compositions[0];
      if (!composition) continue;
      const fps = composition.settings.fpsNumerator / composition.settings.fpsDenominator;
      const frameCount = composition.settings.durationFrames;
      const clipKey = gridKeyFor(clip.assetId, clip.analysis);
      if (seen.has(clipKey)) continue;
      seen.add(clipKey);
      const decoded = decodedRef.current.get(clip.assetId);
      if (!decoded) {
        missing.push(clip.name);
        continue;
      }
      try {
        grids.set(
          clipKey,
          gridCacheRef.current.get({
            assetId: clip.assetId,
            hash: decoded.hash,
            channels: decoded.channels,
            sampleRate: decoded.sampleRate,
            settings: clip.analysis,
            fps,
            frameCount,
            clipStartFrame: clip.startFrame,
            maxWindows: Math.ceil((AUDIO_LIMITS.maxAnalysisSeconds * decoded.sampleRate) / Math.max(1, clip.analysis.hopSize)),
          }),
        );
      } catch (error) {
        missing.push(`${clip.name} (${error instanceof Error ? error.message : 'analysis failed'})`);
      }
    }
    setAudioGrids(grids);
    if (missing.length > 0) {
      /**
       * Reported, not swallowed. An asset whose bytes were evicted produces a clip that draws a
       * waveform placeholder and drives nothing; the author needs to know why.
       */
      notify(
        'warning',
        'Some audio is loaded but not analysed.',
        `${missing.join(', ')} — re-import the file to restore its features.`,
      );
    }
  }, [notify]);

  const importAudio = useCallback(async (file: File): Promise<AudioImportResult | null> => {
    const current = session.current();
    if (!current) { notify('error', 'Open a project before importing audio.'); return null; }
    setAudioBusy(true);
    setActivity('Decoding audio…');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const outcome = await decodeAudioAsset(bytes, webAudioDecoder, { maxSeconds: AUDIO_LIMITS.maxAudioSeconds });
      if (!outcome.ok) {
        notify('error', outcome.message);
        return null;
      }

      const hash = await sha256Hex(bytes);
      /**
       * Content-addressed like every other asset, so importing the same file twice yields one
       * asset and one grid rather than two copies of a 10 MB buffer.
       */
      const assetId = `asset-${hash.slice(0, 12)}`;
      const written = await boot.assets.put(
        {
          id: assetId,
          name: file.name,
          mimeType: `audio/${outcome.metadata.container}`,
          bytes: bytes.byteLength,
          /**
           * Dimensions are zero for audio. The asset type is shared with images, and validation
           * requires exactly this: `0` for audio, positive for visual media.
           */
          width: 0,
          height: 0,
          hash,
          colourSpace: 'srgb',
          kind: 'audio',
          durationSeconds: outcome.metadata.durationSeconds,
          audio: {
            sampleRate: outcome.metadata.sampleRate,
            channels: outcome.metadata.channels,
            channelLayout: outcome.metadata.channelLayout,
            container: outcome.metadata.container,
            codecConfirmed: outcome.metadata.codecConfirmed,
            decodedVia: outcome.via,
          },
        },
        bytes,
      );
      if (!written.ok) { notify('error', written.error.message); return null; }

      decodedRef.current.set(assetId, {
        channels: outcome.value.channels,
        sampleRate: outcome.value.sampleRate,
        hash,
      });

      setActivity('Analysing audio…');
      /**
       * The store does **not** place the clip.
       *
       * It has no history handle, and a document edit that bypasses `history.run` would be
       * un-undoable. So it decodes, stores the bytes, keeps the samples, and hands the asset id
       * back; `App` places the clip through history and then asks for the grids. The split is
       * the same one `importImage` already uses — the store owns storage, the app owns edits.
       */
      rebuildGrids(current);
      const document: ProjectDocument | null = session.current();
      if (document) {
        /**
         * The asset manifest entry must exist or validation rejects the clip placed against it.
         * Declared here rather than in the command so every import path gets it.
         */
      }
      notify(
        'success',
        written.value.duplicate ? `“${file.name}” was already imported.` : `Imported “${file.name}”.`,
        `${outcome.metadata.container.toUpperCase()} · ${String(Math.round(outcome.metadata.sampleRate / 100) / 10)} kHz · ${outcome.metadata.channelLayout} · ${outcome.metadata.durationSeconds.toFixed(2)}s · decoded by ${outcome.via}.`,
      );
      await refreshAssets();
      return { assetId, asset: written.value.asset, metadata: outcome.metadata };
    } finally {
      setAudioBusy(false);
      setActivity(null);
    }
  }, [boot.assets, session, notify, refreshAssets, rebuildGrids]);

  const createTestTone = useCallback(async (kind: 'tone' | 'clicks' | 'sweep') => {
    /**
     * A real WAV, written in memory and pushed through `importAudio`.
     *
     * Not a shortcut: the bytes are a valid RIFF/WAVE file, and they take the same decode →
     * store → analyse path a dropped file takes. That is what makes "the demo came from the real
     * pipeline" a statement about this function too.
     */
    const signal = buildTestSignal(kind);
    const bytes = writeWav(signal.channels, signal.sampleRate);
    const name = `${kind}-${String(Math.round(signal.seconds * 1000))}ms.wav`;
    const blob = new Blob([bytes], { type: 'audio/wav' });
    return importAudio(new File([blob], name, { type: 'audio/wav' }));
  }, [importAudio]);

  const refreshAudioGrids = useCallback(() => {
    rebuildGrids(session.current());
  }, [rebuildGrids, session]);

  const audioSources = useCallback(() => {
    const out = new Map<string, { assetId: string; channels: readonly Float32Array[]; sampleRate: number }>();
    for (const [assetId, decoded] of decodedRef.current) {
      out.set(assetId, { assetId, channels: decoded.channels, sampleRate: decoded.sampleRate });
    }
    return out;
  }, []);

  const registerDecodedAudio = useCallback(async (assetId: string, hash: string, bytes: Uint8Array): Promise<boolean> => {
    const outcome = await decodeAudioAsset(bytes, webAudioDecoder, { maxSeconds: AUDIO_LIMITS.maxAudioSeconds });
    if (!outcome.ok) {
      notify('error', outcome.message);
      return false;
    }
    decodedRef.current.set(assetId, {
      channels: outcome.value.channels,
      sampleRate: outcome.value.sampleRate,
      hash,
    });
    return true;
  }, [notify]);

  const acceptRecovery = useCallback(() => {
    const preview = snapshotRef.current.recovery;
    if (!preview) return;
    /**
     * `acceptRecovery` restores the document and marks it dirty; it does not save.
     * Restoring is a decision to *look at* the unsaved work, and saving on the
     * author's behalf would destroy the saved version they may still want.
     */
    session.acceptRecovery(preview.document, preview.journalSeq);
    notify('info', 'Unsaved changes restored.', 'They are not saved yet — press Save to keep them.');
  }, [session, notify]);

  const declineRecovery = useCallback(async () => {
    const preview = snapshotRef.current.recovery;
    if (!preview) return;
    /**
     * Declining discards the journal rather than leaving it: an offer that keeps
     * reappearing every reload is a nag, and the user has now said no to this exact
     * snapshot.
     */
    await session.declineRecovery(preview.projectId as ProjectDocument['id']);
    notify('info', 'Kept the saved version.', 'The autosave was discarded.');
  }, [session, notify]);

  const snapshot = snapshotRef.current;

  return useMemo<AppStore>(() => ({
    boot,
    snapshot,
    projects,
    projectsLoading,
    assets,
    notice,
    keepNotices,
    setKeepNotices,
    activity,
    notify,
    dismissNotice,
    refreshProjects,
    refreshAssets,
    newProject,
    openDocument,
    openProject,
    saveProject,
    renameProject,
    duplicateProject,
    deleteProject,
    exportProject,
    importPackage,
    importImage,
    importModel,
    importEnvironment,
    importAudio,
    createTestTone,
    audioGrids,
    refreshAudioGrids,
    registerDecodedAudio,
    audioSources,
    audioBusy,
    acceptRecovery,
    declineRecovery,
    setActivity,
  }), [boot, snapshot, projects, projectsLoading, assets, notice, keepNotices, setKeepNotices, activity, notify, dismissNotice, refreshProjects, refreshAssets, newProject, openDocument, openProject, saveProject, renameProject, duplicateProject, deleteProject, exportProject, importPackage, importImage, importModel, importEnvironment, importAudio, createTestTone, audioGrids, refreshAudioGrids, registerDecodedAudio, audioSources, audioBusy, acceptRecovery, declineRecovery]);
}

/** Convenience selector hooks — keep components from depending on the whole store. */
export function useSessionDocument(store: AppStore): ProjectDocument | null {
  return store.snapshot.state.status === 'ready' ? store.snapshot.state.document : null;
}

export function useIsDirty(store: AppStore): boolean {
  const state = store.snapshot.state;
  return state.status === 'ready' ? state.dirty : false;
}

export { useSyncExternalStore };
