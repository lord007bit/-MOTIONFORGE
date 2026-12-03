/**
 * R6.5 goldens: an imported glTF model, and a material texture, through the real 3D pipeline.
 *
 * Its own fixture rather than more scenes in `scene3d-golden`: that suite asserts its seven scene
 * names in order, and a model needs inputs the others do not (file bytes, parsed in the browser).
 *
 * The chain is the shipping one end to end: the GLB bytes go through the app's `parseModelAsset`
 * (the function import and the model cache both call), the document is evaluated by `@mf/eval` with
 * the parsed model and the decoded texture supplied as the app supplies them, `@mf/scene3d` builds
 * the scene graph, three's `WebGPURenderer` draws it into an MF-owned texture, and the pixels are
 * read back by `Scene3DRuntime`, the renderer the preview and export share. Nothing is mocked.
 *
 * As in `scene3d-golden`, the assertions are structural (which colours are present, and how much of
 * the frame the object covers), not exact values: this runs on SwiftShader, and exact values would
 * pin the goldens to one rasteriser's rounding.
 */
import { evaluateFrame, type ImagePixelSource, type Scene3DEnvironmentSource, type Scene3DModelSource } from '@mf/eval';
import {
  createProject,
  DEFAULT_CAMERA,
  DEFAULT_GEOMETRY,
  DEFAULT_LIGHT,
  DEFAULT_MATERIAL,
  type DocumentAsset,
  type Scene3D,
  type SceneObject,
} from '@mf/doc';
import type { Scene3DEnvironmentIr, Scene3DModelIr, Scene3DNode } from '@mf/ir';
import { parseEnvironmentAsset } from '../src/platform/environments.js';
import { parseModelAsset } from '../src/platform/models.js';
import { create3dLayerWithModel } from '../src/commands/layerCommands.js';
import { sequentialIdSource } from '@mf/core';
import { Scene3DRuntime } from '../src/platform/scene3d-runtime.js';
import { createThreeBridge } from '../src/features/viewport3d/threeRenderer.js';

const W = 320;
const H = 240;
const CRATE_ID = 'asset-crate';
const STUDIO_ID = 'asset-studio';
const SKY_ID = 'asset-sky-above';
const METAL_ID = 'asset-crate-metal';
const TEXTURE_ID = 'asset-quadrants';

/**
 * Counts by hue family. The readback is sRGB-encoded (BUG-45: the runtime's targets are
 * `rgba8unorm-srgb`), and each pixel is decoded to linear before its hue ratios are taken, since
 * lighting scales linear channels alike: the crate's orange (235, 120, 20) sRGB is
 * (0.83, 0.19, 0.007) linear, green/red ≈ 0.23, while the roof's red (0.8, 0.05, 0.05) is ≈ 0.06.
 * A texture decoded twice would put the orange at ≈ 0.05, into the red band.
 */
export interface ColourCounts {
  /** Pixels with alpha > 8. */
  readonly covered: number;
  /** The crate texture's orange (235, 120, 20), lit or shaded: red well above green above blue. */
  readonly orange: number;
  /** The crate texture's blue (30, 70, 200). */
  readonly blue: number;
  /** The roof's red: red dominant, green and blue both low. */
  readonly red: number;
  /** The texture study's green quadrant. */
  readonly green: number;
  /** The texture study's magenta quadrant. */
  readonly magenta: number;
}

export interface ModelSceneResult {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
  readonly width: number;
  readonly height: number;
  readonly coverage: number;
  readonly counts: ColourCounts;
  /** Reasons the evaluator reported for the layer (a model that is not loaded, say). */
  readonly skipped: readonly string[];
  /** Layers the runtime rendered (1 per scene). */
  readonly drawCalls: number;
  /** Warnings from parsing the model (none expected for the fixture). */
  readonly warnings: readonly string[];
  /**
   * How lit the texture's orange is: the 50th and 95th percentile of an orange pixel's linear red
   * over the texture's own linear red (0.83). 1 is the albedo itself; the HDRI gate (plan §4.2)
   * asks whether imported materials look under-lit with the existing lights.
   */
  readonly orangeLit: readonly [number, number];
  /** Mean linear luminance of covered pixels in the frame's top and bottom halves (R6.7 orientation). */
  readonly halves: readonly [number, number];
  /** RGBA at the centre and at the top-left corner, for the exact-colour scene. */
  readonly centre: readonly number[];
  readonly corner: readonly number[];
  /** F3: share of covered pixels clipped to white (every channel ≥ 254), and their mean linear luminance. */
  readonly clipped: number;
  readonly meanLum: number;
  /** Model facts as parsed in the browser: meshes and triangles. */
  readonly meshes: number;
  readonly triangles: number;
}

