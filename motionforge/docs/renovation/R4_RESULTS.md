# R4 results: timeline and animation renovation

Stage R4 of `MotionForge - Audit and Renovation Plan.md` (§8). Completed 2026-11-30 and **signed off
by the owner** ("R4 is fine"). R1, R2 and R3 are signed off. Merged scope: PR #3.

**Base:** branch `arena/97d7295c-motionforge` at `23a3527` (R3 complete, CI green).

**Environment** (same as R3):
- Intel Xeon @ 2.60 GHz, 2 vCPU, shared sandbox;
- Node v20.20.2;
- local browser: Chromium 147 headless with a SwiftShader (software) WebGPU adapter. CI uses
  Playwright's pinned Chromium.

No hardware-GPU numbers are claimed. The timeline-performance numbers below are relative: same
machine, same harness, before and after.

## Sub-stages

| Task | What shipped | Commit |
|---|---|---|
| R4.1 | **Property registry**: one description of every animatable property (path, type, range, group). Static values are read and written through it (BUG-26); track paths with ids validate (BUG-27); the evaluator samples content properties. | `9020eeb` |
| — | v5 schema fixture and pre-migration golden frames, rendered with the R3 code before any R4 change. | `cbb939b` |
| R4.3 | **Schema v6** (ADR-0017): typed colour / vec2 tracks with CSS cubic-bezier ease and linear-light colour interpolation; layer time offset; markers; work area. v5 → v6 is lossless. | `812c495` |
| R4.2 | **Property tree** in the Inspector: every registry property animatable (stopwatch) and keyable. Editing an animated property keys it at the playhead from every panel. Coverage report 91/91. | `40e4ec3` |
| R4.6 | **Multi-key editing**: Shift / Ctrl / marquee selection across tracks and layers. A multi-track drag is one undo entry and keeps relative timing (BUG-10 closed). Alt+←/→ nudge, Ctrl+C / Ctrl+V paste at the playhead, Ctrl+A, Delete. Typed tracks shown in the timeline. Snapping to keys, markers, playhead and work area (BUG-28 fixed). | `f2a806d` |
| R4.4 | **Layer bars**: drag to move (keys and time offset move with the bar), edge handles trim in / out, Ctrl+drag slips a precomp's content, Alt disables snapping. Keyboard: Alt+←/→ (Shift ×10), Alt+[ / Alt+], Ctrl+Alt+←/→. Inspector **Timing** section (In / Out / Content starts at frame). GAP-02 trim editing closed; BUG-29 fixed. | final R4 commit |
| R4.5 | **Work area and markers** in an 18 px strip under the ruler. B / N set the work area at the playhead; drag or Alt+←/→ slides and resizes it. M adds a marker, J / K jump, drag or Alt+←/→ moves, F2 renames. Playback plays, stops and loops (L) within the work area; step back / forward. Export can use the work area as its range, with files named by composition frame (J8 completed). BUG-30 fixed. | final R4 commit |
| R4.7 | **Easing**: ten presets applied to the selected keys' segments as one undo entry, from the graph editor or F9: linear; ease in / out / in-out; strong (cubic) in / out / in-out; Anticipate; Overshoot; hold. Graph **Value / Speed** views and **Frame selected** (F). Numeric key and handle entry in Key properties. The bezier solver gets a Newton step with bisection fallback; goldens are unchanged. | final R4 commit |
| UX | **Command palette** (F1, also in the Help menu): searches and runs commands, and searches every panel's keyboard map. Timeline-performance check (plan risk) → BUG-31 fixed. | final R4 commit |

### Design notes

ADR-0018 was not written: R4.4's semantics are small enough to record here.
- **Move** shifts in, out, keys and content start together. It is all-or-nothing: it refuses a locked layer or any result before frame 0.
- **Trim** clamps in to [0, out − 1] and out to [in + 1, max(duration, out)].
- **Slip** applies to precomp layers only.

**Easing presets follow the CSS `cubic-bezier` convention.** "Ease in" means slow at the segment's start.
- A scalar segment's handles are placed at `a + (x1·span, y1·Δ)` and `a + (x2·span, y2·Δ)`. Typed keys store the curve as `ease`.
- The last key of a track eases the segment arriving at it.
- Linear and Hold remove handles and `ease`.

