/**
 * The node graph model — canonical project data (schema v3, additive).
 *
 * ## Why this lives in `@mf/doc` and not in `@mf/graph`
 *
 * A graph is authored content: it must save, reload, undo, export and migrate with
 * the project. `@mf/doc` (L1) owns authored data; `@mf/graph` (L3) owns *semantics*
 * — the registry, validation and compilation of that data. Putting the model in
 * `@mf/graph` would make the document layer depend on an engine package, which the
 * layering rules forbid and which would also mean the document could not be
 * validated without the render stack present.
 *
 * The split also settles a subtler question: **the editor is not the engine.** The
 * editor reads and writes this model; it never executes it. Nothing in this file
 * knows what a Gaussian blur is.
 *
 * ## The four representations, kept distinct
 *
 * | Representation | Where | Mutable |
 * |---|---|---|
 * | Graph model (this file) | document | yes, via commands |
 * | Graph presentation | UI local state (`x`, `y` are here — see below) | not undoable |
 * | `GraphPlan` (compiled) | `@mf/graph`, transient | no |
 * | Preview pixels | `@mf/graph` preview cache, transient | no |
 *
 * Node **position** is document data here, because moving a node is something a
 * user expects to undo and save. Editor-only state — selection, pan, zoom, hover —
 * deliberately is not, and lives in the coordination store.
 */

/* ------------------------------------------------------------------ *
 * Identity
 * ------------------------------------------------------------------ */

/**
 * A graph id, stable for the life of the graph.
 *
 * Branded like the other document ids so a layer id cannot be passed where a graph
 * id is expected. These are structurally identical strings, which is exactly the
 * mistake a brand prevents.
 */
export type GraphId = string & { readonly __graphId?: unique symbol };
export type GraphNodeId = string & { readonly __graphNodeId?: unique symbol };

/* ------------------------------------------------------------------ *
 * Ports and parameters
 * ------------------------------------------------------------------ */

/**
 * Data that travels along a connection.
 *
 * Two types, not one. A single `image` type would make "connect a number to a
 * colour input" impossible to express *and impossible to diagnose* — the connection
 * would simply be refused for no stated reason. Typing the ports is what lets the
 * compiler say "port `level` expects a number, but `source.solid` produces an
 * image".
 *
 * `number` exists because graph parameters are worth driving from a graph (a level
 * node fed by an arithmetic node), and because it is the type a future expression
 * or audio node will produce. It costs one line in the registry and prevents a
 * closed union that has to be reopened later.
 */
export type PortType = 'image' | 'number';

/** A declared port on a node definition. */
export interface PortSpec {
  /** Stable within the node; connections reference this, never the index. */
  readonly name: string;
  readonly type: PortType;
  /** Human label for the editor. */
  readonly label: string;
  /** A missing required input is a validation error, not a silent default. */
  readonly required: boolean;
}

/**
 * A node parameter value.
 *
 * Deliberately a small closed union: every value must be representable in JSON,
 * diffable, and validatable without knowing the node's semantics. A free-form
 * object would let a mis-typed parameter survive to the renderer.
 */
export type GraphParamValue = number | boolean | string | readonly number[];

export interface GraphNode {
  readonly id: GraphNodeId;
  /** Registry key. An unknown type is a validation error, never a skipped node. */
  readonly type: string;
  /**
   * Editor position, in graph space.
   *
   * Document data: a user who arranges a graph expects it to still be arranged
   * tomorrow, and a layout change is undoable like any other edit.
   */
  readonly x: number;
  readonly y: number;
  /** Parameters, keyed by the definition's parameter names. */
  readonly params: Readonly<Record<string, GraphParamValue>>;
  /** Optional user-facing name overriding the definition's label. */
  readonly label?: string;
}

/** A directed connection from one node's output port to another's input port. */
export interface GraphConnection {
  readonly id: string;
  readonly from: { readonly node: GraphNodeId; readonly port: string };
  readonly to: { readonly node: GraphNodeId; readonly port: string };
}

/**
 * Graph-level settings.
 *
 * `width`/`height` are the resolution the graph's intermediates are allocated at.
 * They are **not** the composition size: a full-resolution intermediate per node is
 * 1.16 GB at 1080p for a 255-node graph (P8 measurement), so the graph states its
 * working resolution and the composite into the layer scales once.
 */
export interface GraphSettings {
  readonly width: number;
  readonly height: number;
  /**
   * Hard ceiling on simultaneously-live intermediates.
   *
   * The P8 lifetime simulation showed unbounded allocation reaching 1.16 GB; this
   * budget is what the compiler is checked against, and exceeding it is a reported
   * validation error rather than an out-of-memory crash.
   */
  readonly maxLiveTargets: number;
  /**
   * Preview resolution for per-node thumbnails. Bounded separately from the graph
   * resolution because previews are drawn for many nodes at once.
   */
  readonly previewWidth: number;
  readonly previewHeight: number;
}

export const DEFAULT_GRAPH_SETTINGS: GraphSettings = Object.freeze({
  width: 960,
  height: 540,
  maxLiveTargets: 16,
  previewWidth: 160,
  previewHeight: 90,
});

/**
 * A visual-effects graph.
 *
 * ## Why a graph attaches to a layer instead of replacing the scene
 *
 * The proposal is explicit that forcing layers into a node graph would fight the
 * product (§3, rejected alternatives): a cinematic scene is a *hierarchy with time*,
 * not a pure DAG. A graph therefore occupies a layer's **effect position** — it
 * receives the layer's own rendered content as its input and returns an image. That
 * is the one integration point that adds a real execution model without creating a
 * second way to represent a visual element.
 */
export interface NodeGraph {
  readonly id: GraphId;
  readonly name: string;
  /** Model version, independent of the document schema version. */
  readonly version: number;
  readonly settings: GraphSettings;
  readonly nodes: readonly GraphNode[];
  readonly connections: readonly GraphConnection[];
  /**
   * The node whose `result` output is the graph's output.
   *
   * Explicit rather than "the one node nothing consumes": a graph may legitimately
   * contain several sinks, and a user may want to preview a branch while the graph
   * outputs another. Inferring the output would make the graph's meaning depend on
   * which node was most recently disconnected.
   */
  readonly outputNodeId: GraphNodeId | null;
}

export const GRAPH_MODEL_VERSION = 1;

/* ------------------------------------------------------------------ *
 * Limits
 * ------------------------------------------------------------------ */

/**
 * Bounds on graph size.
 *
 * Stated as constants rather than left to the UI, because both the validator and
 * the editor enforce them and a mismatch produces a graph the editor will happily
 * build and the compiler will refuse.
 */
export const GRAPH_LIMITS = Object.freeze({
  maxNodes: 512,
  maxConnections: 2048,
  maxGraphsPerProject: 64,
  /** Ceiling on `settings.maxLiveTargets`, derived from the P8 memory budget. */
  maxLiveTargets: 24,
  minGraphDimension: 16,
  maxGraphDimension: 4096,
  /**
   * Node positions are document data, so they are bounded like any other field.
   *
   * The bound is generous (a million units either way) because a canvas is a place to
   * put things, not a wire format: a user who pans for a while and drops a node should
   * not hit a limit. What matters is that the validator *has* a bound, so a corrupted
   * file cannot produce a node at `1e308` and make the editor's view transform
   * non-invertible.
   */
  maxCoordinate: 1_000_000,
});
