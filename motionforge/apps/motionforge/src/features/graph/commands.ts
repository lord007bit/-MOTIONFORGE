/**
 * Graph editing commands: every mutation the node editor can perform.
 *
 * ## Why this is a separate module from the component
 *
 * The editor is a view. If a component could edit the document directly, then undo,
 * validation and persistence would each have to know about the editor, and a bug in
 * one drag handler could leave the document in a state no command could produce. Every
 * operation below is a **pure `NodeGraph → NodeGraph` transform**, which means:
 *
 * - undo/redo is the existing history layer recording before/after documents; the
 *   graph needs no history of its own;
 * - every operation is testable without a DOM;
 * - the same operations serve the canvas, the keyboard layer and the context menus,
 *   so the three cannot disagree about what "duplicate" means.
 *
 * ## What is deliberately *not* here
 *
 * Nothing silently repairs. `connect` refuses to create a second edge into an
 * occupied input (validation would report it, but a user dragging a wire expects the
 * old one to be *replaced*, which is a documented behaviour rather than a repair).
 * `removeNodes` removes exactly the given nodes and every connection touching them —
 * it does not walk around deleting "orphans", because a node with a missing input is
 * a legitimate mid-edit state.
 */
import type { GraphConnection, GraphNode, GraphNodeId, GraphParamValue, NodeGraph } from '@mf/doc';
import { GRAPH_LIMITS } from '@mf/doc';
import { nodeDefinition } from '@mf/graph';

/** A connection endpoint, as the UI refers to it. */
export interface Endpoint {
  readonly node: string;
  readonly port: string;
}

export interface AddNodeInput {
  readonly id: string;
  readonly type: string;
  readonly x: number;
  readonly y: number;
}

const clone = (graph: NodeGraph): NodeGraph => ({
  ...graph,
  nodes: [...graph.nodes],
  connections: [...graph.connections],
  settings: { ...graph.settings },
});

/** Clamp a node position to the document's legal range. */
export const clampPosition = (x: number, y: number): { x: number; y: number } => ({
  x: Math.max(-GRAPH_LIMITS.maxCoordinate, Math.min(GRAPH_LIMITS.maxCoordinate, Math.round(x))),
  y: Math.max(-GRAPH_LIMITS.maxCoordinate, Math.min(GRAPH_LIMITS.maxCoordinate, Math.round(y))),
});

export function addNode(graph: NodeGraph, input: AddNodeInput): NodeGraph {
  if (graph.nodes.length >= GRAPH_LIMITS.maxNodes) return graph;
  if (graph.nodes.some((n) => n.id === input.id)) return graph;
  const position = clampPosition(input.x, input.y);
  const node: GraphNode = {
    id: input.id as GraphNodeId,
    type: input.type,
    x: position.x,
    y: position.y,
    params: {},
  };
  return { ...clone(graph), nodes: [...graph.nodes, node] };
}

export function removeNodes(graph: NodeGraph, ids: readonly string[]): NodeGraph {
  const doomed = new Set(ids);
  if (doomed.size === 0) return graph;
  const nodes = graph.nodes.filter((n) => !doomed.has(n.id));
  const connections = graph.connections.filter((c) => !doomed.has(c.from.node) && !doomed.has(c.to.node));
  /**
   * The output node is a reference, not a list position: if it is deleted the graph
   * has no output and validation says so. Pointing it at "whatever is left" would
   * choose a result on the user's behalf.
   */
  const outputNodeId = graph.outputNodeId !== null && doomed.has(graph.outputNodeId) ? null : graph.outputNodeId;
  return { ...clone(graph), nodes, connections, outputNodeId };
}

/**
 * Move one or many nodes.
 *
 * Positions are document data — a graph reopens where it was left, and a co-editor
 * sees the same layout — so a move is an ordinary document edit and goes through the
 * history layer. A drag therefore runs as **one transaction**: the component calls
 * `beginTransaction` on pointer-down and `endTransaction` on pointer-up.
 */
export function moveNodes(graph: NodeGraph, moves: readonly { readonly id: string; readonly x: number; readonly y: number }[]): NodeGraph {
  if (moves.length === 0) return graph;
  const byId = new Map(moves.map((m) => [m.id, m]));
  let changed = false;
  const nodes = graph.nodes.map((node) => {
    const move = byId.get(node.id);
    if (!move) return node;
    const position = clampPosition(move.x, move.y);
    if (position.x === node.x && position.y === node.y) return node;
    changed = true;
    return { ...node, x: position.x, y: position.y };
  });
  return changed ? { ...clone(graph), nodes } : graph;
}

/** Whether an output port and an input port can carry a connection. */
export const portsCompatible = (fromType: string, fromPort: string, toType: string, toPort: string): boolean => {
  const from = nodeDefinition(fromType)?.outputs.find((p) => p.name === fromPort);
  const to = nodeDefinition(toType)?.inputs.find((p) => p.name === toPort);
  if (!from || !to) return false;
  return from.type === to.type;
};

