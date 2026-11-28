# Colour management specification

**Status:** normative. Gate item 1 of Stage 4.
**Supersedes:** the implicit colour contract of Stages 1–3, which this document
states explicitly rather than changes.
**Owner decisions recorded here:** OQ-2 option (b), Flag K.
**Related ADR:** `docs/architecture/decisions/0003-colour-pipeline-and-config-authority.md`.

This document is the single authority for how a number becomes a pixel in
MotionForge. Where a Three.js API, a UI preference or a convenience default
disagrees with this document, this document wins.

---

## 1. Colour versus data

A value entering the pipeline is one of two things, and the distinction decides
every subsequent operation:

| Kind | Meaning | Transfer function | Examples |
|---|---|---|---|
| **Colour** | Samples of light, or a colour meant to be seen | Linearised on input (`srgbToLinear`) | solid fill, background, effect output |
| **Data** | Measurements of a surface or geometry, not light | **Never** transformed | alpha channel, mask coverage, effect amounts, geometry, blend factors |

The rule, stated so it cannot be read two ways: **a data channel is copied
verbatim and never passes through a transfer function.** An alpha of 0.5 is 0.5
in sRGB space and 0.5 in linear space because it is a coverage fraction, not a
light level.

### 1.1 Why this matters for Stage 4 specifically

A blur must average **linear light**, and a mask must not be linearised at all.
Doing either the other way round is the classic pair of bugs: a blur in encoded
space darkens edges, and a linearised mask changes which pixels are half-covered.
Both are excluded by construction here because the IR states which is which.

---

## 2. Working space

**Linear-light RGB, scene-referred, Rec.709/sRGB primaries, D65 white.**

- Compositing, blending, effects and interpolation of colour operate **only** in
  this space.
- Display-referred sRGB arithmetic is **prohibited** as the internal compositing
  model. Multiplying two sRGB-encoded values is not a multiply; it is a multiply
  of two gamma-distorted values, and the result is wrong in a way that looks
  plausible until it is compared with a reference.

### 2.1 Working representation

| Stage | Representation | Notes |
|---|---|---|
| Document | sRGB-encoded `0..1` numbers | Authored values, human-facing |
| Evaluation (`@mf/eval`) → IR | **linear** premultiplied RGBA | `linearFromSrgb` at the boundary |
| Compositing / effects | linear RGBA, **float** | No quantisation between passes |
| Reference rasteriser | linear, float, quantised once at the end | Independent CPU oracle |
| Output | 8-bit, sRGB-encoded | Encoded **once**, in the output stage |

"Float where appropriate" means: everything between input conversion and output
conversion is float. There is no intermediate 8-bit store, because two 8-bit
round-trips in an effects chain are visible as banding.

### 2.2 Precision and clamping

- Intermediate values are **not** clamped to `0..1`. An over-range result (a
  highlight from an additive blend, a brightening curve) is legal and is resolved
  by the output stage.
- Intermediate values **are** required to be finite. A non-finite colour is a
  bug, reported as a compile diagnostic, never silently clamped.
- Clamping happens exactly once, in output conversion (§6).

---

## 3. Alpha representation and premultiplication policy

**Premultiplied linear alpha throughout the pipeline.**

| Stage | Representation |
|---|---|
| Document | Straight (unpremultiplied) colour + separate alpha; opacity is a transform property |
| First conversion | colour × alpha **in linear space**, once |
| Every later stage (blend, mask, effect) | Premultiplied |
| Output conversion | encode the un-premultiplied colour, then re-apply alpha |

### 3.1 The ordering rule

Encoding and premultiplication do not commute. Because `linearToSrgb` is
non-linear, `encode(c·a) ≠ encode(c)·a`. The order is therefore fixed:

```
output = encode(c_linear) · a          // encode first, then multiply by alpha
```

This is the order the Stage 2 GPU shader implements and the order `render-ref`
implements. It is the **specification**, not an artefact of either
implementation, and both sides are tested against it.

### 3.2 Known limitation, stated rather than hidden

Encoding a premultiplied value and then re-applying alpha is not the same as
compositing in linear light and encoding at the end. For 50 % white over black:

- this specification's answer: **127/255**
- a full linear composite encoded at the end: **≈188/255**

