# H-10 / C.1 — Depth-aware 2D insertion into a 3D scene

Status: **Design proposal; implementation not started.** Written after owner-authorised H-12 deferral (ADR-0007), before compositor changes. No depth-compositing claim or score change.

## 1. Existing boundary and the actual defect

`Scene3DRuntime.prepare` builds the scene, renders on the `viewport3d` device, then calls `bridge.readTarget` and places flat RGBA in the render map. `Scene3DNode.rendered` has no usable scene-depth relationship for an independent 2D layer. The preview compositor lives on a different device (ADR-0005 addendum 2). Its image upload is a deliberate cross-device boundary; a GPUTexture cannot be passed across it.

Adding a depth attachment alone cannot recover a surface already hidden behind the nearest fragment. A single final RGBA plus nearest-depth image is insufficient for general transparent insertion. If a transparent 2D plane sits behind a near object but in front of a far one, both front coverage and the far backdrop are needed. Do not implement `if planeDepth < depth then blend` against the sole flattened result and call this solved.

## 2. Meaning of “between” — explicit opt-in, no invented z

Existing 2D layers retain stack order and have no implicit world z. Introduce an optional persistent **depth placement** relation on an eligible 2D layer:

- targetSceneLayerId: an existing scene3d layer in the same composition;
- cameraDistance: finite positive distance in the active scene camera's view space;
- mode: screen-aligned-plane (only initial supported mode).

Coordinates: camera looks down view-space -Z; distance d = -viewPosition.z. Smaller positive d is nearer. Only camera.near < d < camera.far is valid. Equality belongs to the front partition (3D wins ties). This is not normalized device depth and must not depend on reverse-Z or projection near/far nonlinearities. Plane coverage remains the evaluated 2D raster in composition coordinates; there is no perspective scaling of its content in this first mode. Label this explicitly; do not imply a world-space card.

The inserted layer is consumed at its target scene's stack slot and must NOT also draw at its original stack slot. Other 2D layers retain their current stack ordering around that group. Restrict initially to one inserted layer per scene. Reject cycles, scene-as-insert, multiple inserts and cross-composition references with visible diagnostics; no silent fallback to flat rendering. Deleting the target must offer/perform an undoable detach restoring ordinary stack placement, not leave a dangling relation.

Old documents without the relation retain byte-for-byte rendering semantics. Serialize/parse/validate/undo the relation together. New optional inspector controls must be selection-scoped and use existing landmarks. No new create path: Add layer remains the single creation menu. Do not expose controls until the route is functional.

## 3. Chosen rendering approach: depth-partitioned scene passes

Render two color partitions on the SAME existing viewport3d device, using the same camera, transforms, light evaluation and output color conversion:

1. Far: retain fragments with d > planeDistance; discard other fragments BEFORE depth testing/writing.
2. Near: retain fragments with d <= planeDistance; discard other fragments BEFORE depth testing/writing.

Each pass has its own depth test, with cleared depth/transparent color, so the far pass contains geometry hidden by the near geometry in the ordinary scene. This is fragment-level camera-space clipping, not object-centre sorting: a single mesh may straddle the plane. Clipping must not fabricate cut-surface caps. Shadow-map generation uses the original scene; clipping is only for camera color passes, not shadow-casting geometry. Patch materials non-destructively and restore them in finally; cached ordinary rendering must be unaffected.

A bridge capability spike must demonstrate camera-space clipping on the supported Three WebGPU materials, with validation scopes and readback. If that API is unavailable, implement an explicit shader/material adapter or stop with an explained limitation; do not approximate by whole-object visibility. The spike is not the feature.

Transfer partition colors through the existing CPU readback/upload seam. No cross-device texture sharing and no third device. The 2D compositor schedules three operations at the scene's stack slot: far scene, inserted layer, near scene. These are logically a depth-aware scene group, not two independent user layers. The partition threshold and camera state must participate in cache keys. Preview and export must run the same grouping path.

### Initial supported surface scope

Opaque scene materials with depthWrite enabled, no transmission, and ordinary scene group composition. Transparency, depthWrite=false, multi-insert planes, scene-wide masks/effects/non-normal blends or opacity below one are NOT silently approximated: before implementation exposes insertion, report an explicit incompatibility with the affected scene/layer. An unsupported request must not render a plausible flat result and claim success. If transparent scene support becomes required, design ordered fragment accumulation/depth peeling separately; two opaque partitions are not enough for arbitrary transparency.

The inserted 2D layer may be transparent. Its own masks/effects rasterize before insertion. Group-level 3D effects are excluded initially because applying them independently to far/near changes their meaning.

## 4. Blend modes and alpha

Use existing premultiplied linear-light compositing, not new per-mode formulas. Let B be the stack below the scene, F far scene, P evaluated inserted layer, N near scene:

    C0 = sourceOver(B, F)
    C1 = blend(C0, P, insertedLayer.blendMode)
    C2 = sourceOver(C1, N)

All 12 existing blend modes operate against C0 (which includes the far scene and underlying 2D content). Near opaque fragments occlude the inserted layer and are not inputs to its blend operation. Empty far/near pixels are transparent, not black. Apply the inserted layer's opacity once. For alpha-zero P, the output must equal an ordinary scene over B within the existing measured raster limits; do not assume this without testing.

Do not interpolate depth across the device seam; partition classification is already decided per fragment on the scene device. Anti-aliased coverage requires matching scene rendering configuration; the known H-9 environment limitation remains separate. Acceptance samples must be strictly interior, with edge-count tests tracked separately and tolerances unchanged.

