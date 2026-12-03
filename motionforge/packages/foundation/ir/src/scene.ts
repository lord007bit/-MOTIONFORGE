/**
 * The evaluated render representation ("render IR").
 *
 * This is the seam between deterministic evaluation and rendering. It is
 * immutable, renderer-independent and contains no GPU types, no DOM types and
 * no document types. `@mf/render` compiles it; `@mf/gpu` executes the result.
 * Nothing here may reference a project document, a React component or a device.
 *
 * ## Version history
 *
 * - **v1** — a flat `nodes` array of solid rectangles (Stage 2).
 * - **v2** — composition depth (Stage 4): shape geometry, masks, effect stacks,
 *   blend modes, groups and nested composition results.
 * - **v2 + `image` node** (Stage 5): a raster layer whose pixels come from an
 *   imported asset. Additive: `irVersion` is unchanged because nothing existing
 *   changed shape, and every consumer that does not know the member treats it as
 *   unsupported, which is exactly the honest behaviour (it is reported, never
 *   drawn as something else).
 *
 * v2 keeps `nodes` so every v1 consumer and test still runs, and adds the
 * structure alongside it. Nothing existing was removed or re-typed: a Stage 2
 * test that reads `frame.nodes` is still correct, because a v2 frame produced
 * from a v2 document still lists its drawable nodes there.
 */
import { hashFloats, hashString64, pixelContentKey } from './content-key.js';
import type { LinearRgba } from './color.js';
import type { Mat3, Rect } from './geometry.js';

export const RENDER_IR_VERSION = 2 as const;

/**
 * IR versions this build's consumers must accept.
 *
 * `RENDER_IR_VERSION` is what the evaluator *emits*; `IrVersion` is what a
 * renderer must *accept*. Keeping them distinct is what lets a v1 fixture — a
 * frame with no tree, built by a test that only cares about rectangles — remain
 * valid input. Removing that tolerance would mean rewriting passing Stage 2
 * tests to satisfy a type, which is a worse outcome than a two-member union.
 */
export type IrVersion = 1 | 2;

/** What a draw node paints. */
export interface SolidPaint {
  readonly kind: 'solid';
  readonly color: LinearRgba;
}

export type Paint = SolidPaint;

/**
 * A draw node in painter's order.
 *
 * Stage 2 has one node type: a transformed solid. Later stages add text, images,
 * shapes, effects and 3D; each becomes a new discriminated-union member rather
 * than a mutable field.
 */
export interface SolidNode {
  readonly kind: 'solid-rect';
  /** Stable identity from the document layer, used for caching and diagnostics. */
  readonly id: string;
  /** Node-local rect before the transform, in composition pixels. */
  readonly rect: Rect;
  readonly transform: Mat3;
  readonly paint: Paint;
  readonly opacity: number;
  /**
   * v2 additions, all optional.
   *
   * A v1 frame has none of them and must keep rendering identically, so their
   * absence — not a defaulted `masks: []` — is what "no masks" means. A defaulted
   * empty array would change the signature of every Stage 3 frame and every golden
   * baseline for no behavioural gain.
   */
  readonly masks?: readonly IrMask[];
  readonly effects?: readonly IrEffect[];
  /** Track matte (R5.3): applied after effects, before the composite. Absent means none. */
  readonly matte?: IrTrackMatte;
  readonly blend?: BlendMode;
}

/* ------------------------------------------------------------------ *
 * v2: shape geometry
 * ------------------------------------------------------------------ */

/**
 * Shape geometry in **node-local** space.
 *
 * Structurally identical to the document's `ShapeGeometry` so no conversion
 * layer is needed, but declared here so the IR stays independent of `@mf/doc`
 * and so a change to the document's shape model cannot silently change what the
 * renderer is told.
 */
