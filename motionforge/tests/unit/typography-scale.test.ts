/**
 * R8.1: one type scale.
 *
 * The R8.1 survey found 57 literal `font-size: Npx` declarations in the app's and `@mf/ui`'s
 * stylesheets, in six sizes (8–13 px); 36 of them (8, 9 and 10 px) were under the scale's smallest step. Every
 * size now comes from `tokens.css`: `--mf-font-size-2xs` (10 px, dense annotations only) to
 * `--mf-font-size-xl` (19 px). This test keeps the scale closed: a stylesheet that sets a font size
 * names a token (or inherits).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOTS = ['apps/motionforge/src', 'packages/authoring/ui/src'];

function stylesheets(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return stylesheets(path);
    return name.endsWith('.css') ? [path] : [];
  });
}

describe('typography scale (R8.1)', () => {
  const tokens = readFileSync(resolve('apps/motionforge/src/styles/tokens.css'), 'utf8');
  const scale = [...tokens.matchAll(/--mf-font-size-([a-z0-9]+):\s*([\d.]+)px/g)].map((m) => ({ step: m[1]!, px: Number(m[2]) }));

  it('the scale is six ascending steps from 10 px', () => {
    expect(scale.map((s) => s.step)).toEqual(['2xs', 'xs', 'sm', 'md', 'lg', 'xl']);
    expect(scale.map((s) => s.px)).toEqual([...scale.map((s) => s.px)].sort((a, b) => a - b));
    expect(scale[0]!.px).toBe(10);
  });

  it('every stylesheet font size is a token or inherited', () => {
    const steps = new Set(scale.map((s) => s.step));
    const stray: string[] = [];
    const files = ROOTS.flatMap((root) => stylesheets(resolve(root))).filter((f) => !f.endsWith('tokens.css'));
    expect(files.length, 'the scan found the stylesheets').toBeGreaterThan(15);
    for (const file of files) {
      const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const m of css.matchAll(/font-size:\s*([^;}]+)/g)) {
        const value = m[1]!.trim();
        const token = /^var\(--mf-font-size-([a-z0-9]+)\)$/.exec(value);
        if (value === 'inherit' || (token && steps.has(token[1]!))) continue;
        stray.push(`${file.slice(file.indexOf('src'))}: font-size: ${value}`);
      }
    }
    expect(stray).toEqual([]);
  });
});
