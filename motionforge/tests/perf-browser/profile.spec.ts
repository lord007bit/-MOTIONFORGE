/**
 * Profiling harness, browser stage (renovation R1.7, plan §11).
 *
 * For each reference scene written by the CPU stage (`test-results/perf/scenes/*.json`):
 *
 *  1. seed it into the app's IndexedDB store (the same technique `tests/e2e/depth-placement.spec.ts`
 *     uses) and open it with `?mfprofile=1`, which turns on the opt-in instrumentation in
 *     `apps/motionforge/src/platform/profiling.ts`;
 *  2. wait for frame 0 to be on the canvas, discard warm-up samples;
 *  3. scrub forward `SCRUB_FRAMES` frames with the keyboard, waiting each time until the canvas
 *     reports that exact frame drawn (`data-rendered-frame`) — so every step is a complete
 *     evaluate → compile → worker → GPU → present round trip;
 *  4. drain the in-page samples and write `test-results/perf/browser/<scene>.json` with median and
 *     p95 per phase, the harness-observed step latency, the WebGPU adapter description and the peak
 *     JS heap where Chromium exposes it.
 *
 * The step latency includes Playwright's keyboard/CDP overhead (a few ms); the per-phase numbers
 * come from `performance.now()` inside the page and do not.
 *
 * No assertion is made about speed. A scene that fails to render is a failure of the harness and
 * is reported as such.
 */
import { test, expect, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SCENES_DIR = 'test-results/perf/scenes';
const OUT_DIR = 'test-results/perf/browser';
const SCRUB_FRAMES = Number(process.env['MF_PERF_SCRUB_FRAMES'] ?? 30);

interface Sample {
  readonly phase: string;
  readonly startMs: number;
  readonly durationMs: number;
}

function stats(samples: readonly number[]) {
  if (samples.length === 0) return { n: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1) + 0.5))]!;
  return {
    n: sorted.length,
    medianMs: Number(at(0.5).toFixed(3)),
    p95Ms: Number(at(0.95).toFixed(3)),
    minMs: Number(sorted[0]!.toFixed(3)),
    maxMs: Number(sorted.at(-1)!.toFixed(3)),
  };
}

