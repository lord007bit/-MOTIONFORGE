# ADR-0017: Schema v6 — typed tracks for colour and vec2, layer time offset, markers and work area

Status: **accepted in R4 (2026-11-30)**, subject to the R4 owner sign-off.

## Context

R4 makes every property in the R4.1 property registry keyable from the UI. In schema v5 a track
stored only numbers (`DocumentTrack.keys[].value: number`). That covers the transform and every
scalar content property (stroke width, font size, mask feather, effect parameters), but four
registry properties are not scalars:

| Property | Type | Static storage |
|---|---|---|
| `anchor` | vec2 (px) | `Layer.anchor` |
| `solid.color`, `shape.fill`, `shape.stroke.color`, `text.color` | colour (RGBA, 0..1) | content `Rgba` |
| `solid.size` | vec2 (px) | `solid.width/height` |

R4 also needs three pieces of timing state that v5 cannot store: a precomp's **time offset**
(R4.4), and per-composition **markers** and a **work area** (R4.5).

The plan limits typed tracks to colour and vec2, to keep the scope from creeping.

## Decision

### 1. Typed tracks are a separate list, `Composition.typedTracks`

```ts
interface DocumentTypedTrack {
  layerId: LayerId;
  property: string;          // a registry path: 'anchor', 'solid.color', 'shape.fill', …
  valueType: 'color' | 'vec2';
  keys: DocumentTypedKeyframe[];   // non-empty, strictly increasing frames
}
interface DocumentTypedKeyframe {
  frame: number;             // whole frame
  value: number[];           // 4 channels in 0..1 (colour, in the project's input space) or 2 numbers
  interpolation: 'linear' | 'hold' | 'bezier';
  ease?: { x1, y1, x2, y2 }; // required for bezier; x1 and x2 in 0..1 (CSS cubic-bezier timing)
}
```

Alternatives considered:

- **Widen `DocumentTrack.value` to `number | number[]`.** Rejected. Every scalar consumer (graph
  editor, timeline, value handles, the BUG-16 keying rules, `resolveTransform`, auto-key) would
  have to narrow on every read. A key's type would also be *inferred* from its value, which is
  exactly the confusion the registry exists to remove.
- **One scalar track per channel** (`solid.color.r`, …). Rejected. Four tracks for one colour can
  be keyed at different frames, so "the colour at this key" stops being a thing. It also cannot
  interpolate in linear light, because each channel is mixed on its own.

The declared `valueType` is checked against the registry when the track is applied, and a
mismatch is ignored, never coerced. The registry's own value-shape check is a second guard; see
the equivalent mutant in R4_RESULTS.

### 2. Easing is timing, not value handles

A bezier key stores a CSS-style timing curve (`ease`), which maps the time fraction to the progress
fraction. Value-space handles, as scalar keys use, do not generalise to a colour or a point:
there is no "value" axis to drag. The curve is solved with Newton steps and a bisection
fallback (`cubicBezierProgress`), and the result is checked against a 200-step bisection reference
to 1e-9. Because x1 and x2 are restricted to 0..1, the curve is a function of time.

### 3. Colour is interpolated in linear light

Stored colours stay in the project's **input space**, as every static colour already is.
Between two keys, both are decoded to linear, mixed, and the result is re-encoded to the input
space, so the evaluator decodes it once like any other colour. Alpha is mixed linearly.

Red → green therefore passes through a bright yellow (`encode(0.5) ≈ 0.735` per channel) rather
than the muddy sRGB midpoint (0.5). Preview and export share the evaluator, so they cannot
disagree; the golden test pins the values at frames 0, 5 and 10.

### 4. Sampling rules (same as scalar tracks)

- Before the first key, the first value holds; after the last key, the last value holds.
- On a key's frame, its stored value is returned verbatim, so there is no round-trip drift.
- A segment is shaped by the interpolation of the key that starts it.

### 5. No `restore` on typed keys

Scalar keys carry `restore` because an edit at an unkeyed frame used to write a key over the
static value. Typed keys are never written that way. Keying leaves the authored value alone, and
an edit while the property is animated writes a key. Removing the last key therefore shows the
authored value again. This is enforced by `typedTrackCommands` and tested.

### 6. `Layer.startFrame` is the layer's time offset

When it is absent, the offset is 0. A composition-reference layer shows its target at
`mapFrame(frame − startFrame)`, after which the existing fps mapping applies. Before the
precomp's own frame 0 the layer draws nothing; this is not an error, so nothing is recorded as
skipped. Negative offsets are allowed, which starts the precomp part-way through. The offset is a
whole frame within ±`MAX_TIMELINE_FRAMES`.

`MAX_TIMELINE_FRAMES = 8 640 000` (24 h at 100 fps) is now exported by `@mf/doc` and is also the
command layer's maximum duration, so the two cannot drift apart.

### 7. Markers and work area

```ts
markers?: { id: string; frame: number; name: string }[];   // unique ids, sorted by frame, name ≤ 120
workArea?: { start: number; end: number };                 // 0 ≤ start < end ≤ duration, end exclusive
```

An absent work area means the whole composition. This is the only representation of "no work
area", so documents never hold a work area equal to the full range by accident.

### 8. Migration v5 → v6 only bumps the version

Every new field is optional, and its absence means the v5 behaviour. The migration therefore
changes nothing but `schemaVersion`, and the schema-fixture test asserts exactly that: the
migrated v5 fixture equals the original apart from the version number. The v5 golden frames were
rendered with the code at 23a3527, before any R4 change, and the migrated document reproduces
all five, byte for byte.

## Consequences

- Layer commands that copy, move or delete a layer's tracks (delete, copy/paste, duplicate,
  precompose) now handle its typed tracks too. Tests cover each of them.
- Parent-chain matrices (reparent-in-place, ADR-0016) sample an animated anchor at the frame
  they evaluate.
- Graph-editor curves for colour and vec2 are out of scope for R4. The value graph is scalar, and
  typed keys are edited in the timeline and Inspector (R4.7 adds the speed graph and easing
  presets).
