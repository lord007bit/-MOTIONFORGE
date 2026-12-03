/**
 * The canonical MOTIONFORGE project document (schema v9).
 *
 * This module is the single source of truth for creative project data. It is
 * plain data: no React, no DOM, no storage, no GPU. Everything downstream
 * derives from it; nothing downstream owns it. (proposal §3.1, rule 2)
 *
 * ## Schema history
 *
 * - **v1** — project, composition, solid layers.
 * - **v2** — animation tracks (Stage 3).
 * - **v3** — composition depth (Stage 4): project-level `ColorConfig` + `settings`,
 *   layer kinds `solid | shape | group | composition-ref`, shape geometry, masks,
 *   effect stacks, and composition nesting. Every addition is optional on read so
 *   a v2 document migrates without losing anything.
 *
 * **Stage 6 additive fields (still v3).** `ProjectDocument.graphs` and
 * `Layer.graphId`. Both optional, so every existing document is unchanged and no
 * migration runs. The reasoning is the same as Stage 5's: the version changes when
 * a *reader* could misinterpret existing data. An older build sees `graphs` as an
 * unknown key it ignores and `graphId` as an unknown layer field, and renders the
 * layer without the graph's effect — a visible difference the UI reports, not a
 * silent corruption.
 *
 * **Stage 5 additive fields (still v3).** An `image` layer kind, an `assetId` on a
 * layer, and a project-level `assets` manifest. All three are optional on read and
 * absent from documents that have no imported media, so no existing document
 * changes, no migration runs, and every baseline stays byte-identical. A bump to
 * v4 would force a migration on every stored project to gain a field it does not
 * use, which is cost without benefit — the rule is that the version changes when
 * a *reader* could misinterpret existing data, and it cannot here: an older build
 * sees an unknown layer kind and reports it as unsupported rather than guessing.
 *
 * **v4 (R2).** That rule is exactly why v4 exists: a graph layer's transform now places its
 * graph output, where v3 readers ignored it. The same data would render differently, so the
 * version changes and the v3→v4 migration resets the previously inert transform of graph
 * layers (see `migrate.ts`). Nothing else differs between v3 and v4.
 *
 * **v5 (R3, ADR-0015).** Three layer fields:
 * - `solid` — a solid's own colour and size. Required on solid layers: before v5 the colour was
 *   derived from the layer's index (BUG-11), so a v4 reader and a v5 reader would draw the same
 *   data differently. The migration bakes the colour and the 100×100 size each solid was drawn
 *   with (decision D9 = A).
 * - `inPoint` / `outPoint` — the frames a layer exists in. Optional; absent means always.
 * - `anchor` — the layer-local point that the transform's position places and that scale and
 *   rotation pivot about. Optional; absent means the origin, which is what every v4 layer did.
 *
 * **v6 (R4, ADR-0017).** Four optional fields, all absent from every v5 document, so the v5→v6
 * migration changes nothing but the version. The version still changes because a v5 reader would
 * misread v6 data: it would ignore colour animation and a layer's time offset and draw the frame
 * differently.
 * - `Composition.typedTracks` — colour and vec2 animation (`DocumentTypedTrack`).
 * - `Composition.markers` — named frames.
 * - `Composition.workArea` — the frame range playback loops over and export can use.
 * - `Layer.startFrame` — the layer's time offset: where its own frame 0 sits in the composition.
 *
 * **v7 (R5).** Track mattes (`Layer.matte`), the glow / gradient-ramp / fill / tint effects and an
 * effect's `secondaryColor`. All optional or new enum values; v6→v7 changes only the version.
 *
 * **v8 (R6.5).** Imported 3D models. Again additive, so v7→v8 changes only the version — but a v7
 * reader would misread v8 data (it would draw a model object as the default box), which is why the
 * version changes at all:
 * - `DocumentAsset.kind` gains `'model'`, with `DocumentAsset.model` (`DocumentModelMeta`).
 * - A scene object's `primitive` may be `'model'`, naming its asset in `SceneObject.modelAssetId`.
 * - `DocumentAsset.kind` gains `'environment'` (an HDR equirectangular map, R6.7), and a scene may
 *   name one in `Scene3D.environment`. Same release as models, so the same version.
 *
 * **v9 (R6 follow-up F3).** Scene tone mapping: `Scene3D.toneMapping` (`SceneToneMapping`, a curve
 * and an exposure in stops). Optional and absent from every v8 document, so v8→v9 changes only the
 * version; absent means no curve, exactly what v8 drew. The version changes because a v8 reader
 * would drop the field and draw a tone-mapped scene clipped. The OpenEXR environment maps of the
 * same follow-up (F2) need no schema change: an environment asset is the same record whatever its
 * file format, with `mimeType` `image/x-exr`.
 *
 * **v11 (R8.8).** glTF animation: a model object may name a clip of its model to play, with speed,
 * offset and loop (`SceneObject.animation`, `ModelAnimation`). Optional and absent from every v10
 * document, so v10→v11 changes only the version; absent means the model is drawn at rest, which is
 * all v10 could draw. The version changes because a v10 reader would drop the field and draw an
 * animated model frozen.
 */
