/**
 * Parsed 3D models, held for every renderer (R6.5).
 *
 * The model counterpart of `useDecodedImages`: keyed by asset id, parsed once from the byte store,
 * published as a fresh `Map` whenever it changes, and every failure kept as a sentence. The same map
 * goes to the 3D viewport, the composition preview and export, which is what makes the three agree
 * about a model — they render the same parsed data, not three parses of it.
 *
 * Parsed models are plain arrays (no three.js objects), so holding them here keeps ADR-0006 intact.
 * Decoded HDR environment maps (R6.7) are held by the same generic cache, for the same reasons.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Scene3DEnvironmentSource, Scene3DModelSource } from '@mf/eval';
import type { Scene3DEnvironmentIr, Scene3DModelIr } from '@mf/ir';
import type { ByteStore } from '@mf/persistence';
import { parseModelAsset } from '../platform/models.js';
import { parseEnvironmentAsset } from '../platform/environments.js';

const BYTES_PREFIX = 'asset-bytes:';

/** Parses one stored asset's bytes; the message is shown to the author as is. */
type AssetParser<T> = (bytes: Uint8Array, assetId: string) => Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string }>;

interface DecodedAssets<T> {
  readonly map: ReadonlyMap<string, T>;
  readonly problems: Readonly<Record<string, string>>;
  readonly version: number;
  load: (assets: readonly { readonly id: string; readonly name: string }[]) => Promise<void>;
}

export interface DecodedModels {
  readonly models: Scene3DModelSource;
  /** Asset id → why it could not be parsed. */
  readonly problems: Readonly<Record<string, string>>;
  readonly version: number;
  load: (assets: readonly { readonly id: string; readonly name: string }[]) => Promise<void>;
}

const parseModelBytes: AssetParser<Scene3DModelIr> = async (bytes, id) => {
  const parsed = await parseModelAsset(bytes, id);
  return parsed.ok ? { ok: true, value: parsed.model } : parsed;
};

const parseEnvironmentBytes: AssetParser<Scene3DEnvironmentIr> = async (bytes, id) => {
  const parsed = await parseEnvironmentAsset(bytes, id);
  return parsed.ok ? { ok: true, value: parsed.environment } : parsed;
};

export function useDecodedModels(byteStore: ByteStore): DecodedModels {
  const decoded = useDecodedAssets(byteStore, parseModelBytes);
  return { models: decoded.map, problems: decoded.problems, version: decoded.version, load: decoded.load };
}

export interface DecodedEnvironments {
  readonly environments: Scene3DEnvironmentSource;
  /** Asset id → why it could not be decoded. */
  readonly problems: Readonly<Record<string, string>>;
  readonly version: number;
  load: (assets: readonly { readonly id: string; readonly name: string }[]) => Promise<void>;
}

/** Decoded HDR environment maps (R6.7), held exactly as models are, for the same three consumers. */
export function useDecodedEnvironments(byteStore: ByteStore): DecodedEnvironments {
  const decoded = useDecodedAssets(byteStore, parseEnvironmentBytes);
  return { environments: decoded.map, problems: decoded.problems, version: decoded.version, load: decoded.load };
}

function useDecodedAssets<T>(byteStore: ByteStore, parse: AssetParser<T>): DecodedAssets<T> {
  const cache = useRef(new Map<string, T>());
  const inFlight = useRef(new Set<string>());
  const [map, setMap] = useState<ReadonlyMap<string, T>>(() => new Map());
  const [problems, setProblems] = useState<Readonly<Record<string, string>>>({});
  const [version, setVersion] = useState(0);

  const load = useCallback(async (assets: readonly { readonly id: string; readonly name: string }[]) => {
    const pending = assets.filter((a) => !cache.current.has(a.id) && !inFlight.current.has(a.id));
    if (pending.length === 0) return;
    let changed = false;
    for (const asset of pending) {
      inFlight.current.add(asset.id);
      try {
        const bytes = await byteStore.get(`${BYTES_PREFIX}${asset.id}`);
        if (!bytes) {
          setProblems((p) => ({ ...p, [asset.id]: `“${asset.name}” is listed but its bytes are gone — re-import the file.` }));
          continue;
        }
        const parsed = await parse(bytes, asset.id);
        if (!parsed.ok) {
          setProblems((p) => ({ ...p, [asset.id]: `“${asset.name}”: ${parsed.message}` }));
          continue;
        }
        cache.current.set(asset.id, parsed.value);
        setProblems((p) => {
          if (!(asset.id in p)) return p;
          const next = { ...p };
          delete next[asset.id];
          return next;
        });
        changed = true;
      } catch (cause) {
        setProblems((p) => ({ ...p, [asset.id]: `“${asset.name}”: ${(cause as Error).message}` }));
      } finally {
        inFlight.current.delete(asset.id);
      }
    }
    if (changed) {
      setMap(new Map(cache.current));
      setVersion((v) => v + 1);
    }
  }, [byteStore, parse]);

  useEffect(() => () => {
    cache.current.clear();
    inFlight.current.clear();
  }, []);

  return { map, problems, version, load };
}
