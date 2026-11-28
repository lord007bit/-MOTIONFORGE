# Dependency Change Report — Stage 2

Every dependency added during Stage 2, with its justification and an explicit
compatibility review, as required by the standing constraint that *no dependency
may be added without a written justification and a compatibility review*.

Verified against the installed tree on 2026-10-31.

---

## Summary

| Package | Version | Type | Where it runs | Verdict |
|---|---|---|---|---|
| `@webgpu/types` | 0.1.52 | dev | type-checking only | **Required** |
| `three` | 0.187.0 | dev | P3 fixture only | **Time-boxed probe** |
| `@types/three` | 0.187.0 | dev | type-checking only | **Required by `three`** |

No runtime dependency was added to any `@mf/*` package. `@mf/gpu`,
`@mf/render`, `@mf/ir`, `@mf/eval`, `@mf/runtime` and `@mf/doc` all still have
the dependency sets recorded in Stage 1.

---

## 1. `@webgpu/types@0.1.52` — devDependency

### Why it is needed

TypeScript does not ship declarations for `navigator.gpu`, `GPUDevice`,
`GPUBuffer`, `GPUTexture`, `GPUBufferUsage`, `GPUMapMode`, `GPUTextureUsage` or
`GPUImageCopyTexture`. Without them, every line of the WebGPU backend fails to
compile: the first type-check produced **27 `Cannot find name 'GPU*'` errors**,
all in `@mf/gpu` and the render worker.

There is no alternative that preserves the constraint that `@mf/gpu` is written
in TypeScript with no `any` in its public surface:

- Declaring the types by hand would mean maintaining a private partial copy of a
  large W3C IDL surface, and would be wrong the moment the spec shifts.
- Typing the device as `any` would remove the point of the package boundary,
  which is the thing the architecture is relying on.

### What it actually does

Nothing at runtime. It is a `.d.ts`-only package: it has no implementation, no
bundled code, and cannot appear in a bundle. It is referenced purely through
`compilerOptions.types`, so it is erased entirely by the compiler.

### Compatibility review

| Question | Answer |
|---|---|
| Is it the canonical source? | Yes — the `@webgpu/types` package is the reference TypeScript declaration set for WebGPU, published by the GPU for the Web community group. |
| Version alignment | 0.1.52 is contemporary with the WebGPU surface shipped in the Chromium used for verification (see §4). |
| Conflicts with existing types? | None. Verified by a clean `tsc -p tsconfig.check.json --noEmit` across all 10 packages plus the app (**0 errors**). |
| Conflicts with `lib.dom`? | No. TypeScript's `lib.dom` deliberately omits WebGPU, which is exactly why this package exists; there is no duplicate-declaration collision. |
| Does it leak into output? | No — types-only, erased at compile time. The production bundle is unchanged by its presence (209.28 kB before and after). |
| Would removing it break anything? | Yes: the 27 errors return immediately. |
| Licence | MIT (Apache-2.0/MIT per the W3C GPU for the Web CG) — compatible with the repository's existing licensing. |

### Why it is a root devDependency rather than a package dependency

The types are needed by three separate tsconfigs (`tsconfig.base.json`,
`tsconfig.check.json`, `tsconfig.cruise.json`) that span packages and the app.
Declaring it once at the workspace root keeps the three configs consistent and
avoids four copies of the same 0.x version drifting apart.

### Verdict

**Required. Approved as a dev-only, types-only addition.** It changes no runtime
behaviour and adds no shipped code.

---

## 2. `three@0.187.0` — devDependency (P3 probe only)

### Why it is needed

Prototype **P3** is assigned to Stage 2 by the brief. Its entire question is
whether three.js's `WebGPURenderer` can draw using a `GPUDevice` that
MotionForge already owns. That question cannot be answered by reading
documentation, and the architecture proposal explicitly marks it **UNCERTAIN**
(line 324) and defers it to a prototype. Answering it requires the library.

### Scope limit — this is deliberately not a subsystem

- `three` is imported by **exactly one file**:
  `apps/motionforge/gpu-fixtures/p3-fixture.ts`.
- It is imported nowhere in `packages/` and nowhere in the application source.
- **Verified**: the production bundle is byte-identical in size with and without
  the dependency present in `node_modules` (209.28 kB / 67.71 kB gzip), and a
  grep for `three` across `dist/assets/*.js` returns nothing.
- The architecture proposal reserves three.js to `@mf/scene3d` (L3), which is
  **not** part of Stage 2. Nothing in this stage creates that package or moves
  the 3D subsystem forward.

