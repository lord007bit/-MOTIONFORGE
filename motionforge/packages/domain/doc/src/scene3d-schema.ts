/**
 * Stage 10 — the 3D scene model, as **document data**.
 *
 * ## Where the truth lives
 *
 * A project can contain 3D layers. What the author *made* — the objects, their geometry
 * parameters, their materials, their lights, their cameras — is part of the document, saved and
 * loaded like anything else. What three.js builds from it is **derived state**, reconstructed on
 * open and thrown away on close. Getting that direction wrong is the classic failure of 3D
 * integration: the runtime scene graph becomes the thing that is edited, and then it cannot be
 * undone, saved, or diffed.
 *
 * ## Shapes
 *
 * The model is deliberately flat and id-addressed rather than a nested tree:
 *
 *   - `objects` is a flat list; parenting is `parentId`. A tree in the document makes a
 *     re-parent an O(subtree) rewrite and a cycle a possibility that only shows up at render.
 *   - Ids are document ids, so an object survives a reorder, and a track can name it.
 *   - Nothing here holds a matrix, a quaternion or a world transform. Those are computed at
 *     evaluation time, per frame, by `@mf/anim` and the evaluator. A cached world matrix in the
 *     document is a stale world matrix in the document.
 *
 * ## Colour
 *
 * Every colour here is **linear-light**, matching `@mf/ir` (`LinearRgba`). The document may be
 * authored from display-referred values in the UI, but what is stored is linear, and there is
 * exactly one output conversion at the end of the pipeline. Storing display-referred sRGB in a
 * material parameter and hoping is precisely what ADR-0003 exists to prevent.
 */
/**
 * A 3D layer is identified by the document's own layer id.
 *
 * Typed as `string` here rather than importing the branded `LayerId`, which `schema.ts` keeps
 * internal: this module is the scene *model*, and it should be usable from anywhere that has an
 * id without forcing every caller through the brand.
 */
export type Scene3DLayerRef = string;

/* ------------------------------------------------------------------ *
 * Geometry
 * ------------------------------------------------------------------ */

export const PRIMITIVE_KINDS = Object.freeze([
  'box',
  'sphere',
  'plane',
  'cylinder',
  'cone',
  'torus',
  'capsule',
] as const);

export type PrimitiveKind = (typeof PRIMITIVE_KINDS)[number];

export function isPrimitiveKind(value: unknown): value is PrimitiveKind {
  return typeof value === 'string' && (PRIMITIVE_KINDS as readonly string[]).includes(value);
}

/**
 * What a scene object draws: a built-in primitive, or an imported model (v8, R6.5).
 *
 * `'model'` is deliberately not in `PRIMITIVE_KINDS`: that list is what the primitive builder and
 * the "add object" buttons enumerate, and a model has no parameters to build from — it names an
 * asset. Keeping it out means every exhaustive switch over primitives stays exhaustive.
 */
export type SceneObjectKind = PrimitiveKind | 'model';

/**
 * Geometry parameters.
 *
 * One interface with every field present, rather than a discriminated union per primitive.
 * A union is more precise, but it makes "switch this cube to a sphere" a destructive shape
 * change that loses every other setting, and it makes the inspector a different form per kind.
 * Here, switching primitive keeps what still applies and ignores the rest — the same call the
 * inspector already makes for shape layers.
 *
 * `segments` is the shared tessellation control; the specific counts that differ per primitive
 * are expressed through it (height segments, radial segments, tube segments) so an author is not
 * asked to learn four names.
 */
export interface GeometryParameters {
  /** Box / cylinder / cone / capsule extents and plane size. */
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  /** Sphere and torus radius; also the capsule radius. */
  readonly radius: number;
  /** Cylinder / cone / capsule height. */
  readonly length: number;
  /** Torus tube radius. */
  readonly tube: number;
  /** Radial segments (sphere width, cylinder sides, torus ring count). */
  readonly segments: number;
  /** Height segments (sphere height, cylinder length subdivisions). */
  readonly heightSegments: number;
  /** Torus tubular segments. */
  readonly tubularSegments: number;
  /** 0 = flat shading regions, 1 = smooth. */
  readonly smooth: boolean;
}

export const DEFAULT_GEOMETRY: GeometryParameters = Object.freeze({
  width: 1,
  height: 1,
  depth: 1,
  radius: 0.5,
  length: 1,
  tube: 0.2,
  segments: 32,
  heightSegments: 16,
  tubularSegments: 48,
  smooth: true,
});

export const GEOMETRY_LIMITS = Object.freeze({
  minExtent: 0.001,
  maxExtent: 1000,
  minSegments: 1,
  maxSegments: 512,
  maxObjects: 512,
  maxLights: 16,
  maxCameras: 8,
});

/* ------------------------------------------------------------------ *
 * Material
 * ------------------------------------------------------------------ */

/** Linear-light RGBA, `[r, g, b, a]` each in `[0, 1]`. Matches `@mf/ir`'s `LinearRgba`. */
export type LinearRgba4 = readonly [number, number, number, number];

