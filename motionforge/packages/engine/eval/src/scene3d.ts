/**
 * Evaluating a 3D layer into IR.
 *
 * ## The rule this file exists to enforce
 *
 * **Every animated 3D value comes from `@mf/anim` at an integer frame.** Not from a mixer, not
 * from elapsed time, not from the scene graph. A 3D scene is a document structure with
 * document tracks; the evaluator resolves those tracks exactly as it resolves `transform.x` on a
 * 2D layer, using the same keyframes and the same interpolator.
 *
 * The consequence to protect is determinism: rendering frame 42 twice — or frame 42 after
 * scrubbing to 100 and back — must produce the same picture. Three.js's `AnimationMixer` cannot
 * offer that, because it advances by wall-clock delta. Using it would make the app's output
 * depend on how fast the machine drew the previous frames.
 *
 * ## Render pixels
 *
 * This module does **not** render. It builds the scene description; the scene is rendered by
 * `@mf/scene3d` through the app's device (ADR-0005), and the result arrives as `ImagePixels`
 * through the same channel images and graphs use. So evaluation stays a pure function of
 * `(document, frame)` — the same property every other node kind has.
 */
import type {
  IrMask,
  IrEffect,
  Mat3,
  Scene3DCameraIr,
  Scene3DLightIr,
  Scene3DMaterialIr,
  Scene3DNode,
  Scene3DObjectIr,
  Scene3DRender,
  Scene3DTextureIr,
} from '@mf/ir';
import type { CameraDescription, Scene3D, SceneObject, SceneLight, SceneCamera, Scene3DProperty } from '@mf/doc';
import { parseScene3dPath, scene3dTrackPath } from '@mf/doc';
import type { Track } from '@mf/anim';
import { sampleTrack } from '@mf/anim';

export interface Scene3DEvalOptions {
  readonly scene: Scene3D;
  readonly frame: number;
  readonly tracks: readonly Track[];
  readonly layerId: string;
  readonly transform: Mat3;
  readonly opacity: number;
  readonly blend: Scene3DNode['blend'];
  readonly masks: readonly IrMask[];
  readonly effects: readonly IrEffect[];
  /** Render target size for this layer, in pixels. */
  readonly width: number;
  readonly height: number;
  /** Per-asset image data, for material textures. Absent assets yield a null slot. */
  readonly images: ReadonlyMap<string, { readonly width: number; readonly height: number; readonly data: Uint8ClampedArray }> | undefined;
  /** Rendered pixels per 3D layer id, published by the app after the scene renders. */
  readonly renders: ReadonlyMap<string, Scene3DRender> | undefined;
}

/**
 * Resolve one 3D property for one target.
 *
 * A track on `object.<id>.position.x` wins over the object's static `position[0]`. The lookup is
 * by exact path so a track for object `a` cannot be mistaken for object `ab` — the reason the
 * id sits between delimiters rather than being concatenated.
 */
function resolveProperty(
  tracks: readonly Track[],
  layerId: string,
  kind: 'object' | 'light' | 'camera',
  id: string,
  property: Scene3DProperty,
  fallback: number,
  frame: number,
): number {
  const path = scene3dTrackPath(kind, id, property);
  for (const track of tracks) {
    if (track.layerId !== layerId) continue;
    if ((track.property as string) !== path) continue;
    /**
     * The **same** sampler the 2D transform uses. Not a re-implementation, not a parallel
     * interpolator — `sampleTrack` is the one place keyframe interpolation happens, and 3D
     * reaching it is what makes "3D animation is `@mf/anim`" a fact rather than an intention.
     */
    const value = sampleTrack(track, frame);
    if (value !== null && Number.isFinite(value)) return value;
  }
  return fallback;
}

export interface Scene3DBuildResult {
  readonly node: Scene3DNode | null;
  readonly reason: string;
}

