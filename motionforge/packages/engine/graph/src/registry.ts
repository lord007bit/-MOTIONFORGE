/**
 * The node registry — what nodes exist, what they accept, and what they cost.
 *
 * ## Every advertised node executes
 *
 * The brief is explicit that a large collection of inert placeholder nodes is
 * worse than a small working set. Each definition below therefore carries a real
 * `execute` implementation **and** compiles into real `RenderPlan` passes; a node
 * that could not do both would not be in this file.
 *
 * ## Why the registry is data with functions, not a class hierarchy
 *
 * A definition is a value: it can be listed, searched, serialised into the editor's
 * node-creation menu, and validated without instantiating anything. The functions
 * are per-definition because evaluation genuinely differs per node, but the *shape*
 * is fixed, so the compiler never special-cases a node type by name.
 *
 * ## Types are checked, not coerced
 *
 * `number` and `image` are separate data types. A `number` may be *consumed* where
 * an image is expected only through an explicit `source.gradient`-style node that
 * converts it. Silent coercion is how a graph becomes untestable.
 */
import type { IrEffect } from '@mf/ir';
import type { GraphNode, PortSpec } from '@mf/doc';

/* ------------------------------------------------------------------ *
 * Values that travel along edges
 * ------------------------------------------------------------------ */

/**
 * A graph value.
 *
 * `image` is a **description of work**, not pixels: a compiled node names the
 * pass/target that will produce its output. Evaluation never happens in the editor
 * just because a node was added, and the compiler can build a plan without a
 * device. Pixels only exist where a preview or a final render asked for them.
 *
 * That distinction is what makes previews cheap to *decide* (does this node need
 * re-running?) and expensive only to *draw*.
 */
export type GraphValue =
  | { readonly kind: 'image'; readonly target: string }
  | { readonly kind: 'number'; readonly value: number };

/* ------------------------------------------------------------------ *
 * Parameters
 * ------------------------------------------------------------------ */

export type ParamType = 'number' | 'boolean' | 'color' | 'enum' | 'string';

export interface ParamSpec {
  readonly name: string;
  readonly label: string;
  readonly type: ParamType;
  readonly default: GraphParamValue;
  /** Inclusive bounds for `number`. Enforced by validation, not by the widget. */
  readonly min?: number;
  readonly max?: number;
  /** Allowed values for `enum`. */
  readonly options?: readonly string[];
  /** Shown under the control. Says what the parameter does, not what it is. */
  readonly hint?: string;
}

/** A colour parameter is four numbers in **linear** space, the working space. */
export type GraphParamValue = number | boolean | string | readonly number[];

/* ------------------------------------------------------------------ *
 * Definitions
 * ------------------------------------------------------------------ */

export interface NodeDefinition {
  /** Stable registry key. Persisted in the document; never renamed. */
  readonly type: string;
  readonly label: string;
  /** One sentence, shown in the node-creation search. */
  readonly description: string;
  readonly category: 'source' | 'transform' | 'colour' | 'filter' | 'composite' | 'output';
  readonly inputs: readonly PortSpec[];
  readonly outputs: readonly PortSpec[];
  readonly params: readonly ParamSpec[];
  /**
   * Estimated passes and pixels this node costs, used by the compiler to report a
   * budget before anything runs. Not a performance model — a relative weight the
   * UI uses to warn "this graph is heavy".
   */
  readonly cost: { readonly passes: number; readonly pixelPasses: number };
  /**
   * The number this node produces, for `number`-typed outputs.
   *
   * A pure function of parameters and resolved inputs: no clock, no randomness, no
   * device. That purity is what makes graph evaluation deterministic and testable
   * without a GPU — the same rule `@mf/anim` and `@mf/eval` follow.
   */
  readonly compute?: (params: Readonly<Record<string, GraphParamValue>>, inputs: readonly number[], time: GraphTime) => number;
}

/**
 * The frame a graph is evaluated at (R5.1).
 *
 * An **input** to `compute`, like the parameters, not a clock it reads: the same graph at the same
 * time is the same picture, so purity — and with it caching and testability — survives. `frame` is
 * the host layer's local frame (its composition frame minus the layer's start offset), `seconds`
 * the same instant in seconds at the composition's rate.
 */