export type IrShapeGeometry =
  | {
      readonly kind: 'rect';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly cornerRadius: number;
    }
  | { readonly kind: 'ellipse'; readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  | { readonly kind: 'line'; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly width: number }
  | { readonly kind: 'polygon'; readonly sides: number; readonly radius: number; readonly rotationDeg: number }
  | { readonly kind: 'path'; readonly points: readonly { readonly x: number; readonly y: number }[]; readonly closed: boolean };

/**
 * A shape draw node.
 *
 * `stroke` is painted after `fill`, centred on the path, per spec §2.1. A null
 * `fill` or a zero-width stroke means that component is not drawn — an explicit
 * absence rather than a transparent colour, so the renderer does no wasted work
 * and cannot produce a degenerate artefact.
 */
export interface ShapeNode {
  readonly kind: 'shape';
  readonly id: string;
  readonly geometry: IrShapeGeometry;
  readonly transform: Mat3;
  readonly fill: LinearRgba | null;
  readonly stroke: { readonly color: LinearRgba; readonly width: number } | null;
  readonly opacity: number;
  /** Fully-resolved mask coverage list, in document order. Empty means visible. */
  readonly masks: readonly IrMask[];
  /** Fully-resolved effect stack. Empty means no effects. */
  readonly effects: readonly IrEffect[];
  /** Track matte (R5.3): applied after effects, before the composite. Absent means none. */
  readonly matte?: IrTrackMatte;
  readonly blend: BlendMode;
}

/* ------------------------------------------------------------------ *
 * v2: masks
 * ------------------------------------------------------------------ */

export type MaskMode = 'add' | 'subtract' | 'intersect';

export interface IrMask {
  readonly id: string;
  readonly mode: MaskMode;
  readonly inverted: boolean;
  /** Feather distance in node-local units. 0 is a hard edge. */
  readonly feather: number;
  readonly geometry: IrShapeGeometry;
}

/* ------------------------------------------------------------------ *
 * v2: effects
 * ------------------------------------------------------------------ */

export type EffectType =
  | 'gaussian-blur'
  | 'directional-blur'
  | 'brightness-contrast'
  | 'hue-saturation'
  | 'levels'
  | 'drop-shadow'
  | 'glow'
  | 'gradient-ramp'
  | 'fill'
  | 'tint';

/**
 * A resolved effect.
 *
 * `params` are plain numbers, already resolved through `@mf/anim`, so an animated
 * effect parameter behaves exactly like an animated transform property and the
 * renderer never needs to know that animation exists.
 */
export interface IrEffect {
  readonly id: string;
  readonly type: EffectType;
  readonly enabled: boolean;
  readonly opacity: number;
  readonly params: Readonly<Record<string, number>>;
  readonly color?: LinearRgba;
  /** The second colour of a two-colour effect (R5.4): gradient-ramp end, tint "map white to". */
  readonly secondaryColor?: LinearRgba;
}

/* ------------------------------------------------------------------ *
 * R5.3: track mattes
 * ------------------------------------------------------------------ */

/**
 * How a matte layer's pixels become the matted layer's coverage.
 *
 * - `alpha`: the matte's alpha.
 * - `luma`: the matte's **premultiplied** linear luminance (Rec. 709 weights), i.e. its luminance
 *   over black, so a transparent matte pixel is 0 in both modes.
 * - `-inverted`: one minus the above.
 */
export type TrackMatteMode = 'alpha' | 'alpha-inverted' | 'luma' | 'luma-inverted';

/**
 * A resolved track matte: the node that supplies it, fully evaluated (its own transform, opacity,
 * masks and effects apply; its own matte does not — a matte source is built without one, which is
 * also what makes matte references acyclic), and the mode.
 */
export interface IrTrackMatte {
  readonly mode: TrackMatteMode;
  readonly source: SceneNode;
}

/* ------------------------------------------------------------------ *
 * v2: blending
 * ------------------------------------------------------------------ */

/**
 * Blend modes, per spec §4 (W3C compositing formulation, evaluated in linear
 * light on un-premultiplied colour).
 */
export type BlendMode = 'normal' | 'multiply' | 'screen' | 'add' | 'difference' | 'overlay';

export const BLEND_MODES: readonly BlendMode[] = Object.freeze([
  'normal',
  'multiply',
  'screen',
  'add',
  'difference',
  'overlay',
]);

/* ------------------------------------------------------------------ *
 * v2: composition tree
 * ------------------------------------------------------------------ */

/**
 * A group: no geometry of its own, a transform and opacity applied to children.
 *
 * Groups exist in the IR rather than being flattened at evaluation time because
 * flattening destroys two things the renderer needs: a group's opacity applies to
 * the *composited* children (not to each child individually, which differs where
 * children overlap), and a group can carry a mask that applies to the flattened
 * result.
 */
export interface GroupNode {
  readonly kind: 'group';
  readonly id: string;
  readonly transform: Mat3;
  readonly opacity: number;
  readonly blend: BlendMode;
  readonly masks: readonly IrMask[];
  readonly effects: readonly IrEffect[];
  /** Track matte (R5.3): applied after effects, before the composite. Absent means none. */
  readonly matte?: IrTrackMatte;
  /** Children in painter's order. */
  readonly children: readonly SceneNode[];
}

/**
 * A nested composition's evaluated result, placed as a node.
 *
 * `children` holds the nested composition's own nodes, already evaluated at the
 * parent's frame. It is a tree rather than a bitmap so that a CPU reference can
 * render it without an intermediate surface, while the GPU compiler may choose to
 * flatten it into a target — the IR permits both, and both must agree.
 */
export interface CompositionRefNode {
  readonly kind: 'composition-ref';
  readonly id: string;
  /** Composition this references, for diagnostics and cycle reporting. */
  readonly compositionId: string;
  readonly transform: Mat3;
  readonly opacity: number;
  readonly blend: BlendMode;
  readonly masks: readonly IrMask[];
  readonly effects: readonly IrEffect[];
  /** Track matte (R5.3): applied after effects, before the composite. Absent means none. */
  readonly matte?: IrTrackMatte;
  readonly children: readonly SceneNode[];
  readonly width: number;
  readonly height: number;
}

/**
 * A 3D scene, evaluated at one frame, ready to be built into a scene graph.
 *
 * ## Why this is IR at all
 *
 * The alternative — hand the document's `Scene3D` straight to the scene builder — would put a
 * document type in the render path and let the builder decide what "evaluated" means. The IR is
 * where every other layer becomes a resolved, self-contained snapshot; a 3D layer is not
 * special enough to skip that, and skipping it would mean animation of 3D objects happened
 * somewhere other than the evaluator.
 *
 * ## What is resolved here
 *
 * Every transform below is **already animated**: `position`, `rotationDeg` and `scale` carry
 * the values at this frame, resolved through `@mf/anim` from the 3D track paths. The adapter
 * that builds the scene graph therefore never interpolates and never looks at a frame number —
 * it copies numbers into objects. That is what keeps `@mf/anim` the only animation authority.
 *
 * ## Flat, not a tree
 *
 * `objects` is flat with `parentId`, mirroring the document. The adapter builds the hierarchy,
 * because a tree here would have to be rebuilt every frame just to express "the parent changed".
 */
export interface Scene3DObjectIr {
  readonly id: string;
  readonly primitive: 'box' | 'sphere' | 'plane' | 'cylinder' | 'cone' | 'torus' | 'capsule' | 'model';
  /**
   * Geometry parameters, already clamped by document validation. For a model object (R6.5) these
   * are the model's bounds — `minX`…`maxZ` — so picking and the selection outline need no model data.
   */
  readonly geometry: Readonly<Record<string, number>>;
  /**
   * The parsed model a `model` object draws, or `null` when its asset is not loaded (the object
   * renders nothing and the layer reports why). Absent on primitives.
   */
  readonly model?: Scene3DModelIr | null;
  /** The model's clip and time at this frame (R8.8). Absent when no clip is chosen. */
  readonly animation?: Scene3DAnimationIr;
  /** Material values, after animation of the animatable subset. */
  readonly material: Scene3DMaterialIr;
  readonly position: readonly [number, number, number];
  readonly rotationDeg: readonly [number, number, number];
  readonly scale: readonly [number, number, number];
  readonly visible: boolean;
  readonly castShadow: boolean;
  readonly receiveShadow: boolean;
  readonly parentId: string | null;
}

export interface Scene3DMaterialIr {
  /** Linear-light RGBA. */
  readonly baseColor: readonly [number, number, number, number];
  readonly roughness: number;
  readonly metalness: number;
  readonly emissive: readonly [number, number, number, number];
  readonly emissiveIntensity: number;
  readonly opacity: number;
  readonly baseColorTexture: Scene3DTextureIr | null;
  readonly normalTexture: Scene3DTextureIr | null;
  readonly roughnessTexture: Scene3DTextureIr | null;
  readonly doubleSided: boolean;
  readonly depthWrite: boolean;
}

/**
 * An imported model, parsed into plain data (R6.5).
 *
 * Produced once per asset by `@mf/scene3d`'s glTF reader and shared by reference between frames,
 * so it costs nothing to put on every frame's IR. It is plain arrays — no three.js objects — for
 * the same reason the rest of the IR is: the scene graph adapter is the only owner of three.
 */
export interface Scene3DModelIr {
  readonly assetId: string;
  readonly meshes: readonly Scene3DModelMeshIr[];
  readonly boundsMin: readonly [number, number, number];
  readonly boundsMax: readonly [number, number, number];
  readonly triangles: number;
  /**
   * What the model needs to move (R8.8): its node hierarchy, skins, morph targets and animation
   * clips. Absent when the file has no animation; a model drawn without a chosen clip ignores it
   * and draws `meshes` exactly as before R8.8.
   */
  readonly rig?: Scene3DModelRigIr;
}

/**
 * A model's rig (R8.8), in glTF terms and plain arrays. Node indices are into `nodes`, which lists
 * every node of the default scene, parents before children.
 */
export interface Scene3DModelRigIr {
  readonly nodes: readonly Scene3DRigNodeIr[];
  /** Per entry of `Scene3DModelIr.meshes`: the node that places it, its skin and morph targets. */
  readonly meshes: readonly Scene3DRigMeshIr[];
  readonly skins: readonly Scene3DSkinIr[];
  readonly clips: readonly Scene3DClipIr[];
}

export interface Scene3DRigNodeIr {
  readonly name: string;
  /** Index of the parent node, or -1 for a root. Always lower than this node's index. */
  readonly parent: number;
  /** Rest pose: translation, rotation (unit quaternion x, y, z, w) and scale. */
  readonly translation: readonly [number, number, number];
  readonly rotation: readonly [number, number, number, number];
  readonly scale: readonly [number, number, number];
}

export interface Scene3DRigMeshIr {
  readonly node: number;
  /** Index into `skins`, or -1 for a mesh that is not skinned. */
  readonly skin: number;
  /** Four joint slots per vertex (indices into the skin's `joints`); present iff skinned. */
  readonly joints: Uint16Array | null;
  /** Four weights per vertex, summing to 1; present iff skinned. */
  readonly weights: Float32Array | null;
  /** Morph targets: per target, xyz offsets per vertex (and normal offsets, when the file has them). */
  readonly morphPositions: readonly Float32Array[];
  readonly morphNormals: readonly Float32Array[] | null;
  /** The weights used when no clip animates them (the mesh's default weights). */
  readonly morphWeights: readonly number[];
}

export interface Scene3DSkinIr {
  /** Node index per joint. */
  readonly joints: readonly number[];
  /** Column-major 4×4 per joint. */
  readonly inverseBindMatrices: Float32Array;
}

export interface Scene3DClipIr {
  readonly name: string;
  /** Seconds: the last key time of any channel. */
  readonly duration: number;
  readonly channels: readonly Scene3DChannelIr[];
}

/**
 * One animated property of one node. `values` follows glTF: per key, one value for STEP and
 * LINEAR, three for CUBICSPLINE (in-tangent, value, out-tangent); a value is 3 numbers for
 * translation and scale, 4 for rotation, and one per morph target for weights.
 */
export interface Scene3DChannelIr {
  readonly node: number;
  readonly path: 'translation' | 'rotation' | 'scale' | 'weights';
  readonly interpolation: 'STEP' | 'LINEAR' | 'CUBICSPLINE';
  readonly times: Float32Array;
  readonly values: Float32Array;
}

/** A model object's animation as evaluated at one frame (R8.8): which clip, at what time. */
export interface Scene3DAnimationIr {
  readonly clip: number;
  /** Seconds into the clip, already wrapped or clamped. */
  readonly time: number;
}

/**
 * A decoded HDR environment (R6.7): an equirectangular image, linear light, RGBA float.
 * Like a parsed model it is plain data, so it can cross threads and stays out of the document.
 */
export interface Scene3DEnvironmentIr {
  readonly kind: 'environment';
  readonly assetId: string;
  readonly width: number;
  readonly height: number;
  /** width × height × 4 linear-light floats, row-major, top row first. */
  readonly data: Float32Array;
}

/** A scene's environment as evaluated: the document's settings plus the decoded map, if loaded. */
export interface Scene3DEnvironmentNodeIr {
  readonly assetId: string;
  /** Multiplies the environment's light on every material. */
  readonly intensity: number;
  /** Also draw the environment behind the scene, instead of the background colour. */
  readonly background: boolean;
  readonly map: Scene3DEnvironmentIr | null;
}

/** One drawable primitive of a model: geometry in model space, and its material. */
export interface Scene3DModelMeshIr {
  /** Model-space placement of this mesh (the glTF node's world matrix), column-major 4×4. */
  readonly matrix: readonly number[];
  /** xyz per vertex. */
  readonly positions: Float32Array;
  /** xyz per vertex, or `null` to have the adapter compute smooth normals. */
  readonly normals: Float32Array | null;
  /** uv per vertex in three's convention (v = 0 at the image's bottom), or `null`. */
  readonly uvs: Float32Array | null;
  /** Triangle list indices, or `null` for a non-indexed list. */
  readonly indices: Uint32Array | null;
  /** Texture asset ids are `<model asset id>#t<n>`, so two models never share a map by accident. */
  readonly material: Scene3DMaterialIr;
}

/** A resolved image for a material slot. `pixels` is what the adapter uploads. */
export interface Scene3DTextureIr {
  readonly assetId: string;
  readonly width: number;
  readonly height: number;
  /** RGBA8, top-left origin, row-major. */
  readonly pixels: Uint8Array;
  /** `true` when the asset is display-referred and must be decoded before lighting. */
  readonly srgb: boolean;
}

export interface Scene3DLightIr {
  readonly id: string;
  readonly kind: 'directional' | 'point' | 'spot' | 'ambient';
  readonly color: readonly [number, number, number];
  readonly intensity: number;
  readonly coneAngleDeg: number;
  readonly penumbra: number;
  readonly range: number;
  readonly position: readonly [number, number, number];
  readonly rotationDeg: readonly [number, number, number];
  readonly castShadow: boolean;
  readonly shadowMapSize: number;
  readonly shadowBias: number;
  readonly shadowNormalBias: number;
  readonly visible: boolean;
}

export interface Scene3DCameraIr {
  readonly id: string;
  readonly kind: 'perspective' | 'orthographic';
  readonly fovDeg: number;
  readonly orthoHeight: number;
  readonly near: number;
  readonly far: number;
  readonly position: readonly [number, number, number];
  readonly rotationDeg: readonly [number, number, number];
  readonly target: readonly [number, number, number];
}

/**
 * A 3D layer's content, as a scene node.
 *
 * Carries the 2D placement — `transform`, `opacity`, `blend`, `masks` — exactly like every other
 * node, because the 3D render result is composited *as a 2D image* into the composition. The
 * third dimension lives inside `objects`/`lights`/`cameras`; the node itself is placed in the 2D
 * plane, which is what makes "3D inside a 2D composition" true rather than approximate.
 */
export interface Scene3DNode {
  /** Optional camera-space partition requested by an authored 2D insertion. */
  readonly depthPlane?: number;
  readonly kind: 'scene3d';
  readonly id: string;
  readonly transform: Mat3;
  readonly opacity: number;
  readonly blend: BlendMode;
  readonly masks: readonly IrMask[];
  readonly effects: readonly IrEffect[];
  /** Track matte (R5.3): applied after effects, before the composite. Absent means none. */
  readonly matte?: IrTrackMatte;
  readonly objects: readonly Scene3DObjectIr[];
  readonly lights: readonly Scene3DLightIr[];
  readonly cameras: readonly Scene3DCameraIr[];
  readonly activeCameraId: string | null;
  readonly ambientColor: readonly [number, number, number];
  readonly ambientIntensity: number;
  /** Linear-light background; alpha is honoured so the layer can composite over 2D content. */
  readonly background: readonly [number, number, number, number];
  readonly shadowsEnabled: boolean;
  /**
   * Image-based lighting (R6.7), or `null`. `map` is the decoded equirectangular image when it is
   * available to this evaluation, `null` while it is not (the scene is then lit by its lights only,
   * and the evaluator says so).
   */
  readonly environment?: Scene3DEnvironmentNodeIr | null;
  /**
   * Tone mapping (R6 follow-up F3), or absent/`null` for none (clip at 1). `exposure` is in stops.
   * Applied by the renderer to what the scene draws, not to the solid background colour.
   */
  readonly toneMapping?: { readonly operator: 'none' | 'aces' | 'agx' | 'neutral' | 'reinhard'; readonly exposure: number } | null;
  /**
   * Pixel size of the target this scene is rendered into.
   *
   * On the node rather than read from global state, so two 3D layers at different sizes in one
   * composition each get the right answer, and so the render is reproducible from the IR alone.
   */
  readonly width: number;
  readonly height: number;
  /**
   * The rendered scene, in the form the compositor consumes.
   *
   * Deliberately the **same shape an image layer uses** — see `ImageNode.pixels` — because by
   * this point in the pipeline the 3D result *is* an image: the scene has been rendered into a
   * target and read back. Reusing the shape is what lets 3D content take the existing
   * mask/effect/blend path instead of a parallel one.
   *
   * `null` means "not rendered this frame", which is a reportable state (export without a
   * device, a scene that failed to build) rather than a black rectangle.
   */
  readonly rendered: Scene3DRender | null;
}

/** A 3D scene's render result, ready to composite. */
export interface Scene3DRender {
  /** When present, pixels is the far partition; nearPixels is composited after the inserted layer. */
  readonly partition?: { readonly distance: number; readonly nearPixels: Uint8ClampedArray };
  readonly width: number;
  readonly height: number;
  /**
   * Straight-alpha, sRGB-encoded RGBA8, row-major, top-left origin — matching `ImageOp.pixels`,
   * because the compositor treats this identically to an image.
   *
   * Raw depth is not transferred. For authored depth placement, the runtime produces far/near
   * color partitions using per-fragment camera-space clipping. The optional partition carries
   * nearPixels; this pixels array is then the far surface, including its normal background.
   */
  readonly pixels: Uint8ClampedArray;
  /** Content hash, so an unchanged scene is not re-uploaded every frame. */
  readonly contentHash: string;
}

/**
 * Every node the tree can hold.
 *
 * `SolidNode` is a member rather than being folded into `ShapeNode`. A solid is
 * not a shape layer: it is its own document kind, it has always rendered as a
 * `solid-rect`, and Stage 2/3 tests and baselines name that kind. Reinterpreting
 * solids as shapes would have changed the meaning of an existing IR member to
 * serve a new one — the exact kind of silent contract change this project's
 * ADRs exist to prevent.
 */
/**
 * A raster image placed as a draw node (Stage 5).
 *
 * The node carries the **decoded RGBA** rather than a handle to a texture.
 *
 * A GPU handle would be faster, but the IR is the contract between evaluation
 * and *every* backend: the CPU reference, the plan compiler and the parity tests
 * all read it, and a device object is meaningless to two of the three. Carrying
 * pixels keeps the IR serialisable and keeps the reference able to render an
 * imported image at all — which is what lets the GPU image path be verified
 * against something rather than against itself.
 *
 * `pixels` is straight-alpha, non-premultiplied, sRGB-**encoded** RGBA8 in
 * row-major order, exactly as decoded from the file. Encoding rather than linear
 * at this seam is deliberate: the file's bytes are the authority on what the
 * image looks like, and converting once, here, is one place to get it wrong
 * instead of four.
 */
export interface ImageNode {
  readonly kind: 'image';
  readonly id: string;
  /** Asset id this node draws, for diagnostics and missing-asset reporting. */
  readonly assetId: string;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  /**
   * Producer-issued identity of `pixels` (R2.4). When present, signatures and the texture cache use
   * it instead of hashing the buffer — see `content-key.ts`. Absent means "hash the bytes once".
   */
  readonly revision?: string;
  /**
   * The rectangle the image occupies in node-local space.
   *
   * Separate from `width`/`height` because the two answer different questions:
   * the pixel dimensions are the asset's, the rect is where the layer places it.
   * Scaling the rect must not resample the asset.
   */
  readonly rect: Rect;
  /** Source rectangle in pixels, for a future crop. Full image when absent. */
  readonly sourceRect?: Rect;
  readonly transform: Mat3;
  readonly opacity: number;
  readonly masks: readonly IrMask[];
  readonly effects: readonly IrEffect[];
  /** Track matte (R5.3): applied after effects, before the composite. Absent means none. */
  readonly matte?: IrTrackMatte;
  readonly blend: BlendMode;
  /**
   * `srgb` when the file carried no profile or an sRGB profile (the browser
   * decodes to sRGB); `unknown-profile` when it carried one this build does not
   * interpret. Reported, never silently assumed.
   */
  readonly colourSpace: 'srgb' | 'unknown-profile';
}

/**
 * A filled glyph contour, already positioned in **node-local** space (Stage 7).
 *
 * The IR carries outlines, not glyph ids: glyph ids are font-internal, and a renderer
 * that resolved them would have to own a HarfBuzz face — which would put shaping inside
 * the GPU backend and make text un-renderable in the CPU oracle. Flattened contours are
 * the smallest thing both backends can consume identically.
 *
 * The coordinates are in composition pixels, with the layer's transform **not** applied;
 * the node carries `transform` like every other drawable, so text gets the same masks,
 * effects and blending as a shape without a second code path.
 */
export interface TextNode {
  readonly kind: 'text';
  readonly id: string;
  /**
   * Contours in node-local composition pixels, y down, already baked per cluster.
   *
   * One entry per **cluster**, not per glyph, because the animation unit and the drawing
   * unit have to be the same or a fade applied to "one character" would fade half of a
   * conjunct.
   */
  readonly clusters: readonly TextCluster[];
  readonly transform: Mat3;
  readonly opacity: number;
  readonly masks: readonly IrMask[];
  readonly effects: readonly IrEffect[];
  /** Track matte (R5.3): applied after effects, before the composite. Absent means none. */
  readonly matte?: IrTrackMatte;
  readonly blend: BlendMode;
  /** Bounding box of all clusters, for diagnostics and hit-testing. */
  readonly bounds: Rect;
}

export interface TextCluster {
  /** Index into the source string, stable across relayout. */
  readonly index: number;
  readonly text: string;
  /** Closed contours in node-local pixels, y down. */
  readonly contours: readonly (readonly { readonly x: number; readonly y: number }[])[];
  /** Fill colour, resolved from the layer. Per cluster so a future per-word colour is additive. */
  readonly color: LinearRgba;
  /** Cluster opacity after kinetic animation, 0..1. Applied while rasterising. */
  readonly opacity: number;
}

/**
 * A batch of particles, already evaluated to finished per-instance values (Stage 8).
 *
 * ## Why instances and not `n` nodes
 *
 * A 20 000-particle emitter is 20 000 quads. Emitting them as 20 000 `ShapeNode`s would blow
 * through `IR_LIMITS.maxNodes` (4 096) on a perfectly ordinary effect, would make the scene
 * graph's per-node bookkeeping dominate the frame, and would lose the one thing the simulation
 * guarantees about particles — that they are a *homogeneous batch* with stable identity.
 *
 * One node holding an instance array keeps the IR's size proportional to emitters rather than
 * to particles, and lets the compiler emit one draw per particle *without* rebuilding the
 * scene: the arrays below are what a GPU instance buffer is.
 *
 * ## What is NOT here
 *
 * No age, no velocity, no lifetime, no force list. Those are the simulation's, and the
 * renderer must not be able to re-derive a fade from `age` — a GPU path has no `age` to read
 * back, so a renderer that could would render the two executors differently. Opacity and size
 * arrive **already evaluated** at the requested frame.
 */
export interface ParticleNode {
  readonly kind: 'particle';
  readonly id: string;
  readonly transform: Mat3;
  readonly opacity: number;
  readonly masks: readonly IrMask[];
  readonly effects: readonly IrEffect[];
  /** Track matte (R5.3): applied after effects, before the composite. Absent means none. */
  readonly matte?: IrTrackMatte;
  readonly blend: BlendMode;
  /** Live instances, densely packed. `count` may be smaller than the array lengths. */
  readonly count: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly size: Float32Array;
  readonly rotation: Float32Array;
  readonly opacityPerInstance: Float32Array;
  readonly r: Float32Array;
  readonly g: Float32Array;
  readonly b: Float32Array;
  /**
   * Stable identity per instance, parallel to the arrays above.
   *
   * Carried into the IR so the compiler can name a draw by particle rather than by index —
   * which is what a trail (or a per-particle diagnostic) needs, and what makes a CPU/GPU
   * comparison check the same particles rather than the same slots.
   */
  readonly instanceIds: Int32Array;
  /**
   * How many instances to draw after the renderer's budget is applied.
   *
   * Derived from `EvaluationMode` at evaluation time and **never stored** in a document: the
   * same frame must render the same picture for everyone who opens the file, and a stored LOD
   * would make preview quality part of the file's meaning.
   */
  readonly budget: number;
  /**
   * Trail history, when the layer enables it.
   *
   * `null` rather than an empty array, so the two states are distinguishable: a layer with no
   * trails at all, and a layer whose trails are on but have not accumulated a sample yet. The
   * difference matters to a test and to the memory accounting.
   *
   * (The wording avoids putting a quoted string after the word "from" anywhere in this file:
   * `tests/integration/boundaries.test.ts` checks that `@mf/ir` has no non-relative imports by
   * matching that pattern across the source, comments included, and a quoted phrase in prose
   * reads to it exactly like an import.)
   */
  readonly trails: ParticleTrail | null;
  readonly bounds: Rect;
}

export interface ParticleTrail {
  /** Samples per particle, oldest first. */
  readonly length: number;
  /** Positions, `length * count` floats, particle-major. */
  readonly x: Float32Array;
  readonly y: Float32Array;
  /** Opacity falloff per sample, `length` entries, newest last. */
  readonly fade: Float32Array;
}

export type SceneNode =
  | SolidNode
  | ShapeNode
  | ImageNode
  | TextNode
  | ParticleNode
  | Scene3DNode
  | GroupNode
  | CompositionRefNode;

export type RenderNode = SolidNode | SceneNode;

export interface EvaluatedFrame {
  readonly irVersion: IrVersion;
  /** The explicit frame this evaluation represents. Never derived from wall-clock time. */
  readonly frame: number;
  /** Exact time in seconds derived from frame and rational fps. */
  readonly timeSeconds: number;
  readonly width: number;
  readonly height: number;
  readonly background: LinearRgba;
  /**
   * Painter's order: index 0 is drawn first (furthest back).
   *
   * In v2 this is the **flattened leaf list** — every drawable node in paint
   * order, with group and nesting transforms already folded in. It exists so the
   * Stage 2 compiler, the reference renderer's original path and every existing
   * test keep working unchanged. `tree` is the structure; `nodes` is the flat
   * projection of it, and the two are asserted to agree.
   */
  readonly nodes: readonly RenderNode[];
  /**
   * The composition tree, with groups and nested results intact.
   *
   * v1 frames have no `tree`; a consumer that only understands v1 reads `nodes`.
   */
  readonly tree?: readonly SceneNode[];
  /** Colour configuration this frame was evaluated under (ADR-0003). */
  readonly color?: { readonly workingSpace: string; readonly outputSpace: string };
}

/** Every node in `tree`, depth first, in paint order. */
export function flattenScene(nodes: readonly SceneNode[]): readonly SceneNode[] {
  const out: SceneNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'group' || node.kind === 'composition-ref') {
      out.push(node, ...flattenScene(node.children));
    } else {
      out.push(node);
    }
  }
  return out;
}

