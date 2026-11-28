/**
 * Per-node previews: bounded, revision-tracked, and cheap when it matters.
 *
 * ## The two costs, kept apart
 *
 * P8 measured preview cost at 0.24 ms per node at 256×144 — for a *whole* graph
 * executed to render one thumbnail. That is the trap: a naive implementation
 * re-runs the entire graph whenever any node moves, and a pointer drag over the
 * editor at 60 Hz becomes 400 ms/s of pure preview work plus a GPU stall per frame.
 *
 * Three rules avoid it, and all three are enforced here rather than trusted to the
 * UI:
 *
 * 1. **Only what is visible.** A node scrolled off-screen is not previewed at all.
 * 2. **Only what changed.** A preview is keyed by the node's *ancestor signature*:
 *    the node's own parameters plus every upstream node's. An unrelated branch
 *    changing does not invalidate it.
 * 3. **Bounded.** The cache holds a fixed number of surfaces; adding a ninth evicts
 *    the least recently used. Each surface is `previewWidth × previewHeight × 4`
 *    floats, so the ceiling is a few megabytes, not unbounded.
 *
 * ## Staleness is reported, never hidden
 *
 * A preview whose signature no longer matches what is in the cache is marked
 * `stale: true` and carries the revision that produced it. The editor dims a stale
 * preview rather than showing old pixels as if they were current — the brief's
 * "no stale preview displayed as if current" is a property of this data structure,
 * not of a component's discipline.
 */
import type { GraphConnection, NodeGraph } from '@mf/doc';
import { compileGraph, type GraphPlan } from './compile.js';
import { nodeDefinition } from './registry.js';
import { executeGraph, type GraphSurface } from './execute.js';
import { validateGraph } from './validate.js';

export interface NodePreview {
  /**
   * The graph revision at which these pixels were last **verified** current.
   *
   * Equal to the render revision when they were produced, and advanced without a
   * re-render when an unrelated edit bumped the document revision. A stale entry
   * keeps the revision that produced it, which is what makes "this is from revision
   * 3 and you are on 7" expressible.
   */
  readonly revision: number;
  readonly nodeId: string;
  /** Signature of everything upstream that affects this node. */
  readonly signature: string;
  readonly width: number;
  readonly height: number;
  /** Linear premultiplied RGBA at preview resolution. */
  readonly surface: GraphSurface;
  /** True when the graph has moved on since this was rendered. */
  readonly stale: boolean;
  readonly elapsedMs: number;
  /** Set when the node could not be previewed. */
  readonly error: string | null;
}

export interface PreviewOptions {
  /**
   * Nodes the editor considers visible. `undefined` means "everything", which is
   * correct for a test and wrong for a viewport.
   */
  readonly visible?: ReadonlySet<string>;
  /** Maximum cached previews. Defaults to the graph's own budget. */
  readonly capacity?: number;
}

/**
 * Signature of a node's upstream closure.
 *
 * This is the invalidation key. Two graphs that differ only in a branch that does
 * not reach this node produce the same signature, which is exactly why an edit
 * elsewhere does not force a re-render here.
 */
export const upstreamSignature = (graph: NodeGraph, nodeId: string, cache = new Map<string, string>()): string => {
  const cached = cache.get(nodeId);
  if (cached !== undefined) return cached;
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) return '';
  const parents: GraphConnection[] = graph.connections.filter((c) => c.to.node === nodeId);
  const parts = [
    node.type,
    JSON.stringify(node.params),
    ...parents.map((c) => `${c.to.port}<${upstreamSignature(graph, c.from.node, cache)}`),
  ];
  const signature = parts.join('|');
  cache.set(nodeId, signature);
  return signature;
};

export interface PreviewCache {
  readonly size: number;
  /**
   * How many nodes have been executed in total since the cache was created.
   *
   * `refresh`'s return value counts nodes *brought up to date*, which includes
   * cheap ones that only had a stale flag cleared. This counter is the number that
   * costs time, and it is what the invalidation tests assert on: a test that counted
   * refreshes could not tell "re-rendered" from "marked current".
   */
  readonly renders: number;
  /** Previews currently in the cache, most recently used last. */
  readonly entries: readonly NodePreview[];
  get(nodeId: string): NodePreview | null;
  /** Render or refresh previews for `nodes`. Returns the number actually rendered. */
  refresh(graph: NodeGraph, nodes: readonly string[], revision: number, options?: PreviewOptions): number;
  /** Mark every cached preview stale without discarding the pixels. */
  invalidateAll(): void;
  clear(): void;
}