/** sRGB byte → linear, for hue ratios that lighting does not change. */
const LIN = Array.from({ length: 256 }, (_, v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });

function orangeLit(pixels: Uint8ClampedArray): [number, number] {
  const ratios: number[] = [];
  for (let i = 0; i < pixels.length; i += 4) {
    if ((pixels[i + 3] ?? 0) <= 8) continue;
    const r = LIN[pixels[i] ?? 0]!, g = LIN[pixels[i + 1] ?? 0]!, b = LIN[pixels[i + 2] ?? 0]!;
    if (r > 0.02 && g >= r * 0.12 && g <= r * 0.45 && b < g * 0.5) ratios.push(r / LIN[235]!);
  }
  if (ratios.length === 0) return [0, 0];
  ratios.sort((a, b) => a - b);
  return [ratios[Math.floor(ratios.length * 0.5)]!, ratios[Math.floor(ratios.length * 0.95)]!];
}

function classify(pixels: Uint8ClampedArray): ColourCounts {
  let covered = 0, orange = 0, blue = 0, red = 0, green = 0, magenta = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const a = pixels[i + 3] ?? 0;
    if (a <= 8) continue;
    covered += 1;
    const r = LIN[pixels[i] ?? 0]!, g = LIN[pixels[i + 1] ?? 0]!, b = LIN[pixels[i + 2] ?? 0]!;
    if (r > 0.02 && g >= r * 0.12 && g <= r * 0.45 && b < g * 0.5) orange += 1;
    else if (r > 0.02 && g < r * 0.1 && b < r * 0.1) red += 1;
    if (b > 0.02 && b > r * 2 && b > g * 1.5) blue += 1;
    if (g > 0.02 && g > r * 2 && g > b * 2) green += 1;
    if (r > 0.02 && b > 0.02 && g < r * 0.2 && g < b * 0.2) magenta += 1;
  }
  return { covered, orange, blue, red, green, magenta };
}

function clipping(pixels: Uint8ClampedArray): { clipped: number; meanLum: number } {
  let covered = 0, clipped = 0, lum = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if ((pixels[i + 3] ?? 0) <= 8) continue;
    covered += 1;
    if (pixels[i]! >= 254 && pixels[i + 1]! >= 254 && pixels[i + 2]! >= 254) clipped += 1;
    lum += 0.2126 * LIN[pixels[i]!]! + 0.7152 * LIN[pixels[i + 1]!]! + 0.0722 * LIN[pixels[i + 2]!]!;
  }
  return { clipped: clipped / Math.max(1, covered), meanLum: lum / Math.max(1, covered) };
}

function halves(pixels: Uint8ClampedArray, width: number, height: number): [number, number] {
  const sum = [0, 0], n = [0, 0];
  for (let y = 0; y < height; y += 1) {
    const half = y < height / 2 ? 0 : 1;
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      if ((pixels[i + 3] ?? 0) <= 8) continue;
      sum[half]! += 0.2126 * LIN[pixels[i]!]! + 0.7152 * LIN[pixels[i + 1]!]! + 0.0722 * LIN[pixels[i + 2]!]!;
      n[half]! += 1;
    }
  }
  return [sum[0]! / Math.max(1, n[0]!), sum[1]! / Math.max(1, n[1]!)];
}

/** A synthetic equirectangular map: radiance 1 above the horizon, 0 below. Orientation, nothing else. */
function skyAboveMap(): Scene3DEnvironmentIr {
  const width = 64, height = 32;
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const v = y < height / 2 ? 1 : 0;
      data.set([v, v, v, 1], (y * width + x) * 4);
    }
  }
  return { kind: 'environment', assetId: SKY_ID, width, height, data };
}

const environmentAsset = (id: string, width: number, height: number): DocumentAsset => ({ id, name: `${id}.hdr`, mimeType: 'image/vnd.radiance', bytes: 1, width, height, hash: id, colourSpace: 'srgb', kind: 'environment' });