/**
 * A physically based material, in the subset this stage implements.
 *
 * The fields are the ones a *renderer* consumes, not the ones a DCC exposes. There is no
 * clearcoat, sheen, transmission or iridescence here because nothing renders them — a field that
 * is stored but not rendered is a field that silently does nothing, which is worse than its
 * absence.
 */
export interface MaterialDescription {
  readonly baseColor: LinearRgba4;
  /** 0 = mirror, 1 = fully rough. */
  readonly roughness: number;
  /** 0 = dielectric, 1 = metal. */
  readonly metalness: number;
  readonly emissive: LinearRgba4;
  readonly emissiveIntensity: number;
  /** Texture asset id, or `null`. Sampling only; no colour-space guessing. */
  readonly baseColorTextureId: string | null;
  readonly normalTextureId: string | null;
  readonly roughnessTextureId: string | null;
  /** `true` renders both faces. */
  readonly doubleSided: boolean;
  /** `true` writes to the depth buffer; `false` for glass-like overlays. */
  readonly depthWrite: boolean;
}

/**
 * Mid-grey dielectric.
 *
 * Not white: a white dielectric at roughness 0.5 is the least informative material there is —
 * every lighting error is hidden by clipping. 0.5 linear grey shows form and shadows.
 */
export const DEFAULT_MATERIAL: MaterialDescription = Object.freeze({
  baseColor: [0.5, 0.5, 0.5, 1] as LinearRgba4,
  roughness: 0.5,
  metalness: 0,
  emissive: [0, 0, 0, 1] as LinearRgba4,
  emissiveIntensity: 0,
  baseColorTextureId: null,
  normalTextureId: null,
  roughnessTextureId: null,
  doubleSided: false,
  depthWrite: true,
});

/* ------------------------------------------------------------------ *
 * Lights
 * ------------------------------------------------------------------ */

export const LIGHT_KINDS = Object.freeze(['directional', 'point', 'spot', 'ambient'] as const);
export type LightKind = (typeof LIGHT_KINDS)[number];

export function isLightKind(value: unknown): value is LightKind {
  return typeof value === 'string' && (LIGHT_KINDS as readonly string[]).includes(value);
}

export interface LightDescription {
  readonly kind: LightKind;
  /** Linear-light colour. */
  readonly color: readonly [number, number, number];
  /**
   * Intensity in **renderer units**, not photometric ones.
   *
   * Three's lights use different units per type (directional has none, point and spot are
   * candela-like and fall off with distance squared). Exposing "lumens" here would be a claim
   * about physical units this renderer does not make. The range below is chosen so the UI slider
   * is usable in each type's native scale.
   */
  readonly intensity: number;
  /** Only for spot lights: cone half-angle in degrees. */
  readonly coneAngleDeg: number;
  /** Only for spot lights: 0 = hard edge, 1 = fully soft. */
  readonly penumbra: number;
  /** Point and spot: beyond this distance the light contributes nothing. `0` = unlimited. */
  readonly range: number;
  readonly castShadow: boolean;
  /** Shadow map resolution, one of `SHADOW_MAP_SIZES`. */
  readonly shadowMapSize: number;
  /** Shadow bias; the primary acne control. */
  readonly shadowBias: number;
  /** Normal-direction bias; the secondary acne control. */
  readonly shadowNormalBias: number;
}

export const SHADOW_MAP_SIZES = Object.freeze([256, 512, 1024, 2048, 4096] as const);
export type ShadowMapSize = (typeof SHADOW_MAP_SIZES)[number];

export const DEFAULT_LIGHT: LightDescription = Object.freeze({
  kind: 'directional',
  color: [1, 1, 1] as const,
  intensity: 2,
  coneAngleDeg: 30,
  penumbra: 0.2,
  range: 0,
  castShadow: true,
  shadowMapSize: 1024,
  shadowBias: -0.0005,
  shadowNormalBias: 0.02,
});

/* ------------------------------------------------------------------ *
 * Cameras
 * ------------------------------------------------------------------ */

export const CAMERA_KINDS = Object.freeze(['perspective', 'orthographic'] as const);
export type CameraKind = (typeof CAMERA_KINDS)[number];

export interface CameraDescription {
  readonly kind: CameraKind;
  /** Vertical field of view in degrees. Ignored for orthographic cameras. */
  readonly fovDeg: number;
  /** Orthographic half-height in world units. Ignored for perspective cameras. */
  readonly orthoHeight: number;
  readonly near: number;
  readonly far: number;
  /** Point the camera looks at, in world space. */
  readonly target: readonly [number, number, number];
}

export const DEFAULT_CAMERA: CameraDescription = Object.freeze({
  kind: 'perspective',
  fovDeg: 45,
  orthoHeight: 5,
  near: 0.1,
  far: 1000,
  target: [0, 0, 0] as const,
});

/* ------------------------------------------------------------------ *
 * Scene objects
 * ------------------------------------------------------------------ */

