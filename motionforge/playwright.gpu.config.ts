import { defineConfig, devices } from '@playwright/test';

/**
 * GPU render verification. Runs the app's own Vite server (so `@mf/*` aliases
 * resolve) against a SOFTWARE WebGPU backend, then reads pixels back from a real
 * device. SwiftShader/Vulkan is a real WebGPU implementation — the numbers are
 * valid for correctness, not for hardware performance (threejs-testing:
 * "Headless software rendering is not a mobile GPU benchmark").
 */
const GPU_CHROME_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

export default defineConfig({
  testDir: './tests/gpu',
  testMatch: /.*\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:5199',
    ...devices['Desktop Chrome'],
    launchOptions: { args: GPU_CHROME_ARGS },
  },
  webServer: {
    command: 'corepack pnpm exec vite --config apps/motionforge/vite.config.ts --port 5199 --strictPort',
    url: 'http://127.0.0.1:5199',
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
