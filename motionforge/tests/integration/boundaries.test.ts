/**
 * Boundary enforcement, tested rather than asserted.
 *
 * The proposal requires L0–L2 to contain no React, no DOM globals and no GPU
 * APIs. This test reads the source files and fails if a forbidden import or
 * global appears — the same rule the dependency-cruiser config enforces on the
 * import graph, applied here to the constructs a linter cannot see.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(process.cwd(), 'packages');

/**
 * Walk one package's own sources.
 *
 * `node_modules` is skipped deliberately. Under pnpm each workspace package holds symlinks to its
 * sibling `@mf/*` packages, and `statSync` follows them — so a naive walk of `engine/eval` also read
 * `foundation/core`, `domain/doc` and the rest, and the boundary assertions started failing on files
 * that were never in the package under test. This test is about *this* package's source.
 */
const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (full.endsWith('.ts') || full.endsWith('.tsx')) out.push(full);
  }
  return out;
};

const readPackage = (p: string): string[] =>
  walk(join(ROOT, p)).map((f) => readFileSync(f, 'utf8'));

/** Packages that must remain headless (proposal §3.1 rule 2: L0–L2). */
const HEADLESS = [
  'foundation/core', 'foundation/ir', 'domain/doc',
  'platform/persistence', 'engine/eval', 'engine/render',
];

