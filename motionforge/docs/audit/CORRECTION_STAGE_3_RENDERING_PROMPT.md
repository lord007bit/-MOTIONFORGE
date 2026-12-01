> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

> **Completion/evidence amendment, 2026-11-03:** Implementation outcomes and scope decisions are in `CORRECTION_STAGE_3_REPORT.md`. The work order below is historical input. Its forecast totals are superseded by the row-derived scorecard; M-10's recovery test already existed; M-13 was already fixed before this completion. The earlier H-9 environment-block diagnosis was invalid, corrected, and H-9 is now implemented in the documented compositor scope. Owner-approved additional UI/audit scope: ADR-0008.

# CORRECTION STAGE 3 — RENDERING WORKSTREAM

> **This is a work order.** It is written the way Correction Stages 1 and 2 were written: a scoped
> statement of what is broken, what "fixed" means, and what evidence will be demanded. It is not a
> wish-list, and nothing here may be closed by describing it.

**Prepared:** 2026-11-02, after Correction Stage 2 closed
**Depends on:** `docs/audit/REMAINING_DEFECTS_AFTER_STAGE_2.md`
**Owner-approved scope decision:** the seven High defects H-7…H-13 are re-scoped from Correction
Stage 2 into this stage. Stage 2 is not blocked by them and they were not in its UI/UX remit.

---

## 0. The situation you are starting from

The product is **77.5 % compliant** with the plan (`REQUIREMENTS_COMPLIANCE_AFTER_STAGE_2.md`).
Everything a user *touches* — inspector, workspace layout, terminology, numeric controls, drawers,
create paths — has been corrected and is covered by tests that were watched failing. `npm run verify`
is green: **1 378 unit tests, 147 e2e, 64 GPU, `tsc` clean.**

What is left is **rendering depth**. The picture is structurally correct and visually wrong in
specific, measurable ways: hard-aliased edges, 3-D that cannot interleave with 2-D by depth, particles
that only run on the CPU, and two effects that exist in the reference and throw in the app.

**The scorecard cannot leave FAIL until fewer than five High defects remain.** There are seven. Every
one of them is in this stage's scope, so this stage is what turns Functional from **72.67** into
**87.67** and the gate into a pass.

---

## 1. The seven defects, restated as requirements

Each line is the acceptance test. If you cannot state which of these you have moved, you have not
started.

| ID | Requirement | What "done" means (measurable) |
|---|---|---|
| **H-7** | Audio analysis must not silently stop before the audio does | Either analysis covers the full imported length, **or** the binding UI states the cut-off at the point of binding. A 4-minute track may not have 2 minutes of frozen values with no explanation anywhere the user is looking |
| **H-8** | Two clips of the same asset must be independently configurable | Analysis is keyed by `(assetId, settingsHash)`. Re-analysing clip A does not change clip B. Proven by a test that does exactly that and reads both |
| **H-9** | The renderer must antialias | A rotated edge produces **intermediate colour values**. Today it produces none — that absence is the defect, so the test asserts the presence of intermediate values, not a golden image |
| **H-10** | 2-D layers must be able to composite **between** 3-D objects by depth | A 2-D layer placed between two 3-D objects must produce a different colour count than the same layer in front of both. Count distinct colours; do not eyeball |
| **H-11** | Device ownership must be honest and, if possible, singular | Either one `GPUDevice` serves both viewports, or the two are documented as two and **budgeted as two**. `requestDevice` calls are instrumented and counted |
| **H-12** | Particles must run on a compute kernel in production | The production path dispatches the kernel; parity against the existing CPU snapshots holds |
| **H-13** | Every effect the reference supports must render in the app | `directional-blur` and `drop-shadow` produce pixels on the GPU path and are added to `EFFECT_CATALOGUE`. Until they are, they stay **out** of the catalogue — the current behaviour is correct and must not regress into offering them |

---

## 2. Workstream R — renderer correctness

### R.1 Antialiasing (H-9) — do this first

The renderer has **no MSAA on the GPU path and no coverage model in the CPU reference**. Edges are
hard in both, which makes the tiled pixel comparisons exact — a virtue for testing, and the reason
nobody noticed.

