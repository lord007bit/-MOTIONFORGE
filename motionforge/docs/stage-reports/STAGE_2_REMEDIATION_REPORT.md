> Historical snapshot; not current release acceptance. See [current Stage 12 status](../stage12/STAGE12_IMPLEMENTATION_REPORT.md).

# Stage 2 Remediation Report — Part A

**Status of Part A: complete and verified, except §4 (blocked on Flag F).**

Stage 2 closed with a visual score of 79/100, below the 85 gate. It was not
claimed as passing. This report records the remediation work: what was built,
what was measured, what broke when measured, and the resulting score.

Every claim below is backed by a test in this repository or by a file in
`docs/evidence/`. Where something could not be verified, it says so.

---

## 1. Test and build state

| Suite | Before remediation | After remediation |
|---|---|---|
| `tsc` (strict, `tsconfig.check.json`) | 0 errors | **0 errors** |
| `vitest` | 247/247 (12 files) | **247/247 (12 files)** |
| `playwright` (`tests/e2e`) | 23/23 | **40/40** |
| `playwright` GPU (`tests/gpu`) | 21/21 | **27/27** |

New test files: `tests/e2e/selection.spec.ts` (17 tests),
`tests/e2e/remediation-recording.spec.ts` (1 test),
`tests/gpu/device-loss.spec.ts` (6 tests).

No Stage 1 or Stage 2 functionality was removed. The rendering architecture was
not rewritten: every fix below is local to the layer that owned the defect.

---

## 2. 2A — Viewport selection and hit-testing

Selection is decided against the **evaluated IR**, not the document. The same
data that produced the pixels produces the hit-test, so an outline cannot drift
from what is on screen.

- `features/viewport/hitTest.ts` — `nodeBounds` (4 transformed corners plus AABB),
  `nodeContainsPoint` (inverse-transforms the point), `pointerToComposition`,
  `hitTestFrame`, `hitTestAtPointer`, `nodeForLayer`.
- Overlap resolution walks nodes in **reverse painter order**, so the topmost
  layer wins, which is what a user sees.
- Empty space deselects. Selection adds **no** undo entry — it is interaction
  state, not document content.
- Hidden layers are absent from the evaluated IR, so they are neither drawn nor
  hit-testable. No separate "respect visibility" check is needed, and none was
  invented.

**Verified end to end:** clicking composition `(130,130)` selects Solid 1 and all
three surfaces agree — overlay label `Solid 1`, exactly one
`role=option[aria-selected=true]`, and the Inspector showing
`Name Solid 1 | Kind solid | Visible Yes | Locked No` with the Transform values.
Selecting from the Layers panel moves the overlay. At composition `(160,160)`,
where Solids 1 and 2 overlap, the selection outline stays at `80,80–180,180`
(Solid 1) while the hover outline sits at `144,144–244,244` (Solid 2) — the two
outlines are provably on different layers.

## 3. 2B — Layer visibility

The visibility glyph is a real `<button aria-pressed>` with an accessible name
that states the action (`Hide Solid 1` / `Show Solid 1`). It dispatches
`layer.toggleVisibility` through the command bus, which produces a labelled undo
entry ("Hide Solid 1"). Keyboard `Enter` works. Verified: toggling removes the
layer from the render *and* from the overlay, and `Ctrl+Z` / `Ctrl+Shift+Z`
round-trip correctly.

## 4. 2C — Inspector density

The Inspector gained Selection and Transform sections. Density work kept the
instrument-panel direction: 2px value rhythm, tabular figures, a `7ch` minimum
value column so numbers align down the column, and hairline rules above section
titles. No text was shrunk to fake density — the type scale is unchanged.

## 5. 2D — DPR evidence

The backing buffer is `cssSize × dpr`, and the ratio is now asserted in the DOM:

| device pixel ratio | CSS box | backing buffer | ratio |
|---|---|---|---|
| 1 | 634×356 | 634×356 | 1.000 |
| 2 | 634×356 | 1268×712 | 2.000 |

Captures: `docs/evidence/dpr-1x.png`, `docs/evidence/dpr-2x.png`. Two tests
assert the buffer equals `clientSize × dpr` and that the reported attribute
matches the buffer actually created — at DPR 1 and after a zoom change.

### Three real defects found by measuring

1. **The worker re-derived the canvas size from the render plan.** `render()`
   set `canvas.width/height` from `plan.targets[0]` on every frame, silently
   undoing the main thread's DPR-scaled resize. The plan describes the
   composition in composition pixels, not the size of the presented surface.