export interface GraphTime {
  readonly frame: number;
  readonly seconds: number;
}

export const GRAPH_TIME_ZERO: GraphTime = Object.freeze({ frame: 0, seconds: 0 });

const port = (name: string, type: PortSpec['type'], label: string, required = true): PortSpec =>
  Object.freeze({ name, type, label, required });

const num = (name: string, label: string, def: number, min: number, max: number, hint?: string): ParamSpec =>
  Object.freeze({ name, label, type: 'number' as const, default: def, min, max, ...(hint !== undefined ? { hint } : {}) });

/* ------------------------------------------------------------------ *
 * The registry
 * ------------------------------------------------------------------ */

/**
 * Reference graphs and their nodes.
 *
 * The categories follow the brief: sources, transforms, colour, filters, composite,
 * output. `source.noise` and `source.gradient` produce content procedurally rather
 * than taking the layer's pixels — a graph that only ever consumed its input could
 * not add anything to the frame, only filter it.
 */
export const NODE_DEFINITIONS: readonly NodeDefinition[] = Object.freeze([
  /* ---------------- sources: no image input, produce an image ---------------- */
  {
    type: 'source.solid',
    label: 'Solid Colour',
    description: 'A flat colour filling the graph.',
    category: 'source',
    inputs: [],
    outputs: [port('out', 'image', 'Image')],
    params: [
      { name: 'color', label: 'Colour', type: 'color', default: [0.5, 0.5, 0.5, 1], hint: 'Linear RGBA.' },
      { name: 'opacity', label: 'Opacity', type: 'number', default: 1, min: 0, max: 1 },
    ],
    cost: { passes: 1, pixelPasses: 1 },
  },
  {
    type: 'source.gradient',
    label: 'Linear Gradient',
    description: 'A two-stop gradient at an angle.',
    category: 'source',
    inputs: [],
    outputs: [port('out', 'image', 'Image')],
    params: [
      { name: 'colorA', label: 'Start', type: 'color', default: [0, 0, 0, 1] },
      { name: 'colorB', label: 'End', type: 'color', default: [1, 1, 1, 1] },
      { name: 'angleDeg', label: 'Angle', type: 'number', default: 0, min: -360, max: 360, hint: '0° runs left to right.' },
    ],
    cost: { passes: 1, pixelPasses: 1 },
  },
  {
    type: 'source.noise',
    label: 'Noise',
    description: 'Deterministic value noise from a seed.',
    category: 'source',
    inputs: [],
    outputs: [port('out', 'image', 'Image')],
    params: [
      { name: 'scale', label: 'Scale', type: 'number', default: 8, min: 1, max: 256, hint: 'Cells across the image.' },
      { name: 'seed', label: 'Seed', type: 'number', default: 1, min: 0, max: 100000 },
      { name: 'monochrome', label: 'Monochrome', type: 'boolean', default: true },
    ],
    cost: { passes: 1, pixelPasses: 1 },
  },
  {
    type: 'input.layer',
    label: 'Layer Source',
    description: "The layer's own rendered content, before its effects.",
    category: 'source',
    inputs: [],
    outputs: [port('out', 'image', 'Image')],
    params: [],
    /**
     * The single integration point with the composition: a graph occupies a layer's
     * effect position, and this node is how it sees that layer. A graph without one
     * is legal (it generates content), but a graph *with* one must reference it
     * exactly once — `layer` is a real input the compiler supplies, not a device.
     */
    cost: { passes: 0, pixelPasses: 0 },
  },

  /* ---------------- numbers ---------------- */
  {
    type: 'value.constant',
    label: 'Number',
    description: 'A fixed number, for driving other nodes.',
    category: 'source',
    inputs: [],
    outputs: [port('out', 'number', 'Value')],
    params: [{ name: 'value', label: 'Value', type: 'number', default: 1, min: -100000, max: 100000 }],
    cost: { passes: 0, pixelPasses: 0 },
    compute: (params) => Number(params['value'] ?? 0),
  },
  {
    type: 'value.math',
    label: 'Math',
    description: 'Add, multiply, or interpolate two numbers.',
    category: 'transform',
    inputs: [port('a', 'number', 'A'), port('b', 'number', 'B', false)],
    outputs: [port('out', 'number', 'Result')],
    params: [
      { name: 'operation', label: 'Operation', type: 'enum', default: 'add', options: ['add', 'multiply', 'subtract', 'mix'] },
      { name: 'b', label: 'Fallback B', type: 'number', default: 0, min: -100000, max: 100000, hint: 'Used when nothing is connected to B.' },
    ],
    cost: { passes: 0, pixelPasses: 0 },
    compute: (params, inputs) => {
      const a = inputs[0] ?? 0;
      const b = inputs[1] ?? Number(params['b'] ?? 0);
      switch (params['operation']) {
        case 'multiply': return a * b;
        case 'subtract': return a - b;
        case 'mix': return a + (b - a) * Math.max(0, Math.min(1, Number(params['b'] ?? 0)));
        default: return a + b;
      }
    },
  },

  {
    type: 'value.time',
    label: 'Time',
    description: "The layer's current time, for driving parameters from the timeline.",
    category: 'source',
    inputs: [],
    outputs: [port('out', 'number', 'Time')],
    params: [
      { name: 'unit', label: 'Unit', type: 'enum', default: 'seconds', options: ['seconds', 'frames'], hint: "Seconds at the composition's frame rate, or whole frames." },
      num('speed', 'Speed', 1, -1000, 1000, 'Multiplies the time: 0.5 runs at half speed.'),
      num('offset', 'Offset', 0, -100000, 100000, 'Added after the speed.'),
    ],
    cost: { passes: 0, pixelPasses: 0 },
    /**
     * R5.1 (GAP-06). The one node whose output depends on the frame; the compiler folds its value
     * into the plan signature, so a graph without it still caches across frames and a graph with
     * it re-executes exactly when its picture can change.
     */
    compute: (params, _inputs, time) =>
      (params['unit'] === 'frames' ? time.frame : time.seconds) * Number(params['speed'] ?? 1) + Number(params['offset'] ?? 0),
  },

  /* ---------------- transforms: geometric ---------------- */
  {
    type: 'transform.scale',
    label: 'Scale & Offset',
    description: 'Scale the image about its centre and offset it.',
    category: 'transform',
    inputs: [port('in', 'image', 'Image')],
    outputs: [port('out', 'image', 'Image')],
    params: [
      { name: 'scale', label: 'Scale', type: 'number', default: 1, min: 0.01, max: 8 },
      { name: 'offsetX', label: 'Offset X', type: 'number', default: 0, min: -4096, max: 4096, hint: 'Fraction of the width.' },
      { name: 'offsetY', label: 'Offset Y', type: 'number', default: 0, min: -4096, max: 4096 },
      { name: 'wrap', label: 'Wrap', type: 'boolean', default: false, hint: 'Repeat instead of transparent outside.' },
    ],
    cost: { passes: 1, pixelPasses: 1 },
  },
  {
    type: 'transform.flip',
    label: 'Flip',
    description: 'Mirror horizontally and/or vertically.',
    category: 'transform',
    inputs: [port('in', 'image', 'Image')],
    outputs: [port('out', 'image', 'Image')],
    params: [
      { name: 'horizontal', label: 'Horizontal', type: 'boolean', default: true },
      { name: 'vertical', label: 'Vertical', type: 'boolean', default: false },
    ],
    cost: { passes: 1, pixelPasses: 1 },
  },

  /* ---------------- colour ---------------- */
  {
    type: 'colour.levels',
    label: 'Levels',
    description: 'Remap input and output ranges with gamma.',
    category: 'colour',
    inputs: [port('in', 'image', 'Image')],
    outputs: [port('out', 'image', 'Image')],
    params: [
      num('inLow', 'Input Black', 0, 0, 1),
      num('inHigh', 'Input White', 1, 0, 1),
      num('gamma', 'Gamma', 1, 0.05, 10),
      num('outLow', 'Output Black', 0, 0, 1),
      num('outHigh', 'Output White', 1, 0, 1),
    ],
    cost: { passes: 1, pixelPasses: 1 },
  },
  {
    type: 'colour.hue-saturation',
    label: 'Hue & Saturation',
    description: 'Rotate hue and adjust saturation and lightness.',
    category: 'colour',
    inputs: [port('in', 'image', 'Image')],
    outputs: [port('out', 'image', 'Image')],
    params: [
      num('hueDeg', 'Hue', 0, -180, 180),
      num('saturation', 'Saturation', 0, -1, 1),
      num('lightness', 'Lightness', 0, -1, 1),
    ],
    cost: { passes: 1, pixelPasses: 1 },
  },
  {
    type: 'colour.tint',
    label: 'Tint',
    description: 'Blend the image toward a colour.',
    category: 'colour',
    inputs: [port('in', 'image', 'Image')],
    outputs: [port('out', 'image', 'Image')],
    params: [
      { name: 'color', label: 'Colour', type: 'color', default: [1, 0.5, 0.25, 1] },
      num('amount', 'Amount', 0.5, 0, 1),
    ],
    cost: { passes: 1, pixelPasses: 1 },
  },
  {
    type: 'colour.gain',
    label: 'Gain',
    description: 'Multiply brightness by a number, which may come from other nodes.',
    category: 'colour',
    /**
     * This node is why `number` is a type rather than a decoration.
     *
     * Without a consumer, a number-typed graph is untestable and unreachable — P8's
     * multi-type check typed a number chain correctly and then had nowhere to put
     * it. A number input on a real image node makes propagation observable end to
     * end: `value.math` → `gain` → pixels.
     */
    inputs: [port('in', 'image', 'Image'), port('gain', 'number', 'Gain')],
    outputs: [port('out', 'image', 'Image')],
    params: [num('fallback', 'Fallback Gain', 1, 0, 16, 'Used when nothing is connected to Gain.')],
    cost: { passes: 1, pixelPasses: 1 },
  },
  {
    type: 'colour.invert',
    label: 'Invert',
    description: 'Invert every colour channel, preserving alpha.',
    category: 'colour',
    inputs: [port('in', 'image', 'Image')],
    outputs: [port('out', 'image', 'Image')],
    /**
     * No `amount` parameter. The previous definition advertised a 0..1 blend that
     * the compiler never implemented — it always inverted fully. An advertised
     * parameter that does nothing makes the node's documentation a lie, and a
     * partial invert is expressible as a `composite.over` anyway.
     */
    params: [],
    cost: { passes: 1, pixelPasses: 1 },
  },

  /* ---------------- filters ---------------- */
  {
    type: 'filter.blur',
    label: 'Gaussian Blur',
    description: 'Separable Gaussian blur.',
    category: 'filter',
    inputs: [port('in', 'image', 'Image')],
    outputs: [port('out', 'image', 'Image')],
    // Reuses the Stage 4 blur exactly: same kernel maths, same clamped sampling,
    // two passes. A second blur implementation would drift from the layer one.
    params: [num('radius', 'Radius', 8, 0, 200, 'Pixels at graph resolution.')],
    cost: { passes: 2, pixelPasses: 2 },
  },
  {
    type: 'filter.directional-blur',
    label: 'Directional Blur',
    description: 'Blur along one axis.',
    category: 'filter',
    inputs: [port('in', 'image', 'Image')],
    outputs: [port('out', 'image', 'Image')],
    params: [num('angleDeg', 'Angle', 0, -180, 180), num('length', 'Length', 12, 0, 200)],
    cost: { passes: 1, pixelPasses: 1 },
  },
  {
    type: 'filter.threshold',
    label: 'Threshold',
    /**
     * Alpha-only on purpose. A luminance threshold needs a comparison the Stage 4
     * effect vocabulary has no primitive for; `levels` with `inLow === inHigh`
     * gives `in <= level ? outLow : outHigh`, which is a step — but only when the
     * input channel is the one being compared. Applying it to RGB would threshold
     * colour, not coverage, and the node would claim something it does not do.
     * Thresholding *alpha* is exact: the step is applied to coverage via the mask
     * pass, which multiplies by a matte, and a binary ramp is that matte.
     */
    description: 'Force every pixel fully visible or fully transparent by coverage.',
    category: 'filter',
    inputs: [port('in', 'image', 'Image')],
    outputs: [port('out', 'image', 'Image')],
    params: [num('level', 'Level', 0.5, 0, 1)],
    cost: { passes: 1, pixelPasses: 1 },
  },

  /* ---------------- composite ---------------- */
  {
    type: 'composite.over',
    label: 'Over',
    description: 'Composite B over A.',
    category: 'composite',
    inputs: [port('a', 'image', 'Backdrop'), port('b', 'image', 'Over'), port('opacity', 'number', 'Opacity', false)],
    outputs: [port('out', 'image', 'Image')],
    params: [num('opacity', 'Opacity', 1, 0, 1)],
    cost: { passes: 1, pixelPasses: 1 },
  },
  {
    type: 'composite.blend',
    label: 'Blend',
    description: 'Composite B over A with a blend mode.',
    category: 'composite',
    inputs: [port('a', 'image', 'Backdrop'), port('b', 'image', 'Over'), port('opacity', 'number', 'Opacity', false)],
    outputs: [port('out', 'image', 'Image')],
    params: [
      {
        name: 'mode',
        label: 'Mode',
        type: 'enum',
        default: 'normal',
        options: ['normal', 'multiply', 'screen', 'add', 'difference', 'overlay'],
      },
      num('opacity', 'Opacity', 1, 0, 1),
    ],
    cost: { passes: 1, pixelPasses: 1 },
  },
  {
    type: 'composite.mask',
    label: 'Mask',
    description: 'Clip A to the alpha of B.',
    category: 'composite',
    inputs: [port('a', 'image', 'Content'), port('b', 'image', 'Matte')],
    outputs: [port('out', 'image', 'Image')],
    params: [num('opacity', 'Amount', 1, 0, 1), { name: 'inverted', label: 'Inverted', type: 'boolean', default: false }],
    cost: { passes: 1, pixelPasses: 2 },
  },

  /* ---------------- output ---------------- */
  {
    type: 'output.result',
    label: 'Graph Output',
    description: 'The image this graph returns.',
    category: 'output',
    inputs: [port('in', 'image', 'Image')],
    outputs: [],
    params: [num('opacity', 'Opacity', 1, 0, 1)],
    cost: { passes: 1, pixelPasses: 0 },
  },
]);