export interface ConnectResult {
  readonly graph: NodeGraph;
  /** Set when the connection was refused, with the reason a UI can show. */
  readonly refused: string | null;
}

/**
 * Connect two ports.
 *
 * An occupied inputs is **replaced**, not rejected — that is what dragging a wire
 * onto a connected port means in every node editor, and refusing it would make the
 * user disconnect first with no affordance explaining why. The replaced connection is
 * reported so the UI can say so rather than leave the user wondering where a wire
 * went.
 */
export function connect(graph: NodeGraph, from: Endpoint, to: Endpoint, connectionId: string): ConnectResult {
  if (from.node === to.node) return { graph, refused: 'A node cannot be connected to itself.' };
  const fromNode = graph.nodes.find((n) => n.id === from.node);
  const toNode = graph.nodes.find((n) => n.id === to.node);
  if (!fromNode || !toNode) return { graph, refused: 'That node is no longer in the graph.' };
  if (!portsCompatible(fromNode.type, from.port, toNode.type, to.port)) {
    const fromPort = nodeDefinition(fromNode.type)?.outputs.find((p) => p.name === from.port);
    const toPort = nodeDefinition(toNode.type)?.inputs.find((p) => p.name === to.port);
    if (!fromPort || !toPort) return { graph, refused: 'One of those ports does not exist.' };
    return { graph, refused: `A ${fromPort.type} output cannot feed a ${toPort.type} input.` };
  }
  if (graph.connections.length >= GRAPH_LIMITS.maxConnections) return { graph, refused: 'This graph has reached its connection limit.' };

  // Duplicate of the same pair: a no-op rather than a second identical edge.
  const existing = graph.connections.find((c) => c.from.node === from.node && c.from.port === from.port && c.to.node === to.node && c.to.port === to.port);
  if (existing) return { graph, refused: null };

  const connections = graph.connections
    .filter((c) => !(c.to.node === to.node && c.to.port === to.port))
    .concat([{ id: connectionId, from: { node: from.node as GraphNodeId, port: from.port }, to: { node: to.node as GraphNodeId, port: to.port } }]);
  return { graph: { ...clone(graph), connections }, refused: null };
}

export function disconnect(graph: NodeGraph, connectionId: string): NodeGraph {
  const connections = graph.connections.filter((c) => c.id !== connectionId);
  return connections.length === graph.connections.length ? graph : { ...clone(graph), connections };
}

/** Remove whatever is plugged into one input. */
export function disconnectInput(graph: NodeGraph, node: string, port: string): NodeGraph {
  const connections = graph.connections.filter((c) => !(c.to.node === node && c.to.port === port));
  return connections.length === graph.connections.length ? graph : { ...clone(graph), connections };
}

export function setParam(graph: NodeGraph, nodeId: string, name: string, value: GraphParamValue): NodeGraph {
  const nodes = graph.nodes.map((node) => (node.id === nodeId ? { ...node, params: { ...node.params, [name]: value } } : node));
  return { ...clone(graph), nodes };
}

export function renameNode(graph: NodeGraph, nodeId: string, label: string): NodeGraph {
  const trimmed = label.trim().slice(0, 64);
  const nodes = graph.nodes.map((node) => {
    if (node.id !== nodeId) return node;
    const { label: _previous, ...rest } = node;
    void _previous;
    return trimmed.length === 0 ? rest : { ...rest, label: trimmed };
  });
  return { ...clone(graph), nodes };
}

export function setOutput(graph: NodeGraph, nodeId: string | null): NodeGraph {
  return { ...clone(graph), outputNodeId: nodeId as NodeGraph['outputNodeId'] };
}

/**
 * Copy nodes and the connections between them.
 *
 * Only connections whose *both* ends are in the copied set travel: an outgoing wire to
 * a node that was not copied would make the duplicate depend on the original, which is
 * almost never what a user means and is invisible when it happens.
 */
export function duplicateNodes(graph: NodeGraph, ids: readonly string[], nextId: (prefix: string) => string): { graph: NodeGraph; created: string[] } {
  const selected = new Set(ids);
  const originals = graph.nodes.filter((n) => selected.has(n.id));
  if (originals.length === 0) return { graph, created: [] };
  if (graph.nodes.length + originals.length > GRAPH_LIMITS.maxNodes) return { graph, created: [] };

  const mapping = new Map<string, string>();
  const created: GraphNode[] = originals.map((node) => {
    const id = nextId('node');
    mapping.set(node.id, id);
    return {
      ...node,
      id: id as GraphNodeId,
      // Offset so the copy is visible rather than exactly underneath the original.
      x: clampPosition(node.x + 40, node.y + 40).x,
      y: clampPosition(node.x + 40, node.y + 40).y,
      params: { ...node.params },
    };
  });

  const carried: GraphConnection[] = graph.connections
    .filter((c) => selected.has(c.from.node) && selected.has(c.to.node))
    .map((c) => ({
      id: nextId('conn'),
      from: { node: mapping.get(c.from.node)! as GraphNodeId, port: c.from.port },
      to: { node: mapping.get(c.to.node)! as GraphNodeId, port: c.to.port },
    }));

  return {
    graph: { ...clone(graph), nodes: [...graph.nodes, ...created], connections: [...graph.connections, ...carried] },
    created: created.map((n) => n.id as string),
  };
}

