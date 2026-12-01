/**
 * Profiling harness, CPU stage (renovation R1.7, plan §11).
 *
 * For every reference scene in `scenes.ts` this measures the main-thread phases that do not need a
 * GPU — graph execution, frame evaluation, plan compilation — and writes one JSON report per scene
 * to `test-results/perf/cpu/<scene>.json`. It also writes each scene document to
 * `test-results/perf/scenes/<scene>.json`, which the browser stage (`tools/perf/profile.mjs`) loads.
 *
 * Nothing here asserts a speed. The assertions check the *shape* of the measurement (every scene
 * evaluated and compiled, every phase sampled), because a wall-time threshold fails on a loaded CI
 * runner and teaches nothing. Budgets live in `docs/renovation/PROFILING.md` and are compared by a
 * person, against numbers labelled with the machine that produced them.
 *
 * Nothing is written into tracked paths (R1.3).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { arch, cpus, platform, release } from 'node:os';
import { describe, expect, it } from 'vitest';
import { evaluateFrame } from '@mf/eval';
import { compileFrame } from '@mf/render';
import { evaluateGraphPixels } from '../../apps/motionforge/src/renderer/graph-pixels.js';
import { buildReferenceScenes } from './scenes.js';

const OUT = new URL('../../test-results/perf/', import.meta.url);
const ITERATIONS = Number(process.env['MF_PERF_ITERATIONS'] ?? 5);

function stats(samples: readonly number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1) + 0.5))]!;
  return {
    n: sorted.length,
    medianMs: Number(at(0.5).toFixed(3)),
    p95Ms: Number(at(0.95).toFixed(3)),
    minMs: Number(sorted[0]!.toFixed(3)),
    maxMs: Number(sorted.at(-1)!.toFixed(3)),
  };
}

const ms = (t0: bigint): number => Number(process.hrtime.bigint() - t0) / 1e6;

function environment() {
  let gitCommit = 'unavailable';
  try {
    gitCommit = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch {
    /* not a checkout */
  }
  return {
    stage: 'cpu',
    runtime: `node ${process.version}`,
    platform: `${platform()} ${release()} ${arch()}`,
    cpu: cpus()[0]?.model ?? 'unknown',
    cpuCount: cpus().length,
    ci: process.env['CI'] === 'true',
    gitCommit,
    note: 'Main-thread CPU phases only (graph, evaluate, compile). GPU execution is measured by the browser stage.',
  };
}

const scenes = buildReferenceScenes();

describe('profiling harness — CPU stage', () => {
  mkdirSync(new URL('cpu/', OUT), { recursive: true });
  mkdirSync(new URL('scenes/', OUT), { recursive: true });

  for (const scene of scenes) {
    it(`profiles ${scene.id}`, () => {
      writeFileSync(new URL(`scenes/${scene.id}.json`, OUT), JSON.stringify(scene.document));

      const graph: number[] = [];
      const evaluate: number[] = [];
      const compile: number[] = [];
      const diagnostics = new Set<string>();
      let nodes = 0;

      for (let it = 0; it < ITERATIONS; it += 1) {
        for (const frame of scene.frames) {
          // A fresh cache each pass: the browser caches graph output by signature, so a cold
          // execution is the number that matters for a graph edit, the warm one for a scrub.
          const cache = new Map();
          let t0 = process.hrtime.bigint();
          const graphResult = evaluateGraphPixels(scene.document, cache as never);
          graph.push(ms(t0));
          for (const skip of graphResult.skipped) diagnostics.add(`graph: ${JSON.stringify(skip)}`);

          t0 = process.hrtime.bigint();
          const evaluated = evaluateFrame(scene.document, frame, {
            ...(graphResult.pixels.size > 0 ? { imagePixels: graphResult.pixels, graphReasons: graphResult.skipped } : {}),
            evaluationMode: 'preview',
          } as never);
          evaluate.push(ms(t0));
          expect(evaluated.ok, `${scene.id} evaluates at frame ${String(frame)}`).toBe(true);
          if (!evaluated.ok) return;
          for (const skip of evaluated.skipped) diagnostics.add(`skipped ${skip.layerId}: ${skip.reason}`);
          nodes = Math.max(nodes, evaluated.frame.nodes.length);

          t0 = process.hrtime.bigint();
          const compiled = compileFrame(evaluated.frame);
          compile.push(ms(t0));
          expect(compiled.ok, `${scene.id} compiles at frame ${String(frame)}`).toBe(true);
        }
      }

      const report = {
        scene: scene.id,
        purpose: scene.purpose,
        measuredAt: new Date().toISOString(),
        environment: environment(),
        frames: scene.frames,
        iterations: ITERATIONS,
        evaluatedNodes: nodes,
        phases: { graph: stats(graph), evaluate: stats(evaluate), compile: stats(compile) },
        diagnostics: [...diagnostics],
      };
      writeFileSync(new URL(`cpu/${scene.id}.json`, OUT), `${JSON.stringify(report, null, 2)}\n`);
      expect(report.phases.evaluate.n).toBe(ITERATIONS * scene.frames.length);
    });
  }
});
