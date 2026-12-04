# R1 — Foundation, cleanup and baseline verification: results

**Stage:** R1 of the renovation plan (`../../../MotionForge - Audit and Renovation Plan.md` §8).
**Date:** 2026-11-30. **Branch:** `arena/97d7295c-motionforge`, based on `main` @ `5ec10bc`.
**Status:** implemented, **awaiting owner sign-off**. R2 has not started.

Every number below was produced by a command run on 2026-11-30 in the environment described in the next section. Nothing
is estimated. Where a check could not be run here, it says so.

## 1. Environment

| Item | Value |
|---|---|
| Machine | Shared Linux sandbox, kernel 6.1, 2 vCPU Intel Xeon @ 2.60 GHz, about 3 GB RAM, **no GPU** |
| Node | v20.20.2, matching `.nvmrc` (`node 20` at R1; R8 rewrote it to `20`, which nvm also reads: BUG-72). The unit suite was also run on v22.22.3 |
| Package manager | pnpm 9.15.9 through corepack (`packageManager`) |
| Install | `corepack pnpm install --frozen-lockfile`. Passes |
| Browser | Chromium 131 headless, driven by Playwright 1.49.1. WebGPU via SwiftShader (`vendor: google, architecture: swiftshader`) |
| Python | 3.11.2 (scorecard scripts) |

**Sandbox deviation.** Playwright's own browser download (cdn.playwright.dev and its mirrors) is blocked from this
sandbox. The browser used here is the open-source Chromium 131 build from the `@sparticuz/chromium@131` npm package,
placed where Playwright 1.49.1 expects its Chromium 1148 build (Chromium 131). Playwright's **ffmpeg** (used only for
video recording) could not be obtained the same way, which explains the one environment failure below. CI uses the
real pinned Playwright Chromium (`playwright install --with-deps chromium`).

## 2. Results

### 2.1 Before the R1 changes (baseline on the untouched tree)

| Check | Command | Result | Duration |
|---|---|---|---|
| Typecheck | `corepack pnpm run typecheck` | **pass** | — |
| Dependency layers | `corepack pnpm run lint:layers` | **pass** (265 modules) | — |
| Build | `corepack pnpm run build` | **pass**. Warning: chunks over 500 kB (`index` 742.87 kB / 235.99 kB gzip, `threeRenderer` 623.75 kB) | — |
| Unit + integration | `corepack pnpm run test` on Node 22 | **1490 / 1492**. Two failures, both caused by the environment rather than the product (see §3) | — |
| E2E | `corepack pnpm run test:e2e` | **181 passed, 1 failed / 182** (failure: environment, see §3) | 14 m 29 s (14:49–15:03 UTC) |

### 2.2 After the R1 changes (this branch)

| Check | Command | Result | Duration |
|---|---|---|---|
| Frozen install | `corepack pnpm install --frozen-lockfile` | **pass** ("Lockfile is up to date") | 1.2 s |
| Typecheck | `corepack pnpm run typecheck` | **pass** | ~20 s |
| Dependency layers | `corepack pnpm run lint:layers` | **pass** (266 modules, 507 dependencies). The new module is `platform/profiling.ts` | — |
| Unit + integration, Node 20 | `corepack pnpm run test` | **1492 / 1492 passed** (91 files). Tree unchanged afterwards | 65 s |
| Unit + integration, Node 22 | `corepack pnpm run test` | **1492 / 1492 passed** | 68 s |
| New unit tests | `tests/unit/profiling.test.ts`, `tests/unit/evidence-path.test.ts` | **7 / 7 passed**. Not part of the counts above; added afterwards | <1 s |
| Build | via the e2e web server | **pass**. `index` chunk 744.02 kB / 236.47 kB gzip (+1.15 kB: the opt-in profiling module). Other chunks unchanged | ~9 s |
| GPU suite | `corepack pnpm run test:gpu` | **91 passed**: 85 passing tests plus the 6 deliberate H-12 `test.fail` particle-parity experiments (same as the Stage 12 entry record). Tree unchanged afterwards | 4 m 10 s |
| E2E | `corepack pnpm run test:e2e` | **184 passed, 1 failed, 16 skipped / 201**. Passed = the same 181 as the baseline plus 3 from `journeys.spec.ts`. Failed = the same environment failure. Skipped = 8 journey `fixme` stubs and 8 UX-capture tests (these run only with `MF_CAPTURE_EVIDENCE=1`). **`git status` was clean afterwards** | 15 m 19 s (15:24–15:39 UTC) |
| Golden journeys | `tests/e2e/journeys.spec.ts` | **3 passed** (1 real + 2 expected failures, each confirmed to fail at its intended assertion), 8 `fixme` | 44 s |
| Profiling harness | `corepack pnpm run perf:profile` | **6 / 6 scenes** produced CPU and browser JSON reports. Results: [`PROFILING.md`](PROFILING.md) | 4 m 30 s |
| UX baseline capture | `MF_CAPTURE_EVIDENCE=1 … ux-baseline.spec.ts` | **8 / 8**, 32 screenshots. Index: [`UX_INVENTORY.md`](UX_INVENTORY.md) | 47 s |
| Scorecards | `python3 tools/recompute_stage{3,12}_scorecard.py --check` | **pass** (both) | <1 s |
| Doc links | `node tools/check-links.mjs` | **pass** on current docs; `--all` reports 0 broken links across all Markdown | <1 s |
| Fresh clone | `git clone` → frozen install → typecheck → build | **pass**. Cloned commit `27d18fc` to `/tmp/clean`; frozen install, typecheck, lint:layers, build and link check all pass. The pnpm store was warm, so this proves the lockfile is consistent, not that downloads work | — |