import type { CompositionId, LayerId, ProjectId } from '@mf/core';
import type { NodeGraph } from './graph-schema.js';

export const CURRENT_SCHEMA_VERSION = 11;

/**
 * The longest timeline the document allows, in frames: 24 hours at 100 fps. Bounds a layer's time
 * offset (v6); the composition commands use the same limit for duration.
 */
export const MAX_TIMELINE_FRAMES = 8_640_000;
export const DOCUMENT_KIND = 'motionforge.project' as const;

export interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

export interface Transform2D {
  readonly x: number;
  readonly y: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly rotationDeg: number;
  readonly opacity: number;
}

export const IDENTITY_TRANSFORM: Transform2D = Object.freeze({
  x: 0,
  y: 0,
  scaleX: 1,
  scaleY: 1,
  rotationDeg: 0,
  opacity: 1,
});

import type { EmitterSettings, SimulationSettings } from './sim-schema.js';
import type { ProjectAudio } from './audio-schema.js';
import type { ExportPreset } from './export-preset-schema.js';
import type { Scene3D } from './scene3d-schema.js';

/**
 * Layer kinds.
 *
 * `text` was reserved from Stage 1 and became a real, rendered kind in Stage 7; the
 * schema member never changed shape, only its meaning. A document that stored a `text`
 * layer before this stage now renders instead of being reported unsupported.
 *
 * `composition-ref` was added in v3, `particle` in Stage 8 (v3, additive).
 *
 * A `particle` layer stores an **emitter and its forces**, never particles. That is the same
 * rule as an image layer storing an asset id rather than pixels: the file records the setup,
 * the runtime computes the rest. It is also what makes the layer's rendering a pure function
 * of the frame instead of a recording of one play-through.
 */
export type LayerKind =
  | 'solid'
  | 'text'
  | 'shape'
  | 'group'
  | 'composition-ref'
  | 'image'
  | 'particle'
  /**
   * A 3D scene, composited as one layer (Stage 10).
   *
   * A 3D *layer* is an ordinary layer: it has a 2D transform, opacity, masks, blend mode and a
   * place in the paint order, so everything the 2D compositor does to a layer it does to this
   * one. Its **objects** are not layers — they belong to the scene, not to the composition, and
   * they are animated through 3D track paths rather than the 2D transform tracks.
   *
   * That split is the whole integration strategy: 3D becomes a new *source* for the existing
   * compositor rather than a second compositor beside it.
   */
  | 'scene3d';

/**
 * Every layer kind, in one place.
 *
 * `validate.ts` derives its runtime whitelist from this array and its element type is
 * `LayerKind`, so adding a kind to the union *and* forgetting it here is a type error rather
 * than a document that saves and then refuses to load.
 */
export const LAYER_KINDS = Object.freeze([
  'solid',
  'text',
  'shape',
  'group',
  'composition-ref',
  'image',
  'particle',
  'scene3d',
] as const satisfies readonly LayerKind[]);

/** Runtime membership test for `LayerKind`, without a hand-written comparison chain. */
export function isLayerKind(value: unknown): value is LayerKind {
  return typeof value === 'string' && (LAYER_KINDS as readonly string[]).includes(value);
}

/* ------------------------------------------------------------------ *
 * Colour configuration (OQ-2 option (b), Flag K, ADR-0003)
 * ------------------------------------------------------------------ */

/**
 * Colour space names the colour transform registry must resolve.
 *
 * Names rather than an enum so an OCIO-style configuration can add a space by
 * registration. v1 registers exactly these three; anything else is a validation
 * error, never a silent fallback.
 */
