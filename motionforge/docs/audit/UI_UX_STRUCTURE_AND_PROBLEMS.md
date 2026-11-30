> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

# MOTIONFORGE — Complete UI/UX Structure, and Its Problems

**Written:** 2026-11-01
**Revised:** 2026-11-02, after Correction Stage 2.
**Scope:** the interface as it exists in the repository today.

> ## How to read this revision
>
> §1–§2 describe the interface **as it was before Correction Stage 2** and are kept because they are
> the evidence the correction was based on. §3 is the list of problems, and **every entry now carries
> a measured resolution or a stated reason it remains open.** §4–§7 are updated.
>
> Do not read §1 as a description of the current interface. The current workspace is described in
> `docs/design/WORKSPACE_INFORMATION_ARCHITECTURE.md`, and what changed is measured in
> `docs/audit/CORRECTION_STAGE_2_REPORT.md`.
>
> **Summary of the revision:** all 7 critical and 6 of 13 high defects are closed. Right dock
> content 1436 → 932 px in a 932 px dock. Bottom dock 476 → 372 px in a 372 px dock. Sections with nothing
> selected 6 → 2. Zoom contradiction resolved to one value. The three defects this document
> nominated as "if only three things get fixed" (§3.2, §3.3, §3.1) are all closed.

---

## 1. What the interface actually is

A single-page desktop application with **five permanently-visible regions** and two overlays.

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ TOP BAR   brand │ File Edit View Help │ project name+format │ saved · + · ⬚ · ⚙ │  42 px
├────┬─────────────┬──────────────────────────────────┬────────────────────────┤
│    │             │                                  │                        │
│ R  │  LEFT DOCK  │                                  │     RIGHT DOCK         │
│ A  │  244 px     │        CENTRE: VIEWPORT          │      288 px            │
│ I  │             │        1019 px                   │                        │
│ L  │  Project    │                                  │  Inspector             │
│    │  Media      │    composition canvas            │  3D                    │
│ 44 │  Layers     │    + overlay hint                │  Shape/Effects/Masks   │
│ px │  Appearance │                                  │  Text                  │
│    │  Export     │                                  │  Particles             │
│    │             ├──────────────────────────────────┤  Audio                 │
│    │             │  BOTTOM DOCK  340 px              │  ← scrolls as one      │
│    │             │  Timeline                         │     2333 px column     │
│    │             │  Graph / Node graph               │                        │
├────┴─────────────┴──────────────────────────────────┴────────────────────────┤
│ STATUS BAR  Status · Unsaved │ Storage · Frame · Zoom · Theme                 │  24 px
└──────────────────────────────────────────────────────────────────────────────┘
```

### 1.1 The five regions

| Region | Width/height | Contents | Implementation |
| --- | --- | --- | --- |
| **Top bar** | 42 px | Brand, four menus, project title + format summary, save state, new/save/settings | `TopBar.tsx` (71 lines) |
| **Tool rail** | 44 px | Five icon buttons switching the left dock | `ToolRail.tsx` (57 lines) |
| **Left dock** | 244 px | One of: Projects, Media, Layers, Appearance, Export | 5 panels |
| **Centre** | flexible | Viewport with zoom controls, transform tools, composition frame | `Viewport.tsx` (631 lines) |
| **Right dock** | 288 px | **Six stacked panels**, scrolls as one 2 333 px column | 6 panels |
| **Bottom dock** | 340 px | Timeline + (graph OR node graph) | `TimelinePanel`, `GraphEditor`, `NodeGraphEditor` |
| **Status bar** | 24 px | Message, dirty flag, storage kind, frame, zoom, theme | `StatusBar.tsx` (32 lines) |

### 1.2 The panel inventory

The left dock holds **one** panel at a time, selected by the rail. The right dock holds **six at
once**, stacked vertically. This asymmetry is the single most consequential structural decision in
the interface, and §3.1 argues it is wrong.

| Panel | Where | Controls (measured) | Purpose |
| --- | --- | --- | --- |
| Projects | left | 4 | New, Export (`.mfproj`), Create, Import |
| Media | left | 2 | Import images, storage provenance |
| Layers | left | 1 (+ layer rows) | Add-layer menu, layer list |
| Appearance | left | 0 | Theme, capability probe table |
| Export | left | 9 | Size, still, sequence, 6 video variants |
| Inspector | right | ~20 | Selection, node-graph attach, transform, project, composition |
| 3D | right | ~8 | Create 3D layer, scene settings, viewport toggle |
| Shape (Stage4) | right | ~30 | Blend, effects stack, masks, shape geometry |
| Text | right | ~40 | Content, type, font, kinetic animation |
| Particles | right | ~35 | Emitter, forces, seed, step |
| Audio | right | ~50 | Clips, features, bindings, demos |

### 1.3 The viewport

A `<canvas>` (actually a worker-rendered surface handed to the main thread) inside a framed area,
with:

- **Toolbar row** above it: zoom out, zoom %, zoom in, fit, then select / move / scale / rotate, undo.
- **Composition frame**: a bordered rectangle with the composition name read as
  `"Composition Composition 1, 1920 by 1080, frame 0"` to a screen reader.
- **Overlay hint** in the centre when the surface is empty.
- **Status line** below: `GPU preview · frame 0 · Ready · compile 0.8ms`.
- **Notices** float bottom-left as dismissible cards (currently one announcing IndexedDB fallback).

### 1.4 The bottom dock

Two stacked surfaces sharing one dock and one playhead:

- **Timeline** (primary): transport buttons, a timecode readout `00:00:00:00`, a frame field,
  `0 / 299 · 30 fps`, a ruler, and layer track rows.
- **Graph** (secondary): either the animation-curve editor or the node graph, chosen by whether the
  selected layer has a graph attached.

### 1.5 Interaction and keyboard

- Skip link is the first focusable element and moves focus to `<main>`.
- `F2` renames, `Control+W` closes, `Control+1/2/3` collapse panels, arrows seek the playhead.
- A command palette exists with entries for the operations that are implemented.
- 70 buttons and 12 form controls are present on a freshly created project.

### 1.6 Themes

Light and dark, driven from one token source (`packages/authoring/ui/src/ui.css`). A theme toggle
sits in the status bar.

---

## 2. How the pieces connect (the parts a user experiences as "flow")

```
  Create a project  →  Left dock: Projects
        ↓
  Add a layer       →  Left dock: Layers  →  "Add" menu
        ↓
  Select it         →  Right dock: Inspector (SELECTION)
        ↓
  Edit properties   →  Right dock: Inspector TRANSFORM
                    →  Right dock: Shape / Text / Particles / Audio  ← the same layer,
                                                                        four different panels
        ↓
  Animate           →  Bottom dock: Timeline (keys)  +  Graph (curves)
        ↓
  Compose           →  Right dock: Node graph (attached per layer)
        ↓
  Export            →  Left dock: Export panel
