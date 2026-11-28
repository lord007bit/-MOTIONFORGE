/**
 * Graph validation — does this graph *mean* anything?
 *
 * ## Determinism
 *
 * Every diagnostic carries a stable code, a node id and a port, and the issue list
 * is sorted by `(nodeId, port, code)` before it is returned. Two runs over the same
 * graph therefore produce byte-identical output, which is what lets the editor
 * diff diagnostics instead of re-rendering on every pointer move, and what lets a
 * test assert on the whole list rather than on "contains one of".
 *
 * ## What is *not* done here
 *
 * Nothing is silently repaired. A connection to a missing node is reported, not
 * dropped; an unknown node is reported, not skipped; a required input with nothing
 * connected is reported, not defaulted. The compiler refuses invalid graphs, and
 * the reason it gives is the reason the user sees.
 */
import type { GraphConnection, GraphNode, NodeGraph } from '@mf/doc';
import { GRAPH_LIMITS } from '@mf/doc';
import { nodeDefinition, resolveParams, type ParamSpec } from './registry.js';

/**
 * Tarjan's algorithm over the node graph, iterative so a deep graph cannot blow the
 * stack (a 512-node chain is legal under `GRAPH_LIMITS.maxNodes`).
 */
const stronglyConnectedComponents = (graph: NodeGraph, outputSets: ReadonlyMap<string, readonly string[]>): string[][] => {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];
  let counter = 0;

  for (const root of graph.nodes.map((n) => n.id).sort()) {
    if (index.has(root)) continue;
    // Each frame carries the node and the position in its successor list.
    const frames: { node: string; children: string[]; next: number }[] = [
      { node: root, children: [...(outputSets.get(root) ?? [])].sort(), next: 0 },
    ];
    index.set(root, counter);
    low.set(root, counter);
    counter += 1;
    stack.push(root);
    onStack.add(root);

    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!;
      if (frame.next < frame.children.length) {
        const child = frame.children[frame.next]!;
        frame.next += 1;
        if (!index.has(child)) {
          index.set(child, counter);
          low.set(child, counter);
          counter += 1;
          stack.push(child);
          onStack.add(child);
          frames.push({ node: child, children: [...(outputSets.get(child) ?? [])].sort(), next: 0 });
        } else if (onStack.has(child)) {
          low.set(frame.node, Math.min(low.get(frame.node)!, index.get(child)!));
        }
        continue;
      }
      frames.pop();
      if (frames.length > 0) {
        const parent = frames[frames.length - 1]!;
        low.set(parent.node, Math.min(low.get(parent.node)!, low.get(frame.node)!));
      }
      if (low.get(frame.node) === index.get(frame.node)) {
        const component: string[] = [];
        for (;;) {
          const id = stack.pop();
          if (id === undefined) break;
          onStack.delete(id);
          component.push(id);
          if (id === frame.node) break;
        }
        components.push(component);
      }
    }
  }
  return components;
};

export type GraphIssueCode =
  | 'UNKNOWN_NODE_TYPE'
  | 'DANGLING_CONNECTION'
  | 'UNKNOWN_PORT'
  | 'TYPE_MISMATCH'
  | 'MISSING_INPUT'
  | 'DUPLICATE_INPUT'
  | 'CYCLE'
  | 'SELF_LOOP'
  | 'INVALID_PARAM'
  | 'MISSING_OUTPUT'
  | 'OUTPUT_NOT_CONNECTED'
  | 'UNREACHABLE_NODE'
  | 'DUPLICATE_NODE_ID'
  | 'DUPLICATE_CONNECTION_ID'
  | 'BUDGET_EXCEEDED'
  | 'MULTIPLE_LAYER_SOURCES';

export interface GraphIssue {
  readonly severity: 'error' | 'warning';
  readonly code: GraphIssueCode;
  readonly message: string;
  readonly nodeId?: string;
  readonly connectionId?: string;
  readonly port?: string;
}

export interface GraphValidation {
  readonly ok: boolean;
  readonly issues: readonly GraphIssue[];
  /** Deterministic topological order of the nodes that can be evaluated. */
  readonly order: readonly string[];
  /** Nodes in `order` that lead to the output. Everything else is unreachable. */
  readonly reachable: readonly string[];
  /** Input port → the connection feeding it. One edge per `(node, port)`. */
  readonly incoming: ReadonlyMap<string, GraphConnection>;
}

