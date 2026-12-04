# R1 UX inventory and screenshot baseline

**Captured:** 2026-11-30, renovation stage R1 (no product behaviour changed).
**Purpose:** the visual and structural reference that every later stage (R2–R8) is compared against.
**Capture command** (rerun to refresh; it is a capture tool, skipped in the normal e2e run):

```sh
cd motionforge
MF_CAPTURE_EVIDENCE=1 corepack pnpm exec playwright test --config playwright.config.ts ux-baseline.spec.ts
```

**Environment:** Playwright 1.49.1 with Chromium 131 headless on Linux, WebGPU on SwiftShader. Fonts and
anti-aliasing differ from a desktop browser, so compare *layout and content*, not pixels.

## Screenshot index

All files are in [`docs/evidence/renovation/r1-ux/`](../evidence/renovation/r1-ux/). Spec:
[`tests/e2e/ux-baseline.spec.ts`](../../tests/e2e/ux-baseline.spec.ts). 32 JPEGs, about 2.9 MB.

| State | Dark | Light |
|---|---|---|
| First run (1600×1000) | `dark-1600x1000-first-run.jpg` | `light-1600x1000-first-run.jpg` |
| Sample project, each rail panel, at 1600×1000 | `dark-1600x1000-{project,media,layers,appearance,export}.jpg` | `light-1600x1000-…` |
| Same at 1280×800 | `dark-1280x800-…` | `light-1280x800-…` |
| Same at 1024×768 | `dark-1024x768-…` | `light-1024x768-…` |

The earlier Correction Stage 2 captures (`docs/evidence/correction-stage-2/`, 900–1600 px, inspector per layer kind)
are still valid as history. The spec that makes them now writes to `test-results/` unless `MF_CAPTURE_EVIDENCE=1` is set.

## Structure (as of R1)

| Region | Contents | Source |
|---|---|---|
| Top bar | Brand; File / Edit / View / Help menus; project name and format; save state; new, open, save, theme | `features/workspace/TopBar.tsx` |
| Tool rail | Project, Media, Layers, Appearance, Export (switches the left dock) | `features/workspace/ToolRail.tsx` |
| Left dock | The rail's panel: Project, Media, Layers (add-layer menu, rows with visibility toggle), Appearance (theme, capability table), Export | `features/workspace/*Panel.tsx` |
| Centre | Viewport: zoom −/+, fit, select / move / scale / rotate tools, artboard, status caption (backend, frame, compile time) | `features/workspace/Viewport.tsx` |
| Right dock | Inspector with Selection / Project tabs; selection-aware sections for transform, shape, effects, masks, text, particles, 3D, depth placement, audio | `features/workspace/InspectorShell.tsx` and panels |
| Bottom dock | Transport and timeline (rows only for keyed properties), with the curve graph or the node graph beneath | `features/timeline/`, `features/graph/` |
| Status bar | Status message, dirty flag, storage, frame, zoom, theme | `features/workspace/StatusBar.tsx` |

## Known UX issues at baseline

Earlier audit issues: [`docs/audit/UI_UX_STRUCTURE_AND_PROBLEMS.md`](../audit/UI_UX_STRUCTURE_AND_PROBLEMS.md) (historical,
with Correction Stage 2 resolutions). Below are the issues that matter for the renovation, each mapped to the stage that owns it.
"Seen in" names a baseline screenshot where the issue is visible.