```

**The flow crosses the screen three times.** A layer is created on the left, edited on the right,
animated at the bottom, and exported on the left again. The user's eye travels left → right →
bottom → left for one object. That is the structural cost of the dock layout, and it is why §3.1
and §3.2 matter.

---

## 3. Problems, ranked by damage

Severity: **Critical** (loses work / blocks a workflow), **High** (visible defect or unreachable
control), **Medium** (friction or inconsistency), **Low** (polish).

---

### 3.1 CRITICAL — Six panels are stacked in one scrolling column, and four of them are always empty

> **RESOLVED — measured.** The rule was the defect, not the height: `availabilityFor(null)` returned
> every editor, so "nothing is selected" meant "show all six". `InspectorShell` now renders only the
> sections that apply to the current selection, and `availabilityFor(null)` returns all-false for
> layer editors.
>
> **Before → after:** right dock content **1436 px → 932 px in a 932 px dock** (0 hidden). Sections
> with nothing selected: **6, three empty → 2** (`properties`, `audio`). With a shape selected: 3
> (`properties`, `shape`, `audio`), none empty. Asserted in `layout-contracts.spec.ts`.
>
> Sections are disclosures (`<button aria-expanded>` inside an `<h3>`), not tabs: tuning a particle
> transform legitimately needs Properties and Particles open together, and headings make the panel
> navigable by a screen reader's heading list. See `CORRECTION_STAGE_2_REPORT.md` §2.


**Measured:** the right dock is **2 333 px of content in a 932 px viewport**. On a freshly created
project with one selected rectangle layer, the column contains:

```
INSPECTOR  → SELECTION, NODE GRAPH, TRANSFORM, PROJECT, COMPOSITION   (~600 px, mostly useful)
3D         → "Select a 3D layer to edit its scene, or create one…"     (empty)
SHAPE      → blend / effects / masks                                  (partially useful)
TEXT       → "Select a text layer to edit its content…"                (empty)
PARTICLES  → "Select a particle layer to edit its emitter…"            (empty)
AUDIO      → "No audio in this project. Import a file…"                (empty)
```

**Four of six panels are placeholders for the current selection.** They are not collapsed, not
hidden, and not filtered. They occupy roughly **1 400 of the 2 333 px** — 60% of the column — with
sentences telling the user that the thing they are looking at is not relevant.

**Why this happened.** Each stage (4, 7, 8, 9, 10) needed to put its controls somewhere, and adding a
panel to the bottom of the right dock was the smallest change that kept every earlier stage's tests
green. Each addition was locally correct. Nine of them compose into a column that is taller than the
window by 2.5×.

**Consequence.** The user must scroll a 2 333 px column to find the control for the layer they have
selected, and the control is often below four panels that say "select a text layer". The scroll
position also does not change when the selection changes, so selecting a text layer can leave the
Text panel off-screen below the fold while the 3D panel is at the top.

**Fix.** Tabs, not a stack. The right dock should show **only the panels relevant to the current
selection kind**, with the others either absent or in a collapsed tray:

```tsx
// Ideal: selection-kind-driven
const panels = {
  shape:     [Inspector, Shape],
  text:      [Inspector, Text],
  particle:  [Inspector, Particles],
  audio:     [Inspector, Audio],
  scene3d:   [Inspector, Scene3D],
  none:      [Inspector],
}[selectedLayer?.kind ?? 'none'];
```

If a stacked column must remain, **collapse irrelevant panels to their header** and remember the
collapse state per kind. Either way, the invariant to test is: *with a text layer selected, the Text
panel is visible without scrolling.*

---

### 3.2 CRITICAL — The status bar's zoom is a hardcoded constant that contradicts the viewport

> **RESOLVED — measured.** `CoordinationState` already owned `viewportZoom` and a `setViewportView`
> action; the status bar was reading a local constant in `App.tsx` instead. `Viewport.tsx` now
> publishes its zoom/pan into coordination on every change and `App.tsx` selects from it, so there is
> one value with one owner.
>
> **Before → after:** toolbar 33 % vs status 50 % → **33 % in both**, and the viewport agrees.
> `layout-contracts.spec.ts` asserts the toolbar readout.


**Measured:** toolbar reads **33%**, status bar reads **50%**, same moment, same canvas.

**Cause** — `apps/motionforge/src/App.tsx:160`:

```ts
const [zoomPercent] = useState(50);   // no setter — a constant, not state
```

passed at `:1348` as `zoom={zoomPercent / 100}`.

The value was written early as a placeholder for a status field. The real zoom lives in the viewport
component and never reaches this variable. It has been frozen at 50% through eleven stages.

**Consequence.** Two numbers on screen disagree about the same quantity. A user who trusts the
status bar sizes something at "50%" and gets 33%. This is worse than an absent readout, because a
hardcoded number looks exactly like a measured one.

**Fix.** Lift zoom into the coordination store (it is already shared state, per Flag E), and have
both the toolbar and the status bar read the same selector:

```ts
const zoom = useSelection((s) => s.viewport.zoom);
```

**Test that would have caught it.** A single assertion comparing the toolbar's string to the status
bar's string after one zoom-in click. It does not exist. Adding it is four lines.

---

### 3.3 HIGH — The empty-state text in the node graph draws on top of its own header

> **RESOLVED — measured.** The root cause was two editors mounted at once: with no attached graph,
> `NodeGraphEditor` rendered its empty state *and* `GraphEditor` rendered its own header and empty
> state, in the same 300 px row. The bottom dock is now either/or — the node editor when the selected
> layer has a graph, the curve editor otherwise.
>
> **After:** one heading, one empty state, one canvas. The node-graph capability is intact: attaching
> a graph reveals the node editor in the same space.


**Measured:** cropped from the screenshot at 400%, two strings occupy the same pixels:

```
GPU preview · frame 0 · Ready · compile 0.8ms
Attach a graph to a layer to edit it here.
```

**Cause** — `apps/motionforge/src/features/graph/NodeGraph.module.css:495`:

```css
.empty {
  position: absolute;
  inset: 0;        /* ← spans the toolbar too */
  ...
}
```

`.empty` is absolutely positioned to fill the panel, but the panel's toolbar (`Node Graph` heading)
is a sibling inside the same stacking context, so the empty-state text centres over the whole panel
including the header row. `NodeGraphEditor.tsx:744` renders it as a plain child of `.root` with no
inset offset.

**Consequence.** Illegible text in the default state of a major surface — this is what a new user
sees the first time they look at the bottom-right of the application. It also reads as a rendering
crash rather than an empty state, which erodes trust in everything else.

**Fix.** Either inset the empty state below the toolbar, or take it out of flow:

```css
.root { position: relative; display: flex; flex-direction: column; }
.toolbar { flex: 0 0 auto; }
.empty { flex: 1 1 auto; display: flex; align-items: center; justify-content: center; }
```

**Test that would have caught it.** A bounding-box assertion: the empty state's rect must not
intersect the toolbar's rect. Cheap, deterministic, and it would have failed on day one.

---

### 3.4 HIGH — The graph panel is taller than the dock that contains it, so 136 px is silently clipped

> **RESOLVED — measured.** The cause was a height measured against the wrong container: the graph
> was `clamp(220px, 38vh, 460px)` — relative to the *window* — inside a dock of a different absolute
> height with `overflow: hidden`. Timeline and graph are now two rows of one grid,
> `minmax(96px, 1fr) / 1px / minmax(140px, var(--graph-h))`, so they always sum to the dock and the
> graph height is the user's drag rather than a viewport guess.
>
> **Before → after:** bottom dock **476 px of content in 340 px → 300 / 300**, stack 300 / 300.


**Measured:** bottom dock is **340 px** (`--bottom-h`), the timeline takes its share, and
`Workspace.module.css` gives the graph `height: clamp(220px, 38vh, 460px)` — at 1000 px viewport
that is **380 px**. Content height inside the dock measures **476 px against 340 px of visible
area**, with `overflow: hidden` on `.bottomArea`.

**Consequence.** The bottom of the graph canvas is cut off with no scrollbar and no indication. On a
taller window the mismatch shrinks; on a shorter one it grows. At 768 px viewport height the graph
gets `max(220, 0.38×768=292) = 292 px` inside the same 340 px dock, so the *timeline* is squeezed
below its own 96 px minimum and the clipping moves rather than resolves.

**Fix.** Make the two surfaces express their sizes as **shares of the dock** rather than as absolute
heights against it:

```css
.bottomStack > :first-child { flex: 1 1 auto; min-height: 96px; }
.bottomStack > :last-child  { flex: 0 1 auto; height: auto; max-height: 55%; }
```

and add the missing invariant test: `dock.scrollHeight === dock.clientHeight` after the graph opens.

---

### 3.5 HIGH — 25 text styles fail WCAG AA contrast in dark theme, 10 in light

> **RESOLVED — measured, in the previous round of this correction.** Tertiary text moved from
> `#757782` to `#9a9ca8`, whose worst pair against any dark surface is **5.46:1** on
> `--mf-surface-4`. A live sweep of the rendered interface found **0 failing text styles in both
> themes** (was 25 dark / 10 light). `tests/unit/token-contrast.test.ts` recomputes 12 token pairs
> from the token file and fails below the floor, so this cannot silently regress.
>
> Contrast is **not** re-litigated in Correction Stage 2.


