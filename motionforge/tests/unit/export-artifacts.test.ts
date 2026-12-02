import { expect, it } from 'vitest';
import { createExportArtifactStore, EXPORT_RETENTION_BYTES } from '../../apps/motionforge/src/app/export-artifacts.js';
const file=(size:number)=>({fileName:'frame.png',mimeType:'image/png',bytes:new Uint8Array(size)});
it('retention budget is the owner-approved 128 MiB',()=>expect(EXPORT_RETENTION_BYTES).toBe(134217728));
it('rejects overflow across jobs without dropping earlier files',()=>{const s=createExportArtifactStore(8);s.append('a',file(5));expect(()=>s.append('b',file(4))).toThrow(/Save and clear/);expect(s.bytesHeld).toBe(5);expect(s.get('a')?.files).toHaveLength(1);expect(s.get('b')).toBeUndefined();});
it('bounds a sequence and releases exactly its retained bytes on clear',()=>{const s=createExportArtifactStore(8);s.append('a',file(4));s.append('a',file(4));expect(()=>s.append('a',file(1))).toThrow();s.delete('a');s.delete('a');expect(s.bytesHeld).toBe(0);s.append('b',file(8));expect(s.bytesHeld).toBe(8);});
it('does not retain an oversized backing allocation through a small subarray',()=>{const s=createExportArtifactStore(8),original=new Uint8Array(100);s.append('a',{...file(0),bytes:original.subarray(0,4)});expect(s.get('a')?.bytes.buffer.byteLength).toBe(4);original[0]=255;expect(s.get('a')?.bytes[0]).toBe(0);});
/**
 * BUG-56: every delivered file was copied (`bytes.slice()`) on its way into the store, so a finished
 * export briefly needed twice its size, and the in-memory ZIP three times (its chunks, the joined
 * archive, and this copy). Found by the R7.6 harness: a 95.6 MiB in-memory archive peaked 296 MiB
 * over the baseline. A file that owns its whole buffer is taken over, not copied; a view into a
 * larger buffer is still copied, so the store never pins the larger allocation (the test above).
 */
it('takes over a file that owns its whole buffer instead of copying it (BUG-56)',()=>{const s=createExportArtifactStore(16),bytes=new Uint8Array(8);s.append('a',{...file(0),bytes});expect(s.get('a')?.bytes.buffer).toBe(bytes.buffer);expect(s.bytesHeld).toBe(8);});
it('still copies a view that starts inside its buffer, even when it runs to the end (BUG-56)',()=>{const s=createExportArtifactStore(16),original=new Uint8Array(12);s.append('a',{...file(0),bytes:original.subarray(4)});expect(s.get('a')?.bytes.buffer).not.toBe(original.buffer);expect(s.get('a')?.bytes.buffer.byteLength).toBe(8);});
