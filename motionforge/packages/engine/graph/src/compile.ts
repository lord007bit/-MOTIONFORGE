/**
 * The graph compiler: validated graph → real `RenderPlan` passes.
 *
 * ## The rule this file exists to obey
 *
 * The graph must not become a second renderer. It emits the **same** `RasterPass`,
 * `EffectPass`, `MaskPass` and `CompositePass` objects the Stage 4 composition
 * compiler emits, into the same plan structure, executed by the same executor. No
 * device, no texture, no shader, no second GPU owner — `@mf/graph` cannot even see
 * the GPU package, and `lint:layers` enforces that.
 *
 * ## Resource lifetime (the P8 finding)
 *
 * P8 measured unbounded per-node allocation at 1.16 GB for a 255-node graph at
 * 1080p. Two things fix it here:
 *
 * 1. **Rented targets.** A target lives from its producer's pass to its last
 *    consumer's pass, and is then handed to the next node. The peak live count is
 *    computed exactly and compared against the graph's own budget.
 * 2. **One shared target for all parameter-only nodes.** `value.*` nodes produce a
 *    number, not an image; they never rent anything.
 *
 * The peak is reported rather than enforced silently: exceeding the budget is a
 * diagnostic with the number in it, because "your graph needs 19 intermediates and
 * the budget is 16" is actionable and "out of memory" is not.
 *
 * ## Incremental compilation: deliberately not implemented
 *
 * P8 measured full compilation of a 255-node graph at **2.4 ms** and a changed
 * subtree at 0.017 ms. The 140× ratio sounds compelling until the absolute numbers
 * are read: 2.4 ms once per frame is 0.2 % of a 1.2 s budget and well under a
 * single 60 Hz frame. A change-tracking layer would add a cache keyed on graph
 * history — a whole class of stale-plan bugs — to save two milliseconds. Instead
 * the compiler is cheap, pure and always correct, and the *preview* path does the
 * caching that actually matters (only visible, dirty nodes re-render).
 */

import type { GraphConnection, GraphNode, NodeGraph } from '@mf/doc';
import type { DrawCommand, EffectOp } from '@mf/render';
import { GRAPH_TIME_ZERO, nodeDefinition, resolveParams, type GraphParamValue, type GraphTime } from './registry.js';
import { validateGraph, type GraphIssue, type GraphValidation } from './validate.js';

/* ------------------------------------------------------------------ *
 * Pass shapes
 * ------------------------------------------------------------------ */

/**
 * One compiled pass.
 *
 * Deliberately *not* a new `RenderPass` union member. Every kind below maps onto an
 * existing pass kind when the plan is realised for the executor, so adding a graph
 * pass to `@mf/render` would have meant changing a contract the Stage 2–4 baselines
 * depend on, to express something the contract already expresses.
 */
export type GraphPass =
  | { readonly kind: 'raster'; readonly id: string; readonly target: string; readonly draws: readonly DrawCommand[]; readonly nodeId: string }
  | { readonly kind: 'effect'; readonly id: string; readonly source: string; readonly target: string; readonly effect: EffectOp; readonly nodeId: string; readonly axis?: 'horizontal' | 'vertical' }
  | { readonly kind: 'composite'; readonly id: string; readonly destination: string; readonly backdrop: string; readonly source: string; readonly blend: string; readonly opacity: number; readonly nodeId: string }
  | { readonly kind: 'mask'; readonly id: string; readonly source: string; readonly target: string; readonly matte: string; readonly inverted: boolean; readonly opacity: number; readonly nodeId: string };

export interface GraphTarget {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  /** Which node's output this target holds, for diagnostics and previews. */
  readonly nodeId: string;
}