```
Order of work:
1. Add MSAA to the GPU pipeline (sample count 4; make it a capability probe, not a default
   that crashes on a device without it).
2. Decide the CPU reference's coverage story. render-ref must NOT simply
   ignore MSAA, or the GPU/CPU comparison stops meaning anything.
   `subset.ts` already records that adding MSAA forces this decision — read it first.
3. Re-baseline the tiled comparisons. Expect them to move; they are supposed to.
```

**Do not** close this by widening a pixel tolerance until the tests pass. The defect is that the
edges are hard; a tolerance change would hide exactly the thing being fixed. The new test must
assert that a rotated edge contains intermediate values, which is true of no-tolerance and false
of the current output.

**Trap recorded from the earlier stages:** `lightToSrgb`/`linearToSrgb` mistakes have already
produced "53/255 too bright on every pixel with all tests green". If your antialiasing changes
brightness uniformly, you have made a colour-space error, not an AA improvement.

### R.2 Effect parity (H-13) — smallest win, do it second

Two shaders and one catalogue entry each.

- `directional-blur` — a directional kernel, distinct from the existing separable gaussian.
- `drop-shadow` — a blurred alpha offset and composite, reusing the gaussian's blur pass.

Then add both to `EFFECT_CATALOGUE` (`apps/motionforge/src/commands/stage4Commands.ts:103`).
The panel builds its buttons from that array, so adding the entry is what makes the control appear —
there is nothing else to wire.

**Evidence required:** a GPU test that adds each effect through the real UI and asserts the frame
changed, plus the existing CPU-reference test still passing. Before you start, verify for yourself
that neither type is currently in `EFFECT_CATALOGUE` — the defect register said they were, and was
wrong (see `REMAINING_DEFECTS_AFTER_STAGE_2.md` §6).

### R.3 Particle compute kernel (H-12) — after H-9 lands

The fixture kernel exists and its parity was measured. The production path is CPU-only.

```
1. Wire the fixture kernel into @mf/gpu's dispatch path.
2. Parity against the CPU snapshots that already exist as tests. If they disagree,
   the kernel is wrong — do not adjust the snapshots.
3. Confirm the budget controls (particleBudget('draft'|'preview')) still bound the
   new path; a GPU path that ignores the budget is a regression.
```

Read H-11 before you change dispatch: a compute path touches device ownership, and doing H-12
without understanding H-11 is how a third device gets created.

---

## 3. Workstream D — device and memory ownership

### D.1 The second `GPUDevice` (H-11)

`GPUDevice` cannot cross threads, so the main-thread 3-D viewport creates its own; `@mf/gpu` owns
both. Two limit sets, two loss events, no joint memory accounting.

**There may be no fix that is small.** Two honest outcomes are acceptable:

1. **One device** — if the viewports can genuinely share one (P3a's target-attach work is the
   relevant precedent), do it and prove it by counting `requestDevice` calls.
2. **Two devices, documented and budgeted** — update ADR-0005, and make **every** memory budget
   account for both. The requirement is that a claim of "one device" is never made again while two
   exist.

**Not acceptable:** leaving the code as it is while the documentation implies one device. That is the
defect.

### D.2 3-D render-target budgets (S-26, partial)

Image cache evicts at 96 MB; **3-D render targets have no budget at all**. A large scene allocates
freely. Add a budget on the same pattern the image cache already uses, and account for both devices
per D.1.

---

## 4. Workstream C — compositing

### C.1 Depth-aware 2-D/3-D compositing (H-10) — the largest item, and the last

Today the 3-D result reaches the compositor as **flat RGBA**, so a 2-D layer can only be entirely in
front of or entirely behind a whole 3-D scene.

P3a proved a depth texture can be attached and read back. The compositor needs a depth-aware blend
path.

**Write the design before writing the code.** This is the only item on the list that can plausibly
make the picture worse, and it is the one where a wrong turn is expensive. It needs:

- what "between" means for a 2-D layer that has its own z ordering (it does not have one);
- what happens to blending with the existing 12 blend modes when depth is involved;
- how the CPU reference expresses depth, or an explicit statement that it cannot and why the
  comparison is therefore limited to the GPU path.

**Do not claim depth-aware compositing because a depth buffer exists.** The claim is only true when a
2-D layer between two 3-D objects looks different from the same layer in front of both.

---

## 5. Workstream A — audio analysis honesty