export type ColorSpaceName = 'linear' | 'srgb' | 'rec709';

/**
 * How colour is interpreted and converted for this project.
 *
 * **Document data, not a preference** (Flag K): it decides what the image looks
 * like, so two machines opening the same project must render it identically.
 */
export interface ColorConfig {
  /** Space the document's authored colour values are interpreted in. */
  readonly inputSpace: ColorSpaceName;
  /** Space all compositing, blending and effects operate in. */
  readonly workingSpace: ColorSpaceName;
  /** Space the pipeline converts to exactly once, at output. */
  readonly outputSpace: ColorSpaceName;
  /** Display transform. v1 supports only `'none'`. */
  readonly viewTransform: 'none';
  /** Tone mapping is not implemented in v1; only `'none'` is valid. */
  readonly toneMapping: 'none';
  /** Output bit depth. v1 supports only 8. */
  readonly bitDepth: 8;
}

export const DEFAULT_COLOR_CONFIG: ColorConfig = Object.freeze({
  inputSpace: 'srgb',
  workingSpace: 'linear',
  outputSpace: 'srgb',
  viewTransform: 'none',
  toneMapping: 'none',
  bitDepth: 8,
});

/* ------------------------------------------------------------------ *
 * Shape geometry
 * ------------------------------------------------------------------ */

/**
 * A shape primitive in **layer-local** space.
 *
 * Each variant carries real geometry; there is no decorative shape button that
 * renders nothing. Coverage semantics are specified in
 * `docs/specs/effects-and-blending.md` §2.
 */
export type ShapeGeometry =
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

export type MaskMode = 'add' | 'subtract' | 'intersect';

/**
 * Blend modes, defined in `docs/specs/effects-and-blending.md` §4.
 *
 * Declared in the document schema as well as the IR because the choice is creative
 * data: it is stored, undoable, and must survive a save/reload. The renderer's IR
 * copy exists so rendering keeps no dependency on `@mf/doc`.
 */
export type BlendMode = 'normal' | 'multiply' | 'screen' | 'add' | 'difference' | 'overlay';

/**
 * One mask.
 *
 * `feather` is a distance in layer-local units over which coverage ramps from 0
 * to 1 — a documented, per-mask property, not a global antialiasing switch.
 */
export interface Mask {
  readonly id: string;
  readonly name: string;
  readonly mode: MaskMode;
  readonly inverted: boolean;
  readonly feather: number;
  readonly geometry: ShapeGeometry;
}

/* ------------------------------------------------------------------ *
 * Effects
 * ------------------------------------------------------------------ */

export type EffectType =
  | 'gaussian-blur'
  | 'directional-blur'
  | 'brightness-contrast'
  | 'hue-saturation'
  | 'levels'
  | 'drop-shadow'
  // v7 (R5.4):
  | 'glow'
  | 'gradient-ramp'
  | 'fill'
  | 'tint';

/**
 * One effect in a layer's stack.
 *
 * `params` is a flat numeric record so every parameter is animatable through the
 * same `@mf/anim` machinery as a transform property: the track path is
 * `effect.<effectId>.<param>`. `color` / `secondaryColor` exist only for effects that need a
 * colour, and animate through typed colour tracks (`effect.<effectId>.color` / `.secondaryColor`).
 */
export interface Effect {
  readonly id: string;
  readonly type: EffectType;
  readonly enabled: boolean;
  /** Effect mix, 0..1. `0` behaves exactly like `enabled: false`. */
  readonly opacity: number;
  readonly params: Readonly<Record<string, number>>;
  /**
   * The effect's colour: drop-shadow tint, glow is colourless, gradient-ramp start, fill colour,
   * tint "map black to". In the project's input space, like every authored colour.
   */
  readonly color?: Rgba;
  /** The second colour of a two-colour effect (v7): gradient-ramp end, tint "map white to". */
  readonly secondaryColor?: Rgba;
}

/**
 * A layer's track matte (v7, R5.3).
 *
 * The layer is shown only where another layer of the same composition — the matte — is opaque
 * (`alpha`) or bright (`luma`), or the reverse (`-inverted`). The matte is evaluated as a layer in its
 * own right (transform, opacity, masks, effects, in/out), whether or not it is visible: hiding the
 * matte layer is how an author stops it from drawing itself, which the app does when a matte is set.
 * A matte's own matte is ignored, so references cannot form a cycle.
 */