### Compatibility review

| Question | Answer |
|---|---|
| Does it create a competing `GPUDevice`? | **No — this was the point of the probe, and it is measured.** `WebGPUBackend` takes an externally supplied device (`node_modules/three/src/renderers/webgpu/WebGPUBackend.js:254`, `device = parameters.device`). The fixture passes the device created by `@mf/gpu` and asserts `backend.device === ours` — it is `true`. |
| Does it violate the "one device owner" rule? | No. `@mf/gpu` acquires and destroys the device; three borrows it for the duration of a render. |
| Does it survive disposal? | Verified: after `renderer.dispose()` the borrowed device is still allocatable (`deviceSurvivedThreeDispose: true`). three does not destroy a device it does not own. |
| Does it conflict with the existing build? | No. It is not in the app dependency graph, so Vite never bundles it. Build time unchanged (1.44 s → 1.49 s, within noise). |
| Does it affect dependency-cruiser? | No violations: 87 modules / 128 dependencies cruised, 0 violations. |
| Does it need `@types/three`? | Yes — see §3. |
| Licensing | MIT. Compatible. |
| Is it web-only / browser-only? | Yes, and it is used only in a browser fixture. It never runs in Node, so the "L0–L2 must execute in Node" rule is untouched. |

### What was NOT concluded

The successful probe does **not** mean three.js is approved for the project. It
means the specific uncertainty P3 was created to resolve is resolved
*positively*, and the `@mf/scene3d` plan is viable on the device-sharing axis.
Adopting it remains a Stage 3+ decision with its own review. See
`docs/P3_THREEJS_DEVICE_SHARING.md`.

### Verdict

**Time-boxed probe dependency. Dev-only, fixture-only, not in the app graph.**

---

## 3. `@types/three@0.187.0` — devDependency

### Why it is needed

`three@0.187.0` ships **no** bundled type declarations — its `package.json` has
no `types` field and no `.d.ts` files in the package root. The type-check
therefore failed with `TS7016: Could not find a declaration file for module
'three'` for both `three` and `three/webgpu`.

Because the fixture is part of the type-checked workspace, it cannot be exempted
without either adding `any` or excluding the fixture from `tsconfig.check.json`.
Excluding it would mean the P3 probe is the one piece of code not type-checked,
which is the opposite of what a verification harness should be.

### Compatibility review

| Question | Answer |
|---|---|
| Version matched to `three`? | Yes — both `0.187.0`. `@types/three` is versioned in lockstep with `three` upstream, so a mismatch is avoidable and was avoided. |
| Runtime impact? | None. Types only. |
| Conflicts with `@webgpu/types`? | None observed; full type-check is clean with both present. |
| Adds transitive packages? | 7 (`web-ifc`-adjacent small deps in the DefinitelyTyped tree). All dev-only, none bundled. |
| Licence | MIT. |

### Verdict

**Required by `three`. Same dev-only, fixture-only scope.**

---

## What was deliberately NOT added

| Candidate | Why not |
|---|---|
| `@webgpu/glslang`, `wgsl_reflect` | Not needed: the shader is hand-written WGSL and compilation errors are surfaced by `getCompilationInfo()`, which is built into the API. |
| Any 2D/3D math library (`gl-matrix`, `mathjs`) | `@mf/ir` implements the 3×3 affine maths it needs in ~30 lines. A dependency would sit in L0, which must stay dependency-free. |
| A rasteriser, canvas polyfill, or headless GL | Would let tests "pass" without a real GPU, defeating the purpose of the pixel tests. |
| `vitest-browser`, `happy-dom` WebGPU shims | No shim can produce trustworthy pixels. |
| Any UI library (docking, resizable-panels, split-pane) | The brief forbids simulated docking; the existing shell already provides real docking, and adding a library now would be a stack change. |

---

## Verification performed after the additions

| Check | Result |
|---|---|
| `tsc -p tsconfig.check.json --noEmit` | **0 errors** |
| `vitest run` | **213 / 213 tests, 10 files** |
| `playwright test --config playwright.config.ts` | **23 / 23** |
| `playwright test --config playwright.gpu.config.ts` | **21 / 21** |
| `depcruise` | 87 modules, 128 dependencies, **0 violations** |
| `vite build` | 1.49 s; app 209.28 kB (67.71 kB gzip); worker chunk 10.64 kB |
| `three` present in app bundle? | **No** |
