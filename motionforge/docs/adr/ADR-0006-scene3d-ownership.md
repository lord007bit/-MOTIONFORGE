# ADR-0006 — Scene graph ownership (Flag I)

**Status:** Accepted
**Date:** 2026-11-01
**Related:** ADR-0005 (integration route), ADR-0004 (simulation/GPU split)

---

## Context

Stage 10 introduces `@mf/scene3d`. The risk it carries is not "can three.js draw a cube" — it
can — but **ownership**: a 3D scene graph is a second place where objects live, and a second
place where objects live is a second document, a second animation system and a second source of
truth waiting to happen. This ADR fixes the boundaries before any object is constructed.

## Decision

### 1. `@mf/scene3d` is the sole constructor of three.js objects

Nothing else may `new Mesh(...)`, allocate a `BufferGeometry`, or hold a `Material`. This is the
approved contract, and it is enforced by two boundary rules:

- `no-package-imports-three` — only `@mf/scene3d` and `apps/` may import `three`.
- `eval-does-not-import-scene3d` — the evaluator cannot reach the scene package.
- `render-does-not-import-scene3d` — orchestration cannot construct a scene graph.

### 2. The adapter contract

```
SceneGraphPort.buildOrUpdate(ir: EvaluatedScene3D, cache: SceneCache): RenderHandle
```

Named `SceneGraphPort` with a `buildOrUpdate` verb because the two halves are different
operations with different costs: **build** happens once per scene, **update** happens every
frame and must be allocation-free in the steady state.

`RenderHandle` is what the caller renders through — scene, camera, and the resource accounting
needed to prove disposal. It is deliberately not a bare `Scene`, so that the render path cannot
reach past the adapter into three.

### 3. Identity and mapping

| Concern | Decision |
| --- | --- |
| `LayerId → Object3D` | A `Map` owned by the cache, keyed by the document's `LayerId`. Stable across frames; an entry is created on first sight and updated thereafter. |
| Object identity across frames | The **same** `Object3D` instance is reused for as long as the layer exists. Its `uuid` is the check: a rebuild that produced new objects would change uuids and silently drop per-object GPU state. |
| Layer added | Object created, parented, and recorded. |
| Layer removed | Object **detached and disposed**, and its cache entries for geometry/material are released if unreferenced. Removal is not "hide it" — an invisible object still costs a draw-call decision and holds GPU memory. |
| Layer reordered | Objects are re-parented in order; geometry, materials and uuids do not change. Order is the `children` array index. |
| Asset changes | The geometry key includes the asset hash, so a changed asset produces a cache miss and a new geometry; the old one is disposed when its refcount hits zero. |

### 4. Caching

- **Geometry** keyed by `(kind, parameters hash)`. Two boxes with the same dimensions share one
  `BufferGeometry`. Refcounted; disposed at zero.
- **Material** keyed by the full material parameter set, including colour-space-resolved colours.
  Sharing is what keeps shader compilation to one program per distinct material, which is the
  dominant first-frame cost.
- **Invalidation** is by key comparison, never by timestamps or "did anything change" flags.

### 5. Transform update strategy

Per frame the adapter writes `position`, `quaternion`, `scale` and `visible` directly from the
evaluated IR. It calls `updateMatrixWorld` once on the scene root rather than letting three
update per object. No matrix is decomposed back out of the document; the IR carries the
components.

### 6. Resource ownership and disposal

`@mf/scene3d` owns: `BufferGeometry`, `Material`, `Texture`, and any `Object3D` it created.
`@mf/gpu` owns: the `GPUDevice`, the render targets, and the command encoder. The `RenderHandle`
exposes `dispose()`, which releases the first set and **never** touches the second — asserted by
the P3a test, which disposes the three integration and then proves MotionForge's device and
texture are still usable.

### 7. What `@mf/scene3d` must never become

- **Not an animation authority.** No `AnimationMixer`, no `Clock`, no `requestAnimationFrame`
  inside the package. Every transform comes from the IR, which comes from `@mf/anim` at an
  integer frame.
