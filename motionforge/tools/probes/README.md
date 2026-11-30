# Ad-hoc verification probes

Throwaway Playwright scripts used during Stage 2/3 verification to drive the live
dev server and print observed values. They are kept because a few of them are the
only record of how a specific number in the stage reports was obtained, but they
are **not** part of the test suite and are not run by any npm script.

The durable equivalents live in `tests/`:

| Probe | Durable replacement |
|---|---|
| `anim.mjs` (keyframe + gizmo driving) | `tests/e2e/workflow.spec.ts` |
| `cmp.mjs` (GPU ↔ reference comparison) | `tests/gpu/reference-comparison.spec.ts` |
| `gz.mjs`, `gz2.mjs`, `gr.mjs` (gizmo drags) | `tests/unit/gizmo.test.ts`, `tests/e2e/selection.spec.ts` |
| `ev.mjs` (evaluation) | `tests/unit/anim-core.test.ts`, `tests/unit/render-ref.test.ts` |
| `tlv.mjs` (timeline) | `tests/e2e/app.spec.ts`, `tests/e2e/workflow.spec.ts` |

`tools/capture-evidence.mjs` is the supported one: it regenerates
`docs/evidence/stage3/` and fails loudly rather than writing a screenshot of
something that did not happen.

**Output location (renovation R1).** `anim.mjs`, `gr.mjs` and `gz.mjs` used to write their
screenshots to an absolute path that, at the time, was the repository root — which is how
`timeline-anim.png`, `graph-proof.png` and `gizmo-proof.png` ended up committed there (now archived
under `docs/archive/root-history/screenshots/`). They now write to `tmp/probes/`, which is ignored.
`ev.mjs` and the `tools/capture-*.mjs` scripts are deliberate evidence-capture tools and still write
into `docs/evidence/**`; run them only when you mean to refresh recorded evidence.
