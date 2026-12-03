/**
 * R8.7: one release version. The app's configured version (shown in About, written as the
 * producer of every exported project package) is the workspace version in `package.json`, and
 * no screen carries its own literal. Before R8.7 the About dialog hard-coded "0.1.0-stage1".
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../../apps/motionforge/src/app/config.js';

const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const versionOf = (p: string): string => (JSON.parse(read(p)) as { version: string }).version;

describe('release version (R8.7)', () => {
  it('is the release candidate version everywhere it is declared', () => {
    const root = versionOf('package.json');
    expect(root).toBe('1.0.0-rc.1');
    expect(versionOf('apps/motionforge/package.json')).toBe(root);
    expect(APP_CONFIG.version).toBe(root);
  });

  it('is not hard-coded in the About dialog', () => {
    const app = read('apps/motionforge/src/App.tsx');
    expect(app).toMatch(/<AboutDialog\b[^\n]*version=\{APP_CONFIG\.version\}/);
    expect(app).not.toMatch(/version="\d/);
  });
});
