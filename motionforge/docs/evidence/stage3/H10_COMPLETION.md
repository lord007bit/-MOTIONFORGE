# H-10 — authored depth placement completed (scoped)

Date: 2026-11-03. **H-10 fixed for the explicitly supported screen-aligned insertion scope.** This supersedes the earlier capability-only/open status. No claim of arbitrary transparent 3D interleaving, multiple inserted planes or general world-space cards.

## What is functional

Select an ungrouped drawable 2D layer; in Transform → Depth placement choose a 3D scene and set Camera distance. Smaller positive distance is nearer. The inserted layer is consumed at the scene's stack position, not drawn twice. Detach via “Ordinary layer stack”. The relation is persisted in the canonical document, validated, and edited through normal undo/history.

The evaluator produces a camera-distance partition request, then schedules far scene → inserted 2D layer → near scene after matching render results arrive. The production Three bridge performs fragment clipping in camera space and restores original scene parenting in finally. Preview and export use the existing two-evaluation production route. A scene-only 3D editing viewport explicitly strips the partition request so it displays the full scene.

## Supported limits, explicitly shown in UI and diagnostics

One ungrouped drawable 2D layer per visible root 3D scene. Scene must have identity 2D transform, opacity one, normal scene blend, no scene masks/effects/shadows, and opaque depth-writing materials. Source 2D layers retain their normal transforms, alpha, masks/effects and blend pipeline. Camera distance must be strictly between camera near/far. Unsupported requests are reported and the insertion is not silently rendered flat. WebGPU required.

The source schema actually contains **six** blend modes, not twelve as stated in the work order: normal, multiply, screen, add, difference, overlay. All six were tested against the existing linear CPU blend oracle without changing a tolerance.

## Required visual claim — proven through actual document evaluation/compiler/executor

64×64 authored composition: far blue plane at camera distance 8, near red square at 2; full-frame green 2D layer. Both frames retain the same layer stack order; only authored cameraDistance changes.

| Insert distance | Red RGBA 255,0,0,255 | Green RGBA 0,255,0,255 |
| --- | ---: | ---: |
| 5, between objects | 1024 | 3072 |
| 1, in front of both | 0 | 4096 |

Exactly **1024 pixels differ**. No inference from a depth attachment or a device counter.

With source alpha 0.5 at distance 5: far-only interior = **[0,188,188,255]**, near interior = **[255,0,0,255]**. With source alpha 0: output = original full scene, red 1024 + blue 3072. Out-of-camera-range distance explicitly refused.

The real built-app UI test seeds an analytic saved scene, authors the relation through the inspector, edits distance, verifies preview pixels, performs a single Undo, saves/reloads, and exports a real PNG via Export media. Preview at its 128×128 backing size: red 4096 + green 12288. Downloaded 64×64 PNG: red 1024 + green 3072. This exercises production preview/worker/export, not only the fixture.

3D editor regression: before stripping the partition request, red count was zero; fixed editor frame is red 58081 + blue 174243. This view intentionally shows the complete scene, not the inserted 2D composite.

## Bugs found and repaired along the route

1. 3D results were image draws but were not isolated like image nodes. Mixing into a flat-color batch lost the far backdrop for translucent inserts. `compile.ts` now isolates scene3d image draws. Measured bad half-alpha output [0,127,0,255], fixed [0,188,188,255].
2. `signatureOfNode` treated scene3d as `unknown:<id>`. Same-frame content/depth edits could therefore suppress preview submission. Signature now includes render contentHash, placement, transform/opacity/masks/effects and size, without stringifying megapixel buffers.
3. NumberField Enter committed twice: it committed then triggered synchronous native blur before React cleared draft state. The old test did not focus its input, hiding the bug. Focused test observed two calls; synchronous consumed-draft guard fixes Enter and prevents Escape committing on blur.
4. Runtime cached-target hit unpinned the target during use, while newly rendered targets had no completion unpin. Hits now pin; render completion/failure unpins in finally. Partition scene parenting is restored on readback failure too.
5. Separate 3D editing viewport initially inherited a composition-only partition request. It now renders the whole scene.

## Failure / mutation evidence

| Mutation or observed regression | Result |
| --- | --- |
| Ignore authored placement, use ordinary stack | 7 GPU failures / 1 pass (overlay case is intentionally not claimed as a detector) |
| Remove 3D image isolation | half-alpha GPU test fails |
| Remove scene3d signature branch | 1 unit failure / 6 pass |
| Restore NumberField duplicate Enter/blur path | 1 unit failure / 15 pass |
| Restore old pin behavior / remove completion unpin | 2 unit failures / 4 pass |
| Remove graph restoration after partition | 1 unit failure / 5 pass |
| Leave partition in 3D editing view | 1 e2e failure |

Every mutation restored. Earlier depth-attachment and clipping mutations remain in H10_CAPABILITY.md.

## Resource scope

Far and near renders are **sequential**, reusing one pinned native color+depth pair after each readback completes. No extra device for partitions. Existing 64 MiB scene-target ceiling counts RGBA8 + depth32float (8 bytes/pixel). Two returned CPU color arrays and preview image uploads remain separate from that GPU target budget. This is not a total application-memory bound. Sequential reuse supersedes the original two-resident-target design estimate.

## Final validation

- `npm run verify`: typecheck, **72 unit files / 1439 tests**, dependency-boundary lint, production build passed. Existing bundle-size and harfbuzz externalization warnings remain warnings, not hidden failures.
- Full GPU suite: **80 actual passes + 6 expected H-12 parity failures** (86 successful runner expectations). No H-12 parity success claimed.
- Full built-app e2e suite: **158 passed**.
- No pixel tolerance increased; CPU snapshots unchanged.

Raw logs: h10-authored-final.log, h10-e2e-final.log, h10-final-verify.log, h10-final-gpu.log, h10-final-e2e.log and named mutation logs in this directory.
