/**
 * R7.4 / R7.6: a ZIP saved to disk is written to the picked file as it is made, read back from that
 * file for verification, and aborted (not left half-written as if complete) when the export fails.
 */
import { describe, expect, it, vi } from 'vitest';
import { ZipWriter, readZip, zipSourceFromBlob } from '@mf/export';
import { browserFolderPicker, openFolderFileStream, openHandleStream, pickFolderTarget, pickZipTarget, type FolderHandle, type SaveFileHandle } from '../../apps/motionforge/src/app/export-sink.js';

function fakeHandle(name = 'master.zip', readable = true) {
  const chunks: Uint8Array[] = [];
  const state = { closed: false, aborted: null as unknown };
  const handle: SaveFileHandle = {
    name,
    createWritable: async () => ({
      write: async (data: Uint8Array) => { chunks.push(data.slice()); },
      close: async () => { state.closed = true; },
      abort: async (reason?: unknown) => { state.aborted = reason; },
    }),
    ...(readable ? { getFile: async () => new Blob(chunks as BlobPart[]) } : {}),
  };
  return { handle, chunks, state };
}

describe('pickZipTarget', () => {
  it('suggests the archive name and accepts only .zip', async () => {
    const { handle } = fakeHandle();
    const picker = vi.fn(async () => handle);
    expect(await pickZipTarget(picker, 'sequence-main-000-299.zip')).toEqual({ kind: 'picked', handle });
    expect(picker).toHaveBeenCalledWith({ suggestedName: 'sequence-main-000-299.zip', types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }] });
  });

  it('tells a cancelled picker from a missing or failing one', async () => {
    expect(await pickZipTarget(async () => { throw new DOMException('The user aborted a request.', 'AbortError'); }, 'a.zip')).toEqual({ kind: 'cancelled' });
    expect(await pickZipTarget(null, 'a.zip')).toEqual({ kind: 'unavailable', reason: 'this browser has no save picker, so the ZIP is built in memory' });
    expect(await pickZipTarget(async () => { throw new DOMException('Must be handling a user gesture to show a file picker.', 'SecurityError'); }, 'a.zip')).toEqual({ kind: 'unavailable', reason: 'Must be handling a user gesture to show a file picker.' });
  });
});

describe('openHandleStream', () => {
  it('writes each chunk to the file as it comes, and reads the finished archive back', async () => {
    const { handle, chunks, state } = fakeHandle();
    const stream = await openHandleStream(handle);
    expect(stream.destination).toBe('“master.zip”');
    const zip = new ZipWriter({ sink: (bytes) => stream.write(bytes) });
    await zip.addFile('frame-0000.png', new Uint8Array([1, 2, 3]));
    expect(chunks.length).toBeGreaterThan(0); // on disk before the archive is finished
    await zip.addFile('frame-0001.png', new Uint8Array([4, 5]));
    await zip.finish();
    await stream.close();
    expect(state.closed).toBe(true);
    const read = await readZip(zipSourceFromBlob(await stream.readBack!()));
    expect(read.ok).toBe(true);
    expect(read.entries.map((e) => e.name)).toEqual(['frame-0000.png', 'frame-0001.png']);
  });

  it('aborts the file on failure, once, and not after it was closed', async () => {
    const { handle, state } = fakeHandle();
    const stream = await openHandleStream(handle);
    await stream.abort('render failed at frame 12');
    expect(state.aborted).toBe('render failed at frame 12');
    const second = fakeHandle();
    const done = await openHandleStream(second.handle);
    await done.close();
    await done.abort('late');
    expect(second.state.aborted).toBeNull();
  });

  it('a file that cannot be read back offers no readBack, so the runner says it was not re-read', async () => {
    const stream = await openHandleStream(fakeHandle('x.zip', false).handle);
    expect(stream.readBack).toBeUndefined();
  });
});

describe('a folder for a separate-file sequence (R7.6)', () => {
  function fakeFolder(name = 'renders') {
    const written = new Map<string, Uint8Array[]>();
    const folder: FolderHandle = {
      name,
      getFileHandle: async (fileName: string, options?: { create?: boolean }) => {
        if (!options?.create) throw new DOMException('not found', 'NotFoundError');
        const handle = fakeHandle(fileName);
        written.set(fileName, handle.chunks);
        return handle.handle;
      },
    };
    return { folder, written };
  }

  it('asks for a writable folder, and tells a cancelled picker from a missing one', async () => {
    const { folder } = fakeFolder();
    const picker = vi.fn(async () => folder);
    expect(await pickFolderTarget(picker)).toEqual({ kind: 'picked', folder });
    expect(picker).toHaveBeenCalledWith({ mode: 'readwrite' });
    expect(await pickFolderTarget(async () => { throw new DOMException('The user aborted a request.', 'AbortError'); })).toEqual({ kind: 'cancelled' });
    expect(await pickFolderTarget(null)).toEqual({ kind: 'unavailable', reason: 'this browser has no folder picker, so the files are kept in memory until you save them' });
  });

  it('creates each file in the folder, writes it, and reads it back from there', async () => {
    const { folder, written } = fakeFolder();
    const stream = await openFolderFileStream(folder, 'sequence-main-0007.png');
    expect(stream.destination).toBe('“renders”');
    await stream.write(new Uint8Array([1, 2, 3]));
    await stream.close();
    expect(written.get('sequence-main-0007.png')).toEqual([new Uint8Array([1, 2, 3])]);
    const back = await stream.readBack!();
    expect(new Uint8Array(await back.slice(0, back.size).arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('only a browser with showDirectoryPicker offers the folder route', () => {
    expect(browserFolderPicker()).toBeNull(); // no window at all
    vi.stubGlobal('window', {});
    try {
      expect(browserFolderPicker()).toBeNull();
      vi.stubGlobal('window', { showDirectoryPicker: vi.fn() });
      expect(browserFolderPicker()).not.toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });
});