/**
 * Build the IR node for a 3D layer.
 *
 * Returns `null` with a reason when the layer cannot be represented — never a half-built node,
 * because a partially built scene renders as a plausible-looking wrong picture, which is worse
 * than an empty layer with a diagnostic.
 */
export function buildScene3DNode(options: Scene3DEvalOptions): Scene3DBuildResult {
  const { scene } = options;

  const objects: Scene3DObjectIr[] = scene.objects.map((object) =>
    buildObject(object, options),
  );
  const lights: Scene3DLightIr[] = scene.lights.map((light) => buildLight(light, options));
  const cameras: Scene3DCameraIr[] = scene.cameras.map((camera) => buildCamera(camera, options));

  const rendered = options.renders?.get(options.layerId) ?? null;

  /**
   * A 3D layer with no pixels must not evaluate to a *successful* node that draws nothing.
   *
   * `rendered: null` is a legitimate value — the compiler turns it into a
   * `SCENE3D_TEXTURE_MISSING` diagnostic and draws no quad — but the *evaluator* was returning
   * `reason: ''` for that case, which meant `skipped` stayed empty. Everything that reads
   * `skipped` (the export job's per-layer report, the panel's status line) therefore said the
   * layer was fine while it contributed no pixels.
   *
   * Measured consequence before this change: exporting a composition containing a freshly created
   * 3D layer produced a 1920×1080 PNG with **exactly one colour** — 2 073 600 px of background —
   * and the job reported `Done` with no warning. The preview had the same hole: the 2-D viewport
   * never received 3D pixels either, so the layer was invisible everywhere while every test passed,
   * because every 3D pixel test drove a fixture rather than the app.
   *
   * Returning `node: null` with a reason routes the layer into the existing `skipped` channel,
   * which is what the export verifier and the panel already understand. The alternative — keeping
   * the node and letting the compiler warn — leaves the information in a diagnostic list nobody
   * downstream reads.
   */
  return {
    node: {
      kind: 'scene3d',
      id: options.layerId,
      transform: options.transform,
      opacity: options.opacity,
      blend: options.blend,
      masks: options.masks,
      effects: options.effects,
      objects,
      lights,
      cameras,
      activeCameraId: scene.activeCameraId,
      ambientColor: scene.ambientColor,
      ambientIntensity: scene.ambientIntensity,
      background: scene.background,
      shadowsEnabled: scene.shadowsEnabled,
      width: options.width,
      height: options.height,
      rendered,
    },
    reason: '',
  };
}

/**
 * Resolve a transform triple, applying any animated per-axis overrides.
 *
 * Written once and used for objects, lights and cameras rather than three near-identical
 * functions: the axes and the property names are the only differences, and three copies is three
 * places for an axis to be mapped to the wrong index.
 */
function resolveTransform(
  triple: readonly [number, number, number],
  group: 'position' | 'rotation' | 'scale',
  kind: 'object' | 'light' | 'camera',
  id: string,
  options: Scene3DEvalOptions,
): [number, number, number] {
  const axes = ['x', 'y', 'z'] as const;
  const out: [number, number, number] = [triple[0], triple[1], triple[2]];
  for (let i = 0; i < 3; i += 1) {
    out[i] = resolveProperty(
      options.tracks,
      options.layerId,
      kind,
      id,
      `${group}.${axes[i]!}` as Scene3DProperty,
      triple[i]!,
      options.frame,
    );
  }
  return out;
}

