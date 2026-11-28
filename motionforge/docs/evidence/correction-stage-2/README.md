# Correction Stage 2 — evidence

**Captured:** 2026-11-02, Chromium 131 (headless, SwiftShader), viewport as stated per image.

Everything here is **generated**, not hand-taken. The screenshots come from
`tests/e2e/correction-evidence.spec.ts` and the table from the same file, so the report's claims can
be regenerated rather than trusted:

```bash
npx playwright test tests/e2e/correction-evidence.spec.ts --config playwright.config.ts
```

---

## What each file shows

| File | Shows |
| --- | --- |
| `01-first-run-dark.png` | The empty state, dark theme. Two real entry points: "Create a project" and "Open the sample project". |
| `02-first-run-light.png` | The same screen in the light theme — a separate palette, not a filter. |
| `03-inspector-no-selection.png` | **The critical fix.** Nothing selected: two sections, neither empty. Was six sections, three empty, in a 1436 px column. |
| `04-inspector-shape.png` | A shape selected: Properties + Shape + Audio. No text, particle or 3D editor. |
| `05-inspector-text.png` | A text layer selected: Properties + Typography + Audio. |
| `06-inspector-particle.png` | A particle layer selected: Properties + Particles + Audio. |
| `07-light-theme-workspace.png` | Real content in the light theme — contrast is a property of both palettes. |
| `08`–`12` | The same workspace at 1600×1000, 1440×900, 1280×800, 1100×700, 1024×768. No clipping, no horizontal scroll. |
| `13-900x700-drawer-closed.png` | Below the breakpoint: docks closed, full-width canvas, rail intact. Was `display: none`. |
| `14-900x700-drawer-open.png` | The inspector as a reachable drawer with a scrim. |
| `MEASUREMENTS.md` | The table below, written by the spec. |

---

## Why there is no "before" screenshot

Because a "before" screenshot proves nothing about the code. Every defect in the report was
measured as a number — `scrollHeight` against `clientHeight`, a bounding box, a token contrast ratio
— and those numbers are reproduced by the specs in the table below. A picture of a scrollbar is a
worse argument than `1436 > 932`.

The pre-correction numbers are recorded in `docs/audit/UI_UX_STRUCTURE_AND_PROBLEMS.md`, which was
written from measurements taken before any change was made.

---

## The measurements, and the specs that assert them

| Claim | Value | Asserted by |
| --- | --- | --- |
| Inspector content fits its dock | 932 / 932 px | `layout-contracts.spec.ts` (5 viewports) |
| Bottom dock content fits | 372 / 372 px | `layout-contracts.spec.ts` |
| Centre column keeps working width | ≥ 320 px at every viewport | `layout-contracts.spec.ts` |
| No horizontal page scroll | at 1600 / 1440 / 1280 / 1100 / 1024 / 900 | `layout-contracts.spec.ts` |
| Inspector shows only relevant sections | 2 sections, 0 empty, with nothing selected | `layout-contracts.spec.ts` |
| A splitter drag resizes without clipping | +60 px drag → +~60 px dock | `layout-contracts.spec.ts` |
| A splitter works from the keyboard | 8 × `ArrowLeft` → +~64 px | `layout-contracts.spec.ts` |
| Below 960 px the inspector is reachable | hidden → Show → visible → Escape → hidden | `layout-contracts.spec.ts` |
| One undo entry per completed drag | 80 px drag in 10 steps, 1 × `Ctrl+Z` restores | `number-field.spec.ts` |
| Opacity is clamped at both ends | `5 → 1`, `-3 → 0` | `number-field.spec.ts` |
| Token contrast, both themes | worst pair 5.46:1, 0 failures | `tests/unit/token-contrast.test.ts` (12 pairs) |
| The sample project is real, deterministic and editable | 7 assertions | `tests/unit/sample-project.test.ts` |

---

## Environment caveats, stated

- **The machine has 2 GB of RAM.** Running all 138 e2e tests in one process occasionally OOM-kills the
  Vite preview (`exit code 137`), which surfaces as a spurious failure in whichever spec was running.
  The suites were run in parts for the final gate; a spec that fails only in a full run and passes in
  isolation is contention, and that distinction is recorded rather than blended away.
- **Chromium only.** No `axe` is installed, so accessibility assertions are structural and measured
  (roles, names, `aria-*`, focus visibility, contrast arithmetic) rather than audit-tool output.
- **GPU specs run on SwiftShader.** They need
  `--enable-unsafe-webgpu --enable-features=Vulkan --use-vulkan=swiftshader --use-angle=swiftshader
  --no-sandbox`, which the specs pass themselves.