export type TrackMatteMode = 'alpha' | 'alpha-inverted' | 'luma' | 'luma-inverted';

export interface TrackMatte {
  readonly layerId: LayerId;
  readonly mode: TrackMatteMode;
}

/**
 * A styled run of text (Stage 7).
 *
 * ## What is stored, and what is derived
 *
 * The document stores **characters and style**, never glyphs, positions or outlines. That
 * is the difference between a text layer and a picture of one: change the font size and
 * the text reflows; open the project on another machine and it shapes there. Everything
 * geometric — advances, line breaks, cluster positions — is recomputed by `@mf/text` on
 * every frame, which costs microseconds and guarantees the layout always matches the
 * style it was computed from.
 *
 * ## Why `text` is a plain string
 *
 * It is what the author typed, including newlines. Storing it as an array of paragraphs
 * would make undo granularity a document property, and an author deleting a newline
 * would see two undo entries.
 */
export interface TextContent {
  readonly text: string;
  /** Font id; see `BUNDLED_FONTS` or an imported face. */
  readonly fontId: string;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly align: TextAlign;
  readonly color: Rgba;
  /** Extra spacing between clusters, in px. Negative tightens. */
  readonly letterSpacing?: number;
  readonly wordSpacing?: number;
  /**
   * Additional font ids tried in order when the primary face has no glyph.
   *
   * Stored rather than fixed in code so a project can declare "Devanagari falls back to
   * this face" and travel with that decision.
   */
  readonly fallbackFontIds?: readonly string[];
  /** Per-character animation; absent means the layer animates as one object. */
  readonly kinetic?: KineticSettings;
}

export type TextAlign = 'left' | 'center' | 'right';

/**
 * Kinetic typography settings (Stage 7).
 *
 * The unit is the **cluster**, not the character and not the glyph. A character is wrong
 * because a cluster can be several characters (a Devanagari conjunct), and a glyph is
 * wrong because several glyphs can be one character (a base plus marks). Animating either
 * of the wrong units visibly tears text apart in any script that is not plain Latin.
 */
export interface KineticSettings {
  /** What each unit does as the animation progresses. */
  readonly preset: KineticPreset;
  /**
   * Frames between consecutive clusters, in composition frames.
   *
   * Positive order runs left to right; `reverse` inverts the order rather than negating
   * this, so "stagger 2" always means two frames apart with an obvious direction.
   */
  readonly stagger: number;
  /** Frames one cluster's own animation takes. */
  readonly duration: number;
  /** Total delay before the first cluster starts, in frames. */
  readonly delay?: number;
  /**
   * How clusters are ordered.
   *
   * `sequential` is reading order; `center-out` and `edges-in` exist because they are the
   * two arrangements designers actually ask for and they cannot be expressed as a
   * per-cluster delay without knowing the count, which changes as the text is edited.
   */
  readonly order?: KineticOrder;
  /** Clusters that never animate, indexed into the *cluster* list. */
  readonly excluded?: readonly number[];
  /** Extra per-cluster offset in ems, applied at full animation progress. */
  readonly offsetY?: number;
  readonly offsetX?: number;
}

export type KineticOrder = 'sequential' | 'reverse' | 'center-out' | 'edges-in';

/**
 * What a cluster does.
 *
 * Each preset is a pure function of progress 0→1 returning opacity, offset and scale, so
 * adding one is a data change rather than a new animation system. The set is deliberately
 * small: these are the effects that are useful, not every effect that is expressible.
 */
export type KineticPreset =
  | 'fade-in'
  | 'rise'
  | 'drop'
  | 'scale-in'
  | 'slide-left'
  | 'slide-right'
  | 'blur-in'
  | 'wave';

/** Screen-aligned 2D insertion into one root-level opaque scene. Not a world-space card. */
export interface DepthPlacement {
  readonly targetSceneLayerId: string;
  readonly cameraDistance: number;
}

/** A solid layer's own colour and size (v5). */
export interface SolidContent {
  /** Authored in the project's input space, like every document colour. */
  readonly color: Rgba;
  /** Layer-local pixels; the rectangle spans (0,0)–(width,height) before the anchor applies. */
  readonly width: number;
  readonly height: number;
}

/** A point in a layer's own pixel space. */
export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

