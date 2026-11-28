/**
 * The S8 gate, run as a script so the report's numbers come from one reproducible command.
 *
 * Every gate item in the stage report maps to a check here. The script does not grade anything
 * — it runs each suite and prints what happened, so a reader can see a failure rather than a
 * hand-written "PASS".
 */
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const results = [];

function run(name, cmd, args, match) {
  const started = Date.now();
  const r = spawnSync(cmd, args, { encoding: 'utf8', shell: false, timeout: 900_000 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const summary = match ? (out.match(match)?.[0] ?? '<no summary line>') : (r.status === 0 ? 'exit 0' : `exit ${r.status}`);
  const ok = r.status === 0;
  results.push({ name, ok, summary: summary.trim(), seconds });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  (${seconds}s)  ${summary.trim()}`);
  return { ok, out };
}

const tsc = run('typecheck', 'corepack', ['pnpm', 'exec', 'tsc', '-p', 'tsconfig.check.json', '--noEmit']);
const layers = run('layer rules', 'npm', ['run', 'lint:layers'], /(\d+ modules, \d+ dependencies cruised)/);
const unit = run('unit suites', 'corepack', ['pnpm', 'exec', 'vitest', 'run'], /Tests\s+\d+ passed[^\n]*/);
const e2e = run('e2e suites', 'corepack', ['pnpm', 'exec', 'playwright', 'test'], /\d+ passed[^\n]*/);
const gpu = run('gpu suites', 'corepack', ['pnpm', 'exec', 'playwright', 'test', '--config', 'playwright.gpu.config.ts'], /\d+ passed[^\n]*/);
const build = run('production build', 'corepack', ['pnpm', 'exec', 'vite', 'build', '--config', 'apps/motionforge/vite.config.ts'], /built in [\d.]+m?s/);

/**
 * The boundary rules are only worth reporting as part of the gate if they can fail. The
 * boundary-enforcement.txt evidence shows they do; this records the current count so a rule
 * quietly deleted from the config would change the number below.
 */
const ruleCount = (results.length, (await import('node:fs')).readFileSync('tools/dependency-cruiser.cjs', 'utf8').match(/name: '[a-z0-9-]+'/g) ?? []).filter((n) => !n.includes('no-orphans-off')).length;

const lines = [
  'Stage 8 gate — run on the final tree',
  `date: ${new Date().toISOString()}`,
  '',
  ...results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(20)} ${r.seconds.padStart(7)}s  ${r.summary}`),
  '',
  `dependency rules defined: ${String(ruleCount)}`,
  '',
  'Not covered by this script, and checked separately:',
  '  - P4 reproducibility        node tools/p4-probe.mjs        -> p4-reproducibility.txt',
  '  - CPU/GPU parity            node tools/parity.mjs          -> parity.json, parity-reproducibility.txt',
  '  - particles in the app      node tools/probe-particles5.mjs -> app-particles.txt + screenshots',
  '  - particle persistence      node tools/probe-persistence.mjs -> persistence.txt',
].join('\n');

mkdirSync('docs/evidence/stage8', { recursive: true });
writeFileSync('docs/evidence/stage8/s8-gate.txt', lines + '\n');
console.log(`\n${lines}`);
console.log(`\noverall: ${results.every((r) => r.ok) ? 'PASS' : 'FAIL'}`);
