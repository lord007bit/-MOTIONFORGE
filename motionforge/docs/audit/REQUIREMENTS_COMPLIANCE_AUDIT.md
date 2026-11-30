> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

# MOTIONFORGE — Requirements Compliance Audit

> **Audit revision note (2026-11-02).** This document is preserved as written on 2026-11-01, and the
> test counts quoted inside it (**1 325 unit / 111 e2e / 63 GPU**) are the counts of the tree at that
> date. They are deliberately left unedited so the record of what the audit actually saw stays
> intact. After **Correction Stage 2** the counts are **1 350 unit (64 files) / 121 e2e (19 files) /**
> 64 GPU (10 files)**.
>
> **Two classifications in this document were found to be wrong** and are corrected in
> `REQUIREMENTS_COMPLIANCE_AUDIT_REVALIDATION.md` §2 and §4: 3-D export was marked `complete` when no
> exported file contained 3-D content, and R-8 (errors reported) was marked `complete` when three
> silent-omission channels were open. The percentage below coincidentally survived both corrections.

**Audit date:** 2026-11-01 (after Stage 11, before Stage 12)
**Sources audited, in priority order:**

1. **`/home/user/MOTIONFORGE_architecture_proposal.md`** (1 263 lines) — the engineering
   acknowledgement of the brief: §1 identity and scope, §2 the five activities and the anti-fake
   clause, §9.1 the twelve waves, §9.3 the six hard gates, §10 the acceptance framework and rubric,
   §11 the fourteen open questions (OQ-1…OQ-14).
2. **`/home/user/OWNER_DECISION_REQUEST.md`** — Flags E and F, and the state-of-work table.
3. **`docs/architecture/ARCHITECTURE_REVIEW_FLAGS.md`** — Flags A–K with severities and gates.
4. **`docs/stage-reports/STAGE_{8,9,10,11}_*.md`** and **`docs/STAGE{1..7}_REPORT.md`** — the
   claims made at each stage close.

> **Companions:** `PROJECT_BRIEF_FOR_NEWCOMERS.md` (overview), `UI_UX_STRUCTURE_AND_PROBLEMS.md`,
> `BUG_AND_DEFECT_REGISTER.md`. Requirement IDs here (S-n, R-n, G-n, OQ-n, P-n) are referenced by
> the defect register where a gap has a concrete fix.

**Method.** Each requirement is scored from **evidence in the repository**, not from a report's
self-assessment. A stage report saying "complete" is treated as a claim to verify. Where the evidence
is a test file, the file is named. Where the evidence is a measurement, the measurement is quoted.

---

## 0. The headline

Every scored row in this document, counted mechanically from the tables below rather than
estimated (the counting script is at the end of this section):

| Bucket | Count | Share |
| --- | --- | --- |
| **Completely implemented** — works, tested, limits stated | **58** | **72.5%** |
| **Partially implemented** — real but narrower than required | **14** | **17.5%** |
| **Not implemented** — required, absent | **8** | **10%** |
| **Total scored** | **80** | **100%** |

**Where the 80 come from:**

| Section | Rows | Complete | Partial | Absent |
| --- | --- | --- | --- | --- |
| §1 The five activities (A-1…A-5) | 5 | 4 | 1 | 0 |
| §2 Scope requirements (S-1…S-30) | 30 | 23 | 5 | 2 |
| §3 The sixteen engineering rules (R-1…R-16) | 16 | 12 | 3 | 1 |
| §4 The six hard gates (G-1…G-6) | 6 | 4 | 1 | 1 |
| §5 The fourteen open questions (OQ-1…OQ-14) | 14 | 7 | 4 | 3 |
| §7 Prototypes (P1–P9) | 9 | 8 | 0 | 1 |
| **Total** | **80** | **58** | **14** | **8** |

§6 (Flags A–K) and §8 (the twelve stages) are **not** counted here — a flag is a question and a
stage is a unit of work, not a requirement of the brief. They are the organising structure through
which the requirements were assessed.

**Two further buckets, deliberately not folded into the percentages, because they cannot be fixed by
implementing them:**

- **Six open questions have no owner decision recorded**: OQ-1, OQ-3, OQ-4, OQ-7, OQ-10 and OQ-13 all
  read `No`. Four of them (OQ-1, OQ-3, OQ-4, OQ-7) are scored *absent* because nothing was built;
  two (OQ-10, OQ-13) are *partial* because something was built without the decision being made. They
  overlap the buckets above deliberately — the missing decision is the *cause* of the missing
  capability, and separating them would double-count.
- **Flag F** is not an OQ and is not in the 80: it is the unanswered decision that blocks Stage 12.
- **6 milestones have no acceptance score at all** (§9 P-1). A requirement that was implemented but
  never scored is not the same as one that was verified.

The twelve-stage plan reaches **Stage 11 of 12**. Stage 12 (CPU renderer / fallback / hardening /
audit) is not started, and **Flag F — the CPU renderer semantics decision — was never answered**, so
Stage 12's first task is currently undecidable by the implementer.

**Two things a reader should understand before the table:**

- **The functional dimension is far ahead of the visual dimension.** 1 325 unit tests, 111 e2e, 63 GPU,
  and a 22-check gate — against a UI that has a hardcoded zoom readout, overlapping text, and 35
  contrast failures. The brief weights them **50/50, each ≥85**. On the evidence in this repository
  the functional dimension is above the bar and the visual dimension is not.
- **Six of eleven built milestones never scored the rubric at all** (Stages 5, 6, 7, 8, and — for
  visual — 9 and 11). The brief says the rubric is a **gate for every milestone**. That is not a
  close call; it is a missing deliverable, and it is item P-1 below.

---

## 1. The five activities — the top-level requirement

The brief's organising claim is that this is **one instrument, not five tools in one window**: a layer
created in Create is animated in Animate with the same property model, evaluated by the same engine,
composited by the same renderer and exported by the same frame pipeline.

| # | Activity | Status | Evidence | Gap |
| --- | --- | --- | --- | --- |
| A-1 | **Create** — author visual elements as pure data | **Complete** | `@mf/doc` schema + commands; shape/text/particle/3D/audio layer kinds; `stage4-inspector.spec.ts`, `text-layer.spec.ts`, `particle-layer.spec.ts` | Colour authoring is preset-swatch only |
| A-2 | **Animate** — deterministic, frame-indexed | **Complete** | `@mf/anim` (time, track, interpolate, resolve); integer frames + rational fps; `tests/unit/anim-*`; keys editable in Inspector + timeline | No expression/modifier layer in the resolver (§P-4) |
| A-3 | **Compose** — order of operations specified and tested | **Complete** | `@mf/render` plan compiler (layers → masks → effects → blend); blend modes ×6; effect stack; node graph executes; `render-plan.test.ts`, Stage 4 goldens | Two IR effect types have no GPU shader (§P-6) |
| A-4 | **Simulate** — deterministic, seeded, honest | **Partial** | `@mf/sim`: fixed-step, seeded RNG, snapshots, forces, kernel spec, parity; `particle-layer.spec.ts` | CPU-only in production; no GPU compute kernel (H-12 in the defect register) |
| A-5 | **Render** — frame-accurate, cancellable, verified | **Complete** | `@mf/export` + worker `rasterise`; 300-frame VP9+Opus export measured at 97.4 kB with a verification report; `export.spec.ts` 9/9, `export-tiled.spec.ts` 5/5 | 3D layers export without pixels (C-3) |

**Verdict on the unifying claim:** the single-document, single-evaluator, single-renderer rule is
**real and enforced**. It is the strongest architectural achievement in the project and it is
verified by boundary tests, not by assertion.

---

## 2. Scope requirements (proposal §1.3) — the long list

Scored one line each. **Complete** = works, tested, and any limit stated.

| # | Requirement | Status | Evidence / gap |
| --- | --- | --- | --- |
| S-1 | Versioned project documents | **Complete** | `schema.ts` v3, `migrate.ts`, `QUEUE_STORE_VERSION`; `persistence.spec.ts` |
| S-2 | Save / reopen | **Complete** | `project-store/session.ts`; e2e reopen tests |
| S-3 | Autosave | **Complete** | journal + `autosaveDebounceMs` 1200; `recovery.ts`; recovery offer dialog |
| S-4 | Crash recovery | **Partial** | journal + `reconcileAbandoned` + recovery preview exist; **no test that kills a page mid-edit and recovers** (M-10) |
| S-5 | Migration | **Complete** | forward-only chain, version guard, `migration` unit tests |
| S-6 | Multi-panel workspace | **Complete** | five regions, collapsible docks, measured in `UI_UX…md` §1 |
| S-7 | Central viewport with real object manipulation | **Complete** | gizmos (select/move/scale/rotate), snapping, zoom/pan; `selection.spec.ts` 16 tests |
| S-8 | Frame-accurate multi-track timeline | **Complete** | ruler, tracks, scrub, keys, zoom+scroll, `timelineZoom` |
| S-9 | Separate animation-curve graph | **Complete** | `GraphEditor.tsx`; curve editing over keyframe data |
| S-10 | Layer compositing | **Complete** | painter's order, transforms, opacity, 6 blend modes |
| S-11 | Masks | **Complete** | rect / ellipse / polygon / path; per-mask feather; Stage 4 masks suite |
| S-12 | Blend modes | **Complete** | Normal, Multiply, Screen, Add, Difference, Overlay — verified from the live control |
| S-13 | Effect stacks | **Partial** | 4 of 6 IR effect types are reachable in the UI (blur, brightness/contrast, hue/sat, levels). `directional-blur` and `drop-shadow` exist in IR + reference but **have no GPU shader** and are **not offered** in the panel. Honest (no broken button) but narrower than "effect stacks" |
| S-14 | Genuinely *executing* node graph | **Complete** | `@mf/graph` compile → `FramePlan`; `node-graph.spec.ts` 10 tests; executes in the same plan as built-in effects |
| S-15 | Kinetic typography | **Complete** | `@mf/text` (shape, layout, outline); per-character animators; kinetic presets; `text-layer.spec.ts` 10 tests |
| S-16 | Character / word / line animation | **Complete** | text animator scopes; Stage 7 report documents per-unit animation |
| S-17 | Deterministic particle systems | **Complete** | seeded RNG, fixed-step, snapshot equality; `sim/parity.ts` |
| S-18 | Procedural systems | **Partial** | particle forces + procedural fields in `forces.ts`; no general noise/pattern layer generator |
| S-19 | Audio import | **Complete** | `decode.ts`, Media panel, 40 MP/600 s limits stated |
| S-20 | Audio analysis | **Partial** | FFT grid, RMS/onset/bands; **one grid per asset**, **120 s cap**, no beat detection (H-7, H-8) |
| S-21 | Deterministic audio-reactive mapping | **Complete** | `binding.ts` → property resolver; `audio-layer.spec.ts` 16 tests; export is a pure function of (doc, frame) |
| S-22 | Integrated 3D motion design | **Partial** | `@mf/scene3d` + three.js, primitives/materials/lights/shadows, golden suite (6 scenes); **no depth compositing**, second device, no 3D in export |
| S-23 | Cameras/lighting/materials | **Complete** | IR light kinds ×4 (directional/point/spot/ambient), materials with explicit linear colour space |
| S-24 | GPU-accelerated rendering | **Complete** | `@mf/gpu` WebGPU backend, device lifecycle, resource tracker, bounded loss recovery |
| S-25 | A fallback strategy | **Not implemented** | `render-soft` **deliberately not built** (ADR-0002, Flag F); no WebGL2 backend; no degraded renderer. The app says "no WebGPU adapter" and stays usable — which is *honest* but is not a fallback renderer. **This is the largest single scope gap.** |
| S-26 | Still export | **Complete** | PNG with header verification; e2e reads dimensions from the file |
| S-27 | Sequence export | **Complete** | staggered per-frame delivery via `deliverFile` |
| S-28 | Video export with verified output | **Complete** | WebM muxer + demux-back verification; VP8/VP9/AV1; 22-check gate |
| S-29 | Video-layer import (OQ-4 b) | **Not implemented** | Assets accept `kind: 'video'` and the Media panel probes codecs, then states "frame extraction is not part of this build". Schema-ready, pipeline-absent. |
| S-30 | 4K / tiled rendering | **Complete** | `planForTile`, true-4K 12-tile run: `differingPixels 0`, peak 25.3% of a frame |

---

## 3. The sixteen engineering rules (proposal §1.5, brief §10)

The brief calls these non-negotiable. Each is scored by whether the repository *enforces* it.

| # | Rule | Status | The mechanism that enforces it |
| --- | --- | --- | --- |
| R-1 | No fake functionality | **Complete** | Capability probing; the `CAPS` measurement; "no orphan control" — every visible control works or is absent |
| R-2 | No decorative-only editors | **Complete** | Every panel writes through commands; `stage4-inspector.spec.ts` asserts *every* control writes the document and is undoable |
| R-3 | No frame-rate-dependent animation evaluation | **Complete** | Integer frames + rational fps; `@mf/anim` is the sole authority; gate claim "no AnimationMixer, Clock or rAF in the 3D path" |
| R-4 | No project data trapped in UI or renderer objects | **Complete** | Document is the only source of truth; boundary tests; editable state is derived |
| R-5 | No GPU-only architecture | **Partial** | `@mf/render-ref` CPU compositor exists and is used as the oracle — so evaluation is not GPU-only. But **no shipped CPU/software renderer**: without WebGPU there is no image. The rule is satisfied for *testing*, not for *running* |
| R-6 | No video-export claim without encode + container verification | **Complete** | `verify.ts`: demux, track/codec/dimension checks, duration, frame spacing, decode sampled frames, pixel compare against re-render |
| R-7 | No unverified simulation claims | **Complete** | `model: 'numerical' / 'procedural' / 'stylised'` registry + parity tests |
| R-8 | No regression of completed work | **Complete** | Every gate re-runs the full suite; 1 325 unit + 111 e2e + 63 gpu all green at Stage 11 |
| R-9 | No "complete" claim without evidence | **Complete** | Gate scripts run the suites and write transcripts; `s11-gate.json` is machine-readable |
| R-10 | Acceptance 50/50, each ≥85 | **Not implemented as a gate** | Stages 1–4 scored (88, 89/91, 92/90). Stages 5, 6, 7, 8, 9, 11 did not score. See P-1 |
| R-11 | Honest vocabulary for effects (no "fluid dynamics" for a look) | **Complete** | Classification field drives UI copy; the report tag exists |
| R-12 | Headless core must not depend on browser APIs | **Complete** | depcruise layer rules + `tests/integration/boundaries.test.ts` |
| R-13 | One way to represent a changing value | **Partial** | `@mf/anim` is the only track/interpolation implementation — verified by a gate claim. But no modifier/expression stage exists in the resolver, so the *pipeline* is narrower than designed |
| R-14 | Precision about what is measured vs. assumed | **Complete** | Every report names SwiftShader; "no hardware measurement" appears in each |
| R-15 | Deterministic evaluation (IR hash equality) | **Complete** | `docs/quality/determinism-policy.md`; harness; hashes in tests |
| R-16 | Do not proceed past a failed prerequisite | **Partial** | Stage 12 has not started (correct — Flag F unanswered). But Stage 3 closed with an **unanswered Flag F** and later stages proceeded anyway; the golden suite was built on `render-ref` without the formal decision |

---

## 4. The six hard prerequisite gates (proposal §9.3)

| Gate | Requirement | Status | Evidence |
| --- | --- | --- | --- |
| G-1 | **Determinism** — IR-hash equality across orders and frame rates | **Complete** | determinism policy + tests |
| G-2 | **IR** — CPU reference matches expectations before a GPU kernel is trusted | **Complete** | `reference-comparison.spec.ts`; the 16-differing-pixel result with **0 flat-region** differences |
| G-3 | **Persistence** — save → reload → identical IR hash | **Complete** | `persistence.spec.ts` round-trip |
| G-4 | **Export** — verification report before "video export" appears in a status claim | **Complete** | `verify.ts` runs on every video job; a failed report fails the job |
| G-5 | **Fallback** — each feature's tier-B behaviour implemented *or* explicitly marked unavailable | **Not implemented** | There is no tier B. No feature is marked "unavailable on WebGL2" because there is no WebGL2 path — the app instead declares the whole viewport unavailable without WebGPU |
| G-6 | **Visual** — milestone screenshots pass the rubric, not just "it runs" | **Partial** | Stages 1–4 and 10–11 have visual assessment; 5, 6, 7, 8, 9 do not |

---

## 5. The fourteen open questions (proposal §11)

Each was flagged as needing an **owner** decision. The table records what the repository actually
did — which is not the same thing as what was approved.

| OQ | Subject | Owner decision recorded? | What was built | Assessment |
| --- | --- | --- | --- | --- |
| OQ-1 | Browser floor (A/B/C tiers) | **No** | WebGPU only; Chromium only; no Firefox/WebKit projects in `playwright.config.ts` | **Partially met** — the recommendation was (b) with tier C labelled; tier C does not exist |
| OQ-2 | Colour pipeline | **Yes** — ADR-0003, `docs/specs/color-management.md` | Linear working space, sRGB output, once-only encode rule | **Complete** |
| OQ-3 | Motion blur | **No** | Not built. Sub-frame sampling is not in the resolver | **Not implemented** (recommendation was "late", so this is on schedule but unspecified) |
| OQ-4 | Video files as layer sources | **No** | Schema accepts `kind: 'video'`; no frame extraction | **Not implemented** |
| OQ-5 | Audio in video exports | **Implemented per recommendation (b)** | Opus/WebM, capability-driven; A/V sync verified at container level | **Complete** |
| OQ-6 | Single-file bundle vs library | **Implemented as (c)** | IndexedDB library **and** `.mfproj` portable package | **Complete** |
| OQ-7 | Expression language | **No** | No DSL, no QuickJS, no `new Function` | **Not implemented** |
| OQ-8 | Undo persistence across sessions | **Implemented as (a)** | Session-only history | **Complete** (per recommendation) |
| OQ-9 | Playback clock policy | **Implemented as (a)** | rAF transport; export never uses a clock | **Complete** |
| OQ-10 | GPU resource budget & eviction | **No explicit decision** | Resource tracker + pooling + bounded loss recovery; no user-visible budget or LRU eviction policy | **Partial** |
| OQ-11 | Determinism contract wording | **Yes** — `determinism-policy.md` | Exact IR + per-backend pixel identity + cross-hardware tolerance | **Complete** |
| OQ-12 | Twelve-stage boundary derivation | **Derived** — stages built from §9 waves | 11 of 12 stages exist | **On schedule** |
| OQ-13 | Font licence enforcement | **No explicit decision** | Fonts import with metadata; no export blocking | **Partial** — warn-only, and the warn-only behaviour is not recorded as a decision |
| OQ-14 | Mobile support intent (a: desktop-first, works where capable) | **Implemented as (a)** | No responsive redesign — **but the 960 px cut-off removes the inspector entirely** | **Partial** — see `UI_UX…md` §3.6 |

---

## 6. Flags A–K (architectural review)

| Flag | Subject | Resolved? | How |
| --- | --- | --- | --- |
| A | Package layer-label inconsistency | **Yes** | Single layer map; depcruise 242 modules / 449 deps |
| B | Headless vs. browser APIs | **Yes** | Boundary tests + layer rules |
| C | GPU simulation ownership | **Partial** | CPU-authoritative path built; GPU compute kernel still absent from `@mf/gpu` |
| D | three.js device sharing (P3) | **Yes** | P3a route; ADR-0005; pinned to three 0.187.0 |
| E | Feature coordination contract | **Yes** — built as **E-a** | `apps/motionforge/src/app/coordination/` with an **anchor + derived views** selection model, drag sessions, one undo per interaction. (`OWNER_DECISION_REQUEST.md` recorded this as *unapproved*; **the code contains the decision anyway**, which is a governance gap — see P-7) |
| F | CPU renderer semantics (three-way split, tier C shipping?) | **No — still open** | `render-ref` exists as tier A (oracle, test-only, 5.9 s/frame). `render-soft` (tier B) **was never built**. The tier-C question — whether a degraded renderer ships — is unanswered. **Stage 12 cannot start correctly without it** |
| G | `ir` layer placement | **Yes** | resolved into the single map |
| H | Taxonomy collision | **Yes** | resolved |
| I | Who builds the three.js graph from IR | **Yes** | `@mf/scene3d` per ADR-0006; gate claim "three imported by exactly one package" |
| J | `ui` package dependency rule | **Yes** | `@mf/ui` holds components only |
| K | Config authority | **Yes** | ADR-0003 |

---

## 7. Prototypes (proposal §9.1 Wave 0, P1–P9)

| P | Prototype | Status | Evidence |
| --- | --- | --- | --- |
| P1 | Capability probe | **Complete** | `capabilities.ts`, probe table in Appearance panel |
| P2 | Determinism harness | **Complete** | hashes, policy doc |
| P3 | 3D device sharing | **Complete (P3a)**; P3c never built, correctly | ADR-0005, `p3-three.spec.ts`, `p3a-target.spec.ts` |
| P4 | Particle budget | **Complete** | `particleBudget('draft' / 'preview')`, Stage 8 |
| P5 | Worker/export pipeline | **Complete** | Model B, `devicesOnMain: 0`; plus P5b A/V sync |
| P6 | 4K/tiling reality | **Complete** | `p6-tiling.spec.ts` |
| P7 | Expression DSL | **Not built** | no DSL, no prototype |
| P8 | Node-graph execution | **Complete** | `@mf/graph` executes |
| P9 | Text shaping | **Complete** | `@mf/text` with bundled shaper |

**7 of 9 complete.** P7 (expressions) blocks OQ-7 and the resolver's modifier stage.

---

## 8. The twelve stages

| Stage | Subject | Closed? | Gate evidence |
| --- | --- | --- | --- |
| 1 | Foundation + shell + persistence | **Yes** | 88/100 |
| 2 | First pixels (GPU viewport) | **Yes** | 89 visual / 91 functional after remediation |
| 3 | Timeline, animation, graphs, gizmos | **Yes** — with a caveat | Closed while Flag F was open |
| 4 | Composition: masks, blends, effects | **Yes** | 92 / 90 |
| 5 | Persistence & recovery | **Yes** | e2e persistence suite (no rubric score) |
| 6 | Executable node graphs | **Yes** | `node-graph.spec.ts` (no rubric score) |
| 7 | Typography | **Yes** | `text-layer.spec.ts` (no rubric score) |
| 8 | Simulation | **Yes** | `s8-gate` checklist; 2 stated limits |
| 9 | Audio | **Yes** | `s9-gate.mjs` PASS (no rubric score) |
| 10 | 3D universe | **Yes** | `s10-gate.mjs` — 17/17 |
| 11 | Export engine | **Yes** | `s11-gate.mjs` — 22/22, 0 failures |
| 12 | Fallback, hardening, audit | **Not started** | **Blocked on Flag F** |

---

## 9. Problems in the *requirements process itself*

These are not missing features. They are ways the project's own rules were not followed — which
matters more, because they are what let 11 absent or partial requirements reach this audit.

### P-1 · The 50/50 acceptance rubric was not applied to six milestones

The brief: *"Every milestone is scored out of 100 in each dimension, both must be ≥85. A milestone
failing any gate is not 'mostly done'; it is incomplete."*

| Stage | Visual | Functional |
| --- | --- | --- |
| 1 | 88 | — |
| 2 | 89 (after remediation) | 91 |
| 3 | — | — (golden suite only) |
| 4 | 92 | 90 |
| 5 | **not scored** | **not scored** |
| 6 | **not scored** | **not scored** |
| 7 | **not scored** | **not scored** |
| 8 | **not scored** | **not scored** |
| 9 | **not scored** | **not scored** |
| 10 | self-assessed §7 | self-assessed §7 |
| 11 | **not scored** | work shown in §5 but no number |

**Consequence:** the stages most likely to have visual debt (5–9, which added six panels) are exactly
the ones that never went through the visual rubric. The defects in `UI_UX_STRUCTURE_AND_PROBLEMS.md`
— the six-panel column, the contrast failures, the overlapping empty state — are the debt that an
unrun rubric would have caught.

### P-2 · Flag F was never answered, and Stage 12 cannot start correctly because of it

`OWNER_DECISION_REQUEST.md` is unambiguous: three questions, "nothing will be implemented until both
are recorded". Flag E was built anyway (as E-a). Flag F was not built, correctly — but the golden
suite that depends on the tier-B/tier-C answer *was* built. The project therefore has a reference
oracle (tier A) and no decision about whether tier B ships.

**Consequence:** "no GPU-only architecture" (R-5) is satisfied for testing and not for users. A user
without WebGPU gets a statement, not a picture. That is the single biggest product gap and it is
sitting behind an unanswered question.

### P-3 · Visual claims are self-certified

Stage 10 §7 says: *"The gate asks for functional and visual quality each ≥85/100. I cannot certify my
own score."* That is the correct instinct, and it was applied once. Stages 1–4 issued numbers without
that caveat. There is no external review anywhere in the repository.

### P-4 · No modifier or expression stage in the property pipeline

The proposal's §3.4 contract is `static → track → modifier → expression → hierarchy`. The resolver
implements static and track. There is no modifier or expression stage, and OQ-7 (expression language)
was never decided. Every subsystem that was told to route through "the one property pipeline" routes
through a pipeline that has half its designed stages.

### P-5 · Documentation drift

`README.md` states "Stage 2 of 12", 214 unit tests, 23 e2e, 21 GPU. Reality is Stage 11, 1 325, 111,
63. `docs/ARCHITECTURE.md` is equally stale. A new reader's first document is wrong by nine stages.

### P-6 · Two effect types are declared in IR and unreachable in the product

`directional-blur` and `drop-shadow` exist in `EffectType`, are implemented in `render-ref`, and have
no GPU shader (`executor.ts:1028` throws). They are not offered in the Stage 4 panel — which is
honest — but the capability exists in one backend only and no gate catches the asymmetry.

### P-7 · A "blocked" decision was implemented without being recorded

`OWNER_DECISION_REQUEST.md` states Flag E is unapproved and that no ADR exists. The codebase contains
a complete coordination layer implementing **E-a**, with comments referencing the anchor model.
Whatever the merits, the record says one thing and the code says another. Either the approval
happened off the record or the constraint was not honoured; both need writing down.

---

## 10. What is genuinely complete and should be trusted

So the audit is not only a list of gaps:

1. **The architectural spine.** One document, one evaluator, one renderer, one undo history, enforced
   by dependency rules and boundary tests over 242 modules and 449 dependencies.
2. **Determinism.** Integer frames, rational rates, hashable IR, seeded simulation. This is the
   hardest property in the product category and it is real here.
3. **Export honesty.** A video export carries a verification report or it fails. The A/V sync check
   states its own limitation. The capability panel names unavailable codecs with the browser's
   reason. This is better than most shipped products.
4. **The tiled 4K path.** Verified at true 4K in 12 tiles with `differingPixels 0` and a measured
   peak of 25.3% of one full-frame buffer.
5. **The testing culture.** 1 499 tests across three suites, gate scripts that grade nothing, controls
   that prove each claim can fail, and reports that name their own defects first.

---

## 11. Bottom line

| Question | Answer |
| --- | --- |
| Is this a working motion-graphics application? | **Yes** — create, animate, compose, simulate, render and export all function end to end |
| Is every requirement in the brief met? | **No — 58 of 80 scored items complete (72.5%), 14 partial, 8 absent** |
| Is the architecture as designed? | **Substantially yes**, with two designed-but-absent pipeline stages (modifier, expression) |
| Is the visual dimension at the 85 bar? | **Not on this evidence** — measured contrast failures, layout defects, and no rubric score since Stage 4 |
| Can Stage 12 start? | **Not correctly** — Flag F is unanswered and it is exactly Stage 12's subject |
| What is the single highest-value next action? | **Answer Flag F and apply the 50/50 rubric to Stages 5–11**, because the unrun rubric is the mechanism by which every visual defect in this audit reached the repository |

---

## Appendix — how the 79 were counted

The counts in §0 are produced by this script over this document's own tables, not typed by hand.
Run it after any edit to §1–§7; a mismatch means a row's status cell was reworded without updating
the summary.

```python
import re
from collections import Counter

lines = open('docs/audit/REQUIREMENTS_COMPLIANCE_AUDIT.md').read().split('\n')
cells = lambda ln: [c.strip() for c in ln.strip().strip('|').split('|')]

def norm(s):
    s = s.replace('**', '').strip()
    if s.startswith(('Complete', 'Yes', 'Implemented', 'On schedule')): return 'complete'
    if s.startswith(('Partial', 'Partially')): return 'partial'
    if 'Not implemented' in s or 'Not built' in s or 'Not started' in s: return 'absent'
    return None   # reported, never silently dropped

main, oq, proto = Counter(), Counter(), Counter()
for ln in lines:
    if not ln.startswith('|'): continue
    c = cells(ln)
    if not c: continue
    if re.fullmatch(r'(A|S|R|G)-\d+', c[0]) and len(c) >= 3:
        main[norm(c[2])] += 1
    elif re.fullmatch(r'OQ-\d+', c[0]) and len(c) >= 5:
        oq[norm(c[4])] += 1
    elif re.fullmatch(r'P\d+', c[0]) and len(c) >= 3:
        proto[norm(c[2])] += 1

total = Counter()
for d in (main, oq, proto): total.update(d)
print(dict(main), dict(oq), dict(proto))
print('TOTAL', dict(total), sum(total.values()))
```

**Why this appendix exists.** The first draft of this audit stated "58 complete / 24 partial / 11
absent out of 95" — numbers written from memory of the table's shape. The script found 57 rows in the
first four sections, 14 open questions and 9 prototypes: **58 / 14 / 8 of 80**. The estimate was
wrong in every bucket while looking entirely plausible, and the error was only visible because the
count was made mechanical.

**A second error surfaced in the same fix.** With OQ-13 worded "Warn-only, undocumented as a
decision", the classifier returned `None` and the row disappeared from every bucket — the total read
80 while the printed buckets summed to 79. The script now prints an explicit `None: 1` rather than
dropping it, and the row was reworded to a status the classifier understands. An audit tool that
silently discards what it cannot parse is worse than no tool, because the missing item is exactly
the one nobody wrote a rule for.
