# Composition, blending and effects specification

**Status:** normative for Stage 4.
**Companion:** `color-management.md` (working space, alpha policy, output
conversion). Where the two overlap, the colour specification wins.

This document defines the *mathematics* of every composition operation Stage 4
ships, so that an implementation can be checked against a written formula instead
of against another implementation.

---

## 1. Layer model

A composition is an ordered list of layers, painted index 0 first.

```
Layer = solid | shape | group | composition-reference
```

| Kind | Renders | Notes |
|---|---|---|
| `solid` | A solid rectangle (Stage 2 behaviour, unchanged) | Default 100×100, hue from index |
| `shape` | A real geometric primitive (§2) | fill + stroke |
| `group` | Nothing itself; its children render | Provides a transform that composes onto children |
| `composition-ref` | A nested composition (§6) | Cycle-checked |

Later stages added `image`, `text`, `particle` and `scene3d` layers, plus node-graph content on a
layer (§8).

**Which layers take masks, effects and track mattes (R5, BUG-38).** Every 2D layer kind does:
`solid`, `shape`, `image`, `group`, `composition-ref`, `text` and `particle`, and any of them when
it hosts a graph. Each kind's evaluated node carries `masks`, `effects` and `matte`, and the
compiler treats them identically (§3, §5). The inspector's *Effects and masks* section is offered
for exactly these kinds (`availabilityFor`, `tests/unit/inspector-availability.test.ts`).
`scene3d` layers are excluded: their content is a three.js render with its own lighting model.
Shape *geometry* rows in that section (fill, stroke, primitive) apply only to `shape` layers;
other kinds see a one-line explanation instead.

### 1.1 Transform inheritance

A child's composition-space transform is its own transform composed with every
ancestor group transform, outermost first:

```
M_child = M_group1 · M_group2 · ... · M_self
```

All matrices are `Mat3` in the same convention as `@mf/ir`, and composition is
matrix multiplication in the order written (column-vector convention). A group's
transform therefore moves everything inside it, including a nested composition's
rendered result.

Opacity inherits **multiplicatively**: a child at 0.5 inside a group at 0.5 renders
at 0.25. This is the only interpretation consistent with "the group is a layer
whose alpha applies to its contents".

Visibility inherits: hiding a group hides its children. Locking inherits: a child
of a locked group cannot be transformed.

### 1.2 Ordering

Painter's order within a level is document order. A group's children paint
between the group's position in the parent list, i.e. the group is its children
flattened at that point — there is no implicit isolation group.

---

## 2. Shape primitives

All shapes are defined in **layer-local space**, with the layer's origin at
`(0,0)` and the shape occupying `[x, x+w] × [y, y+h]` for the primitive's own
bounding box. The layer transform then places it in composition space.

| Primitive | Parameters | Definition |
|---|---|---|
| `rect` | `x, y, width, height, cornerRadius` | Axis-aligned rectangle; `cornerRadius` rounds all four corners with circular arcs |
| `ellipse` | `x, y, width, height` | Axis-aligned ellipse inscribed in the box |
| `line` | `x1, y1, x2, y2, width` | A stroked segment; its geometry is the stroke, not a filled region |
| `polygon` | `sides ≥ 3, radius, rotationDeg` | Regular polygon centred in its box, first vertex pointing up before rotation |
| `path` | `points[] (polyline), closed` | Polyline or closed polygon through the given points |

### 2.1 Fill and stroke

- **Fill**: solid linear colour, alpha `fill.a`.
- **Stroke**: solid linear colour with `stroke.width` in layer-local units,
  drawn **centred** on the path. Stroke is painted after fill (on top), matching
  the conventional vector model.
- Stroke of width 0 or fill alpha 0 removes that component; neither is drawn as a
  degenerate artefact.

#### Unsupported: stroke caps and joins on the GPU path

The reference renderer strokes by testing the exact signed distance of the shape
against half the stroke width. Every end cap and every corner join is therefore
rounded.