The difference is invisible for opaque content and visible for highly
transparent bright content. `render-ref` implements the specification above
(stated in its module docs and asserted by test), so GPU and reference agree.
**Changing it is an owner decision**, would change every stored baseline, and is
out of scope for Stage 4. It is recorded here as a limitation with a number
attached rather than as a footnote.

---

## 4. Compositing space

- **Source-over, premultiplied, in linear light.**
  `dst = src + dst · (1 − src.a)`
- **Blend modes** (`normal`, `multiply`, `screen`, `add`, `difference`,
  `overlay`) are defined in §4 of `effects-and-blending.md` and evaluated in
  linear light on **un-premultiplied** colour, then re-premultiplied. This is the
  W3C compositing formulation and is required for `multiply` to darken rather
  than to do something arbitrary.
- **Painter's order** is document order: index 0 paints first (furthest back).
- No blending happens in encoded space anywhere.

---

## 5. Transfer functions

| Name | Definition | Use |
|---|---|---|
| sRGB encode | `c ≤ 0.0031308 ? 12.92c : 1.055·c^(1/2.4) − 0.055` | Output only |
| sRGB decode | `c ≤ 0.04045 ? c/12.92 : ((c+0.055)/1.055)^2.4` | Input only |
| Linear | identity | Everywhere between |

These two functions are the complete set in v1. They live in `@mf/ir` and are the
only transfer functions permitted in the render path, so a second copy cannot
drift.

---

## 6. Output conversion, and the once-only rule

**The output transform is applied exactly once, in the last stage that touches
pixels for display.**

```
linear pipeline output
  → encode (sRGB or Rec.709, per ColorConfig)
  → clamp to 0..1
  → quantise to 8 bits
```

Consequences that are enforced, not merely intended:

1. **No effect applies a transfer function.** Effects operate on linear values;
   an effect that encodes internally is a defect.
2. **The reference renderer encodes once**, in `blendPixel`/clear, and never
   again.
3. **The GPU encodes once**, in the fragment shader for draws and in the clear
   value for the load-op.
4. **The preview and export paths share the same conversion module.** There is no
   second "display" conversion for the viewport; a viewport-only transform would
   make what the user sees differ from what is saved.
5. A test asserts the count: `colour-pipeline.test.ts` encodes a known value,
   feeds it through the pipeline, and checks it was transformed once (a
   double-encode is off by ~40 levels on mid-grey and is caught immediately).

### 6.1 View transform (v1)

`ColorConfig.viewTransform` is `'none'` in v1. It is **declared and persisted**
so that a display transform can be added without a schema change, and so that the
intent is visible in every project file. A non-`'none'` value is rejected by
validation in this build rather than accepted and ignored — accepting and
ignoring is how a "supported" feature becomes a lie.

---

## 7. Tone mapping ownership

**Tone mapping is not implemented in v1, and no component claims it.**

When it is added, it belongs to the **output stage**, immediately before
encoding, and its parameters belong to `ColorConfig` (they affect the image), not
to a session preference. It must never be applied by an effect in the middle of
the chain, because a mid-chain tone map makes every subsequent compositing
operation act on display-referred values.

`ColorConfig.toneMapping` is `'none'` in v1, rejected if set otherwise.

---

## 8. Configuration ownership (Flag K)

This is the decision the flag reserved, recorded as a table so that each item has
exactly one home:

| Setting | Owner | Persisted in project? | Why |
|---|---|---|---|
| `ColorConfig` (input space, working space, output space, view transform, tone map, bit depth) | **Project document** (`project.settings.colorConfig`) | **Yes** | Reproducibility. The same project must render the same on two machines; a per-machine colour config silently breaks the determinism contract. |
| Default `ColorConfig` for new projects | **Application** (`APP_CONFIG.colorDefaults`) | No — it seeds new documents | A default is a starting point, not a constraint on existing projects. |
| Preview quality (resolution scale, sample budget) | **Session** | No | Capability- and machine-dependent. Persisting it would make a project render differently on a weaker machine and call that a project property. |
| Backend tier (GPU / degraded) | **Session** | No | A hardware fact, not a creative one. |
| Particle LOD | **Render-time**, derived from `EvaluationMode` | No | Derived value; storing it invites it to disagree with the mode. |
| Viewer device pixel ratio | **Session** | No | A display fact. |

**Rule:** a value that changes what the image looks like belongs to the document.
A value that changes how fast or how large it is rendered belongs to the session.
A value that can be computed from another value is computed.

