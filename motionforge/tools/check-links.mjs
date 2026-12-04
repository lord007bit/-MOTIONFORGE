#!/usr/bin/env node
/**
 * Relative-link check for Markdown (renovation R1, plan R1 risk "cleanup breaks a document link").
 *
 * Usage (from motionforge/):
 *   node tools/check-links.mjs            # strict set: current docs; exits 1 on a broken link
 *   node tools/check-links.mjs --all      # every Markdown file, report only (historical docs
 *                                         # may cite paths that moved; see docs/archive/root-history)
 *
 * Checks only relative file links `[text](path)` and `[text](path#anchor)` — not URLs, and not
 * anchors inside the target. Paths are resolved against the linking file.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const ROOT = resolve('..'); // repository root (this script runs from motionforge/)
const STRICT = [
  'README.md',
  'MotionForge - Audit and Renovation Plan.md',
  'motionforge/README.md',
  'motionforge/docs/ARCHITECTURE.md',
  'motionforge/docs/renovation',
  'motionforge/docs/adr',
  'motionforge/docs/archive/root-history/README.md',
  'motionforge/tools/probes/README.md',
  'motionforge/THIRD_PARTY_NOTICES.md',
  'motionforge/CHANGELOG.md',
  'motionforge/docs/USER_GUIDE.md',
  'motionforge/docs/SETUP_AND_GPU_PERFORMANCE_GUIDE.md',
  'motionforge/docs/LICENSE_GUIDE.md',
  'motionforge/licenses/README.md',
];
const all = process.argv.includes('--all');

function walk(p, out) {
  const abs = join(ROOT, p);
  if (!existsSync(abs)) return;
  if (statSync(abs).isDirectory()) {
    for (const e of readdirSync(abs)) {
      if (e === 'node_modules' || e === '.git' || e === 'test-results' || e === 'dist' || e === 'tmp') continue;
      walk(join(p, e), out);
    }
  } else if (p.endsWith('.md')) out.push(p);
}

const files = [];
for (const p of all ? ['.'] : STRICT) walk(p, files);

const broken = [];
for (const file of files) {
  const text = readFileSync(join(ROOT, file), 'utf8').replace(/```[\s\S]*?```/g, '');
  for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    let target = m[1];
    if (/^[a-z]+:/i.test(target) || target.startsWith('#')) continue;
    target = decodeURIComponent(target.split('#')[0]);
    if (!target) continue;
    const abs = resolve(join(ROOT, dirname(file)), target);
    if (!existsSync(abs)) broken.push(`${file}: ${m[1]}`);
  }
}

console.log(`${String(files.length)} Markdown files checked (${all ? 'all' : 'strict set'}); ${String(broken.length)} broken relative links.`);
for (const b of broken) console.log(`  ✗ ${b}`);
if (!all && broken.length > 0) process.exit(1);
