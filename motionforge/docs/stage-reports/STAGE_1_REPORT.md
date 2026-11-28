> Historical snapshot; not current release acceptance. See [current Stage 12 status](../stage12/STAGE12_IMPLEMENTATION_REPORT.md).

# Stage 1 — Completion Report

> **Retrospective note (added 2026-11-02, Correction Stage 2).** This report was written before
> the acceptance rubric was applied to any stage. Its status line means "the stage's own gate
> checklist had a passing test for each item", not "the feature is user-visible and correct" —
> those turned out to be different claims. A foundation has no user-visible surface; "the tests pass" is close to the whole claim. No correction needed.
>
> See `docs/STAGE_REPORTS_RETROSPECTIVE.md` for what this stage scores with the rubric applied,
> and `docs/audit/ACCEPTANCE_SCORECARD.md` for the procedure. **The report body below is
> unedited**: a stage report is a record of what was believed at the time.


**Date:** 2026-10-30 · **Stage:** 1 of 12 (application foundation) · **Status:** complete, all mandatory gates green

---

## 1. Implemented and verified

Evidence is command output from this workspace, not an assertion.

| Area | Delivered | Evidence |
|---|---|---|
| **Canonical project document** | Versioned schema v1, branded ids, deep-frozen, validation with issue paths, key-stable serialization, migration runner with guards | `tests/unit/doc.test.ts` — 30 tests |
| **Persistence** | `StorageAdapter` port; IndexedDB and memory adapters; opaque-record contract | `tests/unit/persistence.test.ts` (9) + `tests/integration/indexeddb.test.ts` (10, real IndexedDB) |
| **Project lifecycle** | Repository, session, dirty tracking, failed-save honesty, corrupt-record tolerance | `tests/unit/repository.test.ts` (9), `tests/unit/session.test.ts` (14) |
| **Coordination contracts** | Selection, command bus, undo/redo, transactions, drag sessions, playhead | `tests/unit/editor-core.test.ts` — 25 tests |
| **Platform boundaries** | Capability probe, theme port, preference port, adapter-isolated IndexedDB | `tests/integration/boundaries.test.ts` — 33 tests |
| **Application shell** | Menus, collapsible docks, transport, zoom/fit, theme, dialogs, toasts, status bar | `tests/e2e/app.spec.ts` — 18 tests |
| **Design system** | Single token source, 2 complete themes, 3-step radii, 8-step spacing, measured contrast | §6 below |
| **Accessibility** | Semantic landmarks, skip link, focus policy, labelled controls, keyboard menus, ARIA slider | E2E: unnamed-controls = 0; focus traversal; landmark counts |
| **Layer enforcement** | dependency-cruiser rules + source-level boundary suite, both verified by injection | §5 below |

### Execution results (verbatim, this workspace)

```
$ npx tsc -p tsconfig.check.json --noEmit
(exit 0, no output)

$ npx vitest run
 ✓ tests/unit/doc.test.ts (30 tests)
 ✓ tests/unit/editor-core.test.ts (25 tests)
 ✓ tests/unit/session.test.ts (14 tests)
 ✓ tests/integration/boundaries.test.ts (33 tests)
 ✓ tests/unit/repository.test.ts (9 tests)
 ✓ tests/unit/persistence.test.ts (9 tests)
 ✓ tests/integration/indexeddb.test.ts (10 tests)
 Test Files  7 passed (7)
      Tests  130 passed (130)

$ npx playwright test
  18 passed (14.6s)

$ npx depcruise --config tools/dependency-cruiser.cjs packages apps
✔ no dependency violations found (63 modules, 95 dependencies cruised)

$ npx vite build
dist/assets/index-BmhBv1Pw.css   22.74 kB │ gzip:  4.76 kB
dist/assets/index-AVRdqc9U.js   199.71 kB │ gzip: 64.06 kB
✓ built in 1.53s
```

**Total: 148 automated tests passing.** No test is reported as passing that was not executed.

---