async function seedAndOpen(page: Page, scene: Record<string, unknown>): Promise<void> {
  await page.goto('/?mfprofile=1');
  await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.getByRole('button', { name: 'Save project' }).click();
  await expect(page.getByText('Project saved.')).toBeVisible();
  await page.evaluate(async (fixture) => {
    const doc = (window as unknown as { __mfDocument: { id: string; name: string } }).__mfDocument;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('motionforge', 1);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('records', 'readwrite');
      const store = tx.objectStore('records');
      const get = store.getAll();
      get.onsuccess = () => {
        for (const row of get.result) {
          if (row.key !== `project:${doc.id}`) continue;
          // Keep the saved record's identity so the project library still lists it.
          const value = JSON.stringify({ ...fixture, id: doc.id, name: doc.name });
          store.put({ ...row, value, bytes: value.length, updatedAt: new Date().toISOString() });
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, scene);
  await page.reload();
  await page.getByRole('option', { name: /Untitled Project/ }).click();
}

async function renderedFrame(page: Page): Promise<number> {
  return Number(await page.locator('canvas[data-render-status]').getAttribute('data-rendered-frame'));
}

const sceneFiles = existsSync(SCENES_DIR) ? readdirSync(SCENES_DIR).filter((f) => f.endsWith('.json')).sort() : [];

test('reference scenes exist (run the CPU stage first: corepack pnpm run perf:profile)', () => {
  expect(sceneFiles.length).toBeGreaterThan(0);
});

for (const file of sceneFiles) {
  const id = file.replace(/\.json$/, '');
  test(`profiles ${id} in the browser`, async ({ page, browserName }) => {
    const scene = JSON.parse(readFileSync(join(SCENES_DIR, file), 'utf8')) as Record<string, unknown>;
    const consoleErrors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300));
    });

    const opened = Date.now();
    await seedAndOpen(page, scene);
    const canvas = page.locator('canvas[data-render-status]');
    await expect(canvas).toHaveAttribute('data-rendered-frame', '0', { timeout: 120_000 });
    // Includes project creation/save/seed/reload, so it is an upper bound on open → first frame.
    const seedToFirstFrameMs = Date.now() - opened;
    expect(await page.evaluate(() => Boolean((window as unknown as { __mfProfile?: unknown }).__mfProfile))).toBe(true);

    const adapter = await page.evaluate(async () => {
      const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<{ info?: Record<string, string> } | null> } }).gpu;
      const a = gpu ? await gpu.requestAdapter() : null;
      const info = a?.info;
      return info
        ? { vendor: info['vendor'], architecture: info['architecture'], device: info['device'], description: info['description'] }
        : null;
    });
    if (process.env['MF_PERF_ADAPTER'] === 'hardware') {
      // D11: a hardware run that silently fell back to the software rasteriser must not be reported
      // as a hardware figure.
      const software = adapter === null || adapter.vendor?.toLowerCase() === 'google' || /swiftshader/i.test(`${adapter.architecture ?? ''} ${adapter.description ?? ''}`);
      expect(software, `MF_PERF_ADAPTER=hardware, but WebGPU gave this page ${JSON.stringify(adapter)}: a software or missing adapter. See "Troubleshooting" in docs/SETUP_AND_GPU_PERFORMANCE_GUIDE.md.`).toBe(false);
    }
    const userAgent = await page.evaluate(() => navigator.userAgent);
    // Warm-up samples (initial load, font loading, first compile, cold graph execution) are kept
    // separately: they are the cost of opening the project or editing a graph, not of scrubbing.
    const warmup = await page.evaluate(
      () => (window as unknown as { __mfProfile: { drain(): { samples: Sample[]; dropped: number } } }).__mfProfile.drain(),
    );
    const warmupByPhase = new Map<string, number[]>();
    for (const s of warmup.samples) warmupByPhase.set(s.phase, [...(warmupByPhase.get(s.phase) ?? []), s.durationMs]);

    const ruler = page.getByRole('slider', { name: 'Playhead position' });
    await ruler.focus();
    const steps: number[] = [];
    let peakHeap = 0;
    for (let i = 1; i <= SCRUB_FRAMES; i += 1) {
      const t0 = Date.now();
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => renderedFrame(page), { timeout: 120_000, intervals: [5, 10, 20, 50] }).toBe(i);
      steps.push(Date.now() - t0);
      const heap = await page.evaluate(() => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0);
      peakHeap = Math.max(peakHeap, heap);
    }

    const drained = await page.evaluate(
      () => (window as unknown as { __mfProfile: { drain(): { samples: Sample[]; dropped: number } } }).__mfProfile.drain(),
    );
    const byPhase = new Map<string, number[]>();
    for (const s of drained.samples) byPhase.set(s.phase, [...(byPhase.get(s.phase) ?? []), s.durationMs]);
    const skippedCaption = await page
      .locator('[data-testid="preview-skipped"], [role="status"]')
      .allInnerTexts()
      .catch(() => [] as string[]);

    /**
     * R6.6: the idle 3D viewport draws nothing. For a scene with a 3D layer, open its viewport, let
     * it settle, then count viewport renders and preview 3D renders over an idle window.
     */
    let idleViewport3d: Record<string, unknown> | null = null;
    const layer3d = (scene as { compositions?: { layers?: { kind?: string; name?: string }[] }[] }).compositions?.[0]?.layers?.find((l) => l.kind === 'scene3d');
    if (layer3d?.name) {
      await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
      await page.locator('section[aria-labelledby="layers-panel-title"]').getByRole('row').filter({ hasText: layer3d.name }).first().click();
      await page.getByTestId('toggle-3d-viewport').click();
      await expect(page.getByTestId('viewport-3d-draw-state')).toHaveAttribute('data-state', 'drawn', { timeout: 120_000 });
      await page.waitForTimeout(1000);
      const count = async () => Number(await page.getByTestId('viewport-3d-canvas').getAttribute('data-render-count'));
      await page.evaluate(() => (window as unknown as { __mfProfile: { drain(): unknown } }).__mfProfile.drain());
      const before = await count();
      const windowMs = 5000;
      await page.waitForTimeout(windowMs);
      const after = await count();
      const idleSamples = await page.evaluate(
        () => (window as unknown as { __mfProfile: { drain(): { samples: Sample[] } } }).__mfProfile.drain().samples,
      );
      idleViewport3d = {
        windowMs,
        viewportRendersAtStart: before,
        viewportRendersWhileIdle: after - before,
        previewRender3dWhileIdle: idleSamples.filter((x) => x.phase === 'render3d').length,
        previewEvaluateWhileIdle: idleSamples.filter((x) => x.phase === 'evaluate').length,
      };
    }

    const report = {
      scene: id,
      idleViewport3d,
      measuredAt: new Date().toISOString(),
      environment: {
        stage: 'browser',
        browser: browserName,
        userAgent,
        adapter,
        backendNote:
          adapter?.vendor?.toLowerCase().includes('google') || adapter?.description?.toLowerCase().includes('swiftshader')
            ? 'SwiftShader (CPU rasteriser): GPU-side numbers describe software emulation, not device performance.'
            : 'Hardware adapter as reported by WebGPU.',
        ci: process.env['CI'] === 'true',
      },
      scrubFrames: SCRUB_FRAMES,
      stepLatency: { ...stats(steps), note: 'keypress → canvas reports the frame drawn; includes Playwright/CDP overhead' },
      phases: Object.fromEntries([...byPhase].map(([phase, values]) => [phase, stats(values)])),
      warmup: {
        seedToFirstFrameMs,
        note: 'samples recorded while the project opened and frame 0 was first drawn (cold caches)',
        phases: Object.fromEntries([...warmupByPhase].map(([phase, values]) => [phase, stats(values)])),
      },
      timerResolutionNote: 'performance.now() is coarsened by Chromium (about 0.1 ms without cross-origin isolation); sub-0.1 ms phases read as 0.',
      droppedSamples: drained.dropped,
      peakJsHeapBytes: peakHeap || null,
      statusTexts: skippedCaption.filter((t) => t.trim().length > 0).slice(0, 10),
      consoleErrors: consoleErrors.slice(0, 20),
    };
    mkdirSync(OUT_DIR, { recursive: true });
    writeFileSync(join(OUT_DIR, `${id}.json`), `${JSON.stringify(report, null, 2)}\n`);
    expect(byPhase.get('evaluate')?.length ?? 0).toBeGreaterThan(0);
    expect(byPhase.get('worker-roundtrip')?.length ?? 0).toBeGreaterThan(0);
  });
}
