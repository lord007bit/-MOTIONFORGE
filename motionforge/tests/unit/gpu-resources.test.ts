import { describe, expect, it } from 'vitest';
import { ResourceTracker } from '@mf/gpu';

describe('GPU resource tracker', () => {
  it('counts created and alive resources', () => {
    const t = new ResourceTracker();
    t.track('buffer', 'a', 256);
    t.track('texture', 'b', 1024);
    const s = t.stats();
    expect(s.created).toBe(2);
    expect(s.alive).toBe(2);
    expect(s.estimatedAliveBytes).toBe(1280);
  });

  it('releases a resource exactly once', () => {
    const t = new ResourceTracker();
    const r = t.track('buffer', 'a', 256);
    t.release(r);
    t.release(r); // double release must be a no-op, not a double count
    const s = t.stats();
    expect(s.alive).toBe(0);
    expect(s.disposed).toBe(1);
  });

  it('reports leaks as the live set', () => {
    const t = new ResourceTracker();
    t.track('buffer', 'leaked', 128);
    const live = t.leaks();
    expect(live).toHaveLength(1);
    expect(live[0]?.label).toBe('leaked');
  });

  it('tracks peak live count and peak bytes separately', () => {
    const t = new ResourceTracker();
    const a = t.track('buffer', 'a', 100);
    const b = t.track('buffer', 'b', 250);
    const c = t.track('buffer', 'c', 400);
    t.release(a);
    t.release(b);
    t.release(c);

    // `peakAlive` is bytes, because memory pressure is a byte question: P6's
    // "peak stays within one tile" claim is only meaningful in bytes. The entry
    // count has its own field so both facts stay available.
    expect(t.stats().peakAlive).toBe(750);
    expect(t.stats().peakCount).toBe(3);
    expect(t.stats().alive).toBe(0);
    expect(t.stats().estimatedAliveBytes).toBe(0);
  });

  it('peak bytes reflect the high-water mark, not the final total', () => {
    const t = new ResourceTracker();
    const big = t.track('texture', 'big', 10_000);
    (t.track('buffer', 'small', 10));
    t.release(big);
    (t.track('buffer', 'other', 20));

    // The big allocation was released, but it was still the peak.
    expect(t.stats().estimatedAliveBytes).toBe(30);
    expect(t.stats().peakAlive).toBe(10_010);
  });

  it('groups live resources by kind', () => {
    const t = new ResourceTracker();
    t.track('buffer', 'a');
    t.track('buffer', 'b');
    t.track('pipeline', 'p');
    expect(t.stats().aliveByKind).toEqual({ buffer: 2, pipeline: 1 });
  });

  it('treats releasing undefined as a no-op', () => {
    const t = new ResourceTracker();
    expect(() => { t.release(undefined); }).not.toThrow();
  });
});

describe('layout of a full lifecycle', () => {
  it('returns to zero live resources after disposing everything', () => {
    const t = new ResourceTracker();
    const created = [
      t.track('shaderModule', 'shader'),
      t.track('pipeline', 'pipe'),
      t.track('buffer', 'verts', 4096),
    ];
    for (const r of created) t.release(r);
    expect(t.leaks()).toHaveLength(0);
    expect(t.stats().estimatedAliveBytes).toBe(0);
  });
});
