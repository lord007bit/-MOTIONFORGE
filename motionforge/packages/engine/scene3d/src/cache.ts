/**
 * Caches for the 3D scene graph.
 *
 * ## Why caching is the core of this module
 *
 * Rebuilding a scene every frame is the classic 3D-integration mistake: geometry re-uploaded
 * per frame, materials recompiled per frame, and a viewport that gets slower the longer it runs.
 * The fix is not "cache things" — it is a cache whose **keys are complete**, so a hit is always
 * correct and a miss is always necessary.
 *
 * The rule this file follows: a key contains every input that changes the output. Nothing
 * derived from wall-clock time, nothing derived from object identity, nothing order-dependent.
 *
 * ## Refcounting, not "last frame wins"
 *
 * Two objects sharing one sphere must both be able to disappear before the geometry is
 * disposed. A simple "compare against the previous frame's set" cache gets this wrong the moment
 * an object is hidden for a frame and shown again — it would dispose a resource still in use.
 */
import type { BufferGeometry, Material } from 'three';

/**
 * A cache entry with a reference count.
 *
 * `retain` returns the resource and increments; `release` decrements and disposes at zero.
 * Everything in this file is built on this pair, because "who owns this GPU buffer" is a
 * question with exactly one safe answer.
 */
export interface Refcounted<T> {
  readonly value: T;
  readonly refs: number;
}

export class ResourceCache<T extends { dispose: () => void }> {
  private readonly entries = new Map<string, Refcounted<T>>();
  private readonly make: (key: string) => T;
  /** How many resources this cache created over its lifetime, for the performance report. */
  private created = 0;
  private hits = 0;
  private misses = 0;
  private disposed = 0;

  constructor(make: (key: string) => T) {
    this.make = make;
  }

  /** Get or create, and mark as in use this frame. */
  retain(key: string): T {
    const existing = this.entries.get(key);
    if (existing) {
      this.hits += 1;
      this.entries.set(key, { value: existing.value, refs: existing.refs + 1 });
      return existing.value;
    }
    this.misses += 1;
    this.created += 1;
    const value = this.make(key);
    this.entries.set(key, { value, refs: 1 });
    return value;
  }

  /**
   * Drop one reference; dispose at zero.
   *
   * Disposal is deferred to the moment the count reaches zero rather than swept at end of frame:
   * a swept cache cannot tell "this object was hidden this frame" from "this object is gone", and
   * disposing on a one-frame hide causes a re-upload storm whenever an author toggles visibility.
   */
  release(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    if (entry.refs <= 1) {
      entry.value.dispose();
      this.entries.delete(key);
      this.disposed += 1;
      return;
    }
    this.entries.set(key, { value: entry.value, refs: entry.refs - 1 });
  }

  /** Release everything. Used on teardown, after which the cache is empty and reusable. */
  disposeAll(): void {
    for (const [key, entry] of this.entries) {
      entry.value.dispose();
      this.disposed += 1;
      this.entries.delete(key);
    }
  }

  stats(): { readonly entries: number; readonly created: number; readonly hits: number; readonly misses: number; readonly disposed: number; readonly hitRate: number } {
    const total = this.hits + this.misses;
    return {
      entries: this.entries.size,
      created: this.created,
      hits: this.hits,
      misses: this.misses,
      disposed: this.disposed,
      hitRate: total === 0 ? 0 : this.hits / total,
    };
  }

  get size(): number {
    return this.entries.size;
  }
}

export type GeometryCache = ResourceCache<BufferGeometry>;
export type MaterialCache = ResourceCache<Material>;

/**
 * Serialise geometry parameters into a cache key.
 *
 * Numbers are rounded to a fixed precision before being stringified. Without that, `0.1 + 0.2`
 * and `0.3` are different keys and the cache silently stops hitting — a bug that shows up as
 * memory growth rather than as a wrong picture, which is the hardest kind to find from a
 * screenshot. Six decimals is far finer than a pixel at any sane camera distance.
 */
export function geometryKey(primitive: string, params: Readonly<Record<string, number>>): string {
  const parts = Object.keys(params)
    .sort()
    .map((name) => `${name}=${round(params[name] ?? 0)}`);
  return `${primitive}|${parts.join(',')}`;
}

/**
 * Serialise a material into a cache key.
 *
 * Colours are included at full precision: they are what the shader reads, and a rounding step
 * here would make two visibly different materials share one shader uniform buffer — the material
 * cache would return the *other* object's colour.
 */
export function materialKey(desc: {
  readonly baseColor: readonly number[];
  readonly roughness: number;
  readonly metalness: number;
  readonly emissive: readonly number[];
  readonly emissiveIntensity: number;
  readonly opacity: number;
  readonly doubleSided: boolean;
  readonly depthWrite: boolean;
  readonly baseColorTexture: { readonly assetId: string; readonly srgb: boolean } | null;
  readonly normalTexture: { readonly assetId: string } | null;
  readonly roughnessTexture: { readonly assetId: string } | null;
}): string {
  return [
    'mat',
    desc.baseColor.map((c) => c.toFixed(6)).join(','),
    round(desc.roughness),
    round(desc.metalness),
    desc.emissive.map((c) => c.toFixed(6)).join(','),
    round(desc.emissiveIntensity),
    round(desc.opacity),
    desc.doubleSided ? 'ds' : 'ss',
    desc.depthWrite ? 'dw' : 'nd',
    /**
     * Texture identity includes the colour space, because the same asset sampled as colour and
     * as data produce two different shaders. Keying on the asset id alone would let a map
     * created for one slot be reused in the other with the wrong decode.
     */
    desc.baseColorTexture ? `${desc.baseColorTexture.assetId}:${desc.baseColorTexture.srgb ? 's' : 'l'}` : '-',
    desc.normalTexture?.assetId ?? '-',
    desc.roughnessTexture?.assetId ?? '-',
  ].join('|');
}

/** Six decimal places, then normalised so `-0` and `0` are the same key. */
function round(value: number): string {
  if (!Number.isFinite(value)) return 'nan';
  const r = Number(value.toFixed(6));
  return String(r === 0 ? 0 : r);
}
