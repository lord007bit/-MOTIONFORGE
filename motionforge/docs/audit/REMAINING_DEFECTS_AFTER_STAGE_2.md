> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

> **Historical inventory:** This describes the tree after Stage 2. For current Stage 3 outcomes see `CORRECTION_STAGE_3_REPORT.md`: the seven rendering Highs are resolved by five fixes/two reconfirmed decisions, M-7 is fixed, and the owner-approved U-2–U-5 replacement scope is completed. Broader product gaps are not silently closed by that update.

# Every remaining bug, error and problem — with the fix for each

**A complete inventory of what is still wrong after Correction Stages 1 and 2.**

**Written:** 2026-11-02
**Tree:** `npm run verify` green · `tsc` clean · unit **1 378** (67 files) · e2e **147** (22 files) ·
GPU **64** (10 files).

This is a *triage* document, not a second defect register. `BUG_AND_DEFECT_REGISTER.md` is the
authoritative per-defect record with file:line and reproduction; this file is the answer to
"what is left, how bad is it, and what exactly would I do about it", grouped so the work can be
scheduled.

---

## 1. Summary

| Severity | Open | Where the work belongs |
|---|---|---|
| **High** | **7** | Correction Stage 3 (all rendering) |
| **Medium** | **6** | Mixed: 2 are small, 4 are owner decisions |
| **Low** | **6** | Documentation and hygiene, cheap |
| **Owner decisions** | **5** | Not engineering — cannot be closed by writing code |
| **Total open** | **24** | |

> **Nothing open is in the inspector, the workspace layout, terminology, numeric controls,
> narrow-width behaviour, or create-path discoverability.** Correction Stage 2 closed every item in
> its scope; everything below is either rendering depth, an owner decision, or documentation.

Also listed in §6: **four documentation errors this clean-up found and fixed**, including one that
had been mis-stating a defect's severity for two stages.

---

## 2. HIGH — the seven handed to Correction Stage 3

These are the reason the Functional scorecard reads 72.67 rather than 87.67. Full detail and fix
plans are in `docs/audit/CORRECTION_STAGE_3_RENDERING_PROMPT.md`; summarised here for completeness.

| ID | Problem | Consequence for a user | Fix |
|---|---|---|---|
| **H-7** | Audio analysis stops at **120 s** while import allows 600 s | A 4-minute track reacts correctly for 2 minutes, then freezes — looks like a broken binding, not a limit | Raise the analysis window, or state the cut-off **at the point of binding**; a progress/cost decision |
| **H-8** | Analysis is one grid per **asset**, so two clips of one file share settings | Re-analysing one clip silently changes the other | Key the grid by `(assetId, settingsHash)`; the panel already knows the settings |
| **H-9** | **No antialiasing** anywhere — no MSAA on GPU, no coverage model in the CPU reference | Exported stills have jagged edges; a rotated rectangle differs by 8 px in the tiled comparison for exactly this | MSAA on the GPU pipeline **plus** a coverage decision in `render-ref` so the reference stays honest |
| **H-10** | **No depth-aware 3-D compositing** — the 3-D result arrives as flat RGBA | A 2-D layer can only be fully in front of or behind a 3-D scene, never between two 3-D objects | P3a proved a depth texture can be attached and read; the compositor needs a depth-aware blend path |
| **H-11** | A **second `GPUDevice`** on the main thread (3-D viewport) | Two limit sets, two loss events, no joint memory accounting | Not small. "One device" claims must be read as "one owner, two devices"; any budget work must count both |
| **H-12** | `@mf/gpu` has **no production particle compute kernel** — the fixture exists, the path is CPU-only | Particles are CPU-simulated every frame; budgets bound it, but there is no GPU acceleration | Wire the fixture kernel into the dispatch path; parity tests against existing CPU snapshots already exist |
| **H-13** | `directional-blur` and `drop-shadow` **throw on the GPU path** | A composition using them renders in the CPU reference and fails in the app | Write the two shaders and register them in `EFFECT_CATALOGUE` |

**Note on H-13, corrected this round:** the register previously claimed these effects were
"currently selectable in the UI". They are **not** — `EFFECT_CATALOGUE` has exactly four types and
the panel builds its buttons from it. There is no fake control here. See §6.

---

