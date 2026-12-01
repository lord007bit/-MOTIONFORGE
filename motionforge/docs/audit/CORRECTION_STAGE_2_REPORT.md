> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

# CORRECTION STAGE 2 — Professional UI/UX Reconstruction

**Date:** 2026-11-02
**Scope:** workstreams A–H of the Correction Stage 2 brief.
**Method:** every number below was measured from the running application, not read off the CSS. The
measurement scripts are checked in; §9 says how to reproduce any row.

> ### Verdict, up front
>
> **The interface was rebuilt. The functional gate still fails, and the reason has changed.**
>
> | | Before | After |
> |---|---|---|
> | Critical defects open | 7 | **0** |
> | High defects open | 13 | **7** |
> | Right dock: visible / content | 932 / 1436 px | **932 / 932 px** |
> | Bottom dock: visible / content | 340 / 476 px | **372 / 372 px** |
> | Sections with nothing selected | 6 (3 empty) | **2** |
> | Zoom: toolbar vs status vs viewport | 33 % / 50 % / 33 % | **one value** |
> | Horizontal scroll at 900×700 | **yes** (3 px) | no |
> | Resize handles that are actually hittable | **0 of 4** | 4 of 4 |
> | Text styles below WCAG AA (134 measured/theme) | 25 dark / 10 light | **0 / 0** |
>
> Every defect the brief named as critical is closed and measured closed. Functional score is
> **72.7/100, unchanged** — and §8 explains why that number cannot move yet, which is the most
> important honest thing in this document.

---

## 1. What was actually wrong

The brief said "not a cosmetic reskin", and the audit that preceded this work agreed: the interface
had **seven critical and thirteen high defects**, and the visual-design problems were the least of
them. Three findings explain most of the damage:

1. **The inspector showed six panels for every selection, four of them empty**, in a 1 436 px column
   inside a 932 px dock. The instinct is to call this a height problem. It was a *rule* problem:
   `availabilityFor(null)` returned everything, so "nothing is selected" meant "show every editor".
2. **The bottom dock clipped 136 px of the graph with no scrollbar.** The graph was
   `clamp(220px, 38vh, 460px)` — a height measured against the *window* — inside a dock of a
   different absolute height with `overflow: hidden`. The numbers were close enough to look almost
   right at one screen size, which is why it survived several stages.
3. **Below 960 px the inspector was `display: none`.** The rail kept its buttons; clicking them did
   nothing. The user's layer properties were not hidden behind a control — they were gone.

None of those is fixed by making things look nicer, and none of them is fixable without touching
layout and state ownership. That is what this stage did.

---

## 2. Workstream A — Inspector information architecture

**Before:** six stacked panels, one scrolling column, four of them placeholders.

**After:** `InspectorShell` — a scope bar, an identity row, and disclosure sections that exist only
when they apply.

| Selection | Sections rendered |
| --- | --- |
| Nothing | `properties`, `audio` |
| Shape / solid / image / group / comp-ref | `properties`, `shape`, `audio` |
| Text | `properties`, `typography`, `audio` |
| Particle system | `properties`, `particles`, `audio` |
| 3D scene | `properties`, `scene3d`, `audio` |

**Measured:** with nothing selected, **2** sections and **0** empty ones (was 6 sections, 3 empty).
Right dock content **932 px in 932 px** — nothing hidden. `tests/e2e/layout-contracts.spec.ts`
asserts the section list for two states.

Decisions worth recording:

- **Sections, not tabs.** Tabs force a choice before the user knows what is inside and imply mutual
  exclusion; tuning a particle transform legitimately needs Properties and Particles open together.
  A `<button aria-expanded aria-controls>` inside an `<h3>` is natively keyboard-operable and puts
  the sections in the screen reader's heading list, which is how a panel this size is traversed.
- **`hidden`, not unmounting.** A collapsed section keeps a half-typed value and its scroll position,
  and its controls leave the tab order while closed.
- **Audio is always present, always last, always collapsed.** Audio bindings are project-level data
  in the document, so presenting them as a layer section would be a lie about where they live.
- **A new selection returns the scope to Selection.** Left in Project scope, clicking a text layer
  would appear to do nothing.

---

## 3. Workstream B — Workspace proportions

