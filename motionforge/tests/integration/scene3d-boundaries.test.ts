/**
 * Flag I — scene graph ownership, enforced where it is decidable.
 *
 * ## Why this test exists at all
 *
 * ADR-0006 says `@mf/scene3d` is the *sole* constructor of three.js objects. The natural place
 * to enforce that is a dependency rule, and one was written — but it cannot fire, for a reason
 * worth recording:
 *
 *   `three` is a devDependency of the workspace **root** and a dependency of `@mf/scene3d`
 *   only. Dependency-cruiser cannot resolve it from `packages/engine/eval`, so an illegal
 *   import there produces *no dependency edge at all* rather than an illegal one, and a rule
 *   matching the module name has nothing to match. (`headless-no-three`, which has existed since
 *   Stage 1, has the same blind spot and has never been able to fire.)
 *
 * A guard that cannot fail is worse than no guard, because it reads like protection. So the
 * rule is enforced here by reading source — a decision that does not depend on module
 * resolution — and the guard's failure path is exercised against a synthetic violation rather
 * than trusted.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve('.');

/** Every `.ts`/`.tsx` file under a directory. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry);
      if (statSync(path).isDirectory()) {
        if (entry === 'node_modules' || entry === 'dist') continue;
        walk(path);
      } else if (/\.tsx?$/.test(entry)) {
        out.push(path);
      }
    }
  };
  walk(dir);
  return out;
}

/** Strip comments, so an explanatory mention of three.js is not read as an import. */
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

/** Does this source import three, by any of the forms the codebase uses? */
const importsThree = (source: string): boolean => {
  const code = stripComments(source);
  return (
    /\bfrom\s+['"]three(?:\/[^'"]*)?['"]/.test(code) ||
    /\bimport\s+['"]three(?:\/[^'"]*)?['"]/.test(code) ||
    /\bimport\s*\(\s*['"]three(?:\/[^'"]*)?['"]\s*\)/.test(code) ||
    /\brequire\s*\(\s*['"]three(?:\/[^'"]*)?['"]\s*\)/.test(code)
  );
};

describe('three.js ownership (ADR-0006)', () => {
  it('no package outside @mf/scene3d imports three', () => {
    const offenders: string[] = [];
    for (const pkg of readdirSync(join(ROOT, 'packages'))) {
      for (const group of readdirSync(join(ROOT, 'packages', pkg))) {
        const dir = join(ROOT, 'packages', pkg, group);
        if (!statSync(dir).isDirectory()) continue;
        if (`${pkg}/${group}` === 'engine/scene3d') continue;
        for (const file of filesUnder(dir)) {
          if (importsThree(readFileSync(file, 'utf8'))) offenders.push(file.replace(`${ROOT}/`, ''));
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('@mf/scene3d really is the one package that imports it', () => {
    /**
     * The other half of the claim. A test that only asserts "nobody imports three" would pass
     * just as happily if nobody could — which would mean the 3D subsystem did not exist.
     */
    const sceneFiles = filesUnder(join(ROOT, 'packages', 'engine', 'scene3d', 'src'));
    const importers = sceneFiles.filter((f) => importsThree(readFileSync(f, 'utf8')));
    expect(sceneFiles.length).toBeGreaterThan(0);
    expect(importers.length).toBeGreaterThan(0);
  });

  it('the guard catches a real violation', () => {
    /**
     * The failure path, exercised rather than assumed. These are the exact forms an accidental
     * import would take, including a subpath and a dynamic import.
     */
    expect(importsThree("import { Scene } from 'three';")).toBe(true);
    expect(importsThree("import { WebGPURenderer } from 'three/webgpu';")).toBe(true);
    expect(importsThree("import type { Mesh } from 'three';")).toBe(true);
    expect(importsThree("const t = await import('three');")).toBe(true);

    // ...while prose about three is not mistaken for code.
    expect(importsThree('// three is the scene graph library\nconst x = 1;')).toBe(false);
    expect(importsThree('/* never import three here */ const x = 1;')).toBe(false);
    // ...and a same-prefixed package is not a match.
    expect(importsThree("import x from 'three-mesh-ui';")).toBe(false);
  });

  it('the app reaches 3D only through the package entry', () => {
    /**
     * The app is allowed to hold three objects — it constructs the renderer, because the device
     * lives there (ADR-0005). What it must not do is build scene graphs itself, which is what
     * importing three's geometry or material classes directly would mean.
     */
    const appFiles = filesUnder(join(ROOT, 'apps', 'motionforge', 'src')).filter(
      (f) => !f.includes('platform/') && !f.includes('features/viewport3d/'),
    );
    const offenders = appFiles.filter((f) => importsThree(readFileSync(f, 'utf8')));
    expect(offenders.map((f) => f.replace(`${ROOT}/`, ''))).toEqual([]);
  });
});