### A.1 The 120 s / 600 s mismatch (H-7) and per-asset grids (H-8)

These two are one piece of work, because both are about the analysis record.

- **H-8** is a key change: `assetId` → `(assetId, settingsHash)`. The panel already knows the
  settings, so the wiring exists. Prove it with a test that configures two clips of one asset
  differently and reads both back.
- **H-7** is a decision as much as a fix. Either raise the window (a cost/time trade — state the
  measurement) or **state the cut-off where the user binds the property**, not only in a report.
  A limit the user cannot see is indistinguishable from a bug.

---

## 6. Workstream E — the cheap "do not lose work" items

Not High, but they protect the user, and they are hours rather than days. Do them early.

| Item | Requirement |
|---|---|
| **M-10** | A test that kills the page mid-edit and asserts the crash-recovery offer actually appears. The journal and debounce exist; **nothing proves recovery works.** |
| **M-7** | Two tabs on one project overwrite each other's autosave. A `BroadcastChannel` lock, or at minimum a warning on focus. |
| **M-13** | Mixdown resamples nearest-neighbour → linear or windowed-sinc. |

---

## 7. Definition of done for this stage

A stage is not done because the code compiles. All of the following:

1. **Every one of the seven High defects is either fixed or has a recorded owner decision** changing
   its status to `deferred-by-decision`. There is no third option.
2. **`npm run verify` is green** — typecheck, unit, layer-boundary lint, production build.
3. **E2E green in parts with `--workers=1`** (2 GB of RAM; a single-process run OOM-kills the
   preview — see `REMAINING_DEFECTS_AFTER_STAGE_2.md` §5, and do not read an OOM as a product bug).
4. **Every fix has a test that was watched failing before it was watched passing.** Break the fix
   deliberately; if the test still passes, the test measures the wrong thing.
5. **Every pixel claim has a colour count or a measurement**, never an adjective.
6. **The scorecard is recomputed from the rows**, not adjusted by an expected delta, and
   `defect_density` is floored at 0.
7. A report at `docs/audit/CORRECTION_STAGE_3_REPORT.md` stating, for each of the seven, exactly
   what changed and what proves it — and listing honestly anything that did not move.

---

## 8. The rules that already exist and apply unchanged

These were learned the hard way across three stages. They are not suggestions.

- **No control may look functional while doing nothing.** If an effect has no shader, it is not in
  the catalogue.
- **An unimplemented feature hidden from the UI is still absent.** Hiding is honest; it does not
  fulfil a requirement.
- **A capability removed from scope by an approved decision is not a defect** — it is
  `deferred-by-decision` with the decision cited.
- **Do not trust a scorecard's own total.** Recompute from the rows.
- **Do not fix a flaky pixel test by waiting harder.**
- **Mutation-test every fix.** Disable it, watch the test fail, re-enable.
- **The GPU is software here (SwiftShader).** Timings from GPU specs are not performance results.
- **`mapAsync` on a destroyed texture never resolves.** This has cost real debugging time before.
- **A test that walks a package tree must skip `node_modules`.**

---

## 9. What must *not* change

The temptation in a rendering stage is to "tidy" adjacent UI. It has already been corrected, measured
and covered. Specifically, leave these alone unless a defect in this document demands otherwise:

- the inspector's selection-scoped sections and its `Editing target` / `Selected properties`
  landmark names;
- the 6×3 workspace grid, its four splitters and `localStorage['mf.workspace.layout.v1']`;
- the `Add layer` menu as the single create path;
- the `Package project…` / `Export media` naming;
- the token values and the contrast floors (`--mf-accent-fill`, `--mf-text-on-accent`,
  `--mf-warning-text`, `--mf-text-tertiary`).

If you believe one of these must change, that is a finding to report, not an edit to make quietly.

---

## 10. Where the numbers will come from

After this stage, Functional should read **87.67** (0 open High) and Visual stays **94/100**. If it
does not, the difference is a defect in this work or a miscount in the scorecard — and the second is
more likely than people expect, so check the arithmetic before assuming the work failed.

The honest sentence this stage is trying to earn:

> Nothing in MOTIONFORGE now renders incorrectly in a way the project does not know about, and every
> remaining gap is either an owner decision or a documented limitation with a number attached to it.
