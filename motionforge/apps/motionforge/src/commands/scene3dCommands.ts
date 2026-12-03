/**
 * 3D editing commands.
 *
 * Every persistent 3D change is one of these: a pure `ProjectDocument → ProjectDocument`. The
 * viewport, the inspector, and any future gizmo all call the same functions, which is what makes
 * "no viewport-local duplicate scene state" true rather than aspirational — there is nowhere else
 * for a transform to live, because nothing else can write one.
 *
 * ## Why the scene lives in the document
 *
 * A `Scene3D` is document data: objects, lights, cameras, materials. It is stored on the layer as
 * `layer.scene`, serialised by Stage 5, and diffed by the undo journal like any other field. The
 * *runtime* scene graph (three.js `Object3D`s) is derived state, rebuilt from this — and thrown
 * away and rebuilt from scratch, the picture is identical. That split is the whole of ADR-0006's
 * "runtime graph is derived state" claim.
 *
 * ## Why these return the same reference on a no-op
 *
 * The undo journal records whatever the store returns. A command that rebuilds an identical
 * document fills the history with entries that change nothing, and then "undo" appears broken to
 * an author because the first three presses do nothing visible.
 */
import type { DocumentAsset, ProjectDocument, Layer } from '@mf/doc';
import type { IdSource } from '@mf/core';
import {
  DEFAULT_MATERIAL,
  DEFAULT_SCENE_3D,
  type MaterialDescription,
  type PrimitiveKind,
  type Scene3D,
  type SceneObject,
  type SceneCamera,
  type SceneLight,
  type GeometryParameters,
  DEFAULT_GEOMETRY,
  DEFAULT_CAMERA,
  DEFAULT_LIGHT,
  type Scene3DTargetKind,
  type SceneObjectTransform,
  type SceneEnvironment,
  type SceneToneMapping,
  ENVIRONMENT_INTENSITY_MAX,
  TONE_MAPPING_EXPOSURE_RANGE,
  TONE_MAPPING_OPERATORS,
  MODEL_ANIMATION_LIMITS,
  type ModelAnimation,
} from '@mf/doc';

/** Apply `fn` to the layer with `layerId`, wherever it lives. */
function mapLayer(doc: ProjectDocument, layerId: string, fn: (layer: Layer) => Layer): ProjectDocument {
  let changed = false;
  const compositions = doc.compositions.map((comp) => {
    const index = comp.layers.findIndex((l) => l.id === layerId);
    if (index < 0) return comp;
    const layers = comp.layers.map((l, i) => {
      if (i !== index) return l;
      const next = fn(l);
      if (next === l) return l;
      changed = true;
      return next;
    });
    return changed ? { ...comp, layers } : comp;
  });
  return changed ? { ...doc, compositions } : doc;
}

/** Apply `fn` to the scene of a 3D layer. A non-3D or scene-less layer is returned unchanged. */
function mapScene(doc: ProjectDocument, layerId: string, fn: (scene: Scene3D) => Scene3D): ProjectDocument {
  return mapLayer(doc, layerId, (layer) => {
    if (layer.kind !== 'scene3d') return layer;
    const scene = layer.scene ?? DEFAULT_SCENE_3D;
    const next = fn(scene);
    return next === scene ? layer : { ...layer, scene: next };
  });
}

/* ------------------------------------------------------------------ *
 * Objects
 * ------------------------------------------------------------------ */

export interface AddObjectOptions {
  readonly primitive: PrimitiveKind;
  readonly name?: string;
  readonly geometry?: Partial<GeometryParameters>;
  readonly material?: Partial<MaterialDescription>;
  /** Local position. Defaults to the origin. */
  readonly position?: readonly [number, number, number];
  readonly parentId?: string | null;
}

