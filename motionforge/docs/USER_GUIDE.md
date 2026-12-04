# MotionForge user guide

A short guide to making a piece of motion graphics in MotionForge, from an empty project to an
exported file. For what each feature can and cannot do, see the [README](../README.md) ("What
works today" and "Known limitations").

## Before you start

- **Running it yourself**: [`SETUP_AND_GPU_PERFORMANCE_GUIDE.md`](SETUP_AND_GPU_PERFORMANCE_GUIDE.md)
  covers installing, launching and checking WebGPU.
- **Use a desktop Chromium browser with WebGPU** (Chrome or Edge, current release). MotionForge
  has no fallback renderer: without WebGPU the viewport says "GPU unavailable", gives the reason,
  and nothing draws. Firefox and Safari are not supported.
- Projects are saved in the browser (IndexedDB). If the browser refuses storage, MotionForge says
  so and keeps working in memory; write a `.mfproj` package (**Project** on the tool rail → **Package project…**) before
  closing the tab.
- One tab owns a project at a time. A second tab shows that another tab owns it and does not save
  over it; reloading after the first tab closes takes it over safely.

## The workspace

| Area | What it holds |
|---|---|
| Top bar | The application menu (File, Edit, View, Help), the project name and its save state, and buttons for new, open, save and the theme |
| Tool rail | The far-left column: Project, Media, Layers panel, Appearance and Export media |
| Left | Layers panel (the layer stack of the active composition), compositions and imported media |
| Centre | Composition tabs with the precomp path, and the viewport: the composition at the playhead. A 3D layer opens its own 3D viewport |
| Right | Inspector: the selected layer's properties, effects, masks, text, particles, 3D objects |
| Bottom | Timeline (layer bars, keys, markers, work area) and the graph editor (curves) |

Hide or show the panels from **View** (`Mod+1` left, `Mod+2` right, `Mod+3` bottom, `Mod+4`
graph editor; `Mod` is Ctrl, or ⌘ on a Mac). **View → Reset panel layout** restores the default
sizes. Drag a splitter to resize a panel, or focus it and use the arrow keys.

The **command palette** (`F1`) runs any command by name, and **Help → Keyboard shortcuts**
(`Shift+?`) lists every shortcut by panel. **Help → About MOTIONFORGE** shows the version and links
the licences of the open-source software and fonts MotionForge includes.

On a narrow window (down to 320 CSS px) the side panels become drawers, opened from the tool
rail and closed with Escape; everything stays reachable.

**Appearance** (tool rail) holds the theme and, under **Preferences**, *Keep notifications until
I dismiss them*. Informational notices otherwise fade after 5 seconds; errors always stay until
dismissed. The setting is remembered in this browser.

## A first composition

1. **File → New project** (`Mod+N`). A project starts with one composition. Change its size,
   frame rate and duration in **Composition settings** (`Mod+K`).
2. **Add a layer** from the Layers panel's **Add layer** menu: rectangle, ellipse, text, particle
   system, 3D scene, group or solid. Images come in through **Import image…** and the media
   library; a node graph is added to a layer from the inspector. To try things out first,
   **Open the sample project** from the empty viewport or the Project panel.
3. **Select the layer** in the Layers panel or by clicking it in the viewport. Move, scale and
   rotate it with the viewport handles, or type values into the inspector's Transform fields.
   Number fields take a value on **Enter** or when you leave the field; a field's label can be
   dragged, or use the arrow keys (Shift for ×10).
4. **Animate it.** Move the playhead, then press a property's stopwatch to add a key; change the
   value at another frame to add the next one. Keys appear in the timeline. Select keys and press
   `F9` to ease them, or shape the curve in the graph editor.
5. **Add effects.** In the inspector, open the layer's effect stack and add an effect (Gaussian blur,
   directional blur, glow, drop shadow, gradient ramp, fill, tint, brightness and contrast, hue and
   saturation, levels). Every parameter can be keyed. The **Effect presets** row adds ready-made
   looks (Soft glow, Neon, Duotone, Sunset ramp, Soft shadow), and each effect has presets of its own.
