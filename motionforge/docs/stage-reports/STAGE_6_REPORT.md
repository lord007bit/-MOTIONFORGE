> Historical snapshot; not current release acceptance. See [current Stage 12 status](../stage12/STAGE12_IMPLEMENTATION_REPORT.md).

# Stage 6 — Executable graphs

> **Retrospective note (added 2026-11-02, Correction Stage 2).** This report was written before
> the acceptance rubric was applied to any stage. Its status line means "the stage's own gate
> checklist had a passing test for each item", not "the feature is user-visible and correct" —
> those turned out to be different claims. Behaviour holds; the curve editor was verified by computed values rather than pixels (evidence grade B).
>
> See `docs/STAGE_REPORTS_RETROSPECTIVE.md` for what this stage scores with the rubric applied,
> and `docs/audit/ACCEPTANCE_SCORECARD.md` for the procedure. **The report body below is
> unedited**: a stage report is a record of what was believed at the time.


**Status: complete and verified.**
Gate: `tsc` 0 errors · **790/790** unit+integration · **63/63** e2e · **35/35** GPU ·
`lint:layers` clean (160 modules / 273 dependencies) · build 434.54 kB / 138.90 kB gzip.

Scope was fixed earlier and is not re-opened: **OQ-3(c)** — graphs are node-based,
per-layer, and execute through the existing render path rather than a second renderer.

---

## 1. What a user can now do

| | Where | Verified by |
|---|---|---|
| Attach a graph to a layer and edit it visually | Inspector → Node Graph → *Add node graph* | `node-graph.spec.ts` |
| Create nodes from a searchable menu, by double-click, or from the toolbar | Node graph panel | `node-graph.spec.ts` |
| Wire nodes by dragging between ports; a release on empty space cancels | Node graph panel | `node-graph.spec.ts` |
| See a live preview **per node**, not just at the output | Node graph panel | `node-graph.spec.ts`, `graph.test.ts` |
| See exactly why a graph renders nothing, named per node | Node inspector + graph summary | `graph.test.ts`, `node-graph.spec.ts` |
| See the graph's image in the viewport, in place of the layer | Canvas | `node-graph.spec.ts` "an attached graph changes what the layer renders" |
| Undo/redo a graph edit as **one** gesture | `Ctrl+Z` / `Ctrl+Shift+Z` | `node-graph.spec.ts` |
| Tidy a graph without losing the chain you care about | Right-click → Auto layout | `graph-pixels.test.ts` (layout suite) |
| Save, reload, reopen — the graph and its layer attachment survive | Save → reload → library | `node-graph.spec.ts` "survives a reload" |

Evidence: `docs/evidence/stage6/` — nine screenshots captured from a production build by
`tools/capture-stage6-evidence.mjs`, each taken after real user actions, and each
self-checking (the script throws if undo does not remove exactly one node and redo does
not restore it). `02` shows the chain with three live per-node previews; `02b` is the
viewport canvas on its own, where the same graph covers the frame in place of the layer's
rectangle — one shot proves the editor computed, the other proves the frame changed.

---

## 2. Architecture

```
doc          ── NodeGraph schema, GRAPH_LIMITS, validation of the graphs collection
 │
graph (L3)   ── registry  · what nodes exist (data + pure compute)
 │              validate  · does this graph mean anything?
 │              compile   · graph → GraphPass, exact target lifetimes, peak reported
 │              execute   · CPU reference executor (no device)
 │              preview   · bounded, signature-invalidated per-node previews
 │              render-bridge · GraphPass → real RenderPass, spliced into a frame plan
 │
eval         ── a layer with `graphId` evaluates as an image node fed by graph pixels
 │
app          ── editor UI · graph-pixels (compile → execute → cache → ImagePixel)
```

Two seams, deliberately not one:

- **`render-bridge`** turns graph passes into the *same* `RasterPass` / `EffectPass` /
  `CompositePass` objects the Stage 4 compiler emits, with namespaced targets and
  translated dependency edges. No new `RenderPass` member exists.
- **`graph-pixels`** runs the graph on the CPU, encodes the surface, and publishes it
  through the `imagePixels` channel a photo uses. The layer then applies its own
  transform, opacity, masks, effects and blend through the code that already did that.

The second is what ships in the viewport, for one reason: a layer's graph output must sit
*under that layer's* properties, and only the layer compiler knows them. Routing through
`imagePixels` means a graph is a **source**, not a second rendering model — and the same
path works for the CPU oracle and the GPU backend without branching.

---

## 3. Resource budget