## Every R4 defect, with its test

| Bug | Severity | Summary | Test that fails without the fix |
|---|---|---|---|
| BUG-10 (multi-track part) | Medium | A key drag moved only the track under the pointer; a selection across tracks came apart | `unit/timeline-multikey`, `e2e/r4-timeline-keys` |
| BUG-26 | Low | Static values written as `transform.<segment>`: removing an effect parameter's last key wrote a junk field | `unit/property-registry` |
| BUG-27 | Medium (latent) | Track paths with ids (`effect.fx-1.radius`) failed validation on load | `unit/property-registry` |
| BUG-28 | Medium (latent) | Registry ranges wider than the validator (mask size, polygon radius 0; Levels black ≥ white): an in-range edit saved an unloadable project | registry ↔ validator agreement test (`unit/property-ranges`); mutation run 6/6 |
| BUG-29 | Low | Property-tree labels carried the full path, so every label wrapped in the default Inspector width | `e2e/inspector-layout` (it failed in CI on `f2a806d`; mutation re-check caught) |
| BUG-30 | Medium | Unicode ⏮ ⏵ ⏭ transport glyphs drew nothing without a font carrying them (CI's Linux image among them) | `e2e/r4-work-area` (BUG-30 test; glyph mutant caught) |
| BUG-31 | Medium | Scrubbing a heavy project was slow because the graph editor re-sampled every curve and re-rendered every key on each playhead step. Plus quadratic per-step work in the timeline and Key properties. | `unit/graph-scrub-cost` (3/3 mutants caught); measurement `e2e/r4-timeline-perf` |

There was also a layout regression: the tracks overlapped the new marker strip. It was caught and fixed before any commit and never shipped, so it is not logged.

## Migration report (schema v5 → v6)

- `unit/schema-fixtures`:
  - "v5 → v6 is lossless": the migrated document is identical apart from the version number.
  - The v5 fixture covers what v6 must preserve: a precomp at another frame rate, parenting, masks, effects and anchors.
  - Every prior version (v1–v5) still renders the golden frames of the evaluator that wrote it, byte for byte.
- The v5 golden frames were rendered with the R3 code (`cbb939b`) before any R4 change, so they are an independent baseline.
- The R4.7 Newton change to the bezier solver left every golden and the J2 colour values unchanged. On flat time curves the old and new solvers give the same answer: both stop within 1e-9 frames.

## Acceptance criteria

| Criterion | Status | Evidence |
|---|---|---|
| Every registry property can be keyed from the UI; a coverage test fails if one is unreachable | **Met** | `R4_PROPERTY_COVERAGE.md`: 91 properties, 8 layer kinds, 91/91; `unit/property-coverage` (mutation-checked in R4.2, 7/7) |
| Colour animation exports with the same values as preview (golden frames at 3 frames) | **Met** | J2 colour test: preview and PNG sequence at frames 0 / 5 / 10 = (255, 0, 0), (188, 188, 0), (0, 255, 0) |
| Work area and loop respected by playback; export can use the work area | **Met** | `unit/transport-workarea` (11), `e2e/r4-work-area` (6), J8 work-area export |
| A multi-key drag across tracks is one undo entry and keeps relative timing | **Met** | `unit/timeline-multikey`, `e2e/r4-timeline-keys` |
| v5 fixtures migrate to v6 losslessly | **Met** | `unit/schema-fixtures` (see above) |
| Every timeline drag has a keyboard equivalent, covered by e2e | **Met** | See the table below |

| Drag | Keyboard equivalent | e2e |
|---|---|---|
| Playhead | ←/→ on the ruler (Shift ×10), Home / End | `r4-timeline-keys`, `r4-work-area` |
| Keys (one or many, across tracks) | Alt+←/→ (Shift ×10); Key frame field | `r4-timeline-keys` |
| Marquee selection | Enter / Shift+Enter on keys; Ctrl+A | `r4-timeline-keys` |
| Layer bar move / trim / slip | Alt+←/→; Alt+[ / Alt+]; Ctrl+Alt+←/→; Timing fields | `r4-layer-timing` |
| Work area band and edges | B / N at the playhead; Alt+←/→ on the band | `r4-work-area` |
| Marker | M, J / K, Alt+←/→, F2 | `r4-work-area` |
| Graph key / handle | Key frame / value and In / Out handle fields; easing presets and F9 | `stage12-key-properties`, `r4-easing` |

**Testing requirements:**
- **anim unit and property tests:**
  - typed interpolation (`unit/typed-tracks`);
  - easing monotonicity: a property test over random spans and values for every non-overshooting preset (`unit/easing-presets`);
  - the Newton solver against a 200-step bisection on 2,000 random curves.
- **e2e:**
  - J2 extended (colour) and J8 completed;
  - timeline keyboard e2e (`r4-timeline-keys`, `r4-layer-timing`, `r4-work-area`);
  - colour golden frames (J2).

## Verification

Final local run, on the final R4 code:

| Check | Result |
|---|---|
| `tsc -p tsconfig.check.json` | clean |
| `lint:layers` (dependency-cruiser) | no violations |
| `vitest run` | **128 files, 1924 tests passed** |
| `vite build` | built |
| Stage-3 / Stage-12 scorecard `--check` | rc 0 / rc 0 |
| `check-links` | 0 broken links |

**Full Playwright suite:** 249 tests, run before the last R4.7 / UX edits. Results: 219 passed, 25 skipped, 5 failed.
- One failure was a test bug: `app.spec` "Play" matched "Loop playback" as a substring. It now uses `exact: true`.
- The other four are the known local-only failures (no ffmpeg; GPU-adapter and persistence timing on this host). They pass in CI.

**Then, on the final code:**
- Every spec touching the graph, timeline, journeys, selection and app shell: 75 passed, 7 skipped, 1 flaky.
- The flaky test is fixed (next paragraph); J2 and the audio specs then passed 5 runs each in a row.
- The new specs (`r4-easing`, `r4-command-palette`) pass.

**A test race made more likely by BUG-31's fix.** The preview canvas's `data-rendered-frame` is set when the worker *submits* a frame, a compositor frame before the page shows it. Once each playhead step became cheaper, J2's colour read sometimes landed in that gap: about one run in three, reading frame 8's colour at frame 10. The new `tests/support/preview-presented.ts` waits until the canvas shows the frame, and J2 and `audio-layer` use it. The attribute is still awaited first, so a stale frame cannot be compared with itself.

**Mutation checks** (every bug fix and new rule):

| Area | Result |
|---|---|
| R4.2 coverage | 7/7 |
| R4.6 | 11/11 (+ BUG-28 6/6) |
| R4.4 | 12/12 |
| R4.5 | 15/15, plus an e2e playback mutant |
| BUG-29, BUG-30 | e2e mutants caught |
| R4.7 easing and solver | 12/13 caught. The survivor is equivalent: the Newton step's range guard. With control times clamped into the segment, the time cubic is monotone on [0, 1], and a 1,400-case search found no input where removing the guard changes the result. The guard is kept as defensive and commented. |
| R4.7 F9 path | e2e mutant caught |
| Command palette | 8/8, plus the initial-focus mutant |
| BUG-31 | 3/3 |

**CI:** the browser job runs on the final R4 commit (`[ci browser]`). The run is linked from PR #2.

## Timeline performance (plan risk: "virtualise rows if the harness shows a need")

Harness: `tests/e2e/r4-timeline-perf.spec.ts`, opt-in with `MF_TIMELINE_PERF=1`.
- **Setup:** it exports a one-solid animated project through the app's own Package command, replicates the layer and its three keyed tracks N times, re-signs the checksums and imports the result.
- **Step timing:** measured inside the page (key event → React commit → next painted frame). Timing it from Playwright mostly measured Playwright, whose role queries walk the whole accessibility tree.

| Layers (tracks) | Step median / p90, before | After BUG-31 | Long tasks while scrubbing, before → after | Timeline DOM nodes |
|---|---|---|---|---|
| 1 (3) | — | 35 / 50 ms | 0 | 122 |
| 50 (150) | 89 / 122 ms | 59 / 92 ms | 14 (max 76 ms) → 0 | 857 |
| 200 (600) | 305 / 422 ms | **161 / 210 ms** | 104 (max 280 ms) → 12 (max 71 ms) | 3,107 |

A CPU profile, mapped to source through the build's sourcemaps, showed where the time went:
- **The cost was the graph editor, not the timeline rows.** With no layer active the graph draws every keyed curve: 600 curves × 300 visible frames, re-sampled on every step, with all keys re-rendered because the app shell re-renders each step.
- **After the fix,** the main thread is mostly idle during a step. The app's own JS is about 37 ms a step at 200 layers, of which the timeline is about 5 ms. The remainder is the 200-layer preview render and page raster on a software GPU; the 1-layer floor here is 35 ms.
- **Decision: rows are not virtualised.** Virtualising would cut a cost that is now small. The harness is committed so the performance stage can re-measure on hardware.

## UX changes

UX-track items from the plan:
- **Row density:** R3's layer-row height is kept. Property sub-rows sit under each layer's twirl-down, and the marker strip is 18 px.
- **Twirl-downs:** expand a layer to show every scalar and typed track as its own row.
- **Key glyph per interpolation type:** diamond = linear, circle = bezier, square = hold, dashed square = stepped. The graph's easing picker shows the selected segment's preset.
- **Selection model consistent with the Layers panel:**
  - click selects; Shift or Ctrl/⌘ toggles a key in or out of the selection; a marquee selects across tracks (with Shift or Ctrl/⌘ it adds);
  - the selection is shared with the graph editor and Key properties.
- **Keyboard map in the command palette:** F1. The shortcuts dialog (Shift+?) shows the same lists (`PANEL_SHORTCUTS`), so the two cannot drift.
- **Keyboard workflow for every drag:** see the acceptance table.
- **Transport:** go to start, step back, play / pause, step forward, go to end, loop, set work area start / end, add marker. All are SVG icons with names (BUG-30).

### Screenshots

`docs/evidence/renovation/r4-ux/`, captured by `tests/e2e/ux-r4.spec.ts` (`MF_CAPTURE_EVIDENCE=1`):

| File | State |
|---|---|
| `r4-inspector-property-tree.jpg` | Property tree with stopwatches, a keyed solid |
| `r4-graph-easing-overshoot.jpg` | Overshoot applied to a segment, framed with Frame selected: the curve passes 380 and settles |
| `r4-graph-speed-view.jpg` | Speed view of the same segment, including the overshoot's negative speed |
| `r4-timeline-multitrack-workarea-markers.jpg` | Property rows, keys selected on two tracks, work area 10–59, two markers, transport |
| `r4-export-work-area-range.jpg` | Export panel: "Work area (10–59, 50 frames)" |
| `r4-command-palette-keyboard-map.jpg` | Palette filtered by "key": one command plus the timeline and graph keyboard maps |
| `r4-light-timeline.jpg` | Light theme |

## Known gaps and limits (not R4 defects)

| Limit | Where it is scheduled |
|---|---|
| Per-composition audio | GAP-10 / R7.7 (owner decision at R3 sign-off) |
| A still export renders frame 0, not the playhead | R7.5 |
| ZIP packaging of image sequences | GAP-09 / R7 |
| J1 export-position step; J7 journey | R8.5 (owner decision at R3 sign-off) |

**Within R4's scope, by design:**
- **The graph editor shows scalar tracks only.** Typed (colour / vec2) keys are eased with the same presets from the timeline (F9) and edited in the timeline and Inspector. The plan limits typed-track scope to colour and vec2 values, not graph display.
- **The Speed view is for reading; keys are edited in the Value view.**

**Scope moves made during R3 / R4, beyond the owner's literal decisions** (for the owner's review):
- J7 moved to R8.5 alongside J1;
- the still-frame issue went to R7.5;
- the precomp time offset was delivered in R4.4 (the slip control) rather than left in R3.