/**
 * One object in a 3D scene.
 *
 * `transform` is in **three.js conventions** — Y up, right-handed, degrees for authoring. The
 * 2D composition is Y-down; the conversion happens once, in the compositor, not here. Keeping
 * the 3D model in the convention every 3D tool uses means an imported habit (and an imported
 * file, later) is not silently reflected.
 */
/**
 * Which of a model's clips plays, and how (v11, R8.8). Time comes from the layer: at the layer's
 * own frame `f`, the clip is at `(f − offsetFrames) / fps × speed` seconds, wrapped into the clip
 * when `loop` is on and held at its first or last pose otherwise. So the pose is a function of the
 * document and the frame, nothing else.
 */
export interface ModelAnimation {
  /** Index of the clip in the model file (the order the file lists them in). */
  readonly clip: number;
  /** 1 plays the clip as authored; 0.5 at half speed; a negative speed plays it backwards. */
  readonly speed: number;
  /** The layer frame where the clip's start sits: 10 starts it ten frames in. */
  readonly offsetFrames: number;
  readonly loop: boolean;
}

export const MODEL_ANIMATION_LIMITS = Object.freeze({ maxClip: 1023, maxSpeed: 10, maxOffsetFrames: 1_000_000 });

export const DEFAULT_MODEL_ANIMATION: ModelAnimation = Object.freeze({ clip: 0, speed: 1, offsetFrames: 0, loop: true });

/**
 * Read a model object's animation, repairing what can be repaired. `null` when there is none, or
 * when its clip is not a clip index (nothing sensible to play).
 */
export function readModelAnimation(value: unknown, report: (path: string, message: string) => void, path: string): ModelAnimation | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    report(path, 'not an object; the model is drawn at rest');
    return null;
  }
  const a = value as Record<string, unknown>;
  const clip = a['clip'];
  if (typeof clip !== 'number' || !Number.isInteger(clip) || clip < 0 || clip > MODEL_ANIMATION_LIMITS.maxClip) {
    report(`${path}.clip`, `must be a clip index from 0 to ${String(MODEL_ANIMATION_LIMITS.maxClip)}; the model is drawn at rest`);
    return null;
  }
  const number = (key: string, fallback: number, limit: number): number => {
    const raw = a[key];
    if (raw === undefined) return fallback;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      report(`${path}.${key}`, `is not a number; using ${String(fallback)}`);
      return fallback;
    }
    if (Math.abs(raw) > limit) report(`${path}.${key}`, `limited to ±${String(limit)}`);
    return Math.min(limit, Math.max(-limit, raw));
  };
  return {
    clip,
    speed: number('speed', DEFAULT_MODEL_ANIMATION.speed, MODEL_ANIMATION_LIMITS.maxSpeed),
    offsetFrames: number('offsetFrames', DEFAULT_MODEL_ANIMATION.offsetFrames, MODEL_ANIMATION_LIMITS.maxOffsetFrames),
    loop: a['loop'] !== false,
  };
}

export interface SceneObjectTransform {
  readonly position: readonly [number, number, number];
  readonly rotationDeg: readonly [number, number, number];
  readonly scale: readonly [number, number, number];
}

export const IDENTITY_TRANSFORM_3D: SceneObjectTransform = Object.freeze({
  position: [0, 0, 0] as const,
  rotationDeg: [0, 0, 0] as const,
  scale: [1, 1, 1] as const,
});

export interface SceneObject {
  readonly id: string;
  readonly name: string;
  readonly primitive: SceneObjectKind;
  /**
   * The imported model this object draws (v8). Present iff `primitive === 'model'`. `geometry` is
   * kept (and ignored) on a model object, so the shape stays uniform.
   */
  readonly modelAssetId?: string;
  /**
   * The model's animation clip to play (v11, R8.8). Model objects only; absent means the model is
   * drawn at rest, exactly as before v11.
   */
  readonly animation?: ModelAnimation;
  readonly geometry: GeometryParameters;
  readonly material: MaterialDescription;
  readonly transform: SceneObjectTransform;
  readonly visible: boolean;
  /** Cast shadows. Off for objects that exist only as a backdrop. */
  readonly castShadow: boolean;
  readonly receiveShadow: boolean;
  /** Parent object id, or `null` for a root object. */
  readonly parentId: string | null;
}

export interface SceneLight {
  readonly id: string;
  readonly name: string;
  readonly light: LightDescription;
  readonly transform: SceneObjectTransform;
  readonly visible: boolean;
}

export interface SceneCamera {
  readonly id: string;
  readonly name: string;
  readonly camera: CameraDescription;
  readonly transform: SceneObjectTransform;
}

/**
 * The 3D scene attached to one composition.
 *
 * Note what is **not** here: no width, no height, no frame rate. Those belong to the composition
 * that owns the scene. A 3D scene that carried its own resolution would let two 2D layers
 * composite the same scene at different sizes and get different answers.
 */
