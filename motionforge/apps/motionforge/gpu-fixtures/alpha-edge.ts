/**
 * Alpha-edge and DPR evidence generator.
 *
 * Renders real content on a real device, reads the actual pixels back, and emits
 * magnified crops. Nothing here draws an illustration: every pixel comes from
 * `copyTextureToBuffer` after a real pipeline execution, so the evidence cannot
 * flatter the renderer.
 *
 * Output is written as PNG data URLs that the Playwright spec saves to disk.
 */
import { createGpuDevice, createPlanExecutor } from '@mf/gpu';
import type { RenderPlan } from '@mf/render';

export interface AlphaEdgeEvidence {
  readonly ok: boolean;
  readonly message?: string | undefined;
  readonly width: number;
  readonly height: number;
  /** Raw RGBA bytes of the rendered frame, row-major, after BGRA→RGBA swap. */
  readonly pixels: number[];
  /** Base64 PNG of the full frame at 1:1. */
  readonly fullPng: string;
  /** Base64 PNG of the edge crop magnified 4x with nearest-neighbour. */
  readonly edgePng: string;
  /** Sampled rows across the alpha edge: premultiplied values. */
  readonly edgeSamples: readonly { x: number; rgba: number[] }[];
}

declare global {
  interface Window {
    __alphaEdge?: { run: () => Promise<AlphaEdgeEvidence> };
  }
}

const W = 96;
const H = 64;
const CLEAR = { r: 0.9, g: 0.9, b: 0.9, a: 1 };

/**
 * A half-opacity red quad whose right edge lands on a fractional pixel boundary.
 *
 * The fractional edge is the point: it is where premultiplication, blending and
 * sRGB encoding are all visible at once, so a crop of it is a real check rather
 * than a picture of a rectangle.
 */
function buildPlan(): RenderPlan {
  // Composition pixels 0..37.5 horizontally — a deliberate half-pixel edge.
  const toNdcX = (x: number): number => (x / W) * 2 - 1;
  const toNdcY = (y: number): number => 1 - (y / H) * 2;
  const x0 = toNdcX(8);
  const x1 = toNdcX(37.5);
  const y0 = toNdcY(16);
  const y1 = toNdcY(48);
  return {
    sourceSignature: 'alpha-edge',
    version: 2,
    targets: [{ id: 't', width: W, height: H, format: 'rgba8unorm', clearColor: CLEAR }],
    passes: [{
      id: 'p',
      kind: 'raster',
      target: 't',
      draws: [{
        nodeId: 'alpha-rect',
        vertices: [x0, y0, x1, y0, x1, y1, x0, y0, x1, y1, x0, y1],
        // Premultiplied linear red at 50%: rgb = 0.5, a = 0.5.
        color: { r: 0.5, g: 0, b: 0, a: 0.5 },
      }],
    }],
    dependsOn: {},
    peakTargets: 0,
  };
}

/** Encode raw RGBA bytes as a PNG via a canvas, honouring exact pixel values. */
function toPng(pixels: number[], width: number, height: number, scale = 1): string {
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable for PNG encoding');

  const src = document.createElement('canvas');
  src.width = width;
  src.height = height;
  const srcCtx = src.getContext('2d');
  if (!srcCtx) throw new Error('2d context unavailable for pixel staging');
  const image = srcCtx.createImageData(width, height);
  for (let i = 0; i < pixels.length; i += 1) image.data[i] = pixels[i]!;
  srcCtx.putImageData(image, 0, 0);

  // Nearest-neighbour so magnification does not invent intermediate colours:
  // the evidence must show the pixels that were actually rendered.
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(src, 0, 0, width, height, 0, 0, width * scale, height * scale);
  return canvas.toDataURL('image/png');
}

async function run(): Promise<AlphaEdgeEvidence> {
  const device = createGpuDevice({ maxRecoveries: 0 });
  const caps = await device.initialise();
  if (!caps.available || !device.native) {
    return {
      ok: false, message: caps.unavailableReason ?? 'no device', width: 0, height: 0,
      pixels: [], fullPng: '', edgePng: '', edgeSamples: [],
    };
  }
  const gpu = device.native;

  const format = 'bgra8unorm' as const;
  const texture = gpu.createTexture({
    size: [W, H], format,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const texRecord = device.tracker.track('texture', 'alpha-target', W * H * 4);
  const bytesPerRow = Math.ceil((W * 4) / 256) * 256;
  const readback = gpu.createBuffer({
    size: bytesPerRow * H,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const rbRecord = device.tracker.track('buffer', 'alpha-readback', bytesPerRow * H);

  const executor = createPlanExecutor(gpu, device.tracker);
  const piped = executor.ensurePipeline(format);
  if (!piped.ok) {
    return { ok: false, message: piped.message, width: 0, height: 0, pixels: [], fullPng: '', edgePng: '', edgeSamples: [] };
  }
  const executed = executor.execute(buildPlan(), { texture, view: texture.createView(), width: W, height: H });
  if (!executed.ok) {
    return { ok: false, message: executed.message, width: 0, height: 0, pixels: [], fullPng: '', edgePng: '', edgeSamples: [] };
  }

  const enc = gpu.createCommandEncoder();
  enc.copyTextureToBuffer({ texture }, { buffer: readback, bytesPerRow }, [W, H]);
  gpu.queue.submit([enc.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  const src = new Uint8Array(readback.getMappedRange());

  // BGRA → RGBA.
  const pixels: number[] = new Array<number>(W * H * 4);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const s = y * bytesPerRow + x * 4;
      const d = (y * W + x) * 4;
      pixels[d] = src[s + 2]!;
      pixels[d + 1] = src[s + 1]!;
      pixels[d + 2] = src[s]!;
      pixels[d + 3] = src[s + 3]!;
    }
  }

  // Sample a horizontal run across the right edge at mid-height.
  const midY = Math.floor(H / 2);
  const edgeSamples: { x: number; rgba: number[] }[] = [];
  for (let x = 34; x <= 41; x += 1) {
    const o = (midY * W + x) * 4;
    edgeSamples.push({ x, rgba: [pixels[o]!, pixels[o + 1]!, pixels[o + 2]!, pixels[o + 3]!] });
  }

  readback.unmap();
  readback.destroy();
  device.tracker.release(rbRecord);
  texture.destroy();
  device.tracker.release(texRecord);
  executor.dispose();

  const fullPng = toPng(pixels, W, H, 1);

  // Crop a 18x18 region straddling the edge and magnify 4x → 72x72.
  const cropX = 30;
  const cropY = 32;
  const cropW = 18;
  const cropH = 18;
  const crop: number[] = [];
  for (let y = cropY; y < cropY + cropH; y += 1) {
    for (let x = cropX; x < cropX + cropW; x += 1) {
      const o = (y * W + x) * 4;
      crop.push(pixels[o]!, pixels[o + 1]!, pixels[o + 2]!, pixels[o + 3]!);
    }
  }
  const edgePng = toPng(crop, cropW, cropH, 4);

  device.destroy();

  return { ok: true, width: W, height: H, pixels, fullPng, edgePng, edgeSamples };
}

window.__alphaEdge = { run };
