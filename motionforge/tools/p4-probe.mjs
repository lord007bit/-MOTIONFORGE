/**
 * P4 — does GPU compute actually pay for particles on this hardware?
 *
 * ## What this measures, and what it refuses to measure
 *
 * The question is not "is a GPU faster than a CPU". It is: **at what particle count, on what
 * device, does moving the integration to a compute pass beat doing it in JavaScript** — after
 * paying for buffer upload, dispatch and (if the picture needs it) readback. A measurement
 * that reports a kernel's raw throughput and stops answers a different question and
 * flatters the GPU.
 *
 * So every row here is end-to-end: the CPU number is the real `simulateParticles` +
 * `buildSnapshot` call the app makes, and the GPU number is a real dispatch through
 * `@mf/gpu`'s executor with a real readback of the resulting state. Nothing is extrapolated.
 *
 * ## SwiftShader
 *
 * Playwright's headless Chromium runs WebGPU on SwiftShader, a CPU rasteriser. It is a
 * *conformance* implementation: it is excellent for proving a shader is correct and it is
 * meaningless as a statement about GPU performance — it literally runs on the CPU, behind a
 * driver and a command-buffer marshalling layer. Results from this run are reported as
 * **SwiftShader**, never as "GPU", and the report draws no hardware conclusion from them.
 * Where a number here would be dishonest to present as a device characteristic, the report
 * says so.
 *
 * ## Reproducibility
 *
 * Fixed seeds, fixed capacities, fixed step counts, a warm-up pass before timing, and the
 * median of N runs rather than a mean (one GC pause should not move the headline number).
 * The output is JSON so a later run can be diffed against this one instead of being
 * remembered.
 */

import { chromium } from '@playwright/test';
import { writeFileSync, mkdirSync } from 'node:fs';

const OUT_DIR = 'docs/evidence/stage8';

const CAPACITIES = [500, 2_000, 5_000, 10_000, 20_000];
const RUNS = 9;
const STEPS = 60;

async function measure(page) {
  return page.evaluate(
    async ({ capacities, runs: runCount, steps }) => {
      const mod = await import('/gpu-fixtures/p4-probe-impl.ts');
      return mod.measure(capacities, runCount, steps);
    },
    { capacities: CAPACITIES, runs: RUNS, steps: STEPS },
  );
}

const main = async () => {
  mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({
    args: [
      '--enable-unsafe-webgpu',
      '--enable-features=Vulkan',
      '--use-vulkan=swiftshader',
      '--use-angle=swiftshader',
      '--no-sandbox',
    ],
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto(process.env.P4_URL ?? 'http://127.0.0.1:5199/gpu-fixtures/p4-probe.html');
  await page.waitForFunction('globalThis.__p4Ready === true', null, { timeout: 120_000 });

  const result = await measure(page);
  await browser.close();

  const payload = {
    measuredAt: new Date().toISOString(),
    environment: result.adapter,
    maxWorkgroupSize: result.maxWorkgroupSize,
    capacities: CAPACITIES,
    runs: RUNS,
    steps: STEPS,
    rows: result.rows,
    errors,
    note:
      'SwiftShader is a CPU implementation of WebGPU. These numbers measure dispatch and readback overhead; they are NOT physical GPU performance and must not be quoted as such.',
  };
  writeFileSync(`${OUT_DIR}/p4-probe.json`, JSON.stringify(payload, null, 2));

  console.log(`\nP4 — particle simulation cost, ${result.adapter.description || result.adapter.vendor}`);
  console.log(`     (${result.adapter.isFallback ? 'SOFTWARE — SwiftShader, not a physical GPU' : 'hardware adapter'})`);
  console.log('');
  console.log(
    'capacity | CPU full | CPU integ | CPU snap | GPU dispatch | GPU readback | like-for-like | full-path | state KB',
  );
  console.log(
    '---------|----------|-----------|----------|--------------|--------------|---------------|-----------|---------',
  );
  for (const row of result.rows) {
    const cpuFull = row.cpuSimMs + row.cpuSnapshotMs;
    const cpuInteg = row.cpuIntegrateOnlyMs;
    const gpu = row.gpuDispatchMs + row.gpuReadbackMs;
    console.log(
      `${String(row.capacity).padStart(8)} | ${row.cpuSimMs.toFixed(2).padStart(8)} | ${cpuInteg
        .toFixed(2)
        .padStart(9)} | ${row.cpuSnapshotMs.toFixed(2).padStart(8)} | ${row.gpuDispatchMs
        .toFixed(2)
        .padStart(12)} | ${row.gpuReadbackMs.toFixed(2).padStart(12)} | ${(gpu - cpuInteg)
        .toFixed(2)
        .padStart(13)} | ${(gpu - cpuFull).toFixed(2).padStart(9)} | ${(row.stateBytes / 1024)
        .toFixed(0)
        .padStart(8)}`,
    );
  }
  console.log('');
  if (errors.length > 0) console.log('errors:', errors.slice(0, 5));
};

await main();
