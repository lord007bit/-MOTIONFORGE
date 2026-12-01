# R3 results: core editor and composition workflow

Stage R3 of `MotionForge - Audit and Renovation Plan.md` (§8). Completed 2026-11-30 and **signed off
by the owner**. R1 and R2 are signed off.

**Decisions at sign-off:** per-composition audio is acceptable for now only because it is scheduled,
so it is now plan GAP-10 / task R7.7. The J1 export-position step and the J7 journey move to R8.5
(full regression).

**Base:** branch `arena/97d7295c-motionforge` at `213ca28` (R2 complete).

**Environment** (same as R1/R2):
- Intel Xeon @ 2.60 GHz, 2 vCPU, shared sandbox;
- Node v20.20.2;
- Chromium 131 headless with a SwiftShader WebGPU adapter.

Two things differ from R2:
- **Local browser.** From R3.1 on, the sandbox's Chromium 131 renderer died on JIT-compiled code
  (it ran with `--jitless`, which disables the WebAssembly the app needs), at R2's commit too, so
  the host was the cause, not the code. Until late in R3 every UI change was checked only by the
  CI browser job (`[ci browser]`). Chromium 147 runs on this host. The final local e2e run and the
  screenshots used it; CI uses Playwright's pinned Chromium.
- **No hardware-GPU numbers are claimed, and R3 has no profiling pass.** The plan sets no
  performance criterion for R3.

## Sub-stages

| Step | Commit(s) | CI | What |
|---|---|---|---|
| R3.1 | `064b16a` | 46573277808 ✓ | Layer actions extracted from `App.tsx` into `commands/layerCommands.ts` as pure functions of `(doc, compositionId, …)`. Active-composition state (`activeCompositionId`, `compositionTrail`) in the coordination reducer |
| R3.2 | `7da6077`, `2fb94f6` | 46581110647 ✓ | Layer operations: delete, duplicate, copy/paste, reorder (keys, menu, drag), inline rename, lock, show/hide, multi-select, context menu |
| R3.3 | `5a2ee18` (fixtures `542b81c`) | 46575971476 ✓ | Schema v5 (ADR-0015): solid `{ color, width, height }`, `inPoint`/`outPoint`, 2D `anchor`; v4→v5 migration |
| R3.4 | `0f394fc` | 46583875266 ✓ | Parenting: Parent control, Group/Ungroup, reparent in place (ADR-0016); BUG-21, BUG-22 |
| R3.5 | `9ab0b76`, `7d76a2f`, `72ea86d` | 46600574170 ✓ (with R3.6–R3.7) | Composition management: create, rename, duplicate, delete, settings (size, rational fps, duration, background), tabs; BUG-20 |
| R3.6 | `ad3873b`, `7d76a2f`, `72ea86d` | 46600574170 ✓ | Precomps: precompose, place as a layer, enter (double-click, Mod+Enter, menu, Inspector), breadcrumb, cycle guard; BUG-12, BUG-23, BUG-24 |
| R3.7 | `2d23413` | 46600574170 ✓ | The export panel picks the composition |
| Tests, plan | `33e36e7` | 46592658603 ✗: 5 e2e failed (213 passed); verify and GPU passed | Composition e2e, J2 precomp, R3 capture spec, plan status |
| CI fixes | `57bc482` | 46595845714 ✗: J2 failed and exposed BUG-25 (217 passed) | F2 and arrows on a composition tab no longer reach global shortcuts (F2 also opened "Rename project…"); one row per Vec2Field axis; selectors by role |
| BUG-25, UX, screenshots | `4ceec2e` | **46600574170 ✓** (verify; E2E 218 passed, 19 skipped, 0 failed; GPU 92 passed) | Sequence exports can be saved; Layers panel and Inspector layout fixes; `r3-ux` captures |

Every R3.5–R3.7 commit was pushed before the first browser run, so they share these CI runs. The
first two browser runs failed, and every failure is accounted for: four were test selectors and
expectations; two were product defects (the F2 conflict, BUG-25). The defect table lists both.