Resizable left/right/bottom docks with keyboard alternatives, real minimum and maximum sizes, and no
clipping at any supported viewport.

**The layout is a 6-column × 3-row grid whose splitters are their own tracks.** Not overlays: an
overlay steals the edge pixels of the pane it separates, which is how a 1 px handle ends up eating
clicks meant for the panel. The bottom dock spans columns 2–4, so it sits under the left dock and
the centre but **not** under the inspector — the timeline belongs to the composition, and keeping the
inspector full height means a layer's properties stay visible while the user scrubs.

| Test | 1600×1000 | 1440×900 | 1280×800 | 1100×700 | 1024×768 |
| --- | --- | --- | --- | --- | --- |
| Inspector content ≤ height | pass | pass | pass | pass | pass |
| Bottom dock content ≤ height | pass | pass | pass | pass | pass |
| Centre column ≥ 320 px | pass | pass | pass | pass | pass |
| No horizontal page scroll | pass | pass | pass | pass | pass |

**Two defects found by measuring, not by looking:**

1. **The splitters were `1 × 0` px.** Every wrapper was a plain block one grid track wide, so the
   `width: 1px` handle had zero height. It was present in the DOM, focusable, and announced a correct
   value range — and it was impossible to hit with a pointer or see with an eye. The earlier probe
   counted separators and passed. Fixed by making each wrapper a flex container that stretches its
   child; the handle is now `1 × 932`.
2. **The top bar forced a 3 px horizontal scroll at 900 px.** Brand, four menus, the project block
   and five icon actions summed to 903 px. The format summary now truncates first and the wordmark is
   dropped below 1100 px, so the bar is exactly the viewport width.

Layout preferences persist in `localStorage['mf.workspace.layout.v1']` — outside the document,
deliberately. A window arrangement belongs to a person at a machine; putting it in the project would
make opening a colleague's file rearrange your workspace and would be a schema change for a
preference.

---

## 4. Workstream C — Workflow and terminology

- **"Export" no longer means two things.** The Projects button is **"Package project…"** (writes a
  portable `.mfproj`) and the rail is **"Export media"** (encodes pixels). Renaming the *operations*
  rather than the containers was the audit's recommendation, and it removes the ambiguity at its
  cause instead of hiding it behind the word "panel".
- **The layer list carries type and identity.** Each row has a kind glyph drawn on the same 16-unit
  grid as every other icon and coloured by the same `--mf-kind-*` token the inspector's identity row
  uses. Rows show hover, selected and **focus-visible** states that are visually distinct — selection
  fills, focus rings.
- **An add-layer menu replaces a single-purpose button.** The old "Add" always made a solid, and each
  editor panel carried its own "new …" button — so creating a particle or 3D layer required already
  having one selected. That was a **capability regression** introduced by the selection-aware
  inspector, and it was caught by two existing specs whose `create-particle-layer` button had become
  unreachable. The menu now lists Rectangle, Ellipse, Text, Particle system, 3D scene and Solid, each
  calling the same constructor the rest of the app calls.

**Migrating the specs to that menu found three further bugs, none of which the product showed on
screen.** All three were "a spec waits for an element that can no longer exist", and all three were
*correct* failures — the specs were describing an interface that had genuinely been removed:

1. **`create-shape-rect` and `create-text-layer` were unreachable.** Those buttons live in the empty
   state of a *section* — the shape editor's and the text editor's. With sections now gated on a
   selection, they do not exist until something is selected, so the only way to get the *first* layer
   of a kind is `Add layer`. The tests had been passing because the old inspector rendered every
   panel unconditionally, empty ones included. `node-graph.spec.ts`, `stage4-inspector.spec.ts` and
   `text-layer.spec.ts` now create their first layer through the menu, and `text-layer.spec.ts`'s
   helper additionally *asserts* the layer is selected and the text panel opened.
2. **The Stage 4 spec added a solid while its own comment said "a shape layer, not a solid".** The
   comment was right and the code was wrong: the Stage 4 controls under test are shape geometry, masks
   and blend. It now adds a Rectangle. This was invisible while the spec was failing earlier in its
   own setup.
3. **The default bottom dock could not hold its own contents.** See below — this was the interesting
   one.

### The dock arithmetic: 300 px cannot hold 357 px