const transform = (position: [number, number, number], rotationDeg: [number, number, number] = [0, 0, 0]) => ({ position, rotationDeg, scale: [1, 1, 1] as [number, number, number] });

function object(id: string, overrides: Partial<SceneObject>): SceneObject {
  return {
    id,
    name: id,
    primitive: 'box',
    geometry: { ...DEFAULT_GEOMETRY },
    material: { ...DEFAULT_MATERIAL },
    transform: transform([0, 0, 0]),
    visible: true,
    castShadow: false,
    receiveShadow: false,
    parentId: null,
    ...overrides,
  };
}

/** Key light from the front right and above, a little ambient, a camera above the front looking at the origin. */
function sceneWith(objects: SceneObject[], cameraAt: [number, number, number] = [0, 2.6, 2.6]): Scene3D {
  return {
    objects,
    lights: [{ id: 'key', name: 'key', light: { ...DEFAULT_LIGHT, kind: 'directional', intensity: 2.5 }, transform: transform([2, 4, 3]), visible: true }],
    cameras: [{ id: 'cam', name: 'cam', camera: { ...DEFAULT_CAMERA, target: [0, 0.2, 0] }, transform: transform(cameraAt) }],
    activeCameraId: 'cam',
    ambientColor: [1, 1, 1],
    ambientIntensity: 0.6,
    background: [0, 0, 0, 0],
    shadowsEnabled: false,
  };
}

const crateAsset = (model: Scene3DModelIr, id: string = CRATE_ID): DocumentAsset => ({
  id,
  name: 'textured-crate.glb',
  mimeType: 'model/gltf-binary',
  bytes: 1,
  width: 0,
  height: 0,
  hash: 'crate',
  colourSpace: 'srgb',
  kind: 'model',
  model: { container: 'glb', meshes: model.meshes.length, triangles: model.triangles, materials: 2, textures: 1, boundsMin: [...model.boundsMin], boundsMax: [...model.boundsMax] },
});

const textureAsset: DocumentAsset = { id: TEXTURE_ID, name: 'quadrants.png', mimeType: 'image/png', bytes: 1, width: 16, height: 16, hash: 'q', colourSpace: 'srgb', kind: 'image' };

/** 16×16: left half green, right half magenta. Either half alone would pass "is textured"; both must show. */
function quadrantPixels(): ImagePixelSource {
  const data = new Uint8ClampedArray(16 * 16 * 4);
  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 16; x += 1) {
      const i = (y * 16 + x) * 4;
      const left = x < 8;
      data[i] = left ? 20 : 220;
      data[i + 1] = left ? 200 : 20;
      data[i + 2] = left ? 30 : 210;
      data[i + 3] = 255;
    }
  }
  return new Map([[TEXTURE_ID, { width: 16, height: 16, data }]]);
}

function nodeFor(s: Scene3D, assets: DocumentAsset[], options: { models?: Scene3DModelSource; imagePixels?: ImagePixelSource; environments?: Scene3DEnvironmentSource }, frame = 0): { node: Scene3DNode; skipped: string[] } {
  const base = createProject({ width: W, height: H, durationFrames: 90 });
  const composition = base.compositions[0]!;
  const doc = {
    ...base,
    assets,
    compositions: [{
      ...composition,
      layers: [{ id: 'layer3d', name: '3D', kind: 'scene3d', visible: true, locked: false, transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 }, scene: s }],
      tracks: [],
    }],
  } as never;
  const outcome = evaluateFrame(doc, frame, { ...(options.models ? { models: options.models } : {}), ...(options.imagePixels ? { imagePixels: options.imagePixels } : {}), ...(options.environments ? { environments: options.environments } : {}) });
  if (!outcome.ok) throw new Error(`evaluate failed: ${outcome.detail}`);
  const node = outcome.frame.nodes.find((n) => n.kind === 'scene3d');
  if (!node) throw new Error('no scene3d node');
  // The "no 3D renderer on this path" note is about evaluation without a GPU host, not about the scene.
  const skipped = outcome.skipped.map((s) => s.reason).filter((r) => !r.includes('no rendered pixels'));
  return { node: node as Scene3DNode, skipped };
}

