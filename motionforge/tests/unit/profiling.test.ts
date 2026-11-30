/**
 * @vitest-environment jsdom
 *
 * Opt-in profiling instrumentation (renovation R1.7).
 *
 * The property that matters most is the first one: with the flag absent, instrumentation is
 * inert — the wrapped function's result is returned unchanged, no `performance` entries are
 * created and no global hook appears. That is what lets it ship in the product without changing
 * behaviour.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ProfilingModule = typeof import('../../apps/motionforge/src/platform/profiling.js');

async function load(): Promise<ProfilingModule> {
  vi.resetModules();
  return import('../../apps/motionforge/src/platform/profiling.js');
}

const hook = () => (window as unknown as { __mfProfile?: { drain(): { samples: { phase: string; durationMs: number }[]; dropped: number } } }).__mfProfile;

describe('profiling instrumentation', () => {
  beforeEach(() => {
    localStorage.clear();
    delete (window as unknown as { __mfProfile?: unknown }).__mfProfile;
    performance.clearMeasures();
    window.history.replaceState(null, '', '/');
  });
  afterEach(() => {
    localStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('is inert when the flag is absent', async () => {
    const p = await load();
    p.initProfiling();
    expect(p.isProfilingEnabled()).toBe(false);
    expect(p.profileSpan('evaluate', () => 42)).toBe(42);
    p.profileBegin('worker-roundtrip')();
    expect(hook()).toBeUndefined();
    expect(performance.getEntriesByType('measure').filter((e) => e.name.startsWith('mf:'))).toHaveLength(0);
  });

  it('records spans when enabled by the query string, and drains them', async () => {
    window.history.replaceState(null, '', '/?mfprofile=1');
    const p = await load();
    p.initProfiling();
    expect(p.isProfilingEnabled()).toBe(true);
    expect(p.profileSpan('compile', () => 'plan')).toBe('plan');
    const end = p.profileBegin('worker-roundtrip');
    end();
    end(); // ending twice records once
    const drained = hook()!.drain();
    expect(drained.samples.map((s) => s.phase)).toEqual(['compile', 'worker-roundtrip']);
    expect(drained.samples.every((s) => s.durationMs >= 0)).toBe(true);
    expect(hook()!.drain().samples).toHaveLength(0);
  });

  it('can be enabled through localStorage', async () => {
    localStorage.setItem('mf.profile', '1');
    const p = await load();
    p.initProfiling();
    expect(p.isProfilingEnabled()).toBe(true);
  });

  it('records the span even when the wrapped function throws, and rethrows', async () => {
    window.history.replaceState(null, '', '/?mfprofile=1');
    const p = await load();
    p.initProfiling();
    expect(() =>
      p.profileSpan('evaluate', () => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(hook()!.drain().samples.map((s) => s.phase)).toEqual(['evaluate']);
  });
});
