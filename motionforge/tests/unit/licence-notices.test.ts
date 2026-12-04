import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { licenceFiles } from '../../apps/motionforge/vite-plugins/licenceNotices.js';

/**
 * BUG-73 (R8): the production build carried none of the third-party licence texts that
 * `THIRD_PARTY_NOTICES.md` promised, and the About dialog still described "Stage 1". The Vite
 * plugin now emits every text into `dist/licenses/`; this test pins what it emits, the e2e test in
 * `app.spec.ts` checks the built files are served and linked from About.
 */
const vite = readFileSync(new URL('../../apps/motionforge/vite.config.ts', import.meta.url), 'utf8');
const notices = readFileSync(new URL('../../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8');
const byName = new Map(licenceFiles().map((f) => [f.name, f.text()]));

describe('third-party licence texts in the build', () => {
  it('the Vite config uses the plugin', () => {
    expect(vite).toMatch(/plugins:\s*\[[^\]]*licenceNotices\(\)/);
  });

  it('every file has its licence text, not a placeholder', () => {
    for (const [name, text] of byName) expect(text.length, name).toBeGreaterThan(400);
    for (const n of ['react-LICENSE.txt', 'react-dom-LICENSE.txt', 'scheduler-LICENSE.txt', 'three-LICENSE.txt', 'meshoptimizer-LICENSE.txt', 'harfbuzzjs-LICENSE.txt']) {
      expect(byName.get(n), n).toContain('Permission is hereby granted, free of charge');
      expect(byName.get(n), n).toMatch(/Copyright/);
    }
    expect(byName.get('meshoptimizer-LICENSE.txt')).toContain('Arseny Kapoulkine');
    expect(byName.get('Apache-2.0.txt')).toMatch(/Version 2\.0, January 2004[\s\S]*END OF TERMS AND CONDITIONS/);
    expect(byName.get('HarfBuzz-COPYING.txt')).toContain('"Old MIT" license');
    expect(byName.get('Unicode-3.0.txt')).toContain('UNICODE LICENSE V3');
    expect(byName.get('OFL-1.1.txt')).toMatch(/SIL OPEN FONT LICENSE Version 1\.1[\s\S]*Noto Project Authors|Noto Project Authors[\s\S]*SIL OPEN FONT LICENSE Version 1\.1/);
  });

  it('the notices index names every shipped licence file, and every file is in the build', () => {
    for (const name of byName.keys()) if (name !== 'THIRD_PARTY_NOTICES.txt') expect(notices, name).toContain(`licenses/${name}`);
    expect(byName.get('THIRD_PARTY_NOTICES.txt')).toBe(notices);
  });
});