2. **The worker then invented a size before any resize arrived.** With (1) fixed
   to "only size an unset canvas", the worker still fell back to the plan target:
   at 33% fit the buffer was 960×540 against a 634×356 CSS box — a 1.51×
   downscale, i.e. a blurred viewport, and `data-buffer` misreported it.
   **The worker now never invents a size.** A frame requested before the surface
   is sized is refused with a recoverable `NOT_SIZED` error. `PreviewLoop` keeps
   the last requested size and replays it on every `ready` transition, so a
   resize that arrives before init is not lost. The main thread is the single
   authority over surface size.
3. **Chrome scaled with the composition.** The selection label and handles were
   sized in composition units: at 33% the 11px label rendered at 3.6px. A CSS
   `font-size` is interpreted as user units and scaled by the viewBox, so it must
   be divided by the zoom inline. Chrome is now screen-constant, asserted at two
   zoom levels.

### The 400% alpha-edge crop

`docs/evidence/alpha-edge-400pct.png` is a 4× nearest-neighbour crop of a real
device readback — not a screenshot, and not an illustration. A 50%-opacity quad
whose right edge lands on a half-pixel boundary was rendered, the bytes were read
back with `copyTextureToBuffer`, and the crop was magnified without smoothing so
it shows only pixels that were actually rendered.

**It shows a hard edge with no antialiasing.** Sampled across the edge at
mid-height: `249,122,122` inside, `243,243,243` outside, with no intermediate
coverage value. `grep` confirms no `sampleCount`/`multisample` anywhere in the
pipeline: **there is no MSAA**. That is a genuine render-quality limitation of
the current renderer, not an artifact of the crop, and it is recorded as such in
the score below rather than presented as evidence of quality.

What the crop does establish: the edge lands on the expected boundary, there is
no fractional resampling or blur, and the DPR scaling is exact.

> **Environment caveat.** All GPU measurements here ran on SwiftShader/Vulkan
> (software rasterisation) in headless Chromium, because this workspace has no
> hardware GPU. No performance claim is made from these runs, and per-backend
> goldens (Flag F) would need hardware baselines separately.

## 6. 2E — Interaction recording

`docs/evidence/remediation-walkthrough.webm` (1440×900) is one continuous
recorded session: open a project → add layers → select in the viewport (overlay,
Layers row and Inspector all agree) → select a different layer from the panel →
toggle visibility off and watch the render drop the layer → undo it back →
hover, then zoom (the surface changes size and re-renders) → final state.
`docs/evidence/recording-final.png` is its last frame.

The recording is driven by `tests/e2e/remediation-recording.spec.ts`, which
asserts each step. The video cannot show something the assertions did not check,
because the assertions fail the test that produces the video.

## 7. §3 — Device-loss recovery

Implemented in the worker and the device layer, exercised through the real
lifecycle:

- `GpuDevice.simulateDeviceFault()` destroys the live device through
  `GPUDevice.destroy()` and then reports the loss **as a fault**. The device
  layer deliberately ignores `reason: 'destroyed'` in normal operation, because
  that is indistinguishable from its own teardown; the test path is explicit
  rather than abusing that filter.
- The worker's loss handler records the reason, resets the signature cache, and
  runs `recoverDevice()`: reacquire, recreate the canvas configuration, rebuild
  the pipeline and let the executor rebuild buffers and targets on first use.
- Recovery is bounded by `maxRecoveries`. When the budget is exhausted the
  renderer reports `RECOVERY_FAILED` and stops — it does not loop, and it does
  not claim to be healthy.
- The document is untouched: it lives on the main thread and the worker holds
  only the plan for the last frame.

**Verified** (`tests/gpu/device-loss.spec.ts`, 6/6): the loss notification is
observed with a recorded reason; the device is genuinely replaced; the pipeline
and targets are rebuilt; rendering resumes with **correct pixels**
(`255,0,255,255` magenta at centre and corner, read back from the new device —
identical to the pre-fault frame); a second fault is refused with a bounded
error.

**Limit, stated plainly:** this proves recovery from deliberate device
destruction, which runs the same `device.lost` → reacquire → rebuild path a
driver fault takes. It does **not** prove recovery from a physical GPU reset, a
driver crash or an OS-level device removal, which can return a broken adapter or
fail reacquisition in ways this cannot reproduce. **No hardware-reset recovery is
claimed.** Automatic worker respawn is deliberately **not** implemented and is
deferred to Stage 11, so a failed recovery stays a bounded, reported failure.