## Every R3 defect, with its test

"Mutation" is the result of putting the defect back with the fix in place: the named test must
fail.

| ID | What was wrong | Fix | Test | With fix | Mutation |
|---|---|---|---|---|---|
| BUG-11 | Solids were a fixed 100×100 coloured by layer index, so reordering recoloured them | v5 solid content. The migration bakes the colour each solid was drawn with, at its stored index, in the project's input space (D9 = A) | `unit/schema-v5`; `unit/schema-fixtures` | 11/11; 8/8 | wrong bake index → 6 failed; input space ignored → 1 failed; evaluator ignoring `solid.color` → 1 failed |
| BUG-12 | Precomp time mapping went through float fps and rounded to the *nearest* child frame: drift at 29.97, and a 30 fps precomp in 60 fps showed frame 1 half a frame early | `mapFrame` uses an exact rational floor, `⌊f·pd·cn / (pn·cd)⌋`, with `floorDiv` exact where the float quotient is not | `unit/precomp-engine` (BigInt ground truth for 29.97 in 30, 60 and 24); `unit/composition-commands` (precompose at 29.97); e2e J2 | 11/11; 19/19; pass | old float/round → 3 failed; float floor → 1 failed (the 29.97 ground truth); same-index mapping → e2e J2 failed (host frames 0 and 1 differ) |
| BUG-20 | The audio demos sized solids through `scale` (36 000 px "360 px" squares) and set a `fill` solids never read | demos set `solid` content with their own size and colour, a centre anchor, and `scale` as a multiplier around 1 | `unit/audio-demos` | 6/6 | (look checked in the demos test) |
| BUG-21 | A group's opacity was applied twice (a 50 % group drew at 25 %) | children carry their own opacity; inheritance happens once, by nesting | `unit/group-opacity` (document → evaluator → reference renderer) | 3/3 | failed before the fix (138 vs 188) |
| BUG-22 | A new solid's undo entry said "Add Untitled Project" | uses the layer name | `unit/layer-commands` | 40/40 | failed before the fix |
| BUG-23 *(new, High)* | A `composition-ref` layer's placement was ignored: precomps drew at the host origin, unscaled, and unclipped | placement folded into the nested nodes; an intersect mask clips to the composition's rectangle | `unit/precomp-engine`; e2e J2 | 11/11; pass | no placement fold → 4 failed; no bounds clip → 1 failed |
| F2 on a composition tab *(new, found by CI)* | F2 started the inline rename and also bubbled to the global shortcut, so "Rename project…" opened and closed the editor | the tab key handler stops propagation for the keys it handles (F2, arrows, Home, End) | `unit/composition-bar`; e2e `r3-compositions` | 14/14; pass | handler without `stopPropagation` → unit test failed |
| BUG-24 *(new)* | The reference renderer applied container masks in identity space; the GPU used the container's transform | container transform passed to `applyMasks` | `unit/precomp-engine` | 11/11 | identity again → 3 failed |
| BUG-25 *(new, High)* | A finished **image sequence** could never be saved. The queue offered Save only for single-file jobs, so a sequence finished "Done" with no way to get its frames out. Present since the first commit | "Save" for one file, "Save N files" for a sequence | `unit/export-panel`; e2e J2 (saves and decodes the 12 frames) | 5/5; pass | old condition → unit test failed; J2 timed out waiting for the button (how it was found) |
| R3.7 *(found in passing)* | The export panel's "Composition" row showed the **project** name | shows and exports the chosen composition | `unit/export-panel` | 5/5 | enqueue ignoring the choice → 1 failed; not following the editor → 1 failed |

BUG-23 and BUG-24 were invisible before R3: nothing in the UI could create a precomp (GAP-03).
BUG-25 was invisible because no test had ever saved a sequence. All three are recorded in plan §3.1. In the plan, GAP-01 and GAP-03 are marked fixed; GAP-02 is marked
fixed in the schema and evaluator, with trim editing moved to R4 (below).

## Migration report (schema v4 → v5)

ADR-0015 covers the full design. In short:

- **Version bump:** one bump, v4 → v5. v1–v3 documents chain through the existing migrations.
- **Solids:** every solid gets `solid: { color, width: 100, height: 100 }`. The colour is the index
  hue it was drawn with, stored in the project's input space, so decoding it gives the same bits as
  before.
  - New solids get the same index colour, so creating a solid looks the same as before.
  - Since R3.5, the Inspector edits the colour (hex or picker) and the size.
- **In/out points:** `inPoint`/`outPoint` are optional whole frames, `[in, out)`. Outside its
  range a layer is not resolved, not simulated and not drawn, and a group takes its children with
  it. A particle simulation starts at the layer's in point.
- **Anchor:** `anchor` is optional. The transform is `T(pos) R S T(−anchor)` at every link of the
  parent chain. An absent or zero anchor gives the same result as v4, bit for bit. Setting it back
  to (0, 0) in the Inspector removes the field.
- **Evidence:** the v1, v2, v3 and v4 fixture projects (`tests/fixtures/schema/`) migrate to v5. At
  frames 0 and 29 they render **byte-identically** to the golden frames the v4 evaluator produced
  before the change. The goldens were captured in `542b81c`, ahead of the schema change. Test:
  `unit/schema-fixtures`.
- **User-visible change:** a saved group with opacity below 100 % now renders brighter, as
  intended (BUG-21). The document is unchanged; only the double application is gone.

## Acceptance criteria

| Criterion | Result |
|---|---|
| Every layer operation is one undo entry, survives save/reload, and is reachable by mouse and keyboard | **Met.** Layer operations: `r3-layer-ops.spec`, `r3-parenting.spec`, plus unit tests per command. Composition operations: `r3-compositions.spec` checks the undo label of create, rename, duplicate, delete, settings and place; one undo restores a deleted composition with its layers; settings survive a reload. Keyboard paths: tabs ←/→/Home/End, F2 rename, Ctrl/⌘+K settings, Mod+Enter to enter a precomp, Shift+F10/menu key for the layer context menu |
| v1–v4 fixtures migrate to v5 and render pixel-identically to their golden frames | **Met** (byte-identical; migration report above) |
| A layer with in/out points is absent outside its range in preview and export | **Met** in the evaluator, which preview and export share: `unit/schema-v5`. There is no UI to edit in/out yet (R4) |
| Precompose, animate inside, nest, export the outer composition with correct timing, including 29.97 | **Met.** e2e J2 builds this through the UI: a red solid is precomposed (context menu) and entered (Mod+Enter); its X is keyed 40 → 140 over frames 0–10; the precomp is set to 29.97 inside a 30 fps host; the editor leaves through the breadcrumb; the outer composition is exported as a 12-frame PNG sequence. Each decoded frame puts the solid where precomp frame ⌊0.999·k⌋ puts it, and host frames 0 and 1 are identical; a same-index mapping makes J2 fail (tried). The 12 frames go through the queue's "Save 12 files", which is how BUG-25 was found. Unit: `precomp-engine` (BigInt ground truth to frame 107 892), `composition-commands` |
| Reparenting preserves world transform; cycles are rejected with a message | **Met** (R3.4: `unit/parent-commands` 21/21, 11/11 mutants caught; `r3-parenting.spec`) |
| Testing: unit (commands, migration, rational mapping); e2e J2 with precomp; e2e for layer operations and composition management; golden frames for migrated fixtures | **Met.** New e2e specs: `r3-layer-ops`, `r3-parenting`, `r3-compositions`; J2 precomp test |
| UX track: Layers panel context menu, inline rename, drag reorder with an insertion line, lock/visibility, multi-select; composition tabs, breadcrumb, settings dialog; Inspector anchor and solid colour/size on `@mf/ui` with new `ColorField` and `Vec2Field` | **Met** (UX changes below) |

## Verification

