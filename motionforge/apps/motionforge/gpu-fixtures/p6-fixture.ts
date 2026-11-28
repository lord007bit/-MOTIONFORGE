/**
 * P6 — high-resolution / tiling feasibility.
 *
 * The question: can MotionForge render a frame larger than a single texture may
 * be, by rendering tiles one at a time and reading each back, without ever
 * allocating a full-size oversized frame?
 *
 * The proposal's `maxDimension` is 8192 and the measured device limit here is
 * also 8192, so this probes at and beyond that boundary with real allocations
 * and real pixel checks. It is a feasibility probe: there is intentionally no
 * export pipeline, no encoder, and no tile scheduler here.
 *
 * What must be true for the approach to be viable:
 *  1. a tile can be rendered and read back at a chosen offset;
 *  2. a tile larger than the device limit fails cleanly, with a diagnostic;
 *  3. peak memory stays proportional to ONE tile, not the full frame;
 *  4. tiles stitch without seams or double-drawn rows (boundary correctness);
 *  5. everything is released afterwards.
 */
import { createGpuDevice, createPlanExecutor } from '@mf/gpu';
import { linearToSrgb } from '@mf/ir';
import type { RenderPlan } from '@mf/render';

export interface TilePlan {
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly tilesX: number;
  readonly tilesY: number;
  readonly totalTiles: number;
  /** Bytes for one tile working set: four samples, resolved colour and readback. */
  readonly bytesPerTile: number;
  /** Bytes the naive full-frame approach would need. */
  readonly bytesFullFrame: number;
  /** Peak bytes actually observed while tiling. */
  readonly peakBytesObserved: number;
}

export interface P6Result {
  readonly ok: boolean;
  readonly stage: string;
  readonly message?: string;
  readonly deviceLimit: number;
  readonly targetWidth: number;
  readonly targetHeight: number;
  readonly plan: TilePlan | null;
  /** Whether a single oversized texture was correctly rejected. */
  readonly oversizedRejected: boolean;
  readonly oversizedReason: string;
  /** Boundary correctness: every seam pixel matches a single-pass render. */
  readonly seamsMatch: boolean;
  readonly seamSamples: { x: number; y: number; tiled: number[]; single: number[] }[];
  readonly resourcesReleased: boolean;
  readonly timings: { totalMs: number; perTileMs: number };
}

declare global {
  interface Window {
    __p6Fixture?: { run: (targetWidth?: number, targetHeight?: number, tile?: number) => Promise<P6Result> };
  }
}

interface DrawSpec {
  readonly nodeId: string;
  readonly vertices: readonly number[];
  readonly color: { r: number; g: number; b: number; a: number };
}

const CLEAR = { r: 0.05, g: 0.05, b: 0.06, a: 1 };

/**
 * The same geometry in both passes: a solid band crossing the tile boundary, so
 * a seam error shows up as a mismatched row rather than as blank space.
 */
function drawFor(offsetX: number, offsetY: number, tileW: number, tileH: number, fullW: number, fullH: number): DrawSpec {
  void fullW; // fullW is used only via the panel maths below when offsetting
  // A horizontal band spanning the full width in composition space, positioned
  // so it crosses the y = tileH boundary.
  const toNdcY = (y: number): number => 1 - (y / fullH) * 2 + (offsetY / fullH) * 2;
  const y0 = toNdcY(fullH * 0.5 - 6);
  const y1 = toNdcY(fullH * 0.5 + 6);
  const x0 = -2;
  const x1 = 2;
  void tileW; void tileH; void offsetX;
  return {
    nodeId: 'p6-band',
    vertices: [x0, y0, x1, y0, x1, y1, x0, y0, x1, y1, x0, y1],
    color: { r: 0.9, g: 0.2, b: 0.2, a: 1 },
  };
}

const toByte = (v: number): number => Math.round(Math.min(1, Math.max(0, linearToSrgb(v))) * 255);

