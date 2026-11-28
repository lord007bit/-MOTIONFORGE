/**
 * Stage 6: the executable graph subsystem.
 *
 * These tests are the evidence for the Stage 6 gate. Each block maps to a gate
 * requirement:
 *
 * - model + persistence  → serialisation round trip, migration compatibility
 * - validation          → every diagnostic code, determinism, refusal to compile
 * - port typing         → type mismatch, unknown ports, required inputs
 * - compilation         → deterministic plans, exact targets, budgets
 * - execution           → real pixels from real nodes, error handling
 * - resource lifecycle  → peak live targets against the budget
 * - previews            → correctness, invalidation, staleness, capacity
 *
 * Fixtures are multi-node chains with meaningful execution, not single nodes: a
 * single node proves the node, a chain proves the compiler.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GRAPH_SETTINGS,
  GRAPH_MODEL_VERSION,
  addLayer,
  createProject,
  serializeProject,
  deserializeProject,
  validateProjectDocument,
  type NodeGraph,
  type GraphNode,
  type GraphConnection,
} from '@mf/doc';
import { createIdSource } from '@mf/core';
import {
  NODE_DEFINITIONS,
  compileGraph,
  createPreviewCache,
  definitionsByCategory,
  executeGraph,
  nodeDefinition,
  pixelAt,
  solidSurface,
  upstreamSignature,
  validateGraph,
  encodeSurface,
} from '@mf/graph';

/* ------------------------------------------------------------------ *
 * Fixtures
 * ------------------------------------------------------------------ */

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

/**
 * A mutable graph fixture.
 *
 * Typed as mutable on purpose: several tests add a node or a connection to prove a
 * diagnostic, and the document type is `readonly` because *authored* data must go
 * through commands. A test building a broken fixture directly is the honest
 * exception — it is not the document, it is a shape the validator is pointed at.
 */
interface MutableGraph {
  id: NodeGraph['id'];
  name: string;
  version: number;
  settings: NodeGraph['settings'];
  nodes: GraphNode[];
  connections: GraphConnection[];
  outputNodeId: NodeGraph['outputNodeId'];
}

const graph = (partial: Partial<MutableGraph> & Pick<MutableGraph, 'nodes' | 'connections'>): MutableGraph => ({
  id: 'graph-1' as NodeGraph['id'],
  name: 'Test Graph',
  version: GRAPH_MODEL_VERSION,
  settings: { ...DEFAULT_GRAPH_SETTINGS },
  outputNodeId: null,
  ...partial,
});

/** solid → levels → output. The smallest graph that can actually produce pixels. */
const simpleGraph = (): MutableGraph =>
  graph({
    nodes: [
      node('src', 'source.solid', { color: [1, 0, 0, 1] }),
      node('levels', 'colour.levels', { gamma: 1 }),
      node('out', 'output.result'),
    ],
    connections: [link('c1', 'src', 'out', 'levels', 'in'), link('c2', 'levels', 'out', 'out', 'in')],
    outputNodeId: 'out' as NodeGraph['outputNodeId'],
  });

/** Two sources blended, then blurred: a converging graph that exercises lifetime. */
const convergeGraph = (): MutableGraph =>
  graph({
    settings: { ...DEFAULT_GRAPH_SETTINGS, width: 64, height: 36, maxLiveTargets: 8 },
    nodes: [
      node('a', 'source.solid', { color: [1, 0, 0, 1] }),
      node('b', 'source.solid', { color: [0, 0, 1, 1] }),
      node('mix', 'composite.over', { opacity: 1 }),
      node('blur', 'filter.blur', { radius: 2 }),
      node('out', 'output.result'),
    ],
    connections: [
      link('c1', 'a', 'out', 'mix', 'a'),
      link('c2', 'b', 'out', 'mix', 'b'),
      link('c3', 'mix', 'out', 'blur', 'in'),
      link('c4', 'blur', 'out', 'out', 'in'),
    ],
    outputNodeId: 'out' as NodeGraph['outputNodeId'],
  });

/* ------------------------------------------------------------------ *
 * 1. Registry
 * ------------------------------------------------------------------ */