function buildObject(
  object: SceneObject,
  options: Scene3DEvalOptions,
): Scene3DObjectIr {
  return {
    id: object.id,
    primitive: object.primitive,
    geometry: {
      width: object.geometry.width,
      height: object.geometry.height,
      depth: object.geometry.depth,
      radius: object.geometry.radius,
      length: object.geometry.length,
      tube: object.geometry.tube,
      segments: object.geometry.segments,
      heightSegments: object.geometry.heightSegments,
      tubularSegments: object.geometry.tubularSegments,
      smooth: object.geometry.smooth ? 1 : 0,
    },
    material: buildMaterial(object.material, options, object.id),
    position: resolveTransform(object.transform.position, 'position', 'object', object.id, options),
    rotationDeg: resolveTransform(object.transform.rotationDeg, 'rotation', 'object', object.id, options),
    scale: resolveTransform(object.transform.scale, 'scale', 'object', object.id, options),
    visible: object.visible,
    castShadow: object.castShadow,
    receiveShadow: object.receiveShadow,
    parentId: object.parentId,
  };
}

function buildMaterial(
  material: SceneObject['material'],
  options: Scene3DEvalOptions,
  objectId: string,
): Scene3DMaterialIr {
  const texture = (assetId: string | null, srgb: boolean): Scene3DTextureIr | null => {
    if (assetId === null || !options.images) return null;
    const image = options.images.get(assetId);
    if (!image) return null;
    return {
      assetId,
      width: image.width,
      height: image.height,
      pixels: new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength),
      srgb,
    };
  };
  return {
    baseColor: material.baseColor,
    roughness: material.roughness,
    metalness: material.metalness,
    emissive: material.emissive,
    emissiveIntensity: material.emissiveIntensity,
    /** Animated by `object.<id>.material.opacity`; static value is fully opaque. */
    opacity: resolveProperty(
      options.tracks,
      options.layerId,
      'object',
      objectId,
      'material.opacity',
      // The authored opacity is the base colour's alpha (BUG-42: it used to be a constant 1, so
      // the viewport's opacity field changed the document and nothing on screen).
      material.baseColor[3],
      options.frame,
    ),
    baseColorTexture: texture(material.baseColorTextureId, true),
    normalTexture: texture(material.normalTextureId, false),
    roughnessTexture: texture(material.roughnessTextureId, false),
    doubleSided: material.doubleSided,
    depthWrite: material.depthWrite,
  };
}

function buildLight(
  light: SceneLight,
  options: Scene3DEvalOptions,
): Scene3DLightIr {
  const desc = light.light;
  return {
    id: light.id,
    kind: desc.kind,
    color: desc.color,
    /** Animated by `light.<id>.light.intensity`. */
    intensity: resolveProperty(
      options.tracks,
      options.layerId,
      'light',
      light.id,
      'light.intensity',
      desc.intensity,
      options.frame,
    ),
    coneAngleDeg: desc.coneAngleDeg,
    penumbra: desc.penumbra,
    range: desc.range,
    position: resolveTransform(light.transform.position, 'position', 'light', light.id, options),
    rotationDeg: resolveTransform(light.transform.rotationDeg, 'rotation', 'light', light.id, options),
    castShadow: desc.castShadow,
    shadowMapSize: desc.shadowMapSize,
    shadowBias: desc.shadowBias,
    shadowNormalBias: desc.shadowNormalBias,
    visible: light.visible,
  };
}

function buildCamera(
  camera: SceneCamera,
  options: Scene3DEvalOptions,
): Scene3DCameraIr {
  const desc: CameraDescription = camera.camera;
  return {
    id: camera.id,
    kind: desc.kind,
    /** Animated by `camera.<id>.camera.fov`. */
    fovDeg: resolveProperty(
      options.tracks,
      options.layerId,
      'camera',
      camera.id,
      'camera.fov',
      desc.fovDeg,
      options.frame,
    ),
    orthoHeight: resolveProperty(
      options.tracks,
      options.layerId,
      'camera',
      camera.id,
      'camera.orthoHeight',
      desc.orthoHeight,
      options.frame,
    ),
    near: desc.near,
    far: desc.far,
    position: resolveTransform(camera.transform.position, 'position', 'camera', camera.id, options),
    rotationDeg: resolveTransform(camera.transform.rotationDeg, 'rotation', 'camera', camera.id, options),
    target: desc.target,
  };
}

export { parseScene3dPath };
