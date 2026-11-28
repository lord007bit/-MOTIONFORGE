# H-12 work in progress — not closed

The experimental `@mf/gpu` particle compute module is exported but is NOT called by app evaluation. CPU simulation remains authoritative. No scoring change.

- Fixture: `apps/motionforge/gpu-fixtures/particle-compute.{html,ts}`.
- Unit: 14 passed; stride mutation 9 → 8 previously observed 1 failed / 13 passed.
- Typecheck clean after fixture and dispatcher cleanup.
- Real GPU run: 6 parity failures / 2 passes. Initial compilation failure (`smooth` reserved WGSL keyword) fixed to `noise_smooth`.
- GPU failure log: `h12-compute-gpu.log` (before cleanup changes, which have only been typechecked/unit-tested).
- Position tolerance remains ZERO, including turbulence. Earlier draft turbulence tolerance 1e-3 removed before executing comparisons.
- Measured X deltas: gravity 60 steps 0.00002288818359375; attract 10 steps 0.000003814697265625; drag and procedural 10 steps 7.152557373046875e-7; turbulence 10 steps 0.000011444091796875.

## Next

1. Diagnose double-intermediate CPU vs f32 GPU integration, beginning with procedural constant velocity. Do not adjust CPU snapshots or loosen tolerance just to pass.
2. Comparator currently truncates mismatched lengths and does not compare identity; harden it before trusting closure measurements. Require nonzero compared counts in all scenarios.
3. Validate full state/force buffer contracts, bounds, zero capacity, finite inputs, device limits and cleanup failure paths. The split physical buffers do not implement the original spec's binding layout, despite matching field lists.
4. Add centre-guard, multi-force/evolution, death and emission coverage; current tests do not cover those merely because comments mention them.
5. Cache pipelines/buffers before any performance claim. Current experiment allocates/readbacks each step.
6. Only after parity: wire actual evaluation with explicit CPU fallback and test actual draft/preview rendered instance limits. Current fixture verifies dispatch count and pure draw-budget values, NOT app GPU routing or draw consumption.

H-10 design-first work and later execution steps remain pending. No new stage declared complete.

## Follow-up: precision isolated; comparison/preflight hardened

Completed subsequent work:
- Comparator now rejects incorrect GPU/CPU lengths, invalid alive flags and nonfinite values; reports live identity mismatches and deltas for every live float field. It does not treat zero compared particles as success; fixture tests require 256 compared records.
- Comparator tests first failed 8 cases; reverting the comparator after repair again produced 8 failed / 21 passed.
- Dispatcher preflight checks capacity, step/time, force count, exact buffer lengths, finite values and alive/force flags. Empty capacity returns without GPU calls. Readback excludes allocation padding (important for one-particle integer buffers). Buffers are destroyed in finally.
- Preflight tests first failed 6 cases; removing preflight after repair again produced 6 failed / 23 passed.
- Restored: focused unit 29 passed; full unit 69 files / 1425 passed; typecheck clean.
- Hardened GPU suite: 6 parity failures / 3 passes. No acceptance tolerance or CPU snapshot was changed. Kernel remains unconnected to app evaluation.

### Controlled arithmetic measurement

256 constant-velocity records, no forces or emission; one dispatch. CPU expression is `fround(x + vx * dt)` using the original JS double dt; GPU output is independently compared against that and two arithmetic models.

| dt | CPU/GPU mismatches | rounded-dt-only mismatches | separate-f32 multiply/add mismatches | max CPU position delta |
| --- | ---: | ---: | ---: | ---: |
| 1/60 | 5/256 | 2/256 | 0/256 | 9.5367431640625e-7 |
| 1/64 | 0/256 | 0/256 | 0/256 | 0 |

Uploaded 1/60 = 0.01666666753590107, versus JS 0.016666666666666666. Slot 129 distinguishes intermediate rounding from dt rounding: CPU and rounded-dt-only = 0.19404761493206024; separate f32 and GPU = 0.19404762983322144. Slot 27 distinguishes dt rounding: CPU = -12.798809051513672; both f32 models and GPU = -12.798810005187988. This proves two independent precision changes on this backend, not merely an inferred explanation from test names. Does not prove equivalence of a future emulation algorithm or other GPUs.

Evidence: h12-precision.log, h12-compute-gpu-hardened.log, h12-comparator-mutation.log, h12-preflight-mutation.log.

### Decision needed (NOT yet accepted)

Ordinary WGSL f32 is not interchangeable with unchanged JS double-intermediate CPU arithmetic at zero position tolerance. Options: continue H-12 with explicit higher-precision arithmetic emulation and field-by-field validation (larger implementation; success not yet established), or owner-authorised deferral preserving CPU simulation and removing the unshipped experiment from production exports before moving to H-10 design. Neither option permits widening tolerance, altering reference snapshots, claiming a parity pass, or improving the scorecard now.

## Owner decision applied

Owner selected deferral. ADR-0007 records acceptance and containment. Experiment moved to `apps/motionforge/gpu-fixtures/particle-compute-experiment.ts`; no production @mf/gpu export remains. Latest relocated checks: typecheck clean; focused 29 units passed; GPU runner reports nine successful test expectations, comprising **three actual probe passes and six expected parity failures**. These are NOT nine parity passes. H-10 design written at `docs/design/H10_DEPTH_COMPOSITING.md`; no compositor code changed yet.