/** Does this node hold children? */
export const isContainer = (n: SceneNode): n is GroupNode | CompositionRefNode =>
  n.kind === 'group' || n.kind === 'composition-ref';

/** Does this node paint pixels itself (as opposed to compositing children)? */
export const isDrawable = (n: SceneNode): n is SolidNode | ShapeNode | ImageNode | TextNode =>
  n.kind === 'solid-rect' || n.kind === 'shape' || n.kind === 'image' || n.kind === 'text';

/** A content hash of everything that affects pixels, used to skip redundant work. */
export function frameSignature(f: EvaluatedFrame): string {
  const parts: string[] = [String(f.irVersion), String(f.width), String(f.height), String(f.frame)];
  if (f.color) parts.push(`cs:${f.color.workingSpace}>${f.color.outputSpace}`);
  const c = f.background;
  parts.push(`bg:${c.r.toFixed(5)},${c.g.toFixed(5)},${c.b.toFixed(5)},${c.a.toFixed(5)}`);
  for (const n of f.nodes) {
    parts.push(signatureOfNode(n));
  }
  // 64 bits, not 32 (BUG-13): see `hashString64` for the collision that was found.
  return hashString64(parts.join('|'));
}

const fmt = (v: number): string => v.toFixed(5);
const fmtColor = (c: LinearRgba): string => `${fmt(c.r)},${fmt(c.g)},${fmt(c.b)},${fmt(c.a)}`;
const fmtMat = (m: Mat3): string => m.m.map((v) => v.toFixed(4)).join(',');

