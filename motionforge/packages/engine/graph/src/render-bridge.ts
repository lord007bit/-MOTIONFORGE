/**
 * Graph plan → `RenderPlan` passes.
 *
 * ## Why this file is the whole point of Stage 6
 *
 * The graph compiler already emits `GraphPass` objects that are, field for field, the
 * passes the Stage 4 composition compiler emits. What was missing was the last step:
 * turning those into the actual `RenderPass` union the executor consumes, with real
 * plan targets and dependency edges, so a graph could render through the *same*
 * executor as a composition instead of feeding a private one.
 *
 * The mapping is deliberately mechanical and total:
 *
 * | graph pass  | render pass      | note                                        |
 * |-------------|------------------|---------------------------------------------|
 * | `raster`    | `RasterPass`     | identical draws, identical target           |
 * | `effect`    | `EffectPass`     | axis and kernel carried through             |
 * | `composite` | `CompositePass`  | graph output is full-frame, so bounds = all |
 * | `mask`      | `MattePass`      | alpha / alpha-inverted, at opacity 1 (R5.3); |
 * |             |                  | a partial opacity is reported unsupported   |
 *
 * No new `RenderPass` member is introduced. A graph pass that had no existing
 * equivalent would be a compile error here rather than a silent omission, because
 * `assertNever` fails the build.
 *
 * ## Why the output is a *prefix*, not a whole plan
 *
 * A graph produces one image, and an image is not a frame: the frame still has to be
 * cleared, the graph's image composited into a layer's place, and the canvas closed.
 * So `graphPassesFor` returns passes and the *target id that holds the graph's
 * result*; the caller splices them into a plan it already has and composites from
 * that target. Keeping it a prefix means the graph cannot accidentally decide where
 * on the canvas its result lands — that stays the layer's business.
 */

import type { CompositePass, EffectPass, MattePass, PassDiagnostic, RasterPass, RenderPass, RenderPlan, RenderTargetDesc } from '@mf/render';
import type { GraphPass, GraphPlan } from './compile.js';

/** Prefix ids so a graph spliced into a frame plan cannot collide with its passes. */
const prefix = (graphId: string): string => `graph:${graphId}:`;

/**
 * The target id a spliced graph writes its output into.
 *
 * Takes the graph's *own* output target rather than inventing a name: which target
 * holds the result depends on the compiled plan (a chain's last node owns it, and a
 * single-node graph's is its only one). Deriving it from the plan is the only way this
 * cannot disagree with where the passes actually wrote.
 */
export const graphOutputTargetId = (graphId: string, outputTarget: string): string => `${prefix(graphId)}${outputTarget}`;

export interface GraphPasses {
  readonly ok: boolean;
  readonly passes: readonly RenderPass[];
  readonly targets: readonly RenderTargetDesc[];
  /** Target holding the graph's output image, or `null` when the graph did not compile. */
  readonly outputTarget: string | null;
  readonly dependsOn: Readonly<Record<string, readonly string[]>>;
  readonly peakTargets: number;
  /** Stable hash of everything about the graph that affects the rendered result. */
  readonly signature: string;
  readonly diagnostics: readonly PassDiagnostic[];
}

const EMPTY: GraphPasses = Object.freeze({
  ok: false,
  passes: [],
  targets: [],
  outputTarget: null,
  dependsOn: {},
  peakTargets: 0,
  signature: '',
  diagnostics: [],
});

/**
 * The full-frame rect for a graph composite.
 *
 * A graph's targets are all graph-resolution and always aligned, so the source
 * occupies the whole destination. Stating it explicitly — rather than leaving bounds
 * off — keeps the composite arithmetic identical to the composition compiler's rather
 * than relying on a default that might one day change.
 */
const fullFrame = (width: number, height: number): CompositePass['bounds'] => ({ x: 0, y: 0, width, height });

/**
 * One graph pass → one render pass.
 *
 * `idMap` renames the graph's internal ids into the plan's namespace. It is applied to
 * the pass id *and* to every target id it reads or writes, which is what lets two
 * different graphs (or the same graph twice) live in one plan without sharing a
 * surface by accident.
 */
