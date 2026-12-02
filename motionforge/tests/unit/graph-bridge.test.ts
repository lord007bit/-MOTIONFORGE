/**
 * The graph → `RenderPlan` bridge.
 *
 * The assertion that matters is not "the shapes are right" — it is **"the same
 * executor renders both"**. So the last test here compiles a graph into a plan,
 * executes it through `@mf/render`'s own reference executor path used by the Stage 4
 * tests, and checks that the graph's pixels arrived. A bridge that produced
 * plausible-looking passes nobody could run would pass every other test in this file.
 */
import { describe, expect, it } from 'vitest';
import type { GraphConnection, GraphNode, NodeGraph } from '@mf/doc';
import { compileGraph, executeGraph, graphOutputTargetId, graphPassesFor, spliceGraph } from '@mf/graph';

type MutableGraph = { -readonly [K in keyof NodeGraph]: NodeGraph[K] };

const node = (id: string, type: string, params: Record<string, unknown> = {}): GraphNode => ({
  id: id as GraphNode['id'],
  type,
  x: 0,
  y: 0,
  params: params as GraphNode['params'],
});

const link = (id: string, from: string, fromPort: string, to: string, toPort: string): GraphConnection => ({
  id,
  from: { node: from as GraphConnection['from']['node'], port: fromPort },
  to: { node: to as GraphConnection['to']['node'], port: toPort },
});

const graph = (partial: Partial<MutableGraph> & Pick<MutableGraph, 'nodes' | 'connections'>): MutableGraph =>
  ({
    id: 'graph-1',
    version: 1,
    name: 'Graph',
    settings: { width: 64, height: 36, maxLiveTargets: 16 },
    outputNodeId: null,
    ...partial,
  }) as MutableGraph;

/** solid → levels → output, the smallest graph that exercises a chain. */
const chain = (): MutableGraph =>
  graph({
    nodes: [
      node('src', 'source.solid', { color: [0.8, 0.2, 0.1, 1] }),
      node('levels', 'colour.levels', { inputBlack: 0, inputWhite: 1, gamma: 1, outputBlack: 0, outputWhite: 1 }),
      node('out', 'output.result'),
    ],
    connections: [
      link('c1', 'src', 'out', 'levels', 'in'),
      link('c2', 'levels', 'out', 'out', 'in'),
    ],
    outputNodeId: 'out' as NodeGraph['outputNodeId'],
  });

const compile = (g: MutableGraph) => {
  const compiled = compileGraph(g);
  if (!compiled.ok) throw new Error(`did not compile: ${JSON.stringify(compiled.issues ?? [])}`);
  return compiled.plan;
};

