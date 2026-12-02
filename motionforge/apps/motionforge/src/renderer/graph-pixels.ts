/**
 * Evaluate every layer's graph into pixels the frame evaluator can consume.
 *
 * ## Why pixels, and not passes
 *
 * A graph's result is an *image*, and the frame evaluator already has exactly one way
 * for a layer to render an image it does not own: `imagePixels`. Routing a graph
 * through that channel means the layer keeps its transform, opacity, masks, effects
 * and blend — everything the author set on the layer still applies — and the graph
 * only has to produce the picture. It also means the graph runs on whichever executor
 * the caller chose, because the CPU reference executor is the correctness oracle and
 * there is nothing device-specific about this path.
 *
 * ## What this deliberately does not do
 *
 * It does not splice graph passes into the frame's `RenderPlan` (see
 * `render-bridge.ts` for the other half, which is used by the GPU path). Two reasons:
 * a layer's graph output must sit under that layer's transform and blend, which the
 * plan-level prefix cannot express without duplicating the layer compiler; and the CPU
 * executor has no plan at all. The pixel route is one code path that works for both.
 *
 * ## Caching
 *
 * A graph is only re-executed when its **signature** changes. `evaluateFrame` is called
 * on every frame, and a 1080p graph run per frame would make scrubbing unusable for a
 * chain of any depth. The cache is keyed by signature, not by graph identity, so a
 * parameter edit invalidates and a document copy that changed nothing does not.
 */

import type { NodeGraph, ProjectDocument } from '@mf/doc';
import type { GraphFrameRenderer, GraphFrameRequest, GraphFrameResult, ImagePixel, ImagePixelSource } from '@mf/eval';
import { compileGraph, encodeSurface, executeGraph, validateGraph, withGraphParamValues } from '@mf/graph';

/* ------------------------------------------------------------------ *
 * Per layer, per frame (R5.1)
 * ------------------------------------------------------------------ */

/**
 * Executed graph outputs, keyed by **plan signature**, least recently used first.
 *
 * The signature covers the graph, its parameters (animated values included) and every computed
 * number — `value.time` among them — so it identifies the picture exactly: a graph with no time
 * node and no animated parameter has one signature across the timeline and runs once; one that
 * changes per frame runs per frame. Bounded, because a scrub through an animated graph produces a
 * new entry per frame and the old ones are not coming back soon.
 */
export interface GraphFrameCache {
  readonly entries: Map<string, ImagePixel>;
  readonly capacity: number;
  /** Signatures executed (cache misses), for the "did the cache work" assertions in tests. */
  readonly executed: string[];
}

export const createGraphFrameCache = (capacity = 32): GraphFrameCache => ({ entries: new Map(), capacity, executed: [] });

const LAYER_INPUT_REASON =
  'This graph reads its layer through a Layer Input node, which the live preview cannot provide yet. Graphs built from sources, not Layer Input, render normally.';

/**
 * The evaluator's graph callback for one document (R5.1).
 *
 * Preview and export both build theirs here, so a graph layer exports exactly as it previews at
 * every frame — the property J3 checks — and neither can drift into its own idea of graph time.
 */
type Prepared =
  | { readonly ok: true; readonly plan: Extract<ReturnType<typeof compileGraph>, { ok: true }>['plan']; readonly outputTarget: string }
  | { readonly ok: false; readonly reason: string };

/** Resolve, validate and compile one request: every reason a graph layer renders nothing, short of execution. */
function prepare(byId: ReadonlyMap<string, NodeGraph>, request: GraphFrameRequest): Prepared {
  const authored = byId.get(request.graphId);
  if (!authored) return { ok: false, reason: `This layer refers to graph "${request.graphId}", which is not in this project.` };
  // R5.2 decision (ADR-0019): `input.layer` stays an explicit skip on this path.
  if (authored.nodes.some((n) => n.type === 'input.layer')) return { ok: false, reason: LAYER_INPUT_REASON };

  const graph = withGraphParamValues(authored, request.params);
  const validation = validateGraph(graph);
  const compiled = compileGraph(graph, validation, { time: { frame: request.frame, seconds: request.seconds } });
  if (!compiled.ok || compiled.plan.outputTarget === null) {
    const error = validation.issues.find((i) => i.severity === 'error') ?? (compiled.ok ? undefined : compiled.issues[0]);
    return { ok: false, reason: error?.message ?? 'The graph could not be compiled, so the layer renders nothing.' };
  }
  return { ok: true, plan: compiled.plan, outputTarget: compiled.plan.outputTarget };
}

