# The 3D subsystem

How `@mf/scene3d` fits into MotionForge, and where every boundary sits.

## The one-paragraph version

A 3D layer is a **document object**. The evaluator turns it into immutable IR with every animated
value already resolved at an integer frame. `@mf/scene3d` builds a three.js scene graph from that
IR and caches geometry and materials. A renderer draws it into a texture that MotionForge owns. The
result becomes **an image** and flows through the existing 2D compositing path, which places it,
masks it, fades it, blends it and orders it with no 3D-specific code.

## Boundaries

| Concern | Owner | Never |
| --- | --- | --- |
| Persistent scene data | `@mf/doc` (`layer.scene`) | Not in three objects; not in the viewport |
| Animation values | `@mf/anim` (`sampleTrack`) | No `AnimationMixer`, no `Clock`, no second interpolator |
| Evaluation → IR | `@mf/eval/scene3d.ts` | Never imports three or `@mf/scene3d` |
| Scene graph, geometry, materials, caches | `@mf/scene3d` | Never creates a device or a texture |
| GPU device, targets, memory | `@mf/gpu` | Never knows what a scene is |
| Plan compilation, compositing | `@mf/render` | Never builds a scene graph |
| Renderer construction, viewport | App (`features/viewport3d/`) | Never mutates the document directly |

Each of these is enforced by a test or a rule, not by convention:

- `three-only-in-scene3d` — `tests/integration/scene3d-boundaries.test.ts` scans every package
  outside `scene3d/` for an import of three, with the failure path exercised.
- `eval-does-not-import-scene3d`, `render-does-not-import-scene3d` — dependency-cruiser rules,
  each verified by injecting a violation.
- `@mf/eval` has no three dependency at all.

### Why the three rule is a source scan, not a dependency rule

It was written as a dependency-cruiser rule first and it **never fired**. `three` is a root
devDependency and does not resolve from `packages/engine/eval`, so an illegal import there produces
*no dependency edge* rather than an illegal one. The pre-existing `headless-no-three` rule has the
same blind spot and has never been able to fire either. The enforceable form reads source, which
does not depend on module resolution.

## Data flow, one frame

```
ProjectDocument (layer.scene: Scene3D)
        │
        │  evaluateFrame(doc, frame)
        │    └─ buildScene3DNode: every animated value via sampleTrack(track, frame)
        ▼
Scene3DNode  (immutable IR: numbers and arrays; rendered: null)
        │
        │  Scene3DRuntime.renderLayers(nodes)
        │    ├─ buildOrUpdate(node, cache, previousHandle)   ← identity preserved
        │    ├─ renderScene(...)  → three draws into MF's texture
        │    └─ copyTextureToBuffer readback → pixels
        ▼
Scene3DRender { width, height, pixels, contentHash }
        │
        │  evaluateFrame(doc, frame, { scene3dRenders })
        ▼
Scene3DNode with rendered: Scene3DRender
        │
        │  compileFrame → DrawCommand with image: ImageOp
        │  (assetId "scene3d:<id>", uvs, contentHash)
        ▼
2D compositing: masks → effects → blend → composite, unchanged
```

The `image: ImageOp` at the end is the whole design. By the time the compiler runs, the 3D scene has
already become pixels, and pixels are the thing the compositing path has been handling correctly
since Stage 5.

## The scene graph adapter

`buildOrUpdate(ir, cache, previous)` returns a `RenderHandle`. It is the only place in the codebase
that constructs a three `Object3D`.

**Stable identity.** The same object id yields the same `Object3D` for as long as it exists. The
test asserts `uuid` equality, which can only change if the object was recreated. Identity is
preserved across transform changes, array reordering, and fifty consecutive frames.

**Refcounted resources.** Two objects sharing a sphere both hold a reference; the geometry is
disposed at zero. This matters for a specific bug: a "compare against last frame" cache disposes
geometry when an object is hidden for one frame and re-uploads on show, which is a visible hitch
every time an author toggles visibility. Tested directly.

**Exact cache keys.** `geometryKey('box', {width: 0.1+0.2})` equals `geometryKey('box', {width:
0.3})`, because floats are rounded to six decimals before stringifying and keys are sorted. Material
keys include the colour space of each texture, because the same asset sampled as colour and as data
needs two different decodes. A test uses a one-part-in-a-thousand colour difference to prove the key
is exact rather than merely close.

