# Golden scene evidence

Six scenes rendered through the real pipeline: document → `@mf/eval` → `@mf/scene3d` → three
`WebGPURenderer` → MF-owned texture → readback. Every stage is the shipping implementation.

**Environment:** Chrome 131.0.6778.33 (Playwright Chromium), headless, **SwiftShader software
Vulkan**, `devicePixelRatio` 1 (and a 2× run), three 0.187.0, target 320×240.
User agent recorded verbatim: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36
(KHTML, like Gecko) Chrome/131.0.6778.33 Safari/537.36`.

These are **correctness** measurements, not hardware performance. Assertions are structural
(coverage, variety, relative brightness of known regions) rather than pixel hashes, because a hash
would pin the baselines to one rasteriser instead of to the scene.

## Results at 1×

| Scene | Coverage | Variety | Mean luma | Draw calls | Objects | Probes |
| --- | --- | --- | --- | --- | --- | --- |
| primitive-gallery | 0.0613 | 0.6321 | 66.5 | 7 | 7 | centre 25.7 |
| material-study | 0.1092 | 0.6915 | 55.1 | 10 | 10 | matte 20.3, glossy 21.8 |
| lighting-shadows | 0.6082 | 0.0456 | 117.3 | 3 | 2 | **shadow 105.0, lit 121.9** |
| animated | 0.0933 | 0.6509 | 69.2 | 2 | 2 | left 46.8, right 35.7 |
| mixed-2d-3d | 0.0601 | 0.8367 | 84.9 | 1 | 1 | centre 79.8 |
| alpha-layered | 0.1049 | 0.8885 | 67.3 | 2 | 2 | overlap 80.5, **corner 0.0** |

What each row establishes:

- **primitive-gallery** — seven draws for seven primitives, one draw call each. All seven shapes
  construct, transform and shade.
- **material-study** — ten spheres, five roughness values × two metalness values. `matte` and
  `glossy` probes differ, proving material parameters reach the shader.
- **lighting-shadows** — the important row. The region under the cube is **105.0** against **121.9**
  for an open region of the same plane. Shadows are rendering. This scene's low variety (0.0456) is
  expected: one ground plane fills most of the frame at nearly one brightness.
- **animated** — two objects, left probe 46.8 vs right 35.7, so both are present and distinguishably
  shaded.
- **mixed-2d-3d** — a single capsule over a transparent background, 84.9 mean luma.
- **alpha-layered** — the critical alpha row. The corner is **exactly 0**, i.e. fully transparent
  outside both spheres: no background is being painted. The overlap region is 80.5, so the 45%-alpha
  front sphere composites over the back one.

## Determinism

The animated scene (position, rotation and camera-FOV tracks) is evaluated and rendered at frames
0, 10, 20, 30, then evaluated and rendered again:

```
repeatable=true  animated=true  distinctFrames=4
0:e3c6f85e  10:ada32c3a  20:d23cad75  30:58017f9e
```

- **repeatable** — the same frame renders identically twice, so no state leaks between frames.
- **animated** — four distinct hashes, so the tracks genuinely drive the scene.

Both are asserted. Before the tracks were added, all four frames hashed identically and
`repeatable` passed perfectly while proving nothing.

## 2× device pixel ratio

The same six scenes at 640×480:

- No scene failed.
- Target size is 640×480 for all six, confirming the pipeline takes target size from the scene and
  not from a constant.
- Coverage agrees with the 1× run within 0.05 and mean luma within 15 for every scene.

The readback row padding is 256-byte aligned and the width changes from 320 to 640, so a padding bug
that happened to be harmless at 1× would appear here as a sheared or colour-shifted image. It does
not.

## Not claimed

- No hardware GPU rendering. Every pixel here came from SwiftShader.
- No anti-aliasing. MSAA is deliberately off; silhouettes are aliased and that is visible in the
  images.
- No tone mapping evaluation, no shadow-softness evaluation, no real-display review.
