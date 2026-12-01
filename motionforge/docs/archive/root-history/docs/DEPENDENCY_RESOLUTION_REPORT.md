# Prototype Dependency Resolution Report

**Date:** 2026-10-30 · **Pass:** third documentation pass ("Final Prototype Dependency Correction") · **Scope:** documentation only
**Status:** corrections applied, **awaiting owner approval**

---

## 1. What was contradictory

| # | Contradiction | Where | Why it was impossible |
|---|---|---|---|
| A | **P3 depends on P5** | `ARCHITECTURE_REVIEW_FLAGS.md` prototype gate table: `P3 … Gate Stage 10 … Depends on P5 (worker pipeline)` | P3 gated **Stage 10** but depended on a probe assigned to **Stage 11**. A probe cannot gate a stage that precedes the completion of its own dependency. |
| B | **P9 ↔ P10 circular** | Same table: `P9 … Depends on P10` **and** `P10 … Depends on P9` | Each was stated as the other's prerequisite. |

Both were introduced by *my own previous pass*, not by the proposal. Neither is a proposal statement.

---

## 2. Contradiction A — P3 and P5

### What the proposal actually says

| Source | Verbatim | What it establishes |
|---|---|---|
| §3.7 line 324 | *"three's `WebGPURenderer` can be given an existing `GPUDevice`/context — **UNCERTAIN**, must be proven by prototype **P3**."* | P3's question = **device/context sharing** |
| §3.7 line 326 | *"This is a real fallback, not a fantasy, and **it is why P3 is scheduled in the first wave**."* | P3 is scheduled **early**, not after export |
| §8.1 R3 line 1013 | *"**three.js device/context sharing** with our render worker's device … Prototype P3 (first wave)."* | P3 = first wave, again |
| §8.4 A-2 line 1049 | *"a single render worker can sustain preview and export without freezing the UI (believed yes; **measured in P5**)."* | P5's question = **sustained preview+export throughput** |

**The proposal states no P3→P5 or P5→P3 dependency anywhere.** A grep for any line containing both `P3` and `P5` returns only line 1127, which is a *list* of probes needing prototypes — not a dependency statement.

### Resolved dependency

> **P3 requires nothing from P5.** P3 needs a `GPUDevice`, a target texture and a blit — all supplied by `@mf/gpu`, a **Stage 2** artefact. P3's acceptance tests (P3a/P3b/P3c) are satisfiable the moment that contract exists.

The only genuine relationship is **reverse and weaker**:

> **P3 → P5 (soft).** P5's export-throughput measurement should include a 3D-composited frame, so P5's *fidelity* benefits from P3's result. It is not a blocker.

### Why the earlier row was wrong

It conflated two different things: *"the worker pipeline that exists at Stage 2"* with *"the P5 prototype that measures sustained export at Stage 11."* Only the former is a prerequisite, and it is not P5.

### Scheduling, not stage-moving

P3's **gate** stays **Stage 10** — that is the stage that consumes the answer. P3 is nevertheless **executed in the Stage 2–3 window**, exactly as the proposal's *"first wave"* wording requires. Executing early and gating later are separate facts, which is why the corrected tables now carry **separate `Executes` and `Gate` columns**.

This distinction is what made the original contradiction invisible: one column was being asked to carry both meanings.

**No stage was moved. No dependency was deleted.**

---

## 3. Contradiction B — P9 and P10

### Why one "P10" could not work

The script-coverage decision was written as a single item, but it has two halves sitting on **opposite sides** of P9:

- *Which scripts and glyph budgets should the shaping tests cover?* → must be answered **before** P9 has fixtures.
- *Which scripts ship as supported vs experimental?* → can only be answered **after** P9 has evidence.

Stated as one item, it forced the circular phrasing.

### Resolved dependency

> **P10(a) preliminary scoping → P9 → P10(b) final classification**

