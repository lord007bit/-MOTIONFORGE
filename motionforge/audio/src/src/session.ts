/**
 * The grid cache.
 *
 * ## What it caches and what it refuses to cache
 *
 * It caches `FeatureGrid`s keyed by `(assetId, hash, settings, fps, frameCount)`. A grid is an
 * expensive pure function of decoded samples, so caching it is invisible: the result is the
 * same as recomputing, which is the only justification the determinism policy allows for a
 * cache at all.
 *
 * It does **not** cache smoothed binding values. Those depend on `frame` in a way that makes a
 * per-frame cache grow without bound during a scrub, and recomputing one is a scan over at most
 * a few thousand floats — cheaper than the bookkeeping.
 *
 * ## Invalidation
 *
 * A grid is stale when any part of its key changes. `hash` covers the bytes (re-importing a
 * different file under the same id is a new hash); `settings` covers the analysis; `fps` and
 * `frameCount` cover the project. Invalidation is explicit and total for that asset — there is
 * no partial update, because a partially-updated grid would be a grid whose rows were computed
 * by two different analyses.
 */
import type { AudioAnalysisSettings } from '@mf/doc';
import { buildFeatureGrid, sameGridKey, type FeatureGrid, type GridKey } from './grid.js';

export interface GridRequest {
  readonly assetId: string;
  readonly hash: string;
  readonly channels: readonly Float32Array[];
  readonly sampleRate: number;
  readonly settings: AudioAnalysisSettings;
  readonly fps: number;
  readonly frameCount: number;
  readonly clipStartFrame?: number;
  readonly maxWindows?: number;
}

interface CacheEntry {
  readonly grid: FeatureGrid;
  readonly fps: number;
  readonly frameCount: number;
  readonly clipStartFrame: number;
  /** Monotonic use counter, for LRU eviction. */
  touched: number;
}

export interface GridCacheStats {
  readonly entries: number;
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  /** Total frames stored across every cached grid. */
  readonly frames: number;
}

/**
 * A bounded LRU over built grids.
 *
 * Bounded because a session may open several projects with different audio: an unbounded cache
 * holds every analysed asset's grids forever, and each grid is `frameCount × features` floats.
 * `maxEntries` is small (a handful of assets is all anyone uses at once) and eviction is
 * LRU — a grid for the clip you are editing should not be evicted by one you scrolled past.
 */
/**
 * Key for a feature grid: the asset **and** the analysis settings that produced it.
 *
 * Keying by asset id alone meant two clips of one file could not hold two grids, so the
 * second clip silently inherited the first one's settings. That was invisible until the
 * clip analysis controls became editable: changing the hop size on clip B changed nothing
 * if clip A had already been analysed, and the panel showed B's settings rather than the
 * settings its grid actually used. The settings are part of the identity of a result, so
 * they are part of its key.
 */
export function gridKeyFor(
  assetId: string,
  analysis: { readonly fftSize: number; readonly hopSize: number; readonly bandCount: number;
    readonly bandMinHz: number; readonly bandMaxHz: number },
): string {
  return `${assetId}#${String(analysis.fftSize)}/${String(analysis.hopSize)}/${String(analysis.bandCount)}/${String(analysis.bandMinHz)}/${String(analysis.bandMaxHz)}`;
}

export function createGridCache(maxEntries = 6): {
  get(request: GridRequest): FeatureGrid;
  peek(key: string): FeatureGrid | null;
  invalidate(assetId: string): boolean;
  clear(): void;
  stats(): GridCacheStats;
} {
  const entries = new Map<string, CacheEntry>();
  let hits = 0;
  let misses = 0;
  let evictions = 0;
  let clock = 0;

  const keyOf = (request: GridRequest): GridKey => ({
    assetId: request.assetId,
    hash: request.hash,
    settings: request.settings,
  });

  const api = {
    get(request: GridRequest): FeatureGrid {
      const entryKey = gridKeyFor(request.assetId, request.settings);
      const existing = entries.get(entryKey);
      if (existing) {
        const sameAnalysis = sameGridKey(existing.grid.key, keyOf(request));
        const sameFrames =
          existing.fps === request.fps &&
          existing.frameCount === request.frameCount &&
          existing.clipStartFrame === (request.clipStartFrame ?? 0);
        if (sameAnalysis && sameFrames) {
          clock += 1;
          existing.touched = clock;
          hits += 1;
          return existing.grid;
        }
        // Something changed: drop it entirely rather than patching rows.
        entries.delete(entryKey);
        evictions += 1;
      }

      misses += 1;
      const grid = buildFeatureGrid({
        assetId: request.assetId,
        hash: request.hash,
        channels: request.channels,
        sampleRate: request.sampleRate,
        settings: request.settings,
        fps: request.fps,
        frameCount: request.frameCount,
        clipStartFrame: request.clipStartFrame ?? 0,
        ...(request.maxWindows === undefined ? {} : { maxWindows: request.maxWindows }),
      });
      clock += 1;

      if (entries.size >= maxEntries) {
        let oldestId: string | null = null;
        let oldest = Number.POSITIVE_INFINITY;
        for (const [id, entry] of entries) {
          if (entry.touched < oldest) {
            oldest = entry.touched;
            oldestId = id;
          }
        }
        if (oldestId !== null) {
          entries.delete(oldestId);
          evictions += 1;
        }
      }

      entries.set(entryKey, {
        grid,
        fps: request.fps,
        frameCount: request.frameCount,
        clipStartFrame: request.clipStartFrame ?? 0,
        touched: clock,
      });
      return grid;
    },

    peek(key: string): FeatureGrid | null {
      return entries.get(key)?.grid ?? null;
    },

    /** Drop every grid built for one asset, whatever settings produced it. */
    invalidate(assetId: string): boolean {
      let existed = false;
      for (const key of [...entries.keys()]) {
        if (key === assetId || key.startsWith(`${assetId}#`)) {
          entries.delete(key);
          existed = true;
        }
      }
      if (existed) evictions += 1;
      return existed;
    },

    clear(): void {
      evictions += entries.size;
      entries.clear();
    },

    stats(): GridCacheStats {
      let frames = 0;
      for (const entry of entries.values()) {
        for (const values of entry.grid.byFeature.values()) frames += values.length;
      }
      return { entries: entries.size, hits, misses, evictions, frames };
    },
  };
  return api;
}

/** Convenience: the grids a set of bindings needs, keyed by asset id. */
export function gridsForBindings(
  bindings: readonly { readonly feature: { readonly audioAssetId: string } }[],
  cache: { peek(assetId: string): FeatureGrid | null },
): Map<string, FeatureGrid> {
  const grids = new Map<string, FeatureGrid>();
  for (const binding of bindings) {
    const id = binding.feature.audioAssetId;
    if (grids.has(id)) continue;
    const grid = cache.peek(id);
    if (grid) grids.set(id, grid);
  }
  return grids;
}
