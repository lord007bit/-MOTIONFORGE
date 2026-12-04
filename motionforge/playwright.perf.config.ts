import { defineConfig, devices } from '@playwright/test';

/**
 * Profiling harness, browser stage (renovation R1.7). Run through `corepack pnpm run perf:profile`,
 * which first runs the CPU stage (it writes the reference-scene documents this stage loads).
 *
 * Uses the **production build** (like the e2e suite) so the numbers describe what ships, and the
 * same SwiftShader flags as the GPU suite. SwiftShader is a CPU rasteriser: every number this
 * produces is labelled with the adapter and is not a statement about hardware GPU performance.
 *
 * **Hardware run (owner item D11, R8).** `corepack pnpm run perf:profile:hardware`, or
 * `MF_PERF_ADAPTER=hardware`, drops the SwiftShader flags so Chromium picks the machine's own GPU,
 * and the browser stage then refuses to report a software adapter as hardware. Optional:
 * `MF_PERF_CHANNEL=chrome` or `msedge` uses an installed Chrome or Edge instead of Playwright's
 * Chromium; `MF_PERF_HEADED=1` shows the window, for drivers that give a headless browser no
 * hardware adapter. Step by step: `docs/SETUP_AND_GPU_PERFORMANCE_GUIDE.md`.
 */
const GPU_CHROME_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];
/**
 * `--enable-unsafe-webgpu` lets Chromium offer WebGPU where its own allow-list does not yet (Linux
 * outside Intel Gen12+ and NVIDIA on Wayland, Windows on ARM); on a supported system it changes
 * nothing. On Linux, Chromium's WebGPU backend is Vulkan.
 */
const HARDWARE_CHROME_ARGS = ['--enable-unsafe-webgpu', ...(process.platform === 'linux' ? ['--enable-features=Vulkan'] : [])];
const hardware = process.env['MF_PERF_ADAPTER'] === 'hardware';
const channel = process.env['MF_PERF_CHANNEL'];

export default defineConfig({
  testDir: './tests/perf-browser',
  testMatch: /.*\.spec\.ts$/,
  // Kept apart from `test-results/` so it does not clean away the CPU stage's output.
  outputDir: './test-results/playwright-perf',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 600_000,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4175',
    ...devices['Desktop Chrome'],
    viewport: { width: 1600, height: 1000 },
    ...(channel ? { channel } : {}),
    headless: process.env['MF_PERF_HEADED'] !== '1',
    launchOptions: { args: hardware ? HARDWARE_CHROME_ARGS : GPU_CHROME_ARGS },
  },
  webServer: {
    command:
      'corepack pnpm exec vite build --config apps/motionforge/vite.config.ts && corepack pnpm exec vite preview --config apps/motionforge/vite.config.ts --port 4175 --host 127.0.0.1 --strictPort',
    url: 'http://127.0.0.1:4175',
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
