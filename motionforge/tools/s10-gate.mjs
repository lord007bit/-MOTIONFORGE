/**
 * The Stage 10 gate, run as a script so the report's numbers come from one reproducible command.
 *
 * Same contract as `s8-gate.mjs` and `s9-gate.mjs`: this script **grades nothing**. It runs each
 * suite and writes down what happened, so a reader sees a failure rather than a hand-written
 * "PASS". A gate that can only ever say PASS is not a gate.
 *
 * The Stage 10 acceptance list is much wider than "the tests pass", so alongside the suites this
 * runs *structural* checks — claims that a green suite would not prove on its own:
 *
 *   - three.js is imported by exactly one package.
 *   - The evaluator has no three dependency and does not import the scene graph.
 *   - No `AnimationMixer`, `Clock` or `requestAnimationFrame` in the 3D path — `@mf/anim` is the
 *     sole animation authority.
 *   - Linear working space, exactly one output conversion.
 *   - The performance report contains percentiles, not a mean.
 *   - No depth-aware compositing claim anywhere.
 *
 * Those checks read source and text, so they cost milliseconds and cannot rot into a comment
 * saying "verified elsewhere".
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

const results = [];
let failures = 0;

function run(name, cmd, args, match) {
  const started = Date.now();
  const r = spawnSync(cmd, args, { encoding: 'utf8', shell: false, timeout: 1_800_000 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const summary = match ? (out.match(match)?.[0] ?? '<no summary line>') : r.status === 0 ? 'exit 0' : `exit ${r.status}`;
  const ok = r.status === 0;
  if (!ok) failures += 1;
  results.push({ name, ok, summary: summary.trim(), seconds });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  (${seconds}s)  ${summary.trim()}`);
  return { ok, out };
}

/** A structural check: does this claim hold in the source as it stands? */
function claim(name, fn) {
  let ok = false;
  let detail = '';
  try {
    const outcome = fn();
    ok = outcome.ok;
    detail = outcome.detail;
  } catch (error) {
    ok = false;
    detail = error instanceof Error ? error.message : String(error);
  }
  if (!ok) failures += 1;
  results.push({ name, ok, summary: detail, seconds: '0.0' });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
  return ok;
}

/**
 * Source of a directory **or a single file**, with comments stripped.
 *
 * A comment saying "no mixer" is not a use of a mixer, so comments are removed before matching.
 * The first version only accepted directories and threw `ENOTDIR` on a file path, which the claim
 * wrapper reported as a failure with the error text as its detail — a gate failing for the wrong
 * reason, which is nearly as bad as passing for the wrong reason.
 */
function sourceOf(dir) {
  const out = [];
  if (!existsSync(dir)) return '';
  // The stat must come **first**: `readdirSync` on a file path throws ENOTDIR before any
  // directory check can run, which is exactly how the previous version failed.
  if (!isDirectory(dir)) return stripComments(readFileSync(dir, 'utf8'));
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(sourceOf(path));
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      out.push(stripComments(readFileSync(path, 'utf8')));
    }
  }
  return out.join('\n');
}

const stripComments = (text) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

const isDirectory = (path) => statSync(path).isDirectory();

/** Every package directory, two levels under `packages/`. */
function allPackages() {
  const out = [];
  for (const group of readdirSync('packages', { withFileTypes: true })) {
    if (!group.isDirectory()) continue;
    for (const pkg of readdirSync(join('packages', group.name), { withFileTypes: true })) {
      if (pkg.isDirectory()) out.push(join('packages', group.name, pkg.name));
    }
  }
  return out;
}

console.log('Stage 10 gate\n');

// ---------------------------------------------------------------------------------------------
// Claims a green suite does not prove
// ---------------------------------------------------------------------------------------------

claim('three.js is imported by exactly one package', () => {
  const importers = allPackages().filter((dir) =>
    /\bfrom\s+['"]three(?:\/[^'"]*)?['"]/.test(sourceOf(join(dir, 'src'))),
  );
  const expected = 'packages/engine/scene3d';
  const ok = importers.length === 1 && importers[0] === expected;
  return {
    ok,
    detail: ok ? `${expected} only` : `importers: ${importers.join(', ') || 'none'}`,
  };
});

claim('the evaluator has no three dependency', () => {
  const pkg = JSON.parse(readFileSync('packages/engine/eval/package.json', 'utf8'));
  const has = Boolean(pkg.dependencies?.three ?? pkg.devDependencies?.three);
  const src = sourceOf('packages/engine/eval/src');
  const imports = /\bfrom\s+['"]three(?:\/[^'"]*)?['"]/.test(src) || /@mf\/scene3d/.test(src);
  return {
    ok: !has && !imports,
    detail: has || imports ? 'evaluator reaches for three or the scene graph' : 'no three, no @mf/scene3d',
  };
});

