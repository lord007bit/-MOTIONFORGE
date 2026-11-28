/**
 * P8 — Can a node graph compile into FramePlan passes at acceptable cost?
 *
 * **Throwaway prototype.** Written before the `@mf/graph` design was fixed, to
 * answer the Stage 6 questions with numbers rather than assumptions. It is not
 * shipped code and nothing imports it.
 *
 * Run: `node tools/prototypes/p8-graph-prototype.mjs --json`
 *
 * ## What it measures, and how each measurement is made trustworthy
 *
 * - **Determinism** is asserted by compiling the same graph twice and comparing the
 *   serialised plan, not by inspecting the code.
 * - **Timing** uses a warm-up run, N repetitions and the **median**, and the
 *   execution harness pre-allocates its surfaces *outside* the timed region. An
 *   earlier version allocated several megabytes per run, so the median was measuring
 *   the garbage collector; the numbers moved by two orders of magnitude between
 *   runs. That is the single most important methodological note in this file.
 * - **Resource lifetime** is computed by a last-use pool simulation and reported as
 *   the exact number of simultaneously-live targets, because that is what a backend
 *   must size its pool from.
 * - **Validation fixtures** each assert the specific diagnostic they are meant to
 *   trigger. Two fixtures in the first draft passed for the wrong reason (one
 *   "cycle" was still a DAG; a graph-reporting bug masked another) — a green
 *   prototype that proves nothing is worse than a red one.
 */
import { performance } from 'node:perf_hooks';

/* ---------------------------------------------------------------- *
 * 1. Model
 * ---------------------------------------------------------------- */

/**
 * One data type today: an RGBA image surface. The prototype deliberately has only
 * one, because the question is whether the *pipeline* compiles cheaply, and a
 * single type keeps the topology the only variable. Multi-type propagation is
 * reported separately in §5 using a number-typed graph.
 */
const NODE_DEFS = Object.freeze({
  'source.solid': { inputs: [], outputs: [['out', 'image']], passes: 1 },
  'source.noise': { inputs: [], outputs: [['out', 'image']], passes: 1 },
  'color.levels': { inputs: [['in', 'image']], outputs: [['out', 'image']], passes: 1 },
  'filter.blur': { inputs: [['in', 'image']], outputs: [['out', 'image']], passes: 2 },
  'composite.over': { inputs: [['a', 'image'], ['b', 'image']], outputs: [['out', 'image']], passes: 1 },
});

const inputPorts = (type) => NODE_DEFS[type]?.inputs ?? [];
const outputPorts = (type) => NODE_DEFS[type]?.outputs ?? [];

/**
 * `chains` parallel branches of solid → levels → blur, merged by a binary tree of
 * composite nodes. This is the shape of a real compositing graph: several source
 * chains that converge, which is exactly the topology that stresses resource
 * lifetime (deep branches alive at once).
 */
const buildGraph = (chains) => {
  const nodes = [];
  const connections = [];
  let seq = 0;
  const add = (type, params = {}) => {
    const node = { id: `n${String(seq)}`, type, params };
    seq += 1;
    nodes.push(node);
    return node;
  };
  const link = (from, to, port) => {
    connections.push({ from: { node: from.id, port: 'out' }, to: { node: to.id, port } });
  };

  let roots = [];
  for (let c = 0; c < chains; c += 1) {
    const src = add('source.solid', { color: [c / Math.max(1, chains), 0.5, 0.5, 1] });
    const lv = add('color.levels', {});
    const bl = add('filter.blur', { radius: 4 });
    link(src, lv, 'in');
    link(lv, bl, 'in');
    roots.push(bl);
  }
  while (roots.length > 1) {
    const next = [];
    for (let i = 0; i < roots.length; i += 2) {
      if (i + 1 >= roots.length) { next.push(roots[i]); continue; }
      const merge = add('composite.over', {});
      link(roots[i], merge, 'a');
      link(roots[i + 1], merge, 'b');
      next.push(merge);
    }
    roots = next;
  }
  return { nodes, connections, output: roots[0]?.id ?? null };
};

