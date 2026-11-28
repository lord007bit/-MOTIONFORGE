# `tmp/` — evidence and reproduction scripts

This directory holds the scripts and screenshots that produced the measured claims in
`docs/audit/`. It is **not** a scratch pad: everything here either generates a number quoted in an
audit document or is a screenshot reproduced in one.

## Why it lives in the repository

Every figure in the audit set — the UI geometry, the contrast counts, the 3-D blank-viewport
measurement, the export colour counts — came from running something. Keeping the runner next to the
claim means a future reader can re-derive the number instead of trusting it.

## Requirements

A dev server on **:5199** and Chromium launched with:

```
--enable-unsafe-webgpu --enable-features=Vulkan --use-vulkan=swiftshader
--use-angle=swiftshader --no-sandbox
```

`node tmp/ui-measure.mjs` and friends assume that server. The Playwright suites in `tests/e2e/` do
**not** depend on this directory — they build and serve their own bundle.

## What each file is

| File | Produces |
|---|---|
| `ui-measure.mjs` | the layout geometry in `UI_UX_STRUCTURE_AND_PROBLEMS.md` §2 (rail 44, left 244×591, centre 1019×591, right 288×932/2333, bottom 1264×340) |
| `ui-inventory.mjs` | the control inventory — every button, input and select reachable from the shell |
| `ui-shot.mjs` | `ui-shot.png` |
| `ui-light.png` | light theme, used for the light-mode contrast pair |
| `ui-right.png` | right-dock stack, used for defect **C-4** (2 333 px column) |
| `ui-nogpu.mjs` / `ui-nogpu.png` | the app with no WebGPU adapter — evidence for the honest-degradation claim |
| `crop-overlap.png` | node-graph empty state overlapping its header — defect **H-1** |
| `crop-bottom.png` | bottom dock clipping — defect **H-2** |
| `crop-zoom-status.png`, `crop-zoom-toolbar.png` | the two disagreeing zoom readouts — defect **C-1** |
| `3d-viewport-open.png`, `3d-in-main.png`, `3d-canvas-crop.png` | the 3-D panel before Correction Stage 1 — a grid and a `Ready.` caption over zero draw calls (defect **CS1-3 / F-11**) |
| `probe-vp3d.mjs` | drives the 3-D panel and dumps the canvas's own pixel statistics |
| `probe-console.mjs` | captures console output from a driven session |
| `repro-3d-blank.mjs` | reproduces the blank 3-D viewport |
| `repro-3d-export.mjs` | reproduces the 3-D export omission; counts distinct colours in the written PNG |
| `repro-3d-layered.mjs` / `.png` | 3-D composited over a 2-D layer — the 5-colour case quoted in `CORRECTION_STAGE_1_REPORT.md` §1.1 |
| `repro-3d-preview.mjs` | drives the composition preview with a 3-D layer present |
| `repro-3d-viewport.mjs`, `repro-3d-viewport2.mjs` | two attempts at the viewport probe; the second is the one that produced the 381 500 / 18 906 px measurement |
| `repro-3d.png` | exported 3-D frame, before the fix (1 colour) |
| `repro-particles.mjs` | particle ink measurement quoted in the Stage 8 retro (355 → 495 → 501 → 485 px) |

| `after-ruler-dark.png` | The timeline ruler after the H-3 structural fix — tick labels legible on the ruler surface. Used to rule out the "probe artefact" theory before it was disproved |
| `after-right-dock-dark.png` | The right dock after the contrast token retune |

## Housekeeping note

Two scripts are superseded duplicates rather than distinct evidence (`repro-3d-viewport.mjs` and
`repro-3d-viewport2.mjs`, `repro-3d-layered.mjs` and its PNG). They are kept because deleting one
half of a before/after pair makes the other unverifiable. Nothing here is generated output that could
be rebuilt cheaply — the PNGs are from a SwiftShader session and are not reproducible byte-for-byte.