The GPU path strokes with **one flat quad per segment** (see `strokeQuad` in
`packages/engine/render/src/compile.ts`). A straight run of the stroke is then
geometrically identical to the reference and matches it byte for byte — this is
asserted by the `shape: line stroke interior` parity case. A cap or a join is a
butt-ended rectangle rather than a round one, which is a visible difference of
whole pixels at segment ends.

This is stated rather than papered over:

- The `shape: line stroke` parity case carries a **declared exclusion** naming
  the magnitude it is granted (and the suite withdraws the exemption if the
  difference ever grows past it).
- Closing the gap needs a cap polygon per segment end (and mitre/round joins for
  polylines). That is a geometry change, not a tolerance, and is not claimed here.

No document is rejected for having a stroke: both renderers draw one, and the
interior agrees exactly.

### 2.2 Coverage

Coverage is decided per pixel centre by the same inverse-mapping rule the
reference uses for rectangles: transform the pixel centre into layer-local space
and test the shape's inside predicate. **No antialiasing** — see
`color-management.md` §11 and the Stage 3 limitation; hard edges are the stated
contract on both paths, and adding AA is a separate decision that touches every
baseline.

### 2.3 Animated shape properties

Shape parameters are ordinary numeric properties with dotted paths
(`shape.cornerRadius`, `shape.points…`), so they animate through the same
`@mf/anim` machinery as transform properties. The animatable subset is:

`transform.*` (as Stage 3), `shape.cornerRadius`, `shape.radius`, `shape.width`,
`shape.x`, `shape.y`, `fill.a`, `stroke.width`.

---

## 3. Masks

A layer may carry an ordered list of masks. A mask is a shape used as an alpha
source.

### 3.1 Semantics

```
coverage(p) = combine over masks in order, starting from
              0 if the first mask's mode is `add`, and 1 (fully visible) otherwise
```

The starting value follows the convention compositors share (After Effects among them): a first
`add` mask reveals only where it is, a first `subtract` hides only where it is. Until R5 this
section said "starting from 1" for every chain, which made a lone `add` mask — the UI's default
mode — change nothing in the reference while the GPU clipped to it (BUG-36). An empty mask list is
still coverage 1 everywhere.

| Mode | Operation | Meaning |
|---|---|---|
| `add` | `α = α_out + m` (clamped) | Reveals |
| `subtract` | `α = α_out · (1 − m)` | Hides where the mask is |
| `intersect` | `α = α_out · m` | Keeps only where the mask is |

- Order matters for `add`/`subtract`; `intersect` is order-independent but is
  evaluated in order for determinism.
- `add` after the first mask is a union, which a GPU pass that only multiplies its source cannot
  express. The GPU plan keeps the layer's unmasked pixels in a target of its own for such a chain
  (`MaskPass.unmaskedSource`) and recovers the coverage so far as the ratio of masked to unmasked
  alpha.
- `inverted: true` replaces `m` with `1 − m` **before** combination.
- When a layer has **no** masks, `coverage(p) = 1` everywhere. An empty mask list
  and a fully-revealing mask must produce identical pixels, and this is tested.

### 3.2 Track mattes (schema v7, R5.3)

A layer may name **one other layer of the same composition** as its track matte:
`layer.matte = { layerId, mode }`. The matte is a stencil, not a mask shape: its *rendered
pixels* decide where the layer shows.

```
v(p) = clamp01( alpha:          M.a(p)
                luma:           0.2126·M.r(p) + 0.7152·M.g(p) + 0.0722·M.b(p) )   // M premultiplied, linear
v(p) = 1 − v(p)                 for alpha-inverted and luma-inverted
layer(p) = layer(p) · v(p)      all four premultiplied channels
```

Rules:

- **Order.** The matte is applied to the layer's surface **after** its masks and its effect stack
  and **before** it is composited (blend mode, opacity) into its parent. A glow therefore cannot
  escape its matte.
