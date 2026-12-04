import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { licenceNotices } from './vite-plugins/licenceNotices.js';

const pkg = (p: string): string => fileURLToPath(new URL(`../../packages/${p}/src/index.ts`, import.meta.url));

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  // licenceNotices: third-party licence texts in dist/licenses/ (BUG-73).
  plugins: [react(), licenceNotices()],
  resolve: {
    alias: [
      // Exact-match aliases only: a prefix match would rewrite subpaths such as
      // `@mf/ui/styles.css` into an invalid file path.
      { find: /^@mf\/core$/, replacement: pkg('foundation/core') },
      { find: /^@mf\/ir$/, replacement: pkg('foundation/ir') },
      { find: /^@mf\/text$/, replacement: pkg('foundation/text') },
      { find: /^@mf\/eval$/, replacement: pkg('engine/eval') },
      { find: /^@mf\/render$/, replacement: pkg('engine/render') },
      // The CPU reference renderer is aliased so test fixtures can import it.
      // It is never imported by application code, so the production bundle does
      // not contain it (asserted by the bundle-size evidence in the report).
      { find: /^@mf\/render-ref$/, replacement: pkg('engine/render-ref') },
      { find: /^@mf\/anim$/, replacement: pkg('engine/anim') },
      { find: /^@mf\/audio$/, replacement: pkg('engine/audio') },
      { find: /^@mf\/scene3d$/, replacement: pkg('engine/scene3d') },
      { find: /^@mf\/export$/, replacement: pkg('engine/export') },
      // Sub-path exports, for the same reason the project store has them: the muxer and the
      // demuxer must be importable without pulling in the whole engine.
      { find: /^@mf\/export\/webm$/, replacement: fileURLToPath(new URL('../../packages/engine/export/src/webm.ts', import.meta.url)) },
      { find: /^@mf\/export\/webm-read$/, replacement: fileURLToPath(new URL('../../packages/engine/export/src/webm-read.ts', import.meta.url)) },
      { find: /^@mf\/export\/ebml$/, replacement: fileURLToPath(new URL('../../packages/engine/export/src/ebml.ts', import.meta.url)) },
      { find: /^@mf\/export\/buffer$/, replacement: fileURLToPath(new URL('../../packages/engine/export/src/buffer.ts', import.meta.url)) },
      { find: /^@mf\/graph$/, replacement: pkg('engine/graph') },
      { find: /^@mf\/sim$/, replacement: pkg('engine/sim') },
      { find: /^@mf\/gpu$/, replacement: pkg('platform/gpu') },
      { find: /^@mf\/runtime$/, replacement: pkg('platform/runtime') },
      { find: /^@mf\/doc$/, replacement: pkg('domain/doc') },
      { find: /^@mf\/persistence$/, replacement: pkg('platform/persistence') },
      { find: /^@mf\/persistence\/indexeddb$/, replacement: fileURLToPath(new URL('../../packages/platform/persistence/src/indexeddb.ts', import.meta.url)) },
      { find: /^@mf\/project-store$/, replacement: pkg('engine/project-store') },
      { find: /^@mf\/project-store\/package$/, replacement: fileURLToPath(new URL('../../packages/engine/project-store/src/package.ts', import.meta.url)) },
      { find: /^@mf\/persistence\/hash$/, replacement: fileURLToPath(new URL('../../packages/platform/persistence/src/hash.ts', import.meta.url)) },
      { find: /^@mf\/persistence\/bytes$/, replacement: fileURLToPath(new URL('../../packages/platform/persistence/src/bytes.ts', import.meta.url)) },
      { find: /^@mf\/project-store\/image-format$/, replacement: fileURLToPath(new URL('../../packages/engine/project-store/src/image-format.ts', import.meta.url)) },
      { find: /^@mf\/editor-core$/, replacement: pkg('engine/editor-core') },
      { find: /^@mf\/ui$/, replacement: pkg('authoring/ui') },
      { find: /^@mf\/ui\/styles\.css$/, replacement: fileURLToPath(new URL('../../packages/authoring/ui/src/ui.css', import.meta.url)) },
    ],
  },
  /**
   * Top-level await is required by `harfbuzzjs`, which initialises its WASM module at
   * import time (`init(await createHarfBuzz())`).
   *
   * `build.target: 'es2022'` below covers production, but the **dev server and the
   * dependency optimiser read `esbuild.target`**, which defaults to es2020 — so adding
   * HarfBuzz silently broke `npm run dev` while `vite build` kept working. Both are set
   * here so the two paths compile with the same language level.
   */
  esbuild: { target: 'es2022' },
  optimizeDeps: {
    esbuildOptions: { target: 'es2022' },
    /**
     * `harfbuzzjs` locates its WASM with `new URL('harfbuzz.wasm', import.meta.url)`.
     *
     * The dependency optimiser rewrites the module into `node_modules/.vite/deps/`, where
     * that relative URL resolves to nothing; the dev server answers the request with
     * `index.html`, and the browser reports "expected magic word 00 61 73 6d, found 3c 21
     * 64 6f" — `<!do` — because it tried to compile HTML as WebAssembly. Excluding the
     * package serves it from its own directory, so `import.meta.url` still points at the
     * file next to the `.wasm`. Production is unaffected: `vite build` emits the module and
     * the binary as hashed assets with the URL rewritten.
     *
     * This only broke `npm run dev`, which is why the GPU fixture suite (a dev server on
     * :5199) caught it while `vite build` stayed green.
     */
    exclude: ['harfbuzzjs'],
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: false,
    // The sandbox preview proxy serves the app from a different host, so Vite
    // must not restrict by hostname. `true` disables the host allowlist.
    allowedHosts: true as unknown as string[],
    fs: { allow: [fileURLToPath(new URL('../..', import.meta.url))] },
  },
  preview: { host: '0.0.0.0', port: 4173, allowedHosts: true as unknown as string[] },
  build: {
    outDir: fileURLToPath(new URL('./dist', import.meta.url)),
    emptyOutDir: true,
    sourcemap: true,
    target: 'es2022',
  },
});