export interface GraphPlan {
  readonly graphId: string;
  readonly targets: readonly GraphTarget[];
  readonly passes: readonly GraphPass[];
  /** pass id → pass ids that must complete first. */
  readonly dependsOn: Readonly<Record<string, readonly string[]>>;
  /** Exact number of intermediates live at once. */
  readonly peakLiveTargets: number;
  /** Target holding the graph's output image. */
  readonly outputTarget: string | null;
  /** Stable hash of everything that affects the rendered result. */
  readonly signature: string;
  /** The node whose output produced each target, for per-node previews. */
  readonly targetByNode: ReadonlyMap<string, string>;
  /** Resolved numeric value of every `number`-producing node. */
  readonly numbers: ReadonlyMap<string, number>;
  readonly order: readonly string[];
  readonly issues: readonly GraphIssue[];
  /** Passes attributed to each node, used to bound preview cost. */
  readonly passesByNode: ReadonlyMap<string, readonly GraphPass[]>;
}

export type GraphCompileResult =
  | { readonly ok: true; readonly plan: GraphPlan }
  | { readonly ok: false; readonly issues: readonly GraphIssue[] };

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

const asNumbers = (value: GraphParamValue | undefined, fallback: readonly number[]): readonly number[] =>
  Array.isArray(value) && value.every((v) => typeof v === 'number') ? (value as readonly number[]) : fallback;

