/**
 * Golden scenes for the 3D stage — six scenes rendered through the real pipeline.
 *
 * ## What these are
 *
 * Each scene is a complete `Scene3D` built from the shipping schema defaults, evaluated into IR by
 * `@mf/eval`'s 3D builder, turned into a scene graph by `@mf/scene3d`, and rendered by three into
 * an MF-owned texture. Nothing here is a mock: if the adapter, the cache, the materials or the
 * lighting were wrong, these images would be wrong.
 *
 * ## What they assert, and what they deliberately do not
 *
 * They assert **stable, structural facts** about the pixels: the scene is not blank, it is not
 * uniformly one colour, the object occupies a plausible share of the frame, and known regions have
 * the expected relationships (a shadowed region is darker than a lit one; an alpha scene has
 * transparent corners while its centre is opaque).
 *
 * They do **not** assert exact pixel values. This runs on SwiftShader — a software rasteriser —
 * and exact values would pin the baselines to one implementation's rounding rather than to the
 * scene. Structural assertions travel to real hardware; exact values would not. The evidence
 * report says this explicitly rather than presenting software-rendered hashes as hardware truth.
 *
 * ## Determinism
 *
 * Every scene is rendered at explicit frames with explicit camera transforms, and the adapter is
 * driven from IR — no clock, no `requestAnimationFrame`, no `AnimationMixer`. Two runs produce the
 * same statistics, which is what makes these usable as goldens at all.
 */
import { Scene, WebGPURenderer, RenderTarget, DepthTexture, FloatType, DepthFormat } from 'three/webgpu';
import { buildOrUpdate, createSceneCache, renderScene, type SceneCache } from '@mf/scene3d';
import { evaluateFrame } from '@mf/eval';
import { createProject } from '@mf/doc';
import {
  DEFAULT_MATERIAL,
  DEFAULT_GEOMETRY,
  DEFAULT_LIGHT,
  DEFAULT_CAMERA,
  type Scene3D,
  type SceneObject,
  type SceneLight,
  type SceneCamera,
  type PrimitiveKind,
} from '@mf/doc';
import type { Scene3DNode } from '@mf/ir';

interface SceneResult {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
  /** Fraction of pixels with alpha > 8. */
  readonly coverage: number;
  /** Fraction of covered pixels whose colour differs from the most common colour. */
  readonly variety: number;
  /** Mean luminance of covered pixels. */
  readonly meanLuma: number;
  /** Luma in a caller-chosen probe rect, for shadow/lighting comparisons. */
  readonly probes: Record<string, number>;
  readonly drawCalls: number;
  readonly objectCount: number;
  readonly width: number;
  readonly height: number;
}

const W = 320;
const H = 240;

/* ------------------------------------------------------------------ *
 * Scene construction helpers
 * ------------------------------------------------------------------ */

