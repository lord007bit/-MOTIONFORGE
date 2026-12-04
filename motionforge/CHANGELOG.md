# Changelog

Notable changes to MotionForge. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and versions follow [Semantic Versioning](https://semver.org/). Each renovation stage (R1–R8 of
[the plan](../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md)) has a results report under
[`docs/renovation/`](docs/renovation/) with the evidence, defects and commits; this file is the
short version.

## [1.0.0-rc.1] — 2026-12-03

The first release candidate, after the eight-stage renovation. The owner tags the release after
sign-off (R8.7). Requirements: desktop Chromium with WebGPU; see [Known limitations](README.md#known-limitations).

### Project format

- The document schema went from **v3 to v11**. Each version has a lossless migration and a
  fixture that renders the same after migration: v4 graph layer placement (ADR-0014), v5 solid
  colour, size, in/out points and anchor (ADR-0015), v6 typed colour/vec2 tracks, layer time
  offset, markers and work area (ADR-0017), v7 track mattes and the R5 effects (ADR-0020), v8
  model import (ADR-0022), v9 tone mapping (ADR-0024), v10 per-composition audio and export presets,
  v11 model animation (ADR-0026). Projects from 0.1.0 (schema v3) and every later version open
  through these migrations; `unit/schema-fixtures` renders a fixture of each version v1–v10 to a
  pinned golden.

### Added

- **Editor (R3).** Layer delete, duplicate, copy/paste, reorder, rename, lock, show/hide,
  multi-select and context menu; parenting and groups (ADR-0016); composition management (size,
  rational frame rate, duration, background) with tabs; precomps with precompose, enter, a
  breadcrumb and a cycle guard.
- **Animation (R4).** A property registry and an Inspector property tree in which every property
  can be keyed; layer bars that move, trim and slip; work area and markers; multi-key selection
  and drags; ten easing presets and a value/speed graph editor; bezier handles clamped to their
  segment.
- **Compositor and effects (R5).** Track mattes (alpha, luma, inverted); Glow, Gradient Ramp, Fill
  and Tint, for ten effects each with a CPU/GPU parity test; effect stack presets and per-effect
  looks; a graph Time node; keyable graph parameters; *View on canvas*.
- **3D (R6, R8.8).** Ray-cast picking, a transform gizmo, texture slots, keyable 3D properties, an
  on-demand viewport, glTF/GLB import with Draco and meshopt decoding, HDR and EXR environment
  lighting, tone mapping with exposure, and glTF animation clips with skinning and morph targets,
  posed as a pure function of the frame (ADR-0026).
- **Export (R7).** A codec capability matrix; MP4 (H.264, AV1 or VP9 with AAC or Opus; an in-house
  muxer, ADR-0025); ZIP image sequences streamed to disk; whole, work-area or custom ranges;
  per-project presets; per-composition audio; every file read back and verified.
- **Text (R8.3).** A font missing on this machine is drawn in the bundled Noto Sans and named in
  the inspector and export notes.
- **Accessibility (R8.2).** Keyboard navigation for the 2D view (arrows pan, `+`/`-` zoom, `0`
  fits) and the 3D view (arrows orbit, Shift+arrows pan, `+`/`-` dolly; view presets and a focus button); keyboard-scrollable dialogs; reflow down to
  320 CSS px; 24 px minimum targets; an Appearance setting that keeps notifications until they are
  dismissed (BUG-69). The WCAG 2.2 AA checklist is in
  [`R8_RESULTS.md`](docs/renovation/R8_RESULTS.md#r82--wcag-22-aa-checklist).
- Licence notices for shipped third-party code and fonts: [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
- A [user guide](docs/USER_GUIDE.md).

### Changed

- **Cohesion (R8.1).** One type scale (six size tokens instead of 57 literal font sizes), one focus
  ring, one set of state glyphs, and one number field everywhere except three raw inputs that are
  kept on purpose. Number fields now take a value on Enter or blur.
- The About dialog shows the release version (it said "0.1.0-stage1"), describes the current
  application instead of "Stage 1", and links the third-party licences (BUG-73).
- The timeline shows three whole layer rows beside the curve editor at every window size, and
  beside the node graph editor from a 749 px window; the default bottom dock is 372 px up to a
  720 px window and grows with it to 401 px (UX-06).
- The production build carries every third-party licence text in `dist/licenses/` (BUG-73).
- `perf:profile:hardware` runs the profiling harness on the machine's own GPU and refuses a
  software adapter (D11); the setup and GPU performance guide covers cloning to launching.
- CI runs typecheck, unit/integration tests, the layer lint and the build on every push and PR,
  and the Playwright e2e and GPU suites on `main`, nightly and on request (R1).

### Fixed

Every defect found in the renovation is in plan §3.1 with a failing-first test and a mutation
check. Among them:

- Graph layers were skipped in every export (BUG-01) and ignored their transform (R2.2); only
  solids could be clicked or dragged in the viewport (BUG-02); every WebM export had shifted
  colours (BUG-18); the timeline could not scroll horizontally (BUG-06) (R2).
- Bezier handles were unclamped, a key move onto another key was silently refused, and dragging a
  key moved only its own track (BUG-10, R2 and R4).
- Effects could not be added to text or particle layers (BUG-38, R5).
- Textures never reached a 3D material (BUG-44); the 32-bit scene hash collided (BUG-43); the
  3D hash did not include the animated pose (BUG-60) (R6, R8.8).
- Long 1080p sequence exports lost the GPU device part-way (BUG-52, R7).
- Notes on drawn layers were reported as omissions, and stale preview notes lingered (BUG-58,
  BUG-59, R8.3).
- Content clipped at 320 px, a mis-offset drawer, pointer-only 2D and 3D navigation, a dialog that
  could not be scrolled from the keyboard, targets under 24 px (BUG-61–BUG-66), and inspector
  values cut off under increased text spacing (BUG-68) (R8.2).
- Notifications faded after 5 s with no way to keep them (BUG-69); a control scrolled into view
  could stop at the window edge with its focus ring cut off (BUG-70); "Add node" could place a
  node under the graph editor's toolbar (BUG-71) (R8).
- `.nvmrc` said `node 20`, which `nvm use` could not read (BUG-72).
- The timeline showed no whole layer row with the graph editor open (now three), the frame field
  cut off three-digit frames, and the inspector said "Composition" twice with nothing selected
  (UX-06, UX-12, UX-11; R8 UX track).
- Five panels had numeric fields of their own that behaved differently (BUG-67, R8.1).

### Removed

- The 13 MB `motionforge-baselines/stage12-entry/` bundle (recoverable from `5ec10bc`; see
  `docs/stage12/BASELINE.md`) and uncited root logs (R1).

## [0.1.0] — audited baseline

The tree audited at `main` @ `5ec10bc`: Stage 1–12 of the original programme. See
[`docs/renovation/R1_BASELINE.md`](docs/renovation/R1_BASELINE.md) for the measured baseline.
