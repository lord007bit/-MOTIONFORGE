# ADR-0018: Graph parameters animate as tracks on the host layer; graphs read layer time

Status: **accepted in R5 (2026-11-30)**, subject to the R5 owner sign-off.

## Context

GAP-05 (graph part) and GAP-06: before R5 a node graph was a still image. Its parameters were
constants, it had no input for time, and preview executed it once per edit and cached the result
by signature. R5.1 asks for three things: a time/frame node, graph parameters that animate through
the R4 typed tracks, and preview and export evaluating graphs **per frame**, with J3 extended to
show that an animated parameter previews and exports identically.

Two places could store a parameter's animation:

1. **On the graph** (`NodeGraph.nodes[].params[name]` becomes a value-or-track).
2. **On the layer the graph is attached to** (the host layer), as ordinary tracks.

## Decision

### 1. Parameter animation lives on the host layer, at `graph.<nodeId>.<param>`

- Number parameters use scalar tracks (`Composition.tracks`). Colour parameters use typed colour
  tracks (`Composition.typedTracks`, `valueType: 'color'`, ADR-0017).
- Graph colour keys are stored in **linear** RGBA, the graph's working space (graph colour
  parameters are linear). That is unlike layer and effect colours, which are stored in the input
  space and decoded at evaluation. They therefore interpolate with no transfer function
  (`sampleTypedKeys(…, 'linear')`).
- At each frame `evaluateFrame` collects the host layer's `graph.*` tracks (`graphParamValues`).
  `withGraphParamValues` overlays them on the authored graph, clamping numbers to the parameter's
  declared range. Keys in the wrong shape for their parameter are ignored, never coerced.
- Only `number` and `color` parameters are animatable (`animatableGraphParams`). Enum, boolean and
  string parameters are switches, so they have no stopwatch.

Why the host layer:

- **Keys are in composition frames**, alongside the layer's other keys. The timeline, value graph,
  key selection, copy/paste, the layer's time offset and layer delete/duplicate/paste all handle
  them with no graph-specific code.
- **Graphs stay data-only and schema-stable.** `NodeGraph` is unchanged, and no new schema version
  is needed for R5.1. Track properties are strings, so `graph.*` paths already validate in v6.
- One graph shared by two layers can be animated differently on each, which a graph-side track
  could not express.

Alternative rejected: **tracks inside the graph.** It needs a schema change to `NodeGraph`, a
second keyframe model that the timeline would have to learn, and a second definition of "frame"
(graph-local vs composition) that the R4 time work was meant to remove.

### 2. Graph time is the host layer's local time

The `value.time` node outputs `(frames | seconds) × speed + offset`, where frame is
`compositionFrame − layer.startFrame` and seconds is that frame at the composition's rate. It is
layer-local time, like every other layer property, so moving or trimming a layer moves its
graph's animation with it.

### 3. One per-frame renderer for preview and export

`createGraphFrameRenderer(doc, cache)` is the only graph path in both preview (`PreviewLoop`) and
export (`export-runtime`). It runs inside `evaluateFrame` for each graph layer and frame. Results
are cached by **compiled plan signature**, which already includes the time and the overlaid
parameter values. As a result:

- a still graph executes **once** across the timeline;
- a timed or animated graph executes once per distinct frame;
- revisiting a frame (scrubbing back, or the second evaluation after a 3D render) is a cache hit.

The unit test `graph-time.test.ts` › *caches by signature* pins all three.

Viewport hit-testing uses `createGraphGeometryRenderer`. It resolves, validates and compiles a
graph exactly as the frame renderer does, but does not execute it, because a graph layer's
on-canvas geometry does not depend on its pixels.

## Consequences

- Deleting a node leaves its `graph.<nodeId>.*` tracks in the document. They are inert, because no
  node matches, and undoing the delete brings the animation back with the node. Node ids carry a
  random component (`features/graph/ids.ts`), so a later node cannot inherit them by accident.
- An animated graph pays its full CPU execution cost **every frame**. For scene (c) that cost is
  far over the frame budget. Before R5 the cost was hidden only because graphs were still. This is
  measured in `docs/renovation/PROFILING.md` (R5 section), and ADR-0021 records why it does not
  yet justify the GPU graph path.
- "View on canvas" (R5.5) retargets a graph's output in the **preview document only**
  (`withGraphOutputView`). It reuses this renderer unchanged, and nothing about it is saved or
  exported.