const graphsById = (doc: ProjectDocument) => new Map<string, NodeGraph>((doc.graphs ?? []).map((g) => [g.id as string, g]));

/** One transparent pixel: stands in for a graph's output where only its geometry matters. */
const PLACEHOLDER: ImagePixel = { width: 1, height: 1, data: new Uint8ClampedArray(4), revision: 'graph-geometry' };

/**
 * The graph callback for **hit-testing** (R5.1): the same resolution, validation and compile as
 * `createGraphFrameRenderer`, so a graph layer is selectable on the canvas exactly when it draws,
 * but no execution — a graph layer's on-canvas geometry is its full-frame rect under the layer
 * transform, which does not depend on the pixels. Without it the viewport's evaluation had no
 * graph pixels and skipped every graph layer, so one could not be clicked or outlined.
 *
 * The one case it cannot see is an execution-time failure, which `createGraphFrameRenderer`
 * reports per frame; the layer then stays selectable while drawing nothing.
 */
export function createGraphGeometryRenderer(doc: ProjectDocument): GraphFrameRenderer {
  const byId = graphsById(doc);
  return (request: GraphFrameRequest): GraphFrameResult => {
    const prepared = prepare(byId, request);
    return prepared.ok ? { ok: true, pixels: PLACEHOLDER } : prepared;
  };
}

export function createGraphFrameRenderer(doc: ProjectDocument, cache: GraphFrameCache): GraphFrameRenderer {
  const byId = graphsById(doc);
  return (request: GraphFrameRequest): GraphFrameResult => {
    const compiled = prepare(byId, request);
    if (!compiled.ok) return compiled;

    const signature = compiled.plan.signature;
    const hit = cache.entries.get(signature);
    if (hit) {
      // Refresh recency.
      cache.entries.delete(signature);
      cache.entries.set(signature, hit);
      return { ok: true, pixels: hit };
    }

    const result = executeGraph(compiled.plan);
    const surface = result.surfaces.get(compiled.outputTarget) ?? null;
    if (!result.ok || !surface) return { ok: false, reason: 'The graph produced no image for this frame.' };
    const assetId = graphAssetId(request.graphId);
    const pixels: ImagePixel = {
      width: surface.width,
      height: surface.height,
      data: encodeSurface(surface),
      revision: `${assetId}@${signature}`,
    };
    cache.entries.set(signature, pixels);
    cache.executed.push(signature);
    while (cache.entries.size > cache.capacity) {
      const oldest = cache.entries.keys().next().value;
      if (oldest === undefined) break;
      cache.entries.delete(oldest);
    }
    return { ok: true, pixels };
  };
}

export interface GraphPixelsResult {
  /** Asset id → pixels, ready to hand to `evaluateFrame`. */
  readonly pixels: ImagePixelSource;
  /** Graph id → why that graph produced nothing. Never silent. The evaluator looks it up by the layer's `graphId`. */
  readonly skipped: ReadonlyMap<string, string>;
  /** Graphs executed this call, for the "did the cache work" assertion in tests. */
  readonly executed: readonly string[];
}

/** The synthetic asset id a graph's output is published under. */
export const graphAssetId = (graphId: string): string => `graph:${graphId}`;

interface CachedSurface {
  readonly signature: string;
  readonly pixels: ImagePixel;
}

/**
 * Compile, validate and execute the graphs a document's layers refer to.
 *
 * `cache` is owned by the caller (in practice the preview loop) so a new document with
 * the same graphs costs nothing.
 */
