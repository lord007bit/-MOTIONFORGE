/**
 * Resource tracking.
 *
 * Every GPU object this package creates is registered here with a kind, a label
 * and the frame it was created on. Disposal is tracked, and `leaks()` reports
 * anything still alive — which is how the test suite can prove the lifecycle
 * paths do not leak rather than asserting it in prose.
 */
export type ResourceKind = 'buffer' | 'texture' | 'textureView' | 'pipeline' | 'shaderModule' | 'bindGroup' | 'bindGroupLayout' | 'pipelineLayout' | 'sampler';

export interface TrackedResource {
  readonly id: number;
  readonly kind: ResourceKind;
  readonly label: string;
  readonly bytes: number;
  readonly createdAt: number;
  disposed: boolean;
}

export interface ResourceStats {
  readonly alive: number;
  readonly created: number;
  readonly disposed: number;
  readonly aliveByKind: Readonly<Record<string, number>>;
  readonly estimatedAliveBytes: number;
  readonly peakAlive: number;
  /** Peak number of simultaneously live resources (distinct from bytes). */
  readonly peakCount: number;
}

export class ResourceTracker {
  private nextId = 1;
  private readonly entries = new Map<number, TrackedResource>();
  private created = 0;
  private disposedCount = 0;
  /** Peak number of simultaneously live resources. */
  private peakCount = 0;
  /** Peak estimated bytes held simultaneously — what memory pressure is about. */
  private peakBytes = 0;

  private liveBytes(): number {
    let total = 0;
    for (const e of this.entries.values()) total += e.bytes;
    return total;
  }

  track(kind: ResourceKind, label: string, bytes = 0): TrackedResource {
    const record: TrackedResource = { id: this.nextId++, kind, label, bytes, createdAt: Date.now(), disposed: false };
    this.entries.set(record.id, record);
    this.created += 1;
    if (this.entries.size > this.peakCount) this.peakCount = this.entries.size;
    const bytesNow = this.liveBytes();
    if (bytesNow > this.peakBytes) this.peakBytes = bytesNow;
    return record;
  }

  /** Mark a resource disposed. Idempotent, so double-dispose is not an error. */
  release(record: TrackedResource | undefined): void {
    if (!record || record.disposed) return;
    record.disposed = true;
    this.entries.delete(record.id);
    this.disposedCount += 1;
  }

  /** Live, undisposed resources — the leak report. */
  leaks(): readonly TrackedResource[] {
    return [...this.entries.values()];
  }

  stats(): ResourceStats {
    const aliveByKind: Record<string, number> = {};
    let bytes = 0;
    for (const e of this.entries.values()) {
      aliveByKind[e.kind] = (aliveByKind[e.kind] ?? 0) + 1;
      bytes += e.bytes;
    }
    return {
      alive: this.entries.size,
      created: this.created,
      disposed: this.disposedCount,
      aliveByKind,
      estimatedAliveBytes: bytes,
      // Bytes, not resource count: a report about memory pressure must be about
      // memory. The entry count is already `created`, `disposed` and `alive`.
      peakAlive: this.peakBytes,
      peakCount: this.peakCount,
    };
  }

  reset(): void {
    this.entries.clear();
    this.created = 0;
    this.disposedCount = 0;
    this.peakCount = 0;
    this.peakBytes = 0;
  }
}