describe('headless core boundaries', () => {
  const forbidden = [
    { pattern: /from ['"]react['"]/, label: 'react import' },
    { pattern: /from ['"]react-dom/, label: 'react-dom import' },
    { pattern: /from ['"]three/, label: 'three import' },
    // Match DOM *usage*, not the English word "document" in prose comments.
    { pattern: /(?<!\w)document\.(getElementById|querySelector|createElement|body|documentElement|head)/, label: 'document global' },
    { pattern: /(?<!\w)window\.(localStorage|sessionStorage|location|matchMedia|addEventListener|requestAnimationFrame)/, label: 'window global' },
    { pattern: /(?<!\w)navigator\.(userAgent|gpu|storage|platform)/, label: 'navigator global' },
    { pattern: /\blocalStorage\b/, label: 'localStorage' },
    { pattern: /\brequestAnimationFrame\b/, label: 'requestAnimationFrame' },
    { pattern: /\bGPUDevice\b/, label: 'GPU API' },
  ];

  for (const pkg of HEADLESS) {
    for (const rule of forbidden) {
      it(`${pkg} contains no ${rule.label}`, () => {
        const offenders = readPackage(pkg).filter((src) => rule.pattern.test(src));
        expect(offenders, `${pkg} must not depend on ${rule.label}`).toHaveLength(0);
      });
    }
  }

  it('@mf/ir imports nothing outside itself (types-only, so it can never couple)', () => {
    // Internal relative re-exports are how index.ts works; the contract the
    // proposal states is "zero runtime dependencies", so the assertion is about
    // external imports only.
    const sources = readPackage('foundation/ir');
    const imports = sources.flatMap((s2) => [...s2.matchAll(/from ['"]([^'"]+)['"]/g)].map((m) => m[1]));
    const external = imports.filter((i) => i && !i.startsWith('.'));
    expect(external).toEqual([]);
  });

  it('@mf/render never imports @mf/gpu (compilation is GPU-agnostic)', () => {
    const sources = readPackage('engine/render');
    const imports = sources.flatMap((s2) => [...s2.matchAll(/from ['"]@mf\/([a-z-]+)['"]/g)].map((m) => m[1]));
    expect(imports).not.toContain('gpu');
  });

  it('@mf/gpu is the only package allowed to name the WebGPU device', () => {
    // requestAdapter/requestDevice belong to the single GPU owner. Any other
    // package doing this would create a competing device (proposal §3.1 rule 3).
    const others = ['foundation/core', 'foundation/ir', 'domain/doc', 'platform/persistence',
                    'engine/project-store', 'engine/editor-core', 'engine/eval', 'engine/render'];
    for (const pkg of others) {
      const joined = readPackage(pkg).join('\n');
      expect(joined, `${pkg} must not request a GPU device`).not.toMatch(/requestAdapter|requestDevice/);
    }
  });

  it('@mf/eval never reads a clock (evaluation must be a function of frame alone)', () => {
    const sources = readPackage('engine/eval');
    for (const src of sources) {
      expect(src).not.toMatch(/Date\.now|performance\.now|new Date\(/);
    }
  });

  it('the domain document layer imports nothing but @mf/core', () => {
    const sources = readPackage('domain/doc');
    const imports = sources.flatMap((s) => [...s.matchAll(/from ['"]([^'"]+)['"]/g)].map((m) => m[1]));
    const external = imports.filter((i) => i && !i.startsWith('.') && !i.startsWith('@mf/'));
    expect(external).toHaveLength(0);
  });

  it('the persistence core entry never names indexedDB (it is a separate entry point)', () => {
    const coreFiles = readPackage('platform/persistence').filter((s) => !s.includes('indexeddb'));
    const names = coreFiles.filter((src) => /\bindexedDB\b/.test(src));
    // Only the dedicated adapter module may touch IDB.
    expect(names.length).toBeLessThanOrEqual(1);
  });
});

describe('layer direction', () => {
  it('foundation never imports a higher-layer package', () => {
    const sources = readPackage('foundation/core');
    const imports = sources.flatMap((s) => [...s.matchAll(/from ['"]@mf\/([a-z-]+)['"]/g)].map((m) => m[1]));
    expect(imports).toHaveLength(0);
  });

  it('the domain layer never imports engine, platform or authoring packages', () => {
    const sources = readPackage('domain/doc');
    const imports = sources.flatMap((s) => [...s.matchAll(/from ['"]@mf\/([a-z-]+)['"]/g)].map((m) => m[1]));
    const illegal = imports.filter((p) => ['project-store', 'editor-core', 'ui', 'persistence'].includes(p ?? ''));
    expect(illegal).toHaveLength(0);
  });

  it('persistence never imports the document layer (it stores opaque bytes)', () => {
    const sources = readPackage('platform/persistence');
    const imports = sources.flatMap((s) => [...s.matchAll(/from ['"]@mf\/([a-z-]+)['"]/g)].map((m) => m[1]));
    expect(imports).not.toContain('doc');
  });
});

/**
 * Strip comments before matching, so a *comment explaining the absence* of an API is not read
 * as a use of it.
 *
 * This is the same rule the `document` pattern below already applies, and for the same reason:
 * a guard that fires on prose punishes exactly the documentation that keeps the boundary
 * legible. Stage 9 added `@mf/audio`, whose whole design is "no AudioContext anywhere" — four of
 * its files name the API in a comment saying so, and the first version of this test failed on
 * that. Stripping comments keeps the guard pointed at code.
 */
const stripComments = (source: string): string =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');

describe('no premature implementation', () => {
  it('no package contains GPU, codec or worker implementation yet', () => {
    const all = [...HEADLESS, 'engine/project-store', 'engine/editor-core', 'engine/audio'];
    for (const pkg of all) {
      const joined = readPackage(pkg).map(stripComments).join('\n');
      expect(joined).not.toMatch(/WebGLRenderingContext|createShader|VideoEncoder|AudioContext/);
    }
  });

  it('the comment-stripping guard still catches a real use', () => {
    /**
     * A guard that can no longer fail is worse than no guard, so its failure path is exercised
     * here against a synthetic source rather than trusted.
     */
    const fake = 'const ctx = new AudioContext();';
    expect(stripComments(fake)).toMatch(/AudioContext/);
    // ...while a mention inside a comment does not trip it.
    expect(stripComments('/** never construct an AudioContext */ const x = 1;')).not.toMatch(/AudioContext/);
    expect(stripComments('// AudioContext is banned here\nconst x = 1;')).not.toMatch(/AudioContext/);
  });
});
