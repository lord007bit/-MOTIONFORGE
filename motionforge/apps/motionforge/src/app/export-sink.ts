/**
 * Streaming an export to a file the user picks (R7.4, R7.6).
 *
 * The File System Access save picker needs a user gesture, and a queued job runs later, so the
 * picker is shown when the user clicks Export and the handle is kept for the job. When the job
 * opens its stream, bytes go to that file as each frame is finished, so a long sequence never
 * has to fit in the tab's memory. Where the picker does not exist the job builds the ZIP in memory
 * under the in-memory cap, and says so when it passes it.
 */
import type { ExportFileStream } from '@mf/export';

/** The subset of the File System Access API used here, so tests can supply a fake. */
export interface SaveFileHandle {
  readonly name: string;
  createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void>; abort(reason?: unknown): Promise<void> }>;
  getFile?(): Promise<Blob>;
}

export type SavePicker = (options: { suggestedName: string; types: { description: string; accept: Record<string, string[]> }[] }) => Promise<SaveFileHandle>;

/** The browser's save picker, when this page may use it. */
export function browserSavePicker(): SavePicker | null {
  const w = (typeof window === 'undefined' ? undefined : window) as (Window & { showSaveFilePicker?: SavePicker }) | undefined;
  return typeof w?.showSaveFilePicker === 'function' ? w.showSaveFilePicker.bind(w) : null;
}

export type PickOutcome = { readonly kind: 'picked'; readonly handle: SaveFileHandle } | { readonly kind: 'cancelled' } | { readonly kind: 'unavailable'; readonly reason: string };

/** Ask where to save a ZIP. Call synchronously from the click handler (user activation). */
export async function pickZipTarget(picker: SavePicker | null, suggestedName: string): Promise<PickOutcome> {
  if (!picker) return { kind: 'unavailable', reason: 'this browser has no save picker, so the ZIP is built in memory' };
  try {
    const handle = await picker({ suggestedName, types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }] });
    return { kind: 'picked', handle };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return { kind: 'cancelled' };
    return { kind: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
  }
}

/** An `ExportFileStream` writing to a picked file; read back through `getFile()` for verification. */
export async function openHandleStream(handle: SaveFileHandle): Promise<ExportFileStream> {
  const writable = await handle.createWritable();
  let closed = false;
  return {
    destination: `“${handle.name}”`,
    write: (bytes) => writable.write(bytes),
    close: async () => {
      closed = true;
      await writable.close();
    },
    abort: async (reason) => {
      if (closed) return;
      closed = true;
      await writable.abort(reason);
    },
    ...(handle.getFile
      ? {
          readBack: async () => {
            const file = await handle.getFile!();
            return { size: file.size, slice: (start: number, end: number) => file.slice(start, end) };
          },
        }
      : {}),
  };
}

/**
 * A folder for a sequence exported as separate files (R7.6). The folder is picked when the user
 * clicks Start export (user activation) and each frame's file is created in it as the frame is
 * finished, so nothing is held in the tab. Where `showDirectoryPicker` does not exist the files are
 * kept in memory, under the retention budget, until the user saves them.
 */
export interface FolderHandle {
  readonly name: string;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<SaveFileHandle>;
}

export type FolderPicker = (options: { mode: 'readwrite' }) => Promise<FolderHandle>;

/** The browser's folder picker, when this page may use it. */
export function browserFolderPicker(): FolderPicker | null {
  const w = (typeof window === 'undefined' ? undefined : window) as (Window & { showDirectoryPicker?: FolderPicker }) | undefined;
  return typeof w?.showDirectoryPicker === 'function' ? w.showDirectoryPicker.bind(w) : null;
}

export type FolderPickOutcome = { readonly kind: 'picked'; readonly folder: FolderHandle } | { readonly kind: 'cancelled' } | { readonly kind: 'unavailable'; readonly reason: string };

/** Ask for a folder to write a sequence into. Call synchronously from the click handler. */
export async function pickFolderTarget(picker: FolderPicker | null): Promise<FolderPickOutcome> {
  if (!picker) return { kind: 'unavailable', reason: 'this browser has no folder picker, so the files are kept in memory until you save them' };
  try {
    return { kind: 'picked', folder: await picker({ mode: 'readwrite' }) };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return { kind: 'cancelled' };
    return { kind: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
  }
}

/** An `ExportFileStream` for one file created in `folder` (replacing a file of the same name). */
export async function openFolderFileStream(folder: FolderHandle, fileName: string): Promise<ExportFileStream> {
  const handle = await folder.getFileHandle(fileName, { create: true });
  const stream = await openHandleStream(handle);
  return { ...stream, destination: `“${folder.name}”` };
}