**Disposal never touches the device.** `handle.dispose()` takes no arguments — it has no way to
reach a device even if it wanted to. P3a proved three destroys only the *views* it created around an
externally-attached texture, so MF's texture and device survive renderer disposal.

## Colour

Linear-light throughout, exactly one conversion to display-referred at the output pass.

- Authored colours are linear triples in the document.
- `buildMaterial` sets them with an explicit `LinearSRGBColorSpace` conversion so a reader can see
  which space a triple is in.
- A base-colour texture is display-referred and is decoded (sRGB); a normal or roughness map is
  **data** and is not decoded. Getting this wrong bends every normal and produces lighting that is
  subtly wrong everywhere and obviously wrong nowhere.
- The readback contains sRGB-encoded RGBA8, which is what `ImageOp` expects. No second conversion.

## The 3D→2D seam

A 3D layer compiles to a draw carrying `image: ImageOp`, using the same quad-placement maths and the
same mask/effect/blend passes as an image layer. Verified in `tests/unit/scene3d-composite.test.ts`:

- the draw carries the rendered pixels and a `scene3d:<id>` asset id;
- the quad covers the frame at identity scale, with UVs spanning 0..1;
- layer opacity reaches `draw.color.a`;
- paint order between 2D layers is preserved;
- a masked 3D layer produces mask passes;
- a missing render emits `SCENE3D_TEXTURE_MISSING` and **skips** the draw rather than painting black.

That last point is the one that matters most in practice: "the 3D render did not arrive" and "the
3D render is black" are different facts, and painting a black rectangle makes them
indistinguishable.

## Known limitation: depth is not composited

The 3D render is a flat RGBA image by the time it reaches the compositor. Depth is **not** carried
through, so 2D layers cannot interleave with 3D geometry by depth. P3a proved a depth texture can be
attached and read back distinctly, so the route exists — but Stage 10 does not implement depth-aware
compositing and makes no claim to it.

## Known limitation: the frame path reads back

See ADR-0005's addendum. Rendering costs 0.8 ms p50 at 720p; readback costs 101.7 ms p50 on
SwiftShader. The route supports zero-copy compositing; the shipped frame path does not use it
because the readback path is the one whose compositing behaviour is proven. No 1080p60 claim is made.

## The viewport

`features/viewport3d/` owns the canvas, the orbit state, and nothing else.

- **Orbit/pan/dolly** are pure functions in `orbit.ts`, tested without a DOM. Pan scales with
  distance so a drag feels the same at every zoom; dolly is exponential so each notch is a constant
  ratio; elevation is clamped short of the poles because the look-at matrix is singular there.
- **Persistent transforms go through commands.** The gizmo calls `setObjectTransform`, which is a
  pure `ProjectDocument → ProjectDocument` and therefore undoable. There is no local copy of a
  transform anywhere in the component.
- **The orbit state is not document state.** Where the view camera is, is a view preference; where a
  camera *object* is, is document data and goes through a command.
- **No WebGPU means a message, not a black rectangle.** The overlay says why.

## Testing

| Suite | Proves |
| --- | --- |
| `scene3d-graph.test.ts` (25) | identity, caching, refcounts, hierarchy, disposal, key determinism |
| `scene3d-primitives.test.ts` (23) | seven primitives, pivots, cameras, lights, shadow flags |
| `scene3d-eval.test.ts` (10) | determinism, `@mf/anim` routing, the 3D-path narrowing regression |
| `scene3d-composite.test.ts` (11) | the `ImageOp` seam, ordering, masks, missing-render handling |
| `scene3d-document.test.ts` (15) | save/reload round trip, undo/redo, camera fallback |
| `scene3d-orbit.test.ts` (18) | navigation maths |
| `scene3d-boundaries.test.ts` (4) | three ownership, with the failure path exercised |
| `tests/gpu/scene3d-golden.spec.ts` (8) | six scenes on a real device, 1× and 2× DPR, determinism |

The GPU suite asserts **structural** facts (coverage, variety, relative brightness of known
regions), not pixel hashes, because it runs on SwiftShader and a hash would pin the baselines to one
rasteriser rather than to the scene.
