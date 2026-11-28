/**
 * Decoded image assets, held for the preview.
 *
 * ## Why a cache and not "decode on every frame"
 *
 * The preview re-evaluates on every edit. Decoding a 12 MP JPEG through
 * `createImageBitmap` takes tens of milliseconds and allocates a full RGBA copy; at
 * 60 Hz that is the entire frame budget spent re-decoding bytes that have not
 * changed. The cache is keyed by asset id and stores the decoded pixels only.
 *
 * ## Why it reports what it could not decode
 *
 * A layer whose image is missing renders nothing. That is correct — a placeholder
 * drawn in the image's place would look authored. But "nothing" with no explanation
 * is indistinguishable from a bug, so every failure is kept in `problems` and shown
 * in the status area.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ImagePixelSource } from '@mf/eval';
import { decodeImage } from '@mf/project-store';
import type { ByteStore, StorageAdapter } from '@mf/persistence';

const METADATA_PREFIX = 'asset-meta:';
const BYTES_PREFIX = 'asset-bytes:';

interface CachedImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export interface ImageProblems {
  /** Asset id to a one-sentence reason. Rendered in the status bar. */
  readonly [assetId: string]: string;
}

export interface DecodedImages {
  /** The source `evaluateFrame` accepts. Empty until the first decode lands. */
  readonly pixels: ImagePixelSource;
  readonly problems: ImageProblems;
  /** Bumped whenever the source changes, so the preview knows to re-evaluate. */
  readonly version: number;
  /** Decode every asset in the manifest that is not already cached. */
  load: (assetIds: readonly string[]) => Promise<void>;
  forget: (assetId: string) => void;
}

/**
 * @param adapter record store (metadata lives here)
 * @param byteStore payload store (bytes live here)
 *
 * Both are passed in rather than reached for, so the cache can be unit-tested and so
 * this hook never learns what IndexedDB is.
 */
export function useDecodedImages(adapter: StorageAdapter, byteStore: ByteStore): DecodedImages {
  const cache = useRef(new Map<string, CachedImage>());
  const inFlight = useRef(new Set<string>());
  const [pixels, setPixels] = useState<ImagePixelSource>(() => new Map());
  const [problems, setProblems] = useState<ImageProblems>({});
  const [version, setVersion] = useState(0);

  const publish = useCallback(() => {
    // A new Map, not the mutated one: `evaluateFrame` compares by identity when it
    // memoises, and handing back the same object would make an added image invisible.
    setPixels(new Map(cache.current));
    setVersion((v) => v + 1);
  }, []);

  const load = useCallback(
    async (assetIds: readonly string[]) => {
      const pending = assetIds.filter((id) => !cache.current.has(id) && !inFlight.current.has(id));
      if (pending.length === 0) return;

      let changed = false;
      for (const id of pending) {
        inFlight.current.add(id);
        try {
          const metaRecord = await adapter.get(`${METADATA_PREFIX}${id}`);
          if (!metaRecord) {
            setProblems((current) => ({ ...current, [id]: 'The image is not in the media library.' }));
            continue;
          }
          const meta = JSON.parse(metaRecord.value) as { mimeType: string; name: string };
          const bytes = await byteStore.get(`${BYTES_PREFIX}${id}`);
          if (!bytes) {
            setProblems((current) => ({
              ...current,
              [id]: `“${meta.name}” is listed but its bytes are gone — re-import the file.`,
            }));
            continue;
          }
          const decoded = await decodeImage(bytes, meta.mimeType);
          if (!decoded.ok) {
            setProblems((current) => ({ ...current, [id]: decoded.error.message }));
            continue;
          }
          cache.current.set(id, {
            width: decoded.value.width,
            height: decoded.value.height,
            data: decoded.value.data,
          });
          setProblems((current) => {
            if (!(id in current)) return current;
            const next = { ...current };
            delete next[id];
            return next;
          });
          changed = true;
        } catch (cause) {
          setProblems((current) => ({ ...current, [id]: (cause as Error).message }));
        } finally {
          inFlight.current.delete(id);
        }
      }
      if (changed) publish();
    },
    [adapter, byteStore, publish],
  );

  const forget = useCallback((assetId: string) => {
    cache.current.delete(assetId);
    publish();
  }, [publish]);

  /**
   * Drop everything on unmount. The pixels are the largest thing this app holds, and
   * a stale cache across a project switch could serve one project's image for
   * another's id.
   */
  useEffect(() => () => {
    cache.current.clear();
    inFlight.current.clear();
  }, []);

  return { pixels, problems, version, load, forget };
}
