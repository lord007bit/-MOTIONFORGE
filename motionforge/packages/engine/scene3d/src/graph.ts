/**
 * The scene graph adapter — Flag I, implemented.
 *
 * `buildOrUpdate(ir, cache)` is the contract. This file is the only place that creates
 * `Object3D`s, and the only place that decides what an incremental update does.
 *
 * ## Stable identity
 *
 * A `LayerId → Object3D` map (here `objectId → Object3D`, since objects are the 3D unit) is
 * kept across frames. The same object id yields the **same** `Object3D` instance for as long as
 * it exists. That is what makes the update cheap and what makes per-object GPU state (and any
 * future per-object effect) survive a frame.
 *
 * The test for it is `object.uuid`: a rebuild that produced new objects would change uuids.
 * Nothing in this file sets `uuid`, so a change can only come from recreating the object.
 *
 * ## What an update does, in order
 *
 *   1. Prune objects that are no longer in the IR (detach, release their cache references).
 *   2. Create objects that are new (retain geometry and material from the caches).
 *   3. Update transforms, visibility, and material *values* in place.
 *   4. Re-parent only where the parent actually changed.
 *
 * Steps 3 and 4 are separate on purpose: parenting is the expensive one (it mutates the scene
 * tree) and almost never changes, while transforms change every frame.
 */
