# R5 results: compositor and VFX

Stage R5 of `MotionForge - Audit and Renovation Plan.md` (§8). Completed 2026-12-01 and awaiting
the owner's sign-off. R1–R4 are signed off.

**Base:** branch `arena/97d7295c-motionforge` at `e49110a` (R4 signed off; PR #3 merged).

**Environment** (same as R4):
- Intel Xeon @ 2.60 GHz, 2 vCPU, shared sandbox;
- Node v20.20.2;
- local browser: Chromium 147 headless with a SwiftShader (software) WebGPU adapter. CI and the
  profiling harness use Playwright's pinned Chromium.

No hardware-GPU numbers are claimed.

## Sub-stages

| Task | What shipped | Commit |
|---|---|---|
| Parity first | Effect parity at partial effect opacity, which exposed four GPU defects. BUG-13 (32-bit signature collisions), BUG-32, BUG-33 and BUG-34 fixed. | `37acd67` |
| R5.7 | `Stage4Panel` → `EffectsPanel`, `stage4Commands` → `effectCommands`: a pure move, history kept | `5c25ea9` |
| Parity | BUG-35 (one shared GPU storage buffer), BUG-36 (mask `add` semantics; spec §3.1 amended) | `4ebc769`, `41f7944` |
| R5.1 | **Graph time:** a `value.time` node (frames or seconds, speed, offset). Graph parameters animate as tracks on the host layer, `graph.<node>.<param>`: scalar tracks for numbers, typed colour tracks for colours (ADR-0018). Preview and export render graphs per frame through one CPU renderer, cached by plan signature. | `c499e58` |
| — | BUG-37: solids and containers signed too little, so a paused frame went stale | `cd66e5d` |
| R5.3, R5.4 | **Schema v7** (ADR-0020). **Track mattes:** alpha, alpha inverted, luma, luma inverted. **Effects:** glow, gradient ramp (linear and radial), fill, tint, each with a GPU pass, `render-ref` code, parity cases and UI. Effect presets. Commands keep matte references valid. | `7a3710b` |
| R5.1 UI | Stopwatches on graph-node parameters, keyed from the node inspector; graph layers hit-testable on the canvas | `86fe8a7` |
| R5.5 | **View on canvas:** the selected node's output shown in the viewport, for preview only. BUG-38 (effects unreachable on text and particles). | final R5 commit |
| R5.2 | `input.layer` keeps its explicit, named skip: ADR-0019 | final R5 commit |
| R5.6 | GPU graph path **not justified**: ADR-0021, with harness data | final R5 commit |
| UX track | Keyboard walkthrough, axe and screenshot evidence; BUG-39 (target size); matte tag spacing; inset effects section | final R5 commit |

### Design notes

**Graph parameters live on the host layer** (ADR-0018). A graph is per layer, so its animated
values are ordinary layer tracks at `graph.<nodeId>.<param>`. That is meant to give them the
timeline, the graph editor, easing, copy and paste, and undo with no new machinery. Until the
post-sign-off audit they did not get all of it, because the paths were not registry properties
(BUG-40, see *Post-sign-off audit* below). Option parameters (enums)
are not animatable. A track whose node is deleted stays inert and harmless.

**One graph path for preview and export.** `createGraphFrameRenderer` is the only route from a
graph to pixels. The evaluator asks it for the layer's graph at the layer's local frame, so time
remapping and precomp offsets apply to graphs as to any layer. Because preview and export share
it, the acceptance criterion "identical per-frame preview and export" holds by construction. The
J3 e2e and `unit/graph-time` check it.

**Track mattes** (spec §3.2):
- A layer is shown through another layer: `layer.matte = {layerId, mode}`.
- The matte source is rendered regardless of its own visibility. Hiding it is the usual workflow,
  and the row's "matte" tag says so. A source's own matte is ignored, which rules out chains and
  cycles.
- Luma is Rec.709 on premultiplied linear colour.
- The matte is applied after masks and effects, to all four channels.
- Validation requires the same composition and not the layer itself.
- Deleting or ungrouping the source drops the matte. Paste remaps it. Precompose refuses to split
  a layer from its matte.

**New effects** (spec §5.5, §5.6):
- Colours are stored in sRGB, as in the colour picker, and decoded at evaluation.
- Glow is a bright-pass, a separable blur and an additive combine. It needs no new pass type.
- The ramp, fill and tint are single effect-shader modes.
- Every effect honours its own opacity (the BUG-33 fix).

## Every R5 defect, with its test

Each fix has a test that fails without it, and a mutation check.

| Bug | What was wrong | Test | Mutants |
|---|---|---|---|
| BUG-13 | The 32-bit frame signature could collide: a birthday search found two different frames with the same signature, and the preview would skip the second | `unit/frame-signature` (64-bit, collision pair) | 18/18 (one set for BUG-13, 32–34) |
| BUG-32 | Text and particle layers were signed `unknown:<kind>:<id>`, so editing them on a paused frame left a stale preview | `unit/frame-signature` | 18/18 (one set for BUG-13, 32–34) |
| BUG-33 | GPU effect shaders ignored effect opacity | GPU parity at 50 % effect opacity, every effect | 18/18 (one set for BUG-13, 32–34) |
| BUG-34 | GPU directional blur sampled from the pixel centre with WGSL `round` | GPU parity, directional blur on exact half-pixel offsets | 18/18 (one set for BUG-13, 32–34) |
| BUG-35 | Every storage-uploading pass shared one buffer at offset 0 in one submit, so all of them read the last pass's data: two blurs were 209/255 off | GPU parity "storage:" cases | 9/9 (one set for BUG-35, 36) |
| BUG-36 | A lone `add` mask clipped on the GPU but not in the reference; a second `add` intersected | `unit/mask-modes`, GPU parity "mask:" cases | 9/9 (one set for BUG-35, 36) |
| BUG-37 | Solids ignored masks, effects and blend in their signature, and groups and precomps signed only their child count | `unit/frame-signature`: 6 tests, 5 fail without the fix | 5/5 |
| BUG-38 | Text and particle layers could not reach the *Effects and masks* section, though the renderer supports them | `unit/inspector-availability`, J5 (text layer) | 2/2 |
| BUG-39 | Effect-stack buttons were 18 px and the inspector selects about 20 px: axe `target-size` (WCAG 2.2 SC 2.5.8) | `e2e/ux-r5` axe scan, both themes | 2/2 |
| BUG-40 | Graph-parameter tracks were not registry properties: colour keys could not be moved, eased or deleted, moving the layer left them behind, paste skipped them, and rows showed the raw path *(post-sign-off audit)* | `unit/graph-param-registry`: 8 tests, 3 fail without the fix | 9/9 |
| BUG-41 | Effect and particle sliders were 3 px tall: axe `target-size` failed once an effect body was open *(post-sign-off audit)* | `e2e/ux-r5` axe scan, new `effect-body-presets` state | 1/1 |

## Migration report (schema v6 → v7)

- v7 adds only optional fields: `Layer.matte` and `Effect.secondaryColor`. The 6 → 7 step changes
  the version number and nothing else. `unit/schema-fixtures` asserts that each migrated document
  equals the original apart from `schemaVersion`.
- The new `v6-project.json` fixture covers a graph layer with a gradient through a tint. Its golden
  frames were rendered with the R4 code (`e49110a`) before any R5 change, and v7 renders them byte
  for byte.
- Every prior version (v1–v6) still opens, migrates, validates and round-trips.
- R6's 3D work is planned as v8 (ADR-0020, plan §6.4).

## Acceptance criteria

| Criterion | Status | Evidence |
|---|---|---|
| An animated graph param gives identical per-frame preview and export (J3 extended) | **Met** | J3: a keyed graph colour reads (0, 255, 0), (188, 188, 0), (255, 0, 0) at frames 0 / 5 / 10, the same in preview and the exported PNGs. `unit/graph-time`: byte-identical preview and export frames for an animated colour and a time ramp. |
| Every matte mode passes GPU↔`render-ref` parity and is reachable from the UI | **Met** | Parity: alpha and luma exact (delta 0); alpha inverted, luma inverted and a blurred luma source at delta 1 (declared float floor). UI: the inspector's Track matte section and the layer row's context menu and badge (`e2e/r5-effects`, `e2e/ux-r5`, `unit/layers-panel`). |
| Each new effect has parity, golden and UI e2e coverage | **Met** | See the table below |
| Any GPU change has a before/after harness report, otherwise an ADR | **Met** | No GPU graph path was built: ADR-0021. The R5 compositor passes (mattes, new effects) are measured in PROFILING.md § R5 check (scene g; no regression in scenes a–f). |

| Effect | GPU parity (max delta) | Golden | UI e2e |
|---|---|---|---|
| Glow | 1 (declared floor), also at 50 % and with a soft edge | `golden/compositor-r5` `r5-effects` | `e2e/r5-effects` (glow 60–160), Neon preset in `e2e/ux-r5` |
| Gradient ramp | 1 linear, 1 radial at 60 % | `r5-effects` | `e2e/r5-effects` (ramp 177 / 188) |
| Fill | 0 exact, 1 with a soft edge | `r5-effects` | `e2e/r5-effects` (≈ 188, 0, 188), J5 |
| Tint | 0 exact, 1 after a glow at 80 % | `r5-effects` | `e2e/r5-effects` ((0, 105, 0) ± 4) |
| Track mattes (4 modes) | 0 / 0 / 1 / 1 | `r5-mattes` | `e2e/r5-effects`, `e2e/ux-r5` |

**Testing requirements:**
- **unit:** `graph-time`, `graph-param-ui` (including View on canvas), `r5-effects-mattes`,
  `track-matte-doc`, `inspector-availability`, `layers-panel` (matte badge and menu),
  `schema-fixtures`, `frame-signature`, `mask-modes`;
- **GPU parity:** `gpu/reference-comparison`, 55 cases;
- **goldens:** `golden/compositor-r5` (effects at frames 0 and 29, mattes);
- **e2e:** J3 extended (animated graph parameter, preview = export; View on canvas leaves the
  output unchanged), J5 extended (effects and masks on a text layer), `r5-effects`, `ux-r5`.

## Verification

Final local run, on the final R5 code:

| Check | Result |
|---|---|
| `tsc -p tsconfig.check.json` | clean |
| `lint:layers` (dependency-cruiser) | no violations (298 modules) |
| `vitest run` | **136 files, 2037 tests passed** |
| `vite build` | built |
| Stage-3 / Stage-12 scorecard `--check` | rc 0 / rc 0 |
| `check-links` | 0 broken links |

**Full Playwright suite** on the final code: 268 tests; 232 passed, 30 skipped, 6 failed.
- Four failures are the known local-only ones: `gpu-unavailable`, `remediation-recording` and the
  two `persistence` stage-5 image tests. These depend on GPU-adapter and timing behaviour of this
  host and pass in CI.
- **`node-graph` "edits a parameter"** was a locator collision caused by R5.1: `getByLabel('Gamma')`
  also matched the new "Animate Gamma" stopwatch. The fix is `exact: true`, and the spec passes.
- **J5's WebM decode read an empty canvas.** The export was correct: all 30 PNG frames and the
  WebM itself (decoded at six timestamps) show the matted text, at 2,331 green pixels in the
  left half.
  - The test drew the `<video>` as soon as `seeked` fired. Headless Chromium can fire that before
    the frame is ready to draw.
  - The decode now waits for the frame to be presented (`requestVideoFrameCallback`, bounded), and
    asserts that a frame was drawn (opaque background), so "no frame" can no longer pass or fail
    as "no green". J3's WebM decode had the same pattern and got the same fix.
  - J5 then passed 3 runs in a row; J3, including the R5.5 test, passed 4/4.
- `ux-r5` (walkthrough, axe, screenshots), `r5-effects` (5/5) and `inspector-layout` pass.

**Mutation checks** (every bug fix and new rule):

| Area | Result |
|---|---|
| BUG-13, BUG-32–34 (signature, GPU effect mix, directional blur) | 18/18, re-run on the final code (two mutants re-anchored to the current code: the colour shader now names its mix `t`, and glow added a second blur site) |
| BUG-35, BUG-36 (storage, masks) | 9/9 on the final code, including the directional-blur `round` mutant the first half-pixel case could not kill |
| BUG-37 | 5/5 |
| R5.3 / R5.4 (mattes, effects, commands, evaluator, bridge) | 32/32 |
| R5.1 UI (stopwatch, graph-param commands) | 11/11 |
| R5.1 time, R5.5 View on canvas, matte badge | 18/18 |
| BUG-38 | 2/2 |
| BUG-39 (CSS) | 2/2 |
| BUG-40 (graph params as registry properties, post-sign-off audit) | 9/9 |
| Per-effect presets (post-sign-off audit) | 9/9, plus the select-reset mutant against the button group |
| BUG-41 (slider target size, post-sign-off audit) | 1/1 |

**CI** on the final R5 code (`c6b22fc`, `[ci browser]`), run
[46723096609](https://github.com/lord007bit/-MOTIONFORGE/actions/runs/46723096609): **green**.
- Typecheck, unit, layers, build, scorecards and links: passed.
- E2E suite: 247 passed, 21 skipped, 0 failed. This includes `ux-r5`, `r5-effects`, J3 and J5.
- GPU suite (SwiftShader), including the reference comparison: passed.
- Attempt 1 had one GPU-suite timeout. `p5-throughput` stalled inside a single `page.evaluate` for
  its full 10 minutes, with no assertion failure. It takes 19.5 s on `37acd67`, 22 s locally on
  the final code (every phase healthy, no per-frame resource growth) and 20.4 s on attempt 2.
  The fixture uses none of the R5 passes, and the R5 executor changes add no asynchronous waits.
  The stall is recorded as a CI-runner stall, not an R5 defect. If it recurs, R8's QA stage should
  give the fixture per-phase timeouts so a stall names its phase.
- Earlier R5 commits were green in CI: `37acd67` and `c499e58` with the browser job, and
  `cd66e5d`, `7a3710b` and `86fe8a7` with the base job.

## Performance (plan §4.2 and R5.6)

Full report: [PROFILING.md § R5 check](PROFILING.md#r5-check-against-the-budgets). The R4 sign-off
commit and R5 were measured one after the other on the same machine.

| Scene | Scrub step median / p95, R4 | R5 |
|---|---|---|
| (a) solids and shapes | 111 / 135 ms | 110 / 128 ms |
| (c) still graph | 117 / 126 ms | 114 / 129 ms |
| (d) particles | 72 / 143 ms | 78 / 137 ms |
| c2 animated graph (new) | — | 579 / 746 ms |
| g effects and matte (new) | — | 107 / 114 ms |

- **No regression:** every existing scene's median is within the noise band.
- **The 2D budgets hold:** scrub p95 ≤ 150 ms, evaluate and compile p95 ≤ 16 ms.
- **An animated graph re-executes every frame**, about 420 ms at 1280×720 on SwiftShader. This cost
  is new because graphs could not vary before R5.
- **R5.6:** the §4.2 gate needs a hardware adapter (condition a) that neither the sandbox nor CI
  has, so the GPU graph path is not justified (ADR-0021). A still graph costs 0.2 ms per step,
  thanks to the signature cache. ARCH-03's double evaluation is a cache hit.

## UX changes

UX-track items from the plan:
- **Effect stack:**
  - add from the catalogue or from a preset (Soft glow, Neon, Duotone, Sunset ramp, Soft shadow);
  - move earlier or later, enable or disable, remove;
  - expand an effect to edit its parameters;
  - apply a per-effect preset from the named button group in the expanded body (three looks per
    catalogue effect, for example Glow Soft / Tight / Bloom; added by the post-sign-off audit).

  Every control is a named button: focus stays on it after enable or disable, and expanded state
  is announced with `aria-expanded`. Targets, including the parameter sliders, are 24 px (BUG-39, BUG-41). The section is inset to match the
  inspector, where it was previously edge to edge with its count under the scrollbar.
- **Matte selection in the layer row:**
  - the context menu (right-click or Shift+F10) lists "Alpha / Luma (inverted) from “<layer
    above>”";
  - a badge (◐ A, L, Ai, Li) shows the mode, and Enter on the badge opens the matte menu;
  - the source layer's row carries a "matte" tag (now spaced from the name);
  - the inspector has a source and mode pair under *Track matte*.
- **Consistent node visuals:** graph parameters have the same stopwatch as layer properties, and
  *View on canvas* is a toggle button (`aria-pressed`, "◉ Viewing on canvas") in the node
  inspector, with a status line saying that saving and export are unchanged.
- **Empty and error states:**
  - an empty effect stack says how to add one;
  - a graph layer with a Layer Source node says why it renders nothing (ADR-0019);
  - *View on canvas* falls back to the output when the viewed node is deleted.
- **Keyboard-only walkthrough** (`e2e/ux-r5`, every step from the keyboard):
  1. Add Glow, then apply the Neon preset.
  2. Move Fill earlier.
  3. Disable and re-enable it; focus stays on the button.
  4. Expand Fill's parameters, then apply its *Neon cyan* preset with Enter (post-sign-off audit).
  5. Pick a matte source and mode with the arrow keys.
  6. Shift+F10 on a row, then "Luma inverted from…".
  7. Enter on the badge opens the menu; Escape closes it.
  8. In the graph, Tab to a node and animate its colour with the stopwatch.
  9. Toggle View on canvas with Space and Enter.
- **axe** (WCAG 2 A/AA, 2.1 AA, 2.2 AA): **0 violations** in both themes across the four R5
  states, after the BUG-39 and BUG-41 fixes (the fourth state, an open effect body with its
  presets, was added by the post-sign-off audit). The report is `axe-r5.json`.

### Screenshots

`docs/evidence/renovation/r5-ux/`, captured by `tests/e2e/ux-r5.spec.ts` with
`MF_CAPTURE_EVIDENCE=1`. Each state was captured at 1440, 1024 and 900 px wide, in dark and light,
which makes 24 images across the four states: `r5-<state>-<width>-<theme>.jpg`.

| State | What it shows |
|---|---|
| `effects-and-matte` | A solid with Fill, Glow and Gradient Ramp in the stack, a luma track matte from the layer above, the row badge and the source's "matte" tag |
| `layer-row-matte-menu` | The layer row's context menu with the four matte modes, the current one checked |
| `graph-stopwatch-view-on-canvas` | A graph node's colour keyed with the stopwatch, and View on canvas pressed |
| `effect-body-presets` | Fill's body open, with its per-effect presets (added by the post-sign-off audit) |

At 900 px the Layers panel and inspector are overlays. The capture opens them from the rail with
the keyboard, which is the same route the walkthrough uses.

## Known gaps and limits (not R5 defects)

| Limit | Where it is decided or scheduled |
|---|---|
| `input.layer` graphs render nothing (named, explained) | ADR-0019; revisit with a GPU graph path |
| Animated graphs re-execute on the CPU every frame (about 0.4 s at 720p on SwiftShader) | ADR-0021; revisit in R8 with a hardware adapter |
| Option (enum) graph parameters are not animatable | ADR-0018: a discrete choice has no interpolation |
| Per-composition audio; still export at frame 0; ZIP; J1 export step and J7 | R7.7, R7.5, R7, R8.5 (unchanged from R4) |
| The J5 MP4 variant is a `fixme` until MP4 export exists | R7 |

**Within R5's scope, by design:**
- View on canvas is for preview only: it is never saved and never affects export (J3 asserts the
  output is unchanged).
- A matte source's own matte is ignored, so there are no matte chains.

**For the owner's review:** the "additional effects" gate in §4.2 was not invoked. R5 shipped
exactly the plan's core set: glow, gradient ramp and fill/tint, with tint as fill's two-colour
partner.

## Post-sign-off audit (2026-12-02)

The owner approved R5 on condition that nothing in it had been skipped. Deferral to a later stage
was acceptable; anything not deferred and still incomplete had to be finished. The audit went
through every R5 task, the UX track, every `skip` and `fixme` in the test suites, and the claims
in this document, checking each one against the code.

**Deferred, and recorded where they are scheduled.** The J1 export step and J7 (R8.5); PNG ZIP,
MP4 graph parameters, the MP4 journey and the audio mix (R7, R7.7); J4 3D (GAP-08, R6);
crash and second-tab recovery (R8.5); the capture and perf tools, which are skipped by design
outside evidence runs. The goldens cover glow, ramp, fill, tint and all four matte modes.

**Not deferred and incomplete. Each is now done:**

| Item | What was missing | Fix | Test | Mutants |
|---|---|---|---|---|
| **BUG-40** (R5.1/R5.5) | `graph.<node>.<param>` paths were not registry properties. `typedTrackCommands` refused graph colour tracks, so their keys could not be moved, eased or deleted in the timeline. `moveLayers` left them behind. `pasteKeys` skipped graph keys. Rows showed the raw path. The registry's header still called graph parameters out of scope. | `commands/layerProperties.ts` resolves a layer's properties as the `@mf/anim` registry *plus* its graph's animatable parameters. Each one is grouped under its node, ranged from the node spec, colour space `linear` (ADR-0018), and reads the authored node value. Every typed-track, key, paste and layer-time command, the value-at-frame sampler, the node inspector (`graphParamCommands`) and the timeline label use that one lookup. `@mf/anim` still does not depend on `@mf/graph`. | `unit/graph-param-registry` (8 tests): specs and label; layer move carries colour and scalar keys; key move, ease and delete; paste; removing the last key leaves the graph alone; linear sampling in an sRGB project; a timeline row named "Solid Colour › Colour" whose key drags. 3 fail without the fix. | 9/9 |
| **Presets per effect** (UX track, plan: "Effect stack UI (reorder, enable/disable, presets per effect)") | R5 shipped presets for the whole stack only. | `EFFECT_PARAM_PRESETS`: two or three named looks for every catalogue effect (for example Glow Soft / Tight / Bloom, Tint Greyscale / Duotone / Sepia, Levels Crush blacks / Lift shadows / High contrast). They are offered as a named button group in each expanded effect body. Applying one is one undoable edit. It sets the parameters the preset names, returns the others to their defaults, resolves ramp points against the composition, and keeps the effect's id, position, mix and enabled state. Animated parameters key at the playhead like any edit. | `unit/effect-param-presets` (7 tests: every catalogue effect has at least two in-range presets, each applies and validates, semantics, UI); keyboard walkthrough step (Enter applies Fill's *Neon cyan*); axe state `effect-body-presets` | 9/9 |
| **BUG-41** (found by the new axe state) | `.slider` was 3 px tall, a WCAG 2.2 SC 2.5.8 target-size failure in every expanded effect body (and in the particle panel, which shares the class). No earlier axe state had an effect body open. | `.slider` is 24 px tall; the browser still draws a thin track. | `e2e/ux-r5` axe: 0 violations in 4 states × 2 themes (8 records; it failed with 4 violations before the fix) | 1/1 |

A first version of the per-effect presets used a `<select>` that reset to its placeholder after
every choice. In Chromium a closed select applies each ArrowDown at once, so keyboard users could
only reach the first preset. It was replaced by buttons before commit, and the walkthrough now
applies a preset that is not the first.
