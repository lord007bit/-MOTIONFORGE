/**
 * R4 risk check: "timeline rendering performance with many rows (virtualise rows if the harness
 * shows a need)". A **measurement tool**, opt-in like the evidence capture specs:
 *
 *   MF_TIMELINE_PERF=1 corepack pnpm exec playwright test --config playwright.config.ts r4-timeline-perf.spec.ts
 *
 * It exports a one-solid animated project through the app's own "Package project…", replicates the
 * layer (with its keyed tracks) to N layers in `document.json`, re-signs the package checksums and
 * imports it. Then it measures: time to show all rows, playhead step latency (ruler →, which
 * re-renders every row's playhead-dependent state), timeline wheel-scroll long tasks, and DOM size.
 * Results go to `test-results/r4-timeline-perf.json` and are quoted in R4_RESULTS.md.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { readZip, writeZip } from '../../packages/engine/project-store/src/zip.js';
import { expect, test } from '@playwright/test';
import { observeFor } from '../support/conditions.js';

test.use({
  launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'] },
  viewport: { width: 1600, height: 1000 },
});
test.skip(process.env['MF_TIMELINE_PERF'] !== '1', 'measurement tool: set MF_TIMELINE_PERF=1');

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

for (const N of [1, 50, 200]) {
  test(`timeline with ${String(N)} animated layers`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto('/');
    await page.getByRole('button', { name: 'Create a project' }).first().click();
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await page.getByRole('button', { name: 'Add layer' }).click();
    await page.getByRole('menuitem', { name: 'Solid', exact: true }).click();
    await page.getByRole('grid', { name: 'Composition layers' }).getByRole('row').first().click();
    for (const p of ['Position X', 'Position Y', 'Opacity']) {
      await page.getByRole('button', { name: `Set ${p} keyframe at frame 0`, exact: true }).click();
    }
    const ruler = page.getByRole('slider', { name: 'Playhead position' });
    await ruler.focus();
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('Shift+ArrowRight');
    for (const p of ['Position X', 'Position Y', 'Opacity']) {
      await page.getByRole('button', { name: `Set ${p} keyframe at frame 30`, exact: true }).click();
    }

    // Export, replicate, re-sign.
    await page.getByRole('navigation', { name: 'Panel navigation' }).getByRole('button', { name: 'Project', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Package project…', exact: true }).click();
    const file = await download;
    const zip: Record<string, Uint8Array> = {};
    for (const e of await readZip(new Uint8Array(readFileSync(await file.path())))) zip[e.name] = e.data;
    const strFromU8 = (b: Uint8Array) => new TextDecoder().decode(b);
    const strToU8 = (t: string) => new TextEncoder().encode(t);
    const doc = JSON.parse(strFromU8(zip['document.json']!)) as {
      compositions: { layers: { id: string; name: string }[]; tracks: { layerId: string }[] }[];
    };
    const comp = doc.compositions[0]!;
    const [layer] = comp.layers;
    const tracks = comp.tracks.filter((t) => t.layerId === layer!.id);
    for (let i = 2; i <= N; i += 1) {
      const id = `${layer!.id}-r${String(i)}`;
      comp.layers.push({ ...layer!, id, name: `Solid ${String(i)}` });
      for (const t of tracks) comp.tracks.push({ ...t, layerId: id });
    }
    zip['document.json'] = strToU8(JSON.stringify(doc));
    const manifest = JSON.parse(strFromU8(zip['manifest.json']!)) as { checksums: { files: Record<string, string> } };
    manifest.checksums.files['document.json'] = sha(zip['document.json']);
    zip['manifest.json'] = strToU8(JSON.stringify(manifest));
    const pkg = writeZip(Object.entries(zip).map(([name, data]) => ({ name, data })));

    // Start from an empty library, import, and time from opening the project to all rows loaded.
    await page.evaluate(() => { indexedDB.deleteDatabase('motionforge'); indexedDB.deleteDatabase('motionforge-blobs'); });
    await page.reload();
    await page.getByTestId('import-package-input').setInputFiles({ name: 'heavy.mfproj', mimeType: 'application/zip', buffer: Buffer.from(pkg) });
    const entry = page.getByRole('option').first();
    await expect(entry).toBeVisible({ timeout: 30_000 });
    const t0 = Date.now();
    await entry.click();
    const timeline = page.getByTestId('timeline');
    await expect.poll(async () => page.evaluate(() => (window as unknown as { __mfDocument?: { compositions: { layers: unknown[] }[] } }).__mfDocument?.compositions[0]?.layers.length ?? 0), { timeout: 60_000 }).toBe(N);

    await expect(timeline.getByText(`Solid ${String(N)}`, { exact: true })).toBeAttached({ timeout: 60_000 });
    const openMs = Date.now() - t0;
    const domNodes = await timeline.evaluate((el) => el.querySelectorAll('*').length);

    // Long tasks while stepping the playhead and scrolling.
    await page.evaluate(() => {
      const w = window as unknown as { __long: number[] };
      w.__long = [];
      new PerformanceObserver((list) => { for (const e of list.getEntries()) w.__long.push(e.duration); }).observe({ type: 'longtask', buffered: false });
    });
    await ruler.focus();
    await page.keyboard.press('Home');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
    await cdp.send('Profiler.start');
    const steps = 40;
    // Timed inside the page: key event → React commit → the next frame painted. (Timing it from
    // Playwright measured Playwright: each role query walks the whole accessibility tree.)
    const inPage = await page.evaluate(async (n) => {
      const el = document.activeElement as HTMLElement;
      const times: number[] = [];
      for (let i = 0; i < n; i += 1) {
        const t = performance.now();
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        await new Promise<void>((r) => { requestAnimationFrame(() => { setTimeout(r, 0); }); });
        times.push(performance.now() - t);
      }
      times.sort((a, b) => a - b);
      return { median: times[Math.floor(n / 2)]!, p90: times[Math.floor(n * 0.9)]!, frame: Number(el.getAttribute('aria-valuenow')) };
    }, steps);
    expect(inPage.frame, 'every step landed').toBe(steps);
    const stepMs = inPage.median;
    const { profile } = await cdp.send('Profiler.stop') as { profile: { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number } }[]; samples: number[]; timeDeltas: number[] } };
    const byNode = new Map(profile.nodes.map((n) => [n.id, n]));
    const self = new Map<string, number>();
    profile.samples.forEach((id, i) => {
      const n = byNode.get(id)!;
      const fn = n.callFrame.functionName || '(anonymous)';
      const key = `${fn} @${n.callFrame.url.split('/').pop() ?? ''}:${String(n.callFrame.lineNumber)}`;
      self.set(key, (self.get(key) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000);
    });
    // The raw profile, for mapping to source files offline (dist/assets/*.map).
    mkdirSync('test-results', { recursive: true });
    writeFileSync(`test-results/r4-timeline-steps-${String(N)}.cpuprofile`, JSON.stringify(profile));
    const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, ms]) => `${ms.toFixed(0).padStart(6)} ms  ${k}`);
    console.log(`R4-PROFILE ${String(N)}\n${top.join('\n')}`);
    const box = (await timeline.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 20; i += 1) await page.mouse.wheel(0, 120);
    await observeFor(page, 500, 'collect the long tasks the scroll caused; the window is the measurement');
    const long = await page.evaluate(() => (window as unknown as { __long: number[] }).__long);

    const result = { layers: N, tracks: N * tracks.length, openMs, domNodes, stepMs: Math.round(stepMs), stepP90Ms: Math.round(inPage.p90), longTasks: long.length, longestTaskMs: Math.round(Math.max(0, ...long)) };
    mkdirSync('test-results', { recursive: true });
    let all: unknown[] = [];
    try { all = JSON.parse(readFileSync('test-results/r4-timeline-perf.json', 'utf8')) as unknown[]; } catch { /* first run */ }
    writeFileSync('test-results/r4-timeline-perf.json', JSON.stringify([...all, result], null, 2));
    console.log('R4-TIMELINE-PERF', JSON.stringify(result));
  });
}
