/**
 * The Stage 11 gate.
 *
 * Same contract as `s8-gate.mjs`, `s9-gate.mjs` and `s10-gate.mjs`: this script **grades nothing**.
 * It runs each suite and writes down what happened, so a reader sees a failure rather than a
 * hand-written PASS. It exits non-zero if any check fails.
 *
 * ## Why the structural claims matter more here than in any previous stage
 *
 * An export engine is a place where it is unusually easy to produce a file that is *nearly* right
 * and call it done. Every claim below exists because the corresponding mistake would still pass a
 * test suite that only asked "did a file appear":
 *
 *   - **The renderer is the export's renderer.** If export had its own device or its own rasteriser,
 *     the file and the preview would be two different products, and nothing would compare them.
 *   - **Colour is encoded exactly once.** The tiled fixture double-encoded for a while and reported
 *     `verdict: 'identical'` while every pixel was 53/255 bright, because the seam check compared
 *     the path with itself. The claim and the GPU colour test that goes with it are the fix.
 *   - **Progress is completed work.** A bar driven by a timer passes every "export completed" test
 *     and shows 100% through a stall.
 *   - **Every advertised format is measurable.** OQ-5: a button that fails on click is worse than no
 *     button, and a silent file labelled "+ audio" is worse than both.
 *   - **Nothing full-frame is held during tiling.** The claim that makes 4K on a bounded device
 *     possible; asserted from the tracker, not inferred.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

const results = [];
let failures = 0;

function run(name, cmd, args, match) {
  const started = Date.now();
  const r = spawnSync(cmd, args, { encoding: 'utf8', shell: false, timeout: 1_800_000 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const summary = match ? (out.match(match)?.[0] ?? '<no summary line>') : r.status === 0 ? 'exit 0' : `exit ${r.status}`;
  const ok = r.status === 0;
  if (!ok) failures += 1;
  results.push({ name, ok, summary: summary.trim(), seconds });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  (${seconds}s)  ${summary.trim()}`);
  return { ok, out };
}

function claim(name, fn) {
  let ok = false;
  let detail = '';
  try {
    const outcome = fn();
    ok = outcome.ok;
    detail = outcome.detail;
  } catch (error) {
    ok = false;
    detail = error instanceof Error ? error.message : String(error);
  }
  if (!ok) failures += 1;
  results.push({ name, ok, summary: detail, seconds: '0.0' });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
  return ok;
}

/** Source of a directory or a single file, comments stripped. */
function sourceOf(dir) {
  const out = [];
  if (!existsSync(dir)) return '';
  if (!statSync(dir).isDirectory()) return stripComments(readFileSync(dir, 'utf8'));
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(sourceOf(path));
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      out.push(stripComments(readFileSync(path, 'utf8')));
    }
  }
  return out.join('\n');
}

const stripComments = (text) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : '');

console.log('Stage 11 gate\n');

// ---------------------------------------------------------------------------------------------
// Claims: rendering
// ---------------------------------------------------------------------------------------------

claim('the export engine has no GPU dependency of its own', () => {
  /**
   * `@mf/export` must ask for pixels through an injected `rasterise`, never create a device. If it
   * could create one, export would render on a device the preview has never been compared against —
   * and the "one device owner" rule would be broken from inside the newest package, where nobody
   * would look for it.
   */
  const pkg = JSON.parse(read('packages/engine/export/package.json') || '{}');
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  const reaches = Object.keys(deps).filter((d) => d === '@mf/gpu' || d === 'three' || d.startsWith('@mf/scene3d'));
  const src = sourceOf('packages/engine/export/src');
  const call = src.match(/requestAdapter|requestDevice|createGpuDevice/);
  return {
    ok: reaches.length === 0 && !call,
    detail: reaches.length > 0 || call ? `reaches for the GPU: ${reaches.join(', ') || call?.[0]}` : 'pixels arrive through an injected rasteriser',
  };
});