| Check | Result |
|---|---|
| Typecheck (`tsc -p tsconfig.check.json`) | clean |
| `lint:layers` | 0 violations (282 modules, 552 dependencies) |
| Unit and integration (Node 20.20.2) | **1785/1785** (117 files). R2 ended at 1622 (107 files) |
| E2E (CI, Chromium, SwiftShader) | **218 passed, 19 skipped, 0 failed** (run 46600574170, `4ceec2e`). The skips are capture specs and the `test.fixme`s listed below. R2 ended at 199 passed |
| GPU suite (CI) | **92/92** |
| E2E (local, Chromium 147) | 207 passed, 4 failed, all host-specific: no Playwright ffmpeg for the video-recording spec, and 3 timeouts on the slower host (GPU-unavailable notice, two persistence tests). All 4 pass in CI on the same code |
| Build; scorecards `--check`; `check-links` | pass; pass; 0 broken |
| Verify job (CI) | pass (46600574170) |

**New and extended tests in R3:**
- unit: `layer-commands` (40), `layers-panel` (21), `schema-v5` (11), `schema-fixtures` (8),
  `parent-commands` (21), `group-opacity` (3), `inspector-parent` (7), `audio-demos` (6),
  `precomp-engine` (11), `composition-commands` (19), `composition-bar` (14), `export-panel` (5);
- e2e: `r3-layer-ops`, `r3-parenting`, `r3-compositions` (4), J2 precomp (1), `ux-r3` capture (8).

## UX changes

- **Composition bar** (above the viewport):
  - tabs follow the WAI-ARIA tab pattern, with one tab stop. ←/→ wrap, and Home/End jump to the
    ends; each opens the composition;
  - F2 or double-click renames inline: Enter commits, Escape cancels, and focus returns to the tab;
  - New, Settings, Duplicate and Delete act on the open composition. Create and Duplicate open the
    new one; deleting the open composition opens its neighbour;
  - "Place as a layer" adds another composition as a centred layer. A composition that already
    contains this one is listed but disabled, reading "Name (contains this one)";
  - inside a precomp, a breadcrumb ("Composition path") shows the route, and each step goes back.