- **The source is rendered as a full layer** — transform, masks, effects, blend-independent — at
  the same frame, whether or not it is visible: hiding the matte layer is the normal state. Its
  own track matte is ignored while it is a matte source, which is what makes matte references
  acyclic by construction (a matte's matte can never reach back).
- **Luma is premultiplied linear Rec. 709.** A half-transparent white matte has luma ½, as its
  alpha does; an encoded-space luma would make luma and alpha mattes disagree on grey.
- **A matte that draws nothing** this frame (outside its in/out range, empty, fully transparent)
  is a transparent matte: an alpha matte hides the layer, an inverted one shows it.
- **Validation.** `layerId` must exist in the same composition and must not be the layer itself;
  the four modes are the only accepted values. Commands that delete, ungroup, paste or
  precompose layers keep references valid: deleting a matte layer removes the matte from the
  layers that used it (they are shown whole), and a matte copied with its layer follows the copy.
- **App behaviour.** Choosing a matte hides the matte layer (one undo entry); clearing the matte
  re-shows it if no other layer still uses it. The layer row shows a badge (`◐ A`, `◐ Ai`, `◐ L`,
  `◐ Li`) that opens the matte menu, and the source row is tagged `matte`.

Parity: the four modes are exact (max delta 0) on opaque fixtures; the inverted modes and a
blurred luma matte are within 1 (§5.6, half-float intermediates).

### 3.3 Feather

`feather` is a distance in layer-local units over which coverage ramps linearly
from 0 at the outside to 1 inside the shape boundary.

```
m(p) = clamp01((d(p) − 0) / feather)   with d = signed distance inside the shape
```

`feather = 0` gives a hard edge (the default and the only value that exactly
matches an unmasked hard-edged layer). Feather is a **documented exception** to
the no-antialiasing rule: it is a mask property with its own explicit
definition, not a global AA choice. The reference and the GPU must agree on it or
the case is excluded from comparison — §3.4.

### 3.4 Alpha handling

Coverage multiplies the layer's **own** alpha, premultiplied colour included:

```
c_out = c_layer · coverage
a_out = a_layer · coverage
```

Masks are data, not colour: they are never linearised or encoded.

### 3.5 Explicitly unsupported mask combinations

Stated rather than approximated:

| Combination | Behaviour |
|---|---|
| A mask on a **group** | Applied to the flattened children of that group (implemented) |
| A mask on a nested-composition layer | Applied to the nested result (implemented) |
| A mask whose shape is a `line` | Rejected at validation — a zero-area mask has no defined inside |
| Feather on the GPU path, before Stage 4's mask pass | Falls back to hard edge **with a compile diagnostic naming the layer**; it is reported, never silently approximated |
| Two masks in `intersect` order with feather on both | Implemented in the reference; GPU comparison excluded and the exclusion is recorded in the manifest |

---

## 4. Blend modes

### 4.1 Formulation

Blend modes follow the W3C compositing formulation, evaluated on
**un-premultiplied linear** colour:

```
co = (1 − αb)·αs·Cs + αs·αb·B(Cb, Cs) + (1 − αs)·αb·Cb
αo = αs + αb·(1 − αs)
```

where `B` is the per-mode blend function, `Cs`/`Cb` are un-premultiplied source
and backdrop, `αs`/`αb` their alphas.

The premultiplied result is `co` scaled appropriately by the caller; the
implementation stores premultiplied values as everywhere else.

### 4.2 Blend functions

| Mode | `B(Cb, Cs)` per channel |
|---|---|
| `normal` | `Cs` |
| `multiply` | `Cb · Cs` |
| `screen` | `Cb + Cs − Cb·Cs` |
| `add` | `Cb + Cs` (**not clamped** in intermediate — over-range is resolved at output) |
| `difference` | `|Cb − Cs|` |
| `overlay` | `Cb ≤ 0.5 ? 2·Cb·Cs : 1 − 2·(1−Cb)·(1−Cs)` |

### 4.3 Rules

- **Blending happens in linear light.** `multiply` in encoded space is a
  different (and wrong) operation, and the specification names the space so the
  difference is a test failure rather than a matter of taste.
- **Every mode is its own maths.** No mode is implemented by renaming another or
  by flipping arguments.
- **Transparent backdrop**: `B` is never evaluated against an undefined backdrop.
  With `αb = 0` the formula reduces to `co = αs·Cs`, which is source-over — tested
  for every mode.
- **Fully transparent source** leaves the backdrop untouched — tested for every
  mode.
- **`overlay` is asymmetric** by definition (`B(Cb,Cs) ≠ B(Cs,Cb)`) and is tested
  for that asymmetry, so a swapped implementation fails.

---

## 5. Effects

An effect is a deterministic operation on a layer's rendered image, applied in
stack order **after** the layer is rendered and **before** it is composited into
its parent.

### 5.1 Effect model

| Field | Meaning |
|---|---|
| `id`, `type` | Stable identity and kind |
| `enabled` | Disabled effects are skipped entirely (not evaluated-and-multiplied-by-0) |
| `params` | Type-specific, validated ranges |
| `opacity` | Effect mix, `0..1` |

**Mix**: `out = mix(input, effect(input), opacity)` per channel. `opacity = 0` is
identical to `enabled: false` and is tested to be so.

### 5.2 The v1 set

Deliberately small, each with real semantics:

| Effect | Parameters | Semantics | Passes |
|---|---|---|---|
| `gaussian-blur` | `radius` px (≥0), `sigma` derived as `radius/3` | Separable Gaussian, two 1-D passes, **clamped** edge sampling | 2 (+1 if radius > 0 and the image is 2-D) |
| `directional-blur` | `angleDeg`, `length` px | Line integral of `length` samples along the direction, uniform weights | 1 |
| `brightness-contrast` | `brightness` (−1..1), `contrast` (−1..1) | `(c − 0.5)·k + 0.5 + b`, `k = (1+c)/(1−c)` for `c ≥ 0`, `k = 1+c` for `c < 0`, in **linear** light | 1 |
| `hue-saturation` | `hueDeg`, `saturation` (−1..1), `lightness` (−1..1) | Linear RGB → HSL → adjust → linear RGB; `saturation −1` is fully desaturated | 1 |
| `levels` | `inLow, inHigh, gamma, outLow, outHigh` | `out = outLow + (outHigh−outLow)·clamp01((c−inLow)/(inHigh−inLow))^(1/gamma)` | 1 |
| `drop-shadow` | `offsetX, offsetY, blur, color, opacity` | Offset, blurred silhouette composited under the source | 2 |

Explicitly **not** shipped in v1: displacement, chromatic aberration, particle
systems, any effect requiring 3D, and any effect whose semantics are not defined
above. A shorter honest list beats a longer superficial one. (Glow, a gradient ramp,
fill and tint were added in schema v7 — §5.6 — under the same rule: each has a
closed-form definition, a reference implementation and a parity case.)

### 5.3 Colour space behaviour

Every effect operates on **linear** values and applies **no** transfer function.
This is a testable property (`colour-pipeline.test.ts` scans effect sources).
Blur in particular averages linear light; the test asserts a linear-space
midpoint on a black/white gradient and fails if the implementation averages
encoded values.

### 5.4 Ordering and passes

Effects are applied in stack order. Each effect may introduce additional
passes; the compiler emits them with explicit `dependsOn` edges so ordering is
data, not execution-order convention.

Resource rule: each pass allocates one intermediate target at composition size
and releases it when the next pass consumes it. The number of live targets is
bounded by the chain's peak requirement, not by the number of effects.

### 5.5 Option parameters and effect colours

Some parameters are **switches**, not quantities: `gradient-ramp.shape` is `0` (linear) or `1`
(radial). The catalogue marks them with `options`; the UI shows labelled buttons, and they are
**not** in the property registry and **not** animatable — interpolating between "linear" and
"radial" has no meaning. The renderer reads `≥ 0.5` as radial, so a value off the grid from an
imported file still renders one of the two.

Effect colours (`color`, `secondaryColor`) are stored sRGB-encoded, like the document's other
UI-authored colours, and decoded to linear when the frame is evaluated. They are registry properties of type
`color`, so they key through typed colour tracks (schema v6) and interpolate in linear light.

### 5.6 The v7 additions: glow, gradient ramp, fill, tint

All four operate on the layer's premultiplied linear surface; `L` is Rec. 709 luminance of the
**straight** colour, `0.2126 r + 0.7152 g + 0.0722 b`. The effect's `opacity` is its mix (§5.1).

| Effect | Parameters | Semantics | Passes |
|---|---|---|---|
| `glow` | `radius` px, `threshold` 0..1, `intensity` 0..4 | Bright pass: each premultiplied pixel × `w = clamp01((L − threshold) / max(1e-4, 1 − threshold))`. Blur it with the `gaussian-blur` kernel (sigma = radius/3, clamped edges). `out = min(1, src + intensity · blurred)` per premultiplied channel | 3 (bright; blur H; blur V, which also combines) |
| `gradient-ramp` | `startX, startY, endX, endY` (composition px), `shape` (switch), `color` (default black), `secondaryColor` (default white) | A **generator**: sampled at pixel centres, `t = clamp01((p − s)·(e − s) / |e − s|²)` (linear) or `clamp01(|p − s| / |e − s|)` (radial); colour = lerp(color, secondaryColor, t) in linear light; alpha = lerp of the two alphas × the layer's alpha (the ramp fills the layer's own silhouette). A zero-length ramp is `color` everywhere. A new ramp spans its composition, (0, 0) → (width, height) | 1 |
| `fill` | `color` (default opaque white) | Straight colour → `lerp(c, color.rgb, color.a)`; the layer's alpha is unchanged. `color.a` is how much of the colour replaces the layer's own | 1 |
| `tint` | `color` (maps black, default black), `secondaryColor` (maps white, default white) | Straight colour → `lerp(color.rgb, secondaryColor.rgb, clamp01(L))`; alpha unchanged | 1 |