const toRenderPass = (
  pass: GraphPass,
  idMap: (id: string) => string,
  width: number,
  height: number,
): RenderPass => {
  switch (pass.kind) {
    case 'raster':
      return {
        kind: 'raster',
        id: idMap(pass.id),
        target: idMap(pass.target),
        draws: pass.draws,
      } satisfies RasterPass;

    case 'effect': {
      const effect: EffectPass = {
        kind: 'effect',
        id: idMap(pass.id),
        source: idMap(pass.source),
        target: idMap(pass.target),
        effect: pass.effect,
        ...(pass.axis === undefined ? {} : { axis: pass.axis }),
      };
      return effect;
    }

    case 'composite': {
      /**
       * `over` and `blend` are the same pass with a different mode; the graph's
       * composite already carries both, so nothing is invented here.
       *
       * Opacity is clamped because the shader assumes [0,1] and a number wire can
       * legitimately be 4 — clamping at the boundary that owns the contract is what
       * keeps the CPU reference and the GPU agreeing for out-of-range input.
       */
      const composite: CompositePass = {
        kind: 'composite',
        id: idMap(pass.id),
        destination: idMap(pass.destination),
        backdrop: idMap(pass.backdrop),
        source: idMap(pass.source),
        blend: pass.blend,
        opacity: Math.min(1, Math.max(0, pass.opacity)),
        bounds: fullFrame(width, height),
        // Graph targets are all aligned to the graph's origin, so the backdrop's
        // content sits at (0,0) relative to the destination.
        backdropOffset: { x: 0, y: 0 },
      };
      return composite;
    }

    case 'mask': {
      /**
       * `composite.mask` multiplies by a **matte image**: `source × alpha(matte)` (or
       * `1 − alpha`), times the node's opacity (`maskPass` in `execute.ts`).
       *
       * R5.3 added the track-matte pass, whose `alpha` / `alpha-inverted` modes are exactly
       * that arithmetic at opacity 1, so a full-opacity image matte now maps onto it. A
       * partial opacity has no field on `MattePass`; it stays unsupported and says so,
       * because emitting a pass that renders the wrong image would look like a document
       * bug rather than a missing feature. (Before R5.3 every image matte threw here.)
       */
      if (Math.min(1, Math.max(0, pass.opacity)) === 1) {
        const matte: MattePass = {
          kind: 'matte',
          id: idMap(pass.id),
          source: idMap(pass.source),
          matte: idMap(pass.matte),
          target: idMap(pass.target),
          mode: pass.inverted ? 'alpha-inverted' : 'alpha',
        };
        return matte;
      }
      throw new UnsupportedGraphPass(
        'mask',
        pass.id,
        'Image-matte nodes below full opacity render in the graph preview but cannot yet be composited into the GPU frame; set the matte node to full opacity or use a layer mask instead.',
      );
    }

    default:
      return assertNever(pass);
  }
};

/**
 * A graph pass with no faithful `RenderPlan` equivalent.
 *
 * Thrown rather than silently dropped: a mask that quietly stops masking is a
 * rendering bug that looks like a document bug, which is the most expensive kind to
 * find.
 */
export class UnsupportedGraphPass extends Error {
  constructor(
    readonly kind: string,
    readonly passId: string,
    readonly detail = `Graph pass "${passId}" (${kind}) has no equivalent in the render plan.`,
  ) {
    super(detail);
    this.name = 'UnsupportedGraphPass';
  }
}

const assertNever = (pass: never): never => {
  throw new Error(`Unhandled graph pass: ${JSON.stringify(pass)}`);
};

/**
 * Compile a graph plan into plan-level passes.
 *
 * `width`/`height` are the frame dimensions the graph will be composited into; the
 * graph's own targets are created at graph resolution, which the plan states so the
 * backend can size its pool without inferring anything.
 */
