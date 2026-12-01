#!/usr/bin/env node
/**
 * Profiling harness, summary step (renovation R1.7).
 *
 * Merges `test-results/perf/cpu/*.json` and `test-results/perf/browser/*.json` into
 * `test-results/perf/summary.json` and prints a Markdown table (median / p95 per phase) that can
 * be pasted into a stage report. Reads only; never writes into tracked paths.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = 'test-results/perf';
const read = (dir) =>
  existsSync(join(ROOT, dir))
    ? Object.fromEntries(
        readdirSync(join(ROOT, dir))
          .filter((f) => f.endsWith('.json'))
          .map((f) => [f.replace(/\.json$/, ''), JSON.parse(readFileSync(join(ROOT, dir, f), 'utf8'))]),
      )
    : {};

const cpu = read('cpu');
const browser = read('browser');
const scenes = [...new Set([...Object.keys(cpu), ...Object.keys(browser)])].sort();
if (scenes.length === 0) {
  console.error('summarise: no reports under test-results/perf — run `corepack pnpm run perf:profile`.');
  process.exit(1);
}

const fmt = (s) => (s && s.n ? `${s.medianMs} / ${s.p95Ms}` : '—');
const rows = scenes.map((id) => {
  const c = cpu[id]?.phases ?? {};
  const b = browser[id]?.phases ?? {};
  return [
    id,
    fmt(c.graph),
    fmt(c.evaluate),
    fmt(c.compile),
    fmt(b.graph),
    fmt(browser[id]?.warmup?.phases?.graph),
    fmt(b.evaluate),
    fmt(b.compile),
    fmt(b.render3d),
    fmt(b['worker-roundtrip']),
    fmt(browser[id]?.stepLatency),
  ];
});
const header = ['Scene', 'CPU graph', 'CPU evaluate', 'CPU compile', 'Browser graph', 'Browser graph (cold, open)', 'Browser evaluate', 'Browser compile', 'Browser 3D', 'Worker round-trip', 'Scrub step'];
const table = [
  `| ${header.join(' | ')} |`,
  `|${header.map(() => '---').join('|')}|`,
  ...rows.map((r) => `| ${r.join(' | ')} |`),
].join('\n');

const anyBrowser = Object.values(browser)[0];
const anyCpu = Object.values(cpu)[0];
const summary = {
  generatedAt: new Date().toISOString(),
  cpuEnvironment: anyCpu?.environment ?? null,
  browserEnvironment: anyBrowser?.environment ?? null,
  units: 'milliseconds, "median / p95"',
  scenes: Object.fromEntries(scenes.map((id) => [id, { cpu: cpu[id] ?? null, browser: browser[id] ?? null }])),
  markdown: table,
};
writeFileSync(join(ROOT, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(`Values are median / p95 in ms.\nCPU: ${anyCpu?.environment?.cpu ?? 'n/a'} (${anyCpu?.environment?.runtime ?? ''})\nAdapter: ${JSON.stringify(anyBrowser?.environment?.adapter ?? null)}\n`);
console.log(table);
