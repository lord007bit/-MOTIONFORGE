# MOTIONFORGE — Visual Direction

**Produced by:** `ui-design` **Direction mode**, product-UI track · **Applies to:** Stage 1 shell + Stage 2 workspace
**Status:** decided and applied · **Calibration:** Linear, Raycast, Zed (restraint, dark-first polish, developer-tool austerity)

Direction mode produces a decision set, not markup. This is that decision set, and the record of
what was already right in Stage 1 versus what Stage 2 changes.

---

## 1. Visual thesis

> **A calibrated instrument, not a canvas.** The interface is a dark, low-chroma machined surface
> where the composition is the only lit object and colour is reserved for state. Chrome recedes to
> the point of disappearing; every remaining edge clarifies a boundary a user would otherwise have
> to infer.

Three words: **precise, quiet, dense.** Not friendly, not playful, not "creative-flavoured" — the
tool should feel like it was specified in millimetres.

## 2. Context, user, emotional goal

| Axis | Decision |
|---|---|
| Context | An operator working for hours at a 1920+ viewport, tracking a composition frame by frame |
| User | Motion designers, compositors, animators, VFX artists — experts, impatient with chrome |
| Emotional goal | **Trust through precision.** The user should believe what they see is exact. |
| Personality | Precision/density with developer-tool austerity |
| Layout | Dense grid, fixed docks, one dominant work surface (split list-detail, not a dashboard mosaic) |

## 3. Colour foundation

**Neutral-cool dark, one accent, colour reserved for state.** 4-level contrast hierarchy
(primary / secondary / muted / faint) — no opacity ladders, no fifth grey.

| Role | Rule |
|---|---|
| Surfaces | 6-step neutral ramp (cool bias, ~2% saturation). Elevation is a surface step, never a glow. |
| Borders | 3 weights: subtle (row dividers), default (panel edges), strong (overlay edges). A border exists only where it marks a real boundary. |
| Accent | One cool blue. **Only** for selection, focus, and the primary action. Never decorative. |
| Status | success / warning / danger, each with a text variant. Never the sole carrier of meaning — always paired with a label or icon (`a11y-color-only-meaning`). |
| Viewport | The artboard is the loudest object on screen. Its surround is a distinct token so a dark composition never reads as empty space. |

Stage 1 already had this foundation. **Stage 2 does not change the palette; it extends it** with a
small number of GPU-status roles (see §7) so that device/pipeline state can be shown honestly.

## 4. Typography and information hierarchy

| Level | Role | Treatment |
|---|---|---|
| Data | Frame numbers, timecode, dimensions, byte counts, GPU limits | Monospace, `tabular-nums`. **Only literal, copyable values.** |
| Label | Panel titles, field labels, property names | Sans, 11–12px, sentence case, secondary colour |
| Value | The thing itself | Sans, 13px, primary colour |
| Action | Buttons, menu items | Sans, 13px, 500 weight |

Rules held from the skills:
- **Mono is a signal, not a texture** (`slop-mono-overuse`). It appears on timecode, frame
  counters, dimensions, byte sizes, capability values and the diagnostics readout — never on nav,
  buttons, headings or labels.
- **One case convention: sentence case** everywhere. No uppercase eyebrow labels. The Stage 1
  panel titles used uppercase tracked caps; Stage 2 moves them to sentence case to comply
  (`aesthetic-direction.md`: tracking is a fix for short caps, not a texture).
- Four type sizes total (11/12/13/15 + one 19px display for the About/empty titles). No
  near-duplicate steps (`slop-near-duplicate-scale`).

## 5. Spacing, radius, depth

- **4px grid**, 8 steps: 2, 4, 8, 12, 16, 24, 32, 48. Every gap traces to a step.
- **One radius system**, 3 steps: 3px (controls, inputs, rows), 5px (panels), 7px (overlays).
  Concentric rule honoured: an inner control at 3px inside a 5px panel with 8px padding is not
  concentric-correct by formula, so panel interiors use **flush** controls at the panel edge
  rather than inset cards — avoiding the mismatch rather than faking it.
- **Depth strategy: borders only, plus one overlay shadow.** On a dark surface, layered shadows are
  invisible (product-ui track) — so panels get a 1px edge and only floating overlays (menus,
  dialogs, toasts) get `--mf-shadow-overlay`.