## 2. Acceptance criteria

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Part A documentation correction complete and verified | **Met** | `PART_A_CORRECTION_REPORT.md` |
| 2 | Application boots successfully | **Met** | E2E `boot` group; no console errors on clean boot |
| 3 | Core architecture with clear module boundaries | **Met** | 7 packages, downward-only, mechanically enforced |
| 4 | Canonical project document exists and is versioned | **Met** | `@mf/doc`, schema v1 |
| 5 | Project creation works | **Met** | unit + E2E |
| 6 | Project save/load works | **Met** | unit + jsdom IDB + E2E real-browser IDB |
| 7 | Persistence isolated behind an adapter | **Met** | `StorageAdapter`; assertion that `@mf/doc` never imports persistence |
| 8 | Browser APIs do not leak into pure core | **Met** | 33 boundary assertions + Node-environment execution of the core |
| 9 | Application shell is functional | **Met** | Every control asserted to produce an effect |
| 10 | Design system implemented consistently | **Met** | 8 spacing values, 3 radii, 1 token source, measured contrast |
| 11 | Keyboard and accessibility foundations work | **Met** | E2E focus traversal, skip link, 0 unnamed controls |
| 12 | Unit and integration tests pass | **Met** | 130/130 |
| 13 | Critical E2E lifecycle tests pass | **Met** | 18/18 |
| 14 | No fake controls or placeholders | **Met** | See §3 |
| 15 | No unrelated future-stage implementation | **Met** | See §4 |
| 16 | Documentation reflects actual code | **Met** | `ARCHITECTURE.md`, this report |

---

## 3. Quality assessment — 88/100

Stated with the deductions itemised, because an unsupported score is worthless.

| Dimension | Score | Basis |
|---|---|---|
| Architecture and boundaries | **19/20** | Five layers, downward-only, enforced two ways and verified by injecting violations. Deducted 1: the dependency-cruiser config cannot see unresolved npm edges, so React-in-domain detection relies on the boundary suite rather than the import graph. |
| Domain model | **18/20** | Frozen documents, branded ids, rational frame rates, typed errors, migration guards. Deducted 2: no round-trip property-based tests, and migration is proven only against synthetic chains (v1 is the first schema, so there is nothing real to migrate yet). |
| Testing | **18/20** | 148 tests, real IndexedDB, boundary enforcement proven effective, E2E reads storage directly. Deducted 2: Chromium only, and no visual-regression baseline. |
| UI and design system | **18/20** | Single token source, 2 complete themes, measured contrast (15.49:1 primary), consistent 8-value spacing, 3-step radii, no literal colours. Deducted 2: tertiary text is 4.27:1 in dark theme (incidental text only), and no motion/iconography audit beyond the shell. |
| Accessibility | **8/10** | Skip link, landmarks, focus policy, labelled controls, keyboard-navigable menus, ARIA slider with value text, reduced-motion support. Deducted 2: no automated axe/ARIA snapshot suite, and the dialog traps focus without a published focus-scope test. |
| Code quality | **7/10** | Strict TypeScript (no `any` in product code), immutable updates, comments explain *why*, structured logging. Deducted 3: the `App.tsx` composition is a single 338-line component that would benefit from splitting; not all public package APIs have TSDoc. |

**88/100.** The four weakest points are named in §7 rather than hidden.

---

## 4. Deliberately not implemented (later stages)

Nothing below is present in any form, and **nothing in the UI suggests otherwise**.

| Not implemented | Belongs to |
|---|---|
| Keyframe animation, curve editing, animation graph execution | Stage 3 |
| Full timeline editing, layer compositing | Stage 3–4 |
| Node-graph execution, VFX operators | Stage 6 |
| Kinetic typography, text shaping | Stage 7 |
| Particle simulation | Stage 8 |
| 3D scene authoring, GPU device ownership | Stage 2 / 10 |
| Audio analysis, audio-reactive animation | Stage 5 |
| Video encoding and export | Stage 11 |

**Seventeen of the twenty-three proposed packages do not exist** (six exist: `core`, `doc`, `persistence`, `project-store`, `editor-core`, `ui`). They were not created as empty
folders: a package with no working responsibility would misrepresent completeness and pollute
the dependency graph. Package count is a target of the *finished* architecture, not of Stage 1.