**Measured** with relative-luminance arithmetic over every visible text node, resolving effective
background through ancestors:

| Theme | Failures | Worst |
| --- | --- | --- |
| Dark | **25** | **3.57:1** (need 4.5) |
| Light | **10** | **3.69:1** (need 4.5) |

The offending colour is `--mf-text-tertiary` = `rgb(117,119,130)` against `rgb(33,34,39)` panel
backgrounds. Every section heading in the right dock — `3D`, `Text`, `Particles`, `Audio`, `Demos`,
`Bindings` — fails, as do all the 10 px descriptive hints and the "Import a project file…" affordance.

**Consequence.** The lowest-information-density surface in the interface — section labels, which are
the navigation for a six-panel column — is the least readable thing on screen. For a low-vision user
this is not polish; the labels are how the column is navigated.

**Fix.** Darken/brighten the tertiary token until the *worst* pairing clears 4.5:1. On `#21222
7`-style panel backgrounds, `#757782` at 3.57 needs to go to roughly `#9a9ca8` (~5.2:1). Light theme
needs `#6c6f7a` on `#e3e4e9` raised to about `#54575f`.

Then **enforce it**: a unit test that walks the token table and asserts every
foreground/background pair the design system permits. Tokens are the right place for this because
the pairing is finite and enumerable.