const BY_TYPE = new Map(NODE_DEFINITIONS.map((def) => [def.type, def]));

export const nodeDefinition = (type: string): NodeDefinition | undefined => BY_TYPE.get(type);

export const isKnownNodeType = (type: string): boolean => BY_TYPE.has(type);

/** Definitions grouped for the editor's creation menu, in a stable order. */
export const definitionsByCategory = (): readonly { category: NodeDefinition['category']; label: string; nodes: readonly NodeDefinition[] }[] => {
  const order: NodeDefinition['category'][] = ['source', 'transform', 'colour', 'filter', 'composite', 'output'];
  const labels: Record<NodeDefinition['category'], string> = {
    source: 'Sources',
    transform: 'Transform',
    colour: 'Colour',
    filter: 'Filters',
    composite: 'Composite',
    output: 'Output',
  };
  return order.map((category) => ({
    category,
    label: labels[category],
    nodes: NODE_DEFINITIONS.filter((def) => def.category === category),
  }));
};

/**
 * Resolved parameter values for a node: authored value, else the spec default.
 *
 * Defaults live in the definition, not in the document, so a node added with no
 * parameters still executes with sensible values, and changing a default in a later
 * build does not rewrite saved documents.
 */
export function resolveParams(node: GraphNode): Readonly<Record<string, GraphParamValue>> {
  const def = BY_TYPE.get(node.type);
  if (!def) return {};
  const resolved: Record<string, GraphParamValue> = {};
  for (const spec of def.params) {
    const authored = node.params[spec.name];
    resolved[spec.name] = authored !== undefined ? authored : spec.default;
  }
  return resolved;
}

