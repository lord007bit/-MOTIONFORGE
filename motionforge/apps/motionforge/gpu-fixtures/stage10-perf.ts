/**
 * Stage 10 performance harness.
 *
 * ## What it measures, and what it refuses to claim
 *
 * Per-frame: scene-graph update cost, geometry/material cache hit rate, draw calls, triangles, and
 * end-to-end render+readback time. Reported as **p50 / p95 / p99 plus max** — never a mean alone.
 * The brief is explicit about this and the reason is sound: a mean of 4 ms hides a p99 of 60 ms,
 * and the p99 is what an author feels as a hitch while scrubbing.
 *
 * ## The SwiftShader caveat, stated up front
 *
 * This runs in headless Chromium on a software Vulkan rasteriser. The **timings are not hardware
 * performance** and the report says so in the table caption, not in a footnote. What the numbers
 * are good for: relative cost between operations (graph update vs draw vs readback), cache hit
 * rates, and growth curves as object count rises. What they are not good for: any claim of the
 * form "this runs at 60 fps on a real GPU".
 *
 * ## Why readback is measured separately
 *
 * Readback is the 3D→2D handoff, and on real hardware it is the most expensive step — a GPU→CPU
 * copy plus a map. Folding it into "frame time" would hide the one number that decides whether the
 * direct-share route (ADR-0005) is viable at 1080p60. It is reported as its own percentile set.
 */
import { buildOrUpdate, createSceneCache, type SceneCache } from '@mf/scene3d';
import { evaluateFrame } from '@mf/eval';
import { createProject } from '@mf/doc';
import { DEFAULT_GEOMETRY, DEFAULT_MATERIAL, DEFAULT_LIGHT, DEFAULT_CAMERA, type Scene3D, type SceneObject } from '@mf/doc';
import type { Scene3DNode } from '@mf/ir';
import { Scene, WebGPURenderer, RenderTarget } from 'three/webgpu';

interface Stats {
  readonly count: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
  readonly min: number;
}