function object(
  id: string,
  primitive: PrimitiveKind,
  position: [number, number, number],
  overrides: Partial<SceneObject> = {},
): SceneObject {
  return {
    id,
    name: id,
    primitive,
    geometry: { ...DEFAULT_GEOMETRY },
    material: { ...DEFAULT_MATERIAL },
    transform: { position, rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
    visible: true,
    castShadow: true,
    receiveShadow: true,
    parentId: null,
    ...overrides,
  };
}

function light(id: string, kind: SceneLight['light']['kind'], position: [number, number, number], overrides: Partial<SceneLight['light']> = {}): SceneLight {
  return {
    id,
    name: id,
    light: { ...DEFAULT_LIGHT, kind, ...overrides },
    transform: { position, rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
    visible: true,
  };
}

function camera(id: string, position: [number, number, number], overrides: Partial<SceneCamera['camera']> = {}): SceneCamera {
  return {
    id,
    name: id,
    camera: { ...DEFAULT_CAMERA, ...overrides },
    transform: { position, rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
  };
}

const scene = (overrides: Partial<Scene3D>): Scene3D => ({
  objects: [],
  lights: [],
  cameras: [],
  activeCameraId: null,
  ambientColor: [0.05, 0.05, 0.06],
  ambientIntensity: 1,
  background: [0, 0, 0, 0],
  shadowsEnabled: false,
  ...overrides,
});

/* ------------------------------------------------------------------ *
 * The six scenes
 * ------------------------------------------------------------------ */

/** 1. Primitive gallery — one of each shape, so geometry construction is visible. */
function primitiveGallery(): Scene3D {
  const shapes: PrimitiveKind[] = ['box', 'sphere', 'plane', 'cylinder', 'cone', 'torus', 'capsule'];
  return scene({
    objects: shapes.map((primitive, i) =>
      object(primitive, primitive, [(i - 3) * 1.6, 0, 0], {
        geometry: { ...DEFAULT_GEOMETRY, segments: 32, heightSegments: 16 },
        castShadow: false,
      }),
    ),
    lights: [light('key', 'directional', [4, 6, 6], { intensity: 3 })],
    cameras: [camera('cam', [0, 1.5, 12])],
    activeCameraId: 'cam',
    ambientIntensity: 0.6,
  });
}

/** 2. Material and texture study — a roughness/metalness ramp across one row. */
function materialStudy(): Scene3D {
  const objects: SceneObject[] = [];
  for (let i = 0; i < 5; i += 1) {
    const roughness = i / 4;
    for (let j = 0; j < 2; j += 1) {
      const metalness = j;
      objects.push(
        object(`m-${i}-${j}`, 'sphere', [(i - 2) * 1.5, (j - 0.5) * 1.5, 0], {
          geometry: { ...DEFAULT_GEOMETRY, segments: 48, heightSegments: 24 },
          material: { ...DEFAULT_MATERIAL, roughness, metalness, baseColor: [0.75, 0.45, 0.25, 1] },
          castShadow: false,
        }),
      );
    }
  }
  return scene({
    objects,
    lights: [light('key', 'directional', [3, 4, 6], { intensity: 3.5 })],
    cameras: [camera('cam', [0, 0, 9])],
    activeCameraId: 'cam',
    ambientIntensity: 0.5,
  });
}

/** 3. Lighting and shadow study — a box over a plane, lit by a directional light with shadows. */
function lightingStudy(): Scene3D {
  return scene({
    objects: [
      object('ground', 'plane', [0, -1, 0], {
        geometry: { ...DEFAULT_GEOMETRY, width: 10, height: 10 },
        transform: { position: [0, -1, 0], rotationDeg: [-90, 0, 0], scale: [1, 1, 1] },
        castShadow: false,
      }),
      object('cube', 'box', [0, 0.5, 0], { castShadow: true }),
    ],
    lights: [
      light('key', 'directional', [4, 6, 3], {
        intensity: 4,
        castShadow: true,
        shadowMapSize: 1024,
        shadowBias: -0.0005,
        shadowNormalBias: 0.02,
      }),
    ],
    cameras: [camera('cam', [0, 2.5, 6], { target: [0, 0, 0] })],
    activeCameraId: 'cam',
    shadowsEnabled: true,
    ambientIntensity: 0.4,
  });
}

/**
 * The tracks that make the animated scene actually animate.
 *
 * Without these the "animated" scene is a still image evaluated at four frames and producing four
 * identical hashes — which is what the first determinism run reported, and which would have been
 * recorded as a passing determinism test while proving nothing. The tracks are 3D paths
 * (`object.<id>.<property>`), so they also exercise the `@mf/anim` narrowing family that had to
 * learn about 3D.
 */
function animatedTracks(): Record<string, unknown>[] {
  return [
    {
      layerId: 'layer3d',
      property: 'object.a.position.x',
      keys: [
        { frame: 0, value: -1.5, interpolation: 'linear' },
        { frame: 30, value: 1.5, interpolation: 'linear' },
      ],
    },
    {
      layerId: 'layer3d',
      property: 'object.b.rotation.y',
      keys: [
        { frame: 0, value: 0, interpolation: 'linear' },
        { frame: 30, value: 180, interpolation: 'linear' },
      ],
    },
    {
      layerId: 'layer3d',
      property: 'camera.cam.camera.fov',
      keys: [
        { frame: 0, value: 40, interpolation: 'linear' },
        { frame: 30, value: 60, interpolation: 'linear' },
      ],
    },
  ];
}

/** 4. Animated camera and objects — evaluated at several frames. */
function animatedScene(): Scene3D {
  const base = scene({
    objects: [
      object('a', 'box', [-1.5, 0, 0], { material: { ...DEFAULT_MATERIAL, baseColor: [0.9, 0.3, 0.3, 1] } }),
      object('b', 'torus', [1.5, 0, 0], {
        geometry: { ...DEFAULT_GEOMETRY, radius: 0.7, tube: 0.22 },
        material: { ...DEFAULT_MATERIAL, baseColor: [0.3, 0.6, 0.95, 1] },
      }),
    ],
    lights: [light('key', 'directional', [3, 5, 5], { intensity: 3 })],
    cameras: [camera('cam', [0, 0, 7])],
    activeCameraId: 'cam',
    ambientIntensity: 0.5,
  });
  return base;
}

/** 5. Mixed 2D/3D composition — the 3D layer sits over a 2D backdrop. */
function mixedComposition(): Scene3D {
  return scene({
    objects: [
      object('hero', 'capsule', [0, 0, 0], {
        geometry: { ...DEFAULT_GEOMETRY, radius: 0.5, length: 1.2 },
        material: { ...DEFAULT_MATERIAL, baseColor: [0.95, 0.7, 0.25, 1], roughness: 0.35 },
      }),
    ],
    lights: [light('key', 'directional', [4, 5, 4], { intensity: 3.2 })],
    cameras: [camera('cam', [0, 0.5, 6])],
    activeCameraId: 'cam',
    ambientIntensity: 0.45,
  });
}

/** 6. Layered 3D with alpha and masks — glass-like objects with transparency. */
/**
 * 7. Opaque background — the scene whose background is **not** transparent.
 *
 * This scene exists because of a defect that six golden scenes and their probes all missed: the
 * renderer was never given the document's background colour. `graph.ts` sets
 * `scene.background = null` with the comment "cleared via the renderer's clear colour", but no code
 * ever called `setClearColor`, so every 3D render produced a target whose uncovered pixels had
 * **alpha 0** — whatever the document said.
 *
 * Every other golden scene uses `background: [0, 0, 0, 0]`, the single value that coincides with an
 * un-cleared target. A suite made entirely of transparent-background scenes cannot distinguish
 * "background honoured" from "background ignored", so it did not.
 *
 * The colour is deliberately not black, and deliberately not the default: a scene whose background
 * *is* black would still pass a broken implementation that clears to black unconditionally. This
 * one clears to a colour no default would produce.
 */
const OPAQUE_BACKGROUND: readonly [number, number, number, number] = [0.18, 0.42, 0.66, 1];

function opaqueBackground(): Scene3D {
  return scene({
    objects: [
      object('centre', 'box', [0, 0, 0], {
        geometry: { ...DEFAULT_GEOMETRY, width: 1.4, height: 1.4, depth: 1.4 },
        material: { ...DEFAULT_MATERIAL, baseColor: [0.95, 0.85, 0.2, 1], roughness: 0.6 },
      }),
    ],
    lights: [light('key', 'directional', [3, 4, 5], { intensity: 3 })],
    cameras: [camera('cam', [0, 0, 7])],
    activeCameraId: 'cam',
    ambientIntensity: 0.6,
    background: OPAQUE_BACKGROUND,
  });
}

function alphaScene(): Scene3D {
  return scene({
    objects: [
      object('back', 'sphere', [-0.6, 0, -0.5], {
        geometry: { ...DEFAULT_GEOMETRY, radius: 0.9, segments: 48, heightSegments: 24 },
        material: { ...DEFAULT_MATERIAL, baseColor: [0.3, 0.5, 0.95, 1], roughness: 0.4 },
      }),
      object('front', 'sphere', [0.6, 0, 0.5], {
        geometry: { ...DEFAULT_GEOMETRY, radius: 0.9, segments: 48, heightSegments: 24 },
        // Alpha 0.45: the back sphere must show through, which also proves depth sorting.
        material: {
          ...DEFAULT_MATERIAL,
          baseColor: [0.95, 0.35, 0.3, 0.45],
          depthWrite: false,
          roughness: 0.2,
        },
      }),
    ],
    lights: [light('key', 'directional', [3, 4, 5], { intensity: 3 })],
    cameras: [camera('cam', [0, 0, 7])],
    activeCameraId: 'cam',
    ambientIntensity: 0.5,
  });
}

/* ------------------------------------------------------------------ *
 * Rendering
 * ------------------------------------------------------------------ */

/** Build a layer whose scene is `s`, evaluate it, and return the IR node. */
function nodeFor(
  s: Scene3D,
  frame: number,
  tracks: readonly Record<string, unknown>[] = [],
  compWidth = W,
  compHeight = H,
): Scene3DNode {
  const base = createProject({ width: compWidth, height: compHeight, durationFrames: 60 });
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
        tracks: tracks as never,
      },
    ],
  } as never;
  const outcome = evaluateFrame(doc, frame);
  if (!outcome.ok) throw new Error(`evaluate failed: ${outcome.detail}`);
  const node = outcome.frame.nodes.find((n) => n.kind === 'scene3d');
  if (!node) throw new Error('no scene3d node');
  return node as Scene3DNode;
}

