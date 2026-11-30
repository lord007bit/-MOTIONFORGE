> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

> **Stage 12 current status — 2026-11-04:** This document retains historical findings/decisions, not current release acceptance. Read `STAGE12_REQUIREMENTS_IMPLEMENTED_VS_REQUESTED.md` and `STAGE12_ALL_KNOWN_PROBLEMS_AND_FIXES.md` first. ADR-0009 resolves WebGPU-required/no-fallback; ADR-0010 records tested browser scope and video-layer release deferral. Stage 12 remains incomplete.

> **Current decision addendum — 2026-11-04:** D-1 / production-backend Flag F is resolved by explicit owner approval: **WebGPU required, no rendering fallback for this release** (ADR-0009). Stage 12 is authorized and in progress, not blocked on this decision. Flag E remains E-a; the independent render-ref oracle has a declared subset, not blanket full fidelity. ADR-0005 and ADR-0007 remain authoritative. The open-decision counts and recommendations below are historical Correction Stage 1 statements, not a current decision inventory.

# OWNER DECISION PACKET — MotionForge Correction Stage 1

**Workstream C.** Seven decisions are open. This document lays out each one, the options, a
recommendation with reasoning, and the exact artefact to update once a decision is made.

It does **not** make any of these decisions, and nothing in the codebase should be read as having
made one. Where an implementation already exists that implicitly assumes an answer, that is recorded
as *evidence of drift*, not as approval.

**Status: 7 open · 0 decided by this document.**

---

## How to use this

Each decision below has the same shape: the question in plain terms, why it matters *now*, the
options with their real cost, a recommendation, and the exact file to change. A recommendation is an
input to your judgement, not a substitute for it.

If you want to clear the Stage 12 block, **D-1 (Flag F) is the one that matters.** The others can be
deferred indefinitely without stopping Stage 12; they cannot be deferred forever without the product
making claims it cannot support.

---

## D-1 · Flag F — what happens when WebGPU is unavailable?

**The question.** The product requires WebGPU. If a browser does not have it, or the adapter fails,
what should happen: nothing (the product does not run), a WebGL2 fallback, or a CPU reference
renderer?

**Why it matters now.** Two reasons, and the second is the sharp one.

1. **The supported-browser claim.** Today the product boots, reports WebGPU unavailable in a notice,
   and shows blank canvases with an explanation. That is honest, and it is not a fallback.
2. **The evidence base depends on it.** The entire 3-D golden suite, the P5 throughput numbers and the
   export verification all run under `--enable-unsafe-webgpu` on SwiftShader. Every green gate in the
   project is conditional on a GPU being present. If the answer to Flag F is "there must be a
   fallback", then a large part of that evidence base tests a path most users would not take.

This is unresolved *and* the golden suite already behaves as though it were resolved in favour of
"WebGPU required". That is drift.

**Options.**

| | Option | Scope | Cost | What it buys | What it costs you |
|---|---|---|---|---|---|
| **F-1** | **Require WebGPU.** State it as a system requirement. No fallback. | Documentation + capability gate | **S** | Honest, no new rendering code, keeps one rendering path and all existing evidence valid. | Excludes Safari (stable) and any machine without a GPU. Narrows the addressable browser set. |
| **F-2** | **WebGL2 fallback.** A second render backend. | Very large | **XL** | Wider reach without a CPU renderer. | A second colour pipeline (ADR-0005 exists because WebGL2 produced *different pixels*), a second shadow implementation, and a permanent two-path test matrix. The P3b measurement is precisely why this was not done. |
| **F-3** | **CPU reference renderer.** Slow, exact, used when no GPU. | Large | **L** | Preview works everywhere; the reference renderer already exists for tests and could be promoted. | 1080p CPU compositing is seconds per frame. Only viable as a *still-frame* fallback for export verification, not for preview or video. |
| **F-4** | **Combine:** require WebGPU for preview and video, CPU reference for still export. | Medium | **M** | Nobody is locked out of producing an image. | Two export paths to keep in agreement — exactly the divergence class this correction is about. |

**Recommendation: F-1.**