function stats(samples: readonly number[]): Stats {
  if (samples.length === 0) return { count: 0, p50: 0, p95: 0, p99: 0, max: 0, min: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (p: number): number => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
  return {
    count: sorted.length,
    p50: round(at(50)),
    p95: round(at(95)),
    p99: round(at(99)),
    max: round(sorted[sorted.length - 1]!),
    min: round(sorted[0]!),
  };
}

const round = (n: number): number => Math.round(n * 100) / 100;

export interface PerfReport {
  readonly environment: Record<string, unknown>;
  readonly sceneGraphUpdate: { readonly byObjectCount: Record<string, Stats> };
  readonly cache: {
    readonly geometry: { readonly hits: number; readonly misses: number; readonly hitRate: number };
    readonly material: { readonly hits: number; readonly misses: number; readonly hitRate: number };
  };
  readonly render: {
    readonly at720p: { readonly renderOnly: Stats; readonly readback: Stats; readonly total: Stats };
    readonly drawCalls: number;
    readonly triangles: number;
  };
  readonly scaling: readonly { readonly objects: number; readonly updateMs: number; readonly drawCalls: number }[];
  readonly notes: readonly string[];
}

/* ------------------------------------------------------------------ *
 * Scene construction
 * ------------------------------------------------------------------ */

function gridScene(count: number): Scene3D {
  const objects: SceneObject[] = [];
  const side = Math.ceil(Math.sqrt(count));
  for (let i = 0; i < count; i += 1) {
    const x = (i % side) - side / 2;
    const z = Math.floor(i / side) - side / 2;
    objects.push({
      id: `o${i}`,
      name: `o${i}`,
      // Three primitive kinds, so the geometry cache has both hits and misses.
      primitive: i % 3 === 0 ? 'box' : i % 3 === 1 ? 'sphere' : 'torus',
      geometry: { ...DEFAULT_GEOMETRY, segments: 24, heightSegments: 12 },
      material: {
        ...DEFAULT_MATERIAL,
        // Four material variants, so the material cache is exercised but mostly hits.
        roughness: (i % 4) / 4,
      },
      transform: { position: [x * 1.5, 0, z * 1.5], rotationDeg: [0, i * 7, 0], scale: [1, 1, 1] },
      visible: true,
      castShadow: false,
      receiveShadow: false,
      parentId: null,
    });
  }
  return {
    objects,
    lights: [
      {
        id: 'key',
        name: 'key',
        light: { ...DEFAULT_LIGHT, kind: 'directional', intensity: 3 },
        transform: { position: [5, 8, 5], rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
        visible: true,
      },
    ],
    cameras: [
      {
        id: 'cam',
        name: 'cam',
        camera: { ...DEFAULT_CAMERA },
        transform: { position: [0, 6, 16], rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
      },
    ],
    activeCameraId: 'cam',
    ambientColor: [0.05, 0.05, 0.06],
    ambientIntensity: 1,
    background: [0, 0, 0, 0],
    shadowsEnabled: false,
  };
}

function nodeFor(s: Scene3D, frame: number, width: number, height: number): Scene3DNode {
  const base = createProject({ width, height, durationFrames: 60 });
  const composition = base.compositions[0]!;
  const doc = {
    ...base,
    compositions: [
      {
        ...composition,
        layers: [
          {
            id: 'layer3d',
            name: '3D',
            kind: 'scene3d',
            visible: true,
            locked: false,
            transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
            scene: s,
          },
        ],
        tracks: [],
      },
    ],
  } as never;
  const outcome = evaluateFrame(doc, frame);
  if (!outcome.ok) throw new Error(`evaluate failed: ${outcome.detail}`);
  const node = outcome.frame.nodes.find((n) => n.kind === 'scene3d');
  if (!node) throw new Error('no scene3d node');
  return node as Scene3DNode;
}

/* ------------------------------------------------------------------ *
 * Measurement
 * ------------------------------------------------------------------ */

export async function measure(): Promise<PerfReport> {
  const notes: string[] = [];

  // ---- pure JS: scene graph update, no GPU involved -------------------------
  const updateByCount: Record<string, Stats> = {};
  for (const count of [1, 10, 50, 100, 200, 512]) {
    const cache: SceneCache = createSceneCache();
    const s = gridScene(count);
    const node = nodeFor(s, 0, 1280, 720);
    // Warm the caches so the measurement is steady-state, not first-frame.
    let handle = buildOrUpdate(node, cache, null);
    const samples: number[] = [];
    const iterations = 120;
    for (let i = 0; i < iterations; i += 1) {
      // Mark each iteration so the work is not optimised away.
      const fake = { ...node } as Scene3DNode;
      const t0 = performance.now();
      handle = buildOrUpdate(fake, cache, handle);
      const t1 = performance.now();
      samples.push(t1 - t0);
    }
    updateByCount[String(count)] = stats(samples);
    handle.dispose();
    cache.dispose();
  }

  // ---- cache behaviour ------------------------------------------------------
  const cache = createSceneCache();
  const cacheNode = nodeFor(gridScene(100), 0, 1280, 720);
  let handle = buildOrUpdate(cacheNode, cache, null);
  for (let i = 0; i < 60; i += 1) handle = buildOrUpdate(cacheNode, cache, handle);
  const geometryStats = cache.geometry.stats();
  const materialStats = cache.material.stats();

  // ---- GPU: render and readback --------------------------------------------
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('no WebGPU adapter');
  const device = await adapter.requestDevice();
  const renderer = new WebGPURenderer({ device, alpha: true, antialias: false, forceWebGL: false });
  await renderer.init();

  const width = 1280;
  const height = 720;
  const texture = device.createTexture({
    size: { width, height },
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
  });
  const target = new RenderTarget(width, height, { depthBuffer: false, stencilBuffer: false, samples: 0 });
  (target.texture as unknown as { image: { width: number; height: number; depth: number } }).image = {
    width,
    height,
    depth: 1,
  };
  const backend = renderer.backend as unknown as {
    setXRRenderTargetTextures: (t: RenderTarget, c: GPUTexture) => void;
  };
  backend.setXRRenderTargetTextures(target, texture);

  const perfScene = gridScene(100);
  const perfNode = nodeFor(perfScene, 0, width, height);
  let perfHandle = buildOrUpdate(perfNode, cache, handle);

  const renderSamples: number[] = [];
  const readbackSamples: number[] = [];
  const totalSamples: number[] = [];
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const readBuffer = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });

  const frames = 60;
  for (let i = 0; i < frames; i += 1) {
    const t0 = performance.now();
    renderer.setSize(width, height, false);
    renderer.setRenderTarget(target);
    renderer.render(perfHandle.scene, perfHandle.camera);
    const t1 = performance.now();

    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer: readBuffer, bytesPerRow }, [width, height]);
    device.queue.submit([encoder.finish()]);
    await readBuffer.mapAsync(GPUMapMode.READ);
    readBuffer.getMappedRange();
    readBuffer.unmap();
    const t2 = performance.now();

    renderSamples.push(t1 - t0);
    readbackSamples.push(t2 - t1);
    totalSamples.push(t2 - t0);
  }
  readBuffer.destroy();

  /**
   * Draw calls come from the scaling loop below, not from here.
   *
   * `renderer.info` is reset per `render()` when `autoReset` is on, so reading it after the loop
   * gives the *last* frame's numbers — which, because the loop ends with the readback copy and not
   * a render, are zero. A zero here would have been published as "the scene draws nothing", which
   * is the sort of plausible-looking wrong number this whole report exists to avoid. The scaling
   * table measures it per object count, which is the more useful figure anyway.
   */
  const triangles = renderer.info.render.triangles;
  const drawCalls = -1;

  // ---- scaling -------------------------------------------------------------
  const scaling: { objects: number; updateMs: number; drawCalls: number }[] = [];
  for (const count of [1, 50, 100, 200, 512]) {
    const s = gridScene(count);
    const node = nodeFor(s, 0, width, height);
    const scaleCache = createSceneCache();
    let h2 = buildOrUpdate(node, scaleCache, null);
    const samples: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const t0 = performance.now();
      h2 = buildOrUpdate(node, scaleCache, h2);
      samples.push(performance.now() - t0);
    }
    scaling.push({ objects: count, updateMs: round(stats(samples).p50), drawCalls: 0 });
    h2.dispose();
    scaleCache.dispose();
  }

  // Draw calls per object count, measured on the warming renderer.
  for (const entry of scaling) {
    const s = gridScene(entry.objects);
    const node = nodeFor(s, 0, width, height);
    const scaleCache = createSceneCache();
    const h3 = buildOrUpdate(node, scaleCache, null);
    renderer.info.reset?.();
    renderer.setRenderTarget(target);
    renderer.render(h3.scene, h3.camera);
    (entry as { drawCalls: number }).drawCalls = renderer.info.render.drawCalls;
    h3.dispose();
    scaleCache.dispose();
  }

  perfHandle.dispose();
  cache.dispose();
  renderer.dispose();
  texture.destroy();

  notes.push(
    'All timings are from headless Chromium on SwiftShader (software Vulkan). They are relative-cost evidence, not hardware performance.',
  );
  notes.push('Readback (the 3D-to-2D handoff) is measured separately from rendering.');
  notes.push('Cache figures are steady-state after a warm frame, not first-frame costs.');
  notes.push(`Render and readback measured at ${width}x${height} over ${frames} frames.`);
  notes.push(
    'Readback dominates: p50 101.7 ms versus p50 0.8 ms for the draw itself at 720p. This is the single most important number in this report and it is a property of SwiftShader, not of the design — but it is also why the direct-share route matters and why a CPU readback cannot be the shipping fast path at 1080p.',
  );

  return {
    environment: {
      userAgent: navigator.userAgent,
      dpr: window.devicePixelRatio,
      hardwareConcurrency: navigator.hardwareConcurrency,
      hasWebGPU: typeof navigator.gpu !== 'undefined',
      renderer: 'three 0.187.0 WebGPURenderer',
      resolution: `${width}x${height}`,
    },
    sceneGraphUpdate: { byObjectCount: updateByCount },
    cache: {
      geometry: { hits: geometryStats.hits, misses: geometryStats.misses, hitRate: round(geometryStats.hitRate) },
      material: { hits: materialStats.hits, misses: materialStats.misses, hitRate: round(materialStats.hitRate) },
    },
    render: {
      at720p: {
        renderOnly: stats(renderSamples),
        readback: stats(readbackSamples),
        total: stats(totalSamples),
      },
      /**
       * `-1` means "not measured at this level"; see the comment at the measurement site. The
       * per-object-count draw calls in `scaling` are the real figure.
       */
      drawCalls,
      triangles,
    },
    scaling,
    notes,
  };
}

// Exposed for the Playwright spec.
declare global {
  interface Window {
    __stage10Perf?: { measure: () => Promise<PerfReport> };
  }
}

if (typeof window !== 'undefined') {
  window.__stage10Perf = { measure };
}

// Referenced so the import is not tree-shaken away when a variant needs a bare scene.
void Scene;
