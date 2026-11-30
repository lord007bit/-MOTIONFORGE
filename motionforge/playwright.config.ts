import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  workers: 1,
  // In CI the `github` reporter also turns each failure into a check annotation, which can be read
  // through the API even when the job log can't be downloaded.
  reporter: process.env['CI'] ? [['list'], ['github']] : [['list']],
  timeout: 30_000,
  expect: { timeout: 7_000 },
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...devices['Desktop Chrome'],
  },
  webServer: {
    command: 'corepack pnpm exec vite build --config apps/motionforge/vite.config.ts && corepack pnpm exec vite preview --config apps/motionforge/vite.config.ts --port 4173 --host 127.0.0.1',
    url: 'http://127.0.0.1:4173',
    /**
     * **Never reuse.** This was `!process.env['CI']`, i.e. reuse the server locally, and it wasted
     * an afternoon: a preview server left running served a `dist/` built before the change under
     * test, so a fix that had been made and verified by hand still failed under Playwright, and a
     * deliberately reintroduced defect still *passed*. Two conclusions were drawn from those
     * results before the staleness was found, and both were wrong.
     *
     * The cost is a ~8 s rebuild per run. The cost of the alternative is a green suite that does not
     * describe the code, which is the single most expensive failure this project can have.
     */
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