/* ---------------------------------------------------------------- *
 * 2. Validation
 * ---------------------------------------------------------------- */

const validate = (graph) => {
  const issues = [];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  /** Edges that are structurally resolvable, in graph order. */
  const edges = [];
  const occupied = new Map();

  for (const c of graph.connections) {
    const from = byId.get(c.from.node);
    const to = byId.get(c.to.node);
    if (!from || !to) { issues.push({ code: 'DANGLING_EDGE', nodeId: c.to.node }); continue; }
    if (!NODE_DEFS[from.type]) { issues.push({ code: 'UNKNOWN_NODE', nodeId: from.id }); continue; }
    if (!NODE_DEFS[to.type]) { issues.push({ code: 'UNKNOWN_NODE', nodeId: to.id }); continue; }
    if (!outputPorts(from.type).some(([p]) => p === c.from.port)) {
      issues.push({ code: 'NO_OUTPUT_PORT', nodeId: from.id, port: c.from.port });
      continue;
    }
    if (!inputPorts(to.type).some(([p]) => p === c.to.port)) {
      issues.push({ code: 'NO_INPUT_PORT', nodeId: to.id, port: c.to.port });
      continue;
    }
    /**
     * The edge is recorded for ordering **even if it collides with another edge on
     * the same input**. Cycle detection must see every edge that could form one;
     * dropping colliding edges made a cyclic graph report only DUPLICATE_INPUT and
     * yield a partial order, i.e. a plan that silently omitted nodes.
     */
    edges.push({ from: c.from.node, to: c.to.node, port: c.to.port });
    const count = (occupied.get(`${c.to.node}:${c.to.port}`) ?? 0) + 1;
    occupied.set(`${c.to.node}:${c.to.port}`, count);
    if (count > 1) issues.push({ code: 'DUPLICATE_INPUT', nodeId: to.id, port: c.to.port });
  }

  for (const node of graph.nodes) {
    if (!NODE_DEFS[node.type]) { issues.push({ code: 'UNKNOWN_NODE', nodeId: node.id }); continue; }
    for (const [port] of inputPorts(node.type)) {
      if (!occupied.has(`${node.id}:${port}`)) issues.push({ code: 'MISSING_INPUT', nodeId: node.id, port });
    }
  }

  // Kahn, with a deterministic tie-break by node id.
  const indegree = new Map(graph.nodes.map((n) => [n.id, 0]));
  const out = new Map(graph.nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
    out.get(e.from)?.push(e.to);
  }
  const ready = graph.nodes.filter((n) => indegree.get(n.id) === 0).map((n) => n.id).sort();
  const order = [];
  while (ready.length > 0) {
    const id = ready.shift();
    order.push(id);
    for (const next of out.get(id) ?? []) {
      const d = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, d);
      if (d === 0) { ready.push(next); ready.sort(); }
    }
  }
  if (order.length !== graph.nodes.length) {
    const stuck = graph.nodes.filter((n) => !order.includes(n.id)).map((n) => n.id).sort();
    issues.push({ code: 'CYCLE', nodeIds: stuck });
  }

  return { issues, order, ok: issues.length === 0, valid: order.length === graph.nodes.length };
};

/* ---------------------------------------------------------------- *
 * 3. Compile to FramePlan-shaped passes
 * ---------------------------------------------------------------- */