`compile` rents targets by last use and reports the exact peak. Exceeding
`settings.maxLiveTargets` is a diagnostic naming the number, not a silent allocation
spree:

> "This graph needs 19 intermediate images at once, but its budget is 16. Raise the
> budget, lower the graph resolution, or split the graph."

Preview caching is signature-keyed and **lazy**: a node re-renders only when its upstream
signature changes, so a pointer drag over the canvas re-renders nothing and a scrub
through 300 frames of an unchanged graph does zero graph work.

---

## 4. Bugs this stage found and fixed

These are recorded because each one was invisible to the tests that existed before it,
and every one was found by looking at a screenshot rather than a green suite.

1. **The executor released its own output.** `targetLastUse` counted *passes* while the
   release loop indexed *nodes*, so a target was dropped early whenever the output node
   was not last in execution order. Every fixture had the output node sorting last, so the
   suite was green. Symptom: adding one unconnected node turned the viewport black.
   Now the output target is pinned to the end of the plan in the loop's own units, and
   `graph.test.ts` asserts output **pixels** with 0, 1, 3 and 8 spare nodes present.

2. **Previews rendered the wrong node.** Rented targets are reused, so "the target whose
   `nodeId` is blur" could be the *output's* surface — or nothing, which the cache then
   reported as "this node produces a number". Previews now compile the node's ancestor
   subgraph with the node as its output, where `plan.outputTarget` is unambiguous.

3. **An image matte cannot be expressed as a `MaskPass`.** `MaskPass` takes *shape ops*
   multiplied by analytic coverage; `composite.mask` multiplies by a matte *texture*, and
   the mask shader binds exactly one source. The bridge reports this as
   `UNSUPPORTED_PASS` with an actionable message instead of emitting a pass that renders
   the wrong image.

4. **`composite.over` / `composite.blend` advertised an `opacity` port the compiler
   ignored** — a wire the user could draw, that accepted, and that changed nothing. Now
   read from the port, falling back to the parameter, and asserted on the compiled pass.

5. **Auto layout stacked nodes.** Disconnected nodes all have depth 0, so the first landed
   on `(0, 0)` — the same slot as the real source. Layout now tiles each column, places
   the output-feeding chain **first and on top**, and puts parked nodes below it.

6. **A graph output inherited the layer's position**, landing 120 px right and 100 px down
   with background strips along two edges. A graph already renders at composition
   resolution, so its placement is identity; the layer's non-placement properties
   (opacity, masks, effects, blend) still apply. Locked down by a test.

7. **Diagnostics disappeared when the graph had no output.** The unreachable-node check
   lived inside the "an output is chosen" branch, so the one case where *every* node is
   unreachable said nothing. The wording now follows the situation — "cannot render
   because the graph has no output yet" — rather than the diagnostic vanishing.

8. **Interaction bugs in the editor** (found by the e2e suite, not by eye): the create
   menu dismissed itself via its own `pointerdown` bubbling into the canvas; pointer
   capture on a wire drag meant the release never reached the target port; the toolbar
   placed every node at the same world coordinate.

---

## 5. Limitations, stated plainly

- **`input.layer` does not render in the live preview.** Reading the layer's own pixels
  requires rasterising a composition layer on the CPU, and the only CPU rasteriser is
  `@mf/render-ref`, which ADR-0002 confines to tests so the oracle cannot contaminate
  what it checks. The graph reports this by node name rather than failing as a missing
  input.
- **`composite.mask` works in previews but not in the GPU frame plan** (see §4.3). Layer
  masks cover the common case.
- **Graph output is full-frame.** Per-layer graph *placement* is not implemented; a graph
  replaces its layer's image rather than being positioned by the layer's transform.
- **Incremental compilation is deliberately absent.** P8 measured a 255-node graph
  compiling in 2.4 ms; a cache keyed on graph history would trade a whole class of
  stale-plan bugs for two milliseconds.

---

## 6. Gate detail

| Check | Command | Result |
|---|---|---|
| Typecheck | `npx tsc -p tsconfig.check.json --noEmit` | 0 errors |
| Unit + integration | `npx vitest run` | **790/790** |
| Browser e2e | `npx playwright test` | **63/63** |
| GPU suites | `npx playwright test --config playwright.gpu.config.ts` | **35/35** |
| Layering | `npm run lint:layers` | clean — 160 modules, 273 dependencies |
| Build | `npm run build` | 434.54 kB / 138.90 kB gzip |

Stage 4 and Stage 5 e2e suites are unchanged and green in the same run, so the graph work
is additive rather than a re-baseline.