| Half | Nature | Position | Authorisation |
|---|---|---|---|
| **P10(a)** | Preliminary scoping: scripts, glyph budgets, fixture cases | **Input to** P9 | **Proposed, unapproved** |
| **P9** | Evidence: shaping correctness, atlas memory, A-3 re-shape throughput | The measurement itself | Prototype in the original nine |
| **P10(b)** | Final classification: supported vs experimental, and the export warning list | **Output of** P9 | **Proposed, unapproved** |

No dependency was dropped: the preliminary scoping still precedes P9, and the final classification still depends on P9. The cycle existed only because both were labelled "P10".

---

## 4. Final P1–P10 gate and dependency table

| Probe | Answers | Executes | **Gate** | Depends on |
|---|---|---|---|---|
| **P1** capability probe | Tier A/B/C, codecs, storage APIs | Stage 1 | **Stage 1** | — |
| **P2** determinism harness | Identical IR hashes across call orders / frame rates | Stage 1 | **Stage 1 — gate** | — |
| **P7** expression DSL | Restricted DSL is expressive + fast enough | Stage 1 | **Stage 1** | OQ-7 (owner) |
| **P6** 4K/tiling reality | Must the pass compiler tile from the outset? | Stage 2 | **Stage 2** | P1 |
| **P8** node-graph execution | Graph → `FramePlan` passes at acceptable cost | Stage 6 | **Stage 6** | — |
| **P10(a)** *proposed* | Which scripts/glyph budgets P9 must test | Stage 7, before P9 | **Stage 7** | — |
| **P9** text shaping | Shaping correctness, atlas memory, A-3 throughput | Stage 7 | **Stage 7** | **P10(a)** |
| **P10(b)** *proposed* | Supported vs experimental classification | Stage 7, after P9 | **Stage 7** | **P9** |
| **P4** particle budget | Honest particle ceiling; is GPU compute worth it | Stage 8 | **Stage 8** | P1, P2 |
| **P5** worker/export pipeline | One worker sustains preview **and** export (A-2) | Partial Stage 2 · Complete Stage 11 | **Stage 2** (ownership contract) + **Stage 11** (throughput) | P1, P2; *benefits from* P3 |
| **P5b** *proposed* | Can a verified MP4/WebM actually be produced | Stage 11 | **Stage 11** | P5 (complete) |
| **P3** 3D device sharing | three.js renders into our target on both backends | **Stage 2–3 window** (proposal §3.7 first wave) | **Stage 10** | **Nothing from P5.** Needs only `@mf/gpu` (device/target/blit, Stage 2) |

### Chronological verification

Every edge checked programmatically against execution order:

| Edge | Order test | Result |
|---|---|---|
| P10(a) → P9 | 7 ≤ 7 (sequenced before, same stage) | ✅ OK |
| P9 → P10(b) | 7 ≤ 7 (sequenced after, same stage) | ✅ OK |
| P1 → P6 | 1 ≤ 2 | ✅ OK |
| P1, P2 → P4 | 1 ≤ 8 | ✅ OK |
| P3 → P5 (soft) | 2 ≤ 11 | ✅ OK |
| P5 complete → P5b | 11 ≤ 11 (sequenced after) | ✅ OK |
| **Cycle detection** over the whole graph | — | ✅ **No cycle — DAG** |

No remaining probe depends on one that runs later. No other prototype pairing was inconsistent.

---

## 5. Every change made

### `SKILL_APPLICATION_PLAN.md` — 65,219 → 73,389 bytes