- **Not a document.** It holds no `ProjectDocument`, no undo stack, no persistence. Everything it
  draws derives from IR; if the scene graph were deleted and rebuilt from the IR, the picture
  would be identical.
- **Not a second device owner.** It cannot call `requestDevice`; the renderer and device are
  handed in.

## Consequences

**Enabled:** one place to look for 3D behaviour; identical output whether the scene graph was
built incrementally or from scratch; disposal is auditable because there is a single owner.

**Cost:** the adapter must maintain a bidirectional mapping (IR → object, object → cache entry),
and cache keys must be computed from IR every frame. Both are cheap relative to the draw calls
they avoid, and both are measured in the Stage 10 performance report.

**Risk accepted:** the cache is a correctness hazard if a key omits a field that affects output.
The mitigation is that cache behaviour is tested directly (reuse, invalidation, disposal), not
inferred from a picture that happens to look right.

## Implementation notes (added during Stage 10 build)

These were discovered while implementing the contract above. They are recorded here because each
one either changed the design or proved something the design assumed.

### `handle.objects` must be the live map, not a snapshot

`dispose()` originally cleared an internal record map while handing the caller a copy, so a
disposed handle still claimed to own objects it had already detached. Any caller iterating it
after disposal would render a scene of orphans. The view is now the same `Map` the handle
returns, and a test asserts `objects.size === 0` after `dispose()`.

### Cache keys must be exact, including colour space

`materialKey` originally keyed textures by asset id alone. The same asset sampled as a base-colour
map and as a normal map needs two different decodes — sRGB for the picture, linear for the data —
so keying by id would have let a map created for one slot be reused in the other with the wrong
decode. Keys now include the colour space. A test uses a colour difference of one part in a
thousand to prove the key is exact rather than merely close.

### The 3D track family was being silently dropped

This is the most important finding of the implementation, and it was found by a test that checked
a value at a frame where animation and static differ.

`@mf/anim`'s `narrowDocumentTracks` is the single boundary where a stored track becomes an
animatable one, and it recognises two families: the six 2D transforms, and `effect.<id>.<param>`.
3D paths (`object.<id>.position.x` and friends) were a third family that nobody had taught it
about. Every 3D track was therefore rejected as "not animatable in this build" — **before reaching
a 3D resolver that was already correct**. A fully animated 3D layer evaluated to its static pose at
every frame, with no crash, no warning and no visible symptom other than "the animation does not
play".

`isScene3DPath` now recognises the family. The interesting part is not the fix but why it was
invisible: the rejection path is reported in `narrowDocumentTracks`'s `rejected` array, and no
caller surfaced it. The general lesson — a filter that drops work it does not understand will do so
quietly unless something counts what it dropped.

### Enforcing ownership needed a source-level test, not a dependency rule

A dependency-cruiser rule for "only scene3d may import three" was written, probed, and **removed**:
`three` is a root devDependency and is not resolvable from `packages/engine/eval`, so an illegal
import there produces no dependency edge at all rather than an illegal one. (The pre-existing
`headless-no-three` rule has the same blind spot and has never been able to fire.) The rule is
instead enforced in `tests/integration/scene3d-boundaries.test.ts`, which reads source and whose
failure path is exercised against synthetic violations. The two rules that *do* work in
dependency-cruiser — `eval-does-not-import-scene3d` and `render-does-not-import-scene3d` — were
verified by injecting violations and watching them fail.

## Test coverage of this ADR

`tests/unit/scene3d-graph.test.ts` (25 tests) covers: identity across one frame and across fifty,
`LayerId → Object3D` stability under transform change and array reordering, geometry sharing and
invalidation, the refcount case where one of two users changes shape, survival across a one-frame
hide, material sharing and colour-exact separation, add/remove/reorder, hierarchy including
child-listed-before-parent, disposal releasing every cache entry, double-dispose safety, and cache
key determinism (float equality, order independence, primitive separation, colour-space
separation).