export interface Scene3D {
  readonly objects: readonly SceneObject[];
  readonly lights: readonly SceneLight[];
  readonly cameras: readonly SceneCamera[];
  /** Active camera id. `null` means "the default view camera", which is not an editable object. */
  readonly activeCameraId: string | null;
  /** Ambient light contributed by the world, independent of any light object. */
  readonly ambientColor: readonly [number, number, number];
  readonly ambientIntensity: number;
  /** Clear colour. Linear-light, and alpha is honoured so the composite can receive alpha. */
  readonly background: LinearRgba4;
  /** Render shadows at all. A global switch so a heavy scene can be lightened in one click. */
  readonly shadowsEnabled: boolean;
  /**
   * Image-based lighting from an imported HDR environment map (v8, R6.7). Absent or `null`: the
   * scene is lit by its lights and ambient only, as before. Optional so every earlier scene reads
   * unchanged.
   */
  readonly environment?: SceneEnvironment | null;
  /**
   * How the scene's linear light is mapped to displayable values (v9, R6 follow-up F3). Absent or
   * `null` means no tone mapping: values above 1 clip, exactly as every scene before v9 rendered.
   */
  readonly toneMapping?: SceneToneMapping | null;
}

/**
 * Tone mapping (R6 follow-up F3): a curve applied to each material's lit colour before it is
 * stored, so highlights brighter than white roll off instead of clipping. Without it a bright
 * environment map at intensity 1 washed a white object out to flat white (R6.7's known limit).
 *
 * Applied to what the scene **draws** — materials, and the environment when it is the backdrop —
 * and not to the solid background colour, which is a compositing colour (it must stay exactly
 * the authored value so a 3D layer composites over 2D content as set).
 */
export interface SceneToneMapping {
  readonly operator: ToneMappingOperator;
  /** Exposure in stops (EV), applied before the curve: +1 doubles the light. {@link TONE_MAPPING_EXPOSURE_RANGE}. */
  readonly exposure: number;
}

/**
 * The curves three's renderer provides (no new code paths): ACES Filmic, AgX, Khronos PBR Neutral
 * and Reinhard. `none` keeps the clip-at-1 behaviour (and ignores exposure).
 */
export type ToneMappingOperator = 'none' | 'aces' | 'agx' | 'neutral' | 'reinhard';
export const TONE_MAPPING_OPERATORS: readonly ToneMappingOperator[] = Object.freeze(['none', 'aces', 'agx', 'neutral', 'reinhard']);
/** Stops either side of 0. ±10 EV is a factor of 1024: beyond that is a typo, not a look. */
export const TONE_MAPPING_EXPOSURE_RANGE = 10;

/**
 * A scene's environment (R6.7): an equirectangular HDR image that lights every material — the
 * reflections a metal needs and the soft fill a dielectric gets from its surroundings.
 */
export interface SceneEnvironment {
  /** An asset of kind `environment`. */
  readonly assetId: string;
  /** Multiplies the environment's light. 0 to {@link ENVIRONMENT_INTENSITY_MAX}. */
  readonly intensity: number;
  /** Also draw the environment behind the scene instead of the background colour (opaque). */
  readonly background: boolean;
}

/** The highest environment intensity the document keeps; a typed 1e6 is a mistake, not a look. */
export const ENVIRONMENT_INTENSITY_MAX = 10;

export const DEFAULT_SCENE_3D: Scene3D = Object.freeze({
  objects: [],
  lights: [],
  cameras: [],
  activeCameraId: null,
  ambientColor: [0.03, 0.03, 0.04] as const,
  ambientIntensity: 1,
  background: [0, 0, 0, 1] as LinearRgba4,
  shadowsEnabled: true,
});

/* ------------------------------------------------------------------ *
 * Animation property paths
 * ------------------------------------------------------------------ */

/**
 * The 3D property paths an author can keyframe.
 *
 * Written as an **open-ended family**, exactly as effect parameters are (see
 * `@mf/anim/src/track.ts`): `object.<id>.position.x`, `light.<id>.intensity`,
 * `camera.<id>.fovDeg`. The object id is document data, so these paths cannot be members of the
 * closed `AnimatableProperty` union — but they must still resolve through the *same* interpolator,
 * keyframe store and undo path as `transform.x`.
 *
 * The alternative — a second keyframe store for 3D — is how a project ends up with two timelines
 * that disagree. It is explicitly rejected here.
 */
export type Scene3DTargetKind = 'object' | 'light' | 'camera';

export type Scene3DProperty =
  | 'position.x'
  | 'position.y'
  | 'position.z'
  | 'rotation.x'
  | 'rotation.y'
  | 'rotation.z'
  | 'scale.x'
  | 'scale.y'
  | 'scale.z'
  | 'material.opacity'
  | 'light.intensity'
  | 'camera.fov'
  | 'camera.orthoHeight';