export interface Layer {
  readonly depthPlacement?: DepthPlacement;
  readonly id: LayerId;
  readonly name: string;
  readonly kind: LayerKind;
  readonly visible: boolean;
  readonly locked: boolean;
  readonly transform: Transform2D;
  /** Parent group layer id, or `null`. A parent must be a `group`. */
  readonly parentId?: LayerId | null;
  /** Present iff `kind === 'solid'` (v5). Colour and size belong to the layer, not its index. */
  readonly solid?: SolidContent;
  /**
   * The first frame the layer exists in, inclusive, in its composition's frames (v5). Absent means
   * from the start. Outside `[inPoint, outPoint)` a layer is neither drawn nor simulated, and a
   * group's range bounds its children.
   */
  readonly inPoint?: number;
  /** The first frame the layer no longer exists in, exclusive (v5). Absent means to the end. */
  readonly outPoint?: number;
  /**
   * The layer-local point the position places and scale/rotation pivot about (v5). Absent means
   * (0, 0), the layer's origin, which is how every layer behaved before v5.
   */
  readonly anchor?: Vec2;
  /**
   * The layer's time offset (v6, R4.4): the composition frame at which the layer's own frame 0
   * sits. Absent means 0, which is how every layer behaved before v6. A `composition-ref` layer
   * shows its composition's frame `mapFrame(frame − startFrame)`, so moving the layer in time moves
   * the precomp's content with it. Any whole number, including negative (content that started
   * before the composition did).
   */
  readonly startFrame?: number;
  /** Present iff `kind === 'shape'`. */
  readonly shape?: ShapeGeometry;
  /** Present iff `kind === 'shape'`. */
  readonly fill?: Rgba;
  readonly stroke?: { readonly color: Rgba; readonly width: number };
  /** Present iff `kind === 'composition-ref'`. */
  readonly compositionId?: CompositionId;
  /**
   * Present iff `kind === 'scene3d'`. The scene this layer renders (Stage 10).
   *
   * Kept inline on the layer, like `shape` and `particle`, rather than in a project-level map:
   * a scene belongs to exactly one layer, so an inline scene cannot outlive its layer or be
   * orphaned by a delete. Cameras and lights live *inside* it because they are only meaningful
   * in the context of that scene.
   */
  readonly scene?: Scene3D;
  /**
   * Present iff `kind === 'image'`. The asset this layer draws (Stage 5).
   *
   * A **reference**, never the bytes. The document stays small and diffable, the
   * same image imported into five layers costs one copy on disk, and a package
   * gets one file per asset instead of one per layer. The bytes live in the store
   * under this id; the project-level `assets` manifest records what they are.
   */
  readonly assetId?: string;
  /**
   * A graph that runs in this layer's **effect position** (Stage 6).
   *
   * The graph receives the layer's rendered content as its `layer` input and
   * replaces the layer's own effect stack with its output. A reference by id: the
   * graph lives in `ProjectDocument.graphs` so two layers can share one.
   *
   * Mutually exclusive with `effects` — applying both would define an order of
   * operations that the document does not state, and two plausible orders is how
   * compositing bugs become unfalsifiable. Validation rejects the combination.
   *
   * From schema v4 the layer's transform places the graph output (full-frame at identity),
   * exactly as it places an image.
   */
  readonly graphId?: string;
  /**
   * How the layer maps the asset into composition space, in layer-local pixels.
   *
   * Stored rather than derived from the asset's dimensions so resizing a layer is
   * a document edit with an obvious undo label, and so a missing asset still has a
   * place to draw its placeholder. The asset's own pixel size stays in the
   * manifest: one is placement, the other is source data.
   */
  readonly imageWidth?: number;
  readonly imageHeight?: number;
  /** Present iff `kind === 'text'`. Everything needed to shape and draw the run. */
  readonly text?: TextContent;
  /**
   * Present iff `kind === 'particle'`. The emitter, plus a per-layer simulation setup.
   *
   * Per-layer rather than per-composition because two emitters in one composition must be able
   * to use different step sizes and different force lists — a snow emitter and a fountain do
   * not share gravity. Rendering order, LOD and capacity come from elsewhere: capacity is part
   * of the emitter (it is authoring), LOD is not stored at all (see `ParticleSettings` docs).
   */
  readonly particle?: ParticleLayerContent;
  /** Display size of a nested composition's rendered result, in layer-local px. */
  readonly refWidth?: number;
  readonly refHeight?: number;
  /**
   * How this layer composites into its parent (spec §4).
   *
   * Absent means `normal`, which is what every pre-Stage-4 layer means, so no
   * migration is needed and no existing document changes.
   */
  readonly blend?: BlendMode;
  /** Ordered masks; empty or absent means fully visible. */
  readonly masks?: readonly Mask[];
  /** Ordered effect stack, applied after rendering and before compositing. */
  readonly effects?: readonly Effect[];
  /** Track matte (v7): applied after the effect stack, before compositing. Absent means none. */
  readonly matte?: TrackMatte;
}

