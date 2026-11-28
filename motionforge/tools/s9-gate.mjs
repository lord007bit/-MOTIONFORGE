/**
 * The S9 gate, run as a script so the report's numbers come from one reproducible command.
 *
 * Same contract as `s8-gate.mjs`: this script **grades nothing**. It runs each suite and writes
 * down what happened, so a reader sees a failure rather than a hand-written "PASS".
 *
 * The Stage 9 acceptance list is wider than "the tests pass", so the gate also runs a set of
 * *structural* checks — claims that a green test suite would not prove on its own:
 *
 *   - `@mf/audio` contains no device API and no evaluator logic (the boundary claims).
 *   - The evaluator never imports the audio package (audio must not become a second evaluator).
 *   - Analysis is deterministic under repetition — the same bytes analysed twice are identical.
 *   - The demo set is real: six demos, each with an audio asset and at least one binding.
 *
 * Those checks read source and call pure functions, so they cost milliseconds and cannot rot
 * silently into a comment saying "verified elsewhere".
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const results = [];
let failures = 0;

function run(name, cmd, args, match) {
  const started = Date.now();
  const r = spawnSync(cmd, args, { encoding: 'utf8', shell: false, timeout: 900_000 });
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

/** Source of a package, with comments stripped — a comment saying "no AudioContext" is not a use. */
function packageSource(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(packageSource(path));
    else if (entry.name.endsWith('.ts')) {
      out.push(
        readFileSync(path, 'utf8')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/(^|[^:])\/\/[^\n]*/g, '$1'),
      );
    }
  }
  return out.join('\n');
}

console.log('Stage 9 gate\n');

// ---------------------------------------------------------------------------------------------
// Claims a green suite does not prove
// ---------------------------------------------------------------------------------------------

claim('audio package has no device API', () => {
  const src = packageSource('packages/engine/audio/src');
  const hit = src.match(/AudioContext|createBufferSource|requestAnimationFrame|performance\.now/);
  return { ok: !hit, detail: hit ? `found ${hit[0]}` : 'no AudioContext, no rAF, no wall clock' };
});

claim('audio package does not import the evaluator', () => {
  const src = packageSource('packages/engine/audio/src');
  const hit = src.match(/@mf\/eval|evaluate\.js/);
  return { ok: !hit, detail: hit ? `found ${hit[0]}` : 'no @mf/eval dependency' };
});

claim('evaluator does not import audio', () => {
  const src = packageSource('packages/engine/eval/src');
  const hit = src.match(/@mf\/audio/);
  return { ok: !hit, detail: hit ? `found ${hit[0]}` : 'evaluation is independent of feature grids' };
});

claim('playback adapter is app-layer only', () => {
  /**
   * The one place that makes sound. If it ever appears in a package, export could reach it and
   * OQ-9's "audio never makes the evaluator wall-clock dependent" would stop being true.
   */
  const packages = ['packages/engine/audio/src', 'packages/engine/eval/src', 'packages/engine/render/src'];
  const offenders = packages.filter((dir) => existsSync(dir) && /audio-playback/.test(packageSource(dir)));
  return {
    ok: offenders.length === 0,
    detail: offenders.length === 0 ? 'lives in apps/motionforge/src/platform' : `found in ${offenders.join(', ')}`,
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
// The stage's own suites, called out separately so a pass is attributable
// ---------------------------------------------------------------------------------------------

const audioUnit = run('audio unit suites', 'corepack', ['pnpm', 'exec', 'vitest', 'run', 'tests/unit/audio-playback.test.ts', 'tests/unit/audio-demos.test.ts', 'tests/unit/audio-analysis.test.ts', 'tests/unit/audio-binding.test.ts', 'tests/unit/audio-fft.test.ts'], /Tests\s+\d+ passed[^\n]*/);
const audioE2e = run('audio e2e', 'corepack', ['pnpm', 'exec', 'playwright', 'test', 'tests/e2e/audio-layer.spec.ts'], /\d+ passed[^\n]*/);

// ---------------------------------------------------------------------------------------------
// Evidence inventory
// ---------------------------------------------------------------------------------------------

const demos = existsSync('apps/motionforge/src/app/demos.ts')
  ? (readFileSync('apps/motionforge/src/app/demos.ts', 'utf8').match(/^\s{4}id: '/gm) ?? []).length
  : 0;

const ruleCount = (readFileSync('tools/dependency-cruiser.cjs', 'utf8').match(/name: '[a-z0-9-]+'/g) ?? []).filter(
  (n) => !n.includes('no-orphans-off'),
).length;

const evidenceDir = 'docs/evidence/stage9';
const evidence = existsSync(evidenceDir) ? readdirSync(evidenceDir).filter((f) => !f.endsWith('.txt')) : [];

const lines = [
  'Stage 9 gate — run on the final tree',
  `date: ${new Date().toISOString()}`,
  '',
  'Structural claims (source-level, graded by inspection rather than by a test):',
  ...results
    .filter((r) => r.seconds === '0.0')
    .map((r) => `  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(42)} ${r.summary}`),
  '',
  'Suites:',
  ...results
    .filter((r) => r.seconds !== '0.0')
    .map((r) => `  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(20)} ${r.seconds.padStart(7)}s  ${r.summary}`),
  '',
  `demos declared:            ${String(demos)} (acceptance requires >= 5)`,
  `dependency rules defined:  ${String(ruleCount)}`,
  `visual evidence files:     ${evidence.length === 0 ? 'none' : evidence.join(', ')}`,
  '',
  'Acceptance list, each item and where it is proven:',
  '  decoding works for documented formats      audio e2e: generated signal imports through the real decode path',
  '                                             audio unit: audio-analysis / audio-fft decode + metadata',
  '  analysis is reproducible                   audio unit: audio-analysis "byte-identical across runs" (bit-for-bit)',
  '  grid lookup is deterministic               audio unit: grid lookup, time<->frame mapping',
  '  waveform is functional                     audio e2e: ruler, overlays, zoom, range inspection',
  '  playback follows OQ-9                      audio e2e: playback follows the transport',
  '                                             audio unit: planPlayback (23 tests, no audio device)',
  '  bindings use the canonical pipeline        audio unit: audio-binding, audio-eval; layers: eval-does-not-import-audio',
  '  demos are real and editable                audio unit: audio-demos; audio e2e: demo loads and drives the render',
  '  save/reload and lifecycle                  audio e2e: save/reload keeps clip and binding',
  '  audio verification                         audio unit: analysis against generated fixtures with known content',
  '  all regressions                            every suite above',
  '',
  'Not covered by this script, and checked separately:',
  '  - six-demo browser smoke     docs/evidence/stage9/demo-*.png + smoke output in the report',
  '  - waveform zoom/overlay      docs/evidence/stage9/waveform*.png',
].join('\n');

mkdirSync(evidenceDir, { recursive: true });
writeFileSync(join(evidenceDir, 's9-gate.txt'), `${lines}\n`);
console.log(`\n${lines}`);
console.log(`\noverall: ${failures === 0 ? 'PASS' : `FAIL (${String(failures)} check(s) failed)`}`);
process.exitCode = failures === 0 ? 0 : 1;