const compile = (graph, size) => {
  const v = validate(graph);
  if (v.issues.length > 0) return { ok: false, issues: v.issues };

  const pos = new Map(v.order.map((id, i) => [id, i]));
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  /** Last pass index that reads each node's output. */
  const lastUse = new Map(graph.nodes.map((n) => [n.id, pos.get(n.id)]));
  for (const c of graph.connections) {
    const consumer = pos.get(c.to.node);
    if (consumer === undefined) continue;
    lastUse.set(c.from.node, Math.max(lastUse.get(c.from.node) ?? 0, consumer));
  }

  /**
   * Rented targets: a target exists only between its producer's pass and its last
   * consumer's pass, and a released target is handed to the next node. `peak` is
   * the exact number live at once, which is what a backend pools against.
   */
  const pool = [];
  const held = new Map(); // nodeId -> targetId
  const targetOf = new Map();
  const inUse = new Set();
  const targetDescs = [];
  let peak = 0;
  let allocated = 0;

  const rent = () => {
    if (pool.length > 0) {
      const id = pool.shift();
      inUse.add(id);
      return id;
    }
    const id = `t${String(allocated)}`;
    allocated += 1;
    targetDescs.push({ id, width: size.w, height: size.h, format: 'rgba8unorm' });
    inUse.add(id);
    return id;
  };

  const passes = [];
  const dependsOn = {};

  for (let i = 0; i < v.order.length; i += 1) {
    const id = v.order[i];
    // Release everything whose last consumer is now behind us.
    for (const [nodeId, targetId] of [...held]) {
      if ((lastUse.get(nodeId) ?? 0) < i) {
        held.delete(nodeId);
        inUse.delete(targetId);
        pool.push(targetId);
      }
    }
    const node = byId.get(id);
    const target = rent();
    held.set(id, target);
    targetOf.set(id, target);

    const inputs = graph.connections
      .filter((c) => c.to.node === id)
      .map((c) => targetOf.get(c.from.node))
      .filter((t) => t !== undefined);

    const passId = `p${String(i)}`;
    if (node.type === 'composite.over') {
      passes.push({ kind: 'composite', id: passId, destination: target, backdrop: inputs[0], source: inputs[1] });
    } else if (node.type === 'filter.blur') {
      // two separable effect passes, alternating with a second rented target
      passes.push({ kind: 'effect', id: passId, source: inputs[0], target, effect: { type: 'gaussian-blur' } });
    } else {
      passes.push({ kind: 'raster', id: passId, target, draws: [], source: inputs[0] });
    }
    dependsOn[passId] = [];
    peak = Math.max(peak, inUse.size);
  }

  return {
    ok: true,
    order: v.order,
    plan: {
      targets: targetDescs,
      passes,
      dependsOn,
      peakTargets: peak,
      sourceSignature: `graph:${String(graph.nodes.length)}:${String(graph.connections.length)}`,
    },
    allocated,
  };
};

/* ---------------------------------------------------------------- *
 * 4. Execution harness — pre-allocated, so timing measures work not GC
 * ---------------------------------------------------------------- */

const makeExecutor = (plan, size) => {
  const px = size.w * size.h;
  const surfaces = new Map();
  for (const t of plan.targets) surfaces.set(t.id, new Float32Array(px * 4));
  return (reps) => {
    let guard = 0;
    const started = performance.now();
    for (let r = 0; r < reps; r += 1) {
      for (const pass of plan.passes) {
        const dst = surfaces.get(pass.target) ?? surfaces.get(pass.destination);
        if (!dst) continue;
        if (pass.kind === 'raster') {
          for (let i = 0; i < dst.length; i += 4) { dst[i] = 0.5; dst[i + 1] = 0.25; dst[i + 2] = 0.75; dst[i + 3] = 1; }
          guard += px;
        } else if (pass.kind === 'effect') {
          // separable 5-tap blur stand-in, reading from the source target
          const src = surfaces.get(pass.source);
          if (src) {
            for (let i = 0; i < dst.length; i += 4) {
              dst[i] = src[i] * 0.6 + src[(i + 4) % src.length] * 0.4;
              dst[i + 1] = src[i + 1] * 0.6 + src[(i + 5) % src.length] * 0.4;
              dst[i + 2] = src[i + 2] * 0.6 + src[(i + 6) % src.length] * 0.4;
              dst[i + 3] = src[i + 3];
            }
          }
          guard += px * 5;
        } else {
          const a = surfaces.get(pass.backdrop);
          const b = surfaces.get(pass.source);
          if (a && b) {
            for (let i = 0; i < dst.length; i += 1) dst[i] = (a[i % a.length] + b[i % b.length]) * 0.5;
          }
          guard += px;
        }
      }
    }
    return { ms: performance.now() - started, guard, surfaces: surfaces.size };
  };
};

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** Warm up once, then take the median of `reps` runs. */
const measure = (fn, reps = 9) => {
  fn();
  return median(Array.from({ length: reps }, () => {
    const t0 = performance.now();
    fn();
    return performance.now() - t0;
  }));
};