/**
 * Rendered by `Scene3DRuntime` with the app's three bridge — the object the composition preview
 * and export render 3D layers with — so depth testing, targets and readback are the shipping ones.
 * (A first version used a hand-built target without a depth buffer, as `scene3d-golden` does; the
 * crate then drew over its own roof, which a depth-tested app render does not do.)
 */
let runtime: Scene3DRuntime | null = null;

async function renderNode(node: Scene3DNode): Promise<{ pixels: Uint8ClampedArray; drawCalls: number }> {
  if (!runtime) {
    runtime = new Scene3DRuntime({ createBridge: createThreeBridge });
    await runtime.initialise();
  }
  const outcome = await runtime.renderLayers([node]);
  if (outcome.skipped.length > 0) throw new Error(outcome.skipped.map((s) => s.reason).join('; '));
  const render = outcome.renders.get(node.id);
  if (!render) throw new Error('no render for the layer');
  return { pixels: render.pixels, drawCalls: outcome.renderCount };
}

const fromBase64 = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** Filled with a PNG data URL per scene when the caller asks, for looking at a failure. */
let debugImages: Record<string, string> | null = null;

/** F4: the crate compressed by gltf-pipeline (Draco) and gltfpack (meshopt), as base64. */
export interface CompressedCrates { readonly draco: string; readonly meshopt: string }