## 5. CPU reference limits

The 2D reference renderer cannot rasterize the Three scene to authoritative per-fragment camera depth. Therefore no full CPU-vs-GPU 3D geometry parity claim is possible in this implementation. It CAN validate the composition of supplied partition RGBA arrays using existing blend math. Test all 12 modes and transparent inserted pixels there, with measured GPU differences against current tolerances.

Geometry-depth correctness is a GPU end-to-end claim, validated with analytically located opaque geometry and numeric pixel measurements. It must not rely on mock depth buffers. If WebGPU is unavailable, depth insertion is unavailable with a visible reason; the CPU-only path must not pretend to support it.

## 6. Resource budget and concurrency

Extend the scene target budget to count actual color AND depth allocations for both passes, including bridge-owned depth attachments. Do not reuse `colourTextureBytes` as if it counted depth. At 1920x1080, two RGBA8 colors + two depth32float attachments = 33,177,600 bytes (31.640625 MiB), before any retained ordinary target, shadows or staging. At 3840x2160 this is 132,710,400 bytes (126.5625 MiB): refuse under a 64 MiB target budget unless an explicitly budgeted sequential strategy is implemented. Do not silently raise the budget.

Readback staging, CPU partition arrays and preview uploads need separate bounded ownership/accounting; the scene target budget is not a total memory bound. Reserve/pin all required targets transactionally, release on refusal/failure, and include the refusal in skipped-layer diagnostics. Retain the runtime's serialization lock across both passes and readback. Resize/export, deletion, device loss and teardown must release both partitions before clearing maps.

## 7. Acceptance and mutation plan (before closure)

A. Real authored scene: far blue geometry at d=8, near red geometry at d=2, both with overlapping screen footprints. Insert an opaque green 2D layer at d=5; render again at d=1 without changing stack order. Use unlit colors, fixed orthographic camera, no effects/shadows for the baseline. Save full RGBA buffers and report color counts plus stable interior sample coordinates. At d=5 the near-object interior must be red and a far-only interior green; at d=1 both must be green. Count changed pixels, require nonzero and match the known interior areas. No adjective substitutes for this measurement.

B. Translucent inserted plane: compare far-only interior to the analytical alpha-over result, near-covered interior unchanged. Missing far partition must fail this test.

C. Single mesh straddles the plane: visible partition boundary follows fragment depth, not object centre. Mutating classification to object sorting must fail.

D. All 12 blend modes: known far backdrop + inserted raster, existing CPU blend oracle, fixed current tolerances. Near opaque interior unaffected. Mutation using the already-flattened near color as blend backdrop must fail.

E. Neutral cases: disabled/detached placement and alpha-zero insertion preserve existing scene rendering; deleted target restores stack placement through undoable action. Unknown/unsupported input visibly refused, not ignored.

F. Preview and export produce the same depth relation. Test scene/camera/plane animation invalidates caches. Mutating group scheduling to ordinary flat stack composition must fail A. Reversing the partition predicate or using normalized depth as view distance must fail A/C.

G. Budget/lifecycle: refusal before partial allocation; release on resize, deletion and device loss; no third device; pinned-target eviction prohibited. Mutation removing two-partition reservations must fail resource tests.

## 8. Implementation sequence

1. Review/validate schema and restricted semantics; prove the fragment-clipping capability with numeric readback (no UI promise).
2. Add document/IR relation and validation tests; update dependency graph/serialization/undo.
3. Add transactional partition resources, clipping pass adapter and explicit capability/refusal diagnostics.
4. Add compiler grouping and far/insert/near scheduling plus blend-oracle tests.
5. Wire preview/export and selection-scoped inspector; test actual authored-document path.
6. Run required failing-first and mutation tests, numeric evidence, full regressions and scorecard recomputation.

H-10 remains OPEN until acceptance A and the relevant surrounding behavior are demonstrated. This document alone changes no feature status.

## Capability gate result (2026-11-03)

Implemented the capability probe, not the feature. Three 0.187.0 `ClippingGroup` splits an actual single slanted MeshStandardMaterial mesh into two 2048-pixel halves; transformed clipping planes follow camera translation. Native depth32float attachment repair was necessary first: forced far-last draw originally overwrote the near object. Production bridge/runtime repair is mutation-verified and regression-tested. See `docs/evidence/stage3/H10_CAPABILITY.md` for exact counts and limits.

Next is sequence item 2 (document/IR relation), followed by actual compositor grouping and resource integration. H-10 remains open. Do not mistake this gate for the authored-plane-between-objects acceptance test.

## Implemented scope and acceptance (2026-11-03)

H-10's authored between-vs-front acceptance is now demonstrated through real evaluator/runtime/compiler/GPU and through built-app inspector, preview, undo, persistence and PNG export. See `docs/evidence/stage3/H10_COMPLETION.md`.

Implementation refinements: sequential far/near rendering reuses one color+depth pair; two partition readbacks remain distinct. Shadows are explicitly excluded for this first supported mode (rather than claiming untested shadow integration). The six modes present in both schema and IR are tested; the earlier “12” wording was not grounded in the code. Source grouping and multi-insert remain explicitly unsupported. There is currently no layer-deletion command in the product; malformed imported dangling relations are rejected by validation, and “Ordinary layer stack” provides undoable explicit detachment. A future layer-deletion command must detach dependent relations atomically.

This supersedes the earlier capability-only status. No claim of arbitrary 3D transparency or world-space 2D cards is added.