The reasoning is that F-2 and F-3 are both ways of *not* answering the product question. F-1 makes
the constraint explicit and, crucially, makes the existing evidence honest: if WebGPU is a stated
requirement, then testing only on WebGPU is correct rather than a gap. F-4 is defensible if reach
matters more than simplicity, but it introduces a second export path, and this correction exists
because two paths that were supposed to agree did not.

If you choose F-1, the Stage 12 block clears immediately and the correctivaction is documentation plus
a boot-time gate — days, not weeks.

**Update on decision:** ADR-0007 (new), `ARCHITECTURE.md` §browser support,
`REQUIREMENTS_TRACEABILITY_MATRIX.md` OQ/Flags table, `platform/capabilities.ts`.

---

## D-2 · OQ-14 — should a 3-D layer occlude the layers beneath it?

**The question.** A 3-D layer has a `background` colour, defaulting to **opaque black**
(`schema.ts:649`, `a: 1`). Compositing a 3-D layer therefore covers everything below it in the
composition. Is that right?

**Why it matters now.** This was found during the correction, not in the original audit. Measured: a
composition with one 3-D layer exports a **fully black frame** — `(0, 0, 0)` across the whole target —
because the scene's opaque background sits on top of the composition background. The layer is
rendering correctly; the *default* makes it a black square.

Two users would describe this differently. A 3-D generalist expects a scene to have a background by
default. A motion designer compositing a rendered object over a photograph expects transparency by
default.

**Options.**

| | Option | Change | Consequence |
|---|---|---|---|
| **O-1** | Keep opaque default; the author sets alpha to 0 to composite | none | A new 3-D layer hides the composition until the author finds the alpha control. Defensible for a "scene" mental model. |
| **O-2** | Change the default to transparent (`a: 0`) | one constant + migration | New layers composite over what is beneath. A "black background" then requires a deliberate choice. |
| **O-3** | Keep the default, add an explicit "transparent background" toggle in the 3-D panel | UI addition | Best of both, at the cost of one more control and a discovery problem. |

**Recommendation: O-2.**

The product's own semantics already lean this way: `Scene3DRender.pixels` is documented as
straight-alpha and the compositor treats a 3-D layer "as an ordinary image". An ordinary image with
opaque black everywhere it is not covered would be considered a bug. O-2 also makes the default
behaviour match the layer model the rest of the product uses.

This is a **document-semantics change** and needs a migration note for existing projects: a project
saved with an opaque background keeps it, because the value is stored, not derived.

**Update on decision:** ADR-0008 (new), `packages/domain/doc/src/schema.ts:649`, migration note in
`schema` changelog, `REQUIREMENTS_TRACEABILITY_MATRIX.md` OQ-14.

---

## D-3 · OQ-1 / OQ-7 — the modifier and expression stage

**The question.** The brief describes a property pipeline with a modifier stage (OQ-7) and possibly an
expression system (OQ-1). Neither exists. Property values go document → sampler → resolved value, with
no stage in between.

**Why it matters.** It is the single largest functional gap between the brief's description of the
architecture and the architecture. It is also the one where "we will add it in Stage 12" is most
likely to be wrong, because an expression system constrains evaluation determinism — R-2 — which
everything downstream relies on.

**Options.**

| | Option | Scope | Cost | Risk |
|---|---|---|---|---|
| **M-1** | **No modifier stage.** Remove it from the target architecture description. | Documentation | **S** | The brief's pipeline description becomes wrong and must be corrected. No new capability. |
| **M-2** | **Constrained modifier stack** (oscillate, noise, delay) — no user expressions. | Medium | **M** | Deterministic by construction; no parser; no security surface. Covers most of what motion designers use expressions for. |
| **M-3** | **Expression system** with a constrained grammar, deterministic evaluation, resource limits, no `eval`. | Large | **L** | Exactly what the standing constraints permit *if* done this way — and a multi-week build with its own test burden. |

**Recommendation: M-2.**

It delivers most of the authoring value of M-3 at a fraction of the cost, with none of the
determinism risk. M-3 is viable but should be a later stage with its own architecture review, not
something bolted into Stage 12. M-1 is honest but leaves a real capability gap that the brief
explicitly asked for.

Whatever is chosen: **no `eval`, no `new Function`, constrained grammar, explicit resource limits,
and a test proving a pathological input cannot hang evaluation.** Those are not negotiable under the
standing constraints.