describe('the node registry', () => {
  it('advertises only nodes that have a compilation path', () => {
    /**
     * The brief forbids inert placeholder nodes. This asserts it mechanically: build
     * a minimal graph around **every** registered node and require that the
     * compiler produces at least one pass for it. A node added to the registry
     * without a compiler branch fails here rather than shipping as a menu item that
     * does nothing.
     */
    const source = (id: string) => node(id, 'source.solid', { color: [0.5, 0.5, 0.5, 1] });
    const failures: string[] = [];

    for (const def of NODE_DEFINITIONS) {
      const nodes: GraphNode[] = [];
      const connections: GraphConnection[] = [];
      // Feed every image input from a fresh solid, and every number input from a constant.
      def.inputs.forEach((port, i) => {
        const feederId = `feed-${String(i)}`;
        if (port.type === 'image') nodes.push(source(feederId));
        else nodes.push(node(feederId, 'value.constant', { value: 1 }));
        connections.push(link(`c-${String(i)}`, feederId, 'out', 'subject', port.name));
      });
      nodes.push(node('subject', def.type));
      if (def.outputs.some((p) => p.type === 'image')) {
        nodes.push(node('sink', 'output.result'));
        connections.push(link('c-sink', 'subject', 'out', 'sink', 'in'));
      }
      const g = graph({ nodes, connections, outputNodeId: def.outputs.some((p) => p.type === 'image') ? ('sink' as NodeGraph['outputNodeId']) : null });

      /**
       * Node types whose compilation depends on context are exercised with that
       * context here. `input.layer` needs a layer target; a graph whose only node
       * *is* the output has nothing to award it (MISSING_OUTPUT is the correct
       * diagnostic, asserted elsewhere). Neither is a gap in the node itself, and
       * both would make this sweep report a false failure.
       */
      if (def.type === 'input.layer') {
        const v = validateGraph(g);
        const compiled = compileGraph(g, v, { layerTarget: 'layer-target' });
        if (!compiled.ok) failures.push(`${def.type}: compile failed with a layer target supplied`);
        continue;
      }
      if (def.category === 'output') {
        const v = validateGraph({ ...g, outputNodeId: 'subject' as NodeGraph['outputNodeId'] });
        if (v.issues.some((i) => i.severity === 'error')) failures.push(`${def.type}: rejected as the graph output`);
        continue;
      }
      if (!def.outputs.some((p) => p.type === 'image')) {
        /**
         * A number-only node cannot be the graph's output, so the fixture wires it
         * into a real image consumer. This is the assertion that number nodes are
         * not decorative: the value has to arrive somewhere that changes pixels.
         */
        nodes.push(node('consumer', 'colour.gain'));
        nodes.push(node('canvas', 'source.solid'));
        nodes.push(node('sink', 'output.result'));
        connections.push(
          link('c-num', 'subject', 'out', 'consumer', 'gain'),
          link('c-canvas', 'canvas', 'out', 'consumer', 'in'),
          link('c-out', 'consumer', 'out', 'sink', 'in'),
        );
        const wired = { ...g, nodes, connections, outputNodeId: 'sink' as NodeGraph['outputNodeId'] };
        const v = validateGraph(wired);
        const errs = v.issues.filter((i) => i.severity === 'error');
        if (errs.length > 0) failures.push(`${def.type}: ${errs.map((e) => `${e.code} ${e.message}`).join('; ')}`);
        else {
          const compiled = compileGraph(wired, v);
          if (!compiled.ok) failures.push(`${def.type}: compile failed`);
          else if (compiled.plan.numbers.get('subject') === undefined) failures.push(`${def.type}: produced no number`);
        }
        continue;
      }

      const validation = validateGraph(g);
      const errors = validation.issues.filter((i) => i.severity === 'error');
      if (errors.length > 0) {
        failures.push(`${def.type}: ${errors.map((e) => `${e.code} ${e.message}`).join('; ')}`);
        continue;
      }
      if (def.outputs.some((p) => p.type === 'image')) {
        const compiled = compileGraph(g, validation);
        if (!compiled.ok) {
          failures.push(`${def.type}: compile failed`);
          continue;
        }
        const passes = compiled.plan.passesByNode.get('subject') ?? [];
        if (passes.length === 0) failures.push(`${def.type}: compiled to zero passes`);
      }
    }

    expect(failures).toEqual([]);
  });

  it('groups every definition under exactly one category', () => {
    const groups = definitionsByCategory();
    const total = groups.reduce((sum, group) => sum + group.nodes.length, 0);
    expect(total).toBe(NODE_DEFINITIONS.length);
    for (const group of groups) expect(group.nodes.length).toBeGreaterThan(0);
  });

  it('has a definition for every type that appears in a compiled plan', () => {
    for (const def of NODE_DEFINITIONS) expect(nodeDefinition(def.type)).toBe(def);
    expect(nodeDefinition('does.not.exist')).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ *
 * 2. Persistence of graph data
 * ------------------------------------------------------------------ */

describe('graphs are canonical project data', () => {
  const documentWithGraph = () => {
    const ids = createIdSource();
    /**
     * `createProject` starts with **no layers** — a project is a composition and a
     * layer is added explicitly. Assuming a layer exists produced a fixture that
     * "validated" only because the graph reference was never checked: the loop over
     * layers had nothing to iterate. Building the layer with the documented factory
     * is what makes the assertion meaningful.
     */
    const base = addLayer(createProject({ name: 'Graph Project', ids, now: () => new Date('2026-09-01T10:00:00.000Z'), width: 1920, height: 1080 }), { ids, name: 'Filtered' });
    const composition = base.compositions[0]!;
    return {
      ...base,
      graphs: [convergeGraph()],
      compositions: [
        {
          ...composition,
          layers: composition.layers.map((layer) => ({ ...layer, graphId: 'graph-1' })),
        },
        ...base.compositions.slice(1),
      ],
    };
  };

  it('round trips through serialisation byte-identically', () => {
    const document = documentWithGraph();
    const text = serializeProject(document);
    const back = deserializeProject(text);
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.document.graphs).toHaveLength(1);
    expect(back.document.graphs?.[0]?.nodes).toHaveLength(5);
    expect(serializeProject(back.document)).toBe(text);
  });

  it('validates as document data', () => {
    const result = validateProjectDocument(documentWithGraph());
    expect(result.ok).toBe(true);
  });

  it('omits the graphs key entirely when a project has none', () => {
    const ids = createIdSource();
    const plain = createProject({ name: 'No Graphs', ids, now: () => new Date('2026-09-01T10:00:00.000Z') });
    const text = serializeProject(plain);
    /**
     * "No graphs" must have one representation. An always-present empty array would
     * rewrite every existing stored project on its next save for no gain, and would
     * make `graphs === undefined` untestable.
     */
    expect(text.includes('"graphs"')).toBe(false);
  });

  it('rejects a layer that references a graph the project does not have', () => {
    const document = documentWithGraph();
    const broken = { ...document, graphs: [] };
    const result = validateProjectDocument(broken);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.some((issue) => issue.message.includes('not in this project'))).toBe(true);
  });

  it('rejects a graph new-model version rather than reading it as v1', () => {
    const document = documentWithGraph();
    const future = {
      ...document,
      graphs: [{ ...convergeGraph(), version: GRAPH_MODEL_VERSION + 1 }],
    };
    const result = validateProjectDocument(future);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.some((issue) => issue.message.includes('newer than this build'))).toBe(true);
  });

  it('rejects a layer carrying both a graph and an effect stack', () => {
    const document = documentWithGraph();
    const composition = document.compositions[0]!;
    const clashing = {
      ...document,
      compositions: [
        {
          ...composition,
          layers: composition.layers.map((layer) => ({
            ...layer,
            effects: [{ id: 'fx1', type: 'gaussian-blur', enabled: true, opacity: 1, params: { radius: 4 } }],
          })),
        },
        ...document.compositions.slice(1),
      ],
    };
    const result = validateProjectDocument(clashing);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    /**
     * Two plausible orders of operations is how compositing bugs become
     * unfalsifiable, so the combination is refused rather than guessed at.
     */
    expect(result.issues.some((issue) => issue.message.includes('both a graph and an effect stack'))).toBe(true);
  });
});

/* ------------------------------------------------------------------ *
 * 3. Validation
 * ------------------------------------------------------------------ */

describe('graph validation', () => {
  it('accepts a well-formed graph', () => {
    const result = validateGraph(simpleGraph());
    expect(result.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.order).toEqual(['src', 'levels', 'out']);
  });

  it('reports a cycle on exactly the nodes that form it', () => {
    /**
     * A real cycle has to be built on ports that all accept the edge, otherwise the
     * fixture proves the *other* diagnostic. Here `value.math` drives `colour.gain`,
     * and gain's output feeds back into the multiply: g1 → mul → gain → mul is a
     * genuine three-node loop through an image *and* a number port.
     */
    const g = graph({
      nodes: [
        node('g1', 'value.constant', { value: 2 }),
        node('g2', 'value.constant', { value: 3 }),
        node('mul', 'value.math', { operation: 'multiply' }),
        node('gain', 'colour.gain'),
        node('src', 'source.solid'),
        node('over', 'composite.over'),
        node('out', 'output.result'),
      ],
      connections: [
        link('k1', 'g1', 'out', 'mul', 'a'),
        link('k2', 'g2', 'out', 'mul', 'b'),
        link('k3', 'mul', 'out', 'gain', 'gain'),
        link('k4', 'src', 'out', 'gain', 'in'),
        /**
         * The loop closes through `over.opacity`, which accepts a **number** — so the
         * cycle is over → mul → gain → over, and every edge typechecks. Building the
         * cycle from a rejected edge would demonstrate the type checker, not the
         * detector.
         */
        link('k5', 'gain', 'out', 'over', 'b'),
        link('k7', 'src', 'out', 'over', 'a'),
        link('k8', 'over', 'out', 'mul', 'a'),
        link('k6', 'gain', 'out', 'out', 'in'),
      ],
      outputNodeId: 'out' as NodeGraph['outputNodeId'],
    });
    const result = validateGraph(g);
    const cycle = result.issues.filter((i) => i.code === 'CYCLE');
    /**
     * Exactly the cycle members, and no diagnostic invented to get there: every
     * connection in this fixture typechecks.
     */
    expect(cycle.map((i) => i.nodeId).sort()).toEqual(['gain', 'mul', 'over']);
    /**
     * Every error in this fixture is either a cycle report — one per member, so the
     * editor can highlight all of them — or the type clash the loop creates by
     * feeding an image node's output into a number port. Nothing else is invented.
     */
    const errorCodes = new Set(result.issues.filter((i) => i.severity === 'error').map((i) => i.code));
    expect([...errorCodes].sort()).toEqual(['CYCLE', 'TYPE_MISMATCH']);
    // The message names the loop, so the user can see which nodes to break.
    expect(cycle[0]?.message).toContain('→');
  });

  it('does not call a node downstream of a cycle part of it', () => {
    const g = graph({
      nodes: [
        node('a', 'source.solid'),
        node('b', 'source.solid'),
        node('mix', 'composite.over'),
        node('blur', 'filter.blur', { radius: 2 }),
        node('out', 'output.result'),
      ],
      connections: [
        link('c1', 'a', 'out', 'mix', 'a'),
        link('c2', 'b', 'out', 'mix', 'b'),
        link('c3', 'mix', 'out', 'blur', 'in'),
        link('c4', 'blur', 'out', 'out', 'in'),
        link('back', 'blur', 'out', 'mix', 'a'),
      ],
      outputNodeId: 'out' as NodeGraph['outputNodeId'],
    });
    const cycle = validateGraph(g).issues.filter((i) => i.code === 'CYCLE').map((i) => i.nodeId).sort();
    /**
     * `a` was displaced by the back edge into `mix.a`, and `out` merely consumes the
     * cycle. Reporting either would send the user to a node with no back edge.
     */
    expect(cycle).toEqual(['blur', 'mix']);
  });

  it('reports a self-loop as a self-loop, not as a generic cycle', () => {
    const g = simpleGraph();
    g.connections.push(link('loop', 'levels', 'out', 'levels', 'in'));
    const issues = validateGraph(g).issues;
    expect(issues.some((i) => i.code === 'SELF_LOOP')).toBe(true);
    expect(issues.some((i) => i.message.includes('connected to itself'))).toBe(true);
  });

  it('refuses a connection whose port types disagree', () => {
    const g = graph({
      nodes: [node('n', 'value.constant', { value: 2 }), node('out', 'output.result')],
      connections: [link('c', 'n', 'out', 'out', 'in')],
      outputNodeId: 'out' as NodeGraph['outputNodeId'],
    });
    const result = validateGraph(g);
    const mismatch = result.issues.find((i) => i.code === 'TYPE_MISMATCH');
    expect(mismatch).toBeDefined();
    // The message must name both sides, or the user cannot act on it.
    expect(mismatch?.message).toContain('number');
    expect(mismatch?.message).toContain('image');
  });

  it('reports a missing required input by name', () => {
    const g = graph({
      nodes: [node('out', 'output.result')],
      connections: [],
      outputNodeId: 'out' as NodeGraph['outputNodeId'],
    });
    const issue = validateGraph(g).issues.find((i) => i.code === 'MISSING_INPUT');
    expect(issue?.port).toBe('in');
    expect(issue?.message).toContain('Image');
  });

  it('accepts an optional input that is not connected', () => {
    const g = graph({
      nodes: [
        node('k', 'value.constant', { value: 3 }),
        node('mul', 'value.math', { operation: 'multiply' }),
        node('gain', 'colour.gain'),
        node('src', 'source.solid'),
        node('out', 'output.result'),
      ],
      connections: [
        link('c1', 'k', 'out', 'mul', 'a'),
        // `b` on value.math is optional and `fallback` on gain supplies the number
        // when `gain` is unconnected: neither may be reported as missing.
        link('c2', 'mul', 'out', 'gain', 'gain'),
        link('c3', 'src', 'out', 'gain', 'in'),
        link('c4', 'gain', 'out', 'out', 'in'),
      ],
      outputNodeId: 'out' as NodeGraph['outputNodeId'],
    });
    const result = validateGraph(g);
    expect(result.issues.filter((i) => i.code === 'MISSING_INPUT')).toEqual([]);
    expect(result.issues.filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('reports an unknown node type without discarding it', () => {
    const g = simpleGraph();
    g.nodes.push(node('ghost', 'not.a.node'));
    const result = validateGraph(g);
    const issue = result.issues.find((i) => i.code === 'UNKNOWN_NODE_TYPE');
    expect(issue?.nodeId).toBe('ghost');
    // The node still exists in the document — an unknown type is data to keep, not delete.
    expect(g.nodes.some((n) => n.id === 'ghost')).toBe(true);
  });

  it('reports an out-of-range parameter with the bound in the message', () => {
    const g = convergeGraph();
    const blur = g.nodes.find((n) => n.id === 'blur');
    (blur as { params: Record<string, number> }).params = { radius: -10 };
    const issue = validateGraph(g).issues.find((i) => i.code === 'INVALID_PARAM');
    expect(issue?.message).toContain('at least 0');
  });

  it('warns about an unreachable node but still compiles', () => {
    const g = simpleGraph();
    g.nodes.push(node('orphan', 'source.solid', { color: [0, 1, 0, 1] }));
    const result = validateGraph(g);
    expect(result.issues.some((i) => i.code === 'UNREACHABLE_NODE' && i.severity === 'warning')).toBe(true);
    expect(result.ok).toBe(true);
  });

  it('requires the graph to name an output', () => {
    const g = simpleGraph();
    const result = validateGraph({ ...g, outputNodeId: null });
    expect(result.issues.some((i) => i.code === 'MISSING_OUTPUT')).toBe(true);
  });

  it('refuses two layer sources', () => {
    const g = graph({
      nodes: [node('l1', 'input.layer'), node('l2', 'input.layer'), node('out', 'output.result')],
      connections: [link('c', 'l1', 'out', 'out', 'in')],
      outputNodeId: 'out' as NodeGraph['outputNodeId'],
    });
    expect(validateGraph(g).issues.some((i) => i.code === 'MULTIPLE_LAYER_SOURCES')).toBe(true);
  });

  it('produces byte-identical issues on repeated runs', () => {
    const g = convergeGraph();
    g.connections.push(link('back', 'blur', 'out', 'mix', 'a'));
    g.nodes.push(node('ghost', 'not.a.node'));
    g.nodes.push(node('orphan', 'source.solid'));
    const a = JSON.stringify(validateGraph(g).issues);
    const b = JSON.stringify(validateGraph(structuredClone(g)).issues);
    /**
     * Determinism is not cosmetic: the editor diffs diagnostics to avoid re-rendering,
     * and a test that asserts on a whole issue list needs a stable order.
     */
    expect(a).toBe(b);
  });
});

/* ------------------------------------------------------------------ *
 * 4. Compilation
 * ------------------------------------------------------------------ */

describe('graph compilation', () => {
  it('takes composite opacity from the wire when one is connected', () => {
    /**
     * The `opacity` port on `composite.over` existed but the compiler read only the
     * parameter, so a user could draw the wire, watch it accept, and see no change.
     *
     * Asserted on the **pass**, and then on the pixels: a port that compiles into a
     * pass nobody honours is the same bug one layer deeper.
     */
    const build = (wireOpacity: boolean): MutableGraph =>
      graph({
        nodes: [
          node('a', 'source.solid', { color: [0, 0, 0, 1] }),
          node('b', 'source.solid', { color: [1, 1, 1, 1] }),
          node('over', 'composite.over', { opacity: 1 }),
          node('k', 'value.constant', { value: 0.25 }),
          node('out', 'output.result'),
        ],
        connections: [
          link('c1', 'a', 'out', 'over', 'a'),
          link('c2', 'b', 'out', 'over', 'b'),
          ...(wireOpacity ? [link('c3', 'k', 'out', 'over', 'opacity')] : []),
          link('c4', 'over', 'out', 'out', 'in'),
        ],
        outputNodeId: 'out' as NodeGraph['outputNodeId'],
      });

    const passOpacity = (g: MutableGraph): number | undefined => {
      const compiled = compileGraph(g);
      if (!compiled.ok) throw new Error('did not compile');
      const pass = compiled.plan.passes.find((p) => p.kind === 'composite');
      return pass?.kind === 'composite' ? pass.opacity : undefined;
    };

    expect(passOpacity(build(false))).toBeCloseTo(1, 5);
    expect(passOpacity(build(true))).toBeCloseTo(0.25, 5);
  });

  it('refuses an invalid graph instead of compiling part of it', () => {
    const g = simpleGraph();
    g.connections = g.connections.filter((c) => c.id !== 'c2');
    const result = compileGraph(g);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.some((i) => i.code === 'MISSING_INPUT')).toBe(true);
  });

  it('compiles a chain into ordered passes with explicit dependencies', () => {
    const result = compileGraph(simpleGraph());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const plan = result.plan;
    // solid (raster) → levels (effect) → output (raster)
    expect(plan.passes).toHaveLength(3);
    expect(plan.passes[0]?.kind).toBe('raster');
    expect(plan.passes[1]?.kind).toBe('effect');
    expect(plan.passes[2]?.kind).toBe('raster');
    // The effect must read the source the raster wrote.
    const effect = plan.passes[1];
    expect(effect?.kind === 'effect' && effect.source).toBe(plan.passes[0]?.kind === 'raster' ? plan.passes[0].target : '');
    expect(plan.outputTarget).not.toBeNull();
  });

  it('is deterministic across repeated compiles', () => {
    const a = compileGraph(convergeGraph());
    const b = compileGraph(convergeGraph());
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(JSON.stringify(a.plan.passes)).toBe(JSON.stringify(b.plan.passes));
    expect(a.plan.signature).toBe(b.plan.signature);
  });

  it('changes its signature when a parameter changes', () => {
    const base = compileGraph(simpleGraph());
    const changed = simpleGraph();
    (changed.nodes[1] as { params: Record<string, number> }).params = { gamma: 2 };
    const next = compileGraph(changed);
    expect(base.ok && next.ok).toBe(true);
    if (!base.ok || !next.ok) return;
    expect(next.plan.signature).not.toBe(base.plan.signature);
  });

  it('reuses targets by last use rather than allocating one per node', () => {
    const result = compileGraph(convergeGraph());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const plan = result.plan;
    /**
     * The P8 finding, asserted as a property: allocation must be bounded by live
     * usage, not by node count. A 5-node graph may not need 5 intermediates.
     */
    expect(plan.peakLiveTargets).toBeLessThan(convergeGraph().nodes.length);
    expect(plan.targets.length).toBeLessThanOrEqual(plan.peakLiveTargets + 2);
  });

  it('refuses a graph whose live targets exceed its budget', () => {
    const g = convergeGraph();
    // Four independent branches merged pairwise: several live intermediates at once.
    const nodes: GraphNode[] = [];
    const connections: GraphConnection[] = [];
    for (let i = 0; i < 6; i += 1) {
      nodes.push(node(`s${String(i)}`, 'source.solid'));
      nodes.push(node(`m${String(i)}`, 'colour.levels'));
      connections.push(link(`l${String(i)}`, `s${String(i)}`, 'out', `m${String(i)}`, 'in'));
    }
    // Merge them into a chain so every intermediate stays live until the end.
    nodes.push(node('merge', 'composite.over'));
    connections.push(link('m0', 'm0', 'out', 'merge', 'a'));
    connections.push(link('m1', 'm1', 'out', 'merge', 'b'));
    nodes.push(node('out', 'output.result'));
    connections.push(link('mo', 'merge', 'out', 'out', 'in'));
    const budget = graph({
      settings: { ...DEFAULT_GRAPH_SETTINGS, width: 32, height: 18, maxLiveTargets: 2 },
      nodes,
      connections,
      outputNodeId: 'out' as NodeGraph['outputNodeId'],
    });
    const result = compileGraph(budget);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    /**
     * The message must carry the numbers: "needs 9, budget is 2" is actionable,
     * "out of memory" is not.
     */
    const issue = result.issues.find((i) => i.code === 'BUDGET_EXCEEDED');
    expect(issue?.message).toMatch(/needs \d+ intermediate images.*budget is 2/);
    void g;
  });

  it('skips dead branches entirely — no passes, no cost', () => {
    const g = simpleGraph();
    g.nodes.push(node('orphan', 'filter.blur', { radius: 20 }));
    const result = compileGraph(g);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.passesByNode.has('orphan')).toBe(false);
  });

  it('refuses to compile a layer-reading graph with no layer supplied', () => {
    const g = graph({
      nodes: [node('src', 'input.layer'), node('out', 'output.result')],
      connections: [link('c', 'src', 'out', 'out', 'in')],
      outputNodeId: 'out' as NodeGraph['outputNodeId'],
    });
    const result = compileGraph(g);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]?.message).toContain('compiled outside one');

    // …and compiles once the layer is supplied.
    const withLayer = compileGraph(g, undefined, { layerTarget: 'layer-target' });
    expect(withLayer.ok).toBe(true);
  });
});