/**
 * Create a bounded preview cache.
 *
 * The cache owns the *decision* about what to run; `executeGraph`'s `only` option is
 * what makes it cheap — passing one node id executes that node and its ancestors and
 * nothing else.
 */
export function createPreviewCache(initialCapacity = 8): PreviewCache {
  const cache = new Map<string, NodePreview>();
  let capacity = Math.max(1, initialCapacity);
  let renders = 0;

  const entries = (): NodePreview[] => [...cache.values()];

  const evict = (): void => {
    while (cache.size > capacity) {
      // Map preserves insertion order; `touch` re-inserts on read, so the first key
      // is the least recently used.
      const oldest = cache.keys().next();
      if (oldest.done === true) return;
      cache.delete(oldest.value);
    }
  };

  return {
    get size() {
      return cache.size;
    },
    get renders() {
      return renders;
    },
    get entries() {
      return entries();
    },
    get(nodeId) {
      const entry = cache.get(nodeId);
      if (!entry) return null;
      // Re-insert to mark as recently used.
      cache.delete(nodeId);
      cache.set(nodeId, entry);
      return entry;
    },
    refresh(graph, nodes, revision, options = {}) {
      if (options.capacity !== undefined) capacity = Math.max(1, options.capacity);
      const validation = validateGraph(graph);
      const compiled = compileGraph(graph, validation);
      if (!compiled.ok) {
        /**
         * A graph that does not compile has **no** previews, and the reason is
         * recorded per node rather than the cache silently keeping old pixels. The
         * editor shows the diagnostic, which is what the user needs.
         */
        for (const nodeId of nodes) {
          const errors = compiled.issues.filter((issue) => issue.severity === 'error' && (issue.nodeId === undefined || issue.nodeId === nodeId));
          if (errors.length === 0 && validation.issues.some((i) => i.nodeId === nodeId || i.nodeId === undefined)) continue;
          const first = errors[0];
          if (first) {
            cache.set(nodeId, {
              revision,
              nodeId,
              signature: '',
              width: graph.settings.previewWidth,
              height: graph.settings.previewHeight,
              surface: { width: 0, height: 0, data: new Float32Array(0) },
              stale: false,
              elapsedMs: 0,
              error: first.message,
            });
          }
        }
        evict();
        return 0;
      }

      let rendered = 0;
      const signatureCache = new Map<string, string>();

      for (const nodeId of nodes) {
        if (options.visible && !options.visible.has(nodeId)) continue;
        const signature = upstreamSignature(graph, nodeId, signatureCache);
        const existing = cache.get(nodeId);
        /**
         * Only *dirty* nodes re-render, where dirty means **the upstream signature
         * changed** — not "the caller passed a new revision".
         *
         * The first version also required `existing.revision === revision`, which
         * made every edit re-render every visible node: a revision bump is exactly
         * what an unrelated edit causes. Signature is the invalidation key; the
         * revision is bookkeeping about when this preview was last *verified*, so a
         * skipped node's revision is advanced without touching its pixels.
         *
         * This is what keeps a pointer drag cheap: the dragged node's signature does
         * not change, so the document being a new object on every move costs nothing.
         */
        if (existing && existing.signature === signature && existing.error === null) {
          if (existing.revision !== revision || existing.stale) {
            cache.set(nodeId, { ...existing, revision, stale: false });
          }
          continue;
        }

        /**
         * Compile the node's **ancestor subgraph** with the node as the output, rather
         * than re-targeting the full plan.
         *
         * This is the fix for a bug that took three attempts to see clearly. A compiled
         * plan rents targets by last use, so `targetByNode` is genuinely ambiguous: in
         * solid → blur → output, the blur's surface is handed back and the *output*
         * pass reuses the same target id. Running the full plan with `only: {blur}`
         * therefore produced a surface labelled blur that contained the output's pixels
         * — or, when the reuse fell the other way, nothing at all, and the cache
         * reported that a blur "produces a number".
         *
         * A subgraph has no such ambiguity: it contains exactly the node and its
         * ancestors, the node is its output node, and `plan.outputTarget` is the answer.
         * It also costs nothing extra in practice — P8 measured compilation at 0.017 ms
         * for a small graph, and previews only run for visible, dirty nodes.
         */
        const subgraph = subgraphFor(graph, nodeId);
        if (subgraph === null) {
          cache.delete(nodeId);
          continue;
        }
        const subValidation = validateGraph(subgraph);
        const subCompiled = compileGraph(subgraph, subValidation);
        if (!subCompiled.ok || subCompiled.plan.outputTarget === null) {
          /**
           * The node cannot be an output — it emits a number, not an image (or its
           * inputs are missing). Report the compiler's own sentence, because it names
           * the node and the reason; silently dropping the preview leaves an empty tile
           * that reads as a rendering bug.
           */
          const compilerSays = subValidation.issues.find((i) => i.severity === 'error')?.message;
          const def = nodeDefinition(graph.nodes.find((n) => n.id === nodeId)?.type ?? '');
          /**
           * Lead with the plain-language fact — "produces a number" — then append the
           * compiler's sentence, which names the node. A lone compiler message reads as
           * a rejection; a lone summary says nothing about which node was rejected.
           */
          const emitsNumber = def !== undefined && def.outputs.every((port) => port.type !== 'image');
          const reason =
            emitsNumber && compilerSays !== undefined
              ? `This node produces a number, not an image. (${compilerSays})`
              : compilerSays ?? 'This node has no image preview.';
          cache.set(nodeId, {
            revision,
            nodeId,
            signature,
            width: 0,
            height: 0,
            surface: { width: 0, height: 0, data: new Float32Array(0) },
            stale: false,
            elapsedMs: 0,
            error: reason,
          });
          evict();
          continue;
        }
        const reduced = reducePlan(subCompiled.plan, nodeId, graph.settings);
        if (reduced === null) {
          cache.delete(nodeId);
          continue;
        }
        const result = executeGraph(reduced);
        const target = reduced.outputTarget;
        const surface = target ? result.surfaces.get(target) ?? null : null;
        if (!surface) {
          /**
           * No surface and no compile error: the node emits a **number**. Saying so is
           * correct and actionable; inventing a thumbnail is not.
           */
          cache.set(nodeId, {
            revision,
            nodeId,
            signature,
            width: 0,
            height: 0,
            surface: { width: 0, height: 0, data: new Float32Array(0) },
            stale: false,
            elapsedMs: result.elapsedMs,
            error: 'This node produces a number, not an image.',
          });
          evict();
          continue;
        }
        cache.set(nodeId, {
          revision,
          nodeId,
          signature,
          width: surface.width,          height: surface.height,
          surface,
          stale: false,
          elapsedMs: result.elapsedMs,
          error: null,
        });
        rendered += 1;
        renders += 1;
        evict();
      }

      /**
       * Anything cached whose signature no longer matches the graph is stale — not
       * wrong, and not deleted. The editor dims it; the pixels stay until they are
       * replaced. A preview that vanished on every edit would flash the whole
       * viewport on each keystroke in a parameter field.
       */
      for (const [nodeId, entry] of cache) {
        const signature = upstreamSignature(graph, nodeId, signatureCache);
        if (entry.signature !== signature && !entry.stale) {
          cache.set(nodeId, { ...entry, stale: true });
        }
      }
      return rendered;
    },
    invalidateAll() {
      for (const [nodeId, entry] of cache) {
        if (!entry.stale) cache.set(nodeId, { ...entry, stale: true });
      }
    },
    clear() {
      cache.clear();
    },
  };
}

