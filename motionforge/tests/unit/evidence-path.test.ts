/**
 * Test hygiene (renovation R1.3 / TEST-01): evidence-writing specs must not touch tracked
 * `docs/evidence/**` unless `MF_CAPTURE_EVIDENCE=1` is set.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

async function load(capture: string | undefined) {
  vi.resetModules();
  if (capture === undefined) vi.stubEnv('MF_CAPTURE_EVIDENCE', '');
  else vi.stubEnv('MF_CAPTURE_EVIDENCE', capture);
  return import('../support/evidence-path.js');
}

describe('evidencePath', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('redirects to the ignored test-results tree by default', async () => {
    const { evidencePath, CAPTURE_EVIDENCE } = await load(undefined);
    expect(CAPTURE_EVIDENCE).toBe(false);
    expect(evidencePath('docs/evidence/stage12/finalization/reflow-320.json')).toBe(
      'test-results/evidence/stage12/finalization/reflow-320.json',
    );
  });

  it('returns the tracked path only with MF_CAPTURE_EVIDENCE=1', async () => {
    const { evidencePath } = await load('1');
    expect(evidencePath('docs/evidence/recording-final.png')).toBe('docs/evidence/recording-final.png');
  });

  it('refuses paths outside docs/evidence, so it cannot be used to write elsewhere', async () => {
    const { evidencePath } = await load(undefined);
    expect(() => evidencePath('docs/ARCHITECTURE.md')).toThrow(/expected a path under docs\/evidence/);
  });
});