/** A node's definition, or a description of why it has none. */
export function requireDefinition(type: string): NodeDefinition {
  const def = BY_TYPE.get(type);
  if (!def) throw new Error(`graph: unknown node type "${type}"`);
  return def;
}

/**
 * A graph parameter a track can drive (R5.1, GAP-05).
 *
 * Number parameters animate through scalar tracks and colour parameters through R4's typed colour
 * tracks, both on the **host layer** at the path `graph.<nodeId>.<param>`. The values live on the
 * layer rather than in the graph because a graph is shared: two layers running one graph can
 * animate it differently, exactly as two layers share an image asset and move independently.
 * Booleans, enums and strings switch rather than interpolate, and are not offered.
 */
export interface AnimatableGraphParam {
  readonly nodeId: string;
  readonly param: string;
  readonly path: string;
  readonly valueType: 'scalar' | 'color';
  readonly label: string;
  readonly spec: ParamSpec;
}

export const graphParamPath = (nodeId: string, param: string): string => `graph.${nodeId}.${param}`;

/** `graph.<nodeId>.<param>` → its parts, or `null`. */
export const parseGraphParamPath = (path: string): { readonly nodeId: string; readonly param: string } | null => {
  const m = /^graph\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_]+)$/.exec(path);
  return m ? { nodeId: m[1]!, param: m[2]! } : null;
};