| # | Issue | Status | Seen in / evidence | Stage |
|---|---|---|---|---|
| UX-01 | Only solids can be clicked or dragged in the viewport. Shape, text, particle, graph and 3D layers can't be picked (BUG-02) | **Fixed in R2** (BUG-02): every kind is outlined, clickable and draggable. e2e J1 | `r2-ux/r2-viewport-text-selected.jpg` | R2 |
| UX-02 | Layer content is positioned from its top-left corner (there is no 2D anchor, GAP-02). In the sample project the card and title sit right of and below the centre, even though they are placed at the composition centre | Confirmed visually | `dark-1600x1000-layers.jpg` | R3 |
| UX-03 | No delete, duplicate, reorder, rename, lock or parenting for layers (GAP-01) | Confirmed: `journeys.spec.ts` J1 `test.fail` | `*-layers.jpg` (row has only a visibility toggle) | R3 |
| UX-04 | Timeline rows exist only for properties that already have keys. There is no stopwatch or add-key affordance in the timeline (GAP-04) | Confirmed in code (`TimelineEditor.tsx`) | — | R4 |
| UX-05 | The zoomed-in timeline can't scroll horizontally (BUG-06), and the visible range goes stale on resize (BUG-07) | **Fixed in R2**: scrollbar, Fit, Shift/Ctrl wheel, keyboard. e2e J8 | `r2-ux/r2-timeline-scrolled-to-end.jpg` | R2 |
| UX-06 | At 1024×768 the bottom dock shows about 1½ timeline rows, because the curve graph takes most of the height. The export panel's size field is clipped | **Fixed in R8**: beside the curve editor the timeline keeps three whole layer rows at every size (163 px minimum); beside the node graph editor two rows at a 720 px window, so the canvas keeps 200 px, and three from 749 px, because the default dock grows with the window (372 → 401 px) (R8_RESULTS). e2e `r8-ux` "UX-06" | `r8-ux/light-1024x768-layers.jpg` | R4 / R8 |
| UX-07 | The "Sample project opened" toast covers the lower-right of the viewport until it is dismissed | **Closed in R8, by design**: an informational notice fades after 5 s (the captures are taken inside that window) and errors stay; the fade is now a time limit the user can turn off (BUG-69, SC 2.2.1). e2e `r8-ux` "BUG-69" | `r8-ux/*-1024x768-*.jpg` (inside the 5 s window) | R8 |
| UX-08 | Shortcut labels render with a stray "+" (for example "⌘⇧+Z"), because `formatChord` replaces only the first match (BUG-08) | **Fixed in R2**: `unit/format-chord` | — | R2 |
| UX-09 | Export is limited to WebM and one download per sequence frame. There is no MP4, ZIP, range or presets (GAP-09) | Confirmed | `*-export.jpg` | R7 |
| UX-10 | Transport and viewport-tool icons show as small outlined boxes in these headless captures. The icons are inline SVG (`lib/icons.tsx`), so this may be a headless-rendering artefact | **Not reproduced in R8**: every transport and tool icon draws in the R8 captures (same headless Chromium); no change made | `dark-1600x1000-layers.jpg` (R1, transport row); `r8-ux/dark-1600x1000-layers.jpg` | R8 (verify early) |
| UX-11 | The inspector shows "Composition" twice when nothing is selected (a target chip and a section header) | **Fixed in R8**: with nothing selected the first section is "Overview"; the identity line names the composition. e2e `r8-ux` "UX-11" | `r8-ux/light-1024x768-layers.jpg` | R8 |
| UX-12 | The frame field in the transport is too narrow for three digits, so frame 299 shows as "29" | **Fixed in R8**: the field is sized from the composition's last frame (digits + padding + the number input's spin buttons); it was 6ch, which left two digits. e2e `r8-ux` "UX-12" | `r8-ux/light-1024x768-layers.jpg` | R8 |

## R2 recapture

R2 recaptured the full grid with `MF_UX_STAGE=r2` into [`docs/evidence/renovation/r2-ux/`](../evidence/renovation/r2-ux/),
next to `r1-ux/` with the same file names. Three `r2-*.jpg` captures of the states R2 fixed come from
`tests/e2e/ux-r2.spec.ts`. Index and before/after notes: [`R2_RESULTS.md`](R2_RESULTS.md#screenshots).

## R8 recapture (the release reference)

R8 recaptured the full grid with `MF_UX_STAGE=r8` into [`docs/evidence/renovation/r8-ux/`](../evidence/renovation/r8-ux/)
after its fixes, with the same file names as `r1-ux/`. These 32 images are the **release reference** for 1.0.0-rc.1 (plan R8,
UX track). The R8-owned issues above (UX-06, UX-07, UX-10, UX-11, UX-12) are closed, with tests in `tests/e2e/r8-ux.spec.ts`;
details in [`R8_RESULTS.md`](R8_RESULTS.md).

## How later stages use this

- Each stage that changes UI recaptures with the command above and commits the new JPEGs next to these. The stage report then shows before/after pairs for every panel it touched.
- An issue in this table closes only when the owning stage's report cites a test or a screenshot showing it fixed.
