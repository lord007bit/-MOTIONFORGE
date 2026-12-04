import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * BUG-72 (R8): the toolchain pins a new contributor follows must be readable by the tools that
 * read them. `.nvmrc` said `node 20`: GitHub's setup-node accepts that (it also reads asdf's
 * `.tool-versions` syntax), so CI was green, but `nvm use` reads the whole line as the version and
 * answers "You need to run `nvm install`" even with Node 20 installed. The setup guide
 * (`docs/SETUP_AND_GPU_PERFORMANCE_GUIDE.md`) tells people to run `nvm use`, so the pin must be a
 * bare version, which nvm, nvm-windows, fnm, Volta's `.nvmrc` support and setup-node all accept.
 */
const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('toolchain pins', () => {
  it('.nvmrc holds a bare Node version, one line', () => {
    expect(read('.nvmrc')).toMatch(/^\d+(\.\d+){0,2}\n?$/);
  });

  it('.nvmrc, engines.node and the pinned pnpm agree', () => {
    const pkg = JSON.parse(read('package.json')) as { engines: { node: string }; packageManager: string };
    const major = read('.nvmrc').trim().split('.')[0];
    expect(pkg.engines.node).toBe(`>=${major}`);
    expect(pkg.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
  });
});
