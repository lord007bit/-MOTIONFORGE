/**
 * Mechanical enforcement of the layer rule (proposal §3.1 rules 1–2).
 *
 * Rules use explicit `from` paths. A rule with an empty `from: {}` matches
 * every module and therefore forbids legitimate imports too — an earlier
 * revision of this file did exactly that and silently passed a real upward
 * dependency. Each rule below names its source path precisely.
 */
const pkgPath = (group) => `^packages/${group}/`;
const anyHigherThan = (groups) => `^packages/(${groups.join('|')})/`;

module.exports = {
  forbidden: [
    // --- headless core must not reach for a UI framework or a 3D engine ---
    {
      name: 'headless-no-react',
      severity: 'error',
      comment: 'L0-L2 must run in Node, a worker and the main thread identically.',
      from: { path: '^packages/(foundation|domain|platform)/' },
      to: { path: '^(react|react-dom)$', dependencyTypes: ['npm', 'npm-dev', 'npm-optional', 'npm-peer'] },
    },
    {
      /**
       * Kept for documentation value, but see the Stage 10 note below: `three` does not resolve
       * from package subdirectories, so this rule has no edge to match. The enforceable form
       * lives in `tests/integration/scene3d-boundaries.test.ts`.
       */
      name: 'headless-no-three',
      severity: 'error',
      from: { path: '^packages/(foundation|domain|platform)/' },
      to: { path: '^three$', dependencyTypes: ['npm', 'npm-dev', 'npm-optional', 'npm-peer'] },
    },

    // --- strict downward-only workspace dependencies ---
    {
      name: 'foundation-imports-no-workspace-packages',
      severity: 'error',
      comment: 'L0 foundation depends on nothing in the workspace.',
      from: { path: pkgPath('foundation') },
      to: { path: anyHigherThan(['domain', 'platform', 'engine', 'authoring']) },
    },
    {
      name: 'domain-imports-only-foundation',
      severity: 'error',
      comment: 'L1 domain may not import platform, engine or authoring packages.',
      from: { path: pkgPath('domain') },
      to: { path: anyHigherThan(['platform', 'engine', 'authoring']) },
    },
    {
      name: 'platform-imports-only-lower',
      severity: 'error',
      comment: 'L2 platform may not import engine or authoring packages.',
      from: { path: pkgPath('platform') },
      to: { path: anyHigherThan(['engine', 'authoring']) },
    },
    {
      name: 'engine-imports-no-authoring',
      severity: 'error',
      comment: 'L3 engine may not import L4 authoring UI.',
      from: { path: pkgPath('engine') },
      to: { path: anyHigherThan(['authoring']) },
    },

    // --- ADR-0002: the reference oracle must stay independent of the GPU ---
    {
      name: 'render-ref-independent-of-gpu',
      severity: 'error',
      comment:
        'ADR-0002: render-ref is a correctness oracle. Sharing the GPU renderer, or ' +
        'any package that would drag it in, makes every comparison circular.',
      from: { path: '^packages/engine/render-ref/' },
      to: { path: '^packages/(platform/gpu|platform/runtime|engine/render)/' },
    },
    /**
     * Stage 8: the simulation and the GPU must not know each other.
     *
     * The boundary is the point of the four-way split (Flag C / P4). `@mf/sim` owns the
     * numerical model and must run in a worker, in a test, on a CPU — importing `@mf/gpu`
     * would make "simulate without a device" impossible and would put a second device owner in
     * the codebase. In the other direction, `@mf/gpu` importing `@mf/sim` would give the GPU
     * package an opinion about what a particle is, and it would then be the wrong place for
     * the image and geometry working it already does.
     *
     * They meet through data: `ComputeKernelSpec` in `@mf/ir`, which both may import.
     */
    {
      name: 'sim-has-no-device',
      severity: 'error',
      comment:
        'Flag C / P4: @mf/sim is the CPU reference model. It must be executable with no device ' +
        'and no rendering, so it may not reach for the GPU, the runtime, or a renderer.',
      from: { path: '^packages/engine/sim/' },
      to: { path: '^packages/(platform/gpu|platform/runtime|engine/render|engine/render-ref|authoring/ui)/' },
    },
    {
      name: 'gpu-does-not-know-about-particles',
      severity: 'error',
      comment:
        'Flag C / P4: @mf/gpu executes a ComputeKernelSpec and knows nothing about particles. ' +
        'Importing the simulation would invert the split and make the GPU package the owner of ' +
        'a model it cannot run without a device.',
      from: { path: '^packages/platform/gpu/' },
      to: { path: '^packages/engine/sim/' },
    },
    {
      name: 'render-does-not-know-about-particles',
      severity: 'error',
      comment:
        'The renderer consumes a ParticleNode (IR data) and must not import the simulation: a ' +
        'renderer that could re-run the physics would disagree with the GPU readback path.',
      from: { path: '^packages/engine/render(-ref)?/' },
      to: { path: '^packages/engine/sim/' },
    },
    {
      name: 'render-ref-no-device-apis',
      severity: 'error',
      comment: 'The reference must run headless with no device and no GPU API surface.',
      from: { path: '^packages/engine/render-ref/' },
      to: { path: '^(three|@webgpu/types)$', dependencyTypes: ['npm', 'npm-dev', 'npm-optional', 'npm-peer'] },
    },
    /**
     * Stage 6: the graph compiler emits render-plan passes; it never owns a device.
     *
     * The whole point of `@mf/graph` compiling into `RenderPlan` rather than drawing
     * is that there is exactly one GPU device owner. A graph package that could
     * reach `@mf/gpu` would be able to open a second device, and the "one device"
     * property would become a convention instead of a rule.
     */
    {
      /**
       * `@mf/audio` analyses samples; it must never own a device.
       *
       * `decodeAudioData` needs an `AudioContext`, and an `AudioContext` is platform state with
       * a device behind it. Decoding therefore lives behind `AudioDecoderPort`, which the app
       * supplies from `platform/`, and this package stays runnable in Node — which is what makes
       * the whole analysis pipeline verifiable without a browser.
       */
      name: 'audio-has-no-device',
      severity: 'error',
      comment:
        '@mf/audio must stay a pure library over sample arrays: no AudioContext, no decoder, ' +
        'no DOM. Decoding enters through AudioDecoderPort, supplied by the app.',
      from: { path: '^packages/engine/audio/' },
      to: { path: '^packages/(platform/gpu|platform/runtime|app)/|^(@mf/gpu)$' },
    },
    /**
     * Stage 10 — Flag I, as rules.
     *
     * ADR-0006 says `@mf/scene3d` is the sole constructor of three.js objects. A convention in a
     * document is not that; a dependency rule is. These three rules make the boundary fail the
     * build when crossed, which is the only form of "exclusively" that survives a deadline.
     */
    /**
     * NOTE on `three` and dependency-cruiser (Stage 10).
     *
     * A rule here for "only scene3d may import three" **cannot work**, and the attempt is
     * recorded rather than deleted because the reason matters. `three` is a devDependency of
     * the workspace root and a dependency of `@mf/scene3d` only; dependency-cruiser cannot
     * resolve it from `packages/engine/eval`, so it reports *zero* dependency, not an illegal
     * one — a rule matching `^three$` finds nothing to flag. That also means the long-standing
     * `headless-no-three` rule above has never been able to fire for the same reason.
     *
     * The ownership rule is therefore enforced at the source level, where it is decidable, by
     * `tests/integration/scene3d-boundaries.test.ts`: it scans every package outside
     * `scene3d/` for an import of `three` and fails the build if one appears. It is proven to
     * catch a real violation by injecting one. `eval-does-not-import-scene3d` and
     * `render-does-not-import-scene3d` *do* work here, because those are workspace-resolvable
     * edges, and both were verified by probe.
     */
    {
      /**
       * Evaluation must not know 3D exists as a *technology*.
       *
       * `@mf/eval` produces `Scene3DNode` — a plain IR structure of numbers and arrays. If it
       * could import `@mf/scene3d` it could build the scene graph, and then the scene graph
       * would start depending on when evaluation ran.
       */
      name: 'eval-does-not-import-scene3d',
      severity: 'error',
      comment:
        'Evaluation emits IR. Building a scene graph from it is @mf/scene3d\'s job, driven by ' +
        'the renderer, not by the evaluator (ADR-0006).',
      from: { path: '^packages/engine/eval/' },
      to: { path: '^packages/engine/scene3d/' },
    },
    {
      /**
       * The compositor orchestrates; it does not construct scene graphs.
       *
       * `@mf/render` compiles a plan from IR. Letting it reach into `@mf/scene3d` would make the
       * compiler responsible for 3D resource lifetimes as well as plan compilation — two very
       * different failures with one owner.
       */
      name: 'render-does-not-import-scene3d',
      severity: 'error',
      comment:
        '@mf/render compiles plans from IR. The scene graph is built outside it and arrives as ' +
        'rendered pixels on the node (ADR-0006).',
      from: { path: '^packages/engine/render(-ref)?/' },
      to: { path: '^packages/engine/scene3d/' },
    },
    {
      /**
       * The evaluator consumes numbers, not audio.
       *
       * If `@mf/eval` imported `@mf/audio` it could analyse on the fly, which would make a
       * frame's output depend on a decode and eventually on a device clock. The binding values
       * arrive as data, exactly as `imagePixels` and `textUnavailable` do.
       */
      name: 'eval-does-not-import-audio',
      severity: 'error',
      comment:
        '@mf/eval receives audio-driven values as data (`bindingValues`); importing @mf/audio ' +
        'would let a frame depend on a decode, which breaks frame-independence.',
      from: { path: '^packages/engine/eval/' },
      to: { path: '^packages/engine/audio/' },
    },
    {
      name: 'graph-has-no-device',
      severity: 'error',
      comment: 'The graph compiles to RenderPlan passes; only @mf/gpu owns a device.',
      from: { path: '^packages/engine/graph/' },
      to: { path: '^packages/(platform/gpu|platform/runtime)/' },
    },
    {
      name: 'reference-is-not-app-code',
      severity: 'error',
      comment:
        'ADR-0002: render-ref is test-only infrastructure and must not enter the ' +
        'user-facing bundle. Only tests and fixtures may import it.',
      from: { path: '^apps/motionforge/src/' },
      to: { path: '^packages/engine/render-ref/' },
    },

    // --- specific boundary contracts ---
    {
      name: 'persistence-stores-opaque-data',
      severity: 'error',
      comment: 'The persistence layer must not know about the document layer.',
      from: { path: '^packages/platform/persistence/' },
      to: { path: '^packages/domain/' },
    },
    {
      name: 'ui-does-not-import-apps',
      severity: 'error',
      from: { path: '^packages/authoring/' },
      to: { path: '^apps/' },
    },

    // --- universal invariants ---
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      /**
       * An unresolved import inside the workspace is not a warning, it is a hole in every rule
       * above.
       *
       * dependency-cruiser skips unresolvable edges when matching `to` paths, so a module that
       * imports a package it cannot resolve is never checked against the rules that forbid that
       * import — the rule passes and the boundary is decorative. This actually happened here:
       * `tsconfig.cruise.json` declared only 12 of the 27 aliases, so `@mf/sim`, `@mf/anim`,
       * `@mf/text` and the `@mf/project-store/*` subpaths were all unresolved, and
       * `gpu-does-not-know-about-particles` and `render-does-not-know-about-particles` could
       * be violated in silence. Verified by injecting `import '@mf/sim'` into
       * `packages/platform/gpu/src/index.ts` and seeing nothing.
       *
       * Scoped to workspace aliases rather than all unresolved imports: a devDependency that
       * happens to be absent from node_modules should not fail the layer check, but `@mf/*`
       * is this repo's own code and must always be resolvable.
       */
      name: 'no-unresolved-workspace-alias',
      severity: 'error',
      comment: 'An unresolvable @mf/* import hides the module from every layer rule.',
      from: {},
      /**
       * `.css` is excluded on purpose: `@mf/ui/styles.css` is a real stylesheet import that
       * resolution cannot map to a TypeScript module, and flagging it would be noise that
       * trains people to ignore this rule. Stylesheets carry no layer semantics.
       */
      to: { path: '^@mf/(?!.*\.css$)', couldNotResolve: true },
    },
    {
      name: 'no-orphans-off',
      severity: 'ignore',
      from: {},
      to: {},
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(node_modules|dist|coverage)/' },
    tsPreCompilationDeps: false,
    /**
     * `tsconfig.cruise.json` mirrors the alias list from `tsconfig.check.json`. It used to
     * carry a hand-maintained subset, which is how the aliases went missing; see the
     * `no-unresolved-workspace-alias` rule below for the consequence and the guard.
     */
    tsConfig: { fileName: 'tsconfig.cruise.json' },
    enhancedResolveOptions: { exportsFields: ['exports'], conditionNames: ['import', 'require', 'node', 'default'] },
  },
};