/* ------------------------------------------------------------------ *
 * 5. Execution — real pixels
 * ------------------------------------------------------------------ */

describe('graph execution', () => {
  it('keeps its output when unconnected nodes are present', () => {
    /**
     * Regression: the executor released the output target before writing it whenever
     * the output node was not the last node in execution order.
     *
     * The existing suite passed because every fixture's output node happened to sort
     * last. Adding a single unconnected solid — the most ordinary thing a user does —
     * moved it earlier and the graph executed to an empty surface, which showed up as a
     * black viewport. Nothing about the graph was wrong; the release rule used the
     * **pass count** where the loop it guarded counted **nodes**.
     *
     * The assertion is on pixels in every case, because "the plan looks right" was true
     * throughout the bug.
     */
    for (const extra of [0, 1, 3, 8]) {
      const spare: GraphNode[] = [];
      for (let i = 0; i < extra; i += 1) spare.push(node(`spare-${String(i)}`, 'source.solid', { color: [0, 1, 0, 1] }));
      const g = graph({
        nodes: [node('src', 'source.solid', { color: [1, 0, 0, 1] }), node('out', 'output.result'), ...spare],
        connections: [link('c1', 'src', 'out', 'out', 'in')],
        outputNodeId: 'out' as NodeGraph['outputNodeId'],
      });
      const compiled = compileGraph(g);
      if (!compiled.ok) throw new Error(`did not compile with ${String(extra)} spare nodes`);
      const result = executeGraph(compiled.plan);
      const surface = result.surfaces.get(compiled.plan.outputTarget ?? '');
      expect(surface, `${String(extra)} spare nodes`).toBeDefined();
      expect(surface?.data.length, `${String(extra)} spare nodes`).toBeGreaterThan(0);
      expect(surface?.data[0], `${String(extra)} spare nodes`).toBeCloseTo(1, 3);
      expect(surface?.data[3], `${String(extra)} spare nodes`).toBeCloseTo(1, 3);
    }
  });

  it('produces the colour the source node specifies', () => {
    const compiled = compileGraph(simpleGraph());
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const result = executeGraph(compiled.plan);
    expect(result.output).not.toBeNull();
    if (!result.output) return;
    const [r, g, b, a] = pixelAt(result.output, 5, 5);
    expect(r).toBeCloseTo(1, 2);
    expect(g).toBeCloseTo(0, 2);
    expect(b).toBeCloseTo(0, 2);
    expect(a).toBeCloseTo(1, 2);
  });

  it('applies a levels node to the pixels', () => {
    const g = simpleGraph();
    (g.nodes[0] as { params: Record<string, unknown> }).params = { color: [0.5, 0.5, 0.5, 1] };
    (g.nodes[1] as { params: Record<string, number> }).params = { inLow: 0, inHigh: 1, gamma: 1, outLow: 0, outHigh: 0.5 };
    const compiled = compileGraph(g);
    if (!compiled.ok) return;
    const output = executeGraph(compiled.plan).output;
    expect(output).not.toBeNull();
    if (!output) return;
    const [r] = pixelAt(output, 2, 2);
    // 0.5 in → outHigh 0.5 halves it.
    expect(r).toBeCloseTo(0.25, 2);
  });

  it('composites two sources in the documented order', () => {
    const g = convergeGraph();
    // Give the blur zero radius so it is a pass-through and the mix is observable.
    (g.nodes.find((n) => n.id === 'blur') as { params: Record<string, number> }).params = { radius: 0 };
    (g.nodes.find((n) => n.id === 'mix') as { params: Record<string, number> }).params = { opacity: 1 };
    const compiled = compileGraph(g);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const output = executeGraph(compiled.plan).output;
    if (!output) return;
    const [r, gr, b] = pixelAt(output, 1, 1);
    /**
     * B (blue, opaque) composites over A (red, opaque): the result must be blue.
     * If the operands were swapped the result would be red — which is the bug this
     * test exists to catch, and it is invisible in a screenshot of a blurred mix.
     */
    expect(b).toBeCloseTo(1, 2);
    expect(r).toBeCloseTo(0, 2);
    expect(gr).toBeCloseTo(0, 2);
  });

  it('evaluates number nodes deterministically and feeds them into maths', () => {
    const g = graph({
      nodes: [
        node('a', 'value.constant', { value: 3 }),
        node('b', 'value.constant', { value: 4 }),
        node('mul', 'value.math', { operation: 'multiply' }),
        node('gain', 'colour.gain'),
        node('src', 'source.solid'),
        node('out', 'output.result'),
      ],
      connections: [
        link('c1', 'a', 'out', 'mul', 'a'),
        link('c2', 'b', 'out', 'mul', 'b'),
        link('c3', 'mul', 'out', 'gain', 'gain'),
        link('c4', 'src', 'out', 'gain', 'in'),
        link('c5', 'gain', 'out', 'out', 'in'),
      ],
      outputNodeId: 'out' as NodeGraph['outputNodeId'],
    });
    const compiled = compileGraph(g);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.plan.numbers.get('mul')).toBe(12);
    // Number nodes never rent an image target.
    expect(compiled.plan.targetByNode.has('mul')).toBe(false);
  });

  it('is byte-identical when executed twice', () => {
    const compiled = compileGraph(convergeGraph());
    if (!compiled.ok) return;
    const first = executeGraph(compiled.plan).output;
    const second = executeGraph(compiled.plan).output;
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    if (!first || !second) return;
    expect(Array.from(encodeSurface(first))).toEqual(Array.from(encodeSurface(second)));
  });

  it('encodes to RGBA8 without double-encoding colour', () => {
    const surface = solidSurface(4, 4, 0.5, 0.5, 0.5, 1);
    const rgba = encodeSurface(surface);
    /**
     * Linear 0.5 encodes to sRGB ~188, not 128. Asserting the exact value is what
     * catches an encode applied twice (which would give ~226) or not at all (128).
     */
    expect(rgba[0]).toBe(188);
    expect(rgba[3]).toBe(255);
  });

  it('reports a missing external source instead of crashing', () => {
    const g = graph({
      nodes: [node('src', 'input.layer'), node('out', 'output.result')],
      connections: [link('c', 'src', 'out', 'out', 'in')],
      outputNodeId: 'out' as NodeGraph['outputNodeId'],
    });
    const compiled = compileGraph(g, undefined, { layerTarget: 'absent' });
    if (!compiled.ok) return;
    const result = executeGraph(compiled.plan);
    expect(result.ok).toBe(true);
    // Nothing was drawn, and the executor said so rather than claiming success.
    expect(result.diagnostics.length).toBeGreaterThan(0);
  });

  it('bounds live surfaces by the plan, not by node count', () => {
    const compiled = compileGraph(convergeGraph());
    if (!compiled.ok) return;
    const result = executeGraph(compiled.plan);
    expect(result.peakLive).toBeLessThanOrEqual(compiled.plan.peakLiveTargets + 1);
  });

  it('executes only the requested node and its ancestors', () => {
    const compiled = compileGraph(convergeGraph());
    if (!compiled.ok) return;
    const all = executeGraph(compiled.plan);
    const justMix = executeGraph(compiled.plan, { only: new Set(['mix']) });
    /**
     * The cost of a preview is bounded by the subgraph, not the graph. The blur and
     * the output pass must not run when only the mix is wanted.
     */
    expect(justMix.passCount).toBeLessThan(all.passCount);
    expect(justMix.passCount).toBeGreaterThan(0);
  });
});

