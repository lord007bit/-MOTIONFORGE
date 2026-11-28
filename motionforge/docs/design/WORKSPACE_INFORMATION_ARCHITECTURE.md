# MOTIONFORGE — Workspace Information Architecture

**Written:** 2026-11-02
**Supersedes:** §1–§2 of `docs/audit/UI_UX_STRUCTURE_AND_PROBLEMS.md` as a description of
the interface *after* Correction Stage 2. The audit's §3 remains the record of what was
wrong and why.

---

## 1. The one-sentence description

**A single canvas in the middle, everything that changes it on the right, everything that
holds it on the left, and everything that moves in time underneath.**

That sentence is the layout. It is also the test: a control that does not fit it belongs in
a menu or does not belong in the product.

---

## 2. The regions

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ TOP BAR   brand · File Edit View Help        project · format    save · theme │  42 px
├────┬────────────────┬──────────────────────────────────┬─────────────────────┤
│ R  │  LEFT DOCK     │                                  │   INSPECTOR         │
│ A  │  200–420 px    │        VIEWPORT                  │   240–480 px        │
│ I  │  (default 244) │        flexible, min 0           │   (default 300)     │
│ L  │                │                                  │                     │
│    │  Projects      │    artboard, centred             │   selection-aware   │
│ 44 │  Media         │    zoom · fit · pan              │   sections, not a   │
│ px │  Layers        │                                  │   stack of panels   │
│    │  Appearance    │                                  │                     │
│    ├────────────────┴──────────────────────────────────┤   scrolls alone     │
│    │  BOTTOM DOCK   120–48 % of height (default 300)   │                     │
│    │  Timeline (min 96) ──────────────── splitter ───  │                     │
│    │  Graph       (140–520, default 260)               │                     │
├────┴───────────────────────────────────────────────────┴─────────────────────┤
│ STATUS BAR   status · storage │ frame · zoom · theme                           │  24 px
└──────────────────────────────────────────────────────────────────────────────┘
```

Three splitters, all real grid tracks:

| Splitter | Between | Range | Keyboard |
| --- | --- | --- | --- |
| Left | rail+left dock and centre | 200 – min(420, 32 % of width) | `←`/`→`, `Shift` 32 px, `Home`/`End` |
| Right | centre and inspector | 240 – min(480, 34 % of width) | `←`/`→` (inverted: dragging left grows it) |
| Bottom | centre and bottom dock | 120 – 48 % of height | `↑`/`↓` |
| Graph | timeline and graph inside the dock | 140 – 520 | `↑`/`↓` |

**Geometry is a 6-column × 3-row CSS grid.** The splitters are their own tracks, 1 px wide,
with a 5 px hit area, not absolutely-positioned overlays. That is why resizing cannot clip:
the browser lays out the centre column from what is left over, rather than the centre being
positioned against a width computed before the dock changed size.

```
grid-template-columns:
  var(--mf-toolstrip-w) var(--left-w) var(--left-split)
  minmax(0, 1fr)
  var(--right-split) var(--right-w);