Colour operations (`fill`, `tint`) un-premultiply, transform and re-premultiply, skipping fully
transparent pixels, so a translucent edge keeps its coverage.

**Precision.** GPU intermediates are `rgba16float`, evaluated in float32; the reference renderer
uses float64. Where a value falls on an 8-bit rounding boundary after a half-float store, one
byte can flip, so the parity suite declares a precision floor of **1** (`halfFloatFloor`) for:
every glow case, both ramp shapes, soft-edged fill, tint after glow, the inverted and the
blurred-luma track mattes. Gaussian-based cases keep the existing `blurFloor` of 1. Everything
else — colour effects, fill and tint on hard edges, alpha and luma mattes — is exact (delta 0).
Effect parity fixtures contain **no strokes**: the GPU path's stroke caps differ from the
reference (§2.1, "Unsupported: stroke caps and joins on the GPU path"), which would swamp the
effect under test.

**Output encoding.** A translucent output pixel is written as `round(255 · encode(straight) · a)`
— encode the straight colour, then premultiply — on both paths; encoding the premultiplied value
would darken every soft edge.

**Graph image mattes on the GPU plan.** A node graph's `composite.mask` node multiplies by a
matte image's alpha (or its inverse) — exactly the track-matte arithmetic — so `render-bridge.ts`
maps it onto `MattePass` at opacity 1. A partial-opacity image matte has no `MattePass` field and
stays a declared unsupported case (before R5.3 every image matte was). Layer masks keep their
own `mask` passes (§3.1). `render-bridge.ts` has no production caller (ARCH-03): shipping graphs
execute on the CPU (§8). This mapping applies only to the GPU graph path, if R5.6 is ever justified
(ADR-0021).