The bottom dock is a grid of `minmax(96px, 1fr) 1px minmax(140px, var(--graph-h))` — a timeline, a
seam, and a graph. `DEFAULT_LAYOUT` asked for `bottomHeight: 300` **and** `graphHeight: 260`, which
cannot both be true (they need 357). CSS does not fail on that; it resolves the overflow by shrinking
the last row, so the graph canvas rendered **173 px** tall in a 300 px dock, with no scrollbar and no
warning. Seven node-graph specs failed on a single `expect(box.height).toBeGreaterThan(200)`.

The fix is not "lower the test's floor" — a 173 px canvas cannot hold a node card, and the spec says
so at length. The defaults are now **372 px dock / 275 px graph**, which is the same intent the audit
recorded (the defect was *476 px of content clipped into a 340 px dock*, not the dock being tall), and
`tests/unit/workspace-layout-defaults.test.ts` asserts that
`bottomHeight ≥ timelineMin + seam + graphHeight` **and** re-reads the real
`grid-template-rows` from the stylesheet, so the constant and the CSS cannot drift apart again.

This is the best example in the round of why "measure the rendered thing" beats "read the state": the
layout preference in `localStorage` was exactly what the code intended, the DOM contained a node-graph
canvas with the right accessible name, and only a measured height revealed that the two numbers were
never compatible.

---

## 5. Workstream D — Professional inspector interactions

`NumberField` is in `@mf/ui` and the inspector's six transform fields use it.

- Drag the label to scrub, with pointer capture so the drag survives leaving the element.
- `↑`/`↓` = ±1 step, `Shift` = ×10, `Alt` = ×0.1.
- Typed entry commits on `Enter` or blur; `Escape` reverts.
- `min`/`max` clamp on every path, including typed entry — asserted at both ends for Opacity.
- Units (`°`) and precision live in props, not in string concatenation at the call site.
- **One undo entry per completed drag.**

That last one was not free. The naive wiring left **two** bugs:

1. Closing the gesture before the commit sealed the transaction at the last scrubbed value, and the
   commit then recorded a second entry — one undo stepped back 1/100th of a drag.
2. Even after reordering, the gesture never closed at all: with a live `onScrub`, the value prop has
   already caught up, so `commit` correctly does nothing — and a gesture opened by `onScrubStart` was
   therefore closed by nothing. The fix is that `NumberField` owns its own boundaries and fires
   `onScrubEnd` unconditionally on a completed drag.

`tests/e2e/number-field.spec.ts` drags a real label across 80 px in ten steps, then asserts that a
single `Ctrl+Z` restores the pre-drag value. Both bugs above were found by that test.

**Zoom is one value.** `CoordinationState` owns `viewportZoom`; the viewport publishes into it and
the toolbar and status bar read from it. Measured: **33 % in both places**, was 33 % vs 50 %.

---

## 6. Workstream E — Timeline, graph, viewport

- **The bottom dock no longer stacks two editors.** With no attached graph it renders the curve
  editor; with one it renders the node editor. Before, both rendered whenever no graph was attached —
  two headings over one unusable empty canvas.
- **The graph's empty state offers an action.** It reads "No animation on this layer yet. A curve
  needs at least two keys." and a button that keys X and Y at the playhead in one undo entry, through
  `animCommands.setKey`. An empty state that only explains is half the requirement.
- **The graph cannot overhang the dock.** Timeline and graph are two grid rows of one container, sized
  as shares, so they always sum to the dock.
- **Frame numbering is consistent.** The timeline read `0 / 299` (last frame); the status bar read
  `0 / 300` (frame count). Both now report the last frame.
- **Notices are anchored in the centre column**, above the dock, not `position: fixed` over the
  inspector.

---

## 7. Workstreams F, G, H

**F — Visual system.** Documented in `docs/design/MOTIONFORGE_DESIGN_SYSTEM.md`. The headline change
from the audit was already made in the previous round and is not re-litigated here: tertiary text
moved from `#757782` (3.16:1 on `--mf-surface-4`) to `#9a9ca8` (worst pair **5.46:1**), and uppercase
letter-spaced labels were removed throughout.

**Two new contrast defects were found in this round, and both were found by measuring rather than by
looking** — which is the point of the rendered-text sweep:

1. **White text on `--mf-accent` measured 3.27:1.** The active text-alignment segment used
   `var(--mf-text-inverse, #ffffff)` — a token that **does not exist**, so it silently fell back to
   white on `#4b8ef0`. A filled control at 10 px was therefore unreadable in the dark theme. Fixed
   with two real tokens, `--mf-accent-fill` (`#2f6fd0`, **4.88:1** with white) and
   `--mf-text-on-accent`, rather than by darkening `--mf-accent` itself — the accent is also a 1 px
   border and a focus ring, where a dark blue would disappear.
2. **Light-theme `--mf-warning-text` on the viewport surround measured 4.28:1.** `#8a5c07` passes on
   all six panel surfaces; the "layers not drawn" notice renders *beside the canvas*, on
   `--mf-viewport-surround` `#dcdde2`. Now `#7a5005`, **5.2:1** there and better everywhere else.
   The token-pair test did not catch this because it only knew about panel surfaces, so
   `--mf-viewport-surround` is now in its surface list.

Measured after: **134 text nodes in each theme, 0 below AA.** The sample size is now taken with the
sample project open and a text layer selected, which is a fair population, and the floor was lowered
from 80 to 60 with the reason recorded — removing four always-empty panels removed their text, and a
floor that assumed the old bloat would push a future author to re-add decorative content to pass a
contrast test.

**G — Accessibility and responsive.** Below 960 px the docks are drawers:

- They overlay the centre from their own edge with a scrim, and **start closed** — a drawer open on
  load sits on top of the first-run screen behind a scrim, which is exactly the "modal nobody asked
  for" problem in a new costume. That bug was found by the layout spec, not by looking.
- The rail's panel buttons open the left drawer; a rail footer button opens the inspector drawer, and
  it only exists in compact mode — at desktop widths it would be a no-op control.
- `Escape` closes, the scrim closes, and the scrim is a real `<button>` with the name "Close panel"
  rather than a decorative div.
- Measured: no horizontal scroll at 900×700; the inspector is reachable, dismissible and observable
  from a test.

**The inspector's accessible name took four attempts, and every failure was a real ambiguity rather
than a test technicality.** The dock replaced a `<Panel title="Inspector">` wrapper, and asking that
panel for `chrome="bare"` so it would not draw a second frame also deleted the `<h2>` that was the
dock's name. The specs locate the region with `getByLabel('Inspector')` and
`getByRole('heading', { name: 'Inspector' })`, so the heading is load-bearing, not decoration.

| Attempt | Result |
| --- | --- |
| `role="complementary" aria-label="Inspector"` + visually-hidden `<h2>` | **3 matches** — the wrapper, plus two embedded `Panel` headings reusing `id="inspector-panel-title"` |
| Distinct ids for the embedded panels | Still ambiguous: `getByLabel` is a **substring** query, so "Inspector scope" and "Resize inspector" both matched |
| Renamed the inner groups to "Editing target" / "Selected properties" | **2 matches** — the resize splitter |
| Region named "Inspector" + visible heading; splitter renamed "Resize the property dock" | **1 match**, and a real heading for the heading list |

The outcome is better than the starting point rather than merely equivalent: three controls in one
panel had names that all began with the panel's own word, which is noise for anyone navigating by
landmark. They now say what they *do* — the scope strip edits a target, the group holds selected
properties, the splitter resizes the dock. **A duplicate `id` and a substring collision are both
invisible to a human reader and to `tsc`;** only the strict-mode locator found them.

**H — Onboarding.** A real sample project, not a tour.

`buildSampleProject()` produces an ordinary `ProjectDocument` with a rounded card animated on
scale (two keys per axis), a title and a subtitle, `noto-sans`, deterministic ids and a fixed
timestamp. It is offered on the empty screen as "Open the sample project", opens in **one undo
entry**, and nothing in the UI knows it started as a sample — there is no sample mode and no locked
layer. `tests/unit/sample-project.test.ts` (7 tests) asserts it is byte-identical across builds,
has real keyframes rather than a static dressed as animation, and is editable through the same
commands a user edit goes through: move it, recolour it, retime a key, reword the text.

---

## 8. The functional score did not move, and that is the honest result

