/**
 * Browser-side GPU fixture harness.
 *
 * Runs the REAL pipeline — evaluate → compile → gpu execute — against a real
 * device, then reads back actual pixels. It exposes a promise-based API on
 * `window` so Playwright can drive it and compare pixels, which is the only way
 * to prove "the shader compiles" is not being mistaken for "the output is
 * correct" (threejs-testing).
 */
import { createGpuDevice, createPlanExecutor } from '@mf/gpu';
import { linearToSrgb } from '@mf/ir';
import { sequentialIdSource } from '@mf/core';
import { addLayer, createProject, primaryComposition, type ProjectDocument } from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import { compileFrame, type RenderPlan } from '@mf/render';
import { buildSampleProject } from '../src/app/sampleProject.js';

interface FixtureResult {
  ok: boolean;
  message?: string;
  width: number;
  height: number;
  pixels: number[];
  passes: number;
  draws: number;
  resourcesAlive: number;
  resourcesCreated: number;
  resourcesDisposed: number;
  vendor: string;
  format: string;
  /** Bounding box of painted pixels, derived from the plan's clear colour. */
  bbox: { x0: number; y0: number; x1: number; y1: number } | null;
  /** Pixels in the whole frame that differ from the plan's clear colour. */
  readonly differentFromBackground: number;
  /** Distinct RGB values across the whole frame; 2 means every edge is hard. */
  readonly distinctColors: number;
  /** Each draw's colour as sRGB bytes, in painter order. */
  drawColors: { r: number; g: number; b: number }[];
}

const ids = sequentialIdSource();
const now = () => new Date('2026-01-01T00:00:00.000Z');

/** Base project used by every fixture; a test can layer on top of it. */
function baseProject(): ProjectDocument {
  return createProject({ name: 'Fixture', ids, now, width: 256, height: 256 });
}

/** Replace all layers with an explicit set of {x, y, scale, opacity, kind}. */
function projectWithSolids(
  specs: readonly { x: number; y: number; scaleX?: number; scaleY?: number; opacity?: number; rotationDeg?: number }[],
): ProjectDocument {
  let doc = baseProject();
  for (let i = 0; i < specs.length; i += 1) {
    doc = addLayer(doc, { ids, name: `S${String(i)}`, kind: 'solid' });
  }
  const comp = primaryComposition(doc)!;
  const layers = comp.layers.map((layer, i) => {
    const s = specs[i]!;
    return {
      ...layer,
      transform: {
        x: s.x,
        y: s.y,
        scaleX: s.scaleX ?? 1,
        scaleY: s.scaleY ?? 1,
        rotationDeg: s.rotationDeg ?? 0,
        opacity: s.opacity ?? 1,
      },
    };
  });
  return { ...doc, compositions: [{ ...comp, layers }] };
}