---

## 6. Nested compositions

A `composition-ref` layer renders another composition's evaluated result as its
own image.

- **Timing.** The nested composition is evaluated at the **parent's frame**,
  mapped through the nested composition's own fps ratio. Frame `f` at 30 fps
  inside a 60 fps parent is `round(f · 30/60)`. Mapping is integer and
  deterministic; the rational fps model makes it exact at common ratios.
- **Transform.** The nested result is placed by the reference layer's transform,
  and scaled so that the nested composition's pixel dimensions map to the
  layer's `width`/`height` box.
- **Cycles.** Reference cycles are detected by depth-first search over the
  composition graph at **validation** time and again at evaluation time. A cycle
  is a typed error naming the path (`A → B → A`), never a stack overflow.
- **Depth limit.** `IR_LIMITS.maxNestingDepth = 8`. Exceeding it is a typed error,
  not a crash — unbounded recursion is excluded by construction.
- **Missing target.** A reference to a non-existent composition is a validation
  error with the offending layer's path.
- **Resource lifecycle.** A nested evaluation allocates its own targets and
  releases them before the parent's pass continues; nesting does not multiply live
  memory beyond the depth actually used.

---

## 7. Determinism requirements

Every operation in this document must satisfy:

1. Same document + same frame → identical bytes.
2. Independent of the order frames are evaluated in.
3. Independent of wall-clock time, thread count and device.
4. Float operations in a fixed order (no associative reordering, no
   parallel-reduction non-determinism).
