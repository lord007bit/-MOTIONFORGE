#!/usr/bin/env node
/**
 * R8.5: no fixed sleeps in tests (plan §10.3, "condition waits instead of timers").
 *
 * Fails when `waitForTimeout(` appears in any file under `tests/` other than
 * `tests/support/conditions.ts`, which holds `observeFor` — the single, reasoned timed wait for
 * cases where elapsed time is itself the measurement. The performance harness's sampling window
 * (`tests/perf-browser/`) is a measurement interval and is allowed there.
 *
 * Usage: node tools/check-test-timers.mjs   (exit 1 and a list on violation)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const testsDir = join(root, 'tests');
const allowed = new Set([join('tests', 'support', 'conditions.ts')]);
const allowedDirs = [join('tests', 'perf-browser') + sep];

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) yield path;
  }
}

const violations = [];
let observed = 0;
for (const file of walk(testsDir)) {
  const rel = relative(root, file);
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (line.includes('observeFor(page') || /observeFor\(\w+,/.test(line)) observed += 1;
    if (!line.includes('waitForTimeout(')) return;
    if (allowed.has(rel) || allowedDirs.some((d) => rel.startsWith(d))) return;
    violations.push(`${rel}:${String(i + 1)}: ${line.trim()}`);
  });
}

if (violations.length > 0) {
  console.error(`check-test-timers: ${String(violations.length)} fixed sleep(s); wait for a condition (tests/support/conditions.ts):`);
  for (const v of violations) console.error(`  ${v}`);
  process.exit(1);
}
console.log(`check-test-timers: no fixed sleeps; ${String(observed)} reasoned observeFor call(s).`);