claim('export renders from the document through the evaluator, never from the viewport', () => {
  /**
   * The brief's first non-negotiable. Enforced structurally: the frame-source module may name the
   * evaluator and must not name a canvas, a viewport or a clock.
   */
  const src = sourceOf('packages/engine/export/src/frame-source.ts');
  const usesEvaluator = /evaluateFrame/.test(src);
  const touchesSurface = /HTMLCanvasElement|OffscreenCanvas|getContext\(|requestAnimationFrame|performance\.now|Date\.now/.test(src);
  return {
    ok: usesEvaluator && !touchesSurface,
    detail: !usesEvaluator
      ? 'frame-source.ts does not call the evaluator'
      : touchesSurface
        ? `frame-source.ts references a presentation or clock API: ${touchesSurface}`
        : 'evaluator only — no canvas, no clock',
  };
});

claim('the application rasterises exports through the worker that owns the device', () => {
  /**
   * The app-side counterpart of the first claim. Export must go through the `rasterise` message,
   * not through a device obtained on the main thread.
   */
  const runtime = sourceOf('apps/motionforge/src/app/export-runtime.ts');
  const usesWorker = /renderer\.rasterise\(/.test(runtime);
  const createsDevice = /createGpuDevice|requestDevice|requestAdapter/.test(runtime);
  const protocol = sourceOf('packages/platform/runtime/src/protocol.ts');
  const hasMessage = /type:\s*'rasterise'/.test(protocol) && /type:\s*'rasterised'/.test(protocol);
  return {
    ok: usesWorker && !createsDevice && hasMessage,
    detail: !hasMessage
      ? 'the worker protocol has no rasterise message'
      : !usesWorker
        ? 'the app export runtime does not call the worker'
        : createsDevice
          ? 'the app export runtime creates its own device'
          : 'through the render worker; no device on the main thread',
  };
});

claim('the main thread creates no GPU device', () => {
  const src = sourceOf('apps/motionforge/src');
  const hits = [];
  for (const match of src.matchAll(/requestAdapter|requestDevice/g)) {
    hits.push(match[0]);
  }
  return {
    ok: hits.length === 0,
    detail: hits.length === 0 ? 'no requestAdapter/requestDevice anywhere in the app' : `found ${hits.length}: ${hits.slice(0, 3).join(', ')}`,
  };
});

// ---------------------------------------------------------------------------------------------
// Claims: colour
// ---------------------------------------------------------------------------------------------

claim('colour is encoded exactly once on every export path', () => {
  /**
   * The defect this encodes, measured rather than argued: the tiled fixture applied `linearToSrgb`
   * to an already-encoded readback and produced a mean error of 53/255 on every pixel, while its
   * seam check — which compares the path with itself — reported `identical` with zero differences.
   *
   * The rule is: the *renderer* owns the output transfer function, because it knows the target
   * format. A readback path that applies its own conversion is a second encoder.
   */
  const tiled = sourceOf('apps/motionforge/gpu-fixtures/export-tiled.ts');
  const appRuntime = sourceOf('apps/motionforge/src/app/export-runtime.ts');
  const worker = sourceOf('apps/motionforge/src/workers/render.worker.ts');
  const problems = [];
  if (/linearToSrgb/.test(tiled)) problems.push('export-tiled.ts converts on readback');
  if (/linearToSrgb|srgbToLinear/.test(appRuntime)) problems.push('export-runtime.ts converts');
  /**
   * The worker may *mention* the conversion only in a comment explaining why it does not do it;
   * an actual call is a defect.
   */
  if (/linearToSrgb\(/.test(worker)) problems.push('render.worker.ts converts the readback');
  return {
    ok: problems.length === 0,
    detail: problems.length === 0 ? 'the renderer applies the transfer function; readbacks are copied' : problems.join('; '),
  };
});

claim('a tiled export is compared with an independent CPU reference', () => {
  /**
   * A comparison that shares code with the thing it checks cannot find a systematic error. The tiled
   * fixture must reference `@mf/render-ref`, and the test must assert the flat-region count rather
   * than only the total.
   */
  const tiled = sourceOf('apps/motionforge/gpu-fixtures/export-tiled.ts');
  const spec = read('tests/gpu/export-tiled.spec.ts');
  const hasCpuReference = /@mf\/render-ref/.test(tiled) && /renderComposition\(/.test(tiled);
  const assertsFlat = /flatPixels/.test(spec) && /toBe\(0\)/.test(spec);
  return {
    ok: hasCpuReference && assertsFlat,
    detail: !hasCpuReference
      ? 'the tiled fixture does not compare against the CPU compositor'
      : !assertsFlat
        ? 'the colour test does not assert flat-region pixels'
        : 'independent reference, and the test asserts zero flat-region differences',
  };
});

// ---------------------------------------------------------------------------------------------
// Claims: honesty
// ---------------------------------------------------------------------------------------------

claim('every offered video format is one the browser was measured to encode', () => {
  /**
   * OQ-5, as source. The panel renders `capabilities.combinations`; it must not contain a hardcoded
   * codec list, because a hardcoded one survives a browser that cannot encode it.
   */
  const panel = sourceOf('apps/motionforge/src/features/workspace/ExportPanel.tsx');
  const fromCapabilities = /capabilities\.combinations/.test(panel);
  const hardcodes = /'h264'|"h264"|'mp4'|"mp4"/.test(panel);
  return {
    ok: fromCapabilities && !hardcodes,
    detail: !fromCapabilities ? 'the panel does not read the capability list' : hardcodes ? 'the panel names a codec the measurements may not support' : 'rendered from the measured combinations only',
  };
});

claim('an audio export that cannot be produced fails instead of shipping silence', () => {
  const runner = sourceOf('packages/engine/export/src/runner.ts');
  const video = sourceOf('apps/motionforge/src/app/useExport.ts');
  const runnerFails = /audio was requested but the composition has no audio bed/.test(runner);
  /**
   * The app half: the `withAudio` flag must reach the settings. The first version accepted the prop
   * and ignored it, which produced exactly the file this claim forbids.
   */
  const passesFlag = /audioCodec: request\.withAudio \?/.test(video);
  return {
    ok: runnerFails && passesFlag,
    detail: !runnerFails
      ? 'the runner does not refuse a requested-but-absent audio bed'
      : !passesFlag
        ? 'the app ignores withAudio when building settings'
        : 'the flag reaches the settings, and an absent bed fails the job with a reason',
  };
});

claim('progress is completed work, never elapsed time', () => {
  /**
   * A timer-driven bar passes every "did the export finish" test and shows steady progress through
   * a stall, which is the one thing an operator needs a progress bar for.
   */
  const jobs = sourceOf('packages/engine/export/src/jobs.ts');
  const computes = /fraction:\s*job\.progress\.totalUnits === 0 \? 1 : completed \/ job\.progress\.totalUnits/.test(jobs);
  const timeBased = /fraction:\s*(?:Date\.now|performance\.now|elapsed)/.test(jobs);
  const panel = sourceOf('apps/motionforge/src/features/workspace/ExportPanel.tsx');
  const barUsesFraction = /job\.progress\.fraction/.test(panel);
  const barAnimates = /transition:\s*['"](?!none)/.test(panel.replace(/transition: 'none'/g, ''));
  return {
    ok: computes && !timeBased && barUsesFraction && !barAnimates,
    detail: !computes
      ? 'the job reducer does not compute fraction from units'
      : timeBased
        ? 'fraction is derived from a clock'
        : !barUsesFraction
          ? 'the progress bar does not use the completed fraction'
          : barAnimates
            ? 'the progress bar animates, so it moves while nothing is happening'
            : 'fraction of completed units, no clock, bar not animated',
  };
});

claim('the panel states that closing the tab stops an export', () => {
  const panel = sourceOf('apps/motionforge/src/features/workspace/ExportPanel.tsx');
  const states = /Closing the tab stops it/i.test(read('apps/motionforge/src/features/workspace/ExportPanel.tsx'));
  return {
    ok: states,
    detail: states ? 'stated where the operator would otherwise assume background work' : 'no statement about closing the tab',
  };
});

claim('a reloaded queue shows interrupted work as cancelled, not running', () => {
  const queue = sourceOf('packages/engine/export/src/render-queue.ts');
  const store = sourceOf('packages/engine/export/src/queue-store.ts');
  const reconciles = /static reconcileAbandoned/.test(queue) && /type: 'cancelled'/.test(queue);
  const versioned = /QUEUE_STORE_VERSION/.test(store) && /record\.version !== QUEUE_STORE_VERSION/.test(store);
  return {
    ok: reconciles && versioned,
    detail: !reconciles
      ? 'nothing reconciles abandoned jobs'
      : !versioned
        ? 'the persisted queue is not versioned'
        : 'running → cancelled on restore; the store is versioned',
  };
});

// ---------------------------------------------------------------------------------------------
// Claims: memory and tiling
// ---------------------------------------------------------------------------------------------

claim('tiling remaps the plan and measures peak memory from the tracker', () => {
  const tiled = sourceOf('packages/engine/export/src/tiled.ts');
  const fixture = sourceOf('apps/motionforge/gpu-fixtures/export-tiled.ts');
  const remaps = /export function planForTile/.test(tiled);
  const measures = /peakBytesObserved/.test(fixture) && /tracker\.stats\(\)\.peakAlive/.test(fixture.replace(/\s+/g, ' '));
  const releases = /tracker\.release\(/.test(fixture);
  return {
    ok: remaps && measures && releases,
    detail: !remaps
      ? 'no planForTile: every tile would draw a shrunken copy of the frame'
      : !measures
        ? 'peak memory is not read from the tracker'
        : !releases
          ? 'tracker records are never released, so the peak is bytes-ever-allocated'
          : 'remapped per tile; peak from the tracker; records released',
  };
});

claim('the seam classifier distinguishes a seam from edge coverage in both directions', () => {
  /**
   * Both directions need a control. Testing only "real seams are caught" tolerated a rule that
   * called every anti-aliased pixel a seam; testing only "edges are tolerated" tolerated a rule that
   * let a whole tile shifted by one pixel through.
   */
  const tiled = sourceOf('packages/engine/export/src/tiled.ts');
  const spec = read('tests/unit/export-tiling.test.ts');
  const density = /seamDensity/.test(tiled) && /boundariesWithBothSides/.test(tiled);
  const catchesSeam = /verdict\)\.toBe\('seam'\)|verdict: 'seam'/.test(spec);
  const toleratesEdge = /'edge-coverage'/.test(spec);
  return {
    ok: density && catchesSeam && toleratesEdge,
    detail: !density
      ? 'the classifier has no density signal'
      : !catchesSeam || !toleratesEdge
        ? 'only one direction is controlled'
        : 'seamDensity + both-sides; real seam and single boundary pixel both controlled',
  };
});

// ---------------------------------------------------------------------------------------------
// Claims: refusal (what this stage did not build)
// ---------------------------------------------------------------------------------------------

claim('no format is advertised in a container this build cannot write', () => {
  /**
   * The claim is not "the string mp4 never appears" — `EXPORT_CONTAINERS` legitimately lists it as a
   * container this build *knows about*, and `avc1.42001f` / `mp4a.40.2` are the codec strings used
   * to **probe** whether a browser could encode them.
   *
   * The property that matters is narrower and checkable: **no codec is mapped to a container that
   * has no writer.** `CONTAINER_FOR_CODEC` must map every video codec to `webm` or `null`, and
   * `AUDIO_CONTAINER` the same. A codec mapped to `mp4` would put an unverifiable combination into
   * the capability list, and the panel would render it as a button.
   *
   * (The first version of this check searched for `mp4a` in the capabilities source and failed on
   * the probe string — a false positive that would have trained me to weaken the check rather than
   * fix it. Asserting the mapping is both stricter and correct.)
   */
  const capabilities = sourceOf('packages/engine/export/src/capabilities.ts');
  const writer = sourceOf('packages/engine/export/src/webm.ts');
  const videoMap = capabilities.match(/CONTAINER_FOR_CODEC[\s\S]*?\}\);/);
  const audioMap = capabilities.match(/AUDIO_CONTAINER[\s\S]*?\}\);/);
  const mappedToMp4 = [videoMap?.[0] ?? '', audioMap?.[0] ?? ''].some((block) => /:\s*'mp4'/.test(block));
  const writesMp4 = /ftyp|styp|moov|avcC/.test(writer);
  /**
   * Read **raw**, not stripped: the documentation of the absence lives in comments, and `sourceOf`
   * removes them for the structural checks above. (Written as `sourceOf` first, which made this
   * predicate unconditionally false — a check that can only fail is as useless as one that can only
   * pass.)
   */
  const documented =
    /No MP4/i.test(read('packages/engine/export/src/webm.ts')) ||
    /Only WebM containers are written/i.test(read('packages/engine/export/src/capabilities.ts'));
  return {
    ok: !mappedToMp4 && !writesMp4 && documented,
    detail: mappedToMp4
      ? 'a codec is mapped to the mp4 container, which has no writer'
      : writesMp4
        ? 'the muxer contains MP4 box structures it cannot verify'
        : !documented
          ? 'the absence of MP4 is not stated anywhere a reader would find it'
          : 'every codec maps to webm or null; no MP4 writer; the absence is documented',
  };
});

claim('the report exists and quotes measured numbers', () => {
  const report = read('docs/stage-reports/STAGE_11_EXPORT_ENGINE.md');
  if (report.length === 0) return { ok: false, detail: 'docs/stage-reports/STAGE_11_EXPORT_ENGINE.md is missing' };
  const hasNumbers = /differingPixels/.test(report) && /peakFractionOfFullFrame/.test(report);
  const hasVerdict = /Gate|gate/.test(report);
  return {
    ok: hasNumbers && hasVerdict,
    detail: !hasNumbers ? 'the report quotes no measured values' : 'quotes measured values and the gate result',
  };
});

claim('nothing can wait on a decoder forever', () => {
  /**
   * The defect this encodes hung a real export at "Exporting — 100%" with zero files, one run in
   * three. `VideoDecoder` may hold decoded frames until it is flushed; the verifier awaited one
   * promise per frame and nobody flushed, so the last promise never settled. The job could not
   * complete, could not be cancelled and could not fail.
   *
   * Three structural facts keep that fixed, and all three are needed:
   *   1. the verifier accepts a flush and calls it;
   *   2. the runner passes one and bounds it with a timeout;
   *   3. every per-frame wait has a deadline, so a decoder with no flush to offer cannot hang it
   *      either.
   */
  const verify = sourceOf('packages/engine/export/src/verify.ts');
  const runner = sourceOf('packages/engine/export/src/runner.ts');
  const platform = sourceOf('packages/engine/export/src/platform.ts');

  const verifierFlushes = /flushDecoder\?\.?:|flushDecoder\?:/ .test(verify) && /await flushDecoder\(\)/.test(verify);
  const boundedWait = /withDeadline/.test(verify);
  const runnerPasses = /withTimeout\(decoder!\.flush\(\)/.test(runner);
  const adapterOffers = /async flush\(\)/.test(platform);

  const missing = [];
  if (!verifierFlushes) missing.push('the verifier does not call a supplied flush');
  if (!boundedWait) missing.push('frame waits have no deadline');
  if (!runnerPasses) missing.push('the runner does not bound the drain');
  if (!adapterOffers) missing.push('the decoder adapter offers no flush');

  return {
    ok: missing.length === 0,
    detail: missing.length === 0
      ? 'flush called, drain bounded, every frame wait has a deadline'
      : missing.join('; '),
  };
});

// ---------------------------------------------------------------------------------------------
// Suites
// ---------------------------------------------------------------------------------------------

const tsc = run('typecheck', 'corepack', ['pnpm', 'exec', 'tsc', '-p', 'tsconfig.check.json', '--noEmit']);
const layers = run('layer rules', 'npm', ['run', 'lint:layers'], /(\d+ modules, \d+ dependencies cruised)/);
const unit = run('unit suites', 'corepack', ['pnpm', 'exec', 'vitest', 'run'], /Tests\s+\d+ passed[^\n]*/);
const build = run('production build', 'corepack', ['pnpm', 'exec', 'vite', 'build', '--config', 'apps/motionforge/vite.config.ts'], /built in [\d.]+m?s/);
/**
 * e2e runs against the **built** bundle, so it must come after the build. Running it first picks up
 * whatever `dist` happened to exist — which is exactly how a stale build made six export tests fail
 * with a UI that did not contain the new panel.
 */
const e2e = run('e2e suites', 'corepack', ['pnpm', 'exec', 'playwright', 'test'], /\d+ passed[^\n]*/);
const gpu = run('gpu suites', 'corepack', ['pnpm', 'exec', 'playwright', 'test', '--config', 'playwright.gpu.config.ts'], /\d+ passed[^\n]*/);

// ---------------------------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------------------------

mkdirSync('docs/evidence/stage11', { recursive: true });
const totalSeconds = results.reduce((sum, r) => sum + Number(r.seconds), 0).toFixed(1);
const verdict = failures === 0 ? 'PASS' : 'FAIL';

const lines = [
  'Stage 11 gate',
  '=============',
  '',
  `Verdict: ${verdict} (${failures} failure${failures === 1 ? '' : 's'})`,
  `Total wall time: ${totalSeconds}s`,
  '',
  'Result   Time    Check  ::  Detail',
  '-------  ------  ----------------------------------------------------------------------------',
  ...results.map(
    (r) => `${r.ok ? 'PASS' : 'FAIL'}  ${String(r.seconds).padStart(6)}s  ${r.name}  ::  ${r.summary}`,
  ),
  '',
];

const report = lines.join('\n');
writeFileSync('docs/evidence/stage11/s11-gate.txt', report);
/**
 * Machine-readable evidence.
 *
 * The text transcript is for a reader; this is for anything that has to *use* the result — the
 * stage report's table is generated from it. The first attempt scraped the text with a regex split
 * on runs of spaces and mis-parsed every check whose name was longer than the column width, folding
 * the name into the detail and leaving an empty cell. Structured data removes the class of bug.
 */
writeFileSync(
  'docs/evidence/stage11/s11-gate.json',
  `${JSON.stringify({ stage: 11, verdict, failures, totalSeconds, checks: results }, null, 2)}\n`,
);
console.log(`\n${verdict} — ${failures} failure(s); evidence written to docs/evidence/stage11/s11-gate.txt`);
process.exit(failures === 0 ? 0 : 1);