grid-template-rows: minmax(0, 1fr) var(--bottom-split) var(--bottom-h);
```

The rail and the inspector span all three rows; the bottom dock spans columns 2–4, so it sits
under the left dock and the centre but **not** under the inspector. This asymmetry is
deliberate: the timeline belongs to the composition, not to the selected layer, and keeping
the inspector full-height means a layer's properties stay visible while the user scrubs the
timeline — the single most common motion-authoring gesture.

### Collapse, not hide

Collapsing a dock sets its track to `0` and the adjacent splitter to `0`. The dock is
**removed from the grid, not from the DOM** — its contents keep their state, and the command
that toggles it (`Mod+1`, `Mod+2`, `Mod+3`) works from the keyboard and from the View menu.
A collapsed dock is announced as collapsed by its toggle, which carries `aria-expanded`.

Layout preferences persist in `localStorage['mf.workspace.layout.v1']` — outside the project
document, deliberately. A window arrangement is a property of a person at a machine, not of
a composition; putting it in the document would make opening a colleague's project rearrange
your workspace and would add a document schema change for a preference.

---

## 3. The inspector is the centre of the information architecture

This is the change that most distinguishes the corrected interface from the one the audit
described.

### 3.1 Two scopes, one panel

The inspector has a **scope bar** with two segments: **Selection** and **Project**.

- **Selection** answers "what can I change about the thing I have selected?"
- **Project** answers "what can I change about everything?" — composition settings and audio.

Selecting a layer always returns the scope to Selection. Choosing Project scope and then
clicking a layer moves you back, because a new selection is a new question and the answer
to it is that layer's properties. Staying in Project scope after a click would make the
click appear to do nothing.

The scope is persisted while it is valid, so a user who works in Project scope keeps it
across a reload.

### 3.2 What appears, by selection

| Selection | Sections | Collapsed by default |
| --- | --- | --- |
| **Nothing** | Composition, Audio | Audio |
| **Shape / solid / image / group / composition-ref** | Properties, Shape, Audio | Audio |
| **Text** | Properties, Typography, Audio | Audio |
| **Particle system** | Properties, Particles, Audio | Audio |
| **3D scene** | Properties, 3D scene, Audio | Audio |

"Properties" is the transform every layer has — position, scale, rotation, opacity. It is the
only section that appears for *every* layer, because it is the only thing every layer is.

**Audio appears for every selection and is always last and collapsed.** Audio is project-level
in the document: bindings and analysis belong to the composition, not to a layer, even though
a binding targets one. Presenting it as a layer section would be a lie about where the data
lives. Presenting it collapsed and last means the answer is one click away without being in
the way of the ninety percent of the time that is spent on the layer itself.

### 3.3 The rule that was actually broken

The original interface showed **six panels for every selection**, four of them empty, in one
1436 px column inside a 932 px dock. The instinct is to say "the panels were too tall". The
real defect was the *rule*: `availabilityFor(null)` returned everything, so "nothing is
selected" meant "show every editor".

The corrected rule is the inverse: **nothing selected means no layer editor is available.**
The panel then has nothing empty to show, and the empty-state problem disappears rather than
being styled around.

### 3.4 Sections are disclosures, not a tab bar

Each section is a `<button aria-expanded aria-controls>` inside an `<h3>`, with a
`role="region"` body. Not a tab set:

- Tabs imply mutual exclusion and force a choice before the user knows what is in them.
- Disclosures let a user open Properties and Particles together, which is what happens when
  tuning a particle transform.
- Disclosure is natively keyboard-operable with no roving-focus code.
- The heading level makes them navigable by a screen reader's heading list, which is how an
  inspector of this size is actually traversed.

The body uses `hidden` rather than unmounting, so a half-typed value and a scroll position
survive a collapse, and a closed section's controls leave the tab order.

### 3.5 Panel context is preserved

The identity row at the top of the inspector shows the selected layer's name and kind, with
the kind's colour. It is the answer to "what am I editing" that survives scrolling. Section
open/closed state persists per section id, so switching between two text layers does not
reset which sections were open.

---

## 4. Navigation and the attention cycle

### 4.1 The problem the layout caused

The old interface required a left → right → bottom → left cycle for one edit: find the layer
in the left dock, change a property in the right dock, scrub the timeline at the bottom,
check the layer list again on the left. Four eye movements, two of them full-window.

### 4.2 What changes that

1. **The inspector is narrower and shorter.** 300 px with only relevant sections fits without
   scrolling; the audit measured a 1436 px column. A panel that fits is a panel you do not
   have to hunt through.
2. **The bottom dock does not sit under the inspector.** The timeline stays visible while the
   properties do. Scrub-and-tune becomes one vertical glance instead of a diagonal sweep.
3. **The layer list carries the kind visually.** A coloured kind glyph on each row means the
   "which layer is the text one?" question is answered by looking, not by reading.
4. **Terminology separates the two exports.** "Package project…" and "Export media" no longer
   share a word, so neither requires opening to find out which it is.

### 4.3 Commands reach everything

Every region toggle, undo, save, theme switch and export is in the command registry and
reachable from the application menu with its chord shown. The rail is a *shortcut* to panels,
not the only route: a keyboard user never has to tab through 44 px of icon buttons to change
which panel is showing.

---

## 5. The bottom dock

Two views share it, and they no longer stack:

| State | Shows |
| --- | --- |
| Layer has an attached node graph | **Node Graph** — the node editor for that graph |
| No attached graph | **Graph** — the curve editor for the selected layer's keyframes |

Only one renders at a time. Before this correction both rendered whenever no graph was
attached, producing two headings over one empty canvas and a canvas that could not be used.
The node-graph capability is intact: attaching a graph to a layer reveals the node editor in
the same space.

The dock's internal split — timeline above, graph below — is a real grid row pair inside a
container of known height, so the graph cannot exceed the dock. The previous layout gave the
graph `clamp(220px, 38vh, 460px)` while the dock was 340 px tall, and 136 px of the graph was
clipped with no scrollbar, because a `vh`-relative height inside a differently-sized container
always overshoots.

---

## 6. Narrow widths

Below **960 px** the left dock and the inspector become **overlay drawers**:

- They slide over the centre from their own edge, with a scrim and a close control.
- They are opened by the rail (left) and by a rail action (right), and `Escape` closes them.
- Focus moves into the drawer when it opens and returns to the trigger when it closes.
- The centre viewport keeps its floor width, so the artboard stays visible and pinch/zoom
  still work.

What this replaces: a media query that applied `display: none` to the inspector below 960 px,
which did not remove the inspector from the interface — it removed the user's ability to
reach their own layer properties, with nothing on screen explaining the absence. That was the
worst accessibility defect in the application, and a drawer is the honest fix.

**The limitation is stated rather than hidden:** at 900 px wide this is a constrained
experience. The tool rail, the viewport and the bottom dock all remain functional and the
document can be edited end to end, but the workspace is designed for ≥ 1280 px and the
application does not pretend a 900 px window is the same product.

---

## 7. Where each concern lives

| Concern | Region | Why there |
| --- | --- | --- |
| Layer list, reorder, visibility | Left dock | It is a list of what the composition holds |
| Layer properties, in depth | Inspector | Selected-thing editing, adjacent to the canvas it affects |
| Composition settings, audio | Inspector → Project | Project-level, reached deliberately |
| Playhead, keyframes, curves, node graphs | Bottom dock | Everything with a time axis |
| Render/encode | Left dock → Export media | An output operation, not an edit; must stay visible while it runs |
| Save/package/open/import | Top bar menus | Document-level operations |
| Diagnostics | Left dock → Appearance | Read-only status, not an edit |
| Notices | Centre column, bottom-right, above the dock | Must not cover the inspector or the timeline |

---

## 8. What is deliberately *not* in the interface

- **No decorative overlays on the canvas.** The viewport shows the artboard and the active
  tool's gizmo. A hint that covers the composition is a defect, and the empty-state guidance
  now lives beside the frame rather than on it.
- **No fake controls.** Every button in the corrected interface dispatches a real command.
  Where a capability does not exist, the interface says so in words instead of rendering a
  disabled control with no explanation.
- **No tour.** The first-run screen is a real project screen with a real sample project that
  can be edited and exported. An overlay walking a user through controls they can see is
  worse than a sample that demonstrates them.
