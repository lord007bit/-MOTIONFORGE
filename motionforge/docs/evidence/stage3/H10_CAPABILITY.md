# H-10 capability gate and ordinary-depth prerequisite

Status: capability proved on SwiftShader; **H-10 remains OPEN**. No authored insertion relation, compiler grouping, inspector or preview/export insertion route has been implemented. No scorecard uplift for H-10.

## Real path measured

`depth-partition.ts` creates one registered viewport3d device, supplies it to the production `createThreeBridge`, uses emissive MeshStandardMaterials on Three WebGPU, and reads the actual attached MF color texture through the production bridge. 64×64 orthographic scene, 1× samples, transparent clear. No compositor or mock depth arrays. The fixture is a capability probe, not application integration.

Three 0.187.0 supports fragment-level partitioning through `ClippingGroup`; `clipShadows=false` is set (shadow correctness is not tested by this unlit probe). View-space planes transformed by camera.matrixWorld work for the tested translated camera. Rotation/projection extremes, ties, transparency and shadow integration remain to test.

## A prerequisite bug actually observed

The production bridge constructed RenderTarget with depthBuffer=false even when depth was requested. It also registered a Three DepthTexture wrapper where the backend expected a native GPUTexture, using a numeric Three format rather than a WebGPU format. Previously the runtime requested depth only when shadows were enabled, incorrectly coupling ordinary occlusion to shadows.

Draw-order control: near red square (32×32 pixels) is submitted first; far blue plane (64×64) deliberately submitted last. Before repair full-frame readback was blue 4096, red 0; no GPU validation errors. This proves missing occlusion, rather than assuming depth worked because a texture property existed.

Repair: enable requested depthBuffer; allocate/register native depth32float; always request depth for ordinary scene rendering. Bridge owns/releases depth resources, runtime owns color. Runtime reserves 8 bytes/pixel (RGBA8 + depth32float), and releases bridge attachments before color destruction on resize, eviction, deletion and drop. 64 MiB budget unchanged; a 3840×2160 pair is 66,355,200 bytes (63.28125 MiB); a 4096×2160 pair is 70,778,880 bytes and is refused.

## Exact measurements after repair

| Render | Red (255,0,0,255) | Blue (0,0,255,255) | Transparent (0,0,0,0) |
| --- | ---: | ---: | ---: |
| full two-object scene | 1024 | 3072 | 0 |
| far partition at distance 5 | 0 | 4096 | 0 |
| near partition at distance 5 | 1024 | 0 | 3072 |
| clipping disabled again | 1024 | 3072 | 0 |
| single slanted mesh, full | 4096 | 0 | 0 |
| single slanted mesh, far | 2048 | 0 | 2048 |
| single slanted mesh, near | 2048 | 0 | 2048 |

The far partition recovers the 1024 blue pixels ordinarily hidden behind red. A single slanted mesh crossing the plane splits per fragment, disproving object-centre sorting as the implementation. Camera translated by +10 with scene translated equally retains the expected partition counts. Exactly one registered device added by the fixture. No third production device added.

## Failure and mutation evidence

- Before repair: 1 failed / 2 passed (full scene depth ordering fails).
- Fixed: 3 passed.
- Mutation depthBuffer=false: 1 failed / 2 passed.
- Mutation clipping disabled: 3 failed.
- Mutation remove depth-byte accounting and bridge release calls: 4 unit failures.
- All mutations restored before regressions.

## Regressions

`npm run verify`: typecheck clean; 70 unit files / 1429 tests passed; layer lint and build passed (existing bundle-size warning).
GPU runner: 76 successful expectations = **70 actual passes + 6 explicitly expected H-12 parity failures**. Do not report 76 parity passes.
E2E: 156 passed.

## Next implementation work

Follow `docs/design/H10_DEPTH_COMPOSITING.md`: introduce validated document/IR insertion relation, group far/insert/near in compilation, budget partition resources, and wire actual preview/export and selection-scoped controls. Prove the authored layer-at-distance-5 vs layer-at-distance-1 comparison using color counts. The current probe does NOT meet that feature acceptance criterion.

Follow-up resource audit: existing runtime pin timing should be independently tested across render failure and completion; current ownership tests isolate target allocation/eviction/cleanup and do not prove all render-lock/pin behavior.