export const SCENE3D_PROPERTIES = Object.freeze([
  'position.x',
  'position.y',
  'position.z',
  'rotation.x',
  'rotation.y',
  'rotation.z',
  'scale.x',
  'scale.y',
  'scale.z',
  'material.opacity',
  'light.intensity',
  'camera.fov',
  'camera.orthoHeight',
] as const satisfies readonly Scene3DProperty[]);

/** Build the document property path for a 3D target property. */
export function scene3dTrackPath(kind: Scene3DTargetKind, id: string, property: Scene3DProperty): string {
  return `${kind}.${id}.${property}`;
}

const SCENE3D_PATH = /^(object|light|camera)\.([A-Za-z0-9_-]+)\.((?:position|rotation|scale)\.[xyz]|material\.opacity|light\.intensity|camera\.fov|camera\.orthoHeight)$/;

export interface ParsedScene3DPath {
  readonly kind: Scene3DTargetKind;
  readonly id: string;
  readonly property: Scene3DProperty;
}

/** Parse a 3D track path, or `null` when it is not one. */
export function parseScene3dPath(path: string): ParsedScene3DPath | null {
  const match = SCENE3D_PATH.exec(path);
  if (!match) return null;
  return {
    kind: match[1] as Scene3DTargetKind,
    id: match[2]!,
    property: match[3] as Scene3DProperty,
  };
}

export function isScene3DPath(path: string): boolean {
  return SCENE3D_PATH.test(path);
}

/* ------------------------------------------------------------------ *
 * Validation
 * ------------------------------------------------------------------ */