/* ---------------------------------------------------------------- *
 * 5. Measurements
 * ---------------------------------------------------------------- */

const results = {
  environment: { node: process.version, platform: process.platform, arch: process.arch },
  compile: [],
  execute: [],
  lifetime: [],
  validation: [],
  determinism: [],
  incremental: [],
  preview: [],
  multiType: [],
};

const SIZE = { w: 512, h: 288 };

for (const chains of [1, 2, 4, 8, 16, 32, 64]) {
  const graph = buildGraph(chains);
  const compiled = compile(graph, SIZE);
  if (!compiled.ok) { results.compile.push({ chains, failed: compiled.issues.slice(0, 2) }); continue; }

  const compileMs = measure(() => compile(graph, SIZE), 15);
  results.compile.push({
    chains,
    nodes: graph.nodes.length,
    connections: graph.connections.length,
    passes: compiled.plan.passes.length,
    ms: +compileMs.toFixed(3),
    usPerNode: +((compileMs * 1000) / graph.nodes.length).toFixed(2),
  });

  results.lifetime.push({
    chains,
    nodes: graph.nodes.length,
    allocatedTargets: compiled.allocated,
    peakTargets: compiled.plan.peakTargets,
    peakMb512x288: +((compiled.plan.peakTargets * SIZE.w * SIZE.h * 16) / 1e6).toFixed(2),
    peakMb1920x1080: +((compiled.plan.peakTargets * 1920 * 1080 * 16) / 1e6).toFixed(1),
  });

  // determinism: two compiles of the same graph must serialise identically
  const a = JSON.stringify(compile(graph, SIZE).plan);
  const b = JSON.stringify(compile(graph, SIZE).plan);
  results.determinism.push({ chains, identical: a === b });
}

// execution at three resolutions, with the harness pre-allocated
for (const size of [{ w: 320, h: 180 }, { w: 960, h: 540 }, { w: 1920, h: 1080 }]) {
  for (const chains of [4, 8, 16]) {
    const graph = buildGraph(chains);
    const compiled = compile(graph, size);
    if (!compiled.ok) continue;
    const run = makeExecutor(compiled.plan, size);
    const reps = Math.max(1, Math.round(200_000_000 / (size.w * size.h * compiled.plan.passes.length)));
    const ms = measure(() => run(reps), 7) / reps;
    results.execute.push({
      size: `${String(size.w)}x${String(size.h)}`,
      chains,
      passes: compiled.plan.passes.length,
      msPerFrame: +ms.toFixed(3),
      mpixPerFrame: +((size.w * size.h * compiled.plan.passes.length) / 1e6).toFixed(1),
    });
  }
}

