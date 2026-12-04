/**
 * Third-party licence texts in the production build (BUG-73, R8).
 *
 * `THIRD_PARTY_NOTICES.md` listed what the build ships, but the build itself carried none of the
 * licence texts: MIT asks that "the above copyright notice and this permission notice shall be
 * included in all copies", Apache-2.0 §4(a) asks that recipients get "a copy of this License", and
 * OFL-1.1 asks for the copyright notice and licence with each copy. Minification keeps React's and
 * three.js's `@license` banners, but not harfbuzzjs's, HarfBuzz's, meshoptimizer's or Draco's.
 *
 * This plugin emits every text into `dist/licenses/` and serves the same files from the dev server,
 * so the About dialog's link works in both. Sources are read from the installed packages, so the
 * texts follow the versions in `pnpm-lock.yaml`; the three texts no package ships live in
 * `motionforge/licenses/`.
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** Packages resolve from the workspace package that depends on them. */
const fromRoot = createRequire(join(ROOT, 'package.json'));
const fromText = createRequire(join(ROOT, 'packages/foundation/text/package.json'));

/** A package's folder. `name/package.json` is not resolvable when a package's `exports` hides it (three). */
function packageDir(name: string, req = fromRoot): string {
  for (let dir = dirname(req.resolve(name)); dir !== dirname(dir); dir = dirname(dir)) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest) && (JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string }).name === name) return dir;
  }
  throw new Error(`licenceNotices: cannot find the folder of ${name}`);
}

export interface LicenceFile {
  /** File name under `licenses/` in the build. */
  readonly name: string;
  /** What it covers, for the notices file and the tests. */
  readonly covers: string;
  readonly text: () => string;
}

const file = (path: string) => (): string => readFileSync(path, 'utf8');

/** meshoptimizer ships inside three.js as one file whose header names its licence and holder. */
function meshoptLicence(): string {
  const src = readFileSync(join(packageDir('three'), 'examples/jsm/libs/meshopt_decoder.module.js'), 'utf8');
  const copyright = /^\/\/ (Copyright .+)$/m.exec(src)?.[1];
  if (!copyright || !/MIT License/.test(src.slice(0, 300))) throw new Error('licenceNotices: meshopt_decoder header no longer names its MIT copyright line');
  const mit = readFileSync(join(packageDir('harfbuzzjs', fromText), 'LICENSE'), 'utf8');
  const body = mit.slice(mit.indexOf('Permission is hereby granted'));
  return `meshoptimizer decoder (bundled with three.js as examples/jsm/libs/meshopt_decoder.module.js)\n\nMIT License\n\n${copyright}\n\n${body}`;
}

export function licenceFiles(): readonly LicenceFile[] {
  return [
    { name: 'THIRD_PARTY_NOTICES.txt', covers: 'index', text: file(join(ROOT, 'THIRD_PARTY_NOTICES.md')) },
    { name: 'react-LICENSE.txt', covers: 'React', text: file(join(packageDir('react'), 'LICENSE')) },
    { name: 'react-dom-LICENSE.txt', covers: 'React DOM', text: file(join(packageDir('react-dom'), 'LICENSE')) },
    { name: 'scheduler-LICENSE.txt', covers: 'scheduler', text: file(join(packageDir('scheduler', createRequire(join(packageDir('react-dom'), 'package.json'))), 'LICENSE')) },
    { name: 'three-LICENSE.txt', covers: 'three.js', text: file(join(packageDir('three'), 'LICENSE')) },
    { name: 'meshoptimizer-LICENSE.txt', covers: 'meshoptimizer', text: meshoptLicence },
    { name: 'Apache-2.0.txt', covers: 'Draco', text: file(join(ROOT, 'licenses/Apache-2.0.txt')) },
    { name: 'harfbuzzjs-LICENSE.txt', covers: 'harfbuzzjs', text: file(join(packageDir('harfbuzzjs', fromText), 'LICENSE')) },
    { name: 'HarfBuzz-COPYING.txt', covers: 'HarfBuzz', text: file(join(ROOT, 'licenses/HarfBuzz-COPYING.txt')) },
    { name: 'Unicode-3.0.txt', covers: 'Unicode data', text: file(join(ROOT, 'licenses/Unicode-3.0.txt')) },
    { name: 'OFL-1.1.txt', covers: 'Noto', text: file(join(ROOT, 'packages/foundation/text/fonts/OFL.txt')) },
  ];
}

export function licenceNotices(): Plugin {
  return {
    name: 'mf-licence-notices',
    generateBundle() {
      for (const f of licenceFiles()) this.emitFile({ type: 'asset', fileName: `licenses/${f.name}`, source: f.text() });
    },
    configureServer(server) {
      const byName = new Map(licenceFiles().map((f) => [f.name, f]));
      server.middlewares.use((req, res, next) => {
        const m = /^\/licenses\/([\w.-]+)$/.exec((req.url ?? '').split('?')[0] ?? '');
        const f = m ? byName.get(m[1] ?? '') : undefined;
        if (!f) { next(); return; }
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(f.text());
      });
    },
  };
}