**Update on decision:** ADR-0009 (new), `ARCHITECTURE.md` property pipeline section,
`REQUIREMENTS_TRACEABILITY_MATRIX.md` A-2n and OQ-1/OQ-7.

---

## D-4 · OQ-3 / OQ-4 — video layers

**The question.** The schema accepts `kind: 'video'`. Nothing decodes, previews or exports a video
layer. What is the actual scope?

**Why it matters.** Only because of a claim risk. `kind: 'video'` in the document schema looks like a
capability to anyone reading the code, and OQ-4 (decode strategy) was never answered. The standing
constraint is explicit: *do not claim video-layer import because a schema value exists.*

**Options.**

| | Option | Cost | Consequence |
|---|---|---|---|
| **V-1** | **Remove video from supported scope**; state it plainly. Schema value may stay for forward compatibility but must be documented as unsupported. | **S** | No claim, no gap. Honest. |
| **V-2** | **Implement video layers** (decode, frame-accurate scrub, export). | **XL** | A large feature with hard problems: frame-accurate seeking, codec support variance, memory. |

**Recommendation: V-1.**

There is no approved requirement driving V-2, the demand is unproven, and implementing it would
consume a stage that could close real gaps. V-1 costs a documentation edit and removes a claim risk.
If demand appears later, that is a new stage with its own proposal.

**Update on decision:** ADR-0010 (new) or a line in the scope ADR, `REQUIREMENTS_TRACEABILITY_MATRIX.md`
S-6 / OQ-3 / OQ-4, `ARCHITECTURE.md` layer-kinds table.

---

## D-5 · OQ-5 — audio preview is single-source, export mixes. Which is right?

**The question.** During playback, overlapping audio clips play **one at a time** —
`activeClip()` returns the first clip covering the playhead and a single `createBufferSource` is
created (`audio-playback.ts:254`). Export **mixes all clips** (`mixdown`). Preview and export
disagree about what the composition sounds like.

**Why it matters.** This is a correctness failure of the kind this stage exists to eliminate: the
author hears one thing and ships another. It is a *product* decision only in the sense that someone
has to decide whether single-source was ever intended.

**Options.**

| | Option | Cost | Consequence |
|---|---|---|---|
| **AU-1** | **Fix playback to mix**, matching export. Multiple `createBufferSource` nodes, one per clip. | **M** | Preview matches export. This is a bug fix, not a feature. |
| **AU-2** | **Ratify single-source as intended**, and change export to match. | **M** | Preview and export agree, but the composition loses overlapping audio — which is what audio layers are *for*. |
| **AU-3** | **Ratify single-source for preview only**, document the divergence. | **S** | Cheapest, and wrong: the author still cannot hear what they will ship. |

**Recommendation: AU-1.**

AU-2 removes a capability the layer model implies. AU-3 documents a bug rather than fixing it, and
"the preview is approximate" is not a property this product should ship. AU-1 is a bounded fix in one
file with a clear test: three overlapping clips, assert the mixed output matches the export mixdown's
sample-for-sample RMS.

This is listed as a decision only because OQ-5 was recorded as "decided" and the decision appears to
be single-source. If you consider that decision mistaken rather than binding, say so and this becomes
a defect fix with no decision required.

**Update on decision:** ADR-0011 (new) or amend the audio ADR, `REQUIREMENTS_TRACEABILITY_MATRIX.md`
S-7 / OQ-5, defect **C-5**.

---

## D-6 · OQ-10 — the colour pipeline working space

**The question.** The implementation composites in linear light and encodes to sRGB at the end.
That is a coherent choice and it is nowhere ratified. What is the working space?

**Why it matters.** It affects every pixel the product produces, it is expensive to change later, and
it is currently an undocumented implementation detail that other code silently depends on. If a
future feature assumes sRGB-encoded intermediates, colours will shift and nobody will know why.

**Options.**

| | Option | Cost | Consequence |
|---|---|---|---|
| **C-1** | **Ratify linear-light working space** as implemented, in an ADR. | **S** | Zero code change; the choice becomes binding and documented. |
| **C-2** | Switch to sRGB-space compositing. | **L** | Changes every blend result; requires re-baselining every golden. Almost certainly wrong. |