const compare = (a: GraphIssue, b: GraphIssue): number => {
  const key = (i: GraphIssue): string => `${i.nodeId ?? '~'}|${i.port ?? '~'}|${i.code}|${i.connectionId ?? '~'}`;
  return key(a).localeCompare(key(b));
};

/** Does a parameter value satisfy its spec? Checked here, not by the widget. */
const paramIssue = (spec: ParamSpec, value: unknown): string | null => {
  switch (spec.type) {
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${spec.label} must be a finite number.`;
      if (spec.min !== undefined && value < spec.min) return `${spec.label} must be at least ${String(spec.min)}.`;
      if (spec.max !== undefined && value > spec.max) return `${spec.label} must be at most ${String(spec.max)}.`;
      return null;
    }
    case 'boolean':
      return typeof value === 'boolean' ? null : `${spec.label} must be true or false.`;
    case 'enum':
      return spec.options?.includes(String(value)) ? null : `${spec.label} must be one of ${(spec.options ?? []).join(', ')}.`;
    case 'string':
      return typeof value === 'string' ? null : `${spec.label} must be text.`;
    case 'color': {
      if (!Array.isArray(value) || value.length !== 4) return `${spec.label} must be four numbers.`;
      for (const channel of value) {
        if (typeof channel !== 'number' || !Number.isFinite(channel)) return `${spec.label} channels must be finite numbers.`;
      }
      return null;
    }
    default:
      return null;
  }
};

/**
 * Validate a graph.
 *
 * Order of checks matters for the *quality* of the messages, not just their
 * presence: structural problems (unknown types, dangling edges) are found first, so
 * the type and input checks do not produce a cascade of derived complaints about a
 * node that does not exist.
 */
export function validateGraph(graph: NodeGraph): GraphValidation {
  const issues: GraphIssue[] = [];

  /* ---- 1. nodes ---------------------------------------------------- */
  const byId = new Map<string, GraphNode>();
  for (const node of graph.nodes) {
    if (byId.has(node.id)) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_NODE_ID',
        message: `Two nodes share the id "${node.id}".`,
        nodeId: node.id,
      });
      continue;
    }
    byId.set(node.id, node);
    const def = nodeDefinition(node.type);
    if (!def) {
      issues.push({
        severity: 'error',
        code: 'UNKNOWN_NODE_TYPE',
        message: `This build has no node type "${node.type}". The node is kept in the document so nothing is lost, but the graph cannot run until it is removed or the build that created it is used.`,
        nodeId: node.id,
      });
      continue;
    }
    /**
     * Parameters are validated against the definition's schema, including bounds.
     * A radius of -5 would otherwise reach the blur kernel and produce a plan that
     * renders something plausible but wrong.
     */
    const resolved = resolveParams(node);
    for (const spec of def.params) {
      const message = paramIssue(spec, resolved[spec.name]);
      if (message !== null) {
        issues.push({ severity: 'error', code: 'INVALID_PARAM', message, nodeId: node.id, port: spec.name });
      }
    }
  }

  /* ---- 2. connections ---------------------------------------------- */
  const incoming = new Map<string, GraphConnection>();
  const occupied = new Map<string, number>();
  const connectionIds = new Set<string>();
  /**
   * Edges that are resolvable enough to *order*.
   *
   * Recorded when both endpoints exist and differ, **before** port and type checks —
   * not after. P8 hit this: a graph that was both invalid (a port already occupied)
   * and cyclic reported only the collision, and the compiler then produced a
   * partial order that looked fine. Ordering has to be computed from the shape of
   * the connections, independent of whether they typecheck.
   */
  const edges: { from: string; to: string; outPort: string; inPort: string; id: string }[] = [];

  for (const connection of graph.connections) {
    if (connectionIds.has(connection.id)) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_CONNECTION_ID',
        message: `Two connections share the id "${connection.id}".`,
        connectionId: connection.id,
      });
      continue;
    }
    connectionIds.add(connection.id);

    const from = byId.get(connection.from.node);
    const to = byId.get(connection.to.node);
    if (!from || !to) {
      issues.push({
        severity: 'error',
        code: 'DANGLING_CONNECTION',
        message: `This connection refers to a node that is not in the graph (${!from ? connection.from.node : connection.to.node}).`,
        connectionId: connection.id,
        nodeId: !from ? connection.from.node : connection.to.node,
      });
      continue;
    }
    if (from.id === to.id) {
      issues.push({
        severity: 'error',
        code: 'SELF_LOOP',
        message: `"${from.label ?? from.type}" is connected to itself, which can never evaluate.`,
        connectionId: connection.id,
        nodeId: from.id,
      });
      continue;
    }
    // Shape first: this edge exists for ordering purposes whatever else is wrong.
    edges.push({ from: from.id, to: to.id, outPort: connection.from.port, inPort: connection.to.port, id: connection.id });

    const fromDef = nodeDefinition(from.type);
    const toDef = nodeDefinition(to.type);
    if (!fromDef || !toDef) continue; // already reported as an unknown type

    const outPort = fromDef.outputs.find((p) => p.name === connection.from.port);
    if (!outPort) {
      issues.push({
        severity: 'error',
        code: 'UNKNOWN_PORT',
        message: `"${fromDef.label}" has no output called "${connection.from.port}".`,
        connectionId: connection.id,
        nodeId: from.id,
        port: connection.from.port,
      });
      continue;
    }
    const inPort = toDef.inputs.find((p) => p.name === connection.to.port);
    if (!inPort) {
      issues.push({
        severity: 'error',
        code: 'UNKNOWN_PORT',
        message: `"${toDef.label}" has no input called "${connection.to.port}".`,
        connectionId: connection.id,
        nodeId: to.id,
        port: connection.to.port,
      });
      continue;
    }
    if (outPort.type !== inPort.type) {
      issues.push({
        severity: 'error',
        code: 'TYPE_MISMATCH',
        message: `"${fromDef.label}" produces ${outPort.type}, but "${toDef.label}" expects ${inPort.type} at "${inPort.label}".`,
        connectionId: connection.id,
        nodeId: to.id,
        port: inPort.name,
      });
      continue;
    }

    /**
     * The edge is recorded for ordering **even when the input is already taken**.
     *
     * P8 measured this: skipping colliding edges meant a genuinely cyclic graph
     * reported only DUPLICATE_INPUT and produced a *partial* topological order,
     * which would have compiled into a plan that silently omitted nodes. A graph can
     * be both invalid and cyclic and the user needs to be told both.
     */
    const key = `${to.id}::${inPort.name}`;
    const count = (occupied.get(key) ?? 0) + 1;
    occupied.set(key, count);
    if (count === 1) incoming.set(key, connection);
    else {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_INPUT',
        message: `"${toDef.label}" has more than one connection into "${inPort.label}".`,
        nodeId: to.id,
        port: inPort.name,
        connectionId: connection.id,
      });
    }
  }

  /* ---- 3. topological order + cycles ------------------------------- */
  const outputSets = new Map<string, string[]>();
  for (const node of graph.nodes) outputSets.set(node.id, []);
  const indegree = new Map<string, number>();
  for (const node of graph.nodes) indegree.set(node.id, 0);
  for (const edge of edges) {
    outputSets.get(edge.from)?.push(edge.to);
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  }
  /**
   * Execution order: **consumption-ordered depth-first**, not lexicographic.
   *
   * This is the single most consequential scheduling decision in the compiler, and
   * P8 is what made it visible. Kahn's algorithm with an id-sorted ready set is
   * perfectly valid topologically, but it interleaves independent branches: for a
   * graph of 60 separate two-node chains merged in a tree, it produced a peak of 58
   * live intermediates (every chain's output cached until its merge ran near the
   * end) — and the budget refused the graph. The same graph scheduled depth-first
   * from the output finishes one branch before starting the next and peaks at the
   * graph's *depth*, not its width.
   *
   * The DFS visits inputs before the node that consumes them, which is exactly
   * post-order, and children are visited in a stable order so two compiles of the
   * same graph produce the same plan.
   *
   * Nodes that do not reach the output (and nodes downstream of a cycle) are
   * appended afterwards in id order: they are compiled as no-ops — the compiler
   * skips unreachable nodes — but they still need a slot in the order so that
   * `order.length === nodes.length` remains the cycle test.
   */
  const order: string[] = [];
  {
    const visited = new Set<string>();
    // A node on the current DFS stack; hitting one is a back edge, not a re-visit.
    const stack = new Set<string>();
    const visit = (id: string): void => {
      if (visited.has(id) || stack.has(id)) return;
      stack.add(id);
      const parents = graph.connections
        .filter((c) => c.to.node === id && c.from.node !== id)
        .map((c) => c.from.node)
        .filter((parent) => byId.has(parent))
        .sort();
      for (const parent of parents) visit(parent);
      stack.delete(id);
      visited.add(id);
      order.push(id);
    };
    if (typeof graph.outputNodeId === 'string' && byId.has(graph.outputNodeId)) visit(graph.outputNodeId);
    for (const node of [...graph.nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) visit(node.id);
  }
  /**
   * Cycle reporting uses **strongly connected components**, not "whatever Kahn's
   * algorithm could not order".
   *
   * Those are not the same set. A node downstream of a cycle can never be ordered
   * either, but it is not *in* the cycle — telling a user that their output node "is
   * part of a cycle" sends them looking at a node that has no back edge at all. P8's
   * prototype made the same mistake in the opposite direction (it reported a
   * partial order as if it were complete); the fix here is to report the actual
   * cycle membership, which is what the user must break.
   */
  {
    /**
     * Cyclicity is decided by the strongly-connected components **directly**, not
     * inferred from "the topological sort did not finish".
     *
     * That inference held when ordering was Kahn's algorithm, whose leftover set is
     * exactly the unorderable nodes. The execution order is now a consumption-ordered
     * depth-first walk (see above), which *always* produces a complete order and
     * simply refuses to recurse into a node already on its stack — so the leftover-set
     * test became vacuously false and every cyclic graph validated clean. The
     * correctness of "is this graph acyclic" must not depend on which scheduling
     * algorithm is in fashion.
     */
    for (const component of stronglyConnectedComponents(graph, outputSets)) {
      if (component.length === 1 && !(outputSets.get(component[0]!)?.includes(component[0]!) ?? false)) continue;
      const names = component
        .map((id) => byId.get(id)?.label ?? byId.get(id)?.type ?? id)
        .sort()
        .join(' → ');
      for (const id of component) {
        issues.push({
          severity: 'error',
          code: 'CYCLE',
          message: `"${byId.get(id)?.label ?? byId.get(id)?.type ?? id}" is part of a cycle (${names}), so it can never evaluate.`,
          nodeId: id,
        });
      }
    }
  }

  /**
   * With a cycle present, the order is not a valid execution order. The cycle
   * members are removed from it so no consumer can accidentally treat it as one:
   * `ok` is already false, and the compiler refuses an invalid graph, but a partial
   * order that *looked* plausible is how P8's prototype compiled a cyclic graph.
   */
  const cycleMembers = new Set(issues.filter((i) => i.code === 'CYCLE').map((i) => i.nodeId));
  const executableOrder = cycleMembers.size > 0 ? [] : order;

  /* ---- 5. output -------------------------------------------------- */
  let reachable: string[] = [];
  if (graph.outputNodeId === null || graph.outputNodeId === undefined) {
    issues.push({
      severity: 'error',
      code: 'MISSING_OUTPUT',
      message: 'Choose which node the graph outputs. A graph with no output renders nothing.',
    });
  } else {
    const outputNode = byId.get(graph.outputNodeId);
    if (!outputNode) {
      issues.push({
        severity: 'error',
        code: 'MISSING_OUTPUT',
        message: `The graph's output node "${graph.outputNodeId}" is not in the graph.`,
        nodeId: graph.outputNodeId,
      });
    } else {
      const def = nodeDefinition(outputNode.type);
      /**
       * What matters is whether this node *yields an image*, which is true either
       * because it emits an image output (any ordinary node) or because it is the
       * dedicated output node, which consumes one and emits none. Checking only
       * `outputs` rejected `output.result` itself — the one node a user is most
       * likely to nominate.
       */
      const yieldsImage = def
        ? def.category === 'output' || def.outputs.some((p) => p.type === 'image')
        : false;
      if (!yieldsImage) {
        issues.push({
          severity: 'error',
          code: 'OUTPUT_NOT_CONNECTED',
          message: `"${def?.label ?? outputNode.type}" does not produce an image, so it cannot be the graph's output.`,
          nodeId: outputNode.id,
        });
      }
      // Walk ancestors from the output.
      const seen = new Set<string>();
      const stack = [graph.outputNodeId];
      while (stack.length > 0) {
        const id = stack.pop();
        if (id === undefined || seen.has(id)) continue;
        seen.add(id);
        for (const connection of graph.connections) {
          if (connection.to.node === id) stack.push(connection.from.node);
        }
      }
      reachable = order.filter((id) => seen.has(id));
      /**
       * Unreachable nodes are a **warning**, not an error.
       *
       * A user mid-edit routinely has a half-built branch, and refusing to compile
       * the whole graph because of it would punish the normal workflow. They are
       * still reported, because a branch that silently does nothing is exactly the
       * kind of thing that wastes an hour.
       */
      // The per-node warnings are emitted after this block, from `seen`, so they cover
      // the no-output case too — see below.
    }
  }

  /** Reachability as a set, used by the two blocks that follow. */
  const reachableSet = new Set(reachable);

  /* ---- required inputs -------------------------------------------- */
  /**
   * Required inputs are checked **against reachability**, which is the decision that
   * makes the editor usable.
   *
   * A user who has just dropped a blur node on the canvas and not yet wired it has a
   * node with a missing input. Treating that as a hard error stops the *entire*
   * graph from rendering, so a mid-edit state blanks the viewport — the editor
   * punishes the normal workflow. Making it an error only when the node actually
   * feeds the output means an unfinished branch is reported (as UNREACHABLE_NODE)
   * and everything that does reach the output still renders.
   *
   * The compiler keeps its own check: it refuses a reachable node with a missing
   * input, which is the case that would otherwise produce wrong pixels silently.
   */
  for (const node of graph.nodes) {
    const def = nodeDefinition(node.type);
    if (!def) continue;
    const blocked = reachableSet.has(node.id);
    for (const spec of def.inputs) {
      if (!spec.required) continue;
      if (occupied.has(`${node.id}::${spec.name}`)) continue;
      issues.push({
        severity: blocked ? 'error' : 'warning',
        code: 'MISSING_INPUT',
        message: blocked
          ? `"${def.label}" needs something connected to "${spec.label}".`
          : `"${def.label}" has nothing connected to "${spec.label}". Connect it to make this node part of the graph.`,
        nodeId: node.id,
        port: spec.name,
      });
    }
  }

  /**
   * Unreachable nodes are a **warning**, not an error.
   *
   * A user mid-edit routinely has a half-built branch, and refusing to compile the
   * whole graph because of it would punish the normal workflow. They are still
   * reported, because a branch that silently does nothing is exactly the kind of thing
   * that wastes an hour.
   *
   * This runs **outside** the has-an-output branch: with no output chosen, every node is
   * unreachable, which is a true and necessary statement. The wording changes with the
   * situation — "does not feed the output" would be misleading when there is no output
   * — but the diagnostic never disappears.
   */
  for (const node of graph.nodes) {
    if (reachableSet.has(node.id)) continue;
    if (graph.outputNodeId === node.id) continue;
    const message =
      graph.outputNodeId === null || graph.outputNodeId === undefined
        ? `"${node.label ?? node.type}" cannot render because the graph has no output yet.`
        : `"${node.label ?? node.type}" does not feed the graph's output, so it does not affect the result.`;
    issues.push({ severity: 'warning', code: 'UNREACHABLE_NODE', message, nodeId: node.id });
  }

  /* ---- 6. graph-level constraints --------------------------------- */
  const layerSources = graph.nodes.filter((n) => n.type === 'input.layer');
  if (layerSources.length > 1) {
    for (const node of layerSources.slice(1)) {
      issues.push({
        severity: 'error',
        code: 'MULTIPLE_LAYER_SOURCES',
        message: 'Only one layer source is allowed: the graph runs in one layer and can read that layer once.',
        nodeId: node.id,
      });
    }
  }
  if (graph.nodes.length > GRAPH_LIMITS.maxNodes) {
    issues.push({
      severity: 'error',
      code: 'BUDGET_EXCEEDED',
      message: `This graph has ${String(graph.nodes.length)} nodes; the limit is ${String(GRAPH_LIMITS.maxNodes)}.`,
    });
  }

  issues.sort(compare);
  return {
    ok: issues.every((issue) => issue.severity !== 'error'),
    issues,
    // Empty when the graph is cyclic: an order that includes a node inside a loop is
    // not an execution order, and handing one out invites misuse.
    order: executableOrder,
    reachable,
    incoming,
  };
}

export const errorIssues = (validation: GraphValidation): readonly GraphIssue[] =>
  validation.issues.filter((issue) => issue.severity === 'error');
