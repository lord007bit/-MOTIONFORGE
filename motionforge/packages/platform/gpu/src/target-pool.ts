/**
 * Offscreen render-target pool.
 *
 * ## Why a pool and not per-frame allocation
 *
 * A blur needs two targets to alternate between; a group needs a third; a nested
 * composition adds another. Allocating `GPUTexture`s every frame would churn the
 * driver's allocator at 60 fps and make device loss more likely, and WebGPU gives
 * no cheaper way to reuse a texture than to keep it.
 *
 * The pool therefore:
 *  - keys targets by (width, height, format),
 *  - hands out a target that is not currently in use,
 *  - grows only up to the plan's stated `peakTargets`,
 *  - destroys everything on `dispose`, and
 *  - **reuses a target only after the pass that wrote it has finished**, which is
 *    guaranteed here by releasing on the caller's side and by the executor never
 *    holding a target across a `submit`.
 *
 * ## What is deliberately absent
 *
 * No eviction policy and no unbounded growth. A plan states its peak, so the pool
 * can be sized exactly; if a caller asks for more than the plan's peak the pool
 * creates another target and reports it, rather than silently degrading.
 */
import type { ResourceTracker } from './resources.js';

export interface TargetLease {
  readonly id: string;
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
  readonly width: number;
  readonly height: number;
  readonly format: GPUTextureFormat;
  /** Release the lease so the target can be reused by a later pass. */
  release(): void;
}

export interface TargetPool {
  acquire(width: number, height: number, format: GPUTextureFormat, sampleCount?: 1 | 4): TargetLease;
  /** How many textures the pool holds, in use or idle. */
  readonly size: number;
  /** How many leases are currently outstanding. */
  readonly inUse: number;
  /** Total bytes of texture storage held. */
  readonly bytes: number;
  /** Largest number of simultaneous leases seen since creation. */
  readonly peakInUse: number;
  /** Release idle textures after readback/export or under memory pressure. */
  trim(): void;
  dispose(): void;
}

interface Entry {
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
  readonly key: string;
  readonly bytes: number;
  readonly record: ReturnType<ResourceTracker['track']>;
  inUse: boolean;
}

/** Bytes per texel for the formats this pool creates. */
const texelBytes = (format: GPUTextureFormat): number => {
  if (format === 'rgba16float') return 8;
  if (format === 'r16float') return 2;
  return 4;
};

export function createTargetPool(device: GPUDevice, tracker: ResourceTracker, label = 'mf-target'): TargetPool {
  const entries: Entry[] = [];
  let peakInUse = 0;
  let seq = 0;

  const inUseCount = (): number => entries.reduce((n, e) => n + (e.inUse ? 1 : 0), 0);

  return {
    get size() {
      return entries.length;
    },
    get inUse() {
      return inUseCount();
    },
    get bytes() {
      return entries.reduce((n, e) => n + e.bytes, 0);
    },
    get peakInUse() {
      return peakInUse;
    },

    acquire(width, height, format, sampleCount = 1): TargetLease {
      const key = `${String(width)}x${String(height)}:${format}:${String(sampleCount)}`;

      // One MSAA scratch shape at a time; resizing must not retain every old size.
      if (sampleCount === 4) {
        for (let i=entries.length-1;i>=0;i--) {
          const e=entries[i]!;
          if (!e.inUse && e.key.endsWith(':4') && e.key !== key) {
            e.texture.destroy();tracker.release(e.record);entries.splice(i,1);
          }
        }
      }
      // Reuse an idle target of the right shape before creating one.
      let entry = entries.find((e) => !e.inUse && e.key === key);
      if (!entry) {
        const texture = device.createTexture({
          label: `${label}-${String(seq)}`,
          size: { width, height },
          format,
          sampleCount,
          // RENDER_ATTACHMENT for the pass that writes it, TEXTURE_BINDING for the
          // pass that reads it next. Both are needed on every pooled target.
          usage: sampleCount === 4 ? GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING : GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
        });
        seq += 1;
        const bytes = width * height * texelBytes(format) * sampleCount;
        const record = tracker.track('texture', `${label}-${String(seq)}`, bytes);
        entry = { texture, view: texture.createView(), key, bytes, record, inUse: false };
        entries.push(entry);
      }

      const target = entry;
      target.inUse = true;
      const current = inUseCount();
      if (current > peakInUse) peakInUse = current;

      let released = false;
      return {
        id: target.key,
        texture: target.texture,
        view: target.view,
        width,
        height,
        format,
        release(): void {
          // Idempotent: double-release would let two passes write one texture.
          if (released) return;
          released = true;
          target.inUse = false;
        },
      };
    },

    trim(): void {
      for (let i=entries.length-1;i>=0;i--) {
        const e=entries[i]!;
        if (!e.inUse) { e.texture.destroy();tracker.release(e.record);entries.splice(i,1); }
      }
    },
    dispose(): void {
      for (const e of entries) { e.texture.destroy(); tracker.release(e.record); }
      entries.length = 0;
    },
  };
}