## 3. MEDIUM — 9 open

Four are small enough to fix in an afternoon. Four are owner decisions wearing a Medium severity.

**M-10 was withdrawn from this list during the clean-up** — the crash-recovery test it asked for
already exists in `persistence.spec.ts` and does more than the register credited it with (restore
*and* decline paths, plus proof the offer does not return). The register had been carrying it as open
since Stage 1.

### 3.1 Small, actionable

| ID | Problem | Fix | Effort |
|---|---|---|---|
| **M-7** | **No multi-tab guard.** Two tabs on one project overwrite each other's autosave | `BroadcastChannel` lock, or at minimum warn on focus if another tab holds the project | Medium |
| **M-12** | Sequence export holds delivered files in memory for the whole session | Move to OPFS writes — the `onFile` sink exists for exactly this | Medium |

**Three Mediums were closed in this clean-up, and two of them were not really "fixed" — they were
found to have been described wrongly:**

- **M-13** (mixdown resampled nearest-neighbour) — genuinely fixed. Linear interpolation replaced it,
  and the old code's *defence* of nearest-neighbour was wrong: nearest is a zero-order hold with up to
  half a sample of timing error on every output regardless of ratio. Mutation-verified — a ramp yields
  1 081 fractional samples with the fix and **0** without.
- **M-10** (no crash-recovery test) — **withdrawn.** The test exists and does more than the register
  credited: restore *and* decline paths, plus proof the offer does not return.
- **M-3** (focus order crossed docks) — genuinely fixed, and the earlier "resolved" note was false. It
  claimed the DOM order matched the grid; it did not. The right dock was still emitted before the
  bottom dock. Found by writing the focus-order test, which failed immediately, and fixed by moving
  the bottom dock's subtree ahead of it in `App.tsx`.
| **M-13** | Mixdown resamples **nearest-neighbour** | Linear or windowed-sinc; the limitation is already stated in code | Small |

### 3.2 Owner decisions disguised as defects

| ID | Problem | The decision needed |
|---|---|---|
| **S-27** | Only Chromium is tested; no Playwright `projects` array | Support Firefox/WebKit, or state Chromium-only as the support policy |
| **OQ-4 / S-6** | Video layers absent (`kind: 'video'` in schema only) | In scope or not |
| **OQ-7 / A-2n** | No modifier stage in the property pipeline | In scope or not |
| **Flag F** | No WebGL2/CPU fallback for the GPU path | The single most consequential open item |

---

## 4. LOW — 6 open, all cheap