## 3. Failures and their disposition

| Test | Result | Cause | Disposition |
|---|---|---|---|
| `tests/unit/render-ref.test.ts` (render-ref has no GPU dependency) | failed on Node 22 before R1 | The test asserted `typeof navigator === 'undefined'`. Node 22 defines a global `navigator`, so the test was wrong, not the code | **Fixed in R1.** The test now asserts `navigator.gpu` is undefined, which is the property that matters. Passes on Node 20 and 22 |
| `tests/unit/stage3-scorecard.test.ts` | failed before R1 | `recompute_stage3_scorecard.py` summed with `sum()`. On Python 3.11 that differs in the last float digit from the committed JSON | **Fixed in R1.** Both scorecard scripts use `math.fsum`; `--check` passes and the committed score is unchanged |
| `tests/e2e/remediation-recording.spec.ts` (walkthrough, records a video) | failed, before and after R1 | `Executable doesn't exist at …/ffmpeg-1010/ffmpeg-linux`: Playwright's ffmpeg can't be downloaded in this sandbox (§1) | **Environment only.** Not a product failure. CI installs Playwright's browsers and ffmpeg. Owner decision requested: accept, or quarantine with an issue reference if CI also fails |

No product failures were found. No test was skipped, retried or loosened to reach these results.

## 4. What R1 changed

Plan task IDs in brackets.

- **CI [R1.2]** — `.github/workflows/ci.yml`.
  - Every push and PR: frozen install, typecheck, layer lint, unit + integration tests, build, scorecard check, doc-link check, and a check that the tree is clean.
  - `main`, nightly and manual runs: also e2e and GPU suites on SwiftShader, with traces uploaded.
  - Node 20 from `.nvmrc`; pnpm through corepack. **Not yet run on GitHub** — the branch has not been pushed, so there is no CI link yet (see §6).
- **Test hygiene [R1.3, TEST-01]**
  - `tests/support/evidence-path.ts`: specs that wrote into `docs/evidence/**` now write to `test-results/evidence/**` unless `MF_CAPTURE_EVIDENCE=1` is set. Covers 7 specs.
  - `tests/perf/measure.test.ts` gated the same way.
  - The baseline e2e run had rewritten 14 tracked evidence files: 12 screenshots, plus 2 axe JSONs that differed only in random layer ids. They were restored from git, and the post-change GPU and unit runs leave `git status` unchanged.
  - Probes `tools/probes/{anim,gr,gz}.mjs` now write to `tmp/probes/` instead of an absolute path that used to be the repository root.
- **Cleanup [R1.4, §9]**
  - The repository root now holds only `README.md`, the plan, `.github/`, `.gitignore` and `motionforge/`.
  - Cited documents, the 13 cited logs, screenshots and score files were moved to `motionforge/docs/archive/root-history/`. Its README maps every old path to its new one.
  - Removed:
    - 101 uncited root logs;
    - home-directory state (`.config`, `.pki`, …);
    - 38 one-byte `trial` files;
    - 4 superseded `tools/probe-particles*.mjs`;
    - snapshot `.ts` files;
    - the 13 MB baseline bundle (D4 — recovery steps and SHA-256 verified in `docs/stage12/BASELINE.md`).
  - Untracked: `motionforge/test-results/` and `motionforge/tmp/`, which were ignored but had been committed.
  - Added a root `.gitignore`.
  - All removed content is recoverable with `git show 5ec10bc:<path>`.