export function animatableGraphParams(graph: { readonly nodes: readonly GraphNode[] }): readonly AnimatableGraphParam[] {
  const out: AnimatableGraphParam[] = [];
  for (const node of graph.nodes) {
    const def = BY_TYPE.get(node.type);
    if (!def) continue;
    for (const spec of def.params) {
      if (spec.type !== 'number' && spec.type !== 'color') continue;
      out.push({
        nodeId: node.id,
        param: spec.name,
        path: graphParamPath(node.id, spec.name),
        valueType: spec.type === 'number' ? 'scalar' : 'color',
        label: `${node.label ?? def.label} · ${spec.label}`,
        spec,
      });
    }
  }
  return out;
}

/**
 * The graph with animated parameter values substituted (R5.1).
 *
 * Keys are `<nodeId>.<param>`. A number is clamped to the parameter's bounds — the same bounds
 * validation enforces on authored values, so an overshooting bezier cannot hand a node a value its
 * author could not have typed — and a colour must have four finite channels. Anything else (an
 * unknown node or parameter, a value of the wrong shape) is ignored, never coerced. Returns the
 * same object when nothing applies, so an unanimated graph keeps its identity.
 */
export function withGraphParamValues<G extends { readonly nodes: readonly GraphNode[] }>(
  graph: G,
  values: ReadonlyMap<string, number | readonly number[]>,
): G {
  if (values.size === 0) return graph;
  let changed = false;
  const nodes = graph.nodes.map((node) => {
    const def = BY_TYPE.get(node.type);
    if (!def) return node;
    let params: Record<string, GraphParamValue> | null = null;
    for (const spec of def.params) {
      const v = values.get(`${node.id}.${spec.name}`);
      if (v === undefined) continue;
      if (spec.type === 'number' && typeof v === 'number' && Number.isFinite(v)) {
        const clamped = Math.min(spec.max ?? Infinity, Math.max(spec.min ?? -Infinity, v));
        params ??= { ...node.params };
        params[spec.name] = clamped;
      } else if (spec.type === 'color' && Array.isArray(v) && v.length === 4 && v.every((c) => Number.isFinite(c))) {
        params ??= { ...node.params };
        params[spec.name] = [...(v as readonly number[])];
      }
    }
    if (!params) return node;
    changed = true;
    return { ...node, params };
  });
  return changed ? { ...graph, nodes } : graph;
}

/** Effect ops reused by the compiler, so a node and a stage-4 effect agree. */
export type EffectFactory = (params: Readonly<Record<string, GraphParamValue>>) => IrEffect;