import {
  AmbientLight,
  DirectionalLight,
  Group,
  Mesh,
  Object3D,
  PerspectiveCamera,
  OrthographicCamera,
  PointLight,
  Scene,
  SpotLight,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import type { Scene3DCameraIr, Scene3DNode, Scene3DObjectIr } from '@mf/ir';
import { ResourceCache, geometryKey, materialKey } from './cache.js';
import { buildGeometry, type GeometrySpec, type PrimitiveName } from './geometry.js';
import { TextureCache, buildMaterial } from './materials.js';

const DEG_TO_RAD = Math.PI / 180;

/**
 * What the caller renders through.
 *
 * Deliberately not a bare `Scene`: a caller holding a `Scene` can add objects to it, and then
 * there are two owners. The handle exposes exactly what rendering needs, plus counters that make
 * disposal auditable.
 */
export interface RenderHandle {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera | OrthographicCamera;
  /** Objects currently in the graph, by id. Read-only view. */
  readonly objects: ReadonlyMap<string, Object3D>;
  /** The first object id that should be selected, if any — the adapter imposes no selection. */
  readonly stats: SceneGraphStats;
  dispose(): void;
}

export interface SceneGraphStats {
  /** Objects in the graph after the update. */
  readonly objectCount: number;
  readonly lightCount: number;
  /** Objects created this call. */
  readonly created: number;
  /** Objects removed this call. */
  readonly removed: number;
  /** Objects whose transform was written this call. */
  readonly updated: number;
  readonly geometry: ReturnType<ResourceCache<BufferGeometry>['stats']>;
  readonly material: ReturnType<ResourceCache<Material>['stats']>;
}

/**
 * The cache, owned by the caller and outliving any single frame.
 *
 * Separate from the handle so that a resize, a device reset, or a switch to a different 3D layer
 * can throw away the graph while keeping the (expensive) geometry and materials. The handle owns
 * objects; the cache owns GPU resources.
 */
export interface SceneCache {
  readonly geometry: ResourceCache<BufferGeometry>;
  readonly material: ResourceCache<Material>;
  readonly textures: TextureCache;
  /** Everything, released. */
  dispose(): void;
}

export function createSceneCache(): SceneCache {
  /**
   * One texture cache shared by every material, created before the material cache so the
   * material factory can upload maps. Textures are keyed by asset id, so two materials using the
   * same image upload it once.
   */
  const materialTextures = new TextureCache();
  const geometry = new ResourceCache<BufferGeometry>((key) => {
    const [primitive, rest] = key.split('|');
    const spec = parseSpec(rest ?? '');
    return buildGeometry(primitive as PrimitiveName, spec);
  });
  const material = new ResourceCache<Material>((key) => {
    /**
     * Materials are rebuilt from the key rather than from the IR.
     *
     * The key contains everything that affects the shader, so rebuilding from it is equivalent
     * to rebuilding from the IR — and it means a cache hit can be proven correct by construction
     * rather than by trusting that the caller passed the same IR it did last time.
     */
    return buildMaterialForCacheKey(key, materialTextures);
  });
  return {
    geometry,
    material,
    textures: materialTextures,
    dispose(): void {
      geometry.disposeAll();
      material.disposeAll();
      materialTextures.dispose();
    },
  };
}

/**
 * Rebuild a material from a cache key.
 *
 * The key is the serialised parameter list, so this parses it back. It looks redundant next to
 * `buildMaterial(ir)` — and it is — but it is what lets the cache be a plain
 * `ResourceCache<Material>` with no knowledge of IR, and it guarantees a hit and a miss produce
 * identical materials.
 */
function buildMaterialForCacheKey(key: string, textures: TextureCache): Material {
  const parts = key.split('|');
  // parts: mat, baseColor, roughness, metalness, emissive, emissiveIntensity, opacity, side, depth,
  // base-colour map (`<asset>:s|l`), normal map, roughness map ('-' for none).
  /**
   * The maps the key names (BUG-44: they were dropped here, so no texture ever rendered).
   * `buildOrUpdate` has uploaded them before asking for this material, so they are looked up, not
   * rebuilt: the key carries no pixels. A stand-in IR names the asset; `buildMaterial` resolves it
   * through `TextureCache.lookup`.
   */
  const map = (part: string | undefined, srgbDefault: boolean) => {
    if (!part || part === '-') return null;
    const colon = srgbDefault ? part.lastIndexOf(':') : -1;
    const assetId = colon > 0 ? part.slice(0, colon) : part;
    const srgb = colon > 0 ? part.slice(colon + 1) === 's' : srgbDefault;
    return textures.lookup(assetId, srgb) ? { assetId, width: 0, height: 0, pixels: new Uint8Array(0), srgb } : null;
  };
  const colour = (s: string | undefined): [number, number, number] => {
    const v = (s ?? '0,0,0').split(',').map(Number);
    return [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0];
  };
  const [r, g, b] = colour(parts[1]);
  const [er, eg, eb] = colour(parts[4]);
  return buildMaterial(
    {
      baseColor: [r, g, b, 1],
      roughness: Number(parts[2] ?? 0.5),
      metalness: Number(parts[3] ?? 0),
      emissive: [er, eg, eb, 1],
      emissiveIntensity: Number(parts[5] ?? 0),
      opacity: Number(parts[6] ?? 1),
      baseColorTexture: map(parts[9], true),
      normalTexture: map(parts[10], false),
      roughnessTexture: map(parts[11], false),
      doubleSided: parts[7] === 'ds',
      depthWrite: parts[8] === 'dw',
    },
    textures,
  );
}

/** Parse the `a=1,b=2` tail of a geometry key back into a spec. */
function parseSpec(rest: string): GeometrySpec {
  const values: Record<string, number> = {};
  for (const part of rest.split(',')) {
    const [name, raw] = part.split('=');
    if (name && raw !== undefined) values[name] = Number(raw);
  }
  return {
    width: values['width'] ?? 1,
    height: values['height'] ?? 1,
    depth: values['depth'] ?? 1,
    radius: values['radius'] ?? 0.5,
    length: values['length'] ?? 1,
    tube: values['tube'] ?? 0.2,
    segments: values['segments'] ?? 32,
    heightSegments: values['heightSegments'] ?? 16,
    tubularSegments: values['tubularSegments'] ?? 48,
    smooth: values['smooth'] ?? 1,
  };
}

/** Per-object bookkeeping the graph needs and three does not hold. */
interface ObjectRecord {
  readonly id: string;
  readonly object: Object3D;
  geometryKey: string;
  materialKey: string;
}

/**
 * Build or update the scene graph from IR.
 *
 * The function is deliberately monolithic rather than split into "create" and "update" entry
 * points: a caller that could choose would eventually choose wrong (create every frame), and
 * the incremental behaviour is the whole point of the adapter.
 */
export function buildOrUpdate(ir: Scene3DNode, cache: SceneCache, previous: RenderHandle | null): RenderHandle {
  const scene = previous?.scene ?? new Scene();
  const records = new Map<string, ObjectRecord>();
  /** Carry forward the previous frame's records so identity is preserved. */
  for (const [id, object] of previous?.objects ?? []) {
    const prior = (object.userData as { mfRecord?: ObjectRecord }).mfRecord;
    if (prior && prior.id === id) records.set(id, prior);
  }

  const seen = new Set<string>();
  let created = 0;
  let removed = 0;
  let updated = 0;

  // ---- 1 & 2: prune, then create ------------------------------------------------
  const wanted = new Set(ir.objects.map((o) => o.id));
  for (const [id, record] of [...records]) {
    if (wanted.has(id)) continue;
    record.object.removeFromParent();
    /**
     * Releasing, not disposing: the geometry may still be in use by another object. The cache
     * disposes at zero references, which is the only safe rule once sharing exists.
     */
    cache.geometry.release(record.geometryKey);
    cache.material.release(record.materialKey);
    records.delete(id);
    removed += 1;
  }

  // ---- 3: update each object ----------------------------------------------------
  for (const objectIr of ir.objects) {
    seen.add(objectIr.id);
    let record = records.get(objectIr.id);

    if (!record) {
      const mesh = new Mesh();
      record = {
        id: objectIr.id,
        object: mesh,
        geometryKey: '',
        materialKey: '',
      };
      mesh.userData['mfRecord'] = record;
      records.set(objectIr.id, record);
      created += 1;
    }

    const gKey = geometryKey(objectIr.primitive, objectIr.geometry);
    const mKey = materialKey(objectIr.material);

    if (record.geometryKey !== gKey) {
      const geometry = cache.geometry.retain(gKey);
      const mesh = record.object as Mesh;
      mesh.geometry = geometry;
      if (record.geometryKey !== '') cache.geometry.release(record.geometryKey);
      record.geometryKey = gKey;
    }
    if (record.materialKey !== mKey) {
      // Upload this object's maps first: the material factory builds from the key and finds the
      // textures by asset id (BUG-44).
      const m = objectIr.material;
      if (m.baseColorTexture) cache.textures.get(m.baseColorTexture);
      if (m.normalTexture) cache.textures.get(m.normalTexture);
      if (m.roughnessTexture) cache.textures.get(m.roughnessTexture);
      const material = cache.material.retain(mKey);
      (record.object as Mesh).material = material;
      if (record.materialKey !== '') cache.material.release(record.materialKey);
      record.materialKey = mKey;
    }

    applyTransform(record.object, objectIr);
    record.object.visible = objectIr.visible;
    record.object.castShadow = objectIr.castShadow;
    record.object.receiveShadow = objectIr.receiveShadow;
    record.object.name = objectIr.id;
    updated += 1;
  }

  // ---- 4: reparent only where it changed ----------------------------------------
  /**
   * Parenting is done after creation so a child can reference a parent that appears later in
   * the IR list. Without this pass a scene whose array order did not match its hierarchy would
   * silently flatten — objects would render at the root, in the right places by luck of their
   * world-space transforms, until the first parent moved.
   */
  for (const objectIr of ir.objects) {
    const record = records.get(objectIr.id);
    if (!record) continue;
    const desiredParent: Object3D =
      objectIr.parentId !== null ? records.get(objectIr.parentId)?.object ?? scene : scene;
    if (record.object.parent !== desiredParent) {
      desiredParent.add(record.object);
    }
  }

  // ---- lights ---------------------------------------------------------------
  for (const light of ir.lights) {
    const existing = scene.getObjectByName(`light:${light.id}`);
    const object =
      existing ??
      createLight(light.kind);
    object.name = `light:${light.id}`;
    object.visible = light.visible;
    if (object instanceof Object3D) {
      object.position.set(light.position[0], light.position[1], light.position[2]);
      object.rotation.set(
        light.rotationDeg[0] * DEG_TO_RAD,
        light.rotationDeg[1] * DEG_TO_RAD,
        light.rotationDeg[2] * DEG_TO_RAD,
      );
    }
    applyLight(object, light);
    if (!existing) scene.add(object);
  }
  // Remove lights that are gone.
  for (const child of [...scene.children]) {
    if (!child.name.startsWith('light:')) continue;
    const id = child.name.slice('light:'.length);
    if (ir.lights.some((l) => l.id === id)) continue;
    scene.remove(child);
  }

  // ---- ambient + background ---------------------------------------------------
  const ambient = scene.getObjectByName('ambient') as AmbientLight | undefined;
  const ambientLight = ambient ?? new AmbientLight();
  ambientLight.name = 'ambient';
  ambientLight.color.setRGB(ir.ambientColor[0], ir.ambientColor[1], ir.ambientColor[2], 'srgb-linear');
  ambientLight.intensity = ir.ambientIntensity;
  if (!ambient) scene.add(ambientLight);

  scene.background = null; // Cleared via the renderer's clear colour, so alpha survives.

  // ---- camera ----------------------------------------------------------------
  const camera = resolveCamera(ir);
  /** The live id → object view. Shared with the handle so disposal is visible through it. */
  const objects = new Map<string, Object3D>();
  for (const [id, record] of records) objects.set(id, record.object);

  return {
    scene,
    camera,
    objects,
    stats: {
      objectCount: objects.size,
      lightCount: ir.lights.length,
      created,
      removed,
      updated,
      geometry: cache.geometry.stats(),
      material: cache.material.stats(),
    },
    dispose(): void {
      for (const record of records.values()) {
        record.object.removeFromParent();
        cache.geometry.release(record.geometryKey);
        cache.material.release(record.materialKey);
      }
      records.clear();
      /**
       * `objects` is the same map the caller reads, not a copy.
       *
       * A snapshot would be a handle that keeps claiming to own objects it has already detached —
       * and the first caller to iterate it after disposal would render a scene of orphans. Clearing
       * it here is what makes `dispose()` mean what it says.
       */
      objects.clear();
    },
  };
}

function applyTransform(object: Object3D, ir: Scene3DObjectIr): void {
  object.position.set(ir.position[0], ir.position[1], ir.position[2]);
  object.rotation.set(
    ir.rotationDeg[0] * DEG_TO_RAD,
    ir.rotationDeg[1] * DEG_TO_RAD,
    ir.rotationDeg[2] * DEG_TO_RAD,
  );
  /**
   * A scale of exactly zero makes the matrix singular; three renders nothing, which is fine, but
   * a negative-zero or denormal scale can produce NaNs in the normal matrix and light the object
   * from a random direction. Clamping the magnitude keeps a degenerate scale benign.
   */
  const gu = (v: number): number => (Number.isFinite(v) ? Math.max(1e-6, Math.abs(v)) * (v < 0 ? -1 : 1) : 1);
  object.scale.set(gu(ir.scale[0]), gu(ir.scale[1]), gu(ir.scale[2]));
}

function createLight(kind: string): Object3D {
  switch (kind) {
    case 'directional':
      return new DirectionalLight();
    case 'point':
      return new PointLight();
    case 'spot':
      return new SpotLight();
    default:
      return new AmbientLight();
  }
}

function applyLight(
  object: Object3D,
  light: {
    readonly color: readonly [number, number, number];
    readonly intensity: number;
    readonly castShadow: boolean;
    readonly shadowMapSize: number;
    readonly shadowBias: number;
    readonly shadowNormalBias: number;
    readonly coneAngleDeg: number;
    readonly penumbra: number;
    readonly range: number;
    readonly kind: string;
  },
): void {
  const typed = object as DirectionalLight | PointLight | SpotLight;
  typed.color.setRGB(light.color[0], light.color[1], light.color[2], 'srgb-linear');
  typed.intensity = light.intensity;
  typed.castShadow = light.castShadow;
  if (typed.shadow) {
    typed.shadow.mapSize.width = light.shadowMapSize;
    typed.shadow.mapSize.height = light.shadowMapSize;
    typed.shadow.bias = light.shadowBias;
    typed.shadow.normalBias = light.shadowNormalBias;
  }
  if (object instanceof SpotLight) {
    object.angle = light.coneAngleDeg * DEG_TO_RAD;
    object.penumbra = light.penumbra;
    object.distance = light.range;
  } else if (object instanceof PointLight) {
    object.distance = light.range;
  }
}

/**
 * Pick the camera for this frame.
 *
 * When no camera object exists the adapter supplies a **default view camera** — not stored in
 * the document, because a default view is not something the author authored. A scene with
 * objects and no camera must still render; refusing to render until a camera exists is a
 * hostile first-run experience for a stage whose whole point is "3D works".
 */
function resolveCamera(ir: Scene3DNode): PerspectiveCamera | OrthographicCamera {
  const active = ir.cameras.find((c) => c.id === ir.activeCameraId) ?? ir.cameras[0] ?? null;
  const aspect = ir.height > 0 ? ir.width / ir.height : 1;
  if (!active) {
    const fallback = new PerspectiveCamera(45, aspect, 0.1, 1000);
    fallback.position.set(0, 0, 5);
    fallback.lookAt(0, 0, 0);
    return fallback;
  }
  return cameraFromIr(active, aspect);
}

function cameraFromIr(camera: Scene3DCameraIr, aspect: number): PerspectiveCamera | OrthographicCamera {
  const orthoHeight = camera.orthoHeight;
  const orthoWidth = orthoHeight * aspect;
  const built =
    camera.kind === 'orthographic'
      ? new OrthographicCamera(-orthoWidth / 2, orthoWidth / 2, orthoHeight / 2, -orthoHeight / 2, camera.near, camera.far)
      : new PerspectiveCamera(camera.fovDeg, aspect, camera.near, camera.far);
  built.position.set(camera.position[0], camera.position[1], camera.position[2]);
  built.rotation.set(
    camera.rotationDeg[0] * DEG_TO_RAD,
    camera.rotationDeg[1] * DEG_TO_RAD,
    camera.rotationDeg[2] * DEG_TO_RAD,
  );
  /**
   * `target` is applied with `lookAt` **only** when the camera has no rotation of its own.
   * A camera that has been rotated by the viewport and also carries a stale target would jump
   * every time the two disagreed; rotation is the authored fact once it exists.
   */
  if (camera.rotationDeg.every((v) => v === 0)) {
    built.lookAt(new Vector3(camera.target[0], camera.target[1], camera.target[2]));
  }
  return built;
}

/** A group is not used today but is the natural container when object hierarchies gain groups. */
export { Group as SceneGroup };