### 8.1 Serialisation

`ColorConfig` lives at `compositions[]`? **No** — it is a **project** setting:

```
ProjectDocument.settings.colorConfig
```

Rationale: colour management is a property of the deliverable, not of one
composition. Two compositions in one project must not disagree about whether
their output is sRGB or linear, because they are rendered by the same viewer with
the same transform. Composition-level colour would create exactly the class of
disagreement the project model exists to prevent.

Serialisation follows the existing key-ordered `serializeProject`, so a project
file shows the colour configuration explicitly and diffably.

---

## 9. Optional OCIO-style configuration

The requirement is **capability without a mandatory dependency**.

- `ColorConfig.inputSpace` / `workingSpace` / `outputSpace` are **named**, not
  enumerated into the pipeline. The names resolve through a **colour transform
  registry** inside `@mf/ir` (`@mf/color` is not a separate package; the IR is the
  contract layer and the functions are pure).
- v1 registers exactly `linear`, `srgb`, `rec709`. The registry is a data
  structure with a declared transform function per name, so adding `acescg` or an
  OCIO-loaded transform later is a registration, not a pipeline rewrite.
- **No OCIO library is a dependency of any package.** If one is added later it
  must sit behind the registry, exactly as a GPU backend sits behind `@mf/gpu`'s
  device interface.
- An unregistered space name is a **validation error**, not a silent fallback to
  sRGB. Silent fallback is how a project renders "almost" right forever.

---

## 10. Backend parity

| Property | GPU backend | CPU reference | Status |
|---|---|---|---|
| Working space | linear | linear | equal by construction (same `@mf/ir` functions) |
| Premultiplication order | encode-then-alpha (§3.1) | identical | **exact agreement, max channel delta 0** |
| Transfer functions | WGSL transcribes `@mf/ir` | TypeScript from `@mf/ir` | agreement tested |
| Blend maths | blend state for `normal`; shader for the rest | CPU implementation | per-mode deltas recorded §11 |
| Quantisation | 8-bit output | 8-bit output | equal |

Parity is a **tested claim**, not an assertion of intent: `reference-comparison`
runs both paths on the same evaluated frame and reports the maximum channel
delta. Where a mode cannot be exactly equal on the available backend, the delta
and its cause are recorded in the Stage 4 report rather than rounded away.

---

## 11. What is explicitly not supported in v1

| Not supported | Behaviour |
|---|---|
| Display P3 / wide gamut | Rejected at validation: unknown space name |
| HDR / >8-bit output | Rejected at validation: `bitDepth` must be 8 |
| OCIO `.config` files | Not read; the registry is populated programmatically |
| Tone mapping | Must be `'none'` |
| Mid-chain tone map or display transform | Not expressible in the IR |
| Linear-light *storage* of document colour | Document stays sRGB-encoded; linearisation happens at evaluation |

Each rejection produces a typed validation issue with a path, so a project file
that requests an unsupported feature fails loudly with a location.

---

## 12. Tests this document requires

| # | Test | Where |
|---|---|---|
| 1 | sRGB↔linear round-trip to < 1e-9 | `colour-pipeline.test.ts` |
| 2 | data channels are never transformed | `colour-pipeline.test.ts` |
| 3 | premultiply-then-encode ordering matches the specification | `colour-pipeline.test.ts`, `render-ref.test.ts` |
| 4 | output transform applied exactly once | `colour-pipeline.test.ts` |
| 5 | `ColorConfig` survives save → load byte-identically | `colour-config.test.ts`, `persistence` tests |
| 6 | invalid space / bit depth / transform rejected with a path | `colour-config.test.ts` |
| 7 | GPU ↔ reference agreement per blend mode | `tests/gpu/reference-comparison.spec.ts` |
| 8 | default config comes from the application, and an existing project is never re-seeded | `colour-config.test.ts` |
| 9 | no effect applies a transfer function | source scan, `colour-pipeline.test.ts` |
| 10 | blurred gradient in linear space is symmetric and midpoint-correct | `effects.test.ts` |

---

## 13. Change log

| Date | Change |
|---|---|
| 2026-10-31 | Created for Stage 4. Records OQ-2(b) and Flag K. States the encode-then-alpha limitation with numbers, and the once-only rule with the mechanism that enforces it. |
