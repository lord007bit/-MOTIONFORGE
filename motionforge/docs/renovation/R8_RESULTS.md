# R8 results: cohesion, accessibility, final testing and release readiness

Stage R8 of `MotionForge - Audit and Renovation Plan.md` (§8, "R8 — UI/UX cohesion, final testing,
performance validation and release readiness"). R1–R7 are signed off; R7's completion is in
[`R7_RESULTS.md`](R7_RESULTS.md).

**Base:** branch `arena/97d7295c-motionforge` at `4d7520d` (R7 completion, CI green).

**Environment** (same as R7):
- Intel Xeon @ 2.60 GHz, 2 vCPU, shared sandbox;
- Node v20.20.2;
- local browser: Chromium 147 headless with a SwiftShader (software) WebGPU adapter. CI uses
  Playwright's pinned Chromium.

**Pull requests.** R8.8, R8.3 and R8.5 merged with R7 in PR #6 (`4fa2743`); R8.2, R8.1, R8.4, R8.6, R8.7 and the UX track are PR #7.

**Status.** **R8 is complete**: R8.1–R8.8 and the UX track are done and recorded below, CI is
green on the final tree (see Verification), and no P0/P1 defect is open. The release candidate is
**1.0.0-rc.1**. Four items need the owner and block only the release tag: D10–D13 in plan §15
(the four SC 2.5.7 exceptions, a hardware-adapter measurement, a licence for MotionForge itself,
and the `v1.0.0-rc.1` tag).

## Sub-stages

| Task | What shipped |
|---|---|
| R8.8 | **glTF animation, skinning and morph targets** (rescoped from R6), schema **v11**, [ADR-0026](../adr/ADR-0026-r8-gltf-animation-and-skinning.md). Poses are computed on the CPU in float64 by our own code, as a pure function of `(model, clip, time)`. Clip time comes from the document: `(layerFrame − offsetFrames) × fpsDen × speed / fpsNum`, wrapped when looping and held at the ends otherwise. One clip per model object, with speed, offset and loop. Caps (128 joints, 16 morph targets) are refused with a sentence. The v10 fixture and its goldens were captured before any v11 change. GPU goldens of the animated rig at frames 0, 15 and 30 (SwiftShader): arm X 0.4672 / 0.4394 / 0.4253, flag Y 0.5975 / 0.5667 / 0.5375, tolerance 0.005; with no clip it hashes the same as at rest. **BUG-60** found and fixed. |
| R8.3 | **Font fallback**: a missing font is drawn in the bundled Noto Sans (OFL-1.1) and named in a note ("… It is drawn in Noto Sans until the font is available."). **BUG-58** and **BUG-59** found and fixed. |
| R8.5 | **Regression journeys J1–J8**: J1 and J7 completed (J7 is new: crash recovery and the two-tab guard); every fixed sleep in the e2e suites (62 sites) replaced by a condition. `tools/check-test-timers.mjs` runs in CI and refuses a new one; 19 `observeFor` calls remain, each with its reason. |
| R8.2 | **Accessibility closure**: WCAG 2.2 AA reviewed criterion by criterion with measured tests (checklist below). Reflow at 320 px for every control; keyboard alternatives for the 3D and 2D views; scrollable dialogs reachable from the keyboard; 24 px targets. **BUG-61 to BUG-66** found and fixed. |
| R8.1 | **Cohesion**: every numeric field that edits the document is `@mf/ui`'s `NumberField`, and an effect slider drag is one undo entry (**BUG-67**). One type scale, one focus colour, one glyph per action, light and dark measured alike. |
| R8.4 | **Performance validation**: [`PERFORMANCE_REPORT.md`](PERFORMANCE_REPORT.md). Full harness on SwiftShader (the only adapter available; a hardware adapter is owner item D11): every R1 budget met; scene (d)'s 2D scrub p95 reached the 150 ms limit in one of four runs (116–150 ms). The **same-session 3D comparison** R6 could not make: R5 (`47805e9`, its own worktree) and HEAD alternated three times in one session: (e) +6.3 %, (f) +1.2 % on the median of three medians; −4.3 %/+0.3 % and −1.5 %/−5.6 % after removing the host's drift; one tree's own run-to-run spread 14–29 %. No regression |
| R8.6 | **Documentation**: `README.md` (status, supported browsers, schema v11, accessibility, limitations, licences), `docs/ARCHITECTURE.md` (document shape, the v1→v11 migration table, package rows, §9 limitations), a [user guide](../USER_GUIDE.md), a [CHANGELOG](../../CHANGELOG.md); the plan marked **Completed** with links to every stage report; plan §15 lists the four open owner items D10–D13 |
| R8.7 | **Release checklist** (below): version **1.0.0-rc.1** in both `package.json` files and the app (`APP_CONFIG.version`, shown in About, written as each package's producer; About had a literal "0.1.0-stage1"), held equal by `unit/release-version`; [`THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md) (MIT; Draco Apache-2.0; Noto OFL-1.1); the supported-browser statement and the known limitations (KTX2 included) in the README |
| UX track | The R1 inventory's R8 issues: **UX-06** (the timeline showed no whole layer row with the graph open) **fixed**. Beside the curve editor the timeline keeps three whole layer rows at every window size: its grid minimum is 163 px (88 px of transport, ruler, markers, scrollbar and a 2 px gap above the scrollbar, plus 25 px a row), and at the 372 px dock the curve graph gets 208 px. The gap was added after the full e2e run on this change: with the rows filling the list exactly, the last layer bar sat 5 px above the 12 px scrollbar, and axe's `target-size` check (SC 2.5.8) failed `stage12-accessibility` and `ux-r5` (22 px of clear space around the scrollbar, 24 required); with the gap there are 7 px. Beside the node graph editor the timeline minimum is 138 px (two rows), so the node canvas keeps its 200 px floor (~207 px) at a 720 px window. The default dock grows with the window instead: 372 px up to 720 px windows (the centre keeps its pre-R8 height), then 1 : 1 to 401 px, so from 749 px the node-graph view shows three rows as well. `unit/workspace-layout-defaults` (7) checks both modes against the real CSS; `e2e/r8-ux` counts whole rows at 1600 × 1000, 1024 × 768 and 1280 × 720 in each mode. A fixed taller dock was rejected twice. 380 px with a 176 px timeline shrank the graph canvas to 173 px. 422 px (`8893507`) cost the 1280 × 720 centre 50 px, and nine CI specs failed. **UX-07** (a notice over the viewport) closed by design, its fade made switchable (**BUG-69**, SC 2.2.1); **UX-10** not reproduced; **UX-11** ("Composition" twice) and **UX-12** (the frame field clipped three digits) fixed. **BUG-70** (a scrolled-to control's focus ring cut at the window edge, found by CI) fixed. **BUG-71** ("Add node" placed a node under the graph toolbar on a short canvas, exposed by the UX-06 change) fixed. Release-reference screenshots: [`r8-ux/`](../evidence/renovation/r8-ux/), 32 images |

## Every R8 defect, with its test

In plan §3.1.

| ID | Sev | Defect | Failing-first test | Mutations |
|---|---|---|---|---|
| BUG-58 | Low | A note about a layer that *is* drawn (an environment map still decoding, a model not loaded, a missing clip) was headed "N layers are not drawn" and "Not drawn on this frame". Present since R6.7; found while adding R8.3's note. | `unit/skip-presentation`, `unit/preview-loop-3d-order` "(BUG-58)", `e2e/text-layer` | in R8.3's 9/9 |
| BUG-59 | Low | A frame whose picture did not change kept the previous frame's notes: the preview loop's signature skip returned before publishing them. Present since Stage 3; found by R8.3's e2e. | `unit/preview-loop-notes` | in R8.3's 9/9 |
| BUG-60 | Medium | An animated model's preview did not follow the playhead: the 3D content hash (part of the frame signature) did not sign the clip and time. Found during R8.8 development, before any commit. | `unit/scene3d-hash` "(R8.8)", `e2e/r8-animation` | "hash ignores the pose", killed by both |
| BUG-61 | Medium | At 320 px controls were clipped off screen by the shell (drawer header actions, transport, Package project, empty-composition card, playhead slider, Add layer, drawer edge). | `e2e/r8-reflow` (10 tests) | 7/7 |
| BUG-62 | Low | A drawer opened 44 px right of the rail (an absolutely positioned grid item measures `left` from its grid area). | `e2e/r8-reflow` drawer tests | in BUG-61's |
| BUG-63 | Medium | 3D navigation was pointer-only. | `unit/scene3d-orbit`, `e2e/r8-keyboard` | 6/6 |
| BUG-64 | Low | The keyboard shortcuts dialog could not be scrolled from the keyboard. | `e2e/r8-keyboard` "dialog body" | 2/2 |
| BUG-65 | Medium | At 320 px "fit" fell back to 12.5 % (too large for a 1080p frame); 2D pan and zoom were pointer-only. | `e2e/r8-keyboard` (2D view, 320) | 5/5 |
| BUG-66 | Low | Targets under 24 px: notice dismiss (20), graph header (19/21), Frame selected / Fit (21), current-frame field (21), number field (22). | `e2e/r8-wcag` target size (1440 and 320) | 5/5 |
| BUG-67 | Medium | Six numeric-field implementations: three committed per keystroke (several undo entries per typed value), effect sliders made one undo entry per drag step, Text fields clamped while typing (0.5 could not be typed into Leading), the node graph's number parameters committed per keystroke. | `e2e/r8-cohesion` (5), `unit/model-animation-fields`, `unit/graph-param-ui` "(R8.1, BUG-67)" | 4/4 |
| BUG-68 | Low | The inspector's Modified timestamp was cut with an ellipsis under SC 1.4.12 spacing, with no other way to read it; values now wrap. | `e2e/r8-wcag` "text spacing" | 1/1 |
| BUG-69 | Low | An informational notice faded after 5 s and the fade could not be turned off or extended (SC 2.2.1); the checklist claimed no time limits. Found while checking UX-07. | `e2e/r8-ux` "BUG-69" | 1/1 |
| BUG-70 | Low | A control scrolled into view could stop flush with the window edge, half a pixel past it in CI, so its focus ring was cut off (SC 2.4.11). Found by CI on `5bc0537` (`stage12-spacing-focus`, 320 × 256). | `e2e/r8-ux` "BUG-70", `e2e/stage12-spacing-focus` | 1/1 |
| BUG-71 | Low | "Add node" put the first node above the graph canvas, under the toolbar, on a canvas shorter than two card rows; the grid was also off-centre. Exposed by the UX-06 layout change. | `unit/graph-toolbar-placement` (7 of 11 failed on the old arithmetic) | the extraction with the old arithmetic is the mutant: 7 failed |
| BUG-72 | Low | `.nvmrc` said `node 20`; setup-node read it, `nvm use` did not ("You need to run `nvm install`" with Node 20 installed). Found while writing the setup guide. | `unit/toolchain-pins` (2; both failed on `node 20`), and nvm 0.41.0 run against both files | the old file is the mutant: 2 failed |
| BUG-73 | Medium | The production build carried none of the third-party licence texts (only the React and three.js banners survive minification), and About still said "Stage 1" with features "not present yet"; `e2e/app` required that wording. Found while writing the licence guide. | `unit/licence-notices` (2 of 3 failed before the plugin was wired), `e2e/app` About test | 3/3 (`licence-notices.json`) |

Each failing-first test was run against the tree before its fix and failed there. For R8.1, the
original `TextPanel`, `ParticlePanel`, `AudioPanel`, `EffectsPanel` and `NodeGraphEditor` were
restored one by one: Leading took 0.15 for a typed 0.5, one undo left a typed lifetime at 1.2, a
slider drag needed several undos (71.5 after one), and the inventory listed every raw field by name.

## R8.2 — WCAG 2.2 AA checklist

This is an implementer review backed by measured browser tests, not an independent certification
(as in Stage 12's [`ACCESSIBILITY_REVIEW.md`](../stage12/ACCESSIBILITY_REVIEW.md), which it updates).
"Measured" means a test computes the criterion over the rendered page; the criteria Stage 12 left
partial are the ones R8.2 measures.

| Criterion | Status | Evidence |
|---|---|---|
| 1.1.1, 1.3.1–1.3.5, 1.4.1, 1.4.2, 1.4.5 | Met (Stage 12, unchanged) | Stage 12 review; axe in every R8 state |
| 1.4.3 Contrast (minimum) | Met | `e2e/contrast`, axe in both themes in every state R2–R8 added, and at 320 px (`e2e/r8-wcag`) |
| 1.4.4 Resize text / 1.4.10 Reflow | **Met** (BUG-61, BUG-62, BUG-65) | `e2e/r8-reflow`: at 320 × 640 no control is cut off by a clipping box or outside the window, the page never scrolls sideways, each drawer fits between the rail and the edge, the top bar stays pinned while the page scrolls, the skip link appears on focus. The timeline, graph and canvas are 2-D work areas and scroll in two dimensions, which the criterion allows |
| 1.4.11 Non-text contrast | **Met** for focus indicators, measured; Stage 12's curve, port, wire and seam measurements stand | `e2e/r8-wcag` "every focus stop draws a visible indicator at 3:1", both themes, against the composited backdrop |
| 1.4.12 Text spacing | **Met**, measured | `e2e/r8-wcag` "the criterion's text spacing cuts off no text": line height 1.5, paragraph 2 em, letter 0.12 em, word 0.16 em. It found the inspector's Modified timestamp cut with an ellipsis and no other way to read it (BUG-68); values now wrap |
| 1.4.13 Content on hover or focus | Met (Stage 12) | Menus are invoked and Escape-dismissable; tooltips only repeat names |
| 2.1.1 Keyboard | **Met** (BUG-63, BUG-65) | Every pointer workflow R2–R7 added has a keyboard path; table below. `e2e/r8-keyboard`, Stage 12 keyboard suites |
| 2.1.2 No keyboard trap, 2.1.4 Character key shortcuts | Met (Stage 12) | Unchanged; the new 2D and 3D keys act only while that view has focus |
| 2.2.1 Timing adjustable | **Met** (BUG-69) | The one time limit is the 5 s fade of an informational notice (errors stay). This row used to say "no time limits", which was wrong. Appearance → Preferences → *Keep notifications until I dismiss them* turns the fade off, persisted per browser (the SC's "turn off" option). `e2e/r8-ux` "BUG-69" |
| 2.2.2, 2.3.1 | Met (Stage 12) | Nothing moves, blinks or flashes on its own |
| 2.4.1 Bypass, 2.4.2, 2.4.3, 2.4.6 | Met | Skip link (now tested at 320 px from the keyboard), DOM order tests |
| 2.4.7 Focus visible | **Met**, measured | `e2e/r8-wcag`: Tab through the whole editor (118 stops), both themes; every stop matches `:focus-visible` and draws an outline or ring that is not there unfocused |
| 2.4.11 Focus not obscured (minimum) | **Met**, measured (BUG-70) | `e2e/r8-wcag`: at 1440 and 320 px some part of every focused element is the element itself, not the sticky bar, a drawer, a scrim or a toast. `e2e/r8-ux` "BUG-70": at 320 × 256 with text spacing, a field scrolled into view keeps its whole 4 px ring inside the window (focusable controls have an 8 px `scroll-margin`) |
| 2.5.1, 2.5.2, 2.5.3, 2.5.4 | Met (Stage 12) | Unchanged |
| 2.5.7 Dragging movements | **Met with four exceptions for owner approval** | Table below |
| 2.5.8 Target size (minimum) | **Met** (BUG-66), one equivalent | `e2e/r8-wcag` at 1440 and 320: every target is 24 × 24 or meets the spacing exception. Key diamonds, layer time bars and the 12 px timeline scrollbar use the criterion's "equivalent" exception: Key properties fields, the In / Out / Start frame fields, and the Current frame field (which scrolls the view to any frame, tested) plus Zoom to fit. A 24 px scrollbar was built and dropped: in short docks it took the track rows' room (the Layer track was hidden after Ctrl+3) |
| 3.1.x, 3.2.x, 3.3.x | Met (Stage 12) | Unchanged |
| 4.1.2 Name, role, value; 4.1.3 Status messages | Met | axe in every state; the shared number field is a `spinbutton` with `aria-valuenow`/`min`/`max` |

### Pointer workflows and their alternatives (SC 2.1.1, 2.5.7)

| Workflow (stage) | Keyboard | Single pointer, no drag |
|---|---|---|
| Move, scale, rotate a 2D layer on the canvas | Transform fields | Transform fields (type, or the field's arrows) |
| Pan and zoom the 2D view (Stage 4, R8.2) | Arrows pan, `+` / `-` zoom, `0` fits (R8.2) | Zoom in / out / fit buttons. **Free pan offset: exception** |
| Orbit, pan, dolly the 3D view (R6) | Arrows, Shift+arrows, `+` / `-`, `0` (R8.2) | Perspective / front / right / top presets, focus on selection. **Free orbit angle: exception** |
| 3D gizmo (R6) | The nudge buttons beside the gizmo | The same buttons; the scene inspector's fields |
| Move or trim a layer bar (R4) | Focused bar: Alt+←/→ | In / Out / Start frame fields |
| Move keys on the timeline (R4) | Alt+←/→ on the selection | Key properties fields |
| Curve handles in the graph editor (Stage 12) | Key properties fields | Key properties fields (tangents, time, value) |
| Markers and the work area (R4) | Alt+←/→, F2, Delete; B / N | Set work area start / end at playhead, Clear; add a marker at the playhead, rename, delete |
| Scrub the ruler or the audio waveform | Home / End / arrows / Page keys | A click seeks |
| Number-field label scrub | Arrows (Shift ×10) | Type the value |
| Effect sliders (R5) | Slider keys | The parameter's number field |
| Wire node ports (Stage 12) | Enter on a port, then on the other | Click a port, then the other |
| Move nodes in the graph canvas | Arrows nudge (Shift ×10) | **Exception** |
| Resize docks (splitters) | Arrows (8 / 32 px), Home / End | View → Toggle left / right / bottom panels, Toggle graph editor, Reset panel layout. **Free size: exception** |

**Exceptions for owner approval (SC 2.5.7 only; each has a keyboard path, so 2.1.1 is met):**
1. The 2D view's free pan offset: zoom, fit and Frame selected are buttons; an arbitrary offset is a
   drag or the arrow keys.
2. The 3D view's free orbit angle: four presets and focus are buttons; an arbitrary angle is a drag
   or the arrow keys. Neither view changes the document.
3. A node's position in the graph canvas: a drag or the arrow keys. Position does not change the
   graph's output.
4. A dock's exact size: a drag or the arrow keys; toggling a dock and Reset panel layout are View menu items.

## R8.1 — cohesion

| Area | Before | After | Test |
|---|---|---|---|
| Numeric fields | Six implementations: `@mf/ui` `NumberField` plus local fields in Particle, Animation, Audio, layer timing and Text, raw inputs in Effects and the node graph | `NumberField` everywhere that edits the document. Draft forms checked on Apply (Composition settings, the export form) keep native number inputs inside `@mf/ui` `TextField` or the form's own row, and the Current frame field (navigation, not an edit) stays native | `e2e/r8-cohesion` inventory: no numeric input in the inspector without `mf-number-input`, over Text, Particle system, Solid (with audio and an open effect) and Rectangle |
| Undo granularity | One entry per keystroke in three panels and the node graph; one per slider step | One per typed value; one per slider drag (`effectsGesture` in `App.tsx`, the history's gesture) | `e2e/r8-cohesion` (typed Leading, lifetime and effect radius; a slider drag), `unit/graph-param-ui` |
| Type scale | 57 literal font sizes in six values (8–13 px); 36 of them (8, 9 and 10 px) below the scale's smallest step | Six tokens, `--mf-font-size-2xs` (10 px, dense annotations only) to `xl` (19 px); every stylesheet names one | `unit/typography-scale` |
| Focus | Already one ring style (`--mf-focus-ring`), never measured | One accent colour on all 118 focus stops, both themes, ≥ 3:1 | `e2e/r8-wcag` focus indicator tests |
| Icons | One glyph vocabulary (◉/○ toggle, ◆/◇ key, ▾/▸ disclosure, ↑/↓ order, × remove), with one stray (✕ for removing a force field) | × everywhere | review |
| Light / dark parity | Both themes scanned in Stage 12's seven states | Both themes in every R8 axe, focus and contrast test | `e2e/r8-wcag`, `e2e/contrast` |

A layout fix came out of the migration: the particle force controls sat in the row's `auto` column,
and the shared field (label plus a 72–110 px input) made that column wider than the row, over the
remove button. They now take a full-width line under the row title, always visible.

## R8.7 — release checklist

| Item | State |
|---|---|
| Version | **1.0.0-rc.1** in `package.json`, `apps/motionforge/package.json` and `APP_CONFIG.version` (About, and the producer of every exported package); `unit/release-version` holds them equal and keeps literals out of About. Internal workspace packages are private and keep 0.1.0 |
| Licence notices | [`THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md): runtime dependencies (three.js and the React stack, MIT), the Draco decoder (**Apache-2.0**, with its notice), Noto Sans (**OFL-1.1**, licence file beside the font), the studio HDRI (CC0). MotionForge's own licence: owner item D12 ([`LICENSE_GUIDE.md`](../LICENSE_GUIDE.md)) |
| Supported browsers | Desktop Chromium (Chrome, Edge) with **WebGPU required** (README *Supported browsers*, ADR-0010). Chromium without WebGPU is not supported: no rendering fallback ships (ADR-0009) and the viewport says no adapter is available. Firefox, Safari and mobile browsers are not supported (plan §13) |
| Known limitations | README *Limitations* and ARCHITECTURE §9: **KTX2 / Basis textures are rejected** with a named reason (rescoped from R6; no transcoder shipped), no hardware-GPU numbers (D11), H.264/AAC depend on the browser's encoders (D7), one editing tab per project, model caps (32 MB, 500 000 triangles, 256 meshes, 16 textures, 128 joints, 16 morph targets) |
| Accessibility | WCAG 2.2 AA checklist above: every criterion met except the four SC 2.5.7 exceptions, each with a keyboard or numeric alternative, awaiting D10 |
| Performance | [`PERFORMANCE_REPORT.md`](PERFORMANCE_REPORT.md): every budget met on SwiftShader; hardware: D11 |
| Open defects | None. Plan §3.1 lists BUG-01–71, every one marked fixed, the Critical and High ones included |
| Tag | `v1.0.0-rc.1` on the merge commit of PR #7, after the owner's review: D13 |

## Testing

| Layer | Added or changed in R8 |
|---|---|
| Unit | `scene3d-animation*`, `scene3d-hash` (R8.8), `model-animation-fields` (rewritten for R8.1), `skip-presentation`, `preview-loop-notes`, `preview-loop-3d-order` (R8.3), `scene3d-orbit` (R8.2), `graph-param-ui` (+2, R8.1), `typography-scale` (new, R8.1), `release-version` (new, R8.7), `graph-toolbar-placement` (new, BUG-71), `workspace-layout-defaults` (7: three rows beside the curve editor, two beside the node graph with its 200 px canvas floor, the window-aware default dock; read from the real CSS), `toolchain-pins` (new, BUG-72), `licence-notices` (new, BUG-73) |
| e2e | `r8-animation`; `text-layer` (R8.3); `journeys` J1, J7 (R8.5); `r8-reflow` (10), `r8-keyboard` (4), `r8-wcag` (11) (R8.2); `r8-cohesion` (5) (R8.1); `r8-ux` (10) (UX track, BUG-69, BUG-70; UX-06 counts whole layer rows beside the curve editor (three) and the node graph editor (three, two at a 720 px window, with a ≥ 200 px canvas) at three window sizes); `app` (the About test, BUG-73). `r5-effects` gradient ramp computes the expected colour at the texel actually under the sampled pixel: the taller dock makes the 1600 × 1000 fit zoom 150 %, where the old fixed coordinate showed the neighbouring texel. Updated for commit-on-Enter and the `spinbutton` role: `text-layer`, `journeys` J5, `stage4-inspector`, `r4-layer-timing`, `r7-export`. `inspector-layout` counts a label's line boxes instead of dividing its height by the line height, which miscounted a one-line label once R8.2 gave it a 24 px minimum height |
| GPU | `scene3d-model` animated rig goldens (R8.8) |

**Mutations** (each find matches exactly once, and each command was run unmutated and passed;
`motionforge/tmp/mut/`, ignored by Git):

| Area | Killed |
|---|---|
| R8.8 animation, skinning, morphs, schema v11 | 25/25 |
| R8.3 fallback and BUG-58/59 | 9/9 |
| R8.2 reflow (`r8-reflow.json`, plus "top bar not sticky at 320" in `r8-a11y.json`) | 7/7 (the sticky mutant survived at first; the test "the top bar stays on screen while the editor scrolls under it" was added and kills it) |
| R8.2 3D keyboard (`r8-keyboard.json`) | 6/6 |
| R8.2 dialogs, 2D keyboard and fit, target sizes, the scrollbar's equivalent (`r8-a11y.json`) | 12/12 |
| R8.2 focus visible, non-text contrast, text spacing (`r8-a11y-2.json`) | 4/4 |
| R8.1 cohesion (`r8-cohesion.json`): per-keystroke commits, no slider gesture, gesture not wired, a raw particle field | 4/4 |
| `inspector-layout` line count (`inspector-lines.json`) | 2/2 |
| UX track (`r8-ux.json`): timeline minimum, keep-notices ignored, "Composition" title, 6ch frame field | 4/4 |
| UX-06 completion (`ux06.json`): curve-mode minimum back to two rows, no node-graph rule, the `data-graph-kind` attribute missing, a dock that does not grow, a dock without a cap, a larger dock at 720 px, a first run that ignores the window, the 2 px scrollbar gap removed (killed by the unit test's CSS pin; at the sample project the larger minimum alone also keeps axe quiet, so the pin is what guards a scrolled list) | 8/8 |
| BUG-73 (`licence-notices.json`): plugin removed from the Vite config, the HarfBuzz text dropped, About without the link | 3/3 |
| BUG-70 scroll margin and the R8.7 version (`r8-ux-2.json`) | 2/2 |
| Layout defaults (by hand): the 422 px dock, the old 96/275 split, a 195 px graph row | 3/3 (each fails `workspace-layout-defaults`) |
| BUG-70 without the scroll margin, after the test moved from `scrollIntoViewIfNeeded` to focus (it timed out under parallel load) | 1/1 |

## Verification

Local (Chromium 147, SwiftShader), on the final tree:

| Check | Result |
|---|---|
| `tsc -p tsconfig.check.json` | clean |
| `lint:layers` | no violations (321 modules) |
| `vitest run` | **2401 passed**, 170 files (2394 at `12792ae`; the follow-up added `licence-notices` (3), `toolchain-pins` (2) and two `workspace-layout-defaults` cases) |
| `pnpm run build` | OK |
| Scorecards (stage 3, stage 12), `check-links`, model and HDRI fixture checks, `check-test-timers` | pass |
| Full e2e at `5bc0537` (`playwright test`) | **291 passed**, 25 skipped (capture tools and opt-in specs), 5 failed: `gpu-unavailable`, `persistence` :218 and :269, `remediation-recording` (the same local-only failures as R7), and J3 "view a graph node on the canvas", which filled the node graph's opacity without committing it. That spec now presses Enter, as the shared field requires, and J3 passes 5/5 |

| Targeted e2e on the final tree (after the UX track, BUG-69–71) | `r8-ux`, `stage12-spacing-focus`, `layout-contracts`, `node-graph`, `stage12-keyboard`, `journeys` (J1–J8), `r4-*` graph/timeline/palette, `r8-reflow`, `r8-wcag`, `stage12-accessibility`, `app`, `stage4-inspector`, `inspector-layout`, `r7-export`, `ux-r4`, `ux-r5`, `viewport-repaint`: all pass. `r8-wcag` "axe … panels and dialogs" failed twice under two workers (two SwiftShader 3D views at once) and passed alone: the known contention flake. The full suite runs in CI |

CI: the browser job runs on `[ci browser]`. **Journeys J1–J8 passed in six consecutive CI runs**
(`4fa2743`, `5bc0537`, `8893507`, `90fc194`, `92d18ae`, `b9e30ee`), which meets the acceptance criterion "all
journeys green 3× consecutively". In the three red runs every failure was outside the journeys and was
fixed:
- BUG-70 (`5bc0537`);
- the 422 px dock (`8893507`);
- an `audio-layer` test that ran out of Playwright's default 30 s while its own waits allowed more
  (`92d18ae`, a docs-only commit on code that had just passed). The file now has a 90 s budget.

Each suite ran six times in CI (R8.5), and the flakes and races it showed were fixed: BUG-70's
test, J4, J7 and the audio budget. The whole suite was green on `90fc194` and on `b9e30ee`, the final code.

## Known gaps and limits (not R8 defects)

- The four SC 2.5.7 exceptions above await the owner's decision.
- No physical screen-reader session is claimed. All performance numbers are SwiftShader; a
  hardware adapter is owner item D11 ([`PERFORMANCE_REPORT.md`](PERFORMANCE_REPORT.md)).
- MotionForge itself has no declared licence (owner item D12; the options are explained in
  [`LICENSE_GUIDE.md`](../LICENSE_GUIDE.md)); third-party notices are complete and ship in
  `dist/licenses/` (BUG-73).
- The export-memory measurement (R7.6) was not repeated: no R8 change touches that path.
- UX-06: with the **node graph** editor open in a window under 749 px tall, the timeline shows two
  whole rows, not three. The node canvas needs its 200 px, and the 1280 × 720 centre keeps its
  height. The curve editor shows three rows at every size (above).
- `e2e/journeys` J4 and J7 had test-only races, found while rerunning the journeys on this tree.
  J4 typed a full-precision value and compared both sides rounded, which fails on a rounding edge.
  J7 compared every IndexedDB record, which also caught the owner tab journaling its own
  recovered state on its debounce (correct behaviour). It now checks that the saved project is
  untouched and that no record holds the intruder's layer. Both pass repeated (J7 3/3).

## Commits

| Commit | Content |
|---|---|
| `7a24954` | R8.8 prep: v10 fixture and goldens before any v11 change |
| `3bba3d8` | R8.8: animation, skinning, morph targets, schema v11, ADR-0026 |
| `81a2701` | R8.8: GPU goldens for the animated rig (CI 47033890178 / 47033883081 green) |
| `3622f90` | R8.3 and BUG-58/59 |
| `4fa2743` | R8.5 journeys and timer conditions (CI green, browser job included: R8.5 run 1 of 3) |
| `5bc0537` | R8.2 accessibility closure (BUG-61–66, BUG-68), R8.1 cohesion (BUG-67), the J3 commit-on-Enter fix. CI: typecheck job green; browser job 305 passed, 14 skipped, **2 failed** (`stage12-spacing-focus` 320 × 256, dark and light: a focused field 0.5 px past the window), which is BUG-70. Every journey passed |
| `8893507` | R8.4 report, R8.6 docs, R8.7 release checklist and 1.0.0-rc.1, the UX track, BUG-69, BUG-70, BUG-71, J4/J7 test fixes (PR #7). CI: typecheck job green; browser job **9 failed** (`audio-layer` ×2, `particle-layer`, `r5-effects` ramp, `scene3d-layer`, `selection` ×3, `text-layer` fallback). All of them came from the 422 px default dock shrinking the 1280 × 720 centre, which the next commit reverts to 372 px |
| `90fc194` | UX-06 split inside the 372 px dock, the BUG-70 test focuses instead of waiting for stability, PR #7 references. **CI green**: typecheck, unit, layers and build; browser job e2e **313 passed, 14 skipped, 0 failed** (32.4 min), GPU **109 passed** |
| `92d18ae` | Records the CI above (docs only). CI: browser job e2e 312 passed, 14 skipped, **1 failed** (`audio-layer` "playback follows the transport…": the 30 s test budget ran out during setup on a slow runner; the same code passed on `90fc194`); GPU 109 passed; every journey passed |
| `b9e30ee` | `audio-layer` gets a budget that covers its own waits (90 s; 180 s for the 600 s-file analysis). **CI green**: e2e **313 passed, 14 skipped, 0 failed** (25.1 min), GPU **109 passed**. This is the final code of R8; later commits only record results |
| `43f1f6b` | Follow-up: UX-06 completed (three timeline rows beside the curve editor at every size, and beside the node graph from 749 px; 2 px scrollbar gap for SC 2.5.8), BUG-72 (`.nvmrc`), BUG-73 (licence texts in `dist/licenses/`, About link), the hardware perf mode (D11), the setup/GPU and licence guides. **CI green**: e2e **317 passed, 14 skipped, 0 failed** (22.1 min), GPU **109 passed** |