async function run(crateBase64: string, studioHdrBase64?: string, studioExrBase64?: string, compressed?: CompressedCrates): Promise<ModelSceneResult[]> {
  const results: ModelSceneResult[] = [];
  const parsed = await parseModelAsset(fromBase64(crateBase64), CRATE_ID);
  if (!parsed.ok) {
    return [{ name: 'parse', ok: false, detail: parsed.message, width: 0, height: 0, coverage: 0, counts: classify(new Uint8ClampedArray()), skipped: [], drawCalls: 0, warnings: [], meshes: 0, triangles: 0, centre: [], corner: [], orangeLit: [0, 0], halves: [0, 0], clipped: 0, meanLum: 0 }];
  }
  const model = parsed.model;
  const models: Scene3DModelSource = new Map([[CRATE_ID, model]]);
  const modelObject = object('crate', { primitive: 'model', modelAssetId: CRATE_ID });

  const cases: { name: string; scene: Scene3D; assets: DocumentAsset[]; options: { models?: Scene3DModelSource; imagePixels?: ImagePixelSource; environments?: Scene3DEnvironmentSource } }[] = [
    { name: 'model-crate', scene: sceneWith([modelObject]), assets: [crateAsset(model)], options: { models } },
    /** The honest path: the same document before the model has been parsed draws nothing and says why. */
    { name: 'model-not-loaded', scene: sceneWith([modelObject]), assets: [crateAsset(model)], options: {} },
    /**
     * The scene *Place in a 3D layer* builds — the model, the default key light and the default
     * camera, exactly as `create3dLayerWithModel` makes them — so the lighting measured here is the
     * lighting a user gets (the HDRI gate, plan §4.2).
     */
    {
      name: 'model-placed',
      scene: (() => {
        const base = createProject({ width: W, height: H, durationFrames: 30 });
        const placed = create3dLayerWithModel(base, base.compositions[0]!.id as string, sequentialIdSource(1), crateAsset(model));
        if (!placed) throw new Error('placing the model failed');
        return placed.doc.compositions[0]!.layers.find((l) => l.id === placed.layerId)!.scene!;
      })(),
      assets: [crateAsset(model)],
      options: { models },
    },
    /**
     * The same placed scene with every material made metallic (metalness 1, roughness 0.4), as many
     * real glTF models are in part. A metal reflects its surroundings; with no environment it only
     * shows the lights' highlights. This is the case the HDRI gate (plan §4.2) is about.
     * Its own asset id: in the app an asset id always names one parse (ids are content-addressed),
     * and the renderer's caches rely on that, so a variant under the crate's id would draw the crate.
     */
    {
      name: 'model-placed-metal',
      scene: (() => {
        const base = createProject({ width: W, height: H, durationFrames: 30 });
        const placed = create3dLayerWithModel(base, base.compositions[0]!.id as string, sequentialIdSource(1), crateAsset(model, METAL_ID));
        if (!placed) throw new Error('placing the model failed');
        return placed.doc.compositions[0]!.layers.find((l) => l.id === placed.layerId)!.scene!;
      })(),
      assets: [crateAsset(model, METAL_ID)],
      options: { models: new Map([[METAL_ID, { ...model, assetId: METAL_ID, meshes: model.meshes.map((m) => ({ ...m, material: { ...m.material, metalness: 1, roughness: 0.4 } })) }]]) },
    },
    /** Half scale: the object's own transform applies on top of the model's matrices. */
    { name: 'model-crate-half', scene: sceneWith([{ ...modelObject, transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [0.5, 0.5, 0.5] } }]), assets: [crateAsset(model)], options: { models } },
    /**
     * Exact colour (BUG-45): no lights and no ambient, so the box shows only its emissive colour,
     * linear (1, 0.2, 0), over a linear 0.2 grey background. Encoded once, both are known bytes:
     * (255, 124, 0) and 124. The defect showed (255, 51, 0) and 51 — linear values displayed as if
     * they were sRGB, which made every 3D layer darker and more saturated than authored.
     */
    {
      name: 'emissive-exact',
      scene: {
        ...sceneWith([object('box', { material: { ...DEFAULT_MATERIAL, baseColor: [0, 0, 0, 1], emissive: [1, 0.2, 0, 1], emissiveIntensity: 1, roughness: 1, metalness: 0 } })], [0, 0, 3]),
        lights: [],
        ambientIntensity: 0,
        background: [0.2, 0.2, 0.2, 1],
      },
      assets: [],
      options: {},
    },
    {
      name: 'texture-box',
      scene: sceneWith([object('box', { material: { ...DEFAULT_MATERIAL, baseColor: [1, 1, 1, 1], baseColorTextureId: TEXTURE_ID } })], [0, 0.4, 3]),
      assets: [textureAsset],
      options: { imagePixels: quadrantPixels() },
    },
    {
      name: 'texture-box-untextured',
      scene: sceneWith([object('box', { material: { ...DEFAULT_MATERIAL, baseColor: [1, 1, 1, 1] } })], [0, 0.4, 3]),
      assets: [textureAsset],
      options: { imagePixels: quadrantPixels() },
    },
  ];

  /**
   * R6.7: environment lighting. Only with the studio map supplied (the spec reads the committed
   * fixture), so the R6.5 cases run unchanged without it.
   */
  if (studioHdrBase64 !== undefined) {
    const decoded = await parseEnvironmentAsset(fromBase64(studioHdrBase64), STUDIO_ID);
    if (!decoded.ok) throw new Error(`studio map: ${decoded.message}`);
    const studio = decoded.environment;
    const metal = cases.find((c) => c.name === 'model-placed-metal')!;
    const studioEnv = { assetId: STUDIO_ID, intensity: 1, background: false };
    const sphere = object('ball', { primitive: 'sphere', material: { ...DEFAULT_MATERIAL, baseColor: [1, 1, 1, 1], roughness: 1, metalness: 0 } });
    /** F3: white, slightly glossy, so the softboxes show as highlights that a curve can roll off. */
    const whiteBall = object('white-ball', { primitive: 'sphere', material: { ...DEFAULT_MATERIAL, baseColor: [1, 1, 1, 1], roughness: 0.35, metalness: 0 } });
    cases.push(
      /** The gate's own scene (the app's default light and camera, metallic materials), now with the map. */
      {
        name: 'model-placed-metal-env',
        scene: { ...metal.scene, environment: studioEnv },
        assets: [...metal.assets, environmentAsset(STUDIO_ID, studio.width, studio.height)],
        options: { ...metal.options, environments: new Map([[STUDIO_ID, studio]]) },
      },
      /** No lights, no ambient: the map is the only light. Sky above, black below. */
      {
        name: 'env-orientation',
        scene: { ...sceneWith([sphere], [0, 0, 3]), lights: [], ambientIntensity: 0, environment: { assetId: SKY_ID, intensity: 1, background: false } },
        assets: [environmentAsset(SKY_ID, 64, 32)],
        options: { environments: new Map([[SKY_ID, skyAboveMap()]]) },
      },
      /** The map drawn behind the scene: an opaque, non-black corner instead of the clear colour. */
      {
        name: 'env-background',
        scene: { ...sceneWith([sphere], [0, 0, 3]), environment: { ...studioEnv, background: true } },
        assets: [environmentAsset(STUDIO_ID, studio.width, studio.height)],
        options: { environments: new Map([[STUDIO_ID, studio]]) },
      },
      /**
       * F3 tone mapping. A white matte sphere lit only by the studio map at intensity 1, on a
       * transparent background so only the sphere is measured. Without a curve the softboxes'
       * light (peak radiance ≈ 3 450) clips most of it to flat white — R6.7's known limit.
       */
      {
        name: 'tm-none',
        scene: { ...sceneWith([whiteBall], [0, 0, 3]), lights: [], ambientIntensity: 0, environment: studioEnv },
        assets: [environmentAsset(STUDIO_ID, studio.width, studio.height)],
        options: { environments: new Map([[STUDIO_ID, studio]]) },
      },
      ...(['aces', 'agx', 'neutral', 'reinhard'] as const).map((operator) => ({
        name: `tm-${operator}`,
        scene: { ...sceneWith([whiteBall], [0, 0, 3]), lights: [], ambientIntensity: 0, environment: studioEnv, toneMapping: { operator, exposure: 0 } },
        assets: [environmentAsset(STUDIO_ID, studio.width, studio.height)],
        options: { environments: new Map([[STUDIO_ID, studio]]) },
      })),
      /** Exposure is applied before the curve: two stops down is darker. */
      {
        name: 'tm-aces-minus2',
        scene: { ...sceneWith([whiteBall], [0, 0, 3]), lights: [], ambientIntensity: 0, environment: studioEnv, toneMapping: { operator: 'aces' as const, exposure: -2 } },
        assets: [environmentAsset(STUDIO_ID, studio.width, studio.height)],
        options: { environments: new Map([[STUDIO_ID, studio]]) },
      },
      /**
       * The solid background colour is a compositing colour and is not tone mapped: the exact-colour
       * scene (BUG-45) with ACES keeps its 0.2 grey corner at byte 124, while its emissive box changes.
       */
      {
        name: 'tm-background-exact',
        scene: {
          ...sceneWith([object('box', { material: { ...DEFAULT_MATERIAL, baseColor: [0, 0, 0, 1], emissive: [1, 0.2, 0, 1], emissiveIntensity: 1, roughness: 1, metalness: 0 } })], [0, 0, 3]),
          lights: [], ambientIntensity: 0, background: [0.2, 0.2, 0.2, 1], toneMapping: { operator: 'aces' as const, exposure: 0 },
        },
        assets: [],
        options: {},
      },
      /**
       * Exact values through the curve: Reinhard is c / (1 + c), so the emissive (1, 0.2, 0) maps to
       * linear (0.5, 0.1667, 0), which encoded once is (188, 113, 0). Encoded twice (the target is
       * already sRGB) it would read about (225, 180, 0).
       */
      {
        name: 'tm-reinhard-exact',
        scene: {
          ...sceneWith([object('box', { material: { ...DEFAULT_MATERIAL, baseColor: [0, 0, 0, 1], emissive: [1, 0.2, 0, 1], emissiveIntensity: 1, roughness: 1, metalness: 0 } })], [0, 0, 3]),
          lights: [], ambientIntensity: 0, background: [0.2, 0.2, 0.2, 1], toneMapping: { operator: 'reinhard' as const, exposure: 0 },
        },
        assets: [],
        options: {},
      },
      /** The environment as backdrop is part of the scene, so it is tone mapped with it. */
      {
        name: 'tm-env-background-none',
        scene: { ...sceneWith([whiteBall], [0, 0, 3]), lights: [], ambientIntensity: 0, environment: { ...studioEnv, background: true } },
        assets: [environmentAsset(STUDIO_ID, studio.width, studio.height)],
        options: { environments: new Map([[STUDIO_ID, studio]]) },
      },
      {
        name: 'tm-env-background-aces',
        scene: { ...sceneWith([whiteBall], [0, 0, 3]), lights: [], ambientIntensity: 0, environment: { ...studioEnv, background: true }, toneMapping: { operator: 'aces' as const, exposure: 0 } },
        assets: [environmentAsset(STUDIO_ID, studio.width, studio.height)],
        options: { environments: new Map([[STUDIO_ID, studio]]) },
      },
      /** Named but not decoded: drawn without it, and the evaluator says so. */
      {
        name: 'env-not-loaded',
        scene: { ...sceneWith([sphere], [0, 0, 3]), environment: studioEnv },
        assets: [environmentAsset(STUDIO_ID, studio.width, studio.height)],
        options: {},
      },
    );
  }

  /**
   * F2: the same studio light from the OpenEXR copy of the map. The gate's metallic scene, lit by
   * the EXR instead of the `.hdr`, must look the same (the files hold the same light).
   */
  if (studioExrBase64 !== undefined) {
    const EXR_ID = 'asset-studio-exr';
    const decoded = await parseEnvironmentAsset(fromBase64(studioExrBase64), EXR_ID);
    if (!decoded.ok) throw new Error(`studio EXR: ${decoded.message}`);
    const metal = cases.find((c) => c.name === 'model-placed-metal')!;
    cases.push({
      name: 'model-placed-metal-env-exr',
      scene: { ...metal.scene, environment: { assetId: EXR_ID, intensity: 1, background: false } },
      assets: [...metal.assets, { ...environmentAsset(EXR_ID, decoded.environment.width, decoded.environment.height), mimeType: 'image/x-exr' }],
      options: { ...metal.options, environments: new Map([[EXR_ID, decoded.environment]]) },
    });
  }

  /**
   * F4: the compressed crates, parsed by the app's own `parseModelAsset` — which, for Draco, fetches
   * the decoder the build bundles — and drawn in the plain crate's scene.
   */
  if (compressed !== undefined) {
    for (const [kind, b64] of [['draco', compressed.draco], ['meshopt', compressed.meshopt]] as const) {
      const id = `asset-crate-${kind}`;
      const p = await parseModelAsset(fromBase64(b64), id);
      if (!p.ok) throw new Error(`${kind} crate: ${p.message}`);
      cases.push({
        name: `model-crate-${kind}`,
        scene: sceneWith([object('crate', { primitive: 'model', modelAssetId: id })]),
        assets: [crateAsset(p.model, id)],
        options: { models: new Map([[id, p.model]]) },
      });
    }
  }

  for (const c of cases) {
    try {
      const { node, skipped } = nodeFor(c.scene, c.assets, c.options);
      const { pixels, drawCalls } = await renderNode(node);
      const counts = classify(pixels);
      if (debugImages) {
        const canvas = document.createElement('canvas');
        canvas.width = node.width;
        canvas.height = node.height;
        canvas.getContext('2d')!.putImageData(new ImageData(pixels, node.width, node.height), 0, 0);
        debugImages[c.name] = canvas.toDataURL('image/png');
      }
      results.push({
        name: c.name, ok: true, detail: '', width: node.width, height: node.height,
        coverage: counts.covered / (node.width * node.height), counts, skipped, drawCalls,
        warnings: parsed.warnings, meshes: model.meshes.length, triangles: model.triangles,
        centre: Array.from(pixels.subarray(((node.height >> 1) * node.width + (node.width >> 1)) * 4, ((node.height >> 1) * node.width + (node.width >> 1)) * 4 + 4)),
        corner: Array.from(pixels.subarray(0, 4)),
        orangeLit: orangeLit(pixels),
        halves: halves(pixels, node.width, node.height),
        ...clipping(pixels),
      });
    } catch (error) {
      results.push({ name: c.name, ok: false, detail: error instanceof Error ? error.message : String(error), width: 0, height: 0, coverage: 0, counts: classify(new Uint8ClampedArray()), skipped: [], drawCalls: 0, warnings: [], meshes: 0, triangles: 0, centre: [], corner: [], orangeLit: [0, 0], halves: [0, 0], clipped: 0, meanLum: 0 });
    }
  }
  return results;
}