5. Cycle detection and nesting depth produce the *same* error every run.

These are asserted by tests, not assumed: the reference renderer is run twice per
case and across reversed frame orders, and the golden suite compares bytes at
tolerance 0.

---

## 8. Node-graph layers (R5)

A layer with a `graphId` renders the graph's output image as its content. That image then goes
through the layer's transform, masks, effects, matte and blend exactly as an `image` layer's
pixels would (ADR-0014 placement).

- **Per-frame evaluation (R5.1).** Preview and export both run graphs inside `evaluateFrame`
  through `createGraphFrameRenderer`. Results are cached by compiled-plan signature, so a still
  graph executes once and a timed or animated one once per distinct frame (ADR-0018).
- **Time.** `value.time` outputs `(frames | seconds) × speed + offset`. The frame is the host
  layer's local frame (`compositionFrame − startFrame`), and seconds is that frame at the
  composition's rate.
- **Animated parameters.** A `number` or `color` parameter animates through tracks on the
  **host layer** at `graph.<nodeId>.<param>`: scalar tracks for numbers, and typed colour tracks
  for colours with values in linear RGBA. At each frame the sampled values replace the authored
  ones, with numbers clamped to the parameter's range. A key of the wrong shape is ignored.
  `enum`, `boolean` and `string` parameters are not animatable.
- **Hit-testing.** The viewport selects a graph layer by its geometry, the full-frame rect under
  the layer transform. `createGraphGeometryRenderer` validates and compiles the graph but does not
  execute it, so a graph layer is selectable exactly when it would draw.
- **View on canvas (R5.5).** The editor can show a selected node's output instead of the graph's.
  Only the preview document is changed (`outputNodeId` retargeted by `withGraphOutputView`), and
  only while that graph's editor is open. Saving and export always use the authored output.
- **`input.layer`.** A graph that reads its layer through a Layer Source node renders nothing and
  reports why. It is an explicit skip in preview and export (ADR-0019).
- **Where graphs execute.** On the CPU (`@mf/graph` `executeGraph`), on the main thread, and
  never on the GPU. The GPU graph path (`render-bridge.ts`) is not wired in (ADR-0021).