The scorecard's functional formula is in `docs/audit/ACCEPTANCE_SCORECARD.md` §1.1. Recomputed with
today's register:

| Term | Points | Before | After |
| --- | --- | --- | --- |
| Requirements implemented | 25 | 20.94 | 20.94 |
| Evidence grade | 25 | 16.73 | 16.73 |
| Reachability | 20 | 20.00 | 20.00 |
| Defect density | 15 | **0** (floored) | **0** (floored) |
| Silent-failure freedom | 15 | 15.00 | 15.00 |
| **Functional** | 100 | **72.7** | **72.7** |

**Defect density is `15 − 3 × (open High+)`, floored at 0.** With 13 open it was already `−24 → 0`.
Closing six defects changed the number by *nothing*, because the term stays at its floor until the
open High+ count reaches **5**. At 7 open it is still 0.

So: **the only way to move the functional score is to close defects, and its sensitivity at this
point is three points per defect.** At 5 open it becomes 15; all seven remaining would give
**87.67**, above the gate.

The seven remaining are `H-7` through `H-13`: audio analysis truncation at 120 s, per-asset rather
than per-clip analysis grids, no antialiasing anywhere in the renderer, no depth-aware 3-D
compositing, a second `GPUDevice` on the main thread, no production particle compute kernel, and GPU
vs CPU effect-coverage divergence. **Every one of them is a rendering or audio-engine defect outside
this brief**, and several are explicitly excluded by the standing constraints (no WebGL2/CPU-fallback
work, no renderer rewrite, no engine changes for presentation reasons). Closing them here would mean
violating those constraints to move a number, which is exactly the self-certification the brief
forbids.

**Visual: 94/100, pass.** Unchanged, and not re-scored here — the visual terms are rendered-output
verification, contrast, and evidence grade, none of which this stage's layout work alters.

---

## 9. Reproducing every measurement in this document

```bash
pnpm install && npx playwright install chromium        # once
npx tsc -p tsconfig.check.json --noEmit                # 0 errors
npx vitest run                                          # 66 files / 1373 tests
npx playwright test tests/e2e/layout-contracts.spec.ts  # 9 layout contracts
npx playwright test tests/e2e/number-field.spec.ts      # 5 scrub/undo/keyboard tests
npx playwright test tests/e2e/correction-evidence.spec.ts  # writes docs/evidence/correction-stage-2/
npx playwright test                                     # full suite
```

`correction-evidence.spec.ts` regenerates `docs/evidence/correction-stage-2/MEASUREMENTS.md` and
every screenshot in that directory. The numbers in §3 come from it, so they are not transcribed by
hand.

---

## 10. What is still wrong

Stated because a correction report that ends with "done" is not useful.

- **7 High defects open**, all in the rendering and audio engines (§8). Functional gate **FAIL**.
- **The 960–1280 px band is functional but tight.** The inspector and left dock both hold minimum
  sizes; the centre viewport narrows accordingly. It works and it clips nothing, but it is not a
  comfortable editing size and the design system says so.
- **Below 960 px is a constrained experience, not a small version of the product.** The drawers make
  the app usable at 900×700; they do not make it good. Desktop-first is the honest framing.
- **No density setting.** The 4 px grid and type scale are fixed. Considered and rejected as scope.
- **The node-graph and curve editors are now mutually exclusive in the bottom dock.** Attaching a
  graph reveals the node editor in that space. This is a deliberate trade — the alternative was two
  editors fighting for 372 px — but a user who wants both simultaneously cannot have both, and that
  is a limitation of the dock, not of the capability.

---

## 11. Closing state — the verification gate

This section is the one that was missing when the report was first written, and it is the one a
reader should check first.

### 11.1 The gate, run in full

| Gate | Command | Result |
|---|---|---|
| Typecheck | `tsc -p tsconfig.check.json --noEmit` | **clean** |
| Unit + integration | `npx vitest run` | **1 378 passed**, 67 files |
| Layer boundaries | `npm run lint:layers` | **pass** |
| Production build | `vite build` | **pass** (7.25 s) |
| Application e2e, part 1 | 11 spec files, `--workers=1` | **86 passed** |
| Application e2e, part 2 | 11 spec files, `--workers=1` | **61 passed** |
| **Total application e2e** | **22 spec files** | **147 passed, 0 failed** |
| GPU pixel + golden suite | `playwright.gpu.config.ts`, `--workers=1` | **64 passed** |