- **Declared dependencies [R1.5, ARCH-01/04]**
  - `apps/motionforge/package.json` now declares every `@mf/*` package it imports, plus `react`, `react-dom` and `three` at the versions already resolved.
  - The lockfile diff adds importer entries only; no package was added or upgraded.
  - Removed the duplicate `@mf/text` alias. Updated the root `package.json` description.
- **Documentation truth pass [R1.6, DOC-01..03]**
  - New root README.
  - `motionforge/README.md` rewritten. Every capability row cites code or a test, and every count was checked against the source:
    - 20 graph node types;
    - 5 emitter shapes, 6 force kinds;
    - 7 primitives, 4 light kinds, 2 camera kinds;
    - 6 blend modes, schema v3.
  - `docs/ARCHITECTURE.md` corrected: schema v3 and its migrations, depth placement, the MP4 plan, and historical sections labelled as such.
  - Historical banner added to 25 files in `docs/audit/` and `docs/stage12/`. Two files are excluded because tests read them.
  - ADR-0013 records that this plan supersedes ADR-0011's order.
  - Three stale code comments fixed.
- **Profiling harness [R1.7]**
  - Opt-in instrumentation, six reference scenes, CPU and browser stages with JSON output, a summary, a baseline and provisional budgets.
  - See [`PROFILING.md`](PROFILING.md).
- **Golden-journey scaffolding [R1.8]**
  - `tests/e2e/journeys.spec.ts` covers J1–J8.
  - J1 has one real test, plus expected failures for BUG-02 (picking a shape in the viewport) and GAP-01 (layer delete).
  - J1's remaining step and J2–J8 are `fixme` stubs. Each lists its steps and owning stage.
- **UX track** — 32 baseline screenshots (two themes × three widths × five panels, plus first run) and an inventory of 11 issues mapped to stages: [`UX_INVENTORY.md`](UX_INVENTORY.md).
- **Decision D9** — plain-language explainer with visuals: [`D9_EXPLAINER.html`](D9_EXPLAINER.html).

**Application behaviour.** The only product-code changes are:
- the opt-in profiling module, which is inert unless `?mfprofile=1` is set;
- three comment fixes;
- the package manifest.

The pre- and post-change e2e results are in §2.

## 5. Deviations from the plan

| Plan text | What was done | Why |
|---|---|---|
| R1.6: move the Phase-0 brief to `docs/archive/PHASE0_BRIEF.md` | Moved unchanged to `docs/archive/root-history/PHASE0_BRIEF.md` | All root history lives in one folder with one path map |
| R1.1: install "the pinned Playwright Chromium" | Equivalent open-source Chromium 131 build (§1) | The Playwright CDN is blocked here; CI uses the real pin |
| R1.7: baseline on "at least one hardware adapter, if available" | SwiftShader only | No hardware GPU is available (D7) |
| §11.2 scene (g), 60 s 1080p export | Deferred to R7 | It measures export throughput; the encode/mux timing it needs arrives with R7 |
| Acceptance: "screenshot baseline matches the pre-cleanup capture" | The UX baseline was captured after the cleanup. No product code that affects rendering changed, and the e2e and GPU pixel tests pass before and after | No pre-cleanup UX capture spec existed. The correction-stage-2 captures from the baseline run were compared instead: they differ only by run-to-run noise (ids and SwiftShader output) and were restored |

## 6. Open items needing the owner

1. **Sign-off on R1** (plan §8 completion checkpoint).
2. **CI link.** The workflow exists but has not run, because nothing has been pushed. Push the branch, or open a PR from it, to get the first CI run. Then confirm `remediation-recording.spec.ts` passes there, where Playwright's ffmpeg is available.
3. **Provisional budgets** in [`PROFILING.md`](PROFILING.md): confirm or adjust.
4. **D9**: see [`D9_EXPLAINER.html`](D9_EXPLAINER.html). Needed before R3, not before R2.