async function runFixture(
  build: () => ProjectDocument,
  frame = 0,
): Promise<FixtureResult> {
  const device = createGpuDevice({ maxRecoveries: 0 });
  const caps = await device.initialise();

  if (!caps.available || !device.native) {
    return { ok: false, message: caps.unavailableReason ?? 'no device', width: 0, height: 0, pixels: [],
      passes: 0, draws: 0, resourcesAlive: 0, resourcesCreated: 0, resourcesDisposed: 0, vendor: 'none', format: 'none', bbox: null, differentFromBackground: 0,
      distinctColors: 0, drawColors: [] };
  }

  const doc = build();
  const evaluated = evaluateFrame(doc, frame);
  if (!evaluated.ok) {
    return { ok: false, message: `evaluate: ${evaluated.reason}`, width: 0, height: 0, pixels: [],
      passes: 0, draws: 0, resourcesAlive: 0, resourcesCreated: 0, resourcesDisposed: 0, vendor: caps.vendor, format: 'none', bbox: null, differentFromBackground: 0,
      distinctColors: 0, drawColors: [] };
  }

  const compiled = compileFrame(evaluated.frame);
  if (!compiled.ok) {
    return { ok: false, message: `compile: ${compiled.diagnostics[0]?.message ?? 'unknown'}`, width: 0, height: 0, pixels: [],
      passes: 0, draws: 0, resourcesAlive: 0, resourcesCreated: 0, resourcesDisposed: 0, vendor: caps.vendor, format: 'none', bbox: null, differentFromBackground: 0,
      distinctColors: 0, drawColors: [] };
  }

  const plan: RenderPlan = compiled.plan;
  const w = plan.targets[0]!.width;
  const h = plan.targets[0]!.height;
  const format = (caps.preferredCanvasFormat ?? 'bgra8unorm') as GPUTextureFormat;

  // Render to an offscreen texture we control, so readback is deterministic and
  // does not depend on the canvas swap chain.
  const target = device.native.createTexture({
    label: 'fixture-target',
    size: [w, h],
    format,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const targetRecord = device.tracker.track('texture', 'fixture-target', w * h * 4);

  const bytesPerRow = Math.ceil((w * 4) / 256) * 256;
  const readback = device.native.createBuffer({
    label: 'fixture-readback',
    size: bytesPerRow * h,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const readbackRecord = device.tracker.track('buffer', 'fixture-readback', bytesPerRow * h);

  const executor = createPlanExecutor(device.native, device.tracker);
  const piped = executor.ensurePipeline(format);
  if (!piped.ok) {
    return { ok: false, message: piped.message ?? 'pipeline failed', width: w, height: h, pixels: [],
      passes: 0, draws: 0, resourcesAlive: device.tracker.stats().alive, resourcesCreated: device.tracker.stats().created,
      resourcesDisposed: device.tracker.stats().disposed, vendor: caps.vendor, format, bbox: null, differentFromBackground: 0,
      distinctColors: 0, drawColors: [] };
  }

  const exec = executor.execute(plan, { texture: target, view: target.createView(), width: w, height: h });
  if (!exec.ok) {
    return { ok: false, message: exec.message ?? 'execute failed', width: w, height: h, pixels: [],
      passes: 0, draws: 0, resourcesAlive: device.tracker.stats().alive, resourcesCreated: device.tracker.stats().created,
      resourcesDisposed: device.tracker.stats().disposed, vendor: caps.vendor, format, bbox: null, differentFromBackground: 0,
      distinctColors: 0, drawColors: [] };
  }

  // Copy out and read back on the GPU, then map.
  const enc = device.native.createCommandEncoder({ label: 'fixture-readback-encoder' });
  enc.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow }, [w, h]);
  device.native.queue.submit([enc.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  const src = new Uint8Array(readback.getMappedRange());

  // Pack into a plain array of RGBA quads at requested sample points.
  const sample = (x: number, y: number): number[] => {
    const off = y * bytesPerRow + x * 4;
    return [src[off]!, src[off + 1]!, src[off + 2]!, src[off + 3]!];
  };

  const samples: number[] = [];
  const points: Array<[number, number]> = [
    [2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3],
    [Math.floor(w / 2), Math.floor(h / 2)],
    [Math.floor(w * 0.25), Math.floor(h * 0.25)],
    [Math.floor(w * 0.75), Math.floor(h * 0.75)],
  ];
  for (const [x, y] of points) samples.push(...sample(x, y));

  // Diagnostic: locate every pixel that differs from the background so a
  // misplaced quad is reported as coordinates rather than a mystery.
  // Derive the background from the plan's own clear colour rather than sampling
  // a pixel: a quad can cover pixel (0,0), and when the painted area is larger
  // than the remaining background a "most common pixel" heuristic inverts and
  // reports the unpainted region instead.
  const clearLinear = plan.targets[0]!.clearColor;
  const toSrgbByte = (v: number): number => Math.round(Math.min(1, Math.max(0, linearToSrgb(v))) * 255);
  const rByte = toSrgbByte(clearLinear.r);
  const gByte = toSrgbByte(clearLinear.g);
  const bByte = toSrgbByte(clearLinear.b);
  // The readback format is BGRA, so byte order is B, G, R, A.
  const bg = [bByte, gByte, rByte, 255];

  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const o = y * bytesPerRow + x * 4;
      if (src[o] !== bg[0] || src[o + 1] !== bg[1] || src[o + 2] !== bg[2]) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  const bbox = x1 >= 0 ? { x0, y0, x1, y1 } : null;

  /**
   * Whole-frame statistics, not just the seven sampled points.
   *
   * `pixels` holds a handful of probe samples, which is enough to ask "is the centre
   * painted" and useless for "how much of the frame is painted". Counting the pixels
   * that differ from the clear colour is the measurement a parity claim needs, so it is
   * computed once here from the full readback that is already in hand.
   */
  let differentFromBackground = 0;
  /**
   * Distinct (r,g,b) values across the frame — the antialiasing measurement.
   *
   * A hard-edged render produces two colours: the background and the fill. A render
   * with coverage produces intermediate values along every boundary. Counting distinct
   * colours is therefore a direct test of whether the edge was resolved or stair-stepped,
   * and it cannot be satisfied by antialiasing one pixel or by a colour written by
   * accident.
   */
  const distinctColors = new Set<string>();
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const o = y * bytesPerRow + x * 4;
      if (src[o] !== bg[0] || src[o + 1] !== bg[1] || src[o + 2] !== bg[2]) differentFromBackground += 1;
      distinctColors.add(`${String(src[o])},${String(src[o + 1])},${String(src[o + 2])}`);
    }
  }

  // The plan's own colours, encoded the same way the shader encodes them. Tests
  // compare pixels against these instead of hardcoding guesses about which hue
  // a given layer index receives.
  const toByte = (v: number): number => Math.round(Math.min(1, Math.max(0, linearToSrgb(v))) * 255);
  const drawColors = plan.passes
    .filter((pass) => pass.kind === 'raster')
    .flatMap((pass) => pass.draws.map((draw) => ({ r: toByte(draw.color.r), g: toByte(draw.color.g), b: toByte(draw.color.b) })));

  readback.unmap();
  readback.destroy();
  device.tracker.release(readbackRecord);
  target.destroy();
  device.tracker.release(targetRecord);
  executor.dispose();

  const stats = device.tracker.stats();
  const result: FixtureResult = {
    ok: true,
    width: w,
    height: h,
    pixels: samples,
    passes: exec.stats.passes,
    draws: exec.stats.draws,
    resourcesAlive: stats.alive,
    resourcesCreated: stats.created,
    resourcesDisposed: stats.disposed,
    vendor: caps.vendor,
    format,
    bbox,
    differentFromBackground,
    distinctColors: distinctColors.size,
    drawColors,
  };

  device.destroy();
  return result;
}

declare global {
  interface Window {
    __gpuFixture: {
      available: () => Promise<boolean>;
      solidAtOrigin: () => Promise<FixtureResult>;
      sampleProject: () => Promise<FixtureResult>;
      centredSolid: () => Promise<FixtureResult>;
      twoOverlapping: () => Promise<FixtureResult>;
      empty: () => Promise<FixtureResult>;
      halfOpacity: () => Promise<FixtureResult>;
      scaled: () => Promise<FixtureResult>;
      rotated: () => Promise<FixtureResult>;
      determinism: () => Promise<{ sig1: string; sig2: string; equal: boolean }>;
      lifecycleLeaks: () => Promise<{ before: number; after: number; created: number; disposed: number }>;
    };
  }
}

window.__gpuFixture = {
  available: async () => {
    const d = createGpuDevice({ maxRecoveries: 0 });
    const c = await d.initialise();
    const ok = c.available;
    d.destroy();
    return ok;
  },
  // A 100x100 solid at the top-left corner: the top-left quadrant is painted.
  solidAtOrigin: () => runFixture(() => projectWithSolids([{ x: 0, y: 0 }])),
  /**
   * The shipped sample project, rendered exactly as the app renders it.
   *
   * Every fixture above builds **solids**, and a solid compiles to a different pass shape
   * from a real shape layer with geometry — one that carries a `mask` pass with a
   * `coverageSource`. The preview draws the first and lost the second entirely, which is
   * only visible if a fixture builds a shape layer.
   */
  sampleProject: () => runFixture(() => buildSampleProject()),
  // The same solid moved to the frame centre.
  centredSolid: () => runFixture(() => projectWithSolids([{ x: 128, y: 128, scaleX: 1, scaleY: 1 }])),
  // Two solids in painter order that genuinely overlap: the first covers
  // 0..99 and the second 64..163, so the region 64..99 is painted twice. The
  // quarter probe (64,64) lands inside that overlap.
  twoOverlapping: () => runFixture(() => projectWithSolids([{ x: 0, y: 0 }, { x: 64, y: 64 }])),
  // No layers at all: the background must be exactly the clear colour.
  empty: () => runFixture(() => baseProject()),
  halfOpacity: () => runFixture(() => projectWithSolids([{ x: 0, y: 0, opacity: 0.5 }])),
  scaled: () => runFixture(() => projectWithSolids([{ x: 64, y: 64, scaleX: 2, scaleY: 2 }])),
  rotated: () => runFixture(() => projectWithSolids([{ x: 128, y: 128, rotationDeg: 45 }])),
  determinism: async () => {
    const doc = projectWithSolids([{ x: 10, y: 10 }, { x: 50, y: 80 }]);
    const a = evaluateFrame(doc, 11);
    const b = evaluateFrame(doc, 11);
    const sig1 = a.ok ? a.signature : 'fail';
    const sig2 = b.ok ? b.signature : 'fail';
    return { sig1, sig2, equal: sig1 === sig2 };
  },
  lifecycleLeaks: async () => {
    const device = createGpuDevice({ maxRecoveries: 0 });
    await device.initialise();
    const before = device.tracker.stats().alive;
    if (device.native) {
      const executor = createPlanExecutor(device.native, device.tracker);
      executor.ensurePipeline('bgra8unorm');
      const target = device.native.createTexture({ size: [64, 64], format: 'bgra8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT });
      const rec = device.tracker.track('texture', 'cycle');
      const doc = projectWithSolids([{ x: 0, y: 0 }]);
      const ev = evaluateFrame(doc, 0);
      if (ev.ok) {
        const c = compileFrame(ev.frame);
        if (c.ok) executor.execute(c.plan, { texture: target, view: target.createView(), width: 64, height: 64 });
      }
      executor.dispose();
      target.destroy();
      device.tracker.release(rec);
    }
    const after = device.tracker.stats();
    const out = { before, after: after.alive, created: after.created, disposed: after.disposed };
    device.destroy();
    return out;
  },
};