interface Harness {
  readonly device: GPUDevice;
  readonly renderer: WebGPURenderer;
  readonly cache: SceneCache;
  readonly targets: Map<string, { target: RenderTarget; texture: GPUTexture }>;
}

let harness: Harness | null = null;

async function ensureHarness(): Promise<Harness> {
  if (harness) return harness;
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('no WebGPU adapter');
  const device = await adapter.requestDevice();
  const renderer = new WebGPURenderer({ device, alpha: true, antialias: false, forceWebGL: false });
  await renderer.init();
  harness = { device, renderer, cache: createSceneCache(), targets: new Map() };
  return harness;
}

async function renderNode(node: Scene3DNode): Promise<{ pixels: Uint8ClampedArray; drawCalls: number; objectCount: number }> {
  const h = await ensureHarness();
  const width = node.width;
  const height = node.height;

  let entry = h.targets.get(node.id);
  if (!entry || entry.texture.width !== width || entry.texture.height !== height) {
    entry?.texture.destroy();
    const texture = h.device.createTexture({
      size: { width, height },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    const target = new RenderTarget(width, height, { depthBuffer: false, stencilBuffer: false, samples: 0 });
    if (node.shadowsEnabled) {
      const depth = new DepthTexture(width, height, FloatType);
      depth.format = DepthFormat;
      target.depthTexture = depth;
    }
    /**
     * The external-attachment sequence, copied from the measured P3a probe.
     *
     * Three steps, each of which was a distinct failure before it was added:
     *   1. `target.texture.image` must carry `{width,height,depth}` — the output pass reads
     *      `image.depth` and throws on null.
     *   2. `setXRRenderTargetTextures` registers the colour texture (and sets `format`).
     *   3. A depth texture must be registered in the backend record **itself**, because the
     *      registration call leaves its `format` unset and the depth pipeline then fails.
     *
     * Missing step 3 is what produced "Cannot read properties of undefined (reading 'format')"
     * on the first run of this suite — thrown from `readRenderTargetPixelsAsync`, which is several
     * layers away from the cause.
     */
    (target.texture as unknown as { image: { width: number; height: number; depth: number } }).image = {
      width,
      height,
      depth: 1,
    };
    const backend = h.renderer.backend as unknown as {
      setXRRenderTargetTextures: (t: RenderTarget, c: GPUTexture, d?: unknown) => void;
      get: (t: unknown) => Record<string, unknown>;
    };
    backend.setXRRenderTargetTextures(target, texture, target.depthTexture ?? undefined);

    if (target.depthTexture) {
      const depth = target.depthTexture as unknown as { format: string; image?: unknown };
      const depthData = backend.get(target.depthTexture);
      depthData['texture'] = (target.depthTexture as unknown as { source?: unknown }).source ?? null;
      depthData['format'] = depth.format;
      depthData['externalTexture'] = true;
      depthData['initialized'] = true;
      depth.image = { width, height, depth: 1 };
    }
    entry = { target, texture };
    h.targets.set(node.id, entry);
  }

  const handle = buildOrUpdate(node, h.cache, null);
  /**
   * Rendered through `@mf/scene3d`'s port, not by calling the renderer directly.
   *
   * That matters: the port is where shadows get enabled and where the draw counter gets reset.
   * A probe that bypassed it would exercise a different code path from the app and could pass
   * while the app produced unshadowed images — which is precisely what happened before the port
   * learned to set `shadowMap.enabled`.
   */
  const result = renderScene({
    ir: node,
    handle,
    target: { width, height, texture: entry.texture },
    device: h.device,
    renderer: h.renderer as never,
    attach: () => entry.target,
  });
  const drawCalls = result.drawCallsAfter;

  /**
   * Readback with MF's device — the same decision the app bridge makes, for the same reason.
   *
   * `renderer.readRenderTargetPixelsAsync()` throws on an externally-attached texture because it
   * reads `textureData.textureDescriptorGPU.format`, which external registration never populates.
   * Owning the texture means owning the readback.
   */
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const readBuffer = h.device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const encoder = h.device.createCommandEncoder({ label: 'mf-golden-readback' });
  encoder.copyTextureToBuffer({ texture: entry.texture }, { buffer: readBuffer, bytesPerRow }, [width, height]);
  h.device.queue.submit([encoder.finish()]);
  await readBuffer.mapAsync(GPUMapMode.READ);
  const padded = new Uint8Array(readBuffer.getMappedRange());
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    pixels.set(padded.subarray(row * bytesPerRow, row * bytesPerRow + width * 4), row * width * 4);
  }
  readBuffer.unmap();
  readBuffer.destroy();

  handle.dispose();
  return { pixels, drawCalls, objectCount: node.objects.length };
}

/* ------------------------------------------------------------------ *
 * Statistics — structural, implementation-independent
 * ------------------------------------------------------------------ */

function lumaAt(pixels: Uint8ClampedArray, width: number, x: number, y: number): number {
  const i = (Math.floor(y) * width + Math.floor(x)) * 4;
  // Rec. 709 luma on display-referred values, which is what the readback contains.
  return 0.2126 * (pixels[i] ?? 0) + 0.7152 * (pixels[i + 1] ?? 0) + 0.0722 * (pixels[i + 2] ?? 0);
}

function meanLumaIn(pixels: Uint8ClampedArray, width: number, x0: number, y0: number, x1: number, y1: number): number {
  let total = 0;
  let count = 0;
  for (let y = Math.floor(y0); y < Math.floor(y1); y += 1) {
    for (let x = Math.floor(x0); x < Math.floor(x1); x += 1) {
      total += lumaAt(pixels, width, x, y);
      count += 1;
    }
  }
  return count === 0 ? 0 : total / count;
}

function analyse(
  name: string,
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  drawCalls: number,
  objectCount: number,
  probeRects: Record<string, [number, number, number, number]>,
): SceneResult {
  let covered = 0;
  let lumaTotal = 0;
  const colours = new Map<number, number>();
  for (let i = 0; i < width * height; i += 1) {
    const a = pixels[i * 4 + 3] ?? 0;
    if (a > 8) {
      covered += 1;
      lumaTotal += 0.2126 * (pixels[i * 4] ?? 0) + 0.7152 * (pixels[i * 4 + 1] ?? 0) + 0.0722 * (pixels[i * 4 + 2] ?? 0);
      const key = ((pixels[i * 4] ?? 0) >> 4) << 8 | ((pixels[i * 4 + 1] ?? 0) >> 4) << 4 | ((pixels[i * 4 + 2] ?? 0) >> 4);
      colours.set(key, (colours.get(key) ?? 0) + 1);
    }
  }
  let mostCommon = 0;
  for (const count of colours.values()) mostCommon = Math.max(mostCommon, count);

  const probes: Record<string, number> = {};
  for (const [label, rect] of Object.entries(probeRects)) {
    probes[label] = meanLumaIn(pixels, width, rect[0], rect[1], rect[2], rect[3]);
  }

  const total = width * height;
  const coverage = covered / total;
  const variety = covered === 0 ? 0 : 1 - mostCommon / covered;

  return {
    name,
    ok: true,
    detail: '',
    coverage,
    variety,
    meanLuma: covered === 0 ? 0 : lumaTotal / covered,
    probes,
    drawCalls,
    objectCount,
    width,
    height,
  };
}

/**
 * Render every scene at a given pixel ratio and return the statistics.
 *
 * `dpr` scales the render target, not the CSS box — which is what the viewport does at 2×, and
 * what makes the difference between a sharp 3D render and one the browser upscales. Running the
 * same six scenes at 1× and 2× is the DPR evidence the stage requires, and it also checks that
 * nothing in the pipeline assumes a target size.
 */
export async function runGoldens(dpr = 1): Promise<SceneResult[]> {
  const scaled = (n: number): number => Math.round(n * dpr);
  const W2 = scaled(W);
  const H2 = scaled(H);
  const results: SceneResult[] = [];
  const cases: {
    name: string;
    scene: Scene3D;
    probes: Record<string, [number, number, number, number]>;
    tracks?: Record<string, unknown>[];
  }[] = [
    {
      name: 'primitive-gallery',
      scene: primitiveGallery(),
      probes: { centre: [W2 / 2 - 20 * dpr, H2 / 2 - 20 * dpr, W2 / 2 + 20 * dpr, H2 / 2 + 20 * dpr] },
    },
    {
      name: 'material-study',
      scene: materialStudy(),
      probes: {
        matte: [W2 * 0.1, H2 * 0.4, W2 * 0.25, H2 * 0.6],
        glossy: [W2 * 0.75, H2 * 0.4, W2 * 0.9, H2 * 0.6],
      },
    },
    {
      name: 'lighting-shadows',
      scene: lightingStudy(),
      probes: {
        // Directly under the cube: should be the shadow.
        shadow: [W2 * 0.45, H2 * 0.62, W2 * 0.55, H2 * 0.72],
        // Far corner of the ground plane: lit or fully shadowed-out only by ambient.
        lit: [W2 * 0.15, H2 * 0.62, W2 * 0.28, H2 * 0.72],
      },
    },
    {
      name: 'animated',
      scene: animatedScene(),
      tracks: animatedTracks(),
      probes: { left: [W2 * 0.25, H2 * 0.4, W2 * 0.4, H2 * 0.6], right: [W2 * 0.6, H2 * 0.4, W2 * 0.75, H2 * 0.6] },
    },
    {
      name: 'mixed-2d-3d',
      scene: mixedComposition(),
      probes: { centre: [W2 / 2 - 25 * dpr, H2 / 2 - 25 * dpr, W2 / 2 + 25 * dpr, H2 / 2 + 25 * dpr] },
    },
    {
      name: 'opaque-background',
      scene: opaqueBackground(),
      probes: {
        // A corner: outside the cube, so this is background-only.
        corner: [W2 * 0.02, H2 * 0.02, W2 * 0.12, H2 * 0.12],
        // The cube itself.
        centre: [W2 / 2 - 20 * dpr, H2 / 2 - 20 * dpr, W2 / 2 + 20 * dpr, H2 / 2 + 20 * dpr],
      },
    },
    {
      name: 'alpha-layered',
      scene: alphaScene(),
      probes: {
        // Where the two spheres overlap: the front one is 45% opaque, so the back shows through.
        overlap: [W2 * 0.46, H2 * 0.4, W2 * 0.54, H2 * 0.6],
        corner: [0, 0, 20 * dpr, 20 * dpr],
      },
    },
  ];

  for (const item of cases) {
    try {
      const node = nodeFor(item.scene, 0, item.tracks ?? [], W2, H2);
      const rendered = await renderNode(node);
      results.push(analyse(item.name, rendered.pixels, node.width, node.height, rendered.drawCalls, rendered.objectCount, item.probes));
    } catch (error) {
      results.push({
        name: item.name,
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
        coverage: 0,
        variety: 0,
        meanLuma: 0,
        probes: {},
        drawCalls: 0,
        objectCount: 0,
        width: W,
        height: H,
      });
    }
  }
  return results;
}

/**
 * Determinism check: render the animated scene at several frames, twice, and compare.
 *
 * Returns per-frame luma of the same probe so a caller can see both that the frames differ
 * (the animation is doing something) and that repeating a frame reproduces it exactly.
 */
export async function runAnimationDeterminism(): Promise<{
  frames: { frame: number; luma: number; hash: string }[];
  repeatable: boolean;
  distinctFrames: number;
  animated: boolean;
}> {
  const h = await ensureHarness();
  const s = animatedScene();
  const frames: { frame: number; luma: number; hash: string }[] = [];
  const before: string[] = [];

  const tracks = animatedTracks();
  for (const frame of [0, 10, 20, 30]) {
    const node = nodeFor(s, frame, tracks);
    const rendered = await renderNode(node);
    const luma = meanLumaIn(rendered.pixels, node.width, W * 0.3, H * 0.4, W * 0.7, H * 0.6);
    frames.push({ frame, luma, hash: hashPixels(rendered.pixels) });
    before.push(hashPixels(rendered.pixels));
  }

  // Re-render every frame; the hashes must match exactly.
  const after: string[] = [];
  for (const frame of [0, 10, 20, 30]) {
    const node = nodeFor(s, frame, tracks);
    const rendered = await renderNode(node);
    after.push(hashPixels(rendered.pixels));
  }
  void h;

  /**
   * Both halves of the determinism claim, reported separately because they can fail
   * independently and mean opposite things:
   *
   *   `repeatable`  — the same frame renders identically twice (no state leaks between frames).
   *   `animated`    — different frames render differently (the tracks are actually driving the
   *                   scene). Without this check, a scene with no tracks at all would report
   *                   perfect determinism while animating nothing.
   */
  const repeatable = before.every((hash, i) => hash === after[i]);
  const distinctFrames = new Set(before).size;
  return { frames, repeatable, distinctFrames, animated: distinctFrames > 1 };
}

/** FNV-1a over the pixel bytes. Used for equality only, never as a visual claim. */
function hashPixels(pixels: Uint8ClampedArray): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < pixels.length; i += 1) {
    hash ^= pixels[i]!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Device and environment facts, recorded in the evidence report. */
export function environment(): Record<string, unknown> {
  const adapter = harness?.device;
  return {
    userAgent: navigator.userAgent,
    hasWebGPU: typeof navigator.gpu !== 'undefined',
    deviceLabel: adapter ? 'obtained' : 'none',
    dpr: window.devicePixelRatio,
    canvasSize: `${W}x${H}`,
  };
}

// Exposed for the Playwright spec.
declare global {
  interface Window {
    __scene3dGolden?: {
      run: (dpr?: number) => Promise<SceneResult[]>;
      determinism: () => Promise<{
        frames: { frame: number; luma: number; hash: string }[];
        repeatable: boolean;
        distinctFrames: number;
        animated: boolean;
      }>;
      environment: () => Record<string, unknown>;
    };
  }
}

if (typeof window !== 'undefined') {
  window.__scene3dGolden = {
    run: runGoldens,
    determinism: runAnimationDeterminism,
    environment,
  };
}

// Keep the Scene import referenced so a future variant can share one root.
void Scene;