export function addSceneObject(
  doc: ProjectDocument,
  layerId: string,
  options: AddObjectOptions,
  ids: IdSource,
): { readonly doc: ProjectDocument; readonly objectId: string } {
  const objectId = ids.next();
  const object: SceneObject = {
    id: objectId,
    name: options.name ?? defaultNameFor(options.primitive),
    primitive: options.primitive,
    /**
     * Primitives share one parameter bag. A sphere ignores `width`; a box ignores `radius` — the
     * unused fields simply travel along. Per-primitive defaults would mean a `Record<PrimitiveKind,
     * GeometryParameters>`, which reads as precision but only duplicates one object seven times.
     */
    geometry: { ...DEFAULT_GEOMETRY, ...options.geometry },
    material: { ...DEFAULT_MATERIAL, ...options.material },
    transform: {
      position: options.position ?? [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
    },
    visible: true,
    castShadow: true,
    receiveShadow: true,
    parentId: options.parentId ?? null,
  };
  const next = mapScene(doc, layerId, (scene) => ({ ...scene, objects: [...scene.objects, object] }));
  return { doc: next, objectId };
}

export function removeSceneObject(doc: ProjectDocument, layerId: string, objectId: string): ProjectDocument {
  return mapScene(doc, layerId, (scene) => {
    if (!scene.objects.some((o) => o.id === objectId)) return scene;
    /**
     * Removing a parent must not orphan its children into the void.
     *
     * They are promoted to the root, which matches what `validateScene3D` does for an orphan:
     * the object stays where its own transform says, and the author can re-parent it. The
     * alternative — deleting the subtree — destroys work the author did not ask to lose.
     */
    const objects = scene.objects
      .filter((o) => o.id !== objectId)
      .map((o) => (o.parentId === objectId ? { ...o, parentId: null } : o));
    return { ...scene, objects };
  });
}

/** Replace one object wholesale. Used by gizmo drags (which compute a full transform) and the inspector. */
export function updateSceneObject(
  doc: ProjectDocument,
  layerId: string,
  objectId: string,
  patch: Partial<Omit<SceneObject, 'id'>>,
): ProjectDocument {
  return mapScene(doc, layerId, (scene) => {
    const index = scene.objects.findIndex((o) => o.id === objectId);
    if (index < 0) return scene;
    const current = scene.objects[index]!;
    const next = { ...current, ...patch };
    /**
     * A patch that changes nothing is not a command.
     *
     * **`transform` must be compared by value, not by reference.** The first version compared
     * `next.transform === current.transform`, which is only true when the patch omitted the
     * transform entirely — a caller that built an equal-but-new transform object was treated as a
     * no-op. That is not a theoretical case: the viewport gizmo copies `selected.transform`,
     * mutates one axis and passes the copy, so the object never moved. The nudge buttons looked
     * wired, ran without error, and changed nothing in the document.
     *
     * Everything else here is a primitive or immutable-by-construction value where `===` is the
     * right test; `transform` and `material` are objects a caller legitimately rebuilds, so those
     * two compare structurally.
     */
    if (
      next.name === current.name &&
      sameTransform(next.transform, current.transform) &&
      sameMaterial(next.material, current.material) &&
      next.visible === current.visible &&
      next.castShadow === current.castShadow &&
      next.receiveShadow === current.receiveShadow &&
      next.parentId === current.parentId
    ) {
      return scene;
    }
    return { ...scene, objects: scene.objects.map((o, i) => (i === index ? next : o)) };
  });
}

/**
 * Choose the clip a model object plays, or `null` to draw it at rest (R8.8). Values are clamped to
 * what the document accepts — a non-integer clip index is not a clip, so it is refused (no change).
 * Primitives do not play clips; asking is a no-op, as is setting what is already set.
 */
export function setModelAnimation(doc: ProjectDocument, layerId: string, objectId: string, animation: ModelAnimation | null): ProjectDocument {
  return mapScene(doc, layerId, (scene) => {
    const index = scene.objects.findIndex((o) => o.id === objectId);
    const current = scene.objects[index];
    if (!current || current.primitive !== 'model') return scene;
    let next: SceneObject;
    if (animation === null) {
      if (!current.animation) return scene;
      const { animation: _dropped, ...rest } = current;
      next = rest;
    } else {
      const { maxClip, maxSpeed, maxOffsetFrames } = MODEL_ANIMATION_LIMITS;
      if (!Number.isInteger(animation.clip) || animation.clip < 0 || animation.clip > maxClip) return scene;
      const clamp = (value: number, limit: number, fallback: number) => (Number.isFinite(value) ? Math.min(limit, Math.max(-limit, value)) : fallback);
      const value: ModelAnimation = {
        clip: animation.clip,
        speed: clamp(animation.speed, maxSpeed, 1),
        offsetFrames: clamp(animation.offsetFrames, maxOffsetFrames, 0),
        loop: animation.loop,
      };
      const was = current.animation;
      if (was && was.clip === value.clip && was.speed === value.speed && was.offsetFrames === value.offsetFrames && was.loop === value.loop) return scene;
      next = { ...current, animation: value };
    }
    return { ...scene, objects: scene.objects.map((o, i) => (i === index ? next : o)) };
  });
}

/** Set one object's local transform. The gizmo's single entry point. */
export function setObjectTransform(
  doc: ProjectDocument,
  layerId: string,
  objectId: string,
  transform: SceneObject['transform'],
): ProjectDocument {
  return updateSceneObject(doc, layerId, objectId, { transform });
}

export function setObjectMaterial(
  doc: ProjectDocument,
  layerId: string,
  objectId: string,
  material: Partial<MaterialDescription>,
): ProjectDocument {
  return mapScene(doc, layerId, (scene) => {
    const index = scene.objects.findIndex((o) => o.id === objectId);
    if (index < 0) return scene;
    const current = scene.objects[index]!;
    const nextMaterial = { ...current.material, ...material };
    return {
      ...scene,
      objects: scene.objects.map((o, i) => (i === index ? { ...o, material: nextMaterial } : o)),
    };
  });
}

/* ------------------------------------------------------------------ *
 * Lights and cameras
 * ------------------------------------------------------------------ */

export function addSceneLight(
  doc: ProjectDocument,
  layerId: string,
  kind: SceneLight['light']['kind'],
  ids: IdSource,
  position: readonly [number, number, number] = [3, 4, 5],
): { readonly doc: ProjectDocument; readonly lightId: string } {
  const lightId = ids.next();
  const light: SceneLight = {
    id: lightId,
    name: `${kind[0]!.toUpperCase()}${kind.slice(1)} Light`,
    light: {
      ...DEFAULT_LIGHT,
      kind,
      /**
       * Sensible per-kind overrides. A point light at intensity 2 with no falloff range floods a
       * scene; a spot light with the default 30° cone and no penumbra draws a hard-edged circle.
       */
      ...(kind === 'point' ? { intensity: 8, range: 12 } : {}),
      ...(kind === 'spot' ? { intensity: 6, coneAngleDeg: 35, penumbra: 0.35 } : {}),
      ...(kind === 'ambient' ? { intensity: 0.4, castShadow: false } : {}),
    },
    transform: { position, rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
    visible: true,
  };
  const next = mapScene(doc, layerId, (scene) => ({ ...scene, lights: [...scene.lights, light] }));
  return { doc: next, lightId };
}

export function removeSceneLight(doc: ProjectDocument, layerId: string, lightId: string): ProjectDocument {
  return mapScene(doc, layerId, (scene) =>
    scene.lights.some((l) => l.id === lightId)
      ? { ...scene, lights: scene.lights.filter((l) => l.id !== lightId) }
      : scene,
  );
}

export function updateSceneLight(
  doc: ProjectDocument,
  layerId: string,
  lightId: string,
  patch: Partial<Omit<SceneLight, 'id'>>,
): ProjectDocument {
  return mapScene(doc, layerId, (scene) => ({
    ...scene,
    lights: scene.lights.map((l) => (l.id === lightId ? { ...l, ...patch } : l)),
  }));
}

export function addSceneCamera(
  doc: ProjectDocument,
  layerId: string,
  ids: IdSource,
): { readonly doc: ProjectDocument; readonly cameraId: string } {
  const cameraId = ids.next();
  const camera: SceneCamera = {
    id: cameraId,
    name: 'Camera',
    camera: { ...DEFAULT_CAMERA },
    transform: { position: [0, 0, 5], rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
  };
  const next = mapScene(doc, layerId, (scene) => ({
    ...scene,
    cameras: [...scene.cameras, camera],
    // A newly added camera becomes active. Adding a camera the author then has to select before
    // seeing anything is a step that exists only because the code found it convenient.
    activeCameraId: scene.activeCameraId ?? cameraId,
  }));
  return { doc: next, cameraId };
}

export function removeSceneCamera(doc: ProjectDocument, layerId: string, cameraId: string): ProjectDocument {
  return mapScene(doc, layerId, (scene) => {
    if (!scene.cameras.some((c) => c.id === cameraId)) return scene;
    const cameras = scene.cameras.filter((c) => c.id !== cameraId);
    return {
      ...scene,
      cameras,
      activeCameraId:
        scene.activeCameraId === cameraId ? (cameras[0]?.id ?? null) : scene.activeCameraId,
    };
  });
}

export function updateSceneCamera(
  doc: ProjectDocument,
  layerId: string,
  cameraId: string,
  patch: Partial<Omit<SceneCamera, 'id'>>,
): ProjectDocument {
  return mapScene(doc, layerId, (scene) => ({
    ...scene,
    cameras: scene.cameras.map((c) => (c.id === cameraId ? { ...c, ...patch } : c)),
  }));
}

export function setActiveCamera(doc: ProjectDocument, layerId: string, cameraId: string | null): ProjectDocument {
  return mapScene(doc, layerId, (scene) =>
    scene.activeCameraId === cameraId ? scene : { ...scene, activeCameraId: cameraId },
  );
}

/* ------------------------------------------------------------------ *
 * Scene settings
 * ------------------------------------------------------------------ */

export function updateSceneSettings(
  doc: ProjectDocument,
  layerId: string,
  patch: Partial<
    Pick<Scene3D, 'ambientColor' | 'ambientIntensity' | 'background' | 'shadowsEnabled'>
  >,
): ProjectDocument {
  return mapScene(doc, layerId, (scene) => ({ ...scene, ...patch }));
}

/**
 * Turn an existing layer into a 3D layer.
 *
 * The layer keeps its id, name, and transform, and gains an empty scene. Deliberately additive:
 * converting is not "delete and recreate", because every track, mask and effect that referenced
 * the layer would break if the id changed.
 */
export function convertLayerTo3d(doc: ProjectDocument, layerId: string): ProjectDocument {
  return mapLayer(doc, layerId, (layer) =>
    layer.kind === 'scene3d' ? layer : { ...layer, kind: 'scene3d', scene: layer.scene ?? DEFAULT_SCENE_3D },
  );
}

function sameTransform(a: SceneObject['transform'], b: SceneObject['transform']): boolean {
  return (
    a.position[0] === b.position[0] &&
    a.position[1] === b.position[1] &&
    a.position[2] === b.position[2] &&
    a.rotationDeg[0] === b.rotationDeg[0] &&
    a.rotationDeg[1] === b.rotationDeg[1] &&
    a.rotationDeg[2] === b.rotationDeg[2] &&
    a.scale[0] === b.scale[0] &&
    a.scale[1] === b.scale[1] &&
    a.scale[2] === b.scale[2]
  );
}

function sameMaterial(a: SceneObject['material'], b: SceneObject['material']): boolean {
  return (
    a.baseColor[0] === b.baseColor[0] &&
    a.baseColor[1] === b.baseColor[1] &&
    a.baseColor[2] === b.baseColor[2] &&
    a.baseColor[3] === b.baseColor[3] &&
    a.roughness === b.roughness &&
    a.metalness === b.metalness &&
    a.emissive[0] === b.emissive[0] &&
    a.emissive[1] === b.emissive[1] &&
    a.emissive[2] === b.emissive[2] &&
    a.emissive[3] === b.emissive[3] &&
    a.emissiveIntensity === b.emissiveIntensity &&
    a.baseColorTextureId === b.baseColorTextureId &&
    a.normalTextureId === b.normalTextureId &&
    a.roughnessTextureId === b.roughnessTextureId &&
    a.doubleSided === b.doubleSided &&
    a.depthWrite === b.depthWrite
  );
}

function defaultNameFor(primitive: PrimitiveKind): string {
  const names: Record<PrimitiveKind, string> = {
    box: 'Box',
    sphere: 'Sphere',
    plane: 'Plane',
    cylinder: 'Cylinder',
    cone: 'Cone',
    torus: 'Torus',
    capsule: 'Capsule',
  };
  return names[primitive];
}

/* ------------------------------------------------------------------ *
 * Targets: objects, lights and cameras, addressed alike (R6.1–R6.4)
 * ------------------------------------------------------------------ */

/** A selectable thing in a 3D scene. Objects, lights and cameras share an id space. */
export interface Scene3DTargetRef {
  readonly kind: Scene3DTargetKind;
  readonly id: string;
}

/** The target with `id`, whichever list it is in. */
export function targetById(scene: Scene3D, id: string): (Scene3DTargetRef & { readonly name: string; readonly transform: SceneObjectTransform }) | null {
  const object = scene.objects.find((o) => o.id === id);
  if (object) return { kind: 'object', id, name: object.name, transform: object.transform };
  const light = scene.lights.find((l) => l.id === id);
  if (light) return { kind: 'light', id, name: light.name, transform: light.transform };
  const camera = scene.cameras.find((c) => c.id === id);
  if (camera) return { kind: 'camera', id, name: camera.name, transform: camera.transform };
  return null;
}

/** Set any target's local transform: the gizmo's and the nudge buttons' one write. */
export function setTargetTransform(doc: ProjectDocument, layerId: string, target: Scene3DTargetRef, transform: SceneObjectTransform): ProjectDocument {
  if (target.kind === 'object') return setObjectTransform(doc, layerId, target.id, transform);
  if (target.kind === 'light') return updateSceneLight(doc, layerId, target.id, { transform });
  return updateSceneCamera(doc, layerId, target.id, { transform });
}

/** The material slots an image can be assigned to (R6.3). */
export type TextureSlot = 'baseColorTextureId' | 'normalTextureId' | 'roughnessTextureId';
export const TEXTURE_SLOTS: readonly { readonly slot: TextureSlot; readonly label: string }[] = Object.freeze([
  { slot: 'baseColorTextureId', label: 'Base colour' },
  { slot: 'normalTextureId', label: 'Normal' },
  { slot: 'roughnessTextureId', label: 'Roughness' },
]);

/**
 * Assign an image asset to one of an object's material texture slots, or clear it (`null`).
 *
 * The image may come from the document's manifest or from the media `library` (the store's records).
 * A library image is declared in the manifest by this same edit, so it is one undo entry and the
 * project packages the file it now uses (BUG-50: before, only already-declared images could be
 * assigned, and a freshly imported one could not).
 *
 * Refused — returns `{ refused }` and no document — when the asset does not exist or is not a still
 * image: a video or an audio clip in a texture slot would render nothing, silently.
 */
export function assignTexture(
  doc: ProjectDocument,
  layerId: string,
  objectId: string,
  slot: TextureSlot,
  assetId: string | null,
  library: readonly DocumentAsset[] = [],
): { readonly doc: ProjectDocument } | { readonly refused: string } {
  let withAsset = doc;
  if (assetId !== null) {
    const declared = (doc.assets ?? []).find((a) => a.id === assetId);
    const asset = declared ?? library.find((a) => a.id === assetId);
    if (!asset) return { refused: 'That image is not in this project.' };
    if (asset.kind !== 'image') return { refused: `“${asset.name}” is not a still image; only images can be textures.` };
    if (!declared) {
      // The manifest's fields only: a library record also carries store bookkeeping (`importedAt`).
      const manifestEntry: DocumentAsset = {
        id: asset.id,
        name: asset.name,
        mimeType: asset.mimeType,
        bytes: asset.bytes,
        width: asset.width,
        height: asset.height,
        hash: asset.hash,
        colourSpace: asset.colourSpace,
        kind: 'image',
      };
      withAsset = { ...doc, assets: [...(doc.assets ?? []), manifestEntry] };
    }
  }
  const layer = withAsset.compositions.flatMap((c) => c.layers).find((l) => l.id === layerId);
  const object = layer?.scene?.objects.find((o) => o.id === objectId);
  if (!object) return { refused: 'That object is not in this scene.' };
  return { doc: updateSceneObject(withAsset, layerId, objectId, { material: { ...object.material, [slot]: assetId } }) };
}

/**
 * Add an imported model to a 3D layer's scene as a new object (R6.5).
 *
 * `asset` is the library's record; it is declared in the document's asset manifest if it is not
 * there yet, because the manifest is what packages a project's files and what names a missing one.
 * The object is placed at the origin with the model's own scale and pivot — the file's authored
 * placement — and named after the file.
 *
 * Refused when the asset is not a model, or the layer is not a 3D layer: either would add an object
 * that draws nothing.
 */
export function addModelObject(
  doc: ProjectDocument,
  layerId: string,
  asset: DocumentAsset,
  ids: IdSource,
): { readonly doc: ProjectDocument; readonly objectId: string } | { readonly refused: string } {
  if (asset.kind !== 'model' || !asset.model) return { refused: `“${asset.name}” is not a 3D model.` };
  const layer = doc.compositions.flatMap((c) => c.layers).find((l) => l.id === layerId);
  if (layer?.kind !== 'scene3d') return { refused: 'Models can only be added to a 3D layer.' };
  const declared = (doc.assets ?? []).some((a) => a.id === asset.id);
  const manifestEntry: DocumentAsset = {
    id: asset.id,
    name: asset.name,
    mimeType: asset.mimeType,
    bytes: asset.bytes,
    width: 0,
    height: 0,
    hash: asset.hash,
    colourSpace: asset.colourSpace,
    kind: 'model',
    model: asset.model,
  };
  const withAsset: ProjectDocument = declared ? doc : { ...doc, assets: [...(doc.assets ?? []), manifestEntry] };
  const objectId = ids.next();
  const object: SceneObject = {
    id: objectId,
    name: asset.name.replace(/\.(glb|gltf)$/i, '') || 'Model',
    primitive: 'model',
    modelAssetId: asset.id,
    geometry: DEFAULT_GEOMETRY,
    material: DEFAULT_MATERIAL,
    transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
    visible: true,
    castShadow: true,
    receiveShadow: true,
    parentId: null,
  };
  const next = mapScene(withAsset, layerId, (scene) => ({ ...scene, objects: [...scene.objects, object] }));
  return { doc: next, objectId };
}

/**
 * Light a 3D layer with an environment map (R6.7), keeping its intensity and background choice if
 * it already had one. The asset is declared in the manifest, as for a model. Refused when the asset
 * is not an environment map or the layer is not a 3D layer.
 */
export function setSceneEnvironmentAsset(
  doc: ProjectDocument,
  layerId: string,
  asset: DocumentAsset,
): { readonly doc: ProjectDocument } | { readonly refused: string } {
  if (asset.kind !== 'environment') return { refused: `“${asset.name}” is not an environment map.` };
  const layer = doc.compositions.flatMap((c) => c.layers).find((l) => l.id === layerId);
  if (layer?.kind !== 'scene3d') return { refused: 'Environment maps light 3D layers. Select a 3D layer first.' };
  const declared = (doc.assets ?? []).some((a) => a.id === asset.id);
  const manifestEntry: DocumentAsset = {
    id: asset.id,
    name: asset.name,
    mimeType: asset.mimeType,
    bytes: asset.bytes,
    width: asset.width,
    height: asset.height,
    hash: asset.hash,
    colourSpace: asset.colourSpace,
    kind: 'environment',
  };
  const withAsset: ProjectDocument = declared ? doc : { ...doc, assets: [...(doc.assets ?? []), manifestEntry] };
  return {
    doc: mapScene(withAsset, layerId, (scene) => ({
      ...scene,
      environment: { assetId: asset.id, intensity: scene.environment?.intensity ?? 1, background: scene.environment?.background ?? false },
    })),
  };
}

/** Change a scene's environment intensity or background flag, or remove it (`null`). */
export function updateSceneEnvironment(
  doc: ProjectDocument,
  layerId: string,
  patch: Partial<Pick<SceneEnvironment, 'intensity' | 'background'>> | null,
): ProjectDocument {
  return mapScene(doc, layerId, (scene) => {
    if (patch === null) return scene.environment ? { ...scene, environment: null } : scene;
    if (!scene.environment) return scene;
    const intensity = patch.intensity === undefined || !Number.isFinite(patch.intensity)
      ? scene.environment.intensity
      : Math.min(ENVIRONMENT_INTENSITY_MAX, Math.max(0, patch.intensity));
    return { ...scene, environment: { ...scene.environment, ...patch, intensity } };
  });
}

/**
 * Set a scene's tone mapping (F3): its curve, its exposure (stops), or both. Choosing `none`
 * removes the field, so a scene that never used tone mapping and one that turned it off serialise
 * the same. An unknown operator or a non-finite exposure is ignored; exposure is clamped.
 */
export function updateSceneToneMapping(
  doc: ProjectDocument,
  layerId: string,
  patch: Partial<SceneToneMapping>,
): ProjectDocument {
  return mapScene(doc, layerId, (scene) => {
    const current = scene.toneMapping ?? { operator: 'none' as const, exposure: 0 };
    const operator = patch.operator !== undefined && TONE_MAPPING_OPERATORS.includes(patch.operator) ? patch.operator : current.operator;
    const exposure = patch.exposure !== undefined && Number.isFinite(patch.exposure)
      ? Math.min(TONE_MAPPING_EXPOSURE_RANGE, Math.max(-TONE_MAPPING_EXPOSURE_RANGE, patch.exposure))
      : current.exposure;
    if (operator === 'none') {
      if (!('toneMapping' in scene)) return scene;
      const { toneMapping: _dropped, ...rest } = scene;
      return rest;
    }
    if (scene.toneMapping && scene.toneMapping.operator === operator && scene.toneMapping.exposure === exposure) return scene;
    return { ...scene, toneMapping: { operator, exposure } };
  });
}
