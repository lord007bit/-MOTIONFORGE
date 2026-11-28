# MOTIONFORGE — Design System

**Written:** 2026-11-02
**Applies to:** Correction Stage 2 and onward.
**Source of truth:** `apps/motionforge/src/styles/tokens.css` and
`packages/authoring/ui/src/ui.css`. This document explains *why* those files are what they
are and *how to extend them*. Where the two disagree, the CSS wins and this document is a bug.

> **The rule this document exists to enforce.** A literal colour, spacing value, radius,
> duration or font size outside `tokens.css` is a defect. Not a style preference — a defect,
> because it is invisible to the contrast tests and to the theme switch, and it will be the
> thing that breaks when the palette changes.

---

## 1. What this product is, visually

A motion-graphics production environment. The user is looking at this window for hours,
adjusting values by single units, and needs to trust that the numbers they see are the
numbers in the document. The visual system therefore optimises for **legibility under
prolonged attention**, not for first-impression impact.

That single constraint decides almost everything below:

- **Neutral, low-chroma surfaces.** A saturated interface competes with the artboard, which
  is the thing being judged. The chrome recedes; the composition does not.
- **Colour means something or it is absent.** Blue is selection and focus. Amber is a
  warning. Red is an error or a destructive action. The eight layer-kind hues identify
  *types*, and nothing else in the interface is allowed to borrow them.
- **Density with air, not airiness.** Professional tools are dense. Density is achieved by
  a disciplined 4 px rhythm and a 4-step type scale, never by shrinking text below 11 px.
- **No depth effects.** Elevation is a surface step plus a 1 px border. No shadows on
  panels, no glass, no blur, no gradient fills.

### What was deliberately rejected

| Rejected | Why |
| --- | --- |
| Glassmorphism / backdrop blur | Destroys text contrast against a moving artboard behind it, and the artboard *is* behind the panels' neighbours. |
| Neon accents, glow | Fights the composition for attention; glow also implies emissive value the renderer does not have. |
| Gradient dashboard styling | Signals "analytics product", not "production tool"; gradients also fail contrast determinism. |
| Radii above 7 px | A 12 px radius on a 24 px-tall row is a pill, and pills read as marketing chrome. |
| Uppercase, letter-spaced section labels | Legible in a marketing page; a scanning tax in a tool with 40 labels. Removed in Stage 2. |
| A second icon family | Mixed weights read as a collage. Every glyph is drawn on the same 16-unit grid. |
| Drop shadows for focus | Would vanish on the light theme's white surfaces. Focus is a 2 px ring token. |

---

## 2. Colour

### 2.1 The surface ramp

Five steps plus a sunken variant and a viewport surround. Depth is expressed by *which step a
region sits on*, never by shadow.

| Token | Dark | Light | Used for |
| --- | --- | --- | --- |
| `--mf-surface-sunken` | `#0b0b0d` | `#e9e9ed` | Wells: timeline track background, graph canvas |
| `--mf-surface-0` | `#101012` | `#f4f4f6` | The shell background, dock gaps |
| `--mf-surface-1` | `#151517` | `#fafafa` | Dock bodies, panels |
| `--mf-surface-2` | `#191a1d` | `#ffffff` | Raised rows, inputs, menu surface |
| `--mf-surface-3` | `#202126` | `#f0f0f3` | Hover on a surface-2 element |
| `--mf-surface-4` | `#26272d` | `#e6e6ea` | Active/pressed, and the worst case for text contrast |
| `--mf-viewport-surround` | `#1c1d21` | `#dcdde2` | The field the artboard floats on |

The light theme **inverts the ramp's direction**: in dark, higher numbers are lighter and
closer; in light, higher numbers are *darker* and closer. This is intentional. "Surface 3 is
more elevated than surface 2" holds in both themes even though the luminance relationship
flips. Any component that hardcodes a direction rather than a step will look wrong in one
theme; that is the signal to use the step.

### 2.2 Text hierarchy

Four levels, each with a job. Using a level outside its job is how a hierarchy dissolves.

| Token | Job | Dark | Light |
| --- | --- | --- | --- |
| `--mf-text-primary` | Values, names, the thing being edited | `#ececf1` | `#16171a` |
| `--mf-text-secondary` | Labels, column headers, inactive controls | `#a3a5b0` | `#4d4f58` |
| `--mf-text-tertiary` | Hints, units, metadata, section eyebrows | `#9a9ca8` | `#5f6269` |
| `--mf-text-disabled` | Genuinely unavailable, with a reason nearby | `#54565f` | `#a0a2ac` |