/**
 * Signature of one node.
 *
 * Every field that can change a pixel is included. A field that is added to the
 * IR and omitted here would make two visibly different frames share a signature,
 * which is worse than a slower cache: the renderer would skip the second render
 * and show the first. The unit test for this function adds a field to each node
 * kind and asserts the signature changes.
 */
export function signatureOfNode(n: RenderNode): string {
  if (n.kind === 'scene3d') {
    // Never collapse every 3D edit to unknown:<id>. Preview deduplicates by this signature.
    // Render contentHash covers scene/camera inputs; do not stringify megapixel readbacks.
    return JSON.stringify({ kind: n.kind, id: n.id, transform: n.transform, opacity: n.opacity,
      blend: n.blend, masks: n.masks, effects: n.effects, width: n.width, height: n.height,
      depthPlane: n.depthPlane, render: n.rendered?.contentHash ?? null,
      partition: n.rendered?.partition?.distance ?? null });
  }

  /**
   * A node whose kind this build does not know.
   *
   * Reachable from a corrupt document or a frame built by a newer version. The
   * signature includes the kind so two different unknown nodes do not collide, and
   * the compiler reports the node as unsupported. Throwing here would turn a
   * diagnostic into a crash in the middle of compilation.
   */
  if (
    n.kind !== 'solid-rect' &&
    n.kind !== 'shape' &&
    n.kind !== 'image' &&
    n.kind !== 'text' &&
    n.kind !== 'particle' &&
    n.kind !== 'group' &&
    n.kind !== 'composition-ref'
  ) {
    return `unknown:${String((n as { kind: unknown }).kind)}:${String((n as { id?: unknown }).id ?? '')}`;
  }
  if (n.kind === 'solid-rect') {
    const { r, g, b, a } = n.paint.color;
    const base = `${n.id}:rect:${n.rect.x},${n.rect.y},${n.rect.width},${n.rect.height}:${r.toFixed(5)},${g.toFixed(5)},${b.toFixed(5)},${a.toFixed(5)}:${n.opacity.toFixed(4)}:${fmtMat(n.transform)}`;
    /**
     * A solid's masks, effects and blend (BUG-37) were not signed: blurring a solid, masking it or
     * changing its blend mode on a paused frame kept the signature, so the preview skipped the frame
     * and the worker skipped the plan. They are appended only when present and non-default, so a v1
     * frame (none of them) keeps the signature it always had.
     */
    const extras: string[] = [];
    if (n.masks && n.masks.length > 0) extras.push(`m=${masksSignature(n.masks)}`);
    if (n.effects && n.effects.length > 0) extras.push(`e=${effectsSignature(n.effects)}`);
    if (n.blend !== undefined && n.blend !== 'normal') extras.push(`b=${n.blend}`);
    if (n.matte) extras.push(`t=${matteSignature(n.matte)}`);
    return extras.length === 0 ? base : `${base}:${extras.join(':')}`;
  }

  const masks = masksSignature(n.masks);
  const effects = effectsSignature(n.effects);
  const matte = n.matte ? matteSignature(n.matte) : null;

  if (n.kind === 'shape') {
    return withMatte([
      n.id,
      'shape',
      shapeSignature(n.geometry),
      n.fill ? fmtColor(n.fill) : '-',
      n.stroke ? `${fmtColor(n.stroke.color)}@${fmt(n.stroke.width)}` : '-',
      fmt(n.opacity),
      fmtMat(n.transform),
      n.blend,
      masks,
      effects,
    ], matte);
  }
  if (n.kind === 'image') {
    /**
     * The pixels are identified by their **content key** (R2.4, BUG-03).
     *
     * This used to rely on "the pixels of one asset id never change", which holds for an imported
     * photo and not for a graph: its output is published under a stable `graph:<id>` and changes
     * whenever a parameter does, so an edit could leave the signature — and the picture — unchanged.
     * The key is the producer's revision when there is one, otherwise a full hash computed once per
     * buffer, so a scrub over unchanged pixels still costs a map lookup.
     */
    return withMatte([
      n.id,
      'image',
      n.assetId,
      pixelContentKey(n.pixels, n.width, n.height, n.revision),
      `${String(n.width)}x${String(n.height)}`,
      `${fmt(n.rect.x)},${fmt(n.rect.y)},${fmt(n.rect.width)},${fmt(n.rect.height)}`,
      n.sourceRect
        ? `${fmt(n.sourceRect.x)},${fmt(n.sourceRect.y)},${fmt(n.sourceRect.width)},${fmt(n.sourceRect.height)}`
        : '-',
      fmt(n.opacity),
      fmtMat(n.transform),
      n.blend,
      n.colourSpace,
      masks,
      effects,
    ], matte);
  }
  if (n.kind === 'text') {
    /**
     * Text and particles used to fall to the `unknown:<kind>:<id>` branch above (BUG-32), so their
     * signature was their id: a colour, size, opacity or content edit on a paused frame produced the
     * same frame signature, and the preview skipped the frame and kept showing the old one.
     */
    const clusters = n.clusters
      .map((c) => {
        const coords: number[] = [];
        for (const contour of c.contours) {
          coords.push(contour.length);
          for (const pt of contour) coords.push(pt.x, pt.y);
        }
        return `${String(c.index)}/${c.text}/${fmtColor(c.color)}/${fmt(c.opacity)}/${hashFloats(Float64Array.from(coords))}`;
      })
      .join(';');
    return withMatte([n.id, 'text', fmt(n.opacity), fmtMat(n.transform), n.blend, masks, effects, clusters], matte);
  }
  if (n.kind === 'particle') {
    const count = n.count;
    const arrays = [n.x, n.y, n.size, n.rotation, n.opacityPerInstance, n.r, n.g, n.b].map((a) => hashFloats(a, count)).join(',');
    const trails = n.trails
      ? `${String(n.trails.length)}/${hashFloats(n.trails.x, n.trails.length * count)}/${hashFloats(n.trails.y, n.trails.length * count)}/${hashFloats(n.trails.fade)}`
      : '-';
    return withMatte([
      n.id,
      'particle',
      fmt(n.opacity),
      fmtMat(n.transform),
      n.blend,
      masks,
      effects,
      `${String(count)}/${String(n.budget)}`,
      arrays,
      hashFloats(n.instanceIds, count),
      trails,
    ], matte);
  }
  if (n.kind === 'group') {
    return withMatte([n.id, 'group', fmt(n.opacity), fmtMat(n.transform), n.blend, masks, effects, childrenSignature(n.children)], matte);
  }
  return withMatte([
    n.id,
    'ref',
    n.compositionId,
    `${String(n.width)}x${String(n.height)}`,
    fmt(n.opacity),
    fmtMat(n.transform),
    n.blend,
    masks,
    effects,
    childrenSignature(n.children),
  ], matte);
}