6. **Play it back** with the transport in the timeline. `L` toggles looping, and `B` / `N` set the
   work area to the playhead.

Every change is one step in the history: **Edit → Undo** (`Mod+Z`) and **Redo** (`Mod+Shift+Z`).
A drag is a single undo step. Projects autosave; `Mod+S` saves now.

## Layers and compositions

- **Masks** (add, subtract, intersect, with feather) and the **blend mode** (normal, multiply,
  screen, add, difference, overlay) are set in the inspector's effect stack. **Track mattes**
  (alpha, luma, and their inverses) are set from the layer row's actions menu.
- **Precompose** (the layer actions menu) moves the selected layers into a new composition and
  places it as one layer. `Mod+Enter` on a precomp layer opens its composition; the path above the
  viewport goes back.
- **Group** with `Mod+G`, ungroup with `Mod+Shift+G`. Lock with `Mod+L`. `Shift+F10` opens a
  layer's actions menu from the keyboard.

## Text

Type into the Text panel; choose a font, size, alignment, colour and an animation preset. Six Noto
families ship with the app (Sans, Serif, Mono, Arabic, Devanagari, Hebrew) and you can import your
own font files. If a project uses a font this browser does not have, the text is drawn in Noto Sans
and the inspector says which font was replaced; nothing is silently dropped.

## Node graphs

A layer can take its pixels from a node graph (**Add node graph** in the inspector). Open the graph
editor's canvas, add nodes, and connect ports by dragging or with Enter/Space on a port. Number and
colour parameters have a stopwatch like any property. **View on canvas** shows a node's output in
the viewport. Graphs run on the CPU, so an animated graph re-executes every frame and is slower to
scrub than other layers.

## Audio

Import an audio file in the Audio panel. Clips belong to the active composition, show a waveform,
and are mixed into playback and export. A property can follow the audio level through an audio
binding.

## 3D

Add a 3D scene layer, then add primitives, lights and cameras, or **Import 3D model…** (glTF or
GLB, including Draco- and meshopt-compressed files; caps are 32 MB, 500k triangles, 256 meshes, 16
textures). A model's animation clip plays with the frame: choose the clip, speed, start frame and
looping in the inspector. **Import HDR environment…** (`.hdr` or `.exr`) lights the scene, and the
scene's tone mapping (ACES Filmic, AgX, Neutral, Reinhard, or none) and exposure control how bright light rolls off.

In the 3D viewport: click to pick (Shift-click adds), drag the gizmo to move, rotate or scale. From
the keyboard, with the 3D view focused: arrows orbit, Shift+arrows pan, `+` / `-` dolly. The
**focus** button frames the selection, and the view presets (perspective, front, right, top) and
the gizmo's nudge buttons need no drag. Moving the view never changes the document.

## Export

Open **Export media** on the tool rail.

- **Still**: PNG or JPEG of any frame.
- **Sequence**: PNG or JPEG frames, as separate files or one ZIP.
- **Video**: WebM (VP8, VP9 or AV1, with optional Opus audio) or MP4 (H.264, AV1 or VP9, with AAC
  or Opus). The dialog offers only what this browser can encode and says why an option is missing.
- **Range**: the whole composition, the work area, or custom frames. Save settings as a preset.

Every exported file is read back and checked before it is offered. If a layer cannot be drawn,
the export names it and gives the reason, in the same words as the viewport.

## When something goes wrong

- **"GPU unavailable"** in the viewport: WebGPU is unavailable (an unsupported browser, a blocked
  GPU, or a disabled flag). Nothing will draw until it is available.
- **"Unsaved changes were found"** in the Media panel: the last session ended with an autosave
  newer than the last save. **Restore unsaved changes** brings it back; **Keep saved version**
  discards it.
- **A model is refused**: the message names the cap it exceeds or the feature it uses
  (KTX2/Basis textures are not supported; re-export with PNG or JPEG textures).
- **Storage is in memory only**: use **Package project…** in the Project panel (tool rail) to write a
  portable `.mfproj` file before you close the tab.