---

### 3.6 HIGH — Below 960 px the inspector vanishes with no way to get it back

> **RESOLVED — measured.** The docks are drawers below the breakpoint, implemented as grid-track
> collapse plus overlay, with real keyboard reachability.
>
> - Both drawers **start closed**; opening one closes the other (two open drawers at 900 px would
>   leave a 300 px strip of viewport between them).
> - The rail's panel buttons open the left drawer. A rail footer button opens the inspector drawer and
>   exists **only** in compact mode, so it is never a no-op control at desktop width.
> - `Escape` closes; the scrim is a real `<button>` named "Close panel", not a decorative div.
> - Crossing the breakpoint closes the docks on the way down and reopens them on the way up — without
>   the second half, one resize left a desktop layout with no inspector and no splitter handles,
>   because the handles live inside the dock they resize.
>
> **Measured at 900×700:** inspector hidden → "Show inspector" click → inspector visible → `Escape` →
> hidden. **No horizontal scroll** (was 3 px, from a 903 px top bar).
>
> Stated honestly: 900 px is a constrained experience. The product is designed for ≥ 1280 px.


**Measured** at five viewport sizes:

```
1440×900   left ✓  right ✓  bottom ✓   no h-scroll
1280×800   left ✓  right ✓  bottom ✓   no h-scroll
1100×700   left ✓  right ✓  bottom ✓   no h-scroll
1024×768   left ✓  right ✓  bottom ✓   no h-scroll
 900×700   left ✗  right ✗  bottom ✓   H-SCROLL APPEARS
```

`Workspace.module.css:70-79` hides `.leftArea` and `.rightArea` outright at `max-width: 960px`. The
rail still shows five buttons; clicking one changes nothing, because the dock it controls is
`display: none`. There is no drawer, no sheet, no toggle — the panels are simply gone.