**`--mf-text-tertiary` was `#757782` and was changed.** At `#757782` it scored 3.16:1 on
`--mf-surface-4` — below the 4.5:1 floor — on the exact token used for every inspector
section heading. The least information-dense surface in the product was its least readable.
`#9a9ca8` clears AA against all six dark surfaces with the worst pair at **5.46:1**. See §7
for the test that now prevents a regression.

Disabled text is the one level that *may* miss AA — that is what disabled means — but only
when the interface also explains why. A disabled control with no explanation is a dead end,
and dead ends are what this correction stage exists to remove.

### 2.3 Semantic colour

| Token family | Meaning | Dark | Light |
| --- | --- | --- | --- |
| `--mf-accent` | Selection, active tool, focus, primary action | `#5b8ff9` | `#2f6fd0` |
| `--mf-success` | A completed operation | `#3aa46a` | `#1f8a55` |
| `--mf-warning` | Degraded but working; a caution | `#d9a441` | `#a8720f` |
| `--mf-danger` | Failure, or an action that destroys work | `#e0645a` | `#c0392f` |

Each semantic family has three companions — `-text`, `-bg`, `-border` — because a status
badge needs a readable foreground, a tinted background and an edge, and deriving two of
those with `color-mix()` at the call site is how a palette drifts. The `-text` variants are
the ones used on tinted backgrounds and are measured against those backgrounds.

Colour never carries meaning alone. Every place a semantic colour appears there is also a
word or a glyph: status badges read `Ready` / `Failed`, not just green or red.

### 2.4 Layer-kind identity

Eight hues identify layer types. They are the only decorative colour in the product, and
they are constrained to two roles: the layer row's kind glyph and the inspector's identity
row. Nothing else may use them.

| Token | Dark | Light | Assigned to |
| --- | --- | --- | --- |
| `--mf-kind-shape` | `#7f9bd1` | `#3f5f9e` | Shape layers |
| `--mf-kind-text` | `#b394d6` | `#6b4494` | Text layers |
| `--mf-kind-particle` | `#d1a06a` | `#8a5a1c` | Particle systems |
| `--mf-kind-scene3d` | `#6fb3a8` | `#2b6d63` | 3D scenes |
| `--mf-kind-image` | `#9aa85f` | `#5d6b25` | Image layers |
| `--mf-kind-solid` | `#8d909c` | `#555863` | Solid layers |
| `--mf-kind-group` | `#a08b73` | `#6d5942` | Groups |
| `--mf-kind-composition` | `#c4839b` | `#8c4a62` | Composition references |

Each is chosen to clear **3:1 against `--mf-surface-1` and `--mf-surface-2`** in its theme,
the WCAG 2.2 non-text contrast floor, because a kind glyph is a graphical object conveying
information. The light values are substantially darker than the dark values for the same
reason `--mf-text-primary` flips: the background luminance reversed.

The hues are deliberately desaturated. They must be distinguishable from each other at 16 px
without becoming the loudest thing on the screen, and they must survive beside `--mf-accent`
without being mistaken for a selection.

---

## 3. Type

### 3.1 Scale

| Token | Size | Line height | Used for |
| --- | --- | --- | --- |
| `--mf-font-size-xs` | 11 px | 1.45 | Units, metadata, badge text, ruler numerals |
| `--mf-font-size-sm` | 12 px | 1.5 | Body text, field values, menu items, hints |
| `--mf-font-size-md` | 13 px | 1.45 | Panel titles, section headings, primary labels |
| `--mf-font-size-lg` | 15 px | 1.35 | Dialog titles, the project name |
| `--mf-font-size-xl` | 19 px | 1.25 | Empty-state headings only |

11 px is the floor. A layout that only fits by going below it is a layout problem, and the
correction stage fixed the layout instead: the bottom dock's clipping came from a `clamp()`
height measured against the wrong container, not from type that was too large.

### 3.2 Families

| Token | Family | Job |
| --- | --- | --- |
| `--mf-font-ui` | System UI stack | Everything that is interface |
| `--mf-font-mono` | System mono stack | Numbers, timestamps, file sizes, IDs |

