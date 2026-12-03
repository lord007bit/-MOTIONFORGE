/**
 * The export queue, as React state.
 *
 * ## What this hook owns, and what it refuses to own
 *
 * It owns: the capability probe, the `RenderQueue`, the job history that survives a reload, the
 * runner wiring, and handing finished bytes to the browser's download path.
 *
 * It does **not** own: any pixel decision. It builds a `FrameSource` through
 * `createAppFrameSource` and hands it to `@mf/export`'s runner. If an export is the wrong colour or
 * the wrong size, the fix belongs in the renderer or the runner, not here.
 *
 * ## Three behaviours that are deliberate and look like omissions
 *
 * **1. A reload cannot resume an export.** `saveQueue` persists history; a job that was `running`
 * when the page died is reconciled to `cancelled` with its progress intact. Inventing a "resume"
 * would mean pretending the encoder's state survived the page, which it cannot. The queue says what
 * happened rather than what would have been convenient.
 *
 * **2. Output bytes are not persisted.** A 4K export is tens of megabytes. `queue-store.ts` keeps the
 * artifact's name, size and digest; the bytes go straight to a `Blob` and, if the user chooses, to
 * their disk. A queue restored from a previous session therefore shows "12 MB, sha abc123" and no
 * download button, which is the truth.
 *
 * **3. Capability detection runs once, at mount, and its failure is a state.** If
 * `VideoEncoder.isConfigSupported` throws, the panel shows the reason and offers no video buttons.
 * It does not retry in a loop and it does not offer a format that would fail on click — the OQ-5
 * decision, enforced in the UI rather than in a document.
 */
import { workAreaExportRange } from '../commands/transportCommands.js';
import { createExportArtifactStore } from './export-artifacts.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  RenderQueue,
  createExportJob,
  createJobRunner,
  detectEncodingCapabilities,
  createCanvasImageEncoder,
  decodeImageBytes,
  createVideoDecodeSession,
  saveQueue,
  loadQueue,
  QUEUE_STORAGE_KEY,
  zipArchiveName,
  type EncodingCapabilities,
  type ExportAudioCodec,
  type ExportContainer,
  type ExportJob,
  type ExportKind,
  type ExportSettings,
  type ExportVideoCodec,
  type QueueSnapshot,
  type QueueStorage,
} from '@mf/export';
import type { ProjectDocument } from '@mf/doc';
import { primaryComposition } from '@mf/doc';
import { mixdown, type MixdownSource } from './audio-mixdown.js';
import { compositionAudio, rebaseAudio } from './composition-audio.js';
import type { ImagePixelSource, Scene3DEnvironmentSource, Scene3DModelSource } from '@mf/eval';
import type { RendererClient } from '../renderer/RendererClient.js';
import { createAppFrameSource, type ExportRuntimeOptions } from './export-runtime.js';
import { browserFolderPicker, browserSavePicker, openFolderFileStream, openHandleStream, pickFolderTarget, pickZipTarget, type FolderHandle, type FolderPicker, type SaveFileHandle, type SavePicker } from './export-sink.js';

/** The request shape the panel emits: an intent, not a full settings object. */
export interface ExportRequest {
  readonly kind: ExportKind;
  readonly videoCodec?: ExportVideoCodec;
  readonly withAudio: boolean;
  /**
   * Video (R7.3): the container, WebM when absent (every request before R7), and the audio codec
   * when `withAudio` — Opus when absent, which is what WebM carries.
   */
  readonly container?: ExportContainer;
  readonly audioCodec?: ExportAudioCodec;
  /** Sequence (R7.4): one ZIP, or one file per frame (absent). */
  readonly packaging?: 'files' | 'zip';
  /** ZIP only: ask for a file and write the archive to it as it is made (R7.4/R7.6). */
  readonly saveToDisk?: boolean;
  readonly scale: number;
  /**
   * The composition to export (R3.7). Omitted means the project's first composition, which is
   * what every request meant before compositions could be chosen.
   */
  readonly compositionId?: string;
  /**
   * Which frames (R4.5): the whole composition (default) or its work area. A composition without a
   * work area exports whole either way.
   */
  readonly range?: 'composition' | 'workArea' | { readonly startFrame: number; readonly frameCount: number };
  /** Still only (R7.5): the frame to export. Absent = the first frame of `range`. */
  readonly stillFrame?: number;
}