- **No card piles.** A panel is a layout region, not a card. Rows are separated by 1px rules at
  the subtle weight; spacing carries the rest.

## 6. Panel, dock and viewport language

- **Docks are regions, not cards.** Header bar (30px) + scrolling body. The header carries the
  title on the left and at most one action on the right.
- **The viewport owns all remaining space.** It never shrinks below a usable minimum; docks
  collapse rather than compress the centre.
- **Splitter handles are 1px rules that widen on hover** — the affordance appears when the cursor
  is over it, so the resting surface stays clean.
- **The artboard is framed, not decorated**: a 1px strong border and one soft ambient shadow. No
  drop-shadowed "floating card" treatment.
- **Panel headers never wrap** and never shift height when their action changes.

## 7. Interaction and focus conventions

| Convention | Rule |
|---|---|
| Focus | One global policy: `:focus-visible` draws a two-ring accent halo. Never removed. |
| Hover | Background step change only. No scale, no lift, no glow. |
| Active/pressed | One step darker than hover. |
| Disabled | Reduced contrast **and** `cursor: not-allowed`; never colour alone. |
| Selection | Accent-soft fill **plus** a 2px accent inset rule — two channels, so it survives colour-blindness. |
| Keyboard | Every action reachable; menus with roving focus; Escape closes overlays; Tab order follows visual order. |
| Status | A dot **plus** a word. A GPU that is initialising says "Initialising", not just an amber dot. |

## 8. Motion

- Two durations only: 90ms (state change) and 150ms (overlay entry). One easing curve.
- Motion is **functional only** — it shows that something changed. No decorative animation.
- Fully disabled under `prefers-reduced-motion`, including the viewport's status transitions.
- **The render loop is not motion design.** Frame progression is driven by explicit frame input,
  never by CSS or wall-clock animation.

## 9. Rules preventing generic dashboard styling

Explicit rejections, checked at audit:

1. **No KPI tiles, no stat cards, no "hero" band.** The work surface is the page.
2. **No gradients, glow, glass or noise** as atmosphere.
3. **No card mosaics.** Panels are regions; rows are rules.
4. **No badges or tags that mark nothing** — a badge must correspond to real state.
5. **No fake chrome**: no fabricated toolbars, no disabled buttons standing in for unbuilt features.
   If a control is not wired, it is not rendered.
6. **No uppercase tracking** as texture.
7. **No second accent.** Status colours are semantic, not accent.
8. **No pulsing "live" dot.** The render status dot animates only when state changes.
9. **Utility copy only.** Panel text describes state or action; no aspirational sentences.

## 10. What Stage 2 changes in Stage 1's visual implementation

Stage 1's structure and tokens were sound; three things did not meet this direction and are corrected:

| Change | Reason |
|---|---|
| Panel titles: uppercase + 0.06em tracking → **sentence case, 12px, 500 weight** | Uppercase tracking on multi-word labels is a slop signal; tracking should fix short caps only. |
| Viewport surround gets its own token (already added late in Stage 1) and the artboard gains a real frame treatment | The composition must be the loudest object. |
| Docks gain **resizable splitters** with hover affordance and keyboard support | Stage 1 had toggle-only collapsing; Stage 2 requires real resize behaviour. |
| Diagnostics panel is promoted from a shelf in the rail to a first-class dock panel | GPU state is now real state a user must be able to read. |
| Status bar gains GPU/renderer status as a paired dot+word | Renderer state is no longer hypothetical. |

## 11. Quality-bar check

| Quality-bar item | Verdict |
|---|---|
| High density without card piles | Yes — panels are regions, rows are rules |
| One personality across type/colour/radius/language | Yes — cool-neutral precision throughout |
| Every size traces to a token | Enforced — 0 literal colours outside tokens; audit script counts spacing/radius values |
| Hierarchy readable at desktop **and** narrow widths | Docks collapse below 960px; verified at 1280/1600/1920 |
| No default framework look | No CSS framework used at all; all tokens hand-specified |
| States: hover, focus, pressed, disabled, loading, empty, error | All present; empty/error/loading are real states, not placeholders |
| Stable control dimensions | Fixed control heights; labels do not change height |
| Assets show the actual product | Screenshots are of the running app; no mock imagery anywhere |
| Compatible with category, not copied | Calibrated against Linear/Zed, not imitating any editor's identity |