**Mono is for data, never for labels.** Tabular figures in the mono face are what stop a
column of frame numbers or durations from jittering as values change. A label in mono is a
choice to make prose look like code, and this product does not do that.

### 3.3 Weight and case

Three weights: 400 (body), 500 (labels and headings), 600 (selected state emphasis only).

**No uppercase, no letter-spacing on labels.** The previous design used
`text-transform: uppercase; letter-spacing: 0.04em` on section headings and kind badges.
Uppercasing destroys word shape, which is the thing skilled readers use for scanning, and
it makes every heading the same rectangle. Sentence case now, everywhere, with hierarchy
carried by weight and colour instead.

---

## 4. Space and shape

### 4.1 The 4 px grid

`--mf-space-0` through `--mf-space-7` = 2, 4, 8, 12, 16, 24, 32, 48 px. Every margin,
padding and gap is one of these, or a documented `1px` for a hairline. 2 px exists only for
optical nudges inside a control.

Spacing expresses **grouping**, not decoration. Items in one group share a tighter step; the
gap *between* groups is two steps larger. If a panel needs a rule to show where a group ends,
the spacing was wrong.

### 4.2 Radii

| Token | Value | Applied to |
| --- | --- | --- |
| `--mf-radius-sm` | 3 px | Inputs, buttons, badges, menu items |
| `--mf-radius-md` | 5 px | Panels, cards, popovers |
| `--mf-radius-lg` | 7 px | Dialogs and sheets only |

Concentric rule: an inner element's radius is the outer radius minus the padding between
them, floored at 3 px. A 5 px panel with 8 px padding holds 3 px controls, not 5 px ones —
matching radii at different sizes is what makes a layout look assembled from parts.

### 4.3 Borders

Three weights, all 1 px:

- `--mf-border-subtle` — a separator inside one surface (between list rows).
- `--mf-border` — the edge of a region (panel outline, input border).
- `--mf-border-strong` — an edge that must survive on top of another border (popover, focused
  input in some contexts).

A border is a structural statement. Decorative rules — the kind that a designer adds to make
a screenshot look organised — are not used, and the Stage 2 pass removed several.

---

## 5. Interaction states

Every interactive element defines all six. A control missing any of them is incomplete.

| State | Treatment | Notes |
| --- | --- | --- |
| **Default** | Surface step + `--mf-border` | |
| **Hover** | One surface step up | Pointer only; never the sole signal for anything |
| **Pressed / active** | `--mf-surface-4`, plus `aria-pressed` or `data-active` | Persisted state must be reflected in ARIA, not only in CSS |
| **Selected** | `--mf-accent-soft` fill + `--mf-accent-border` edge + weight 600 | Distinct from focus |
| **Focus-visible** | `--mf-focus-ring`: 2 px offset ring in `--mf-accent` | Keyboard only; never removed |
| **Disabled** | `--mf-text-disabled`, no hover, `cursor: not-allowed`, reason nearby | |

**Selection and focus are different states and are drawn with different devices.** Selection
fills; focus rings. A row that is both shows both. Conflating them is how a keyboard user
loses their place after a mouse click changes the selection without moving focus.

### Motion

| Token | Value | Used for |
| --- | --- | --- |
| `--mf-dur-fast` | 90 ms | Hover, chevron rotation, toggle |
| `--mf-dur-base` | 150 ms | Disclosure expand, notice entry |
| `--mf-ease` | `cubic-bezier(0.2, 0, 0.15, 1)` | Everything |

Motion confirms a state change that already happened. Nothing animates on load, nothing
loops, and every duration is short enough to be perceived as responsiveness rather than as
animation. All of it is disabled under `prefers-reduced-motion: reduce`.

---

## 6. Component contracts

The shared components live in `@mf/ui` (`packages/authoring/ui`). Their contracts are
deliberately narrow — a component that takes a `style` escape hatch stops being a system.

### `Panel`
`title`, `actions`, `flush`, `labelledBy`, `className`. A `flush` panel provides no body
padding so its children (lists, canvases) can reach the edges. Note: `Panel` has **no**
collapsible or tab support — that was added deliberately in `InspectorShell`, not here,
because collapsing is an inspector concern and the Panel is used elsewhere without it.

### `NumberField`
The professional numeric control, and the reason `@mf/ui` gained a component in this stage.