export interface Scene3DValidationIssue {
  readonly path: string;
  readonly message: string;
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/**
 * Validate and **repair** a scene.
 *
 * Repairing rather than rejecting is deliberate and matches the rest of the document: a project
 * that cannot be opened because one corner radius is `NaN` is a project the author has lost.
 * Anything unfixable is reported; anything fixable is fixed and reported at `warning` level so
 * the UI can say what it did.
 *
 * Cycles among parents are broken by dropping the offending parent link, because a cycle in a
 * scene graph is an infinite loop in the renderer rather than a visible error.
 */
export function validateScene3D(
  raw: unknown,
  issues: Scene3DValidationIssue[] = [],
): { scene: Scene3D; issues: Scene3DValidationIssue[] } {
  const report = (path: string, message: string): void => {
    issues.push({ path, message });
  };

  if (typeof raw !== 'object' || raw === null) {
    report('scene3d', 'not an object; using an empty scene');
    return { scene: DEFAULT_SCENE_3D, issues };
  }
  const source = raw as Record<string, unknown>;

  const tuple = (value: unknown, size: number, fallback: number): number[] => {
    if (!Array.isArray(value) || value.length !== size) return new Array<number>(size).fill(fallback);
    return value.map((entry, index) => {
      if (!isFiniteNumber(entry)) {
        report('scene3d.tuple', `component ${String(index)} is not a finite number`);
        return fallback;
      }
      return entry;
    });
  };

  const dimension = (value: unknown, fallback: number, path: string): number => {
    if (!isFiniteNumber(value)) {
      report(path, 'not a finite number; using the default');
      return fallback;
    }
    const bounded = clamp(value, GEOMETRY_LIMITS.minExtent, GEOMETRY_LIMITS.maxExtent);
    if (bounded !== value) report(path, `clamped to [${String(GEOMETRY_LIMITS.minExtent)}, ${String(GEOMETRY_LIMITS.maxExtent)}]`);
    return bounded;
  };

  const segments = (value: unknown, fallback: number, path: string): number => {
    if (!isFiniteNumber(value)) {
      report(path, 'not a finite number; using the default');
      return fallback;
    }
    // Integer: a fractional segment count is not meaningful and reaches the GPU as a length.
    return clamp(Math.round(value), GEOMETRY_LIMITS.minSegments, GEOMETRY_LIMITS.maxSegments);
  };

  const unit = (value: unknown, fallback: number, path: string): number => {
    if (!isFiniteNumber(value)) {
      report(path, 'not a finite number; using the default');
      return fallback;
    }
    const bounded = clamp(value, 0, 1);
    if (bounded !== value) report(path, 'clamped to [0, 1]');
    return bounded;
  };

  const readGeometry = (value: unknown, path: string): GeometryParameters => {
    if (typeof value !== 'object' || value === null) return DEFAULT_GEOMETRY;
    const g = value as Record<string, unknown>;
    return {
      width: dimension(g['width'], DEFAULT_GEOMETRY.width, `${path}.width`),
      height: dimension(g['height'], DEFAULT_GEOMETRY.height, `${path}.height`),
      depth: dimension(g['depth'], DEFAULT_GEOMETRY.depth, `${path}.depth`),
      radius: dimension(g['radius'], DEFAULT_GEOMETRY.radius, `${path}.radius`),
      length: dimension(g['length'], DEFAULT_GEOMETRY.length, `${path}.length`),
      tube: dimension(g['tube'], DEFAULT_GEOMETRY.tube, `${path}.tube`),
      segments: segments(g['segments'], DEFAULT_GEOMETRY.segments, `${path}.segments`),
      heightSegments: segments(g['heightSegments'], DEFAULT_GEOMETRY.heightSegments, `${path}.heightSegments`),
      tubularSegments: segments(g['tubularSegments'], DEFAULT_GEOMETRY.tubularSegments, `${path}.tubularSegments`),
      smooth: g['smooth'] !== false,
    };
  };

  const readMaterial = (value: unknown): MaterialDescription => {
    if (typeof value !== 'object' || value === null) return DEFAULT_MATERIAL;
    const m = value as Record<string, unknown>;
    const colour = (input: unknown, fallback: readonly number[]): LinearRgba4 => {
      if (!Array.isArray(input)) return fallback as unknown as LinearRgba4;
      const read = tuple(input, 4, 0);
      return [
        clamp(read[0]!, 0, 1),
        clamp(read[1]!, 0, 1),
        clamp(read[2]!, 0, 1),
        clamp(read[3]!, 0, 1),
      ] as LinearRgba4;
    };
    return {
      baseColor: colour(m['baseColor'], DEFAULT_MATERIAL.baseColor),
      roughness: unit(m['roughness'], DEFAULT_MATERIAL.roughness, 'material.roughness'),
      metalness: unit(m['metalness'], DEFAULT_MATERIAL.metalness, 'material.metalness'),
      emissive: colour(m['emissive'], DEFAULT_MATERIAL.emissive),
      emissiveIntensity: isFiniteNumber(m['emissiveIntensity']) ? Math.max(0, m['emissiveIntensity']) : 0,
      baseColorTextureId: typeof m['baseColorTextureId'] === 'string' ? m['baseColorTextureId'] : null,
      normalTextureId: typeof m['normalTextureId'] === 'string' ? m['normalTextureId'] : null,
      roughnessTextureId: typeof m['roughnessTextureId'] === 'string' ? m['roughnessTextureId'] : null,
      doubleSided: m['doubleSided'] === true,
      depthWrite: m['depthWrite'] !== false,
    };
  };

  const readTransform = (value: unknown): SceneObjectTransform => {
    if (typeof value !== 'object' || value === null) return IDENTITY_TRANSFORM_3D;
    const t = value as Record<string, unknown>;
    return {
      position: tuple(t['position'], 3, 0) as [number, number, number],
      rotationDeg: tuple(t['rotationDeg'], 3, 0) as [number, number, number],
      scale: tuple(t['scale'], 3, 1) as [number, number, number],
    };
  };

  // ---- objects ----
  const objects: SceneObject[] = [];
  const seenIds = new Set<string>();
  const rawObjects = Array.isArray(source['objects']) ? source['objects'] : [];
  if (rawObjects.length > GEOMETRY_LIMITS.maxObjects) {
    report('scene3d.objects', `limited to ${String(GEOMETRY_LIMITS.maxObjects)} objects; the rest were dropped`);
  }
  for (const [index, entry] of rawObjects.slice(0, GEOMETRY_LIMITS.maxObjects).entries()) {
    if (typeof entry !== 'object' || entry === null) {
      report(`scene3d.objects[${String(index)}]`, 'not an object; dropped');
      continue;
    }
    const o = entry as Record<string, unknown>;
    const id = typeof o['id'] === 'string' && o['id'].length > 0 ? o['id'] : `obj-${String(index)}`;
    if (seenIds.has(id)) {
      report(`scene3d.objects[${String(index)}].id`, `duplicate id ${id}; dropped`);
      continue;
    }
    seenIds.add(id);
    const primitive = o['primitive'];
    const modelAssetId = typeof o['modelAssetId'] === 'string' && o['modelAssetId'].length > 0 ? o['modelAssetId'] : null;
    if (primitive === 'model' && modelAssetId === null) {
      report(`obj.${id}.modelAssetId`, 'a model object must name its model asset; drawn as a box');
    }
    const isModel = primitive === 'model' && modelAssetId !== null;
    const animation = isModel ? readModelAnimation(o['animation'], report, `obj.${id}.animation`) : null;
    objects.push({
      id,
      name: typeof o['name'] === 'string' ? o['name'] : id,
      primitive: isModel ? 'model' : isPrimitiveKind(primitive) ? primitive : 'box',
      ...(isModel ? { modelAssetId } : {}),
      ...(animation ? { animation } : {}),
      geometry: readGeometry(o['geometry'], `obj.${id}.geometry`),
      material: readMaterial(o['material']),
      transform: readTransform(o['transform']),
      visible: o['visible'] !== false,
      castShadow: o['castShadow'] !== false,
      receiveShadow: o['receiveShadow'] !== false,
      parentId: typeof o['parentId'] === 'string' ? o['parentId'] : null,
    });
  }

  // ---- parents: dangling links removed, cycles broken ----
  const byId = new Map(objects.map((o) => [o.id, o]));
  const repaired: SceneObject[] = [];
  for (const object of objects) {
    let parentId = object.parentId;
    if (parentId !== null && !byId.has(parentId)) {
      report(`obj.${object.id}.parentId`, `parent ${parentId} does not exist; object promoted to root`);
      parentId = null;
    }
    if (parentId !== null) {
      // Walk up; if we reach ourselves, the link is a cycle.
      let cursor: string | null = parentId;
      const seen = new Set<string>([object.id]);
      while (cursor !== null) {
        if (seen.has(cursor)) {
          report(`obj.${object.id}.parentId`, 'would create a cycle; parent link removed');
          parentId = null;
          break;
        }
        seen.add(cursor);
        cursor = byId.get(cursor)?.parentId ?? null;
      }
    }
    repaired.push(parentId === object.parentId ? object : { ...object, parentId });
  }

  // ---- lights ----
  const lights: SceneLight[] = [];
  const rawLights = Array.isArray(source['lights']) ? source['lights'] : [];
  if (rawLights.length > GEOMETRY_LIMITS.maxLights) {
    report('scene3d.lights', `limited to ${String(GEOMETRY_LIMITS.maxLights)} lights; the rest were dropped`);
  }
  for (const [index, entry] of rawLights.slice(0, GEOMETRY_LIMITS.maxLights).entries()) {
    if (typeof entry !== 'object' || entry === null) continue;
    const l = entry as Record<string, unknown>;
    const id = typeof l['id'] === 'string' && l['id'].length > 0 ? l['id'] : `light-${String(index)}`;
    if (seenIds.has(id)) {
      report(`scene3d.lights[${String(index)}].id`, `duplicate id ${id}; dropped`);
      continue;
    }
    seenIds.add(id);
    const desc = (typeof l['light'] === 'object' && l['light'] !== null ? l['light'] : {}) as Record<string, unknown>;
    const colorTuple = tuple(desc['color'], 3, 1);
    const size = desc['shadowMapSize'];
    lights.push({
      id,
      name: typeof l['name'] === 'string' ? l['name'] : id,
      light: {
        kind: isLightKind(desc['kind']) ? desc['kind'] : 'directional',
        color: [
          clamp(colorTuple[0]!, 0, 1),
          clamp(colorTuple[1]!, 0, 1),
          clamp(colorTuple[2]!, 0, 1),
        ] as [number, number, number],
        intensity: isFiniteNumber(desc['intensity']) ? Math.max(0, desc['intensity']) : DEFAULT_LIGHT.intensity,
        coneAngleDeg: isFiniteNumber(desc['coneAngleDeg'])
          ? clamp(desc['coneAngleDeg'], 0.1, 90)
          : DEFAULT_LIGHT.coneAngleDeg,
        penumbra: unit(desc['penumbra'], DEFAULT_LIGHT.penumbra, `light.${id}.penumbra`),
        range: isFiniteNumber(desc['range']) ? Math.max(0, desc['range']) : 0,
        castShadow: desc['castShadow'] !== false,
        shadowMapSize: (SHADOW_MAP_SIZES as readonly number[]).includes(size as number)
          ? (size as ShadowMapSize)
          : 1024,
        shadowBias: isFiniteNumber(desc['shadowBias']) ? desc['shadowBias'] : DEFAULT_LIGHT.shadowBias,
        shadowNormalBias: isFiniteNumber(desc['shadowNormalBias'])
          ? desc['shadowNormalBias']
          : DEFAULT_LIGHT.shadowNormalBias,
      },
      transform: readTransform(l['transform']),
      visible: l['visible'] !== false,
    });
  }

  // ---- cameras ----
  const cameras: SceneCamera[] = [];
  const rawCameras = Array.isArray(source['cameras']) ? source['cameras'] : [];
  for (const [index, entry] of rawCameras.slice(0, GEOMETRY_LIMITS.maxCameras).entries()) {
    if (typeof entry !== 'object' || entry === null) continue;
    const c = entry as Record<string, unknown>;
    const id = typeof c['id'] === 'string' && c['id'].length > 0 ? c['id'] : `camera-${String(index)}`;
    if (seenIds.has(id)) {
      report(`scene3d.cameras[${String(index)}].id`, `duplicate id ${id}; dropped`);
      continue;
    }
    seenIds.add(id);
    const desc = (typeof c['camera'] === 'object' && c['camera'] !== null ? c['camera'] : {}) as Record<string, unknown>;
    const near = isFiniteNumber(desc['near']) ? Math.max(0.0001, desc['near']) : DEFAULT_CAMERA.near;
    const far = isFiniteNumber(desc['far']) ? Math.max(near + 0.001, desc['far']) : DEFAULT_CAMERA.far;
    cameras.push({
      id,
      name: typeof c['name'] === 'string' ? c['name'] : id,
      camera: {
        kind: desc['kind'] === 'orthographic' ? 'orthographic' : 'perspective',
        // 180 degrees is a degenerate frustum; 1 is already extreme.
        fovDeg: isFiniteNumber(desc['fovDeg']) ? clamp(desc['fovDeg'], 1, 179) : DEFAULT_CAMERA.fovDeg,
        orthoHeight: isFiniteNumber(desc['orthoHeight'])
          ? Math.max(0.001, desc['orthoHeight'])
          : DEFAULT_CAMERA.orthoHeight,
        near,
        far,
        target: tuple(desc['target'], 3, 0) as [number, number, number],
      },
      transform: readTransform(c['transform']),
    });
  }

  const activeCameraId =
    typeof source['activeCameraId'] === 'string' && cameras.some((c) => c.id === source['activeCameraId'])
      ? (source['activeCameraId'] as string)
      : null;
  if (typeof source['activeCameraId'] === 'string' && activeCameraId === null) {
    report('scene3d.activeCameraId', 'names a camera that does not exist; falling back to the default view');
  }

  const ambient = tuple(source['ambientColor'], 3, 0.03);
  const background = tuple(source['background'], 4, 0);

  return {
    scene: {
      objects: repaired,
      lights,
      cameras,
      activeCameraId,
      ambientColor: [clamp(ambient[0]!, 0, 1), clamp(ambient[1]!, 0, 1), clamp(ambient[2]!, 0, 1)],
      ambientIntensity: isFiniteNumber(source['ambientIntensity'])
        ? Math.max(0, source['ambientIntensity'])
        : DEFAULT_SCENE_3D.ambientIntensity,
      background: [
        clamp(background[0]!, 0, 1),
        clamp(background[1]!, 0, 1),
        clamp(background[2]!, 0, 1),
        clamp(background[3]!, 0, 1),
      ] as LinearRgba4,
      shadowsEnabled: source['shadowsEnabled'] !== false,
      ...readEnvironment(source['environment'], report),
      ...readToneMapping(source['toneMapping'], report),
    },
    issues,
  };
}

/**
 * Normalise a stored environment. Anything that is not an object naming an asset is dropped with
 * an issue rather than kept half-formed: a scene with no environment renders correctly, a scene
 * with a malformed one would not. Whether the asset exists is the document validator's question.
 */
function readEnvironment(value: unknown, report: (path: string, message: string) => void): { environment?: SceneEnvironment | null } {
  if (value === undefined) return {};
  if (value === null) return { environment: null };
  const e = typeof value === 'object' ? (value as Record<string, unknown>) : null;
  if (!e || typeof e['assetId'] !== 'string' || e['assetId'] === '') {
    report('scene3d.environment', 'is not an environment (it names no asset); the scene is lit without it');
    return { environment: null };
  }
  const intensity = e['intensity'];
  if (intensity !== undefined && !(typeof intensity === 'number' && Number.isFinite(intensity))) {
    report('scene3d.environment.intensity', 'is not a number; using 1');
  }
  const value01 = typeof intensity === 'number' && Number.isFinite(intensity) ? intensity : 1;
  return {
    environment: {
      assetId: e['assetId'],
      intensity: clamp(value01, 0, ENVIRONMENT_INTENSITY_MAX),
      background: e['background'] === true,
    },
  };
}

/**
 * Normalise a stored tone mapping (F3). An unknown operator is dropped with an issue (the scene
 * then renders untone-mapped, as before v9); exposure is clamped to the range.
 */
function readToneMapping(value: unknown, report: (path: string, message: string) => void): { toneMapping?: SceneToneMapping | null } {
  if (value === undefined) return {};
  if (value === null) return { toneMapping: null };
  const t = typeof value === 'object' ? (value as Record<string, unknown>) : null;
  const operator = t?.['operator'];
  if (!t || typeof operator !== 'string' || !(TONE_MAPPING_OPERATORS as readonly string[]).includes(operator)) {
    report('scene3d.toneMapping', `has no known operator (${TONE_MAPPING_OPERATORS.join(', ')}); the scene is not tone mapped`);
    return { toneMapping: null };
  }
  const exposure = t['exposure'];
  if (exposure !== undefined && !(typeof exposure === 'number' && Number.isFinite(exposure))) {
    report('scene3d.toneMapping.exposure', 'is not a number; using 0');
  }
  const ev = typeof exposure === 'number' && Number.isFinite(exposure) ? exposure : 0;
  return { toneMapping: { operator: operator as ToneMappingOperator, exposure: clamp(ev, -TONE_MAPPING_EXPOSURE_RANGE, TONE_MAPPING_EXPOSURE_RANGE) } };
}

/**
 * Is this layer a 3D layer?
 *
 * A 3D layer is a normal layer whose `kind` is `scene3d`; its **objects** are not layers. That
 * distinction keeps the timeline, the layer list and the animation system 2D-shaped, and keeps
 * 3D editing where it belongs (the 3D viewport), while still letting a 3D layer be reordered,
 * masked, blended and animated like any other layer.
 */
export function isScene3DLayer(layer: { readonly kind: string }): boolean {
  return layer.kind === 'scene3d';
}

/** Layer kinds that may carry a 3D scene. */
export type Scene3DObjectId = string;