**No prototype was executed.** P3, P5, P5b, P7, P10(a) and P10(b) are untouched and remain
assigned to their documented stages. No owner-decision item was pre-empted.

---

## 5. Dependency changes and justification

| Dependency | Why it is required |
|---|---|
| `react`, `react-dom` 18.3.1 | Approved stack. |
| `vite` 6.3.5 | Approved stack. **Upgraded from 6.0.5** because the `allowedHosts` security option — required for the sandbox preview proxy — landed in a later 6.x patch. |
| `typescript` 5.7.2 | Approved stack; strict flags per the proposal. |
| `vitest` 2.1.8 | Approved test runner. |
| `@playwright/test` 1.49.1 | Approved E2E runner; required for the mandatory browser-verification criteria. |
| `dependency-cruiser` 16.9.0 | **New.** The proposal requires the layer rule to be enforced mechanically, not by convention. Nothing in the stack provided import-graph enforcement. |
| `fake-indexeddb` 6.0.0 | **New, dev only.** jsdom has no IndexedDB. Without it the persistence adapter could only be tested against a hand-written stub, which would pass regardless of correctness. |
| `jsdom` 25.0.1 | DOM environment for the storage integration suite. |
| `@testing-library/react` | Present for component testing; the Stage 1 suites exercise the shell end-to-end instead, so it is currently unused and could be removed. |

**No CSS framework, state library, router, validation library or date library was added.**
CSS Modules are built into Vite; the store is `useSyncExternalStore` over a plain observable;
routing is application state; validation is hand-written because the document schema is small,
closed and needs issue paths rather than a schema language.

---

## 6. Design system evidence

Measured from resolved token colours in a live browser, not estimated:

| Pair | Dark | Light | Target |
|---|---|---|---|
| Primary text / surface-1 | 15.49:1 | 17.17:1 | ≥ 4.5 |
| Secondary text / surface-1 | 7.44:1 | 7.81:1 | ≥ 4.5 |
| Tertiary text / surface-0 | 4.27:1 | 4.56:1 | ≥ 3 |
| Accent-contrast / accent | 5.99:1 | 4.88:1 | ≥ 4.5 |

Distinct spacing values in use across the rendered shell: **8** (2, 4, 8, 12, 16, 24, 32, 48 px
on a 4 px base). Distinct radii: **3** (3, 5, 7 px). Colour literals outside `tokens.css`: **0**.
Rendered text uses Inter with an SF Mono numeric face; the only elements resolving to a serif
default are `html`, `head`, `style`, `meta` and `title`, none of which render text.

---

## 7. Known limitations and unresolved decisions

**Limitations** (also recorded in `docs/ARCHITECTURE.md` §9):

1. **No autosave.** A configured debounce value is unused. Deliberate: autosave without
   multi-tab conflict handling loses data in a different way than no autosave.
2. **No multi-tab coordination.** Two tabs on the same project will overwrite each other.
3. **One composition shown.** The model supports many; the shell displays the first.
4. **Layer properties are read-only**, because editable controls need the command/undo path
   wired to the document (Stage 3). An editable field that silently discarded input would be
   precisely the fake control the brief forbids.
5. **Chromium only** for E2E; no visual-regression baseline.
6. **`App.tsx` is a single 338-line composition**; it would benefit from splitting into a
   layout component plus per-dialog modules.
7. **Storage quota reported, not enforced**; a quota failure surfaces as a typed error.

**Blocked by unresolved owner decisions — none reached, none pre-empted:**

| Item | Status |
|---|---|
| OQ-5 — audio in video exports | Stage 11; untouched |
| OQ-7 — expression language | Stage 1-adjacent; no expression feature was built, so no decision was needed |
| P5b, P10(a), P10(b) | Proposed, unapproved; not executed |
| UI Direction sign-off | The design system follows the approved dark production direction and is presented here for review rather than declared final |

---

## 8. Stage boundaries respected

- No Stage 2+ feature was implemented.
- No prototype was run.
- No owner decision was taken on the owner's behalf.
- The twelve stages remain **provisional**; this report does not approve them.
- The architecture proposal was **not** modified.
- No skill was modified, added or re-acquired.