- Drag the **label** to scrub; pointer capture means the drag survives leaving the element.
- `↑`/`↓` = ±1 step, `Shift` = ×10, `Alt` = ×0.1.
- Typed entry commits on `Enter`/blur, `Escape` reverts.
- `min`/`max` clamp on every path, including typed entry.
- `unit` and `precision` are explicit props, so `°` and `%` are data, not string concatenation
  at the call site.
- **One undo entry per completed drag.** The drag opens a gesture on `pointerdown` and closes
  it on `pointerup`; each intermediate value is applied to the live document so the viewport
  updates during the drag, but only one history entry results. This is why the component
  takes `onBeginGesture`/`onEndGesture` rather than a single `onChange` — the one-undo rule
  cannot be implemented by the caller without duplicating the pointer bookkeeping.

### `Menu`
`role="menu"` with real roving focus: `Enter`/`Space` opens and focuses the first item,
`↑`/`↓`/`Home`/`End` move, `Enter` activates, `Escape` closes and restores focus to the
trigger, outside pointerdown closes. Rendered as buttons rather than an ARIA
`aria-activedescendant` composite so it works without a popover polyfill.

### `Splitter`
`role="separator"` with `aria-orientation`, `aria-valuenow`/`valuemin`/`valuemax`, and
keyboard control (`←`/`→` or `↑`/`↓` = 8 px, `Shift` = 32 px, `Home`/`End` = the bounds).
The 1 px visible line sits inside a 5 px hit area — a 1 px drag target is not a control. The
`invert` flag exists for splitters that grow rightward or upward, where the pointer delta
has the opposite sign to the size being changed.

---

## 7. How the system is enforced

These are executable, not aspirational.

| Test | What it prevents |
| --- | --- |
| `tests/unit/token-contrast.test.ts` | Any token pair dropping below 4.5:1 (text) or 3:1 (non-text) in either theme. Recomputes relative luminance from the token file itself. |
| `tests/unit/number-field.test.tsx` | `NumberField` clamping, keyboard steps, unit/precision, and the one-undo-per-drag rule. |
| `tests/e2e/zz-work.*` (renamed to `layout-contracts.spec.ts`) | Measured dock geometry, no clipping, no horizontal overflow at each supported viewport. |
| Dependency-cruiser config | `@mf/ui` may not import from `apps/`; the token file may not be bypassed by a literal colour in a shared component. |

A palette change that breaks a ratio fails CI before it reaches a screenshot. That is the
point: contrast is a property, not a review opinion.

---

## 8. Extending the system

1. **Need a colour?** Find the semantic job first. If it is new, add a full family
   (`X`, `X-text`, `X-bg`, `X-border`) with a contrast note in the same commit. If it is not
   new, you are looking at an existing token and have not found it yet.
2. **Need a size?** Use the nearest step. If nothing is close, the constraint is probably
   wrong — the 4 px grid has survived every panel in this application.
3. **Need a one-off value?** Put it in the component's CSS module with a comment explaining
   why the token scale does not fit. Do not add a token for one caller.
4. **Need a new shared component?** Only if two *unrelated* features need identical
   behaviour. `NumberField` qualified because the inspector, the graph and the scene panel
   all scrub numbers. The inspector's disclosure did not qualify — it is one component's
   concern and lives in `InspectorShell`.

---

## 9. Known limits of this system

Stated honestly, because a design system document that claims completeness is not useful.

- **One viewport family is truly supported: desktop, ≥ 1280 px.** Between 960 and 1280 the
  layout is functional but the centre viewport gets narrow. Below 960 px the docks become
  overlay drawers — a real, keyboard-reachable drawer, not the `display: none` that was
  there before — but a motion-graphics application at 900 px wide is a constrained
  experience, and this document does not pretend otherwise.
- **No density setting.** The 4 px grid and the type scale are fixed. A compact mode was
  considered and rejected as scope: it would double every spacing decision for a benefit no
  measurement in this project demonstrated.
- **The light theme is not a tint of the dark theme.** It has its own ramp and its own kind
  hues, which is more work to maintain but is the only way both themes pass contrast. Any
  future theme needs the same treatment, not a filter.
- **The layer-kind palette is at its comfortable limit.** Eight hues that must all be
  distinguishable from `--mf-accent` and from each other is close to the ceiling; a ninth
  layer kind should reuse an existing hue with a different glyph rather than adding a ninth
  colour.