**Consequence.** On a 900 px-wide window (a small laptop with browser chrome, a tablet in landscape,
a split-screen editor) the application has **no inspector at all**, so no property can be edited, and
the rail becomes five dead buttons. The brief's OQ-14 decision was "desktop-first, mobile works where
capable" — but this is not "works where capable", it is silent removal at a size that is comfortably
desktop.

**Fix.** Turn the rail into a drawer toggle below 960 px: clicking a rail icon opens the dock as an
overlay sheet over the viewport, dismissible with `Escape`. This is ~60 lines and reuses the existing
dialog primitives. Alternatively, if desktop-only is the honest claim, **state the minimum width in
the UI** instead of silently degrading — but the horizontal scrollbar at 900 px (`scrollWidth 903 >
900`) is a defect either way, caused by a fixed 340 px bottom dock plus the rail.

---

### 3.7 HIGH — Nine panels share one narrow column, so the panel headers are the only landmark

> **RESOLVED — subsumed by §3.1.** With relevant-sections-only there are at most three headings, and
> the inspector's identity row (`name · kind`, with the kind's colour) is the answer to "what am I
> editing" that survives scrolling. The section headings are still the landmarks — but there are no
> longer nine of them.


Left dock = 244 px and right dock = 288 px at 1600 px wide, shrinking to 208/236 at 1180 px. Every
panel heading is 11 px uppercase tertiary-grey text — the same failing colour from §3.5.

A user scanning for "where do I change the blend mode" has six headers at 11 px, at 3.57:1 contrast,
in a 288 px column that scrolls 2.5× the window. There is no icon, no colour coding, no sticky
header: scrolling to the bottom of the Audio panel removes every panel title from view, and the
user cannot tell which panel they are inside.

**Fix.** Sticky panel headers (`position: sticky; top: 0`) so the current context is always named,
plus the contrast fix. Both are small; together they convert the column from "a scroll of unknown
content" into "a stack of named sections".

---

### 3.8 MEDIUM — "Export" means two different things, and one of them was renamed to hide it

> **RESOLVED — renamed by what they produce.** The audit's recommendation was to rename the
> *operations*, not the containers, and that is what was done:
>
> | Was | Now | Produces |
> | --- | --- | --- |
> | Projects → "Export" | **"Package project…"** | a portable `.mfproj` document |
> | Rail → "Export panel" | **"Export media"** | encoded pixels |
>
> Neither label now contains the word the other needs, so neither requires opening to find out what
> it does, and the rail entry no longer needs the word "panel" to disambiguate itself.


The left dock's Projects panel has a button **Export** that writes a `.mfproj` package. The tool rail
has a button **Export panel** that opens the render/export panel. They are different operations with
nearly the same label.

**Cause of the current state:** adding the export panel created a second control with the accessible
name "Export". Rather than resolve the ambiguity, the rail entry was renamed to "Export panel"
(matching an earlier precedent where "Layers" became "Layers panel").

**Consequence.** The rename solved the accessibility and test problem, but it did not solve the
*product* problem, which is that "export" now covers both "save a portable project file" and "render
a video". Those are different verbs. A user looking for "save my project somewhere else" will
reasonably try the rail's "Export panel" and find video encoding.

**Fix.** Rename the operations, not the containers: **"Save a copy…"** / **"Package project…"** in
Projects, and **"Export media"** in the rail. Then the containers can keep simple names.

---

### 3.9 MEDIUM — No numeric scrub, no drag-to-change on any number field

> **RESOLVED — and the hard part was the undo rule.** `NumberField` is in `@mf/ui` and the
> inspector's six transform fields use it: label drag-to-scrub with pointer capture and a 3 px dead
> zone, `↑`/`↓` ±1, `Shift` ×10, `Alt` ×0.1, typed entry committed on `Enter`/blur with `Escape`
> reverting, `min`/`max` clamped on every path, `unit` and `precision` as props.
>
> **One undo entry per completed drag** took two fixes, both found by a real drag test rather than by
> reading the code:
> 1. Closing the gesture before the commit sealed it at the last scrubbed value and the commit added a
>    second entry — one undo stepped back 1/100th of a drag.
> 2. Even reordered, the gesture never closed, because with a live `onScrub` the value prop has
>    already caught up, so `commit` correctly does nothing. `NumberField` now owns its own boundaries
>    and fires `onScrubEnd` unconditionally on a completed drag.
>
> `tests/e2e/number-field.spec.ts`: an 80 px drag in ten steps, then one `Ctrl+Z` restores the
> pre-drag value. Opacity is clamped at both ends and asserted.


Every numeric control in the Inspector is a plain `<input>` (`X`, `Y`, `Scale X`, `Scale Y`,
`Rotation`, `Opacity` — confirmed from the live control inventory, which reports all six as
`input:` with no wrapper control). There is no drag-to-scrub on the label, no unit suffix, and no
visible affordance suggesting the value can be manipulated rather than typed.