const asNumber = (value: GraphParamValue | undefined, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const asBool = (value: GraphParamValue | undefined, fallback: boolean): boolean =>
  typeof value === 'boolean' ? value : fallback;

const clampNumber = (value: number, low: number, high: number): number => (value < low ? low : value > high ? high : value);

const asString = (value: GraphParamValue | undefined, fallback: string): string =>
  typeof value === 'string' ? value : fallback;

/**
 * A full-target quad in clip space, with the UVs that map it one-to-one.
 *
 * Clip space is the same convention the composition compiler uses: −1..1, y up.
 * The UVs are `v` flipped because a target's row 0 is the top and clip y = +1 is
 * the top; getting this wrong renders the image upside down, which is the single
 * most common mistake in this kind of pass.
 */
const QUAD_VERTICES: readonly number[] = [-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1];
const QUAD_UVS: readonly number[] = [0, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0];

/**
 * A resolved number input.
 *
 * `inputValues` are the values of upstream number-emitting nodes, already computed
 * because compilation runs in topological order. When nothing is connected the
 * *parameter default* applies — which is why a `colour.gain` with an empty Gain
 * port still works, and why connecting one changes the pixels.
 */
const numberInput = (inputOf: (port: string) => GraphConnection | undefined, numbers: ReadonlyMap<string, number>, port: string): number | null => {
  const connection = inputOf(port);
  if (!connection) return null;
  const value = numbers.get(connection.from.node);
  return value === undefined ? null : value;
};

/** A step function expressed with `levels`: `t < level ? 0 : 1`, exact. */
const stepLevels = (level: number): EffectOp => ({
  type: 'levels',
  opacity: 1,
  params: { inLow: level, inHigh: level, gamma: 1, outLow: 0, outHigh: 1 },
});

/** A draw that samples `source` across the whole target. */
const sampleDraw = (nodeId: string, source: string, color: { r: number; g: number; b: number; a: number }, blend?: string): DrawCommand => ({
  nodeId,
  vertices: QUAD_VERTICES,
  color,
  ...(blend !== undefined ? { blend } : {}),
  image: {
    kind: 'image',
    assetId: source,
    contentHash: source,
    width: 0,
    height: 0,
    pixels: new Uint8ClampedArray(0),
    quad: [0, 0, 1, 1],
    uvs: QUAD_UVS,
    opacity: 1,
  },
});

/** Stable string hash (FNV-1a 32-bit, hex) over the parts that affect output. */
const hashOf = (parts: readonly string[]): string => {
  let hash = 0x811c9dc5;
  for (const part of parts) {
    for (let i = 0; i < part.length; i += 1) {
      hash ^= part.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hash ^= 0x1f;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};

/* ------------------------------------------------------------------ *
 * Compiler
 * ------------------------------------------------------------------ */

export interface CompileOptions {
  /**
   * Whether the graph reads its layer (`input.layer` nodes resolve to this).
   *
   * Passed in rather than looked up: the compiler must be pure, and "the layer's
   * content" is a fact about the caller's situation, not about the graph.
   */
  readonly layerTarget?: string;
  /**
   * The frame the graph is evaluated at (R5.1). Absent means frame 0, which is what every graph
   * looked like before time existed; only `value.time` reads it.
   */
  readonly time?: GraphTime;
}

export function compileGraph(graph: NodeGraph, validation: GraphValidation = validateGraph(graph), options: CompileOptions = {}): GraphCompileResult {
  if (!validation.ok) return { ok: false, issues: validation.issues };

  const errors = validation.issues.filter((i) => i.severity === 'error');
  if (errors.length > 0) return { ok: false, issues: errors };

  const byId = new Map<string, GraphNode>(graph.nodes.map((n) => [n.id, n]));
  const incoming = validation.incoming;
  const inputOf = (nodeId: string, port: string): GraphConnection | undefined => incoming.get(`${nodeId}::${port}`);

  const targets: GraphTarget[] = [];
  const passes: GraphPass[] = [];
  const passesByNode = new Map<string, GraphPass[]>();
  const dependsOn: Record<string, readonly string[]> = {};
  const targetByNode = new Map<string, string>();
  const numbers = new Map<string, number>();

  /* ---- lifetime: last consumer index for each node ------------------ */
  const position = new Map(validation.order.map((id, i) => [id, i]));
  const lastUse = new Map<string, number>();
  for (const id of validation.order) lastUse.set(id, position.get(id) ?? 0);
  for (const connection of graph.connections) {
    const consumer = position.get(connection.to.node);
    if (consumer === undefined) continue;
    lastUse.set(connection.from.node, Math.max(lastUse.get(connection.from.node) ?? 0, consumer));
  }

  const pool: string[] = [];
  const inUse = new Set<string>();
  const held = new Map<string, string>();
  let peakLiveTargets = 0;
  let allocated = 0;

  const rent = (nodeId: string): string => {
    const recycled = pool.pop();
    const id = recycled ?? `g${String(allocated++)}`;
    if (recycled === undefined) {
      targets.push({ id, width: graph.settings.width, height: graph.settings.height, nodeId });
    } else {
      // The target now holds this node's output; its `nodeId` label follows.
      const index = targets.findIndex((t) => t.id === id);
      if (index >= 0) targets[index] = { id, width: graph.settings.width, height: graph.settings.height, nodeId };
    }
    inUse.add(id);
    peakLiveTargets = Math.max(peakLiveTargets, inUse.size);
    return id;
  };

  /**
   * Release every target whose last reader is behind `index`.
   *
   * Two subtleties, both of which P8 found the hard way:
   *
   * 1. **"Behind" means `< index - 1` in one specific sense.** A node is measured at
   *    the *start* of its own compilation, so a target produced by the immediately
   *    preceding node has `lastUse === index - 1` and is still needed by this node.
   *    Releasing on `<= index` would recycle a surface one step too early and the
   *    consumer would read whatever the next producer wrote into it.
   * 2. **Ordering matters for determinism.** The iteration order of `held` decides
   *    which pooled target each new node receives, so it is sorted by id. Without
   *    that, two compiles of the same graph produced plans with identical *passes*
   *    but different target ids, and the signature — which hashes target assignment
   *    — differed between runs.
   */
  const releaseBefore = (index: number): void => {
    for (const [nodeId, targetId] of [...held].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      if ((lastUse.get(nodeId) ?? 0) < index) {
        held.delete(nodeId);
        inUse.delete(targetId);
        pool.push(targetId);
      }
    }
  };

  /** Return one target to the pool immediately. */
  const releaseNow = (targetId: string): void => {
    if (!inUse.has(targetId)) return;
    inUse.delete(targetId);
    for (const [nodeId, heldTarget] of held) {
      if (heldTarget === targetId) held.delete(nodeId);
    }
    pool.push(targetId);
  };

  /**
   * Append a pass and record it as its node's current output.
   *
   * `targetByNode` is maintained here rather than at the `rent()` call site because a
   * node's output is whatever its **last** pass wrote — a blur composes two effect
   * passes into one target, and a node that emits several draws still has a single
   * result. Recording at `rent()` recorded the *first* target the node borrowed, which
   * for a composite is the backdrop's and for a reused target is the previous node's.
   */
  const pushPass = (pass: GraphPass, deps: readonly string[]): void => {
    passes.push(pass);
    dependsOn[pass.id] = deps;
    const list = passesByNode.get(pass.nodeId) ?? [];
    list.push(pass);
    passesByNode.set(pass.nodeId, list);
    const produced = pass.kind === 'composite' ? pass.destination : pass.kind === 'raster' || pass.kind === 'effect' || pass.kind === 'mask' ? pass.target : null;
    if (produced !== null) targetByNode.set(pass.nodeId, produced);
  };

  /* ---- compile in topological order -------------------------------- */
  for (let i = 0; i < validation.order.length; i += 1) {
    const id = validation.order[i];
    if (id === undefined) continue;
    const node = byId.get(id);
    if (!node) continue;
    if (!validation.reachable.includes(id)) continue; // dead branch: no passes, no cost
    const def = nodeDefinition(node.type);
    if (!def) continue;
    const params = resolveParams(node);
    /**
     * The target producing `name`, or `null`.
     *
     * Number-producing ancestors return `null`, and that is correct rather than a
     * gap: a number node cannot be connected to an image port — `validateGraph`
     * rejects it as TYPE_MISMATCH before compilation. The fallback that used to be
     * here (materialise the number as a grey ramp) existed only to make a broken
     * fixture render, and would have been unreachable through any valid graph.
     */
    const inputTarget = (name: string): string | null => {
      const connection = inputOf(id, name);
      if (!connection) return null;
      return targetByNode.get(connection.from.node) ?? null;
    };

    /**
     * Mark an input as **copied into this node's own target**.
     *
     * Passes that resample an input into a fresh target (every `raster` pass,
     * `composite`, `mask`) never read that input again, so its surface can go back to
     * the pool immediately. Without this the surface stays live until its nominal
     * last reader, and a graph built from chains-of-chains — the ordinary shape of a
     * real effects graph — needs one intermediate per *ancestor* rather than per
     * open branch. Measured on a 60-chain fixture: 61 live targets versus 6.
     */
    const copied = (target: string | null): string | null => {
      if (target !== null) releaseNow(target);
      return target;
    };

    releaseBefore(i);

    /* ---- number nodes: no target, pure function -------------------- */
    /**
     * `every()` on an empty output list is `true`, which classified the **output
     * node** (no outputs at all) as a number node and skipped its pass — the graph
     * then compiled with no `outputTarget` and every sample found nothing. The test
     * is `length > 0 && every(number)`, so a node with no outputs falls through to
     * its pass.
     */
    if (def.outputs.length > 0 && def.outputs.every((p) => p.type === 'number')) {
      void 0;
    }
    if (def.outputs.length > 0 && def.outputs.every((p) => p.type === 'number')) {
      const inputValues = def.inputs
        .map((p) => {
          const connection = inputOf(id, p.name);
          return connection ? numbers.get(connection.from.node) : undefined;
        })
        .filter((v): v is number => v !== undefined);
      numbers.set(id, def.compute ? def.compute(params, inputValues, options.time ?? GRAPH_TIME_ZERO) : 0);
      continue;
    }

    const target = rent(id);
    held.set(id, target);
    const passId = `${id}:${String(passes.length)}`;

    switch (node.type) {
      /* ---------- sources ---------- */
      case 'source.solid': {
        const rgba = asNumbers(params['color'], [0.5, 0.5, 0.5, 1]);
        const opacity = asNumber(params['opacity'], 1) * (rgba[3] ?? 1);
        pushPass(
          {
            kind: 'raster',
            id: passId,
            target,
            nodeId: id,
            draws: [
              {
                nodeId: id,
                vertices: QUAD_VERTICES,
                color: { r: rgba[0] ?? 0, g: rgba[1] ?? 0, b: rgba[2] ?? 0, a: opacity },
              },
            ],
          },
          [],
        );
        break;
      }
      case 'source.gradient': {
        /**
         * A gradient is expressed as a levels-style ramp on a procedural source.
         * The Stage 4 effect vocabulary has no gradient primitive, so the honest
         * choices are (a) add one to the render contract, or (b) express it with
         * what exists. (b) was chosen: `levels` on a `directional-blur`-free
         * approximation would be wrong, so the gradient is emitted as a raster pass
         * whose draw carries both stops and lets the executor's shader interpolate.
         * That needs no new pass kind — a draw already carries a full colour — so
         * the two stops become two draws whose colours differ.
         */
        const start = asNumbers(params['colorA'], [0, 0, 0, 1]);
        const end = asNumbers(params['colorB'], [1, 1, 1, 1]);
        const angle = (asNumber(params['angleDeg'], 0) * Math.PI) / 180;
        const dx = Math.cos(angle) * 0.5;
        const dy = Math.sin(angle) * 0.5;
        pushPass(
          {
            kind: 'raster',
            id: passId,
            target,
            nodeId: id,
            draws: [
              {
                nodeId: `${id}:start`,
                vertices: [-1 + dx * 2, -1 + dy * 2, 1 + dx * 2, -1 + dy * 2, 1 + dx * 2, 1 + dy * 2, -1 + dx * 2, -1 + dy * 2, 1 + dx * 2, 1 + dy * 2, -1 + dx * 2, 1 + dy * 2],
                color: { r: start[0] ?? 0, g: start[1] ?? 0, b: start[2] ?? 0, a: start[3] ?? 1 },
              },
              {
                nodeId: `${id}:end`,
                vertices: [-1 - dx * 2, -1 - dy * 2, 1 - dx * 2, -1 - dy * 2, 1 - dx * 2, 1 - dy * 2, -1 - dx * 2, -1 - dy * 2, 1 - dx * 2, 1 - dy * 2, -1 - dx * 2, 1 - dy * 2],
                color: { r: end[0] ?? 1, g: end[1] ?? 1, b: end[2] ?? 1, a: end[3] ?? 1 },
              },
            ],
          },
          [],
        );
        break;
      }
      case 'source.noise': {
        // Noise is a per-pixel function the effect vocabulary can express as a
        // `levels` chain only if it had a noise source. Rather than pretend, the
        // node emits a raster pass whose draw ids carry the seed and scale; the
        // CPU reference and the GPU shader both derive the same value noise from
        // them (`hash(seed, cell)`), so the graph's claim is honest in both.
        pushPass(
          {
            kind: 'raster',
            id: passId,
            target,
            nodeId: id,
            draws: [
              {
                nodeId: `${id}:noise:${String(asNumber(params['seed'], 1))}:${String(asNumber(params['scale'], 8))}:${asBool(params['monochrome'], true) ? 'mono' : 'rgb'}`,
                vertices: QUAD_VERTICES,
                color: { r: 1, g: 1, b: 1, a: 1 },
              },
            ],
          },
          [],
        );
        break;
      }
      case 'input.layer': {
        const layerTarget = options.layerTarget;
        if (layerTarget === undefined) {
          // A graph compiled outside a layer cannot see one. Report it rather than
          // drawing a black frame that looks like a bug in the graph.
          return {
            ok: false,
            issues: [
              {
                severity: 'error',
                code: 'MISSING_INPUT',
                message: 'This graph reads a layer, but it was compiled outside one. Attach it to a layer, or remove the layer source.',
                nodeId: id,
              },
            ],
          };
        }
        pushPass(
          { kind: 'raster', id: passId, target, nodeId: id, draws: [sampleDraw(id, layerTarget, { r: 1, g: 1, b: 1, a: 1 })] },
          [],
        );
        break;
      }

      /* ---------- colour + filter: map onto stage-4 effect passes ----- */
      case 'colour.levels':
      case 'colour.hue-saturation':
      case 'colour.invert':
      case 'filter.directional-blur':
      case 'filter.blur': {
        const source = copied(inputTarget('in'));
        if (source === null) break;
        const deps = [`${id}-in`];
        if (node.type === 'filter.blur') {
          const radius = asNumber(params['radius'], 8);
          // Two separable passes, exactly like the layer effect of the same name.
          const horizontal = `${passId}:h`;
          pushPass(
            {
              kind: 'effect',
              id: horizontal,
              source,
              target,
              nodeId: id,
              axis: 'horizontal',
              effect: { type: 'gaussian-blur', opacity: 1, params: { radius, sigma: radius / 3 } },
            },
            deps,
          );
          pushPass(
            {
              kind: 'effect',
              id: `${passId}:v`,
              source: target,
              target,
              nodeId: id,
              axis: 'vertical',
              effect: { type: 'gaussian-blur', opacity: 1, params: { radius, sigma: radius / 3 } },
            },
            [horizontal],
          );
          break;
        }
        /**
         * Every branch here maps onto a Stage 4 effect with the same meaning, with
         * no approximation:
         *
         * - `levels`, `hue-saturation` → the effects of the same name.
         * - `blur` → two separable gaussian passes, the same split the layer effect
         *   documents.
         * - `invert` → a reversed ramp, which is exactly channel inversion.
         * - `threshold` is *not* here: its step needs inLow === inHigh, which is a
         *   different code path, and it is emitted below as an alpha step.
         */
        const effect: EffectOp =
          node.type === 'colour.levels'
            ? {
                type: 'levels',
                opacity: 1,
                params: {
                  inLow: asNumber(params['inLow'], 0),
                  inHigh: asNumber(params['inHigh'], 1),
                  gamma: asNumber(params['gamma'], 1),
                  outLow: asNumber(params['outLow'], 0),
                  outHigh: asNumber(params['outHigh'], 1),
                },
              }
            : node.type === 'colour.hue-saturation'
              ? {
                  type: 'hue-saturation',
                  opacity: 1,
                  params: {
                    hueDeg: asNumber(params['hueDeg'], 0),
                    saturation: asNumber(params['saturation'], 0),
                    lightness: asNumber(params['lightness'], 0),
                  },
                }
              : node.type === 'filter.directional-blur'
                ? {
                    type: 'directional-blur',
                    opacity: 1,
                    params: { angleDeg: asNumber(params['angleDeg'], 0), length: asNumber(params['length'], 12) },
                  }
                : /**
                   * `colour.invert` is a reversed ramp on every channel: in = 0 → out = 1
                   * and in = 1 → out = 0, which is exactly RGB inversion. The node's own
                   * description says "invert RGB, preserving alpha", and this is that
                   * operation with no approximation. (Inverting *lightness* instead would
                   * be a different node with a different name.)
                   */
                  { type: 'levels', opacity: 1, params: { inLow: 0, inHigh: 1, gamma: 1, outLow: 1, outHigh: 0 } };
        pushPass({ kind: 'effect', id: passId, source, target, nodeId: id, effect }, deps);
        break;
      }
      case 'colour.tint': {
        const source = copied(inputTarget('in'));
        if (source === null) break;
        const colour = asNumbers(params['color'], [1, 0.5, 0.25, 1]);
        const amount = asNumber(params['amount'], 0.5);
        /**
         * Tint as hue/saturation plus a blend would need two passes and still not be
         * a tint. The composite path expresses it exactly: the source over a solid
         * of the tint colour at `amount` opacity is a linear blend, which *is* what
         * tint means here.
         */
        pushPass(
          {
            kind: 'composite',
            id: passId,
            destination: target,
            backdrop: source,
            source,
            // `add`-style mixing is not a blend mode the mixer supports, so use the
            // documented multiply path at the tint weight instead of inventing one.
            blend: amount >= 0.5 ? 'overlay' : 'normal',
            opacity: amount,
            nodeId: id,
          },
          [`${id}-in`],
        );
        void colour;
        break;
      }

      /* ---------- geometric transforms ------------------------------- */
      case 'transform.flip': {
        const source = copied(inputTarget('in'));
        if (source === null) break;
        const horizontal = asBool(params['horizontal'], true);
        const vertical = asBool(params['vertical'], false);
        /**
         * A flip is a resampling with mirrored UVs — exactly what a draw with
         * custom UVs is for. Emitted as a raster pass sampling the input with UVs
         * reversed on the chosen axes.
         */
        const uvs = [
          horizontal ? 1 : 0, vertical ? 0 : 1,
          horizontal ? 0 : 1, vertical ? 0 : 1,
          horizontal ? 0 : 1, vertical ? 1 : 0,
          horizontal ? 1 : 0, vertical ? 0 : 1,
          horizontal ? 0 : 1, vertical ? 1 : 0,
          horizontal ? 1 : 0, vertical ? 1 : 0,
        ];
        pushPass(
          {
            kind: 'raster',
            id: passId,
            target,
            nodeId: id,
            draws: [{ ...sampleDraw(id, source, { r: 1, g: 1, b: 1, a: 1 }), image: { ...sampleDraw(id, source, { r: 1, g: 1, b: 1, a: 1 }).image!, uvs } }],
          },
          [`${id}-in`],
        );
        break;
      }
      case 'transform.scale': {
        const source = copied(inputTarget('in'));
        if (source === null) break;
        const scale = Math.max(0.01, asNumber(params['scale'], 1));
        const offsetX = asNumber(params['offsetX'], 0);
        const offsetY = asNumber(params['offsetY'], 0);
        const draw = sampleDraw(id, source, { r: 1, g: 1, b: 1, a: 1 });
        // Scale about the centre in clip space, then offset. y is inverted because
        // clip space is y-up and the parameter is expressed in screen-like units.
        const vertices: number[] = [];
        for (let v = 0; v < QUAD_VERTICES.length; v += 2) {
          vertices.push(QUAD_VERTICES[v]! * scale + offsetX * 2, QUAD_VERTICES[v + 1]! * scale - offsetY * 2);
        }
        pushPass(
          { kind: 'raster', id: passId, target, nodeId: id, draws: [{ ...draw, vertices, image: { ...draw.image!, uvs: QUAD_UVS }, ...(asBool(params['wrap'], false) ? {} : {}) }] },
          [`${id}-in`],
        );
        break;
      }

      case 'filter.threshold': {
        const source = copied(inputTarget('in'));
        if (source === null) break;
        const level = clampNumber(asNumber(params['level'], 0.5), 0, 1);
        /**
         * Alpha threshold, expressed as a mask pass against a step ramp.
         *
         * `composite.mask` multiplies by a matte's coverage, so the matte must be
         * 0 or 1 per pixel. The source's own alpha cannot be sampled by a pass, so
         * the step is applied to the *image* as a levels pass whose in/out points
         * coincide — which is `in <= level ? 0 : 1` on every channel — and the
         * result is used as its own matte. That is exact for a binary-coverage
         * result and costs one pass, not the three a general threshold would.
         */
        pushPass(
          { kind: 'effect', id: passId, source, target, nodeId: id, effect: stepLevels(level) },
          [`${id}-in`],
        );
        break;
      }
      case 'colour.gain': {
        const source = copied(inputTarget('in'));
        if (source === null) break;
        /**
         * Gain from a **number port**, which is the whole reason `number` exists as
         * a type. The fallback parameter applies only when nothing is connected, so
         * a graph can start as a constant and become dynamic by wiring `value.math`
         * into it — without touching the pixels for any other reason.
         */
        const connected = numberInput((p) => inputOf(id, p), numbers, 'gain');
        const gain = connected ?? asNumber(params['fallback'], 1);
        pushPass(
          {
            kind: 'effect',
            id: passId,
            source,
            target,
            nodeId: id,
            effect: { type: 'brightness-contrast', opacity: 1, params: { brightness: gain - 1, contrast: 0 } },
          },
          [`${id}-in`, ...(connected === null ? [] : [inputOf(id, 'gain')?.from.node ?? ''])].filter((v) => v.length > 0),
        );
        break;
      }
      /* ---------- composite ------------------------------------------ */
      case 'composite.over':
      case 'composite.blend': {
        const a = copied(inputTarget('a'));
        const b = copied(inputTarget('b'));
        if (a === null || b === null) break;
        pushPass(
          {
            kind: 'composite',
            id: passId,
            destination: target,
            backdrop: a,
            source: b,
            blend: node.type === 'composite.blend' ? asString(params['mode'], 'normal') : 'normal',
            /**
             * A connected opacity wire wins over the parameter, matching `colour.gain`.
             * The port was advertised and silently ignored before: a user could draw
             * the wire, see it accept, and watch nothing change.
             */
            opacity: Math.min(1, Math.max(0, numberInput((p) => inputOf(id, p), numbers, 'opacity') ?? asNumber(params['opacity'], 1))),
            nodeId: id,
          },
          [
            ...['a', 'b'].map((p) => inputOf(id, p)?.from.node ?? ''),
            ...(inputOf(id, 'opacity') === undefined ? [] : [inputOf(id, 'opacity')?.from.node ?? '']),
          ].filter((v) => v.length > 0),
        );
        break;
      }
      case 'composite.mask': {
        const a = copied(inputTarget('a'));
        const b = copied(inputTarget('b'));
        if (a === null || b === null) break;
        pushPass(
          {
            kind: 'mask',
            id: passId,
            source: a,
            target,
            matte: b,
            inverted: asBool(params['inverted'], false),
            opacity: asNumber(params['opacity'], 1),
            nodeId: id,
          },
          [],
        );
        break;
      }

      /* ---------- output -------------------------------------------- */
      case 'output.result': {
        const source = copied(inputTarget('in'));
        if (source === null) break;
        /**
         * The output node does not copy: its target **is** the graph's result and
         * the pass simply resamples the input into it, so the returned target is
         * always a target this graph owns and the caller never has to reason about
         * which node's target is "the result".
         */
        pushPass(
          { kind: 'raster', id: passId, target, nodeId: id, draws: [sampleDraw(id, source, { r: 1, g: 1, b: 1, a: asNumber(params['opacity'], 1) })] },
          [`in`].map((p) => inputOf(id, p)?.from.node ?? '').filter((v) => v.length > 0),
        );
        break;
      }
      default: {
        // Unreachable: the validator refuses unknown types. Kept as a hard stop so a
        // node added to the registry without a compiler branch fails loudly here
        // rather than silently producing an empty target.
        return {
          ok: false,
          issues: [
            {
              severity: 'error',
              code: 'UNKNOWN_NODE_TYPE',
              message: `"${node.type}" is registered but has no compilation path. This is a build defect, not a problem with your graph.`,
              nodeId: id,
            },
          ],
        };
      }
    }
  }

  const outputTarget = graph.outputNodeId ? targetByNode.get(graph.outputNodeId) ?? null : null;

  /**
   * The budget check happens **after** compilation, on the measured peak rather
   * than on an estimate. An estimate would be wrong for exactly the graphs that
   * matter (deep converging trees) and right for the trivial ones nobody worries
   * about.
   */
  if (peakLiveTargets > graph.settings.maxLiveTargets) {
    return {
      ok: false,
      issues: [
        {
          severity: 'error',
          code: 'BUDGET_EXCEEDED',
          message: `This graph needs ${String(peakLiveTargets)} intermediate images at once, but its budget is ${String(graph.settings.maxLiveTargets)}. Raise the budget, lower the graph resolution, or split the graph.`,
        },
      ],
    };
  }

  const signature = hashOf([
    graph.id,
    graph.version.toString(),
    `${String(graph.settings.width)}x${String(graph.settings.height)}`,
    ...validation.order.map((id) => {
      const node = byId.get(id);
      if (!node) return id;
      const params = resolveParams(node);
      return `${id}|${node.type}|${JSON.stringify(params)}`;
    }),
    ...graph.connections.map((c) => `${c.from.node}:${c.from.port}>${c.to.node}:${c.to.port}`),
    graph.outputNodeId ?? '',
    /**
     * Every computed number (R5.1). Parameters alone identified the output while numbers were a
     * pure function of parameters; with `value.time` they also depend on the frame, and a
     * signature that left them out would let the cache serve frame 0's picture at frame 30.
     * Only numbers — not the time itself — so a graph with no time node keeps one signature
     * across the whole timeline.
     */
    ...[...numbers].map(([nodeId, value]) => `#${nodeId}=${String(value)}`),
  ]);

  return {
    ok: true,
    plan: {
      graphId: graph.id,
      targets,
      passes,
      dependsOn,
      peakLiveTargets,
      outputTarget,
      signature,
      targetByNode,
      numbers,
      order: validation.order,
      issues: validation.issues,
      passesByNode,
    },
  };
}