- **Composition settings dialog** (Ctrl/⌘+K, the bar, or the Inspector's Composition section):
  - width, height, duration in frames and background;
  - frame rate as an exact ratio, with presets 23.976, 24, 25, 29.97, 30, 50, 59.94 and 60.
    29.97 is stored as 30000/1001; any other ratio can be typed;
  - invalid values are refused on their own field (`aria-invalid` plus a message), and nothing is
    applied;
  - a precomp shown at 1:1 follows a size change.
- **Refusals are notices that name the reason**, for example "“Composition 1” is used by 1 layer in
  “Composition 2”. Delete that layer first." or "A project needs at least one composition…".
- **Precompose:**
  - from the layer context menu ("Precompose layer" / "Precompose N layers") or the Edit command;
  - the picture does not change. The new composition takes the host's size, rate and duration, and
    the layers keep their ids, animation and in/out points;
  - layers taken from different groups are unparented in place first. If that can only be
    approximated, an info notice says so.
- **Entering a precomp:** double-click it in the viewport, choose "Open composition" in the layer
  menu, press Mod+Enter on its row, or use the Inspector's "Open “Name”" button.
- **Inspector:**
  - solids get Size (`Vec2Field`) and Colour (`ColorField`: hex field and picker);
  - every 2D layer gets Anchor;
  - the colour picker commits once per change, not on every move. Hex commits on Enter or blur,
    Escape reverts, and malformed input shows an inline alert;
  - colours are shown in the project's input space (ADR-0003): a linear project converts through
    sRGB for the hex value.
- **Export:**
  - a "Composition" picker defaults to the composition being edited (marked "(editing)") and follows
    it when the editor changes composition;
  - the summary line and the size options describe the chosen composition;
  - a job names its composition by id, so it never falls back to another one:
    - a composition missing at enqueue time is refused with a sentence;
    - one deleted while its job waits in the queue makes that job fail in the queue report (the
      frame source has no frames).
- **Layers panel (R3.2/R3.4):** context menu, inline rename, drag reorder with an insertion line,
  lock and visibility toggles, multi-select, group depth indentation.
- **Fixes found by the R3 captures:**
  - in the docked Layers panel (about 240 px), R3.2's toggles had left the name about 6 px, so
    every layer read "S." Below 320 px the kind label is now visually hidden (the coloured kind
    glyph already says it; screen readers keep the cell), and names show in full;
  - the Inspector's Size, Colour and Anchor fields are indented like the transform rows. Each
    axis gets its own row, so labels like "Anchor X" are never clipped (`inspector-layout.spec`
    measures every number label);
  - F2 and the arrow keys on a composition tab no longer reach the global shortcuts. F2 had also
    opened "Rename project…", whose dialog closed the inline editor;
  - the "New composition" glyph was a full-width "＋" that the UI font lacks, so it drew as a gap.

### Screenshots

Captured with
`MF_CAPTURE_EVIDENCE=1 corepack pnpm exec playwright test --config playwright.config.ts ux-r3.spec.ts`
(1600×1000, Chromium 147, SwiftShader WebGPU). Each shot first asserts the state it is named
after. Everything is in [`docs/evidence/renovation/r3-ux/`](../evidence/renovation/r3-ux/). The
spec also runs in CI, writing to the untracked `test-results/`.

| State | File |
|---|---|
| Inside a precomp: breadcrumb "Composition 1 › Precomp 2", composition tabs, the actions and the place control; Layers panel names in full (dark and light) | `r3-dark-composition-bar-breadcrumb.jpg`, `r3-light-composition-bar-breadcrumb.jpg` |
| Layer context menu on a two-layer selection, offering "Precompose 2 layers" | `r3-layers-context-menu-precompose.jpg` |
| Composition settings at 29.97 fps, stored as 30000/1001, with duration and background | `r3-composition-settings-2997.jpg` |
| Inspector for a solid: Size, Colour (swatch and hex) and Anchor, aligned with the transform rows | `r3-inspector-solid-fields.jpg` |
| Deleting a precomp another composition uses: refused, with the reason | `r3-delete-refused.jpg` |
| Export panel inside a precomp: the composition picker on "Precomp 2 (editing)" and its summary | `r3-export-composition-picker.jpg` |

The R1/R2 panel grid (`ux-baseline.spec.ts`) was not recaptured. R3 changes the centre column
(the composition bar) and the Layers and Inspector panels; all of them appear above.

## Known gaps and limits (not R3 defects)

- **Audio is per project, timed against the first composition** (GAP-10, scheduled as R7.7). Exporting another composition still mixes the project's audio clips, using that export's
  frame rate and frame count. The code says so where it decides (`store.ts` `rebuildGrids`,
  `AudioPanel.tsx`).
- **In/out points have no editor yet.** The Layers panel shows a layer's duration. Trimming is
  timeline work and belongs to R4 (plan GAP-02 updated).
- **Comp-ref layer time offset/stretch** is not in the schema; a precomp starts with its host.
  The layer start offset comes with R4.4 ("move layers in time").
- **`App.tsx` is 1975 lines.** R3.1 took it from 2021 to 1663; the composition handlers added the
  rest back. The document logic lives in pure modules (`compositionCommands.ts`,
  `layerCommands.ts`, `parentCommands.ts`); what remains is wiring. Further extraction (ARCH-02)
  continues incrementally.
- **J1's "every layer kind exported where the handles put it" stays `test.fixme`.** The R1
  scaffolding tagged it "R3", but it is not in R3's task list or acceptance criteria. Moved to
  R8.5 at sign-off. J7 (crash recovery and two-tab guard) was also tagged "R3" and moved with it.
- **J2's colour keys and single-ZIP sequence export remain `test.fixme`** (GAP-05 → R4, GAP-09 →
  R7). The precomp part of J2 is real.
- **Still exports always render frame 0**, whatever the playhead. This predates R3; it is now
  part of R7.5 (export range).
- **An image sequence saves as N files**, not one ZIP (GAP-09, R7). The browser may ask once to
  allow multiple downloads.