export interface ExportController {
  readonly capabilities: EncodingCapabilities | null;
  readonly capabilitiesError: string | null;
  readonly jobs: readonly ExportJob[];
  readonly activeJobId: string | null;
  /** Resolves once the job is queued (after the save picker, when one was asked for). */
  readonly enqueue: (request: ExportRequest) => Promise<void>;
  /** Job id → where its file was written, for jobs that streamed to disk. */
  readonly savedTo: ReadonlyMap<string, string>;
  /** Whether "save to disk as it is written" can be offered (the save picker exists). */
  readonly canStreamToDisk: boolean;
  /** Whether "save to a folder as they are written" can be offered (the folder picker exists, R7.6). */
  readonly canStreamToFolder: boolean;
  /** Open a finished single image or video in a new tab (R7 UX track). */
  readonly open: (jobId: string) => void;
  readonly cancel: (jobId: string) => void;
  readonly download: (jobId: string, fileName: string) => void;
  readonly clearFinished: () => void;
  /** Why the queue could not be restored, when it could not. Shown once, then dismissed. */
  readonly restoreNotice: string | null;
  readonly dismissRestoreNotice: () => void;
}

/**
 * `localStorage` behind the narrow `QueueStorage` interface.
 *
 * Wrapped rather than passed directly for two reasons: `localStorage` throws on access in a
 * partitioned iframe (the app's own preview runs in one), and a throw inside a queue callback would
 * abort an export that is otherwise fine. Every failure degrades to "this session only".
 */
function safeStorage(): QueueStorage {
  const memory = new Map<string, string>();
  const usable = (): boolean => {
    try {
      const probe = '__mf_probe__';
      window.localStorage.setItem(probe, probe);
      window.localStorage.removeItem(probe);
      return true;
    } catch {
      return false;
    }
  };
  const available = typeof window !== 'undefined' && usable();
  return {
    getItem: (key) => {
      try {
        return available ? window.localStorage.getItem(key) : (memory.get(key) ?? null);
      } catch {
        return memory.get(key) ?? null;
      }
    },
    setItem: (key, value) => {
      try {
        if (available) window.localStorage.setItem(key, value);
        else memory.set(key, value);
      } catch {
        memory.set(key, value);
      }
    },
    removeItem: (key) => {
      try {
        if (available) window.localStorage.removeItem(key);
        memory.delete(key);
      } catch {
        memory.delete(key);
      }
    },
  };
}

export interface UseExportOptions {
  readonly project: ProjectDocument | null;
  /** The worker client. `null` until the preview has attached and the device exists. */
  readonly renderer: RendererClient | null;
  readonly imagePixels: ImagePixelSource;
  /** Parsed 3D models (R6.5): the same map the viewport and the preview render. */
  readonly models?: Scene3DModelSource;
  /** Decoded environment maps (R6.7): the same map the viewport and the preview render. */
  readonly environments?: Scene3DEnvironmentSource;
  readonly textUnavailable: ReadonlyMap<string, string> | undefined;
  readonly onNotice?: (tone: 'info' | 'success' | 'warning' | 'error', message: string) => void;
  /**
   * Decoded audio, for a video export that asked for a soundtrack.
   *
   * A function rather than a map because the decode happens lazily and may change between enqueue
   * and run; reading it at run time keeps the export honest about what was available then.
   */
  readonly audioSources?: () => ReadonlyMap<string, MixdownSource>;
  /**
   * Renders 3D layers for export.
   *
   * Optional so the hook stays usable in tests that only exercise stills and video of 2-D content.
   * When absent, an export still **reports** every 3D layer as skipped — the honest outcome — but
   * when present the layers are rendered and the file contains them.
   */
  readonly render3d?: ExportRuntimeOptions['render3d'];
  /** The save picker; the browser's by default. Tests inject a fake. */
  readonly savePicker?: SavePicker | null;
  /** The folder picker; the browser's by default. Tests inject a fake. */
  readonly folderPicker?: FolderPicker | null;
}