/**
 * A container's children, signed in full (BUG-37).
 *
 * `frame.nodes` is the top level of the tree, so a group or precomp is the only place its children's
 * content can enter the frame signature. It used to sign only the child **count**: recolouring,
 * moving or blurring a layer inside a group on a paused frame kept the signature and the preview
 * showed the old picture.
 */
function childrenSignature(children: readonly SceneNode[]): string {
  return `children=[${children.map((c) => signatureOfNode(c)).join('|')}]`;
}

function masksSignature(masks: readonly IrMask[]): string {
  return masks.map((m) => `${m.mode}/${m.inverted ? 1 : 0}/${fmt(m.feather)}/${shapeSignature(m.geometry)}`).join('&');
}

function effectsSignature(effects: readonly IrEffect[]): string {
  return effects
    .map(
      (e) =>
        `${e.type}/${e.enabled ? 1 : 0}/${fmt(e.opacity)}/${Object.keys(e.params)
          .sort()
          .map((k) => `${k}=${fmt(e.params[k] ?? 0)}`)
          .join(',')}${e.color ? `/${fmtColor(e.color)}` : ''}${e.secondaryColor ? `/2:${fmtColor(e.secondaryColor)}` : ''}`,
    )
    .join('&');
}

/** The track matte (R5.3): its mode and the full signature of the node that supplies it. */
function matteSignature(matte: IrTrackMatte): string {
  return `${matte.mode}<${signatureOfNode(matte.source)}>`;
}

/** Appends the matte part only when there is one, so unmatted signatures are unchanged. */
function withMatte(parts: readonly string[], matte: string | null): string {
  return (matte === null ? parts : [...parts, `matte=${matte}`]).join(':');
}

function shapeSignature(g: IrShapeGeometry): string {
  switch (g.kind) {
    case 'rect':
      return `rect:${fmt(g.x)},${fmt(g.y)},${fmt(g.width)},${fmt(g.height)},${fmt(g.cornerRadius)}`;
    case 'ellipse':
      return `ellipse:${fmt(g.x)},${fmt(g.y)},${fmt(g.width)},${fmt(g.height)}`;
    case 'line':
      return `line:${fmt(g.x1)},${fmt(g.y1)},${fmt(g.x2)},${fmt(g.y2)},${fmt(g.width)}`;
    case 'polygon':
      return `polygon:${String(g.sides)},${fmt(g.radius)},${fmt(g.rotationDeg)}`;
    case 'path':
      return `path:${g.closed ? 'c' : 'o'}:${g.points.map((p) => `${fmt(p.x)},${fmt(p.y)}`).join(';')}`;
  }
}