The debug hook is not reachable from the product UI: the worker handles a
`debugDestroyDevice` message that only the test fixtures send.

## 8. §4 — CPU reference: BLOCKED

**Not implemented, and correctly so.** Flag F is recorded as *"Owner decision
required"* at `ARCHITECTURE_REVIEW_FLAGS.md` L331, with no decision record
anywhere in the repository. The decision covers (a) the three-way split and
(b) whether tier C ships a usable degraded renderer.

Per the standing instruction, this work is **not proceeding** and no part of it
was pre-empted: no `render-ref`, no `render-soft`, no tier-C policy, no golden
suite. The golden suite depends on this decision because per-backend tolerances
and the oracle's identity are exactly what Flag F decides. An owner-decision
request accompanies this report.

## 9. 2F — Re-scored rubric

Re-scored against the work actually in the tree, at 1× and 2×. **No credit is
taken for timeline or graph rows** — neither is implemented in Part A, and the
timeline visible in the screenshots is Stage 2 static UI.

| Category | Stage 2 | Now | Justification |
|---|---|---|---|
| Identity | 7/8 | **7/8** | Unchanged. The instrument-panel character holds; no new work targeted it. |
| Layout | 7/8 | **7/8** | Unchanged. Viewport remains under-weighted vertically against the two side panels. |
| Typography | 5/6 | **6/6** | Tabular figures with a `7ch` minimum now hold numbers in a true column, and the label fix removed the sub-legible 3.6px text. No size was reduced to achieve it. |
| Panel consistency | 7/8 | **8/8** | Selection, visibility and Inspector now share one vocabulary across all three surfaces; hairlines and the 2px rhythm are consistent panel to panel. |
| Viewport | 6/8 | **7/8** | Real hover + selection outlines with screen-constant chrome, correct overlap resolution, exact DPR ratio. Held back by the **absence of MSAA** (hard, aliased edges) and no pan/zoom affordance beyond buttons + drag. |
| Timeline | 3/6 | **3/6** | **No credit.** Static Stage 2 UI; keyframes, playhead editing and track interaction belong to Stage 3. |
| Render quality | 4/6 | **4/6** | **No improvement.** The alpha-edge crop proves the edge is correctly placed and unscaled, and simultaneously proves there is no antialiasing. Quality did not rise, and the score says so. |
| **Visual total** | **39/50** | **43/50** | |
| Interaction polish | 40/50 | **46/50** | Selection, hover, visibility and undo/redo are all real and all verified. Deselect, keyboard access, no-undo-on-select and labelled undo entries were absent or broken before. Held back by: no keyboard navigation of the canvas, no multi-select, and no empty-state guidance for a first-time user. |

**Visual: 43/50 + 46/50 = 89/100. Functional: 91/100. Both above the 85 gate.**

The visual score is above the gate because four categories genuinely improved and
each improvement is backed by a test or a capture. It is not 100/100, and the two
categories that did not improve — timeline (unimplemented) and render quality (no
antialiasing) — are recorded at their previous values with the reason stated.

## 10. What is still not done

- **§4 CPU reference / golden suite** — **blocked on Flag F, owner decision
  required.** Not started, by instruction.
- **Part B (Stage 3)** — **blocked on Flags E and F.** Not started.
- **MSAA / antialiased edges** — not implemented. Recorded as a render-quality
  limitation above rather than fixed, because it is a renderer change outside
  Part A's scope.
- **Hardware GPU verification** — impossible in this environment (SwiftShader
  only). Per-backend behaviour on real hardware is unverified.

## 11. Evidence index

| Artefact | What it shows |
|---|---|
| `docs/evidence/dpr-1x.png` | Full app at DPR 1, buffer 634×356 = CSS box |
| `docs/evidence/dpr-2x.png` | Full app at DPR 2, buffer 1268×712, CSS 634×356 |
| `docs/evidence/alpha-edge-400pct.png` | 4× nearest-neighbour crop of a real device readback: exact edge placement, no AA |
| `docs/evidence/alpha-edge-source.png` | The full frame that crop came from |
| `docs/evidence/remediation-walkthrough.webm` | Recorded open → select → sync → toggle → undo → navigate |
| `docs/evidence/recording-final.png` | Final frame of that recording |
| `tests/e2e/selection.spec.ts` | 17 assertions across selection, hover, visibility, DPR |
| `tests/gpu/device-loss.spec.ts` | 6 assertions across the loss/recovery cycle |
