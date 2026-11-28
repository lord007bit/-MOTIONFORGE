import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const pkg = (p: string): string => fileURLToPath(new URL(`./packages/${p}/src/index.ts`, import.meta.url));

const alias = [
  { find: /^@mf\/core$/, replacement: pkg('foundation/core') },
  { find: /^@mf\/ir$/, replacement: pkg('foundation/ir') },
  { find: /^@mf\/eval$/, replacement: pkg('engine/eval') },
  { find: /^@mf\/render$/, replacement: pkg('engine/render') },
  { find: /^@mf\/render-ref$/, replacement: pkg('engine/render-ref') },
  { find: /^@mf\/anim$/, replacement: pkg('engine/anim') },
  { find: /^@mf\/graph$/, replacement: pkg('engine/graph') },
  { find: /^@mf\/text$/, replacement: pkg('foundation/text') },
  { find: /^@mf\/gpu$/, replacement: pkg('platform/gpu') },
  { find: /^@mf\/runtime$/, replacement: pkg('platform/runtime') },
  { find: /^@mf\/doc$/, replacement: pkg('domain/doc') },
  { find: /^@mf\/persistence$/, replacement: pkg('platform/persistence') },
  { find: /^@mf\/persistence\/indexeddb$/, replacement: fileURLToPath(new URL('./packages/platform/persistence/src/indexeddb.ts', import.meta.url)) },
  { find: /^@mf\/sim$/, replacement: pkg('engine/sim') },
  { find: /^@mf\/audio$/, replacement: pkg('engine/audio') },
  { find: /^@mf\/scene3d$/, replacement: pkg('engine/scene3d') },
  { find: /^@mf\/export$/, replacement: pkg('engine/export') },
  { find: /^@mf\/export\/webm$/, replacement: fileURLToPath(new URL('./packages/engine/export/src/webm.ts', import.meta.url)) },
  { find: /^@mf\/export\/webm-read$/, replacement: fileURLToPath(new URL('./packages/engine/export/src/webm-read.ts', import.meta.url)) },
  { find: /^@mf\/export\/ebml$/, replacement: fileURLToPath(new URL('./packages/engine/export/src/ebml.ts', import.meta.url)) },
  { find: /^@mf\/export\/buffer$/, replacement: fileURLToPath(new URL('./packages/engine/export/src/buffer.ts', import.meta.url)) },
  { find: /^@mf\/project-store$/, replacement: pkg('engine/project-store') },
  { find: /^@mf\/editor-core$/, replacement: pkg('engine/editor-core') },
  // The UI kit, so component tests can render the real components rather than a local copy.
  { find: /^@mf\/ui$/, replacement: fileURLToPath(new URL('./packages/authoring/ui/src/index.ts', import.meta.url)) },
  // Sub-path exports of the project store. Added in Stage 5, when the package
  // gained a transport format: tests import the ZIP codec and the package reader
  // directly so a failure names the layer that broke.
  { find: /^@mf\/project-store\/package$/, replacement: fileURLToPath(new URL('./packages/engine/project-store/src/package.ts', import.meta.url)) },
  { find: /^@mf\/project-store\/zip$/, replacement: fileURLToPath(new URL('./packages/engine/project-store/src/zip.ts', import.meta.url)) },
  { find: /^@mf\/persistence\/hash$/, replacement: fileURLToPath(new URL('./packages/platform/persistence/src/hash.ts', import.meta.url)) },
  { find: /^@mf\/project-store\/assets$/, replacement: fileURLToPath(new URL('./packages/engine/project-store/src/assets.ts', import.meta.url)) },
  { find: /^@mf\/project-store\/fonts$/, replacement: fileURLToPath(new URL('./packages/engine/project-store/src/fonts.ts', import.meta.url)) },
  { find: /^@mf\/project-store\/image-format$/, replacement: fileURLToPath(new URL('./packages/engine/project-store/src/image-format.ts', import.meta.url)) },
];

/**
 * Two suites with different environments:
 *  - `node`         proves the core is headless (no DOM needed to run it)
 *  - `browser-storage` exercises the real IndexedDB adapter under jsdom
 * Playwright specs are excluded here — they run under `playwright test`.
 */
export default defineConfig({
  resolve: { alias },
  /**
   * JSX for the component tests.
   *
   * `tsconfig` already sets `jsx: react-jsx`, but Vite transforms the test file with esbuild and
   * defaults to the classic runtime, which compiles JSX to `React.createElement` and then fails
   * because no `React` binding is in scope. Naming the transform here is the difference between
   * the two, and it is set once rather than an `import React` added to every test.
   */
  esbuild: { jsx: 'automatic' },
  test: {
    globals: true,
    reporters: ['default'],
    include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.test.tsx', 'tests/integration/**/*.test.ts', 'tests/golden/**/*.test.ts'],
    // `tests/perf` is excluded here and run by `npm run perf`: it measures wall
    // time on a shared machine, takes minutes, and would make the correctness
    // suite slow enough that people stop running it.
    exclude: ['node_modules/**', 'tests/e2e/**', 'tests/perf/**', 'dist/**'],
    environmentMatchGlobs: [['tests/integration/indexeddb.test.ts', 'jsdom'], ['tests/unit/**/*.test.tsx', 'jsdom']],
    setupFiles: ['tests/integration/fake-indexeddb-setup.ts'],
  },
});
