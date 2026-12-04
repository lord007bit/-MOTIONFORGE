#!/usr/bin/env node
/**
 * Profiling harness on the machine's own GPU (owner item D11, R8).
 *
 *   corepack pnpm run perf:profile:hardware                 Playwright's Chromium, headless
 *   corepack pnpm run perf:profile:hardware -- --chrome     the installed Google Chrome
 *   corepack pnpm run perf:profile:hardware -- --edge       the installed Microsoft Edge
 *   corepack pnpm run perf:profile:hardware -- --headed     show the browser window
 *
 * Sets `MF_PERF_ADAPTER=hardware` (and the channel / headed switches) and runs `perf:profile`, so it
 * works the same in bash, PowerShell and cmd. The browser stage fails if WebGPU hands the page a
 * software adapter. Results: `test-results/perf/summary.json` and the table printed at the end.
 * Guide: docs/SETUP_AND_GPU_PERFORMANCE_GUIDE.md.
 */
import { spawnSync } from 'node:child_process';

// `pnpm run x -- --chrome` may pass the `--` through; it is not an option.
const args = new Set(process.argv.slice(2).filter((a) => a !== '--'));
const env = { ...process.env, MF_PERF_ADAPTER: 'hardware' };
if (args.has('--chrome')) env.MF_PERF_CHANNEL = 'chrome';
if (args.has('--edge')) env.MF_PERF_CHANNEL = 'msedge';
if (args.has('--headed')) env.MF_PERF_HEADED = '1';
const unknown = [...args].filter((a) => !['--chrome', '--edge', '--headed'].includes(a));
if (unknown.length > 0) {
  console.error(`run-hardware: unknown option ${unknown.join(' ')} (use --chrome, --edge, --headed)`);
  process.exit(2);
}
console.log(`Hardware profiling run: browser ${env.MF_PERF_CHANNEL ?? "Playwright's Chromium"}, ${env.MF_PERF_HEADED ? 'headed' : 'headless'}.`);
const run = spawnSync('corepack pnpm run perf:profile', { stdio: 'inherit', shell: true, env });
process.exit(run.status ?? 1);