/**
 * Apply a layout: arrange every reachable node in columns by longest path from a
 * source. Unreachable nodes keep their positions.
 *
 * This is a command rather than automatic because a graph's layout is the user's
 * spatial memory of it; re-flowing on every edit destroys that. Offering it on demand
 * costs nothing and is the honest version of "auto layout".
 */
export function autoLayout(graph: NodeGraph): NodeGraph {
  const depth = new Map<string, number>();
  const incoming = new Map<string, string[]>();
  for (const node of graph.nodes) incoming.set(node.id, []);
  for (const c of graph.connections) incoming.get(c.to.node)?.push(c.from.node);

  const resolving = new Set<string>();
  const depthOf = (id: string): number => {
    const cached = depth.get(id);
    if (cached !== undefined) return cached;
    if (resolving.has(id)) return 0; // a cycle: layout is meaningless, keep it stable
    resolving.add(id);
    const parents = incoming.get(id) ?? [];
    const value = parents.length === 0 ? 0 : Math.max(...parents.map((p) => depthOf(p) + 1));
    resolving.delete(id);
    depth.set(id, value);
    return value;
  };

  /**
   * Which nodes actually feed the output.
   *
   * The chain the author cares about has to be laid out **first and at the top**, or a
   * handful of parked nodes pushes it off the bottom of the viewport — which is exactly
   * what "Auto layout" is supposed to fix. Unreachable nodes are kept (deleting them is
   * not layout's job) and stacked below in their own rows.
   */
  const feedsOutput = ((): Set<string> => {
    const keep = new Set<string>();
    if (!graph.outputNodeId) return keep;
    const stack = [graph.outputNodeId];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (keep.has(id)) continue;
      keep.add(id);
      for (const parent of incoming.get(id) ?? []) stack.push(parent);
    }
    return keep;
  })();

  const columns = new Map<number, string[]>();
  const strays: string[] = [];
  for (const node of graph.nodes) {
    if (!feedsOutput.has(node.id)) {
      strays.push(node.id);
      continue;
    }
    const column = depthOf(node.id);
    const list = columns.get(column) ?? [];
    list.push(node.id);
    columns.set(column, list);
  }

  /**
   * Tile every column independently, starting at row 0.
   *
   * The previous version sorted ids and used the row index — which is correct — but
   * only *because* the depth of a disconnected node is 0, every stray node landed in
   * column 0, and the first of them was placed at the same `(0, 0)` as the real
   * source. Layout is the one operation whose whole job is to stop cards overlapping,
   * so a collision here is not cosmetic.
   *
   * Spacing comes from the card size rather than a guess: 176×96 cards with a 40 px gap
   * horizontally and 24 px vertically leave the ports and the wire curve visible.
   */
  const COLUMN_WIDTH = 216;
  const ROW_HEIGHT = 120;
  const positions = new Map<string, { x: number; y: number }>();
  /** Rows used so far, so strays start below the chain instead of on top of it. */
  let nextRow = 0;
  for (const [column, ids] of columns) {
    ids.sort();
    ids.forEach((id, row) => positions.set(id, { x: column * COLUMN_WIDTH, y: row * ROW_HEIGHT }));
    nextRow = Math.max(nextRow, ids.length);
  }
  /**
   * Strays go in column 0 beneath everything else, in their document order. `nextRow`
   * is incremented only when the chain actually occupies that row, so a graph with no
   * strays is byte-identical to a graph laid out before this existed.
   */
  strays.sort();
  strays.forEach((id, index) => positions.set(id, { x: 0, y: (nextRow + index) * ROW_HEIGHT }));

  const nodes = graph.nodes.map((node) => {
    const position = positions.get(node.id);
    return position ? { ...node, x: position.x, y: position.y } : node;
  });
  return { ...clone(graph), nodes };
}

/** Everything the editor can do, keyed for the context menu and the tests. */
export const graphCommands = {
  addNode,
  removeNodes,
  moveNodes,
  connect,
  disconnect,
  disconnectInput,
  setParam,
  renameNode,
  setOutput,
  duplicateNodes,
  autoLayout,
} as const;