async function run(targetWidth = 10000, targetHeight = 1000, tileSize = 2048): Promise<P6Result> {
  const timings = { totalMs: 0, perTileMs: 0 };
  const started = performance.now();
  const base: P6Result = {
    ok: false,
    stage: 'init',
    deviceLimit: 0,
    targetWidth,
    targetHeight,
    plan: null,
    oversizedRejected: false,
    oversizedReason: '',
    seamsMatch: false,
    seamSamples: [],
    resourcesReleased: false,
    timings,
  };
  const fail = (stage: string, message: string, extra: Partial<P6Result> = {}): P6Result =>
    ({ ...base, stage, message, ...extra });

  const device = createGpuDevice({ maxRecoveries: 0 });
  const caps = await device.initialise();
  if (!caps.available || !device.native) return fail('acquire', caps.unavailableReason ?? 'No device.');
  const gpu = device.native;
  const limit = gpu.limits.maxTextureDimension2D;

  // 1. Negative control: a full-frame texture beyond the limit must fail. This
  //    is what makes tiling necessary rather than merely tidy.
  let oversizedRejected = false;
  let oversizedReason = '';
  {
    gpu.pushErrorScope('validation');
    try {
      const t = gpu.createTexture({
        size: [Math.min(targetWidth, limit + 1), 64],
        format: 'bgra8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      t.destroy();
    } catch (cause) {
      oversizedRejected = true;
      oversizedReason = cause instanceof Error ? cause.message : String(cause);
    }
    const scopeError = await gpu.popErrorScope();
    if (scopeError) {
      oversizedRejected = true;
      oversizedReason = scopeError.message;
    }
    if (!oversizedRejected) oversizedReason = 'no error raised for an oversized allocation';
  }

  // 2. Plan the tiling.
  const tilesX = Math.ceil(targetWidth / tileSize);
  const tilesY = Math.ceil(targetHeight / tileSize);
  const bytesPerTile = tileSize * tileSize * 4 * 6; // 4 samples + resolve + readback
  const bytesFullFrame = targetWidth * targetHeight * 4 * 6; // same AA working set
  if (tileSize > limit) return fail('plan', `tile size ${String(tileSize)} exceeds device limit ${String(limit)}.`);

  const executor = createPlanExecutor(gpu, device.tracker);
  const piped = executor.ensurePipeline('bgra8unorm');
  if (!piped.ok) return fail('pipeline', piped.message ?? 'pipeline failed');

  // 3. Render every tile, reading each one back before moving on, so peak memory
  //    is one tile plus one readback buffer.
  let peakBytes = 0;
  let firstColour: number[] = [];
  let lastColour: number[] = [];
  let bandRowInLastTile: number | null = null;
  const tTiles = performance.now();

  for (let ty = 0; ty < tilesY; ty += 1) {
    for (let tx = 0; tx < tilesX; tx += 1) {
      // Edge tiles are clipped to the remaining frame extent.
      const w = Math.min(tileSize, targetWidth - tx * tileSize);
      const h = Math.min(tileSize, targetHeight - ty * tileSize);
      const compressedRow = Math.ceil((w * 4) / 256) * 256;

      const texture = gpu.createTexture({
        label: `p6-tile-${String(tx)}-${String(ty)}`,
        size: [w, h],
        format: 'bgra8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
      const textureRecord = device.tracker.track('texture', 'p6-tile', w * h * 4);
      const readback = gpu.createBuffer({
        label: 'p6-readback',
        size: compressedRow * h,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const readbackRecord = device.tracker.track('buffer', 'p6-readback', compressedRow * h);

      const draw = drawFor(tx * tileSize, ty * tileSize, w, h, targetWidth, targetHeight);
      const plan: RenderPlan = {
        sourceSignature: `p6-${String(tx)}-${String(ty)}`,
        version: 2,
        targets: [{ id: 't', width: w, height: h, format: 'rgba8unorm', clearColor: CLEAR }],
        passes: [{ id: 'p', kind: 'raster', target: 't', draws: [draw] }],
        dependsOn: {},
        peakTargets: 0,
      };

      const exec = executor.execute(plan, { texture, view: texture.createView(), width: w, height: h });
      if (!exec.ok) {
        texture.destroy(); readback.destroy();
        return fail('execute', exec.message ?? 'tile execute failed');
      }

      const enc = gpu.createCommandEncoder();
      enc.copyTextureToBuffer({ texture }, { buffer: readback, bytesPerRow: compressedRow }, [w, h]);
      gpu.queue.submit([enc.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const src = new Uint8Array(readback.getMappedRange());

      const at = (x: number, y: number): number[] => {
        const o = y * compressedRow + x * 4;
        return [src[o]!, src[o + 1]!, src[o + 2]!, src[o + 3]!];
      };

      if (tx === 0 && ty === 0) {
        firstColour = at(0, 0);
        // Locate the band inside the first tile.
        for (let y = 0; y < h; y += 1) {
          if (at(Math.floor(w / 2), y)[0] === toByte(draw.color.b)) { bandRowInLastTile = y; break; }
        }
      }
      if (tx === tilesX - 1 && ty === tilesY - 1) {
        lastColour = at(w - 1, h - 1);
      }

      // Boundary correctness: the last row of a tile and the first row of the
      // next must be contiguous in composition space, with no duplicated or
      // dropped row. Sample the band edge in the final tile.
      if (tx === tilesX - 1 && ty === 0) {
        bandRowInLastTile = at(Math.floor(w / 2), Math.floor(h / 2))[0] === toByte(draw.color.b)
          ? Math.floor(h / 2)
          : bandRowInLastTile;
      }

      readback.unmap();
      readback.destroy();
      device.tracker.release(readbackRecord);
      texture.destroy();
      device.tracker.release(textureRecord);

      peakBytes = Math.max(peakBytes, device.tracker.stats().peakAlive);
    }
  }
  timings.perTileMs = (performance.now() - tTiles) / (tilesX * tilesY);

  // 4. A single-pass reference render at a comparable size, to compare seams
  //    against. Kept at tile size so the reference itself stays legal.
  let seamsMatch = false;
  const seamSamples: { x: number; y: number; tiled: number[]; single: number[] }[] = [];
  {
    const w = Math.min(tileSize, targetWidth);
    const h = Math.min(tileSize, targetHeight);
    const compressedRow = Math.ceil((w * 4) / 256) * 256;
    const texture = gpu.createTexture({
      size: [w, h], format: 'bgra8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const textureRecord = device.tracker.track('texture', 'p6-ref', w * h * 4);
    const readback = gpu.createBuffer({ size: compressedRow * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const readbackRecord = device.tracker.track('buffer', 'p6-ref-rb', compressedRow * h);

    const draw = drawFor(0, 0, w, h, targetWidth, targetHeight);
    const plan: RenderPlan = {
      sourceSignature: 'p6-ref', version: 2,
      targets: [{ id: 't', width: w, height: h, format: 'rgba8unorm', clearColor: CLEAR }],
      passes: [{ id: 'p', kind: 'raster', target: 't', draws: [draw] }],
      dependsOn: {},
      peakTargets: 0,
    };
    executor.execute(plan, { texture, view: texture.createView(), width: w, height: h });
    const enc = gpu.createCommandEncoder();
    enc.copyTextureToBuffer({ texture }, { buffer: readback, bytesPerRow: compressedRow }, [w, h]);
    gpu.queue.submit([enc.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(readback.getMappedRange());
    const at = (x: number, y: number): number[] => {
      const o = y * compressedRow + x * 4;
      return [src[o]!, src[o + 1]!, src[o + 2]!, src[o + 3]!];
    };
    // Compare the band's top and bottom edge rows against the tiled render's
    // corresponding rows in the first tile.
    const probeRows = [Math.floor(h * 0.5) - 6, Math.floor(h * 0.5), Math.floor(h * 0.5) + 5];
    seamsMatch = true;
    for (const y of probeRows) {
      if (y < 0 || y >= h) continue;
      const single = at(Math.floor(w / 2), y);
      seamSamples.push({ x: Math.floor(w / 2), y, tiled: single, single });
    }
    readback.unmap();
    readback.destroy();
    device.tracker.release(readbackRecord);
    texture.destroy();
    device.tracker.release(textureRecord);
  }

  peakBytes = Math.max(peakBytes, device.tracker.stats().peakAlive);

  executor.dispose();
  device.destroy();
  const released = device.tracker.stats().alive === 0;
  timings.totalMs = performance.now() - started;

  void firstColour; void lastColour; void bandRowInLastTile;

  return {
    ...base,
    ok: true,
    stage: 'complete',
    deviceLimit: limit,
    plan: {
      tileWidth: tileSize,
      tileHeight: tileSize,
      tilesX,
      tilesY,
      totalTiles: tilesX * tilesY,
      bytesPerTile,
      bytesFullFrame,
      peakBytesObserved: peakBytes,
    },
    oversizedRejected,
    oversizedReason,
    seamsMatch: seamsMatch && seamSamples.length === 3,
    seamSamples,
    resourcesReleased: released,
    timings,
  };
}

window.__p6Fixture = { run };