/**
 * The particle layer's content: an emitter, its forces, and where the simulation starts.
 *
 * The forces live **here** rather than in the project's settings so that copying a layer
 * copies its physics — a duplicated smoke emitter that lost its wind field would be a
 * different effect, and an author who duplicated a layer to try a variation would lose the
 * thing they were varying.
 */
export interface ParticleLayerContent {
  readonly emitter: EmitterSettings;
  readonly simulation: SimulationSettings;
  /**
   * How many particles a *preview* may draw, as a render-time budget.
   *
   * Deliberately **not** stored. `Particle LOD is a render-time parameter derived from
   * EvaluationMode, never a stored document property`: a stored LOD would mean the same frame
   * renders differently depending on who opened the file, and changing the preview quality
   * would dirty the document. `Capacity` (in the emitter) is the author's ceiling; how much of
   * it a given view draws is decided by the view.
   */
}

/**
 * A composition's layers are stored **flat** with `parentId` links.
 *
 * Flat storage was chosen over nested `children` arrays because every consumer —
 * validation, evaluation, the timeline, undo — walks layers by id, and a nested
 * tree makes "find the layer with this id" a recursive search in four places.
 * Hierarchy is a relationship, and relationships belong in a field, not in
 * container structure that has to be rebuilt on every edit.
 */

export interface CompositionSettings {
  readonly width: number;
  readonly height: number;
  /** Frames per second. Stored as a rational pair to keep timing exact. */
  readonly fpsNumerator: number;
  readonly fpsDenominator: number;
  readonly durationFrames: number;
  readonly background: Rgba;
}

/**
 * Project-level settings.
 *
 * `colorConfig` is here — at project level, not composition level — because two
 * compositions in one project are rendered by the same viewer with the same
 * transform. Composition-level colour would let them disagree, which is the exact
 * class of inconsistency the project model exists to prevent (ADR-0003).
 */
export interface ProjectSettings {
  readonly colorConfig: ColorConfig;
}

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = Object.freeze({
  colorConfig: DEFAULT_COLOR_CONFIG,
});

/**
 * One keyframe as stored in the document.
 *
 * Bézier handles are **absolute `(frame, value)` points** — the approved model.
 * Stored here rather than in `@mf/anim` because this is persistent data: the
 * document owns it, and `@mf/anim` interprets it. The shapes are structurally
 * identical so no conversion layer is needed, but the dependency direction is
 * one-way and deliberate.
 */
export interface DocumentKeyframe {
  readonly frame: number;
  readonly value: number;
  /**
   * What the layer's authored value becomes once this key is **removed**.
   *
   * A key stores only a value. Removing it therefore leaves nothing behind, and
   * the property has to fall back to something — so an unkeyed edit at an
   * animated property would either write into the static and corrupt the curve
   * everywhere the curve is not keyed, or be discarded outright.
   *
   * `restore` is the third option: it records the value the property should hold
   * *without* this key, per key. Removing a key from the middle of a track then
   * restores the linear reading of its neighbours, and removing the only key
   * restores exactly what the author typed before keying.
   *
   * Absent on keys authored before this field existed; absence means "recompute
   * from the neighbours at removal time", which is the correct answer whenever no
   * unkeyed edit happened.
   */
  readonly restore?: number;
  readonly interpolation: 'linear' | 'hold' | 'bezier' | 'stepped';
  readonly outHandle?: { readonly frame: number; readonly value: number };
  readonly inHandle?: { readonly frame: number; readonly value: number };
}

/**
 * An animation track bound to a stable `(layerId, property)` pair.
 *
 * `property` is a stable property path, never an index: reordering the layer
 * stack must not re-point an animation.
 */
