/** Retained encoded files only; encoder temporaries and download Blobs are separate allocations. */
export const EXPORT_RETENTION_BYTES = 128 * 1024 * 1024;
export interface EncodedFile { readonly fileName: string; readonly mimeType: string; readonly bytes: Uint8Array }
export interface RetainedExport { readonly files: EncodedFile[]; readonly fileName: string; readonly mimeType: string; readonly bytes: Uint8Array }
export function createExportArtifactStore(limit = EXPORT_RETENTION_BYTES) {
  const jobs = new Map<string, RetainedExport>();
  let total = 0;
  return {
    get bytesHeld() { return total; },
    get: (id: string) => jobs.get(id),
    append(id: string, file: EncodedFile): void {
      if (file.bytes.byteLength > limit - total) throw new Error('Export retention budget exceeded. Save and clear finished jobs, then export again.');
      /**
       * A file that owns its whole buffer is taken over: `deliverFile` hands ownership to the sink,
       * and every runner delivers a buffer it made for that file. Copying it (as before BUG-56)
       * doubled the memory of every finished export. A view into a larger buffer is still copied,
       * so the store never pins the larger allocation behind a small file.
       */
      const ownsBuffer = file.bytes.byteOffset === 0 && file.bytes.byteLength === file.bytes.buffer.byteLength;
      const copy = { ...file, bytes: ownsBuffer ? file.bytes : file.bytes.slice() };
      const held = jobs.get(id);
      if (held) held.files.push(copy);
      else jobs.set(id, { ...copy, files: [copy] });
      total += copy.bytes.byteLength;
    },
    delete(id: string): void {
      const held = jobs.get(id);
      if (held) { total -= held.files.reduce((sum, f) => sum + f.bytes.byteLength, 0); jobs.delete(id); }
    },
  };
}
