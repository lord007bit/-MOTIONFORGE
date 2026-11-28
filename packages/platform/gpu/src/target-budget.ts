/**
 * A byte budget for GPU render targets, and the accounting that spans devices.
 *
 * ## Why this exists (D.2 / S-26)
 *
 * The image cache has had a byte budget since Stage 4: 96 MB, LRU, reported so the diagnostics panel
 * can show pressure instead of a preview silently degrading. The 3-D render targets had **no budget
 * at all** — every 3-D layer allocated a colour texture at whatever size the viewport or export
 * asked for and kept it until the layer was deleted. A composition with several 3-D layers at 4K, or
 * one layer scaled during a resize, could allocate without any stated limit.
 *
 * "No budget" is not a missing optimisation. It is an unstated policy: the real limit was whatever
 * the driver tolerated before the device was lost, and a lost device loses the *whole* frame, not
 * just the layer that caused it.
 *
 * ## The three rules, in order
 *
 * 1. **A target that fits may evict idle targets to make room.** Eviction is least-recently-used,
 *    the same policy and the same reasoning as the image cache: the layer you are looking at should
 *    not be dropped in favour of one you scrolled past ten frames ago.
 * 2. **A target that does not fit even in an empty budget is refused, not forced.** Returning
 *    `null` lets the caller report "this 3-D layer is too large to render at this size" while the
 *    rest of the composition still renders. Evicting everything and then failing would cost the
 *    other layers for nothing.
 * 3. **A target is only evictable when idle.** A texture currently attached to a live render is
 *    never destroyed underneath it; the caller marks it busy for the duration of the render.
 *
 * ## Accounting across two devices (D.1)
 *
 * There is one owner and two devices (see `device.ts`). A budget that only knows about one of them
 * makes a false claim about the other, so this tracks bytes per `GpuDeviceRole` as well as in
 * total. The numbers are per-role from the same ledger, which is what makes "the viewport is using
 * 40 MB of the 3-D budget" a fact rather than an inference.
 */

import type { GpuDeviceRole } from './device.js';

export interface BudgetEntry {
  readonly key: string;
  readonly bytes: number;
  /** Set while a render is reading or writing this target; never evicted. */
  busy: boolean;
  /** Logical clock of last use, for LRU ordering. */
  lastUsed: number;
}

export interface TargetBudgetStats {
  /** Bytes currently held, across every live target. */
  readonly bytesHeld: number;
  /** The configured ceiling. */
  readonly budgetBytes: number;
  /** How many targets were destroyed to make room, since creation. */
  readonly evictions: number;
  /** How many acquisitions were refused because even an empty budget would not hold them. */
  readonly refusals: number;
  /** Live target count. */
  readonly entries: number;
  /** Bytes held, split by the device role whose budget paid for them. */
  readonly byRole: Readonly<Record<GpuDeviceRole, number>>;
}

export interface TargetBudget {
  /**
   * Reserve `bytes` for `key`.
   *
   * Returns `true` when the reservation was made, `false` when the target is too large to fit in
   * an empty budget. Eviction of idle, least-recently-used targets happens first.
   */
  reserve(key: string, bytes: number, role: GpuDeviceRole): boolean;
  /** Mark a target in use so it cannot be evicted. */
  pin(key: string): void;
  /** Release the pin and record the use, making it the most-recently-used. */
  unpin(key: string): void;
  /** Drop a target's reservation (it was destroyed or replaced by one of a different size). */
  release(key: string): void;
  /** Name of the longest-idle unpinned target, or `null` if every target is pinned. */
  oldestEvictable(): string | null;
  /** Is this key currently reserved (and therefore resident)? */
  holds(key: string): boolean;
  stats(): TargetBudgetStats;
}

/**
 * Bytes a colour texture of this size costs, with a mip-less, uncompressed format.
 *
 * `rgba8unorm` is 4 bytes per texel, and that is the only format the 3-D render targets use. A
 * depth attachment is deliberately **not** counted: it is allocated by the bridge, not by this
 * budget, and counting a resource this module cannot destroy would make its number a lie.
 */
export const colourTextureBytes = (width: number, height: number): number =>
  Math.max(0, Math.floor(width)) * Math.max(0, Math.floor(height)) * 4;

export function createTargetBudget(budgetBytes = 64 * 1024 * 1024): TargetBudget {
  const entries = new Map<string, BudgetEntry & { role: GpuDeviceRole }>();
  let clock = 0;
  let evictions = 0;
  let refusals = 0;

  const held = (): number => {
    let total = 0;
    for (const entry of entries.values()) total += entry.bytes;
    return total;
  };

  const byRole = (): Record<GpuDeviceRole, number> => {
    const out: Record<GpuDeviceRole, number> = { preview: 0, viewport3d: 0 };
    for (const entry of entries.values()) out[entry.role] += entry.bytes;
    return out;
  };

  const oldestEvictable = (): string | null => {
    let oldestKey: string | null = null;
    let oldest = Number.POSITIVE_INFINITY;
    for (const [key, entry] of entries) {
      if (entry.busy) continue;
      if (entry.lastUsed < oldest) {
        oldest = entry.lastUsed;
        oldestKey = key;
      }
    }
    return oldestKey;
  };

  return {
    reserve(key, bytes, role) {
      const existing = entries.get(key);
      if (existing) {
        // Re-reserving the same key at the same size is a no-op; at a different size it replaces.
        if (existing.bytes === bytes) {
          clock += 1;
          existing.lastUsed = clock;
          return true;
        }
        entries.delete(key);
      }
      // Refuse before evicting: a target too large for an empty budget cannot be made to fit, and
      // evicting the rest of the composition first would spend it for nothing.
      if (bytes > budgetBytes) {
        refusals += 1;
        return false;
      }
      while (held() + bytes > budgetBytes) {
        const victim = oldestEvictable();
        if (victim === null) {
          refusals += 1;
          return false;
        }
        entries.delete(victim);
        evictions += 1;
      }
      clock += 1;
      entries.set(key, { key, bytes, busy: false, lastUsed: clock, role });
      return true;
    },

    pin(key) {
      const entry = entries.get(key);
      if (entry) entry.busy = true;
    },

    unpin(key) {
      const entry = entries.get(key);
      if (!entry) return;
      clock += 1;
      entry.busy = false;
      entry.lastUsed = clock;
    },

    release(key) {
      entries.delete(key);
    },

    oldestEvictable,

    holds(key) {
      return entries.has(key);
    },

    stats() {
      return {
        bytesHeld: held(),
        budgetBytes,
        evictions,
        refusals,
        entries: entries.size,
        byRole: byRole(),
      };
    },
  };
}