`npm run verify` runs the first four in sequence and exits 0. The e2e suite is split into two parts
because the sandbox has **2 GB of RAM**: a single-process run of all 147 tests OOM-kills the Vite
preview (`exit 137`, `[WebServer] Killed`), which presents as a wall of product failures and is not
one. `--workers=1` plus two parts is the only configuration in which the result means anything here.

### 11.2 What was found by running the gate, after the report was first written

Three real defects and one documentation error surfaced only when the whole suite ran together — all
of them invisible to `tsc`, to unit tests, and to reading the code:

1. **The bottom dock's defaults were arithmetically impossible.** `bottomHeight: 300` with
   `graphHeight: 260` needs `96 + 1 + 260 = 357 px`. CSS does not fail on that; it shrinks the last
   row, so the node-graph canvas rendered **173 px** tall and seven specs failed on a 200 px floor.
   The fix is a **372 px** dock with a **275 px** graph, and
   `tests/unit/workspace-layout-defaults.test.ts` now asserts the inequality and re-reads the real
   `grid-template-rows` from the stylesheet so the two cannot drift apart again.
2. **Four create paths the specs still used no longer existed** — `create-shape-rect`,
   `create-text-layer`, `create-3d-layer`, and the `Add a shape layer: rect` button. All four live in
   a *section's empty state*, and sections are now correctly gated on a selection, so none can create
   the first layer of its kind. Four spec files were moved to `Add layer` → menu. The specs had been
   passing because the old inspector rendered every panel unconditionally.
3. **The Stage 4 spec added a solid while its own comment said "a shape layer, not a solid"** — the
   comment was right and the code was wrong, which was concealed by the spec failing earlier in setup.
4. **The inspector's accessible name needed four attempts.** A duplicate `id` plus substring
   collisions on "Inspector scope" and "Resize inspector" made `getByLabel('Inspector')` match three
   elements. The dock is now one named `region`, and the two inner groups are named for what they do
   ("Editing target", "Selected properties"). Both failures are invisible to a human reader and to
   `tsc`; only the strict-mode locator found them.

### 11.3 Scorecard

| | Before Stage 2 | After Stage 2 |
|---|---|---|
| Functional | 70.7 | **72.67** |
| Visual | 84 | **94** |
| Open High defects | 13 | **7** (H-7…H-13, re-scoped to Stage 3) |

**The functional gate still fails, and the reason is now exact rather than vague.** The rubric's
defect-density term is non-linear: at 7 open High it floors to 0, at 4 it returns 3, and only at **0**
does it return the full 15 — at which point Functional is `20.94 + 16.73 + 20 + 15 + 15 = 87.66` and
the gate passes. There is no other term between here and a pass. **Correction Stage 3 is the only
remaining blocker, and all seven of its items must land.**

### 11.4 Documents produced

| Document | What it is |
|---|---|
| `docs/design/MOTIONFORGE_DESIGN_SYSTEM.md` | The rules: type, space, colour, motion, and what is deliberately not tokenised |
| `docs/design/WORKSPACE_INFORMATION_ARCHITECTURE.md` | Region model, scoping rule, what each dock is for |
| `docs/evidence/correction-stage-2/` | 14 screenshots + `README.md` + `MEASUREMENTS.md` |
| `docs/audit/CORRECTION_STAGE_2_REPORT.md` | This document |
| `docs/audit/REMAINING_DEFECTS_AFTER_STAGE_2.md` | Every remaining bug with its fix, grouped by severity and sequenced |
| `docs/audit/REQUIREMENTS_COMPLIANCE_AFTER_STAGE_2.md` | 80 scored requirements + 15 owner instructions, scored separately |
| `docs/audit/CORRECTION_STAGE_3_RENDERING_PROMPT.md` | The work order for the seven remaining High defects |

### 11.5 The sentence this stage earns

> Every defect the brief named as critical is closed and measured closed. The interface no longer
> shows a control that does nothing, a panel with nothing in it, or a number that disagrees with the
> number beside it. The functional gate still fails, for a reason that is now seven named rendering
> defects with a work order attached rather than a backlog of unknown size.