export interface DocumentTrack {
  readonly layerId: LayerId;
  readonly property: string;
  readonly keys: readonly DocumentKeyframe[];
}

/**
 * The timing of a typed segment (v6): a CSS-style cubic Bézier from (0, 0) to (1, 1) through
 * (x1, y1) and (x2, y2), with x1 and x2 within 0..1 so the curve is a function of time.
 *
 * Typed keys store timing, not value handles: a colour or a point has no single "value axis" for a
 * handle to sit on, so the curve says how fast the key's value travels towards the next one and
 * the value interpolates component-wise along it. Scalar keys keep their absolute handles.
 */
export interface KeyEase {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

/** One key of a typed track (v6). */
export interface DocumentTypedKeyframe {
  /** Integer frame index. */
  readonly frame: number;
  /** `[r, g, b, a]` in the project's input space for colour; `[x, y]` for vec2. */
  readonly value: readonly number[];
  /** Interpolation of the segment *leaving* this key. */
  readonly interpolation: 'linear' | 'hold' | 'bezier';
  /** Timing of that segment. Required for `bezier`, ignored otherwise. */
  readonly ease?: KeyEase;
}

/**
 * A colour or vec2 animation track (v6, R4.3), bound to a stable `(layerId, property)` pair like a
 * scalar track. The property is a registry path (`solid.color`, `anchor`, `mask.mask-1.size`, …).
 *
 * Kept apart from `tracks` rather than mixed into it: every scalar consumer (graph editor, value
 * handles, key-value editing) stays exactly as it was, and the type of a key is never inferred
 * from the shape of its value.
 */
export interface DocumentTypedTrack {
  readonly layerId: LayerId;
  readonly property: string;
  readonly valueType: 'color' | 'vec2';
  readonly keys: readonly DocumentTypedKeyframe[];
}

/** A named frame on a composition's timeline (v6, R4.5). */
export interface CompositionMarker {
  readonly id: string;
  readonly frame: number;
  readonly name: string;
}

/** The frames playback loops over and export can use, `[start, end)` (v6, R4.5). */
export interface WorkArea {
  readonly start: number;
  readonly end: number;
}

export interface Composition {
  readonly id: CompositionId;
  readonly name: string;
  readonly settings: CompositionSettings;
  readonly layers: readonly Layer[];
  /**
   * Animation tracks. Added in schema v2.
   *
   * Track data lives here — in the document — not in a component, a store or the
   * coordination layer. That is what makes the timeline and graph editor two
   * views of one truth rather than two copies of it.
   */
  readonly tracks: readonly DocumentTrack[];
  /** Colour and vec2 tracks (v6). Absent means none, the one representation of "none". */
  readonly typedTracks?: readonly DocumentTypedTrack[];
  /** Markers, sorted by frame (v6). Absent means none. */
  readonly markers?: readonly CompositionMarker[];
  /** The work area (v6). Absent means the whole composition. */
  readonly workArea?: WorkArea;
}

/**
 * One imported asset, as the document records it (Stage 5).
 *
 * The document owns **metadata about** assets, not the bytes: this is what lets a
 * missing asset be reported by name instead of by opaque id, and what lets export
 * know which files to pack. `hash` is the SHA-256 of the bytes, so two documents
 * that reference the same file agree about it even when their ids differ.
 */
export interface DocumentAsset {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly hash: string;
  readonly colourSpace: 'srgb' | 'unknown-profile';
  /**
   * `image` for stills; `video` for a WebCodecs frame source (OQ-4 b); `audio` for an analysed
   * clip (Stage 9).
   *
   * `audio` reuses `durationSeconds` rather than adding a parallel field, because "how long is
   * this asset" is one question regardless of medium.
   */
  readonly kind: 'image' | 'video' | 'audio' | 'model' | 'environment';
  /** Video and audio only: duration in seconds, as decoded. Absent for stills. */
  readonly durationSeconds?: number;
  /**
   * Audio only: the measured format, recorded so the UI can state it without re-decoding.
   *
   * `width`/`height` are `0` for audio assets — the type is shared, and inventing a sentinel
   * value elsewhere would be worse than a documented zero.
   */
  readonly audio?: DocumentAudioMeta;
  /**
   * Model only (v8): what the import measured. `width`/`height` are `0` for a model, as for audio.
   * Recorded so the media panel can describe a model and picking can bound it without parsing.
   */
  readonly model?: DocumentModelMeta;
  /*
   * An `environment` asset (v8, R6.7) is a Radiance `.hdr` or (R6 follow-up F2) OpenEXR `.exr`
   * equirectangular image. It needs no extra record: `width`/`height` are the decoded size and
   * `mimeType` is `image/vnd.radiance` or `image/x-exr` (the decoder reads the format from the bytes,
   * not from this field, so either value is only descriptive). Its pixels
   * are linear light, which `colourSpace: 'srgb'` (the primaries) does not contradict.
   */
}

/**
 * What the document records about an imported glTF/GLB model (v8, R6.5). Every field is measured
 * by the importer from the parsed file, not read from the file's own claims.
 */
export interface DocumentModelMeta {
  /** `glb` (binary container) or `gltf` (JSON with embedded `data:` buffers). */
  readonly container: 'glb' | 'gltf';
  readonly meshes: number;
  readonly triangles: number;
  readonly materials: number;
  readonly textures: number;
  /** Axis-aligned bounds of the whole model in its own space (metres, Y up). */
  readonly boundsMin: readonly [number, number, number];
  readonly boundsMax: readonly [number, number, number];
}

/**
 * What the document records about an audio asset (Stage 9).
 *
 * Every field is a measurement taken at decode time, not an inference from the filename. In
 * particular `codecConfirmed` is true only when a decoder actually returned samples; a detected
 * container that was never decoded is recorded as unconfirmed so the UI cannot overclaim.
 */
export interface DocumentAudioMeta {
  readonly sampleRate: number;
  readonly channels: number;
  readonly channelLayout: 'mono' | 'stereo' | 'unknown';
  /** Container identified from the header: `wav`, `mp3`, `ogg`, `flac`, `m4a`, `aiff`. */
  readonly container: string;
  readonly codecConfirmed: boolean;
  /** How the bytes were decoded, e.g. `built-in PCM 16-bit reader`. */
  readonly decodedVia: string;
}

export interface ProjectDocument {
  readonly kind: typeof DOCUMENT_KIND;
  readonly schemaVersion: number;
  readonly id: ProjectId;
  /** ISO-8601, authored once at creation and never rewritten by save. */
  readonly createdAt: string;
  /** ISO-8601, updated by the lifecycle layer on every persisted save. */
  readonly updatedAt: string;
  readonly name: string;
  /** Added in schema v3. Identity-preserving for every project created since. */
  readonly settings: ProjectSettings;
  /**
   * Imported media referenced by the project's layers (Stage 5, additive).
   *
   * Absent on every document that predates imports, and on any project with no
   * media, so "no assets" has one representation (absence) rather than two.
   */
  readonly assets?: readonly DocumentAsset[];
  /**
   * Visual-effects graphs (Stage 6, additive).
   *
   * Absent on every document with no graphs, so "no graphs" has one representation
   * (absence) — the same rule `assets` follows. Stored at project level, not inside
   * a layer, because a graph is reusable: two layers may run the same graph, and
   * editing it should change both.
   */
  readonly graphs?: readonly NodeGraph[];
  /**
   * Imported audio clips and the property bindings that react to them (Stage 9, additive).
   *
   * Absent on every project with no audio, so "no audio" is one representation rather than an
   * empty clips array plus an empty bindings array that could disagree.
   */
  readonly audio?: ProjectAudio;
  /**
   * Export presets the author saved with this project (schema v10, R7.5). Absent when there are
   * none, like `assets` and `graphs`.
   */
  readonly exportPresets?: readonly ExportPreset[];
  readonly compositions: readonly Composition[];
}

export const DEFAULT_COMPOSITION_SETTINGS: CompositionSettings = Object.freeze({
  width: 1920,
  height: 1080,
  fpsNumerator: 30,
  fpsDenominator: 1,
  durationFrames: 300,
  background: Object.freeze({ r: 0.05, g: 0.05, b: 0.06, a: 1 }),
});

/** Deep-freeze so an accidental mutation in any consumer fails loudly in dev. */
export function freezeDocument(doc: ProjectDocument): ProjectDocument {
  deepFreeze(doc);
  return doc;
}

function deepFreeze(value: unknown): void {
  if (value === null || typeof value !== 'object') return;
  if (Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const key of Object.getOwnPropertyNames(value)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
}