**Recommendation: C-1.**

The implementation is already correct by the usual standard (linear compositing is what a renderer
should do), and C-2 would invalidate the entire visual evidence base for no benefit. This is the
cheapest decision in the packet: it costs an ADR and changes no code.

**Update on decision:** ADR-0012 (new), `ARCHITECTURE.md` colour section,
`REQUIREMENTS_TRACEABILITY_MATRIX.md` OQ-10, `S-19`.

---

## D-7 · OQ-13 — crash recovery

**The question.** The product autosaves. If the tab crashes between autosaves, what should happen on
next load: offer the last autosave, refuse to guess, or something else?

**Why it matters.** Data loss is the failure users forgive least, and the current behaviour is
unspecified rather than wrong — which means it is also untested.

**Options.**

| | Option | Cost | Consequence |
|---|---|---|---|
| **R-1** | **Offer recovery on load** with a clear "recovered from autosave, saved at HH:MM" banner and a one-click discard. | **M** | Industry-standard, needs a dirty-flag written alongside the autosave and a recovery UI. |
| **R-2** | **Autosave silently replaces** the stored project. Current behaviour. | **S** | Specified but harsh: a crash loses everything since the last autosave with no warning. |
| **R-3** | **Journal every command** and replay. | **L** | Best possible recovery, largest build, and it duplicates the undo history into persistence. |

**Recommendation: R-1.**

R-2 is what happens today and it is defensible only if stated. R-1 is the expected behaviour in every
tool in this category and is a contained piece of work — a dirty flag, a second storage key, and a
banner.

**Update on decision:** ADR-0013 (new), `REQUIREMENTS_TRACEABILITY_MATRIX.md` OQ-13,
persistence documentation.

---

## Summary table

| # | Decision | Recommendation | Cost | Blocks Stage 12? |
|---|---|---|---|---|
| D-1 | Flag F — WebGPU requirement / fallback | **F-1: require WebGPU** | S | **YES** |
| D-2 | OQ-14 — 3-D layer background occlusion | **O-2: transparent default** | S | no |
| D-3 | OQ-1/OQ-7 — modifier / expression stage | **M-2: constrained modifiers** | M | no |
| D-4 | OQ-3/OQ-4 — video layers | **V-1: out of scope** | S | no |
| D-5 | OQ-5 — audio preview vs export | **AU-1: fix playback to mix** — ✅ **DECIDED (`mix`) and implemented** | M | no (was a release blocker; cleared) |
| D-6 | OQ-10 — colour working space | **C-1: ratify linear** | S | no |
| D-7 | OQ-13 — crash recovery | **R-1: offer recovery** | M | no |

**Only D-1 blocks Stage 12.** D-5 blocked *release* regardless of stage, because it was a correctness
failure between what the author hears and what ships.

> ### Decisions taken on 2026-11-02, after this packet was written
>
> | Decision | Chosen | Status |
> |---|---|---|
> | **D-5** — audio preview vs export | **AU-1: fix playback to mix** (owner: `mix`) | **implemented and verified** — preview calls the export mixdown; `audio-preview-export-parity.test.ts` holds them together |
> | **H-3** — text below WCAG AA (not in this packet; raised separately) | **fix** — retune the token in both themes and add a regression test | **implemented and verified** — 0 failures of 111 in both themes; a structural tick bug was found and fixed underneath it |
>
> **D-1 through D-4, D-6 and D-7 remain open.** D-1 still blocks Stage 12, and nothing has changed
> about it.

**Total cost if all seven recommendations are accepted: 2 S + 3 M + 1 S + 1 M ≈ two to three weeks
of focused work**, most of it D-3 and D-5.

---

## What happens if you decide nothing

Nothing breaks immediately, and that is the trap. The product keeps working, the tests stay green,
and the following remain true:

- Stage 12 stays blocked, because Flag F is a precondition for any rendering work it would contain.
- The audio divergence ships: authors hear one mix and export another.
- A new 3-D layer is an opaque black rectangle until the author finds the alpha control.
- The architecture description keeps promising a modifier stage that does not exist.
- `kind: 'video'` keeps looking like a capability to every new reader of the schema.

None of these fail a test. That is the point of this packet.