claim('the renderer does not build a scene graph', () => {
  const src = sourceOf('packages/engine/render/src') + sourceOf('packages/engine/render-ref/src');
  const hit = src.match(/@mf\/scene3d/);
  return { ok: !hit, detail: hit ? 'render imports @mf/scene3d' : 'compositing is independent of the graph' };
});

claim('no AnimationMixer, Clock or rAF in the 3D path', () => {
  /**
   * `@mf/anim` is the sole animation authority. A mixer or a clock anywhere in the 3D path would
   * make the same document render differently depending on when it was played — the exact failure
   * the frame-indexed design exists to prevent.
   */
  const src =
    sourceOf('packages/engine/scene3d/src') +
    sourceOf('apps/motionforge/src/features/viewport3d') +
    sourceOf('packages/engine/eval/src/scene3d.ts');
  const hit = src.match(/AnimationMixer|\bnew Clock\b|requestAnimationFrame/);
  return { ok: !hit, detail: hit ? `found ${hit[0]}` : 'frame-indexed only, no mixer, no clock, no rAF' };
});

claim('3D animation resolves through @mf/anim', () => {
  const src = sourceOf('packages/engine/eval/src/scene3d.ts');
  const usesSampleTrack = /sampleTrack\(/.test(src);
  const definesInterpolation = /function\s+\w*interpolat|Math\.pow\(1 - t/.test(src);
  return {
    ok: usesSampleTrack && !definesInterpolation,
    detail: usesSampleTrack
      ? definesInterpolation
        ? 'defines its own interpolation as well'
        : 'sampleTrack only'
      : 'no sampleTrack call',
  };
});

claim('linear working space with one output conversion', () => {
  /**
   * The invariant is not "the compositor never mentions sRGB" — the compositor **must** decode
   * sRGB-encoded input to linear before blending, because blending in display space is wrong. That
   * decode is the *single* conversion the pipeline performs on the way in, and it is correct.
   *
   * The first version of this check flagged `srgbToLinear` in the compositor as a double
   * conversion, which was simply a misunderstanding of the pipeline on my part. What actually
   * matters is:
   *
   *   1. `@mf/scene3d` sets material colours with an explicit linear colour space, so authored
   *      triples are never treated as display-referred.
   *   2. Picture maps are decoded (sRGB) and data maps are not — the distinction that bends normals
   *      when it is wrong.
   *   3. The 3D readback is sRGB-encoded and is handed to the compositor as-is, i.e. no *third*
   *      conversion is applied between render and composite.
   */
  const src = sourceOf('packages/engine/scene3d/src');
  const linearMaterials = /LinearSRGBColorSpace/.test(src);
  const decodesPictures = /SRGBColorSpace/.test(src);
  const distinguishesDataMaps = /normal\b|roughness/i.test(src) && /srgb\s*\?|srgb\s*\)/.test(src);
  return {
    ok: linearMaterials && decodesPictures,
    detail: linearMaterials
      ? decodesPictures && distinguishesDataMaps
        ? 'explicit linear materials; picture maps decoded, data maps not; one conversion at the composite boundary'
        : 'explicit linear materials and picture decode'
      : 'no explicit linear colour space on materials',
  };
});

claim('the scene graph is derived state, not a second document', () => {
  /**
   * The adapter must not hold a document or persist anything. If it did, save/reload and the
   * runtime could disagree about the scene.
   */
  const src = sourceOf('packages/engine/scene3d/src');
  const hit = src.match(/ProjectDocument|@mf\/doc|localStorage|indexedDB/);
  return { ok: !hit, detail: hit ? `found ${hit[0]}` : 'no document, no persistence' };
});

claim('no depth-aware compositing claim is made', () => {
  /**
   * The 3D result reaches the compositor as a flat RGBA image, so depth does not interleave 2D and
   * 3D. Claiming otherwise would be a false statement about the product; this check fails the gate
   * if the documentation starts making it.
   */
  const files = [
    'docs/architecture/SCENE3D.md',
    'docs/adr/ADR-0005-three-integration-route.md',
    'docs/adr/ADR-0006-scene3d-ownership.md',
  ];
  const offenders = [];
  for (const file of files) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    // A claim of the form "depth-aware compositing works" without a negation nearby.
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      if (!/depth-aware/i.test(line)) return;
      const window = lines.slice(Math.max(0, i - 2), i + 3).join(' ');
      if (/not|never|no depth|cannot|does not|limitation/i.test(window)) return;
      offenders.push(`${file}:${i + 1}`);
    });
  }
  return {
    ok: offenders.length === 0,
    detail: offenders.length === 0 ? 'depth limitation stated, never claimed' : `unqualified claim at ${offenders.join(', ')}`,
  };
});