Professional motion tools make the **label** a drag handle; it is how a position gets tuned by eye
without typing. Its absence is felt on every single adjustment, and rotation/opacity are the two
properties where typing a number is genuinely worse than dragging.

**Fix.** A `NumberField` in `@mf/ui` with: drag on the label (`pointerdown` → `pointermove` delta →
one undo entry on `pointerup`), `↑/↓` ±1 and `Shift+↑/↓` ±10, and `Tab`-friendly focus order. The
single-undo requirement is why this belongs in the coordination layer, not in each panel.

---

### 3.10 MEDIUM — The viewport's empty state is an overlay hint on top of a frame that already reads as empty

> **RESOLVED — both halves.** Notices were `position: fixed; right: 16px` and covered the inspector
> (§3.15); they are now anchored inside the centre column, so they cannot cover either the inspector or
> the timeline. The viewport's guidance sits beside the frame rather than on it, so no decorative
> overlay is drawn over the composition.
>
> **The second half was closed later, and it was the half that mattered.** An empty composition now
> renders `viewport-empty-composition`: a titled panel beside the artboard, with **two real actions** —
> `Add a layer` (the same `addNewLayer` the Layers panel's menu calls) and `Open the sample project`.
> Before that, the viewport told a user their composition was empty and gave them nothing to click,
> which is the audit's own complaint ("a sentence rather than an action") still standing.
>
> Verified by a test that runs the whole loop rather than checking the button exists: guidance visible
> while empty → click → **1 layer in the document** → guidance hidden. Mutation-checked by replacing
> the handler with a no-op, which fails it — a button that renders and does nothing cannot pass.


The centre shows a black composition frame, and inside it centred ghost text. Two empty states are
stacked: the frame says nothing, and the hint says something almost invisible (tertiary grey, same
contrast problem).

When the composition *has* content, the hint disappears — but the user has by then learned that
grey text in the middle of the canvas means "nothing here". Later, any dimmed overlay (an effect
preview, a mask overlay) reads as the same signal.

**Fix.** Put the empty state where empty states belong — in the surface's own body, before content
exists — and give it an action ("Add a shape layer", "Open a project") rather than a sentence.

---

### 3.11 MEDIUM — The bottom dock has no resize handle

> **RESOLVED — but the first version was a defect of its own.** Three real splitters exist
> (`role="separator"`, `aria-valuenow/min/max`, arrows 8 px / `Shift` 32 px / `Home` / `End`, 1 px
> line over a 24 px pointer target).
>
> Measuring them found they were **`1 × 0` px**: each wrapper was a plain block one grid track wide,
> so the handle had zero height. It was in the DOM, focusable, and announced a correct value range —
> and it was impossible to hit. The earlier probe counted separators and passed. Fixed by making each
> wrapper a flex container that stretches its child: the handle is now **1 × 932**.
>
> A drag of 60 px grows the inspector by ~60 px without clipping, and eight `ArrowLeft` presses grow it
> by ~64 px. Both asserted.


The timeline/graph split is fixed by CSS (`clamp(220px, 38vh, 460px)` for the graph, dock fixed at
340 px). The brief's panel-usability criterion expects surfaces that can be given room. The
`View → bottom` collapse exists, but between "340 px" and "0 px" there is nothing.

**Fix.** A one-pixel drag handle between the centre and bottom docks, writing a CSS custom property
on `.body`. It pairs naturally with §3.4's share-based sizing.

---

### 3.12 MEDIUM — Focus order does not follow visual order across docks

> **RESOLVED — and the earlier "resolved" note was wrong.** It claimed "the grid tracks are in that
> order and the DOM order matches them". The tracks did; **the DOM did not.** The right dock was still
> emitted before the bottom dock in `App.tsx`, so tabbing out of the viewport walked the whole
> inspector before reaching the timeline — exactly the defect, still present, described as fixed.
>
> Found by writing the automated focus-order test this note said was missing, and the test failed on
> its first run with `"right" must come after "bottom" in tab order`. The bottom dock's subtree was
> then moved ahead of the right dock's in the source; the CSS was unchanged, because `grid-column`
> and `grid-row` place them explicitly and the visual result is identical.
>
> The test now asserts, from the assembled page: no element uses a positive `tabindex` (which would
> override document order and invalidate the check), and the first focusable element in each dock
> appears in the sequence **rail → left → centre → bottom → right**. It reads `data-dock` attributes
> rather than hashed class names, so a CSS-module rename cannot break it.


The DOM order is: top bar → rail → left → centre → right → bottom → status. Visually the bottom dock
spans left-to-centre, so tabbing from the centre goes **right** (all six panels, ~150 stops) before
it reaches the timeline, which is immediately below the viewport.

With the right dock at 2 333 px and ~150 focusable controls, a keyboard user Tabs through the entire
inspector column to reach the timeline.

**Fix.** Reorder the DOM to match the visual order (centre → bottom → right), or add a roving
`Tab` group per dock plus `F6`-style dock cycling. The latter is the convention in this class of
application and is the smaller change.

---

### 3.13 LOW — The layer row is a single line of text with no thumbnail, colour, or eye icon

> **RESOLVED.** Every layer row carries a kind glyph drawn on the same 16-unit grid as the rest of
> the icon set, coloured by the same `--mf-kind-*` token the inspector's identity row uses, so a
> layer's colour means the same thing in both places. Rows have distinct hover, selected and
> **focus-visible** states — selection fills, focus rings — because the row is focusable.
>
> No thumbnail: a thumbnail that is not reliably the layer's actual content is worse than none, and
> the brief conditions it on reliability.


`LayersPanel.tsx` renders each layer as a row containing its name and a selection marker. There is no
type icon, no per-layer visibility toggle in the row (visibility is in the Inspector), no colour
label, no drag affordance.

**Consequence.** With more than a handful of layers the list is unparseable — every row looks the
same, and the type of a layer must be inferred from its name.

**Fix.** Type icon per kind, an inline eye toggle, and a colour chip. The document already models
visibility, so the toggle is a command call, not new state.

---

### 3.14 LOW — The status bar's "Frame 0 / 300" and the timeline's "0 / 299" disagree in form

> **RESOLVED.** The status bar read `0 / 300` (a frame *count*) while the timeline read `0 / 299` (the
> last frame that exists) — the same composition described two ways, six inches apart. Both now report
> the last frame.


Status bar shows `Frame 0`; the timeline shows `0 / 299` (zero-based, 300 frames). Both are correct
and neither is wrong — but "300" vs "299" for the same composition reads as a bug to anyone who
compares them, which is exactly what a user does when a render stops at a number.

**Fix.** One convention. Show `0 / 299` in both, or show frame count as `1–300` in both.

---

### 3.15 LOW — Notices stack in a fixed bottom-left corner over the timeline

> **RESOLVED.** The notice was `position: fixed` and covered the inspector. It is now absolutely
> positioned inside the centre column, anchored to the bottom-right of the work area and above the
> bottom dock, so it cannot cover the inspector or the timeline regardless of `pointer-events`. A
> dismiss button is attached and named.


The notice card ("IndexedDB — this browser has no writable OPFS…") floats over the bottom-left of the
centre area at `z-index` above the docks, and the only dismiss affordance is a small icon button.

It overlaps the timeline when the bottom dock is expanded. Two notices would overlap each other, and
there is no queue limit visible in the CSS.

**Fix.** A notice rail anchored above the status bar (not over a dock), with a max of 3 and a stack
gap, or move to the status bar's message area which already exists for this purpose.

---

## 4. What is genuinely good, and should not be changed

A critique that only lists faults is not a review. These are load-bearing strengths:

1. **Honest empty states everywhere.** Nothing in the interface claims a capability it does not have.
   The Export panel lists unavailable codecs *with the browser's own reason*. The Media panel says
   "Frame extraction is not part of this build" rather than importing a video and producing nothing.
   This is rare and it is the product's best quality.
2. **The accessibility skeleton is real.** Skip link first, landmark roles (`banner`, `main`,
   `contentinfo`), `aria-label` on every icon-only button (I counted 70 buttons, and the inventory
   shows each one named), `aria-selected` on rail items, live-region notifications.
3. **Timeline zoom and horizontal scroll both exist** (`timelineZoom` in the coordination store,
   driven by the two magnifier buttons in the transport). An earlier draft of this document listed
   this as missing; the control inventory disproved it, and the correction is recorded here rather
   than silently deleted, because a UI review that guesses at absences is worse than no review.
4. **Degradation is visible, not silent.** With no WebGPU adapter the viewport says
   *"No WebGPU adapter was returned. The GPU may be blocklisted or no suitable backend is
   installed."* and the workspace stays fully usable. That is the correct behaviour and it is
   stated in the place the user is looking.
5. **One design-token source.** Light and dark themes derive from the same table; no panel hand-rolls
   a colour. This is why §3.5 is a two-value fix rather than a sweep.
6. **The panel headers follow a consistent grammar** (11 px, uppercase, letterspaced, tertiary) across
   all six right-dock panels and all five left-dock panels — the inconsistency is one of *contrast*,
   not of language.

---

## 5. What the interface is missing entirely (as distinct from broken)

These are not defects — they are absent surfaces. They matter because a reader comparing this
interface to the brief will look for them.

| Missing | Why it matters | Where it would go |
| --- | --- | --- |
| **Tabbed or filtered right dock** | §3.1 — the structural fix | right dock |
| **Layer thumbnails** | §3.13 | Layers panel |
| **Colour picker** | fills are set by preset swatches only (Stage 4 scope) | Inspector |
| **Curve-editing canvas with a real axis** | the graph renders text ("No animation yet") in the default state; the editor exists but is unreachable without keys | bottom dock |
| **Undo history list** | `Control+Z` works; there is no way to see or jump to a step | Edit menu |
| **Preferences surface** | the ⚙ icon opens settings dialog only | top bar |
| **Any responsive treatment below 960 px** | §3.6 | workspace |
| **Onboarding or sample project** | Demos exist inside the Audio panel, which is not where a new user looks | Projects |

---

## 6. Reproducing this document's measurements

Three probe scripts are kept in `tmp/` (with a `tmp/README.md` explaining each). They need the dev
server on `:5199` and a Chromium with the WebGPU flags:

```bash
npx vite --config apps/motionforge/vite.config.ts   # or the running dev server

node tmp/ui-measure.mjs      # §3.1 — the region boxes and the right dock's scrollHeight
node tmp/ui-inventory.mjs    # §1   — control inventory; writes tmp/ui-right.png
node tmp/ui-nogpu.mjs        # §4.3 — behaviour with no WebGPU adapter
```

The contrast and responsive measurements in §3.5 and §3.6 were taken with one-off scripts that are
**not** kept. Both are short enough to rebuild from this description:

- **Contrast:** walk every text-bearing element, resolve its effective background by climbing
  ancestors to the first non-transparent `backgroundColor`, convert both to WCAG relative luminance,
  compute `(Lmax + 0.05) / (Lmin + 0.05)`, and compare against 4.5 for normal text and 3 for large
  (≥24 px, or ≥18.66 px bold). Results: **25 dark failures, 10 light**, worst 3.57 and 3.69.
- **Responsive:** load the app at 1440×900, 1280×800, 1100×700, 1024×768 and 900×700; for each,
  read `getComputedStyle` on `.leftArea` / `.rightArea` and compare
  `document.documentElement.scrollWidth` to `innerWidth`. Left and right are `display: none` at
  900 px, and horizontal overflow appears (903 > 900) at exactly that width.

Note that the document itself is the primary evidence: every number here was measured once and
written down. A reader who re-measures and gets a different figure has found a change, which is what
the numbers are for.

**Figures referenced above** (regenerate with `python3 -c "from PIL import Image; im =
Image.open('tmp/ui-right.png'); im.crop(...)..."` if they are missing):
`tmp/ui-right.png` (full 1600×1000), `tmp/crop-overlap.png` (§3.3), `tmp/crop-zoom-toolbar.png` +
`tmp/crop-zoom-status.png` (§3.2), `tmp/crop-bottom.png` (§3.4), `tmp/ui-nogpu.png`, `tmp/ui-light.png`.

## 7. If only three things get fixed

*Written before Correction Stage 2. All three were fixed, and kept here as the record of the
priority order the evidence supported.*

1. ~~**§3.2** — delete the hardcoded zoom.~~ **Done.** `CoordinationState` owns `viewportZoom`; the
   toolbar, the status bar and the viewport all read the same value. Measured 33 % everywhere.
2. ~~**§3.3** — the overlapping node-graph text.~~ **Done.** The bottom dock renders the node editor or
   the curve editor, never both, so there is one heading over one canvas.
3. ~~**§3.1** — filter the right dock by selection kind.~~ **Done.** The defect was
   `availabilityFor(null)` returning everything; the inspector now renders only applicable sections.
   Content 1436 → 932 px in a 932 px dock.

### What the next three should be

The three highest-damage items *remaining* are all outside this brief's scope, and the report says so
rather than pretending otherwise:

1. **H-9 — no antialiasing anywhere in the renderer.** Hard edges are a virtue for exact comparisons
   and a defect in output. Fixing it changes both the GPU pipeline and the CPU reference, so it is a
   renderer change, which this brief excludes.
2. **H-11 — a second `GPUDevice` on the main thread** for the 3-D viewport. It works, and it is a
   device-contention risk that the correction has now measured more than once.
3. **H-7 / H-8 — audio analysis truncates at 120 s while import allows 600 s, and grids are keyed per
   asset rather than per clip.** Both are user-visible wrongness in the audio engine, not the
   interface.

None of these is a UI defect. The interface's own defect list is closed apart from the two partials
noted in §3.10 and §3.12.

---

## 8. What this document does not claim

- **It is not a description of the current interface.** §1–§2 are the pre-correction evidence.
- **It is not a substitute for the measurements.** Every resolution above names the spec that asserts
  it. Run `npx playwright test tests/e2e/layout-contracts.spec.ts` and the numbers reproduce.
- **It does not claim the functional gate passes.** It does not: seven High defects remain open, all
  in the rendering and audio engines, and `CORRECTION_STAGE_2_REPORT.md` §8 explains why the
  scorecard's defect-density term stays at its floor until that count reaches five.