| ID | Problem | Fix |
|---|---|---|
| **L-3** | Stage reports live in two directories (`docs/STAGE*_REPORT.md` and `docs/stage-reports/STAGE_*)` | Consolidate into `docs/stage-reports/` |
| **L-4** | Two numbering systems coexist (Wave 0–12 and Stage 1–12) with no mapping table | One numbering, or publish the mapping |
| **L-5** | `.skills/` guidance is referenced by the README but lives outside the repo | Vendor a provenance copy or drop the reference |
| **L-7** | `tmp/` not in `.gitignore` (latent — no `.git` exists yet) | Add it before any VCS init |
| **L-8** | `pnpm-lock.yaml` exists but every script uses `npx`/`npm` | Pick one |
| **M-8** | A missing font renders nothing but is still *named* in the UI | Correct behaviour with a stated limit — record only, do not "fix" |

---

## 5. Environmental problems that will keep looking like bugs

These are not product defects. They are recorded because each one has already been mistaken for one.

| Problem | What it does | What to do |
|---|---|---|
| **2 GB RAM in the sandbox** | A single-process run of all 147 tests OOM-kills the Vite preview (`exit 137`, `[WebServer] Killed`). Failures look exactly like product breakage | Run e2e in **parts** with `--workers=1`. Treat pass-in-isolation / fail-in-full as contention |
| Chromium 131 + SwiftShader only | GPU tests exercise software rendering; timings are not representative | Never read a timing from GPU specs as a performance result |
| Two listeners on `:4173` | Playwright's `webServer` fails with "port already in use" | `ss -ltnp \| grep 4173` and `kill -9` before every run |
| Playwright's `browserType.launch` failing after a reinstall | Missing `libnss3`, `libatk*`, `libgbm` etc. | `npx playwright install-deps chromium` (needs the `ttf-*` packages excluded if the base image lacks them) |
| `test-results/` mtimes | Stale directories from earlier runs make a log's `✘` count meaningless | Compare mtimes; read the log with `strings`/`grep -a` |

---

## 6. Documentation errors found and fixed during this clean-up

A defect register that is itself wrong is worse than an incomplete one, because it is the thing
people trust. Four were wrong.

| Document | Claim | Reality | Action |
|---|---|---|---|
| `BUG_AND_DEFECT_REGISTER.md` H-13 | "directional blur and drop shadow … currently they are selectable" | `EFFECT_CATALOGUE` has 4 types; neither is in it | **Fixed** — entry corrected with a dated note |
| `README.md` L-1 | "1 327 unit tests, 62 files / 117 specs, 17 files" | 1 378 / 67 and 147 / 22 | **Fixed** — counts corrected |
| `README.md` status line | "Stage 11 of 12 — export engine, under correction" | Correction Stage 2 complete | **Fixed** |
| `docs/audit/BUG_AND_DEFECT_REGISTER.md` L-6 | `zzshot.png` (100 KB) in the repo root | Confirmed present, unreferenced | **Fixed** — moved to `docs/evidence/legacy/` |

**A fifth was found in the register's own method**, and is worth stating: it listed the 2-D *preview*
half of the 3-D defect as open for a full stage after the export half was fixed, because the two
shared one ID (`C-3`). Splitting it into `C-3` and `CS1-7` is what made it closable.

---

## 7. The order I would actually do these in

Not severity order — **dependency order**, because several of these make each other cheaper.

1. **M-7** (multi-tab guard) — about *not losing work*, and cheap relative to the risk. Do it first
   because it protects the user while everything else is built. (M-10's crash-recovery test turned out
   to already exist; see §3.1.)
2. **H-13** (two missing shaders) — smallest High, purely additive, and it removes a real failure mode.
3. **H-9** (antialiasing) — the only High item that changes *every exported pixel*, and it forces a
   CPU-reference decision that is easier to make before further GPU work, not after.
4. **H-7 / H-8** (audio analysis window and grid keying) — one is a cost decision, one is a key
   change; doing them together avoids touching the binding code twice.
5. **H-12** (particle compute kernel) — depends on H-11 being understood, because a compute path
   touches device ownership.
6. **H-11** (second `GPUDevice`) — largest and riskiest. Do it last, with H-9 and H-12 already landed,
   or the change cannot be verified.
7. **H-10** (depth-aware compositing) — a compositor redesign. Do it with a written design first; it
   is the only item on this list that can plausibly make things worse.
8. **Low items** — any time. **L-3/L-4** are pure documentation and take an hour.

---

## 8. How to verify that a fix here is real

The same rule the register has always used, restated because it is the reason two stages' worth of
"fixed" claims turned out to be wrong:

1. Reproduce the defect **through the product**, not through the function.
2. Break the fix deliberately and watch the new test fail.
3. If the test still passes with the fix removed, the test is measuring the wrong thing.
4. A pixel claim needs a pixel measurement; a "it renders" claim needs a colour count.

Specifically for the Stage 3 items, which are all visual:

- **H-9** — a rotated-edge gradient must contain intermediate values. Today's output has none, and
  that absence *is* the defect, so a test can assert it exists without needing a golden image.
- **H-12** — parity against the existing CPU snapshots; if GPU and CPU disagree, the kernel is wrong.
- **H-10** — a 2-D layer composited *between* two 3-D objects must differ from the same scene with it
  in front; count distinct colours, do not eyeball.
- **H-11** — count `requestDevice` calls. A claim of one device is checkable by instrumenting it.

### Stage 3 status amendment — 2026-11-03, session safety

The M-7 row above is historical: **M-7 is now fixed**, using native browser exclusive Web Locks rather than advisory BroadcastChannel messages. Conflicting writes are rejected and visibly explained; there is no automatic stale takeover. See `docs/evidence/stage3/SESSION_SAFETY_COMPLETION.md` for the shared-IDB browser test, mutation failures, ownership lifetime and compatibility limitations. S3-SAVE-RACE and S3-COPY-REF were also reproduced and fixed in this step. This amendment does not imply every other historical row has been freshly audited.