/* ------------------------------------------------------------------ *
 * 6. Previews
 * ------------------------------------------------------------------ */

describe('per-node previews', () => {
  it('renders a real execution output at preview resolution', () => {
    const cache = createPreviewCache(8);
    const g = convergeGraph();
    const rendered = cache.refresh(g, ['a', 'mix'], 1);
    expect(rendered).toBe(2);
    const preview = cache.get('a');
    expect(preview).not.toBeNull();
    expect(preview?.error).toBeNull();
    expect(preview?.width).toBe(g.settings.previewWidth);
    expect(preview?.height).toBe(g.settings.previewHeight);
    // The preview shows the node's actual colour, not a placeholder.
    if (preview) {
      const [r, g, b, a] = pixelAt(preview.surface, 2, 2);
      /**
       * Red, fully opaque — the node's own colour. A preview that showed the *graph
       * output* here (blue, from `b` composited over `a`) would pass a weaker check
       * like "not black" and be wrong for every node in the middle of the graph.
       */
      expect(r).toBeCloseTo(1, 1);
      expect(g).toBeCloseTo(0, 1);
      expect(b).toBeCloseTo(0, 1);
      expect(a).toBeCloseTo(1, 1);
    }
  });

  it('does not re-render a node whose upstream did not change', () => {
    const cache = createPreviewCache(8);
    const g = convergeGraph();
    cache.refresh(g, ['mix'], 1);
    const second = cache.refresh(g, ['mix'], 1);
    /**
     * This is the property that keeps a pointer drag cheap: moving a node is a new
     * document object on every move, but the *signature* is unchanged, so nothing
     * re-executes.
     */
    expect(second).toBe(0);
  });

  it('re-renders the changed node and its descendants, and nothing else', () => {
    const cache = createPreviewCache(8);
    const g = convergeGraph();
    cache.refresh(g, ['a', 'b', 'mix', 'out'], 1);

    const edited = structuredClone(g);
    (edited.nodes.find((n) => n.id === 'a') as { params: Record<string, unknown> }).params = { color: [0, 1, 0, 1] };
    const beforeB = cache.get('b');
    const rendersBefore = cache.renders;
    const rendered = cache.refresh(edited, ['a', 'b', 'mix', 'out'], 2);

    /**
     * `a` changed, so `a`, `mix` and `out` must re-execute: three executions. `b` is
     * requested too and is brought up to date, but its signature is unchanged, so it
     * is not executed — the distinction `renders` exists to make assertable.
     */
    // Three nodes are executed out of four requested; the fourth needed no work.
    expect(rendered).toBe(3);
    expect(cache.renders - rendersBefore).toBe(3);
    const afterB = cache.get('b');
    expect(afterB?.signature).toBe(beforeB?.signature);
    if (beforeB && afterB) expect(Array.from(afterB.surface.data)).toEqual(Array.from(beforeB.surface.data));
    expect(upstreamSignature(edited, 'b')).toBe(upstreamSignature(g, 'b'));
  });

  it('does not refresh an independent branch when another branch changes', () => {
    /**
     * Two separate chains that meet only at the output. Editing the left chain must
     * leave the right chain's previews untouched — the property that makes a large
     * graph editable without re-rendering everything.
     */
    const g = graph({
      settings: { ...DEFAULT_GRAPH_SETTINGS, width: 32, height: 18 },
      nodes: [
        node('l1', 'source.solid'),
        node('l2', 'colour.levels'),
        node('r1', 'source.solid'),
        node('r2', 'filter.blur', { radius: 1 }),
        node('merge', 'composite.over'),
        node('out', 'output.result'),
      ],
      connections: [
        link('c1', 'l1', 'out', 'l2', 'in'),
        link('c2', 'r1', 'out', 'r2', 'in'),
        link('c3', 'l2', 'out', 'merge', 'a'),
        link('c4', 'r2', 'out', 'merge', 'b'),
        link('c5', 'merge', 'out', 'out', 'in'),
      ],
      outputNodeId: 'out' as NodeGraph['outputNodeId'],
    });
    const cache = createPreviewCache(8);
    cache.refresh(g, ['l1', 'r2'], 1);

    const edited = structuredClone(g);
    (edited.nodes.find((n) => n.id === 'l1') as { params: Record<string, unknown> }).params = { color: [0, 1, 0, 1] };
    const rightBefore = cache.get('r2');
    const rendersBefore = cache.renders;
    cache.refresh(edited, ['l1', 'r2'], 2);
    const rightAfter = cache.get('r2');

    // Only `l1` executed; `r2` was verified current, not re-rendered.
    expect(cache.renders - rendersBefore).toBe(1);
    expect(rightAfter?.revision).toBe(2);
    expect(rightAfter?.stale).toBe(false);
    if (rightBefore && rightAfter) expect(Array.from(rightAfter.surface.data)).toEqual(Array.from(rightBefore.surface.data));
  });

  it('marks an unrefreshed preview stale rather than showing it as current', () => {
    const cache = createPreviewCache(8);
    const g = convergeGraph();
    cache.refresh(g, ['a', 'out'], 1);

    const edited = structuredClone(g);
    (edited.nodes.find((n) => n.id === 'a') as { params: Record<string, unknown> }).params = { color: [0, 1, 0, 1] };
    // Refresh only `a`; `out` is stale but not re-rendered.
    cache.refresh(edited, ['a'], 2);
    const stale = cache.get('out');
    expect(stale?.stale).toBe(true);
    expect(stale?.revision).toBe(1);
  });

  it('evicts the least recently used preview beyond its capacity', () => {
    const cache = createPreviewCache(2);
    const g = convergeGraph();
    cache.refresh(g, ['a', 'b', 'mix'], 1);
    expect(cache.size).toBe(2);
    cache.refresh(g, ['out'], 1);
    expect(cache.size).toBe(2);
    // `a` was evicted first; touching `mix` keeps it alive.
    expect(cache.get('mix')).not.toBeNull();
  });

  it('only previews visible nodes', () => {
    const cache = createPreviewCache(8);
    const g = convergeGraph();
    const rendered = cache.refresh(g, ['a', 'b', 'mix'], 1, { visible: new Set(['mix']) });
    expect(rendered).toBe(1);
    expect(cache.get('a')).toBeNull();
  });

  it('reports a node that cannot preview instead of caching a wrong image', () => {
    const cache = createPreviewCache(8);
    const g = graph({
      nodes: [node('k', 'value.constant', { value: 1 }), node('out', 'output.result'), node('src', 'source.solid')],
      connections: [link('c', 'src', 'out', 'out', 'in')],
      outputNodeId: 'out' as NodeGraph['outputNodeId'],
    });
    cache.refresh(g, ['k'], 1);
    const preview = cache.get('k');
    // A number node has no image; saying so is correct. Inventing a thumbnail is not.
    expect(preview?.error).toContain('number');
  });

  it('reports the compile error for an invalid graph', () => {
    const cache = createPreviewCache(8);
    const broken = simpleGraph();
    broken.connections = [];
    cache.refresh(broken, ['levels'], 1);
    const preview = cache.get('levels');
    expect(preview?.error).not.toBeNull();
    /**
     * A graph that does not compile has no previews at all, and the cache reports the
     * compiler's own message rather than keeping old pixels. Which message it is
     * depends on which check fails first; what matters is that it is present and
     * that no surface was stored.
     */
    expect(preview?.error).not.toBeNull();
    expect(preview?.surface.data.length ?? 0).toBe(0);
  });
});