export function useExport(options: UseExportOptions): ExportController {
  const { project, renderer, imagePixels, models, environments, textUnavailable, onNotice, audioSources, render3d } = options;
  const savePicker = options.savePicker === undefined ? browserSavePicker() : options.savePicker;
  const savePickerRef = useRef(savePicker);
  savePickerRef.current = savePicker;
  /** Picked files, per job, until the job opens its stream (R7.4). */
  const handlesRef = useRef(new Map<string, SaveFileHandle>());
  const folderPicker = options.folderPicker === undefined ? browserFolderPicker() : options.folderPicker;
  const folderPickerRef = useRef(folderPicker);
  folderPickerRef.current = folderPicker;
  /** Picked folders, per job, for the whole job: every frame of a separate-file sequence opens a file in it (R7.6). */
  const foldersRef = useRef(new Map<string, FolderHandle>());
  /** Object URLs of files opened in a tab, per job; revoked when the job is cleared, not before, so a video tab can still seek. */
  const openedRef = useRef(new Map<string, string>());
  const [savedTo, setSavedTo] = useState<ReadonlyMap<string, string>>(new Map());

  const [capabilities, setCapabilities] = useState<EncodingCapabilities | null>(null);
  const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<QueueSnapshot>({ jobs: [], activeId: null, pendingCount: 0 });
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);

  /**
   * The queue and the artifact bytes, both in refs.
   *
   * The bytes cannot live in React state: a React state update that carried a `Uint8Array` of tens
   * of megabytes would be re-created on every render and compared by reference, and the queue
   * re-renders on every progress tick. A `Map` in a ref is the right home for binary output that
   * only the download button reads.
   */
  /**
   * The notice callback, reachable from the runner — which is constructed once, in an effect with no
   * dependencies. Passing the callback directly would capture the first render's closure and report
   * through a stale store.
   */
  const onNoticeRef = useRef(onNotice);
  onNoticeRef.current = onNotice;

  const queueRef = useRef<RenderQueue | null>(null);
  const bytesRef = useRef(createExportArtifactStore());
  const storageRef = useRef<QueueStorage | null>(null);

  /** Latest props, read at job-run time rather than captured at enqueue time. */
  const liveRef = useRef({ project, renderer, imagePixels, models, environments, textUnavailable, audioSources });
  liveRef.current = { project, renderer, imagePixels, models, environments, textUnavailable, audioSources };

  // ---- capability probe -----------------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    void detectEncodingCapabilities({ width: 1920, height: 1080 })
      .then((caps) => {
        if (cancelled) return;
        setCapabilities(caps);
        setCapabilitiesError(null);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        /**
         * `isConfigSupported` throws in some browsers rather than resolving `supported: false`, and
         * the throw is often about a *particular* configuration. Reporting it as "capabilities
         * could not be determined" is honest; falling back to "assume VP9 works" is not, because
         * the panel would then offer a button whose failure the user would read as a bug in export.
         */
        setCapabilities(null);
        setCapabilitiesError(error instanceof Error ? error.message : String(error));
      });
    return () => { cancelled = true; };
  }, []);

  // ---- queue construction ---------------------------------------------------------------------
  useEffect(() => {
    const storage = safeStorage();
    storageRef.current = storage;

    /**
     * The runner is built once and reads `liveRef`, so a job always renders the document as it is
     * *when the job runs*. Reading it at enqueue time would export a stale document if the user kept
     * editing while the job sat in the queue — and the queue is serial, so that window is real.
     */
    const runner = createJobRunner({
      createSource: async (settings) => {
        const { project: current, renderer: client, imagePixels: pixels, models: parsedModels, environments: decodedEnvironments, textUnavailable: missing } = liveRef.current;
        if (!current) throw new Error('no project is open, so there is nothing to export');
        if (!client) throw new Error('the renderer is not ready yet; the first preview frame initialises it');
        return createAppFrameSource(current, {
          renderer: client,
          compositionId: settings.compositionId,
          scale: settings.scale,
          startFrame: settings.startFrame,
          frameCount: settings.kind === 'still' ? 1 : settings.frameCount,
          imagePixels: pixels,
          ...(parsedModels === undefined ? {} : { models: parsedModels }),
          ...(decodedEnvironments === undefined ? {} : { environments: decodedEnvironments }),
          ...(missing === undefined ? {} : { textUnavailable: missing }),
          ...(render3d === undefined ? {} : { render3d }),
        });
      },
      /**
       * The audio bed for a video export.
       *
       * The runner distinguishes three cases and this function must respect the difference:
       * `null` means the composition genuinely has no audio (a video-only export was always going
       * to be video-only), whereas a *failure* to produce a requested bed must throw, so the job
       * fails rather than silently shipping a silent file labelled "+ audio". Returning an empty
       * bed here would be the dishonest middle ground.
       */
      resolveAudio: async (settings, source) => {
        const { project: current, audioSources: readSources } = liveRef.current;
        if (!current) throw new Error('no project is open, so there is no audio to mix');
        /**
         * R7.7: only the exported composition's clips and its precomps' (at their placements), in
         * its frames. The bed starts at the export's first frame (R4.5: a work area need not start
         * at 0), so everything is re-based to it.
         */
        const clips = rebaseAudio(compositionAudio(current, settings.compositionId), settings.startFrame).map((p) => ({
          assetId: p.assetId,
          startFrame: p.startFrame,
          gain: p.gain,
          muted: p.muted,
          ...(p.fromFrame === undefined ? {} : { fromFrame: p.fromFrame }),
          ...(p.toFrame === undefined ? {} : { toFrame: p.toFrame }),
        }));
        if (clips.length === 0) return null;
        const sources = readSources?.() ?? new Map<string, MixdownSource>();
        /**
         * 48 kHz stereo: what the browser's Opus encoder is configured for everywhere else in this
         * build. Asking for the source's own rate would mean a resample per clip and a muxer whose
         * declared rate depends on which file happened to be placed first.
         */
        const mixed = mixdown({
          clips,
          sources,
          fps: source.fps,
          frameCount: source.frameCount,
          sampleRate: 48_000,
          channels: 2,
        });
        if (mixed.frames === 0) return null;
        if (mixed.skipped.length > 0) {
          onNoticeRef.current?.(
            'warning',
            `${String(mixed.skipped.length)} audio clip${mixed.skipped.length === 1 ? '' : 's'} could not be included in the export.`,
          );
        }
        return { samples: mixed.samples, sampleRate: 48_000, channels: 2 };
      },
      imageEncoder: createCanvasImageEncoder(),
      decodeImage: decodeImageBytes,
      createVideoDecoder: createVideoDecodeSession,
      rendererName: 'app render worker (WebGPU)',
    });

    const queue = new RenderQueue({
      runner,
      /**
       * Produced files are retained up to the owner-approved 128 MiB cap, until cleared.
       *
       * In memory rather than in the byte store on purpose: an export is a transient artifact and
       * writing a 200 MB file into the project's storage would compete with the autosave for quota
       * and make a backup enormous. The consequence — a reload loses the bytes, not the history — is
       * stated in the queue and in the download handler.
       */
      onFile: (jobId, file) => { bytesRef.current.append(jobId, file); },
      /**
       * A ZIP the user chose to save to disk streams into the picked file; anything else returns
       * `null` and is built in memory under the cap.
       */
      openStream: async (jobId, file) => {
        const folder = foldersRef.current.get(jobId);
        if (folder) {
          const stream = await openFolderFileStream(folder, file.fileName);
          setSavedTo((prev) => (prev.has(jobId) ? prev : new Map(prev).set(jobId, `${folder.name}/`)));
          return stream;
        }
        const handle = handlesRef.current.get(jobId);
        if (!handle) return null;
        handlesRef.current.delete(jobId);
        const stream = await openHandleStream(handle);
        setSavedTo((prev) => new Map(prev).set(jobId, handle.name));
        return stream;
      },
      onChange: (next) => {
        setSnapshot(next);
        /**
         * Persisted on every change rather than on a timer.
         *
         * A progress tick is the only thing that moves during a long export, so a debounce would
         * lose exactly the record that makes a crashed export diagnosable. The write is a few
         * hundred bytes of JSON into `localStorage`.
         */
        const store = storageRef.current;
        if (store) {
          try {
            saveQueue(store, queue.runIdentifier, next.jobs, Date.now());
          } catch {
            /* A full or blocked store loses history, not the export. */
          }
        }
      },
    });
    queueRef.current = queue;

    // ---- restore the previous session's history ------------------------------------------------
    const loaded = loadQueue(storage);
    if (!loaded.ok) {
      setRestoreNotice(loaded.reason);
    } else if (loaded.jobs.length > 0) {
      /**
       * Jobs left `running` by a closed page become `cancelled`, and the wording says why. They are
       * seeded into the queue so the list is continuous across a reload; they are terminal, so the
       * queue never tries to run them.
       */
      const reconciled = RenderQueue.reconcileAbandoned(loaded.jobs, Date.now());
      const abandoned = reconciled.filter((job, i) => job.state !== loaded.jobs[i]!.state).length;
      queue.seed(reconciled);
      if (abandoned > 0) {
        setRestoreNotice(
          `${String(abandoned)} export${abandoned === 1 ? ' was' : 's were'} interrupted when this page was last closed and cannot be resumed. Export again to produce the file.`,
        );
      }
    }

    return () => {
      /**
       * On unmount every in-flight job is cancelled rather than abandoned: the worker is about to be
       * torn down, and a job left `running` would be persisted as running and reported as abandoned
       * on the next load. Cancelling records what actually happened.
       */
      queue.cancelAll();
      queueRef.current = null;
    };
  }, []);

  // ---- enqueue ---------------------------------------------------------------------------------
  const enqueue = useCallback(
    async (request: ExportRequest): Promise<void> => {
      const { project: current } = liveRef.current;
      const queue = queueRef.current;
      if (!current || !queue) return;
      const composition = request.compositionId === undefined
        ? primaryComposition(current)
        : current.compositions.find((c) => c.id === request.compositionId);
      if (!composition) {
        onNotice?.('error', request.compositionId === undefined
          ? 'This project has no composition to export.'
          : 'That composition no longer exists. Choose another one to export.');
        return;
      }

      const duration = composition.settings.durationFrames;
      let frames: { startFrame: number; frameCount: number } =
        request.range === 'workArea'
          ? workAreaExportRange(composition)
          : typeof request.range === 'object'
            ? { startFrame: request.range.startFrame, frameCount: request.range.frameCount }
            : { startFrame: 0, frameCount: duration };
      if (request.kind === 'still') frames = { startFrame: request.stillFrame ?? frames.startFrame, frameCount: 1 };
      const { startFrame, frameCount } = frames;
      /** Checked here as well as in the panel: a range outside the composition renders frames that do not exist. */
      if (!Number.isInteger(startFrame) || !Number.isInteger(frameCount) || startFrame < 0 || frameCount < 1 || startFrame + frameCount > duration) {
        onNotice?.('error', `Frames ${String(startFrame)}–${String(startFrame + frameCount - 1)} are not all inside “${composition.name}” (0–${String(duration - 1)}).`);
        return;
      }

      const container: ExportContainer = request.container ?? 'webm';
      const zip = request.kind === 'sequence' && request.packaging === 'zip';
      const settings: ExportSettings = {
        kind: request.kind,
        format: request.kind === 'video' ? container : 'png',
        compositionId: composition.id as string,
        scale: request.scale,
        startFrame,
        frameCount,
        ...(request.kind === 'video' && request.videoCodec ? { videoCodec: request.videoCodec } : {}),
        /**
         * The audio codec when the operator asked for a soundtrack, `null` when they did not.
         *
         * `null` is a *choice*, not a missing value: the runner distinguishes "video only" from
         * "audio requested but unavailable" by this field. Offering a "+ audio" button and then
         * quietly dropping the flag — which the first version of this hook did — produces exactly
         * the file OQ-5 forbids: a silent video the operator believes has sound. If the composition
         * turns out to have no clips, `resolveAudio` returns `null` and the job **fails** with a
         * sentence saying so.
         */
        ...(request.kind === 'video' ? { audioCodec: request.withAudio ? (request.audioCodec ?? 'opus') : null } : {}),
        ...(zip ? { packaging: 'zip' as const } : {}),
      };

      const id = `job-${String(Date.now())}-${String(Math.random()).slice(2, 8)}`;
      /**
       * The picker is asked first, before anything awaits, so the click's user activation still
       * holds. Cancelling the picker cancels the export; a browser without one builds in memory.
       */
      if (zip && request.saveToDisk) {
        const outcome = await pickZipTarget(savePickerRef.current, zipArchiveName(settings.compositionId, startFrame, frameCount));
        if (outcome.kind === 'cancelled') {
          onNotice?.('info', 'Export not started: no file was chosen.');
          return;
        }
        if (outcome.kind === 'picked') handlesRef.current.set(id, outcome.handle);
        else onNotice?.('warning', `Saving as it is written is not available (${outcome.reason}).`);
      } else if (request.kind === 'sequence' && !zip && request.saveToDisk) {
        const outcome = await pickFolderTarget(folderPickerRef.current);
        if (outcome.kind === 'cancelled') {
          onNotice?.('info', 'Export not started: no folder was chosen.');
          return;
        }
        if (outcome.kind === 'picked') foldersRef.current.set(id, outcome.folder);
        else onNotice?.('warning', `Saving into a folder is not available (${outcome.reason}).`);
      }

      const job = createExportJob(id, settings, Date.now());
      const label = request.kind === 'video' ? 'Video' : request.kind === 'still' ? 'Still' : 'Sequence';
      void queue.enqueue(job).then((finished) => {
        handlesRef.current.delete(id);
        foldersRef.current.delete(id);
        if (finished.state === 'succeeded') {
          onNotice?.('success', `${label} export finished.`);
        } else if (finished.state === 'failed') {
          onNotice?.('error', `Export failed: ${finished.failure?.message ?? 'unknown reason'}`);
        }
      });
    },
    [onNotice],
  );

  const cancel = useCallback((jobId: string) => {
    queueRef.current?.cancel(jobId);
  }, []);

  /**
   * Hand a finished artifact to the browser.
   *
   * The bytes are fetched by re-running nothing: the artifact was kept in `bytesRef` when the job
   * succeeded. If it is absent — the usual case after a reload, because bytes are not persisted —
   * the caller is told to export again rather than being given a broken download.
   */
  const download = useCallback(
    (jobId: string, fileName: string) => {
      const held = bytesRef.current.get(jobId);
      const onDisk = savedTo.get(jobId);
      if (!held && onDisk) {
        onNotice?.('info', `That export was written straight to “${onDisk}” as it was made; there is nothing more to save.`);
        return;
      }
      if (!held) {
        onNotice?.(
          'warning',
          'Those export bytes are no longer in memory — they are not saved between sessions. Export again to produce the file.',
        );
        return;
      }
      /**
       * A sequence exported as separate files is saved as N downloads, staggered (choose ZIP
       * packaging for one file, R7.4). Staggering matters: a browser that receives twenty
       * `click()` calls in one task drops most of them, so each save is its own task.
       */
      held.files.forEach((file, index) => {
        const target = held.files.length === 1 ? fileName : file.fileName;
        window.setTimeout(() => {
          const blob = new Blob([file.bytes as unknown as BlobPart], { type: file.mimeType });
          const url = URL.createObjectURL(blob);
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = target;
          anchor.rel = 'noopener';
          document.body.append(anchor);
          anchor.click();
          anchor.remove();
          /**
           * Revoked on a delay rather than immediately: revoking synchronously cancels the download
           * in some browsers, and never revoking pins the whole file in memory for the tab's life.
           */
          setTimeout(() => { URL.revokeObjectURL(url); }, 10_000);
        }, index * 120);
      });
    },
    [onNotice, savedTo],
  );

  /**
   * Open a finished image or video in a new tab (R7 UX track: download/open actions). The tab shows
   * the exported file itself, from memory. The URL lives until the job is cleared, because a video
   * tab keeps reading it while it plays and seeks.
   */
  const open = useCallback(
    (jobId: string) => {
      const held = bytesRef.current.get(jobId);
      if (!held || held.files.length !== 1) {
        onNotice?.('warning', 'That export is no longer in memory, so it cannot be opened. Export again to see it.');
        return;
      }
      let url = openedRef.current.get(jobId);
      if (!url) {
        const file = held.files[0]!;
        url = URL.createObjectURL(new Blob([file.bytes as unknown as BlobPart], { type: file.mimeType }));
        openedRef.current.set(jobId, url);
      }
      if (!window.open(url, '_blank')) onNotice?.('warning', 'The browser blocked the new tab. Allow pop-ups for this page, or use Save.');
    },
    [onNotice],
  );

  const clearFinished = useCallback(() => {
    const queue = queueRef.current;
    if (!queue) return;
    const finished = queue.snapshot().jobs.filter((j) => j.state !== 'running' && j.state !== 'queued');
    for (const job of finished) {
      queue.remove(job.id);
      bytesRef.current.delete(job.id);
      const url = openedRef.current.get(job.id);
      if (url) { URL.revokeObjectURL(url); openedRef.current.delete(job.id); }
    }
    const store = storageRef.current;
    if (store) {
      if (queue.snapshot().jobs.length === 0) store.removeItem(QUEUE_STORAGE_KEY);
    }
  }, []);

  return useMemo(
    () => ({
      capabilities,
      capabilitiesError,
      jobs: snapshot.jobs,
      activeJobId: snapshot.activeId,
      enqueue,
      savedTo,
      canStreamToDisk: savePicker !== null,
      canStreamToFolder: folderPicker !== null,
      open,
      cancel,
      download,
      clearFinished,
      restoreNotice,
      dismissRestoreNotice: () => { setRestoreNotice(null); },
    }),
    [capabilities, capabilitiesError, snapshot, enqueue, savedTo, savePicker, folderPicker, cancel, download, open, clearFinished, restoreNotice],
  );
}
