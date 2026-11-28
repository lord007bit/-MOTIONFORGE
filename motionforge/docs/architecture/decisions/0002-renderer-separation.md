# ADR-0002: Separate the renderer into a reference oracle, a test-only soft renderer, and GPU production backends

- **Status:** Accepted
- **Date:** 2026-10-31
- **Deciders:** Project owner (approval recorded 2026-10-31); implementing engineer
- **Tags:** rendering, testing, correctness, boundaries

## Context

Stage 2 shipped a GPU renderer (`@mf/gpu` executing a plan compiled by
`@mf/render`). Its correctness evidence was: unit tests on compilation and
resources, plus GPU tests that read back pixels and compare them to values
measured from the same renderer. That proves the renderer is *self-consistent*.
It does not prove the pixels are correct, because a rendering bug that is
accepted into the baseline produces stable output too.

The proposal names the answer — a CPU reference rasteriser — and
`ARCHITECTURE_REVIEW_FLAGS.md` recorded Flag F as requiring an owner decision on
two points: the three-way renderer split, and whether the degraded software
renderer is a shipped feature.

The Stage 2 remediation closed with this requirement outstanding, correctly
blocked rather than approximated by wrapping the GPU renderer.

## Options considered

### Option 1 — Three-way split, with an independent CPU oracle — **SELECTED**

Three contracts with distinct purposes:

| Contract | Purpose | Constraint |
|---|---|---|
| `@mf/render-ref` | Independent CPU correctness oracle | Correctness over speed; no GPU dependency; outside the user bundle |
| `@mf/render-soft` | Degraded interactive fallback | **Test-only; not shipped initially** |
| GPU backends | Production rendering | Validated against the reference within documented tolerances |

- **Pros:** Every golden test compares against an implementation that shares no
  code with the thing under test, so a bug cannot hide by agreeing with itself.
  Tolerances become an explicit, documented contract per backend rather than an
  implicit "whatever the GPU last produced".
- **Cons:** A second rasteriser to maintain. Two implementations can disagree for
  legitimate reasons (antialiasing), which requires a documented tolerance policy.
- **Cost / risk:** Moderate. The supported subset is small today (transformed
  solid rectangles), so the reference is tractable now and will grow with the IR.

### Option 2 — Wrapper around the GPU renderer presented as a reference

Have a "reference" that drives the GPU and returns its pixels.

- **Pros:** Almost no work.
- **Cons:** This is not a reference. Every test would compare the renderer with
  itself, making the suite circular and worthless for correctness. Explicitly
  forbidden by the owner.
- **Cost / risk:** Zero build cost, total loss of evidential value.

### Option 3 — No reference; golden tests pin GPU output

Capture GPU output as baselines and diff against it on later runs.

- **Pros:** Catches regressions in output over time.
- **Cons:** Establishes correctness by assumption. The first run's pixels — bugs
  included — become the definition of correct. Cannot answer "is this frame
  right?", only "did it change?".
- **Cost / risk:** Cheap, but it converts a correctness question into a
  consistency question and labels the result "golden".

### Option 4 — Do nothing / defer

Stage 2's CPU-reference requirement stays open.

- **What breaks:** The IR correctness gate cannot be claimed. Stage 3's golden
  suite (§13) has no valid oracle, so the "first genuine golden visual
  verification suite" cannot be built honestly. Any golden suite built without
  it would be a regression detector mislabelled as verification.

## Decision

**We will separate rendering into three contracts: `@mf/render-ref` as an
independent CPU correctness oracle, `@mf/render-soft` as a test-only concept that
is not shipped, and GPU backends as the production renderers validated against
the reference within documented per-backend tolerances.**

`render-ref` must be functionally independent of `@mf/gpu`: it may share the
immutable IR schema and the mathematical specifications, but not the
implementation of the operations it verifies, and it must never call or wrap the
GPU renderer. `render-soft` is **not** authorised as a user-facing fallback and
is **not** merged into `render-ref` — they are distinct concepts because the
reference must be allowed to be slow and exact, while a fallback must be fast and
may be approximate.

This follows `clean-architecture` (a second implementation of a boundary is the
strongest possible test of that boundary) and `test-quality` (an oracle must be
independent of the system under test, or it tests nothing).

## Consequences

- **Positive:** Correctness claims become meaningful. Tolerance policy is
  explicit and per backend. The reference is also the natural oracle for the
  Stage 3 golden suite and for future backends. Sharing only the IR schema makes
  the IR's renderer-independence testable for the first time.
- **Negative / accepted trade-offs:** Two implementations to keep in step as the
  IR grows; each new node type must be implemented twice. The reference is slow,
  so it is unsuitable for interaction and must stay out of the user bundle.
  Differences from GPU antialiasing are expected and must be documented rather
  than tuned away.
- **Follow-up:** Document the supported reference subset and the explicit list of
  unsupported operations. Establish per-backend tolerances derived from measured
  behaviour, not adjusted until tests pass. Revisit the `render-soft` shipping
  decision if a real need for a no-GPU fallback appears; it remains a separate
  concept regardless.

## Compliance

Enforced by:

- A dependency test asserting `@mf/render-ref` has no edge to `@mf/gpu` and that
  no GPU module is reachable from it (dependency-cruiser rule plus a unit test).
- Independence tests that run the reference in a headless environment with no
  device, and a test proving reference output is not derived from GPU output.
- A deliberate-discrepancy test: corrupt a fixture and assert the reference and
  the GPU disagree, proving the comparison has power to detect failure.
- Bundle-size evidence showing the reference is absent from the production build.