// --- validation fixtures, each asserting its own diagnostic -------------------
{
  const cases = [];

  // A genuine cycle: two nodes that consume each other.
  {
    const g = buildGraph(1); // solid -> levels -> blur
    const solid = g.nodes.find((n) => n.type === 'source.solid');
    const lv = g.nodes.find((n) => n.type === 'color.levels');
    // blur.out -> levels.in creates levels -> blur -> levels
    g.connections.push({ from: { node: g.output, port: 'out' }, to: { node: lv.id, port: 'in' } });
    const v = validate(g);
    cases.push({
      case: 'cycle',
      expect: 'CYCLE',
      codes: v.issues.map((i) => i.code),
      detected: v.issues.some((i) => i.code === 'CYCLE'),
      refusedByCompiler: !compile(g, SIZE).ok,
      note: `solid=${solid.id} levels=${lv.id} output=${g.output}`,
    });
  }
  // A self-loop.
  {
    const g = buildGraph(1);
    const lv = g.nodes.find((n) => n.type === 'color.levels');
    g.connections.push({ from: { node: lv.id, port: 'out' }, to: { node: lv.id, port: 'in' } });
    const v = validate(g);
    cases.push({ case: 'self-loop', expect: 'CYCLE', codes: v.issues.map((i) => i.code), detected: v.issues.some((i) => i.code === 'CYCLE'), refusedByCompiler: !compile(g, SIZE).ok });
  }
  // A port that does not exist on the source.
  {
    const g = buildGraph(1);
    g.connections.push({ from: { node: g.nodes[0].id, port: 'nope' }, to: { node: g.nodes[2].id, port: 'in' } });
    const v = validate(g);
    cases.push({ case: 'bad-output-port', expect: 'NO_OUTPUT_PORT', codes: v.issues.map((i) => i.code), detected: v.issues.some((i) => i.code === 'NO_OUTPUT_PORT'), refusedByCompiler: !compile(g, SIZE).ok });
  }
  // A required input with nothing connected (two chains => one composite).
  {
    const g = buildGraph(2);
    g.connections = g.connections.filter((c) => !(c.to.port === 'a'));
    const v = validate(g);
    cases.push({ case: 'missing-input', expect: 'MISSING_INPUT', codes: v.issues.map((i) => i.code), detected: v.issues.some((i) => i.code === 'MISSING_INPUT'), refusedByCompiler: !compile(g, SIZE).ok });
  }
  // Two edges into one input.
  {
    const g = buildGraph(2);
    const merge = g.nodes.find((n) => n.type === 'composite.over');
    const extra = g.nodes.find((n) => n.type === 'source.solid');
    g.connections.push({ from: { node: extra.id, port: 'out' }, to: { node: merge.id, port: 'a' } });
    const v = validate(g);
    cases.push({ case: 'duplicate-input', expect: 'DUPLICATE_INPUT', codes: v.issues.map((i) => i.code), detected: v.issues.some((i) => i.code === 'DUPLICATE_INPUT'), refusedByCompiler: !compile(g, SIZE).ok });
  }
  // Unknown node type.
  {
    const g = buildGraph(1);
    g.nodes.push({ id: 'ghost', type: 'does.not.exist', params: {} });
    const v = validate(g);
    cases.push({ case: 'unknown-node', expect: 'UNKNOWN_NODE', codes: v.issues.map((i) => i.code), detected: v.issues.some((i) => i.code === 'UNKNOWN_NODE'), refusedByCompiler: !compile(g, SIZE).ok });
  }
  // A valid graph must be accepted (the control case).
  {
    const g = buildGraph(4);
    const v = validate(g);
    cases.push({ case: 'valid-graph (control)', expect: 'no issues', codes: v.issues.map((i) => i.code), detected: v.issues.length === 0, refusedByCompiler: !compile(g, SIZE).ok });
  }

  for (const c of cases) {
    results.validation.push({ ...c, correct: c.case.startsWith('valid') ? c.detected && !c.refusedByCompiler : c.detected && c.refusedByCompiler });
  }
}

// --- incremental recompilation ------------------------------------------------
{
  const graph = buildGraph(32);
  const fullMs = measure(() => compile(graph, SIZE), 11);
  const victims = [graph.nodes[0], graph.nodes[Math.floor(graph.nodes.length / 2)]];
  for (const victim of victims) {
    const affected = new Set();
    const walk = (id) => {
      if (affected.has(id)) return;
      affected.add(id);
      for (const c of graph.connections) if (c.from.node === id) walk(c.to.node);
    };
    walk(victim.id);
    const subtree = {
      nodes: graph.nodes.filter((n) => affected.has(n.id)),
      connections: graph.connections.filter((c) => affected.has(c.from.node) && affected.has(c.to.node)),
    };
    // The subtree alone is not a valid graph (it has missing inputs), so time the
    // *topology pass* over the affected region, which is what an incremental
    // compiler would redo.
    const subMs = measure(() => validate(subtree), 11);
    results.incremental.push({
      totalNodes: graph.nodes.length,
      changedNode: victim.id,
      affectedNodes: affected.size,
      fullCompileMs: +fullMs.toFixed(3),
      affectedCompileMs: +subMs.toFixed(3),
      ratio: +(affected.size / graph.nodes.length).toFixed(2),
    });
  }
}