/** R8.8: one render of `animated-rig.glb` at a frame of clip "Bend". */
export interface AnimatedFrameResult {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
  /** Centroid of the orange (arm) pixels, x as a fraction of the width; −1 if none. */
  readonly armX: number;
  /** Centroid of the blue (flag) pixels, y as a fraction of the height; −1 if none. */
  readonly flagY: number;
  readonly arm: number;
  readonly flag: number;
  readonly skipped: readonly string[];
  /** FNV-1a of the RGBA bytes: equal pictures, equal hash (same runtime, same session). */
  readonly hash: string;
}

const RIG_ID = 'asset-animated-rig';

function fnv(bytes: Uint8ClampedArray): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) h = Math.imul(h ^ bytes[i]!, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/**
 * R8.8 goldens: the rig at frames of clip "Bend" (30 fps, 2 s, looping), rendered through the
 * shipping runtime. Orange is the skinned arm, blue the morph-target flag, as in `classify`. The
 * cases render out of order on one runtime on purpose — 30, then 0, then 15, then 30 again — so a
 * pose that depended on what was drawn before would show as two hashes for frame 30.
 */
async function runAnimated(rigBase64: string): Promise<AnimatedFrameResult[]> {
  const parsed = await parseModelAsset(fromBase64(rigBase64), RIG_ID);
  const fail = (name: string, detail: string): AnimatedFrameResult => ({ name, ok: false, detail, armX: -1, flagY: -1, arm: 0, flag: 0, skipped: [], hash: '' });
  if (!parsed.ok) return [fail('parse', parsed.message)];
  const model = parsed.model;
  const asset: DocumentAsset = { ...crateAsset(model, RIG_ID), name: 'animated-rig.glb', hash: 'rig', model: { container: 'glb', meshes: model.meshes.length, triangles: model.triangles, materials: 2, textures: 0, boundsMin: [...model.boundsMin], boundsMax: [...model.boundsMax] } };
  const models: Scene3DModelSource = new Map([[RIG_ID, model]]);
  // Framed to hold the rest pose and the full bend: the arm reaches x −1 at 90°, the flag 1.2 m right.
  const scene = (animated: boolean): Scene3D => ({
    ...sceneWith([object('rig', { primitive: 'model', modelAssetId: RIG_ID, ...(animated ? { animation: { clip: 0, speed: 1, offsetFrames: 0, loop: true } } : {}) })], [0.2, 1.2, 6]),
    cameras: [{ id: 'cam', name: 'cam', camera: { ...DEFAULT_CAMERA, target: [0.2, 1, 0] }, transform: transform([0.2, 1.2, 6]) }],
  });
  const cases: { name: string; animated: boolean; frame: number }[] = [
    { name: 'bend-30', animated: true, frame: 30 },
    { name: 'bend-0', animated: true, frame: 0 },
    { name: 'bend-15', animated: true, frame: 15 },
    { name: 'bend-30-again', animated: true, frame: 30 },
    { name: 'bend-60', animated: true, frame: 60 },
    { name: 'no-clip', animated: false, frame: 30 },
  ];
  const results: AnimatedFrameResult[] = [];
  for (const c of cases) {
    try {
      const { node, skipped } = nodeFor(scene(c.animated), [asset], { models }, c.frame);
      const { pixels } = await renderNode(node);
      let arm = 0, armX = 0, flag = 0, flagY = 0;
      for (let y = 0; y < node.height; y += 1) {
        for (let x = 0; x < node.width; x += 1) {
          const i = (y * node.width + x) * 4;
          if ((pixels[i + 3] ?? 0) <= 8) continue;
          const r = LIN[pixels[i]!]!, g = LIN[pixels[i + 1]!]!, b = LIN[pixels[i + 2]!]!;
          if (r > 0.02 && r > g * 2 && b < g) { arm += 1; armX += x; }
          else if (b > 0.02 && b > r * 2 && b > g * 1.5) { flag += 1; flagY += y; }
        }
      }
      const area = node.width * node.height;
      results.push({ name: c.name, ok: true, detail: '', armX: arm ? armX / arm / node.width : -1, flagY: flag ? flagY / flag / node.height : -1, arm: arm / area, flag: flag / area, skipped, hash: fnv(pixels) });
    } catch (error) {
      results.push(fail(c.name, error instanceof Error ? error.message : String(error)));
    }
  }
  return results;
}

declare global {
  interface Window {
    __scene3dModel?: { run: (crateBase64: string, studioHdrBase64?: string, studioExrBase64?: string, compressed?: CompressedCrates) => Promise<ModelSceneResult[]>; runAnimated: (rigBase64: string) => Promise<AnimatedFrameResult[]>; images: () => Record<string, string> };
  }
}

window.__scene3dModel = {
  run,
  runAnimated,
  /** Re-runs with images captured. Not used by the assertions; for diagnosing a failure by eye. */
  images: () => debugImages ?? {},
};
debugImages = new URLSearchParams(location.search).has('images') ? {} : null;
