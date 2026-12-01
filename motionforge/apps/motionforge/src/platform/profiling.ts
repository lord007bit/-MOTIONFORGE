/**
 * Opt-in performance instrumentation (renovation R1.7, plan §11).
 *
 * ## Contract
 *
 * - **Off by default.** When disabled, `profileSpan(name, fn)` is exactly `fn()` and every other
 *   entry point returns immediately. No `performance.mark` is created, nothing is stored, and the
 *   product behaves as it did before this module existed.
 * - **Enabled** by the URL query `?mfprofile=1` or `localStorage['mf.profile'] === '1'`, read once
 *   at start-up. The profiling harness (`tools/perf/profile.mjs`) uses the query string.
 * - When enabled, each span becomes a `performance.measure` named `mf:<phase>` (visible in the
 *   Chrome Performance panel's *Timings* track) and is also appended to an in-memory buffer that
 *   the harness drains through `window.__mfProfile.drain()`.
 *
 * ## Phases currently instrumented
 *
 * | Phase | Where | What it covers |
 * |---|---|---|
 * | `evaluate` | `renderer/PreviewLoop.ts` | `evaluateFrame(doc, frame)` — includes the second evaluation after a 3D render |
 * | `graph` | `renderer/PreviewLoop.ts`, `app/export-runtime.ts` | one graph layer's graph at one frame (`createGraphFrameRenderer`; CPU node-graph execution, cached by plan signature) — nested inside `evaluate` since R5.1 |
 * | `compile` | `renderer/PreviewLoop.ts` | `compileFrame(frame)` → render plan |
 * | `render3d` | `renderer/PreviewLoop.ts` | three.js scene render + readback, request → resolved |
 * | `worker-roundtrip` | `renderer/PreviewLoop.ts` | plan posted to the render worker → `rendered` message for that signature (GPU execute + present, plus queueing) |
 * | `export-rasterise` | `app/export-runtime.ts` | compile + worker rasterise + readback for one export frame |
 *
 * Not yet instrumented (documented gaps, see `docs/renovation/PROFILING.md`): GPU execute alone
 * (needs the `timestamp-query` feature inside the worker), structured-clone size, encode and mux.
 */

export type ProfilePhase =
  | 'evaluate'
  | 'graph'
  | 'compile'
  | 'render3d'
  | 'worker-roundtrip'
  | 'export-rasterise';

export interface ProfileSample {
  readonly phase: ProfilePhase;
  readonly startMs: number;
  readonly durationMs: number;
}

/** Upper bound on buffered samples, so an instrumented session left open cannot grow without limit. */
const MAX_SAMPLES = 50_000;

let enabled = false;
let samples: ProfileSample[] = [];
let dropped = 0;

function readFlag(): boolean {
  try {
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('mfprofile') === '1') return true;
  } catch {
    /* no location: not a browser page */
  }
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('mf.profile') === '1') return true;
  } catch {
    /* storage blocked */
  }
  return false;
}

/** Read the opt-in flag and, when set, expose the drain hook. Called once from `main.tsx`. */
export function initProfiling(): void {
  enabled = readFlag();
  if (!enabled || typeof window === 'undefined') return;
  (window as unknown as { __mfProfile?: unknown }).__mfProfile = {
    enabled: true,
    /** Return and clear every buffered sample. */
    drain(): { samples: ProfileSample[]; dropped: number } {
      const out = { samples, dropped };
      samples = [];
      dropped = 0;
      return out;
    },
  };
}

export function isProfilingEnabled(): boolean {
  return enabled;
}

function record(phase: ProfilePhase, startMs: number, endMs: number): void {
  const durationMs = endMs - startMs;
  try {
    performance.measure(`mf:${phase}`, { start: startMs, end: endMs });
  } catch {
    /* measure options unsupported: the buffer below is still authoritative */
  }
  if (samples.length >= MAX_SAMPLES) {
    dropped += 1;
    return;
  }
  samples.push({ phase, startMs, durationMs });
}

/** Time a synchronous section. Disabled: returns `fn()` and does nothing else. */
export function profileSpan<T>(phase: ProfilePhase, fn: () => T): T {
  if (!enabled) return fn();
  const start = performance.now();
  try {
    return fn();
  } finally {
    record(phase, start, performance.now());
  }
}

/**
 * Start an asynchronous span; call the returned function when it ends.
 * Disabled: returns a shared no-op, so the caller never needs to branch.
 */
const NOOP = (): void => {};
export function profileBegin(phase: ProfilePhase): () => void {
  if (!enabled) return NOOP;
  const start = performance.now();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    record(phase, start, performance.now());
  };
}