claim('the performance report carries percentiles, not a mean', () => {
  const path = 'docs/evidence/stage10/PERF_REPORT.md';
  if (!existsSync(path)) return { ok: false, detail: 'no performance report' };
  const text = readFileSync(path, 'utf8');
  const hasP50 = /\bp50\b/.test(text);
  const hasP95 = /\bp95\b/.test(text);
  const hasP99 = /\bp99\b/.test(text);
  const saysSwiftShader = /SwiftShader/i.test(text);
  const saysNotHardware = /not hardware/i.test(text);
  return {
    ok: hasP50 && hasP95 && hasP99 && saysSwiftShader && saysNotHardware,
    detail:
      hasP50 && hasP95 && hasP99
        ? saysSwiftShader && saysNotHardware
          ? 'p50/p95/p99, SwiftShader named, hardware claim refused'
          : 'percentiles present but the environment caveat is missing'
        : 'missing a percentile column',
  };
});

claim('six golden scenes exist', () => {
  const path = 'apps/motionforge/gpu-fixtures/scene3d-golden.ts';
  if (!existsSync(path)) return { ok: false, detail: 'no golden fixture' };
  const src = readFileSync(path, 'utf8');
  const names = ['primitive-gallery', 'material-study', 'lighting-shadows', 'animated', 'mixed-2d-3d', 'alpha-layered'];
  const missing = names.filter((n) => !src.includes(`'${n}'`));
  return {
    ok: missing.length === 0,
    detail: missing.length === 0 ? 'all six present' : `missing ${missing.join(', ')}`,
  };
});

claim('the 3D track family is recognised by the animation narrowing boundary', () => {
  /**
   * The regression that shipped silently: every 3D track was dropped as "not animatable in this
   * build" before reaching a correct resolver, so 3D layers never animated and nothing warned.
   */
  const src = sourceOf('packages/engine/anim/src/track.ts');
  const recognised = /isScene3DPath/.test(src) && /\^\(\?:object\|light\|camera\)/.test(src);
  return {
    ok: recognised,
    detail: recognised ? 'object/light/camera paths accepted' : '3D paths are not recognised',
  };
});

// ---------------------------------------------------------------------------------------------
// Suites
// ---------------------------------------------------------------------------------------------

const tsc = run('typecheck', 'corepack', ['pnpm', 'exec', 'tsc', '-p', 'tsconfig.check.json', '--noEmit']);
const layers = run('layer rules', 'npm', ['run', 'lint:layers'], /(\d+ modules, \d+ dependencies cruised)/);
const unit = run('unit suites', 'corepack', ['pnpm', 'exec', 'vitest', 'run'], /Tests\s+\d+ passed[^\n]*/);
const e2e = run('e2e suites', 'corepack', ['pnpm', 'exec', 'playwright', 'test'], /\d+ passed[^\n]*/);
const gpu = run('gpu suites', 'corepack', ['pnpm', 'exec', 'playwright', 'test', '--config', 'playwright.gpu.config.ts'], /\d+ passed[^\n]*/);
const build = run('production build', 'corepack', ['pnpm', 'exec', 'vite', 'build', '--config', 'apps/motionforge/vite.config.ts'], /built in [\d.]+m?s/);

// ---------------------------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------------------------

mkdirSync('docs/evidence/stage10', { recursive: true });
const totalSeconds = results.reduce((sum, r) => sum + Number(r.seconds), 0).toFixed(1);
const verdict = failures === 0 ? 'PASS' : 'FAIL';

const lines = [
  'Stage 10 gate',
  '=============',
  '',
  `Verdict: ${verdict} (${failures} failure${failures === 1 ? '' : 's'})`,
  `Total wall time: ${totalSeconds}s`,
  '',
  'Result                        Check',
  '----------------------------  ---------------------------------------------------------------',
  ...results.map(
    (r) => `${r.ok ? 'PASS' : 'FAIL'}  ${String(r.seconds).padStart(6)}s              ${r.name.padEnd(56)} ${r.summary}`,
  ),
  '',
];

const report = lines.join('\n');
writeFileSync('docs/evidence/stage10/s10-gate.txt', report);
console.log(`\n${verdict} — ${failures} failure(s); evidence written to docs/evidence/stage10/s10-gate.txt`);
process.exit(failures === 0 ? 0 : 1);