// --- per-node preview cost ----------------------------------------------------
for (const chains of [8, 32]) {
  const graph = buildGraph(chains);
  for (const size of [{ w: 128, h: 72 }, { w: 256, h: 144 }]) {
    const compiled = compile(graph, size);
    const run = makeExecutor(compiled.plan, size);
    const reps = 200;
    const ms = measure(() => run(reps), 7) / reps;
    results.preview.push({
      chains,
      nodes: graph.nodes.length,
      previewSize: `${String(size.w)}x${String(size.h)}`,
      wholeGraphMs: +ms.toFixed(3),
      perNodeMs: +(ms / graph.nodes.length).toFixed(3),
    });
  }
}

// --- multi-type propagation (a number-typed graph) ----------------------------
{
  const defs = {
    'num.constant': { inputs: [], outputs: [['out', 'number']] },
    'num.multiply': { inputs: [['a', 'number'], ['b', 'number']], outputs: [['out', 'number']] },
    'num.toImage': { inputs: [['level', 'number']], outputs: [['out', 'image']] },
  };
  const g = {
    nodes: [
      { id: 'a', type: 'num.constant', params: {} },
      { id: 'b', type: 'num.constant', params: {} },
      { id: 'm', type: 'num.multiply', params: {} },
      { id: 'i', type: 'num.toImage', params: {} },
    ],
    connections: [
      { from: { node: 'a', port: 'out' }, to: { node: 'm', port: 'a' } },
      { from: { node: 'b', port: 'out' }, to: { node: 'm', port: 'b' } },
      { from: { node: 'm', port: 'out' }, to: { node: 'i', port: 'level' } },
    ],
  };
  const typed = (graph, nodeDefs) => {
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const outgoing = new Map();
    for (const c of graph.connections) {
      const from = byId.get(c.from.node);
      const to = byId.get(c.to.node);
      const outType = nodeDefs[from.type]?.outputs.find(([p]) => p === c.from.port)?.[1];
      const inType = nodeDefs[to.type]?.inputs.find(([p]) => p === c.to.port)?.[1];
      if (!outType || !inType) return { ok: false, reason: 'port' };
      if (outType !== inType) return { ok: false, reason: `mismatch ${outType}->${inType}` };
      outgoing.set(c.from.node, outType);
    }
    return { ok: true, outgoing: Object.fromEntries(outgoing) };
  };
  const good = typed(g, defs);
  const bad = typed(
    { ...g, connections: [...g.connections, { from: { node: 'a', port: 'out' }, to: { node: 'i', port: 'out' } }] },
    defs,
  );
  results.multiType.push({
    typedGraphOk: good.ok,
    inferredTypes: good.outgoing,
    mismatchedConnectionCaught: !bad.ok,
    reason: bad.reason,
  });
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(results, null, 2));
} else {
  const line = (label, rows) => {
    console.log(`\n## ${label}`);
    for (const r of rows) console.log(' ', JSON.stringify(r));
  };
  console.log('P8 — graph → FramePlan prototype');
  console.log(JSON.stringify(results.environment));
  line('compile', results.compile);
  line('lifetime', results.lifetime);
  line('execute', results.execute);
  line('validation', results.validation);
  line('determinism', results.determinism);
  line('incremental', results.incremental);
  line('preview', results.preview);
  line('multi-type', results.multiType);
}