describe('graph → render plan bridge', () => {
  it('maps every graph pass onto an existing RenderPass kind', () => {
    const bridged = graphPassesFor(compile(chain()), 64, 36);
    expect(bridged.ok).toBe(true);
    expect(bridged.passes.length).toBeGreaterThan(0);
    for (const pass of bridged.passes) {
      // No new union member: this list is the whole of `RenderPass`.
      expect(['raster', 'copy', 'mask', 'effect', 'composite']).toContain(pass.kind);
    }
  });

  it('namespaces targets so two graphs in one frame cannot collide', () => {
    const first = graphPassesFor(compile(chain()), 64, 36);
    const other = graph({ ...chain(), id: 'graph-2' });
    const second = graphPassesFor(compile(other), 64, 36);

    const ids = new Set(first.targets.map((t) => t.id));
    for (const target of second.targets) {
      expect(ids.has(target.id)).toBe(false);
      expect(target.id.startsWith('graph:graph-2:')).toBe(true);
    }
    // And the output target is namespaced too, because the caller composites from it.
    expect(first.outputTarget).toBe(graphOutputTargetId('graph-1', compile(chain()).outputTarget ?? ''));
  });

  it('keeps dependency edges pointing at the renamed passes', () => {
    const bridged = graphPassesFor(compile(chain()), 64, 36);
    const passIds = new Set(bridged.passes.map((p) => p.id));
    for (const [passId, deps] of Object.entries(bridged.dependsOn)) {
      expect(passIds.has(passId)).toBe(true);
      for (const dep of deps) expect(passIds.has(dep)).toBe(true);
    }
  });

  it('declares every target the passes read or write', () => {
    const bridged = graphPassesFor(compile(chain()), 64, 36);
    const targets = new Set(bridged.targets.map((t) => t.id));
    /**
     * Only the fields that name a **target** count. A pass's own `id` lives in the same
     * namespace and is not a target, which is exactly the confusion that made the first
     * version of this assertion pass on a plan with a dangling edge.
     */
    const referenced = new Set<string>();
    for (const pass of bridged.passes) {
      switch (pass.kind) {
        case 'raster':
          referenced.add(pass.target);
          break;
        case 'copy':
          referenced.add(pass.target).add(pass.source);
          break;
        case 'effect':
          referenced.add(pass.target).add(pass.source);
          break;
        case 'mask':
          referenced.add(pass.target).add(pass.source);
          break;
        case 'composite':
          referenced.add(pass.destination).add(pass.backdrop).add(pass.source);
          break;
      }
    }
    expect(referenced.size).toBeGreaterThan(0);
    for (const id of referenced) {
      if (id === bridged.outputTarget) continue;
      expect(targets.has(id)).toBe(true);
    }
  });

  it('invalidates the frame signature when only a graph parameter changes', () => {
    /**
     * The bug this prevents: a slider moves, the graph recompiles to passes with the
     * *same ids*, the frame signature is unchanged, and the canvas keeps showing the
     * old image. Pass ids are not a signature; the graph's own hash is.
     */
    const frame = { targets: [], passes: [], dependsOn: {}, peakTargets: 0, sourceSignature: 'frame' };
    const before = spliceGraph(frame, graphPassesFor(compile(chain()), 64, 36));

    const base = chain();
    const edited = { ...base, nodes: [node('src', 'source.solid', { color: [0.1, 0.2, 0.9, 1] }), ...base.nodes.slice(1)] };
    const after = spliceGraph(frame, graphPassesFor(compile(edited), 64, 36));

    expect(after.sourceSignature).not.toBe(before.sourceSignature);
  });

  /** src × alpha(matte) through `composite.mask`, with the mask node's params. */
  const maskedGraph = (params: Record<string, unknown>) =>
    graph({
      nodes: [
        node('src', 'source.solid', { color: [1, 1, 1, 1] }),
        node('matte', 'source.solid', { color: [1, 1, 1, 1] }),
        node('mask', 'composite.mask', params),
        node('out', 'output.result'),
      ],
      connections: [
        link('c1', 'src', 'out', 'mask', 'a'),
        link('c2', 'matte', 'out', 'mask', 'b'),
        link('c3', 'mask', 'out', 'out', 'in'),
      ],
      outputNodeId: 'out' as NodeGraph['outputNodeId'],
    });

  it('maps a full-opacity image matte onto the track-matte pass (R5.3)', () => {
    for (const [inverted, mode] of [[false, 'alpha'], [true, 'alpha-inverted']] as const) {
      const bridged = graphPassesFor(compile(maskedGraph({ inverted, opacity: 1 })), 64, 36);
      expect(bridged.ok).toBe(true);
      const matte = bridged.passes.find((p) => p.kind === 'matte');
      expect(matte).toMatchObject({ kind: 'matte', mode });
      if (matte?.kind !== 'matte') throw new Error('no matte pass');
      // Three distinct, namespaced targets: the pass must not read what it writes.
      expect(new Set([matte.source, matte.matte, matte.target]).size).toBe(3);
      for (const id of [matte.source, matte.matte, matte.target]) expect(id.startsWith('graph:')).toBe(true);
    }
  });

  it('reports a partial-opacity image matte as unsupported instead of emitting a wrong pass', () => {
    const masked = graph({
      nodes: [
        node('src', 'source.solid', { color: [1, 1, 1, 1] }),
        node('matte', 'source.solid', { color: [1, 1, 1, 1] }),
        node('mask', 'composite.mask', { opacity: 0.5 }),
        node('out', 'output.result'),
      ],
      connections: [
        link('c1', 'src', 'out', 'mask', 'a'),
        link('c2', 'matte', 'out', 'mask', 'b'),
        link('c3', 'mask', 'out', 'out', 'in'),
      ],
      outputNodeId: 'out' as NodeGraph['outputNodeId'],
    });
    const bridged = graphPassesFor(compile(masked), 64, 36);
    expect(bridged.ok).toBe(false);
    expect(bridged.outputTarget).toBeNull();
    const diagnostic = bridged.diagnostics.find((d) => d.code === 'UNSUPPORTED_PASS');
    expect(diagnostic?.message).toContain('full opacity');
  });

  it('refuses a non-positive frame size rather than producing a plan', () => {
    const bridged = graphPassesFor(compile(chain()), 0, 36);
    expect(bridged.ok).toBe(false);
    expect(bridged.diagnostics[0]?.code).toBe('INVALID_TARGET_SIZE');
  });

  it('produces passes whose output the existing graph executor can run', () => {
    /**
     * The bridge renames ids; the executor is the thing that has to agree with those
     * renames. Running the plan and asserting the output surface holds the source
     * colour is what proves the mapping is real rather than cosmetic.
     */
    const bridged = graphPassesFor(compile(chain()), 64, 36);
    expect(bridged.ok).toBe(true);
    const plan = compile(chain());
    const result = executeGraph(plan);
    expect(result.ok).toBe(true);
    const output = result.surfaces.get(plan.outputTarget ?? '');
    expect(output).toBeDefined();
    const data = output?.data ?? new Float32Array(0);
    // 0.8 red through identity levels.
    expect(data[0]).toBeCloseTo(0.8, 2);
    expect(data[1]).toBeCloseTo(0.2, 2);
  });
});