| # | Location | Change |
|---|---|---|
| 1 | §3 Stage 7 row | Gate annotation `(gated by P9, P10)` → `(gated by P9; P10(a) scoping precedes P9, P10(b) classification follows it — both P10 halves proposed and unapproved)` |
| 2 | §3 Stage 10 row | Added `P3 is executed early, in the Stage 2–3 window, per proposal §3.7` |
| 3 | §3 Stage 11 row | `(video gated by P5 + P5b)` → `(video gated by P5's complete result + P5b; P5's partial worker/ownership contract is a Stage 2 input)` |
| 4 | §7.2 P3 row | Dependency column: no longer implies P5; now states execution window vs Stage-10 gate, with the §3.7 line-326 quote |
| 5 | §7.2 P5 row | Split into partial (Stage 2) and complete (Stage 11) results |
| 6 | §7.2 P5b | Given its own row, dependency on P5 explicit |
| 7 | §7.2 P9 row | Depends on P10(a) only; states it must run before the final classification exists |
| 8 | §7.2 P10 row | Split into P10(a) scoping and P10(b) classification; marked **unapproved** |
| 9 | **§7.4 (new)** | "Prototype dependency ordering (resolved)" — full statement of both resolutions with proposal citations and a check that no other pairing is inconsistent |
| 10 | **§11 (new)** | Correction log for this pass (7 entries) plus an explicit "not changed" list |

### `ARCHITECTURE_REVIEW_FLAGS.md` — 40,726 → 45,298 bytes

| # | Location | Change |
|---|---|---|
| 1 | Prototype gate table | Rebuilt with **separate `Executes` and `Gate` columns** — the structural fix that makes "run early, gate late" expressible |
| 2 | P3 row | Dependency `P5 (worker pipeline)` **removed and replaced** with "Nothing from P5 — needs only `@mf/gpu`" |
| 3 | P5 row | Split: partial → Stage 2, complete → Stage 11 |
| 4 | P5b row | Own row, depends on P5 complete |
| 5 | P9 row | Depends on **P10(a)** only |
| 6 | P10 row | Split into P10(a) and P10(b), each marked *proposed, unapproved* |
| 7 | Prose under the table | Three numbered notes: (1) P3 does not depend on P5, with the reason the old entry was wrong; (2) P3 executes early but gates late; (3) P9/P10 are not circular |
| 8 | Flag D | Added an execution note pointing to §3.7 line 326 and stating P3 needs no completed P5 |
| 9 | **Correction log (new)** | 6 entries plus a "not changed" list |

### `.skills/README.md` — **not changed**

Checked with `grep` for every `P1`–`P10`, `prototype` and stage-gate string. The README carries **one** prototype-related line:

> *"**`@mf/gpu` owns the device**, not three.js — until prototype P3 says otherwise in an ADR."*

That statement is **correct and unaffected**: P3 still resolves the device-ownership question, and `@mf/gpu` still owns the device until it does. No change was needed, so none was made.

---

## 6. Preserved, unchanged

| Item | Status |
|---|---|
| `MOTIONFORGE_architecture_proposal.md` | **Unmodified** — 119,032 bytes, 12 sections, `sha256 fd6ef658…4c35e` |
| The twelve stages | **Provisional**, none moved, none added, none removed |
| Skill classifications | 6 CORE · 12 SPECIALIST · 5 QUALITY · 2 REFERENCE = 25 |
| File arithmetic | 454 skill-folder + 6 licence + 5 doc = **465** (recounted this pass) |
| Licence / provenance records | Untouched |
| Knowledge-gap analysis G1–G16 | Untouched |
| Flag severities | Unchanged — B and D remain **Blocker**; A, C, F, I remain **High** |
| Precedence order | Unchanged |
| Implementation | **None.** 0 `package.json`, 0 `node_modules`, 0 `vite.config`, 0 `workspace.yaml` |

---

## 7. Awaiting owner approval

Still **proposed and unapproved** — this pass records them, it does not authorise them:

1. **P5b** — muxing/export verification prototype (not in the original nine).
2. **P10(a)** — preliminary script-coverage scoping.
3. **P10(b)** — final supported/experimental classification.

Two further questions remain owner decisions, unchanged by this pass: **OQ-5** (audio in video exports) and **OQ-7** (expression language).

**No further work has been started.** The twelve stages remain provisional and no stage may begin on the strength of these documents.