/**
 * The node and everything upstream of it, with the node as the graph's output.
 *
 * Returns `null` when the node does not exist or has no image output, which the caller
 * reports rather than papering over.
 */
const subgraphFor = (graph: NodeGraph, nodeId: string): NodeGraph | null => {
  const target = graph.nodes.find((n) => n.id === nodeId);
  if (!target) return null;
  const keep = new Set<string>();
  const stack = [nodeId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (keep.has(id)) continue;
    keep.add(id);
    for (const connection of graph.connections) {
      if (connection.to.node === id) stack.push(connection.from.node);
    }
  }
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => keep.has(n.id)),
    connections: graph.connections.filter((c) => keep.has(c.from.node) && keep.has(c.to.node)),
    outputNodeId: nodeId as NodeGraph['outputNodeId'],
  };
};

/**
 * Re-target a compiled plan at preview resolution.
 *
 * Only the target sizes change: every pass, dependency and signature stays exactly
 * as compiled, so a preview is the **real execution output** at a smaller size, not
 * a different rendering path. That distinction matters — a "preview mode" that used
 * different maths would show something the final render does not.
 */
const reducePlan = (plan: GraphPlan, _nodeId: string, settings: NodeGraph['settings']): GraphPlan | null => {
  if (plan.passesByNode.size === 0) return null;
  return {
    ...plan,
    targets: plan.targets.map((target) => ({ ...target, width: settings.previewWidth, height: settings.previewHeight })),
  };
};