export function evaluateGraphPixels(
  doc: ProjectDocument,
  cache: Map<string, CachedSurface>,
): GraphPixelsResult {
  const pixels = new Map<string, ImagePixel>();
  const skipped = new Map<string, string>();
  const executed: string[] = [];

  const graphs = doc.graphs ?? [];
  if (graphs.length === 0) return { pixels, skipped, executed };

  /**
   * Layers that ask for a graph, found by walking compositions rather than by
   * inverting `graphs`: a graph with no layer is legal (an author can build one before
   * attaching it) and must not be executed for nothing.
   */
  const wanted = new Set<string>();
  for (const composition of doc.compositions) {
    for (const layer of composition.layers) {
      const graphId = (layer as { graphId?: string }).graphId;
      if (typeof graphId === 'string') wanted.add(graphId);
    }
  }

  const byId = new Map<string, NodeGraph>(graphs.map((g) => [g.id as string, g]));

  for (const graphId of wanted) {
    const graph = byId.get(graphId);
    if (!graph) {
      /**
       * Validation already rejects a dangling reference, so this is a document that
       * bypassed it. Naming the missing graph is the difference between "my graph
       * disappeared" and a blank layer with no explanation.
       */
      skipped.set(graphId, `This layer refers to graph "${graphId}", which is not in this project.`);
      continue;
    }

    /**
     * A graph containing `input.layer` reads the layer's **own** rendering, which this
     * path cannot supply: producing it means rasterising a composition layer on the
     * CPU, and the only CPU rasteriser in the repo is `@mf/render-ref`, which ADR-0002
     * scopes to tests so the oracle cannot contaminate the thing it checks.
     *
     * Reported by name rather than left to fail as a missing input, because "the graph
     * has nothing connected to Image" is true but sends the author looking at their
     * wiring instead of at the one node that cannot work here yet.
     */
    if (graph.nodes.some((n) => n.type === 'input.layer')) {
      skipped.set(
        graphId,
        'This graph reads its layer through a Layer Input node, which the live preview cannot provide yet. Graphs built from sources, not Layer Input, render normally.',
      );
      continue;
    }

    const validation = validateGraph(graph);
    const compiled = compileGraph(graph, validation);
    if (!compiled.ok || compiled.plan.outputTarget === null) {
      const error = validation.issues.find((i) => i.severity === 'error');
      skipped.set(
        graphId,
        error?.message ?? 'The graph could not be compiled, so the layer renders nothing.',
      );
      continue;
    }

    const signature = compiled.plan.signature;
    const cached = cache.get(graphId);
    const assetId = graphAssetId(graphId);

    if (cached && cached.signature === signature) {
      pixels.set(assetId, cached.pixels);
      continue;
    }

    const result = executeGraph(compiled.plan);
    const surface = compiled.plan.outputTarget === null ? null : result.surfaces.get(compiled.plan.outputTarget) ?? null;
    if (!result.ok || !surface) {
      skipped.set(graphId, 'The graph produced no image for this frame.');
      continue;
    }

    const encoded: ImagePixel = {
      width: surface.width,
      height: surface.height,
      data: encodeSurface(surface),
      /**
       * The plan signature is what the cache above already trusts to identify the output, so it is
       * also the texture's identity: the GPU cache and the frame signature key on it without
       * hashing the buffer (R2.4, BUG-03).
       */
      revision: `${assetId}@${signature}`,
    };
    cache.set(graphId, { signature, pixels: encoded });
    pixels.set(assetId, encoded);
    executed.push(graphId);
  }

  return { pixels, skipped, executed };
}

/**
 * Drop cache entries whose graph no longer exists or has no layer, so a deleted graph
 * does not hold pixels for the life of the session.
 */
export function pruneGraphCache(cache: Map<string, CachedSurface>, doc: ProjectDocument): void {
  const live = new Set((doc.graphs ?? []).map((g) => g.id as string));
  for (const key of [...cache.keys()]) {
    if (!live.has(key)) cache.delete(key);
  }
}