export function graphPassesFor(plan: GraphPlan, width: number, height: number): GraphPasses {
  if (width <= 0 || height <= 0) {
    return {
      ...EMPTY,
      diagnostics: [
        {
          severity: 'error',
          code: 'INVALID_TARGET_SIZE',
          message: `A graph cannot render into a ${String(width)}×${String(height)} target.`,
        },
      ],
    };
  }

  /**
   * Graph resolution comes from the plan's own targets, not from a settings field:
   * every target a graph allocates is created at graph resolution (see `compile.ts`),
   * so reading it from the first target is exact and cannot drift from what the
   * passes were actually compiled against.
   */
  const graphWidth = plan.targets[0]?.width ?? width;
  const graphHeight = plan.targets[0]?.height ?? height;
  const idMap = (id: string): string => `${prefix(plan.graphId)}${id}`;
  const targets: RenderTargetDesc[] = plan.targets.map((target) => ({
    id: idMap(target.id),
    width: target.width,
    height: target.height,
    format: 'rgba16float',
    clearColor: { r: 0, g: 0, b: 0, a: 0 },
  }));

  /**
   * Node → the plan passes that write it.
   *
   * The graph's `dependsOn` is **node-level** (`{ "levels:1": ["src"] }`: a pass id
   * keyed to the node ids it consumed), while `RenderPlan.dependsOn` is pass-level. A
   * straight rename therefore produced edges pointing at ids no pass had — the plan
   * looked wired and a scheduler that honoured the edges would skip nothing. The
   * translation is: a pass depends on every pass of every node it transitively needs,
   * which is the same ordering expressed at the level the contract speaks.
   */
  const passesByNode = new Map<string, string[]>();
  for (const pass of plan.passes) {
    const list = passesByNode.get(pass.nodeId) ?? [];
    list.push(idMap(pass.id));
    passesByNode.set(pass.nodeId, list);
  }

  const nodeDeps = new Map<string, readonly string[]>();
  for (const pass of plan.passes) {
    const deps = plan.dependsOn[pass.id] ?? [];
    const merged = new Set([...(nodeDeps.get(pass.nodeId) ?? []), ...deps]);
    nodeDeps.set(pass.nodeId, [...merged]);
  }

  /** All node ids reachable upstream of `nodeId`, following the graph's own edges. */
  const upstreamOf = (nodeId: string): Set<string> => {
    const out = new Set<string>();
    const stack = [...(nodeDeps.get(nodeId) ?? [])];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (out.has(id) || id === nodeId) continue;
      out.add(id);
      for (const dep of nodeDeps.get(id) ?? []) stack.push(dep);
    }
    return out;
  };

  const passes: RenderPass[] = [];
  const dependsOn: Record<string, readonly string[]> = {};
  const diagnostics: PassDiagnostic[] = [];

  for (const pass of plan.passes) {
    let rendered: RenderPass;
    try {
      rendered = toRenderPass(pass, idMap, graphWidth, graphHeight);
    } catch (error) {
      if (!(error instanceof UnsupportedGraphPass)) throw error;
      diagnostics.push({
        severity: 'error',
        code: 'UNSUPPORTED_PASS',
        message: error.message,
        passId: pass.id,
        nodeId: pass.nodeId,
      });
      continue;
    }
    passes.push(rendered);
    const needed = upstreamOf(pass.nodeId);
    dependsOn[rendered.id] = [...needed].flatMap((nodeId) => passesByNode.get(nodeId) ?? []);
  }

  /**
   * The graph's output target is renamed like every other target, so the caller
   * composites from an id that belongs to this graph and no other.
   */
  const outputTarget = plan.outputTarget === null ? null : graphOutputTargetId(plan.graphId, plan.outputTarget);

  if (outputTarget === null) {
    diagnostics.push({
      severity: 'error',
      code: 'NO_GRAPH_OUTPUT',
      message: 'The graph compiled to no output image, so there is nothing to composite.',
    });
  }

  /**
   * A plan with an error diagnostic is not usable: returning the passes and letting the
   * caller decide would put the decision in every call site, and one of them would get
   * it wrong.
   */
  const ok = !diagnostics.some((d) => d.severity === 'error');
  return {
    ok,
    passes: ok ? passes : [],
    targets: ok ? targets : [],
    outputTarget: ok ? outputTarget : null,
    dependsOn: ok ? dependsOn : {},
    peakTargets: plan.peakLiveTargets,
    signature: plan.signature,
    diagnostics,
  };
}

/**
 * Splice a graph's passes in front of an existing plan.
 *
 * The composition's own target ids are untouched; the graph's are all prefixed. The
 * result keeps the caller's `sourceSignature` topped up with the graph's, so an edit
 * that only touches the graph still invalidates the plan — the bug that would
 * otherwise exist is a canvas that keeps showing the old graph after every edit.
 */
export function spliceGraph(
  base: Pick<RenderPlan, 'targets' | 'passes' | 'dependsOn' | 'peakTargets' | 'sourceSignature'>,
  graph: GraphPasses,
): Pick<RenderPlan, 'targets' | 'passes' | 'dependsOn' | 'peakTargets' | 'sourceSignature'> {
  return {
    targets: [...graph.targets, ...base.targets],
    passes: [...graph.passes, ...base.passes],
    dependsOn: { ...graph.dependsOn, ...base.dependsOn },
    peakTargets: base.peakTargets + graph.peakTargets,
    // The graph's own signature, not its pass ids: pass ids are stable across an edit
    // that changes a parameter, so building the frame signature from them left the
    // canvas showing the old image after every slider move.
    sourceSignature: `${base.sourceSignature}|graph:${graph.signature}`,
  };
}
